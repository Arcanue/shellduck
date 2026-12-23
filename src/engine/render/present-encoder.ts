/**
 * The cell encoder behind the CellPresenter: diffs a root surface's cells against a front buffer
 * (what the terminal shows once every published frame is written) and writes the bytes that make
 * the terminal match, into one reusable buffer.
 *
 * A frame, in order:
 *
 * ```text
 *   CSI ?2026h                      DEC 2026 begin (unless the terminal says it has no sync)
 *   [CSI ?25l]                      hide a visible cursor while drawing (terminals without sync)
 *   [CSI m CSI 2J]                  full repaints on sync terminals: clear, then draw non-blanks only
 *   moves · SGR · OSC 8 · glyphs    changed cells only, in row order, SGR de-duplicated
 *   [CSI K]                         a row whose changed tail is blank is erased in one go
 *   [OSC 8 ;; ST]                   an open hyperlink is closed
 *   [CUP · DECSCUSR · CSI ?25h/l]   the hardware cursor the caller asked for
 *   CSI ?2026l                      DEC 2026 end
 *   [CSI 5n]                        the DSR fence (present.ts "Pacing")
 * ```
 *
 * A frame with no changed cell and no cursor change produces no bytes at all, so a game that
 * redraws an unchanged screen every tick costs nothing on the wire.
 *
 * **Reads only what was damaged.** Each row is scanned over the surface's dirty span (plus spans
 * this encoder re-queued itself), so static chrome costs nothing to diff. Comparing five words per
 * cell, glyph and META first, rejects unchanged cells without decoding anything.
 *
 * **Diffs what the terminal shows, not what the surface holds.** Under a quantizer that is not the
 * identity (256 or 16 colours, truecolor at fewer bits: Tier B/C terminals and the quality ladder's
 * lower rungs) the front buffer keeps the *quantized* colours, and a cell is compared after
 * quantizing it. A fade that moves an RGB value by a level or two then quantizes to the same colour
 * and costs nothing, which is the whole point of those rungs. It also means a quantizer change needs
 * no full repaint: `setQuantizer` rescans every cell and sends only those whose shown colour moved.
 *
 * **Wide glyphs.** A continuation cell is never printed on its own: a changed continuation
 * redraws its lead. A lead whose continuation is missing (a broken invariant) is printed as a
 * space, so a bad surface can never desynchronise the cursor.
 *
 * **Terminal injection.** Cells cannot hold control code points (surface invariant 2), and the
 * encoder still maps any C0/C1 or invalid value to a space or U+FFFD, strips controls from pooled
 * graphemes and drops hyperlinks whose target is not safe inside an OSC string: the presenter is
 * the last line of defence before bytes reach the terminal.
 *
 * **A byte cap.** With `maxBytes` a frame that changes more than fits is sent in part: the rows are
 * encoded as usual first (nearly every frame fits and is sent exactly as without a cap); when the
 * result is too large the front buffer is put back and the frame is encoded again with only the rows
 * that fit: rows an earlier frame held back first, then the even rows, then the odd ones. Every other
 * row gives a dissolve over two frames where a top-to-bottom cut would tear. Rows left out stay
 * queued and go out with the next frame (or on their own, `heldOnly`). The largest row always goes
 * out, so a cap smaller than one row cannot stall the screen.
 *
 * **Superseded frames.** When the writer replaces a frame that never started (latest frame wins),
 * `revertLast()` marks every cell that frame touched as unknown (GLYPH_INVALID) and queues those
 * spans for the next scan, which then repaints them. That covers exactly what the lost frame would
 * have changed, without keeping a second front buffer or a per-cell undo log on the hot path.
 */

import type { Support } from '../contracts/caps.js';
import type { QuantizeFn, Quantizer } from '../contracts/color.js';
import type { CursorRequest } from '../contracts/present.js';
import * as surfaceContract from '../contracts/surface.js';
import type { GraphemePool, LinkTable, LinkTarget, SurfaceStorage } from '../contracts/surface.js';
import * as presentCursor from './present-cursor.js';
import * as presentOut from './present-out.js';
import * as presentSgr from './present-sgr.js';
import type { Pen as PenType } from './present-sgr.js';

// Imported values are copied to module constants once (see surface-core.ts): vitest rewrites every
// read of an imported binding into a getter call, which would distort per-cell timings.
const { Attr, CELL_WORDS, GLYPH_INVALID, GLYPH_SPACE, META_CONTINUATION, META_WIDE, UNDERLINE_MASK } = surfaceContract;
const { CursorTracker } = presentCursor;
const { CELL_RESERVE, OutBuffer, asciiBytes } = presentOut;
const { Pen, buildAttrMap } = presentSgr;

// ─── Fixed sequences ─────────────────────────────────────────────────────────────────────────────

export const SYNC_BEGIN = asciiBytes('\x1b[?2026h');
export const SYNC_END = asciiBytes('\x1b[?2026l');
export const FENCE = asciiBytes('\x1b[5n');
export const CURSOR_HIDE = asciiBytes('\x1b[?25l');
export const CURSOR_SHOW = asciiBytes('\x1b[?25h');
export const ERASE_SCREEN = asciiBytes('\x1b[2J');
export const ERASE_LINE = asciiBytes('\x1b[K');
export const LINK_CLOSE = asciiBytes('\x1b]8;;\x1b\\');

/** A changed blank tail at least this long is erased with `CSI K` instead of printed. */
const ERASE_MIN = 4;

/** Gaps of unchanged plain-ASCII cells up to this long are reprinted rather than skipped with `CUF`. */
const REPRINT_MAX = 4;

/** Hardware cursor state as the terminal shows it: -1 unknown. */
const UNKNOWN = -1;

// ─── Capabilities ────────────────────────────────────────────────────────────────────────────────

/** What the encoder needs to know about the terminal. Built from TerminalCaps by the presenter. */
export interface EncoderCaps {
  /** DEC 2026. 'unknown' still brackets frames (harmless), but full repaints avoid `CSI 2J`. */
  readonly syncOutput: Support;
  readonly hyperlinks: boolean;
  readonly underlineStyles: boolean;
  readonly underlineColors: boolean;
  /** Send the block glyphs that touch the top of the cell as their complement (`fromBottom`). */
  readonly blocksLeaveTopGap?: boolean;
}

/**
 * For a terminal whose block glyphs stop short of the top of their cell: the glyph that shows the
 * same picture with the two colours swapped and leaves the top to the background, or 0 when there is
 * none (the glyph's own half is as good as the other).
 */
export function fromBottom(glyph: number): number {
  switch (glyph) {
    case 0x2580: // ▀
      return 0x2584; // ▄
    case 0x2588: // █
      return GLYPH_SPACE;
    case 0x259b: // ▛
      return 0x2597; // ▗
    case 0x259c: // ▜
      return 0x2596; // ▖
    default:
      return 0;
  }
}

/** One frame's encoding request. */
export interface EncodeRequest {
  /** End the frame with a DSR fence. */
  readonly fence: boolean;
  /** Cursor after the frame: undefined keeps the previous request, null hides it. */
  readonly cursor: CursorRequest | null | undefined;
  /** Repaint every row this frame (ConPTY mode), not just the cells that differ. */
  readonly repaintAll: boolean;
  /**
   * The most bytes the frame may carry (see the file comment, "A byte cap"). Undefined: no cap. A
   * full repaint is never held to it.
   */
  readonly maxBytes?: number;
  /**
   * Encode only the rows an earlier capped frame held back, and leave the surface's damage alone
   * (the presenter sends them when the terminal acknowledges that frame, between two frames of
   * the host).
   */
  readonly heldOnly?: boolean;
}

/** What `encode` produced. The bytes are `encoder.bytes()` until the next call. */
export interface EncodeResult {
  /** Bytes written (0: nothing to send). */
  readonly bytes: number;
  /** Cells whose words differed from the front buffer. */
  readonly cellsChanged: number;
  /** Every cell was repainted (after invalidate, resize, or in repaint-all mode). */
  readonly fullRepaint: boolean;
  /** Rows held back for the next frame because of `maxBytes` (0: the frame carried everything). */
  readonly deferredRows: number;
}

/** How a pass over the rows runs (`FrameEncoder.pass`). */
type Pass = typeof PASS_PLAIN | typeof PASS_MEASURE | typeof PASS_PARTIAL;
/** Every row in its scan range. */
const PASS_PLAIN = 0;
/** The same, remembering each row's range, cost and front cells, so the frame can be redone in part. */
const PASS_MEASURE = 1;
/** Only the rows chosen to stay (`keep`), over the ranges the measuring pass remembered. */
const PASS_PARTIAL = 2;

/** Bytes of a frame that are not row content: the DEC 2026 bracket, the cursor, the fence. */
const FRAME_OVERHEAD = 64;

/**
 * What a row may cost more when it is encoded without its neighbours: a longer cursor move to
 * reach it, and its first SGR in full where it used to continue the row above.
 */
const ROW_SLACK = 48;

// ─── Glyph trust ─────────────────────────────────────────────────────────────────────────────────

/**
 * True when terminals agree on a single code point's width, so the encoder may keep tracking the
 * cursor after printing it. Emoji blocks are where they disagree (report 02 §3.3); Symbols for
 * Legacy Computing (sextants, U+1FB00) are narrow everywhere that draws them and stay trusted, or
 * every sextant pixel cell would cost a cursor move.
 */
export function isTrustedCodePoint(cp: number): boolean {
  if (cp < 0x2300) return true;
  if (cp < 0x2400) return false;
  if (cp >= 0x2600 && cp < 0x2800) return false;
  if (cp >= 0x2b00 && cp < 0x2c00) return false;
  if (cp >= 0x1f000 && cp < 0x1fb00) return false;
  return true;
}

/** Code points that make a cluster's width terminal-dependent (ZWJ, VS16, keycap, modifiers, flags). */
const WIDTH_SENSITIVE = /[\u200d\ufe0f\u20e3\u{1f3fb}-\u{1f3ff}\u{1f1e6}-\u{1f1ff}]/u;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;

/** A pooled grapheme ready to print. */
interface GraphemeEntry {
  readonly str: string;
  readonly bytes: Uint8Array;
  readonly trusted: boolean;
}

/** A link ready to open: the target it was built from (identity-checked) and the OSC 8 bytes. */
interface LinkEntry {
  readonly target: LinkTarget;
  /** Undefined when the target cannot be sent safely: such cells print without a link. */
  readonly bytes: Uint8Array | undefined;
}

const utf8 = new TextEncoder();

function isSafeOsc(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return false;
  }
  return true;
}

/** The OSC 8 opening sequence for a target, or undefined when it is not safe to send. */
export function linkOpenBytes(target: LinkTarget): Uint8Array | undefined {
  const { uri, id } = target;
  if (uri === '' || !isSafeOsc(uri)) return undefined;
  if (id !== undefined && (!isSafeOsc(id) || id.includes(':') || id.includes(';'))) return undefined;
  return utf8.encode(`\x1b]8;${id === undefined ? '' : `id=${id}`};${uri}\x1b\\`);
}

// ─── The encoder ─────────────────────────────────────────────────────────────────────────────────

/** Diffs surfaces against a front buffer and encodes the difference. One per presenter. */
export class FrameEncoder {
  readonly out: InstanceType<typeof OutBuffer>;
  private readonly pen: PenType = new Pen();
  private readonly cursor = new CursorTracker();

  private width = 0;
  private height = 0;
  /** What the terminal shows (or will, once published frames are written): surface-layout words. */
  private front = new Uint32Array(0);

  private caps: EncoderCaps;
  private attrMap: Uint16Array;
  private quantize: QuantizeFn;
  /** The quantizer is the identity (truecolor at 8 bits): skip it per cell. */
  private quantizeIdentity: boolean;
  private qFgIn = -1;
  private qFgOut = 0;
  private qBgIn = -1;
  private qBgOut = 0;
  private qUlIn = -1;
  private qUlOut = 0;

  /** The whole front buffer is unknown: scan every cell. */
  private allInvalid = true;
  /** Clear the screen (`CSI 2J`) at the start of the next frame. */
  private clearPending = false;
  /** Spans re-queued by `revertLast()` that the next scan must cover besides the surface's damage. */
  private extraStart = new Int32Array(0);
  private extraEnd = new Int32Array(0);
  private extraAny = false;
  /** Spans the last frame touched (for `revertLast()`). */
  private touchedStart = new Int32Array(0);
  private touchedEnd = new Int32Array(0);
  /** A measuring pass's scan range of each row (start -1: not scanned), and the bytes it cost. */
  private rowStart = new Int32Array(0);
  private rowEnd = new Int32Array(0);
  private rowCost = new Int32Array(0);
  /** The front buffer's rows as they were before a measuring pass wrote them. */
  private frontSaved = new Uint32Array(0);
  /** Rows a partial pass encodes (1) or holds back (0). */
  private keep = new Uint8Array(0);
  /** Rows the last frame held back: they go first in the next capped frame. */
  private held = new Uint8Array(0);
  private heldCount = 0;
  /** The last frame repainted everything (cleared the screen or covered an invalid front). */
  private lastFull = false;
  private lastCleared = false;
  private lastProduced = false;

  /** Hardware cursor as the terminal shows it (after published frames). */
  private hwVisible = UNKNOWN;
  private hwShape = UNKNOWN;
  private hwX = 0;
  private hwY = 0;
  /** The same, before the last frame (restored when it is reverted). */
  private readonly hwBefore = { visible: UNKNOWN, shape: UNKNOWN, x: 0, y: 0 };
  /** Hide the cursor before the first byte that draws (terminals without sync). */
  private pendingHide = false;
  /** The most recent cursor request (null = hidden). */
  private request: CursorRequest | null = null;

  private graphemes: GraphemeEntry[] = [];
  private graphemePool: GraphemePool | undefined;
  private links = new Map<number, LinkEntry>();
  private linkTable: LinkTable | undefined;

  private cellsChanged = 0;

  constructor(caps: EncoderCaps, quantizer: Quantizer, initialBytes = 64 * 1024) {
    this.out = new OutBuffer(initialBytes);
    this.caps = caps;
    this.attrMap = buildAttrMap(caps);
    this.quantize = quantizer.quantize;
    this.quantizeIdentity = quantizer.depth === 'truecolor' && quantizer.rgbBits === 8;
  }

  /** The encoded frame (a view of the reusable buffer: valid until the next `encode`). */
  bytes(): Uint8Array {
    return this.out.view();
  }

  /** Columns and rows of the front buffer. */
  get size(): { readonly width: number; readonly height: number } {
    return { width: this.width, height: this.height };
  }

  /** Swaps capabilities and quantizer; the next frame repaints everything. */
  setCaps(caps: EncoderCaps, quantizer: Quantizer): void {
    this.caps = caps;
    this.attrMap = buildAttrMap(caps);
    this.useQuantizer(quantizer);
    this.links.clear();
    this.invalidate();
  }

  /**
   * Swaps the quantizer only (a quality-ladder colour step). No clear and no full repaint: the front
   * buffer holds the colours the terminal shows, so the next frame rescans every cell and sends just
   * the ones whose quantized colour differs.
   */
  setQuantizer(quantizer: Quantizer): void {
    this.useQuantizer(quantizer);
    if (this.allInvalid) return;
    this.extraStart.fill(0);
    this.extraEnd.fill(this.width);
    this.extraAny = this.height > 0 && this.width > 0;
  }

  private useQuantizer(quantizer: Quantizer): void {
    this.quantize = quantizer.quantize;
    this.quantizeIdentity = quantizer.depth === 'truecolor' && quantizer.rgbBits === 8;
    this.qFgIn = -1;
    this.qBgIn = -1;
    this.qUlIn = -1;
  }

  /** Reallocates the front buffer for a new size; the next frame repaints everything. */
  resize(width: number, height: number): void {
    const w = Math.max(0, Math.trunc(width));
    const h = Math.max(0, Math.trunc(height));
    this.width = w;
    this.height = h;
    this.front = new Uint32Array(w * h * CELL_WORDS);
    this.extraStart = new Int32Array(h).fill(-1);
    this.extraEnd = new Int32Array(h);
    this.touchedStart = new Int32Array(h).fill(-1);
    this.touchedEnd = new Int32Array(h);
    this.rowStart = new Int32Array(h).fill(-1);
    this.rowEnd = new Int32Array(h);
    this.rowCost = new Int32Array(h);
    this.frontSaved = new Uint32Array(0); // allocated by the first capped frame
    this.keep = new Uint8Array(h);
    this.held = new Uint8Array(h);
    this.heldCount = 0;
    this.lastProduced = false;
    this.invalidate();
  }

  /** Rows the last frame held back for its byte cap and nothing has sent since. */
  get heldRows(): number {
    return this.heldCount;
  }

  /**
   * Forgets what the terminal shows: every cell is repainted next frame, the hardware cursor state is
   * re-sent, and on terminals with sync the screen is cleared first (so blank cells cost nothing).
   */
  invalidate(): void {
    const front = this.front;
    for (let i = 0; i < front.length; i += CELL_WORDS) front[i] = GLYPH_INVALID;
    this.allInvalid = true;
    this.clearPending = this.caps.syncOutput === 'yes';
    this.extraAny = false;
    this.extraStart.fill(-1);
    this.extraEnd.fill(0);
    this.clearHeld();
    this.hwVisible = UNKNOWN;
    this.hwShape = UNKNOWN;
  }

  private clearHeld(): void {
    if (this.heldCount === 0) return;
    this.held.fill(0);
    this.heldCount = 0;
  }

  /**
   * The last encoded frame never reached the terminal (it was superseded): every cell it touched
   * becomes unknown and is rescanned next frame, and the cursor state goes back to before it.
   */
  revertLast(): void {
    if (!this.lastProduced) return;
    this.lastProduced = false;
    this.hwVisible = this.hwBefore.visible;
    this.hwShape = this.hwBefore.shape;
    this.hwX = this.hwBefore.x;
    this.hwY = this.hwBefore.y;
    if (this.lastFull || this.lastCleared) {
      this.invalidate();
      return;
    }
    const w = this.width;
    const front = this.front;
    const ts = this.touchedStart;
    const te = this.touchedEnd;
    for (let y = 0; y < this.height; y++) {
      const s = ts[y]!;
      if (s < 0) continue;
      const e = te[y]!;
      for (let x = s, off = (y * w + s) * CELL_WORDS; x < e; x++, off += CELL_WORDS) front[off] = GLYPH_INVALID;
      this.addExtra(y, s, e);
    }
  }

  /** Commits the last frame (it can no longer be reverted). */
  commitLast(): void {
    this.lastProduced = false;
  }

  private addExtra(y: number, s: number, e: number): void {
    const es = this.extraStart[y]!;
    if (es < 0 || s < es) this.extraStart[y] = s;
    if (e > this.extraEnd[y]!) this.extraEnd[y] = e;
    this.extraAny = true;
  }

  /**
   * Encodes the difference between `storage` and the front buffer, updates the front buffer to match,
   * and returns what was written. Does not reset the surface's damage (the presenter does, once the
   * frame is handed over).
   */
  encode(storage: SurfaceStorage, req: EncodeRequest): EncodeResult {
    if (storage.width !== this.width || storage.height !== this.height) this.resize(storage.width, storage.height);
    this.syncTables(storage);

    const want = req.cursor === undefined ? this.request : req.cursor;
    this.hwBefore.visible = this.hwVisible;
    this.hwBefore.shape = this.hwShape;
    this.hwBefore.x = this.hwX;
    this.hwBefore.y = this.hwY;
    this.request = want;

    const heldOnly = req.heldOnly === true;
    const damage = storage.damage;
    if (req.repaintAll && !heldOnly && !this.allInvalid && this.anyDifference(storage)) {
      // ConPTY mode: a frame that changes anything repaints every row (a frame that changes nothing
      // still sends nothing).
      const front = this.front;
      for (let i = 0; i < front.length; i += CELL_WORDS) front[i] = GLYPH_INVALID;
      this.allInvalid = true;
      this.clearHeld();
    }
    const full = this.allInvalid;
    const cleared = this.clearPending;
    const scan = full || (damage.any && !heldOnly) || this.extraAny;
    if (!scan && !this.cursorChanged(want)) {
      this.out.reset();
      this.lastProduced = false;
      return { bytes: 0, cellsChanged: 0, fullRepaint: false, deferredRows: 0 };
    }

    // A full repaint is one frame whatever it costs: half a cleared screen would be worse than the bytes.
    const cap = req.maxBytes !== undefined && req.maxBytes > 0 && scan && !full && !cleared ? req.maxBytes : undefined;
    if (cap === undefined) return this.pass(storage, req, want, PASS_PLAIN);
    const whole = this.pass(storage, req, want, PASS_MEASURE);
    if (whole.bytes > cap) return this.encodeWithin(storage, req, want, cap);
    this.clearHeld();
    return whole;
  }

  /**
   * The measured frame was over `cap`: puts the front buffer back and encodes the rows that fit.
   * The row costs are the measuring pass's, plus ROW_SLACK each; when the partial frame still comes
   * out over the cap (rows that cost more apart than together), it is tried again with less.
   */
  private encodeWithin(storage: SurfaceStorage, req: EncodeRequest, want: CursorRequest | null, cap: number): EncodeResult {
    const H = this.height;
    const rowStart = this.rowStart;
    const rowCost = this.rowCost;
    const keep = this.keep;
    const held = this.held;
    let room = cap - FRAME_OVERHEAD;
    let result: EncodeResult;
    let deferred = 0;
    for (let attempt = 0; ; attempt++) {
      let sum = 0;
      let kept = 0;
      deferred = 0;
      keep.fill(0);
      // The order rows are offered room in: the ones waiting since the last frame, then every other row.
      for (let round = 0; round < 3; round++) {
        for (let y = 0; y < H; y++) {
          if (rowStart[y]! < 0) continue;
          const first = held[y] === 1;
          if (round === 0 ? !first : first || (y & 1) !== round - 1) continue;
          const cost = rowCost[y]!;
          if (cost === 0) {
            keep[y] = 1; // nothing to send for it: it is done either way
          } else if (kept === 0 || sum + cost + ROW_SLACK <= room) {
            keep[y] = 1;
            sum += cost + ROW_SLACK;
            kept++;
          } else {
            deferred++;
          }
        }
      }
      this.restoreMeasured();
      result = this.pass(storage, req, want, PASS_PARTIAL);
      if (result.bytes <= cap || kept <= 1) break;
      // A row costs more behind a row that was left out (its colours are set again), so the estimate
      // can fall short: take the excess off and try again. After a few tries halve the room, so the
      // loop always ends with a frame within the cap, or with a single row.
      room = attempt < 3 ? room - (result.bytes - cap + ROW_SLACK) : room >> 1;
    }
    // The rows left out are queued for the next scan, and go first next time.
    held.fill(0);
    this.heldCount = deferred;
    for (let y = 0; y < H; y++) {
      const s = rowStart[y]!;
      if (s < 0 || keep[y] === 1) continue;
      held[y] = 1;
      this.addExtra(y, s, this.rowEnd[y]!);
    }
    return { ...result, deferredRows: deferred };
  }

  /** Puts back the front rows and the cursor state a measuring pass changed. */
  private restoreMeasured(): void {
    const rowWords = this.width * CELL_WORDS;
    const front = this.front;
    const saved = this.frontSaved;
    const rowStart = this.rowStart;
    for (let y = 0, off = 0; y < this.height; y++, off += rowWords) {
      if (rowStart[y]! >= 0) front.set(saved.subarray(off, off + rowWords), off);
    }
    this.hwVisible = this.hwBefore.visible;
    this.hwShape = this.hwBefore.shape;
    this.hwX = this.hwBefore.x;
    this.hwY = this.hwBefore.y;
  }

  /** One pass over the rows: writes a frame into `out` and updates the front buffer to match. */
  private pass(storage: SurfaceStorage, req: EncodeRequest, want: CursorRequest | null, mode: Pass): EncodeResult {
    const out = this.out;
    out.reset();
    this.pen.forget();
    this.cursor.forget();
    this.cellsChanged = 0;
    const W = this.width;
    const H = this.height;
    const caps = this.caps;
    const heldOnly = req.heldOnly === true;
    const damage = storage.damage;
    const full = this.allInvalid;
    const cleared = this.clearPending;
    const scan = mode === PASS_PARTIAL || full || (damage.any && !heldOnly) || this.extraAny;

    const sync = caps.syncOutput !== 'no';
    out.ensure(64);
    if (sync) out.bytes(SYNC_BEGIN);
    // Without a sync guarantee a visible cursor would be seen racing across the screen.
    this.pendingHide = scan && this.hwVisible !== 0 && caps.syncOutput !== 'yes';
    if (cleared) {
      this.beginDraw();
      this.pen.reset(out);
      out.bytes(ERASE_SCREEN);
      const front = this.front;
      front.fill(0);
      for (let i = 0; i < front.length; i += CELL_WORDS) front[i] = GLYPH_SPACE;
      this.clearPending = false;
    }
    this.touchedStart.fill(-1);
    this.touchedEnd.fill(0);

    if (scan && mode === PASS_PARTIAL) {
      const cells = storage.cells;
      const keep = this.keep;
      const rowStart = this.rowStart;
      const rowEnd = this.rowEnd;
      for (let y = 0; y < H; y++) {
        const s = rowStart[y]!;
        if (s >= 0 && keep[y] === 1) this.encodeRow(cells, y, s, rowEnd[y]!);
      }
    } else if (scan) {
      const cells = storage.cells;
      const ds = damage.start;
      const de = damage.end;
      const xs = this.extraStart;
      const xe = this.extraEnd;
      const extra = this.extraAny;
      const measure = mode === PASS_MEASURE;
      const rowWords = W * CELL_WORDS;
      if (measure && this.frontSaved.length !== this.front.length) this.frontSaved = new Uint32Array(this.front.length);
      for (let y = 0; y < H; y++) {
        let s: number;
        let e: number;
        if (full) {
          s = 0;
          e = W;
        } else {
          s = heldOnly ? -1 : ds[y]!;
          e = s < 0 ? 0 : de[y]!;
          if (extra) {
            const es = xs[y]!;
            if (es >= 0) {
              if (s < 0 || es < s) s = es;
              const ee = xe[y]!;
              if (ee > e) e = ee;
            }
          }
          if (s < 0 || s >= e) {
            if (measure) this.rowStart[y] = -1;
            continue;
          }
          if (e > W) e = W;
        }
        if (measure) {
          this.rowStart[y] = s;
          this.rowEnd[y] = e;
          const off = y * rowWords;
          this.frontSaved.set(this.front.subarray(off, off + rowWords), off);
          const before = out.pos;
          this.encodeRow(cells, y, s, e);
          this.rowCost[y] = out.pos - before;
        } else {
          this.encodeRow(cells, y, s, e);
        }
      }
      if (extra) {
        this.extraStart.fill(-1);
        this.extraEnd.fill(0);
        this.extraAny = false;
      }
      this.allInvalid = false;
      // Every queued row was scanned and sent: nothing is held back any more. (After a measuring
      // pass the caller decides: the rows that waited go first if the frame has to be cut again.)
      if (!measure) this.clearHeld();
    }

    this.pendingHide = false;
    out.ensure(64);
    if (this.pen.link !== 0) {
      out.bytes(LINK_CLOSE);
      this.pen.link = 0;
    }
    const cursorWritten = this.writeCursor(want, this.cellsChanged > 0 || cleared);

    if (this.cellsChanged === 0 && !cleared && !cursorWritten) {
      // Damage without a visible change: send nothing (and keep nothing to revert).
      out.reset();
      this.lastProduced = false;
      return { bytes: 0, cellsChanged: 0, fullRepaint: false, deferredRows: 0 };
    }
    out.ensure(32);
    if (sync) out.bytes(SYNC_END);
    if (req.fence) out.bytes(FENCE);
    this.lastProduced = true;
    this.lastFull = full;
    this.lastCleared = cleared;
    return { bytes: out.pos, cellsChanged: this.cellsChanged, fullRepaint: full, deferredRows: 0 };
  }

  /** True when any damaged or re-queued cell differs from the front buffer. */
  private anyDifference(storage: SurfaceStorage): boolean {
    const damage = storage.damage;
    if (!damage.any && !this.extraAny) return false;
    const cells = storage.cells;
    const front = this.front;
    const W = this.width;
    for (let y = 0; y < this.height; y++) {
      let s = damage.start[y]!;
      let e = s < 0 ? 0 : damage.end[y]!;
      const es = this.extraStart[y]!;
      if (es >= 0) {
        if (s < 0 || es < s) s = es;
        if (this.extraEnd[y]! > e) e = this.extraEnd[y]!;
      }
      if (s < 0) continue;
      const end = Math.min(e, W) * CELL_WORDS + y * W * CELL_WORDS;
      for (let off = (y * W + s) * CELL_WORDS; off < end; off += CELL_WORDS) if (!this.sameCell(cells, front, off)) return true;
    }
    return false;
  }

  /** True when the cell at `off` shows exactly what the front buffer says the terminal shows. */
  private sameCell(cells: Uint32Array, front: Uint32Array, off: number): boolean {
    if (cells[off] !== front[off] || cells[off + 4] !== front[off + 4]) return false;
    if (this.quantizeIdentity) return cells[off + 1] === front[off + 1] && cells[off + 2] === front[off + 2] && cells[off + 3] === front[off + 3];
    return this.qFg(cells[off + 1]!) === front[off + 1] && this.qBg(cells[off + 2]!) === front[off + 2] && this.qUl(cells[off + 3]!) === front[off + 3];
  }

  /** Drops cached grapheme and link bytes when their tables were swapped or cleared. */
  private syncTables(storage: SurfaceStorage): void {
    if (storage.graphemes !== this.graphemePool) {
      this.graphemePool = storage.graphemes;
      this.graphemes = [];
    }
    if (storage.links !== this.linkTable) {
      this.linkTable = storage.links;
      this.links.clear();
    }
  }

  // ─── Rows and cells ────────────────────────────────────────────────────────────────────────────

  /** Called before anything that changes the screen: emits the deferred cursor hide. */
  private beginDraw(): void {
    if (!this.pendingHide) return;
    this.pendingHide = false;
    this.out.bytes(CURSOR_HIDE);
    this.hwVisible = 0;
  }

  private encodeRow(cells: Uint32Array, y: number, s: number, e: number): void {
    const W = this.width;
    const front = this.front;
    const rowOff = y * W * CELL_WORDS;
    let x = s;
    // A span starting on a continuation cell must look at its lead.
    if (x > 0 && (cells[rowOff + x * CELL_WORDS + 4]! & META_CONTINUATION) !== 0) x--;
    let tail = -1;
    const identity = this.quantizeIdentity;
    while (x < e) {
      const off = rowOff + x * CELL_WORDS;
      if (
        identity
          ? cells[off] === front[off] &&
            cells[off + 4] === front[off + 4] &&
            cells[off + 1] === front[off + 1] &&
            cells[off + 2] === front[off + 2] &&
            cells[off + 3] === front[off + 3]
          : this.sameCell(cells, front, off)
      ) {
        x++;
        continue;
      }
      if ((cells[off + 4]! & META_CONTINUATION) !== 0 && x > 0 && (cells[off - CELL_WORDS + 4]! & META_WIDE) !== 0) {
        // A changed right half: redraw the whole glyph from its lead.
        this.emitCell(cells, x - 1, y);
        x++;
        continue;
      }
      if (e - x >= ERASE_MIN) {
        if (tail < 0) tail = this.blankTail(cells, rowOff);
        if (x >= tail) {
          this.eraseTail(x, y);
          return;
        }
      }
      x += this.emitCell(cells, x, y);
    }
  }

  /** First column of the row's run of canonical blanks that reaches the right edge (W if none). */
  private blankTail(cells: Uint32Array, rowOff: number): number {
    let x = this.width;
    let off = rowOff + (x - 1) * CELL_WORDS;
    while (x > 0 && cells[off] === GLYPH_SPACE && cells[off + 1] === 0 && cells[off + 2] === 0 && cells[off + 3] === 0 && cells[off + 4] === 0) {
      x--;
      off -= CELL_WORDS;
    }
    return x;
  }

  /** Erases from (x, y) to the end of the row with the default background (`CSI K`). */
  private eraseTail(x: number, y: number): void {
    const out = this.out;
    out.ensure(CELL_RESERVE);
    this.beginDraw();
    this.cursor.moveTo(out, x, y);
    const pen = this.pen;
    if (pen.link !== 0) {
      out.bytes(LINK_CLOSE);
      pen.link = 0;
    }
    if (!(pen.known && pen.bg === 0 && pen.attrs === 0)) pen.reset(out);
    out.bytes(ERASE_LINE);
    const front = this.front;
    const W = this.width;
    let changed = 0;
    for (let cx = x, off = (y * W + x) * CELL_WORDS; cx < W; cx++, off += CELL_WORDS) {
      if (front[off] !== GLYPH_SPACE || front[off + 1] !== 0 || front[off + 2] !== 0 || front[off + 3] !== 0 || front[off + 4] !== 0) {
        changed++;
        front[off] = GLYPH_SPACE;
        front[off + 1] = 0;
        front[off + 2] = 0;
        front[off + 3] = 0;
        front[off + 4] = 0;
      }
    }
    this.cellsChanged += changed;
    this.touch(y, x, W);
  }

  private touch(y: number, s: number, e: number): void {
    const ts = this.touchedStart[y]!;
    if (ts < 0 || s < ts) this.touchedStart[y] = s;
    if (e > this.touchedEnd[y]!) this.touchedEnd[y] = e;
  }

  private qFg(c: number): number {
    if (this.quantizeIdentity) return c;
    if (c === this.qFgIn) return this.qFgOut;
    this.qFgIn = c;
    this.qFgOut = this.quantize(c) >>> 0;
    return this.qFgOut;
  }

  private qBg(c: number): number {
    if (this.quantizeIdentity) return c;
    if (c === this.qBgIn) return this.qBgOut;
    this.qBgIn = c;
    this.qBgOut = this.quantize(c) >>> 0;
    return this.qBgOut;
  }

  /** The underline colour word as shown (the front buffer's word 3). */
  private qUl(c: number): number {
    if (this.quantizeIdentity) return c;
    if (c === this.qUlIn) return this.qUlOut;
    this.qUlIn = c;
    this.qUlOut = this.quantize(c) >>> 0;
    return this.qUlOut;
  }

  /** The underline colour a cell needs from the pen, or -1 when it does not care. */
  private ulOf(attrs: number, c: number): number {
    if (!this.caps.underlineColors || (attrs & UNDERLINE_MASK) === 0) return -1;
    return this.quantizeIdentity ? c : this.quantize(c) >>> 0;
  }

  /** Prints the cell at (x, y) and copies it into the front buffer. Returns the columns it covered. */
  private emitCell(cells: Uint32Array, x: number, y: number): number {
    const out = this.out;
    out.ensure(CELL_RESERVE);
    this.beginDraw();
    const W = this.width;
    const off = (y * W + x) * CELL_WORDS;
    let glyph = cells[off]!;
    const meta = cells[off + 4]!;
    let wide = (meta & META_WIDE) !== 0;
    if (wide && (x + 1 >= W || (cells[off + CELL_WORDS + 4]! & META_CONTINUATION) === 0)) {
      wide = false;
      glyph = GLYPH_SPACE;
    } else if ((meta & META_CONTINUATION) !== 0) {
      glyph = GLYPH_SPACE; // an orphaned right half (broken invariant): show a blank
    }
    const attrs = this.attrMap[meta & 0xfff]!;
    let fg = this.qFg(cells[off + 1]!);
    let bg = this.qBg(cells[off + 2]!);
    if (this.caps.blocksLeaveTopGap === true && glyph >= 0x2580 && glyph <= 0x259f && (attrs & ~Attr.Bold) === 0 && fg !== 0) {
      // The terminal's default colours (0) have no counterpart on the other side, so they stay; bold is
      // nothing to a block, but dim and reverse are not the same on both sides.
      const other = fromBottom(glyph);
      if (other !== 0 && (bg !== 0 || other === GLYPH_SPACE)) {
        glyph = other;
        const top = fg;
        fg = bg;
        bg = top;
      }
    }
    const ul = this.ulOf(attrs, cells[off + 3]!);
    const link = this.caps.hyperlinks ? this.linkFor(meta >>> 16) : 0;

    const cur = this.cursor;
    const pen = this.pen;
    if (cur.rowKnown && cur.colKnown && cur.y === y && x > cur.x && x - cur.x <= REPRINT_MAX && pen.known) this.reprintGap(cells, y, cur.x, x);
    cur.moveTo(out, x, y);
    pen.apply(out, fg, bg, attrs, ul);
    if (link !== pen.link) this.setLink(link);
    out.ensure(8); // a link may have used up the reserve

    let trusted = true;
    if (glyph >= 0x80000000) {
      const entry = glyph === GLYPH_INVALID ? undefined : this.graphemeEntry(glyph & 0x7fffffff);
      if (entry === undefined) {
        // An id the pool no longer knows: blank every column the cell covers.
        out.byte(0x20);
        if (wide) out.byte(0x20);
      } else {
        out.bytes(entry.bytes);
        trusted = entry.trusted;
      }
    } else {
      let cp = glyph;
      if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) cp = 0x20;
      else if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) cp = 0xfffd;
      out.codePoint(cp);
      if (cp >= 0x2300) trusted = isTrustedCodePoint(cp);
    }
    const width = wide ? 2 : 1;
    cur.advance(width, W, trusted);

    // The front buffer records what is shown: colours as quantized (see the file comment).
    const front = this.front;
    for (let k = 0, o = off; k < width; k++, o += CELL_WORDS) {
      front[o] = cells[o]!;
      front[o + 1] = this.qFg(cells[o + 1]!);
      front[o + 2] = this.qBg(cells[o + 2]!);
      front[o + 3] = this.qUl(cells[o + 3]!);
      front[o + 4] = cells[o + 4]!;
    }
    this.cellsChanged += width;
    this.touch(y, x, x + width);
    return width;
  }

  /**
   * Reprints the unchanged cells [x0, x1) of row y when every one of them is a plain ASCII glyph in
   * exactly the pen's current style: one byte per cell beats a `CUF` (report 05 §2.8 #5).
   */
  private reprintGap(cells: Uint32Array, y: number, x0: number, x1: number): void {
    const pen = this.pen;
    const W = this.width;
    const hyperlinks = this.caps.hyperlinks;
    let off = (y * W + x0) * CELL_WORDS;
    for (let x = x0; x < x1; x++, off += CELL_WORDS) {
      const g = cells[off]!;
      const meta = cells[off + 4]!;
      if (g < 0x20 || g > 0x7e || (meta & (META_WIDE | META_CONTINUATION)) !== 0) return;
      const attrs = this.attrMap[meta & 0xfff]!;
      if (attrs !== pen.attrs || this.qFg(cells[off + 1]!) !== pen.fg || this.qBg(cells[off + 2]!) !== pen.bg) return;
      const ul = this.ulOf(attrs, cells[off + 3]!);
      if (ul >= 0 && ul !== pen.ul) return;
      if ((hyperlinks ? this.linkFor(meta >>> 16) : 0) !== pen.link) return;
    }
    const out = this.out;
    off = (y * W + x0) * CELL_WORDS;
    for (let x = x0; x < x1; x++, off += CELL_WORDS) out.byte(cells[off]!);
    this.cursor.advance(x1 - x0, W, true);
    this.touch(y, x0, x1);
  }

  // ─── Graphemes and links ───────────────────────────────────────────────────────────────────────

  private graphemeEntry(id: number): GraphemeEntry | undefined {
    const pool = this.graphemePool;
    if (pool === undefined) return undefined;
    const str = pool.get(id);
    if (str === '') return undefined;
    const cached = this.graphemes[id];
    if (cached !== undefined && cached.str === str) return cached;
    CONTROLS.lastIndex = 0;
    const safe = str.replace(CONTROLS, '');
    const entry: GraphemeEntry = {
      str,
      bytes: utf8.encode(safe === '' ? ' ' : safe),
      trusted: !WIDTH_SENSITIVE.test(safe) && isTrustedCodePoint(safe.codePointAt(0) ?? 0x20),
    };
    this.graphemes[id] = entry;
    return entry;
  }

  /** The link id a cell is printed with: 0 when it has none or its target cannot be sent. */
  private linkFor(id: number): number {
    if (id === 0) return 0;
    const table = this.linkTable;
    if (table === undefined) return 0;
    const target = table.get(id);
    if (target === undefined) return 0;
    let entry = this.links.get(id);
    if (entry === undefined || entry.target !== target) {
      entry = { target, bytes: linkOpenBytes(target) };
      this.links.set(id, entry);
    }
    return entry.bytes === undefined ? 0 : id;
  }

  private setLink(id: number): void {
    const out = this.out;
    if (id === 0) {
      out.bytes(LINK_CLOSE);
    } else {
      const bytes = this.links.get(id)?.bytes;
      if (bytes === undefined) return;
      out.bytes(bytes);
    }
    this.pen.link = id;
  }

  // ─── Hardware cursor ───────────────────────────────────────────────────────────────────────────

  private cursorChanged(want: CursorRequest | null): boolean {
    if (want === null || !want.visible) return this.hwVisible !== 0;
    const { x, y } = this.clampCursor(want);
    return this.hwVisible !== 1 || this.hwX !== x || this.hwY !== y || this.hwShape !== shapeCode(want);
  }

  private clampCursor(want: CursorRequest): { x: number; y: number } {
    const x = Math.min(Math.max(0, Math.trunc(want.x) || 0), Math.max(0, this.width - 1));
    const y = Math.min(Math.max(0, Math.trunc(want.y) || 0), Math.max(0, this.height - 1));
    return { x, y };
  }

  /** Writes the hardware cursor state; returns true when anything was written. */
  private writeCursor(want: CursorRequest | null, drew: boolean): boolean {
    const out = this.out;
    out.ensure(64);
    if (want === null || !want.visible || this.width === 0 || this.height === 0) {
      if (this.hwVisible === 0) return false;
      out.bytes(CURSOR_HIDE);
      this.hwVisible = 0;
      return true;
    }
    const { x, y } = this.clampCursor(want);
    const shape = shapeCode(want);
    let wrote = false;
    if (drew || this.hwVisible !== 1 || this.hwX !== x || this.hwY !== y) {
      if (!this.cursor.isAt(x, y)) {
        this.cursor.moveTo(out, x, y);
        wrote = true;
      }
    }
    if (shape !== this.hwShape) {
      out.csi();
      out.num(shape);
      out.byte(0x20);
      out.byte(0x71);
      this.hwShape = shape;
      wrote = true;
    }
    if (this.hwVisible !== 1) {
      out.bytes(CURSOR_SHOW);
      this.hwVisible = 1;
      wrote = true;
    }
    this.hwX = x;
    this.hwY = y;
    return wrote;
  }
}

/** DECSCUSR parameter for a request: 0 = the terminal's default, 1–6 = shape × blink. */
export function shapeCode(req: CursorRequest): number {
  if (req.shape === undefined) return 0;
  const blink = req.blink === true;
  switch (req.shape) {
    case 'block':
      return blink ? 1 : 2;
    case 'underline':
      return blink ? 3 : 4;
    default:
      return blink ? 5 : 6;
  }
}
