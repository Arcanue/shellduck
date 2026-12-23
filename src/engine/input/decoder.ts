/**
 * The stdin decoder: raw bytes in, InputEvents and TermReplies out.
 *
 * One decoder owns stdin (report 02 §3.1 #6). It is a pure state machine: no I/O and no timers. The
 * host feeds it chunks with the time they arrived, arms a timer for `deadline`, and calls `flush`
 * when it fires. That makes every behaviour, timeouts included, testable with recorded bytes.
 *
 * What it understands:
 * - UTF-8 text (split across chunks at any byte), grouped into grapheme clusters.
 * - C0 controls as keys (Ctrl+letter, Enter, Tab, Backspace, Ctrl+Space, …).
 * - Legacy keys: CSI/SS3 sequences from xterm, VT220, rxvt (`$ ^ @` suffixes, also what libuv sends
 *   on Windows), the Linux console (`CSI [ A`), modifyOtherKeys (`CSI 27;m;k ~`) and ESC-prefixed
 *   Alt (including rxvt's `ESC ESC [ A`).
 * - The kitty keyboard protocol: `CSI code:shifted:base ; mods:event ; text u` and the legacy-form
 *   functional keys with event types, for every flag combination.
 * - win32-input-mode records (`CSI … _`, see win32.ts).
 * - Mouse: SGR 1006 (and 1016 pixels once told the cell size), plus X10 and urxvt 1015 as fallbacks;
 *   per-report deltas, and consecutive wheel reports in one chunk merged into one event.
 * - Focus (`CSI I`/`CSI O`), bracketed paste (any size, any split, capped), in-band resize (2048).
 * - Replies to probes and fences: DA1/DA2, DECRPM, kitty flags, CPR, DSR, window reports, colour
 *   scheme (2031), XTVERSION/XTGETTCAP/DECRQSS (DCS), OSC and kitty graphics (APC). These come out
 *   as TermReplies and never as keys.
 *
 * The ESC problem. A lone ESC byte is the Escape key, the start of Alt+key, and the start of every
 * sequence. The decoder waits `escTimeoutMs` after the last byte for the rest; if nothing completes
 * the sequence by then, `flush` resolves it as typed keys (Escape, Alt+[, …). Bytes that arrive
 * after the deadline first resolve the stale prefix, so the result never depends on how promptly
 * the host's timer fired. During the reply window (after `expect()`), a started reply gets longer
 * (REPLY_PATIENCE_MS) to finish, so a reply split by a slow link is not read as typing; a started
 * reply that never finishes is dropped as an 'unknown' reply rather than typed. With kitty flag 1
 * on (`setKeyboardModes`), a bare ESC is never a key, so every incomplete prefix gets that patience
 * and is dropped rather than typed.
 *
 * Garbage never wedges it. Every parser resynchronises on bad bytes; as a last line of defence a
 * parser that throws anyway drops what it was reading as an 'unknown' reply, and the unconsumed
 * buffer is committed in a `finally`, so one bad sequence cannot make every later feed throw.
 */

import {
  COMMAND_MODS,
  DECODER_DEFAULTS,
  Mod,
  type DecodedEvent,
  type DecoderKeyboardModes,
  type DecoderOptions,
  type InputDecoder,
  type InputSource,
  type KeyAction,
  type KeyEvent,
  type KeyName,
  type MouseAction,
  type MouseButton,
  type MouseInputEvent,
  type Size,
  type TermReply,
  type TermReplyKind,
  type WheelDirection,
} from '../contracts/index.js';
import { CSI_LETTER_KEYS, LINUX_CONSOLE_FKEYS, SS3_KEYS, TILDE_KEYS, controlKey, keyFromCodePoint, modsFromParam } from './keys.js';
import { STRING_INTRODUCERS, parseStringReply, stringStart, type Plausibility, type StringKind } from './replies.js';
import { bytesToString, codePointBoundary, decodeUtf8At, graphemes, isControlCodePoint } from './utf8.js';
import { createWin32State, decodeWin32Record, type Win32State } from './win32.js';

/**
 * How long a reply that has visibly started (`ESC ] 11 ;`, `ESC P > |`, or any partial sequence
 * during the reply window) may take to finish before it is dropped. Generous, because only replies
 * get it: a typed key never looks like a started reply.
 */
export const REPLY_PATIENCE_MS = 1000;

/**
 * A bracketed paste with no data for this long is ended as if `ESC [ 201 ~` had arrived, so a
 * terminal that loses the end marker cannot swallow all later input as paste.
 */
export const PASTE_IDLE_MS = 2000;

/** Longest CSI sequence accepted (kitty text fields make them long); longer ones are garbage. */
export const MAX_CSI_BYTES = 512;

/** Longest OSC/DCS/APC body accepted. Replies are tiny; a runaway string is garbage. */
export const MAX_STRING_BYTES = 64 * 1024;

/**
 * The cursor-position-report modifier range: `CSI 1;<m> R` with m in 2..16 is Ctrl/Shift/Alt+F3 in
 * legacy xterm input unless a CPR was expected.
 */
const MAX_LEGACY_MOD_PARAM = 16;

/**
 * The visibility report (2033) as Ghostty sends it: `CSI ? 999 ; 1 n` visible, `2 n` hidden. Not
 * yet in any published spec; see the input layer's notes on contract gaps.
 */
const VISIBILITY_REPORT = 999;
/** `CSI ? 997 ; 1|2 n`: colour scheme changed (2031), 1 = dark. */
const COLOR_SCHEME_REPORT = 997;

const ESC = 0x1b;
const EMPTY = new Uint8Array(0);
const PASTE_END = [0x1b, 0x5b, 0x32, 0x30, 0x31, 0x7e] as const;
const encoder = new TextEncoder();

/** A CSI parameter: its sub-parameters (colon-separated), undefined where empty. */
type Param = readonly (number | undefined)[];

/** Mutable view of a readonly event type, for building events field by field. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The engine's decoder: the InputDecoder contract plus paste state for diagnostics. */
export interface StdinDecoder extends InputDecoder {
  /** True while inside a bracketed paste. */
  readonly pasting: boolean;
}

/** Accumulated paste data. */
interface PasteState {
  readonly chunks: Uint8Array[];
  size: number;
  truncated: boolean;
}

/** Last mouse position, for deltas. */
interface MousePos {
  readonly x: number;
  readonly y: number;
  readonly px: number | undefined;
  readonly py: number | undefined;
}

/** Creates a decoder. Options default to DECODER_DEFAULTS. */
export function createStdinDecoder(options: Partial<DecoderOptions> = {}): StdinDecoder {
  return new Decoder({ ...DECODER_DEFAULTS, ...options });
}

class Decoder implements StdinDecoder {
  private readonly escTimeoutMs: number;
  private readonly maxPasteBytes: number;
  private readonly lateReplyWindowMs: number;

  /** Bytes not consumed yet (an incomplete sequence, character or paste terminator). */
  private buf: Uint8Array = EMPTY;
  /** Events produced by the current feed/flush call. */
  private out: DecodedEvent[] = [];
  /** Time of the current call. */
  private now = 0;
  /** When the last non-empty chunk arrived. */
  private lastInputAt = 0;
  /** Set by a parser that stopped because it needs more bytes. */
  private stalled = false;
  private deadlineAt: number | undefined;

  private paste: PasteState | undefined;
  private readonly win32: Win32State = createWin32State();
  private lastMouse: MousePos | undefined;
  /** Button of the last X10/urxvt press: their release reports do not say which button. */
  private legacyMouseButton: MouseButton | undefined;
  private cellPx: Size | undefined;

  /** Kitty flag 1 is on: a bare ESC only ever starts a sequence (see `setKeyboardModes`). */
  private kittyKeys = false;
  /** 9001 may be on: `CSI … _` is a win32-input-mode record. */
  private win32Records = true;

  /** Replies announced by `expect()` and not yet seen. */
  private readonly expected = new Map<TermReplyKind, number>();
  /** Start of the late-reply window; set at the first feed/flush after an `expect()`. */
  private windowStart: number | undefined;
  private windowArmed = false;

  constructor(options: DecoderOptions) {
    this.escTimeoutMs = Math.max(0, options.escTimeoutMs);
    this.maxPasteBytes = Math.max(0, Math.floor(options.maxPasteBytes));
    this.lateReplyWindowMs = Math.max(0, options.lateReplyWindowMs);
  }

  get deadline(): number | undefined {
    return this.deadlineAt;
  }

  get pasting(): boolean {
    return this.paste !== undefined;
  }

  feed(bytes: Uint8Array | string, now: number): readonly DecodedEvent[] {
    this.begin(now);
    // A prefix whose deadline passed is resolved before new bytes can extend it.
    if (this.deadlineAt !== undefined && now >= this.deadlineAt) this.process(true);
    const chunk = typeof bytes === 'string' ? encoder.encode(bytes) : bytes;
    if (chunk.length > 0) {
      this.lastInputAt = now;
      this.buf = concat(this.buf, chunk);
      this.process(false);
    }
    this.updateDeadline();
    return this.out;
  }

  flush(now: number): readonly DecodedEvent[] {
    this.begin(now);
    if (this.deadlineAt !== undefined && now >= this.deadlineAt) this.process(true);
    this.updateDeadline();
    return this.out;
  }

  expect(kind: TermReplyKind, now?: number): void {
    this.expected.set(kind, (this.expected.get(kind) ?? 0) + 1);
    if (now !== undefined) {
      this.windowStart = now;
      this.windowArmed = false;
      return;
    }
    // Without a time the window starts at the decoder's last known time; the next feed or flush
    // pins it to its own time.
    this.windowStart = this.now;
    this.windowArmed = true;
  }

  reset(): void {
    this.buf = EMPTY;
    this.paste = undefined;
    this.win32.down.clear();
    this.win32.highSurrogate = undefined;
    this.legacyMouseButton = undefined;
    this.deadlineAt = undefined;
  }

  setKeyboardModes(modes: DecoderKeyboardModes): void {
    this.kittyKeys = modes.kitty;
    this.win32Records = modes.win32;
    if (!modes.win32) {
      this.win32.down.clear();
      this.win32.highSurrogate = undefined;
    }
  }

  setMousePixels(cellPx: Size | undefined): void {
    this.cellPx = cellPx && cellPx.width > 0 && cellPx.height > 0 ? cellPx : undefined;
    // Positions in the other unit are not comparable; the next report starts fresh deltas.
    this.lastMouse = undefined;
  }

  // ─── Driver ──────────────────────────────────────────────────────────────────────────────────

  private begin(now: number): void {
    this.out = [];
    this.now = now;
    if (this.windowArmed) {
      this.windowStart = now;
      this.windowArmed = false;
    }
  }

  /**
   * Consumes as much of `buf` as possible. With `eof`, no more bytes are coming for what is pending
   * (its deadline passed): every incomplete construct is resolved by its fallback rule.
   */
  private process(eof: boolean): void {
    const b = this.buf;
    const n = b.length;
    let i = 0;
    this.stalled = false;
    // Under kitty flag 1 no prefix is ever resolved as typed keys: it is a sequence cut short.
    const resolveAsKeys = eof && !this.kittyKeys;
    try {
      while (i < n && !this.stalled) {
        const at = i;
        const mark = this.out.length;
        try {
          if (this.paste) {
            i = this.scanPaste(b, i, eof);
            continue;
          }
          const c = b[i]!;
          if (c === ESC) i = this.parseEsc(b, i, resolveAsKeys);
          else if (c < 0x20 || c === 0x7f) i = this.parseControl(b, i);
          else i = this.parseText(b, i, resolveAsKeys);
        } catch {
          // A parser bug met input it could not handle. Never let it take the stream down: drop
          // what it emitted and one byte, and resynchronise.
          this.out.length = mark;
          this.stalled = false;
          this.unknown(b, at, at + 1);
          i = at + 1;
        }
      }
      if (eof && !resolveAsKeys && this.stalled && i < n && !this.paste) {
        this.unknown(b, i, n);
        i = n;
        this.stalled = false;
      }
      if (eof && this.paste && !this.stalled) this.endPaste();
    } finally {
      this.buf = i >= n ? EMPTY : b.slice(i);
    }
  }

  /** Marks the parse as waiting for more bytes at `i`. */
  private need(i: number): number {
    this.stalled = true;
    return i;
  }

  private updateDeadline(): void {
    if (this.paste) {
      this.deadlineAt = this.lastInputAt + PASTE_IDLE_MS;
      return;
    }
    if (this.buf.length === 0) {
      this.deadlineAt = undefined;
      return;
    }
    const patient = this.kittyKeys || this.startedReply() || (this.buf.length >= 2 && this.inWindow(this.lastInputAt));
    this.deadlineAt = this.lastInputAt + (patient ? Math.max(REPLY_PATIENCE_MS, this.escTimeoutMs) : this.escTimeoutMs);
  }

  /** The pending bytes are a string sequence that can only be a reply. */
  private startedReply(): boolean {
    const b = this.buf;
    if (b.length < 3 || b[0] !== ESC) return false;
    const kind = stringKind(b[1]!);
    return kind !== undefined && stringStart(kind, b, 2, b.length, false) === 'yes';
  }

  private inWindow(now: number): boolean {
    return this.windowStart !== undefined && now - this.windowStart <= this.lateReplyWindowMs;
  }

  /** Counts an expected reply as arrived; true when one was expected (within the window). */
  private takeExpected(kind: TermReplyKind): boolean {
    if (!this.inWindow(this.now)) {
      this.expected.clear();
      return false;
    }
    const count = this.expected.get(kind) ?? 0;
    if (count === 0) return false;
    if (count === 1) this.expected.delete(kind);
    else this.expected.set(kind, count - 1);
    return true;
  }

  // ─── Text and controls ───────────────────────────────────────────────────────────────────────

  private parseControl(b: Uint8Array, i: number): number {
    const c = b[i]!;
    // CR LF in one chunk (Windows line endings outside a bracketed paste) is one Enter.
    if (c === 0x0d && b[i + 1] === 0x0a) {
      this.emitKey('enter', 0, 'legacy');
      return i + 2;
    }
    const k = controlKey(c);
    if (k) this.emitKey(k.key, k.mods, 'legacy');
    return i + 1;
  }

  /** A run of printable characters, up to the next control byte or invalid/incomplete UTF-8. */
  private parseText(b: Uint8Array, i: number, eof: boolean): number {
    const n = b.length;
    let j = i;
    let ascii = true;
    let stop: 'end' | 'invalid' | 'incomplete' = 'end';
    while (j < n) {
      const c = b[j]!;
      if (c >= 0x20 && c < 0x7f) {
        j++;
        continue;
      }
      if (c < 0x80) break; // control or ESC: the main loop handles it
      const r = decodeUtf8At(b, j, n);
      if (r.kind === 'incomplete') {
        stop = 'incomplete';
        break;
      }
      if (r.kind === 'invalid' || isControlCodePoint(r.cp)) {
        stop = 'invalid';
        break;
      }
      ascii = false;
      j += r.length;
    }
    if (j > i) this.emitText(b, i, j, ascii);
    if (stop === 'invalid' && j === i) return i + 1; // drop one bad byte and resynchronise
    if (stop === 'incomplete' && j === i) return eof ? n : this.need(i);
    return j;
  }

  private emitText(b: Uint8Array, from: number, to: number, ascii: boolean): void {
    if (ascii) {
      for (let k = from; k < to; k++) this.emitPrintable(String.fromCharCode(b[k]!), 0);
      return;
    }
    for (const g of graphemes(bytesToString(b, from, to))) {
      if (g.length === 1 && g.charCodeAt(0) < 0x7f) this.emitPrintable(g, 0);
      else this.emitKey('unidentified', 0, 'legacy', { text: g });
    }
  }

  /** A printable ASCII character typed under legacy input, with optional Alt from an ESC prefix. */
  private emitPrintable(ch: string, extraMods: number): void {
    let key: KeyName = ch;
    let mods = extraMods;
    if (ch === ' ') key = 'space';
    else if (ch >= 'A' && ch <= 'Z') {
      key = ch.toLowerCase();
      mods |= Mod.Shift;
    }
    const text = (mods & COMMAND_MODS) === 0 ? ch : undefined;
    this.emitKey(key, mods, 'legacy', text !== undefined ? { text } : {});
  }

  // ─── ESC ─────────────────────────────────────────────────────────────────────────────────────

  private parseEsc(b: Uint8Array, i: number, eof: boolean): number {
    const n = b.length;
    if (i + 1 >= n) {
      if (!eof) return this.need(i);
      this.emitKey('escape', 0, 'legacy');
      return i + 1;
    }
    const c = b[i + 1]!;
    switch (c) {
      case 0x5b: // [
        return this.parseCsi(b, i, i + 2, eof, 0);
      case 0x4f: // O
        return this.parseSs3(b, i, i + 2, eof, 0);
      case 0x5d: // ]
        return this.parseString(b, i, 'osc', eof);
      case 0x50: // P
        return this.parseString(b, i, 'dcs', eof);
      case 0x5f: // _
        return this.parseString(b, i, 'apc', eof);
      case ESC: {
        // rxvt sends Alt+<sequence key> as ESC + the sequence: ESC ESC [ A is Alt+Up.
        if (i + 2 >= n) {
          if (!eof) return this.need(i);
          this.emitKey('escape', Mod.Alt, 'legacy');
          return i + 2;
        }
        const d = b[i + 2]!;
        if (d === 0x5b) return this.parseAltCsi(b, i, eof);
        if (d === 0x4f) return this.parseSs3(b, i + 1, i + 3, eof, Mod.Alt, i);
        // ESC then a string reply (OSC, DCS, APC): a real Escape press that landed in the same read
        // as a reply. Type the Escape and parse the reply from its own ESC, never as keys.
        if (stringKind(d) !== undefined) {
          this.emitKey('escape', 0, 'legacy');
          return i + 1;
        }
        this.emitKey('escape', Mod.Alt, 'legacy');
        return i + 2;
      }
      default:
        return this.parseAltKey(b, i, eof);
    }
  }

  /**
   * `ESC ESC [ …`: rxvt's Alt+<key> when the inner CSI is a key. When it is anything a terminal
   * sends by itself (a reply, mouse, focus, paste, resize), the first ESC was a real Escape press
   * that arrived in the same read: emit it as a plain Escape, then the event.
   */
  private parseAltCsi(b: Uint8Array, i: number, eof: boolean): number {
    const mark = this.out.length;
    const pasting = this.paste !== undefined;
    const end = this.parseCsi(b, i + 1, i + 3, eof, Mod.Alt, i);
    if (this.stalled) return end;
    const startedPaste = !pasting && this.paste !== undefined;
    let keysOnly = !startedPaste;
    for (let k = mark; k < this.out.length && keysOnly; k++) keysOnly = this.out[k]!.type === 'key';
    if (keysOnly && this.out.length > mark) return end;
    const tail = this.out.splice(mark);
    this.emitKey('escape', 0, 'legacy');
    for (const event of tail) this.out.push(event);
    return end;
  }

  /** ESC + a key: Alt+key in legacy input (`ESC a`, `ESC \r`, `ESC \x01`, `ESC é`). */
  private parseAltKey(b: Uint8Array, i: number, eof: boolean): number {
    const c = b[i + 1]!;
    if (c < 0x20 || c === 0x7f) {
      const k = controlKey(c);
      if (k) this.emitKey(k.key, k.mods | Mod.Alt, 'legacy');
      return i + 2;
    }
    if (c < 0x80) {
      this.emitPrintable(String.fromCharCode(c), Mod.Alt);
      return i + 2;
    }
    const r = decodeUtf8At(b, i + 1, b.length);
    if (r.kind === 'incomplete' && !eof) return this.need(i);
    if (r.kind !== 'ok' || isControlCodePoint(r.cp)) {
      this.emitKey('escape', 0, 'legacy');
      return i + 1;
    }
    this.emitKey('unidentified', Mod.Alt, 'legacy');
    return i + 1 + r.length;
  }

  /** The fallback for an introducer that turned out not to start a sequence: Alt + that key. */
  private emitAltIntroducer(byte: number): void {
    this.emitPrintable(String.fromCharCode(byte), Mod.Alt);
  }

  // ─── SS3 ─────────────────────────────────────────────────────────────────────────────────────

  /** `ESC O [digits] <final>`: application-mode cursor keys, F1–F4, keypad (and rxvt Ctrl+arrows). */
  private parseSs3(b: Uint8Array, start: number, j: number, eof: boolean, altMods: number, needAt = start): number {
    const n = b.length;
    let k = j;
    while (k < n && ((b[k]! >= 0x30 && b[k]! <= 0x39) || b[k] === 0x3b)) k++;
    if (k >= n) {
      if (!eof) return this.need(needAt);
      this.emitAltIntroducer(0x4f);
      return j;
    }
    const entry = SS3_KEYS.get(String.fromCharCode(b[k]!));
    if (!entry) {
      if (k === j) {
        this.emitAltIntroducer(0x4f);
        return j;
      }
      this.unknown(b, start, k + 1);
      return k + 1;
    }
    // Old xterm and Konsole put the modifier in SS3 (`ESC O 2 P` is Shift+F1); take the last number.
    const params = bytesToString(b, j, k).split(';');
    const mods = k > j ? modsFromParam(Number(params[params.length - 1])) : 0;
    this.emitKey(entry.key, entry.mods | mods | altMods, 'legacy');
    return k + 1;
  }

  // ─── CSI ─────────────────────────────────────────────────────────────────────────────────────

  /**
   * `start` is the ESC of the CSI; `needAt` is where to resume when more bytes are needed (the outer
   * ESC for rxvt's `ESC ESC [ …`, so the Alt prefix is not lost across chunks).
   */
  private parseCsi(b: Uint8Array, start: number, j: number, eof: boolean, altMods: number, needAt = start): number {
    const n = b.length;
    if (j >= n) {
      if (!eof) return this.need(needAt);
      this.emitAltIntroducer(0x5b);
      return j;
    }
    const first = b[j]!;
    if (first === 0x5b) {
      // Linux console F1–F5: CSI [ A … CSI [ E.
      if (j + 1 >= n) {
        if (!eof) return this.need(needAt);
        this.unknown(b, start, n);
        return n;
      }
      const key = LINUX_CONSOLE_FKEYS.get(String.fromCharCode(b[j + 1]!));
      if (key) this.emitKey(key, altMods, 'legacy');
      else this.unknown(b, start, j + 2);
      return j + 2;
    }
    if (first === 0x4d) {
      // X10 mouse: CSI M Cb Cx Cy, three raw bytes (only when SGR mouse is unavailable).
      if (j + 3 >= n) {
        if (!eof) return this.need(needAt);
        this.unknown(b, start, n);
        return n;
      }
      this.legacyMouse(b[j + 1]! - 32, b[j + 2]! - 33, b[j + 3]! - 33);
      return j + 4;
    }
    let k = j;
    while (k < n && b[k]! >= 0x30 && b[k]! <= 0x3f) k++;
    const paramEnd = k;
    while (k < n && b[k]! >= 0x20 && b[k]! <= 0x2f) k++;
    if (k - start > MAX_CSI_BYTES) {
      this.unknown(b, start, k);
      return k;
    }
    // rxvt ends modified keys with '$' (Shift), which ECMA-48 calls an intermediate byte. It is a
    // final unless a real final follows straight away: only DECRPM uses '$' as an intermediate ('$y').
    const rxvtDollar = k === paramEnd + 1 && b[paramEnd] === 0x24;
    if (k >= n) {
      if (!eof) return this.need(needAt);
      if (rxvtDollar) {
        this.dispatchCsi(b, start, j, paramEnd, '', '$', k, altMods);
        return k;
      }
      this.unknown(b, start, k);
      return k;
    }
    const f = b[k]!;
    if (f < 0x40 || f > 0x7e || (rxvtDollar && f !== 0x79)) {
      if (rxvtDollar) {
        this.dispatchCsi(b, start, j, paramEnd, '', '$', paramEnd + 1, altMods);
        return paramEnd + 1;
      }
      // A control byte, ESC or 8-bit byte inside a CSI: garbage. Resynchronise at that byte.
      this.unknown(b, start, k);
      return k;
    }
    this.dispatchCsi(b, start, j, paramEnd, bytesToString(b, paramEnd, k), String.fromCharCode(f), k + 1, altMods);
    return k + 1;
  }

  /**
   * Interprets a complete CSI. Whatever its parameters hold, it never throws: a sequence its
   * interpreter cannot handle is dropped whole as an 'unknown' reply (the stream goes on).
   */
  private dispatchCsi(b: Uint8Array, start: number, j: number, paramEnd: number, inter: string, final: string, end: number, altMods: number): void {
    const mark = this.out.length;
    try {
      this.interpretCsi(b, start, j, paramEnd, inter, final, end, altMods);
    } catch {
      this.out.length = mark;
      this.unknown(b, start, end);
    }
  }

  /** Interprets a complete CSI: parameters `b[j, paramEnd)`, then `inter`, then `final`, ending before `end`. */
  private interpretCsi(b: Uint8Array, start: number, j: number, paramEnd: number, inter: string, final: string, end: number, altMods: number): void {
    let prefix = '';
    let p = j;
    if (p < paramEnd && b[p]! >= 0x3c && b[p]! <= 0x3f) prefix = String.fromCharCode(b[p++]!);
    const fields = parseParams(b, p, paramEnd);
    const raw = (): string => bytesToString(b, start, end);

    if (prefix === '<') {
      if (inter === '' && (final === 'M' || final === 'm')) this.sgrMouse(fields, final === 'm', raw);
      else this.unknownRaw(raw());
      return;
    }
    if (prefix === '?') return this.privateReply(fields, inter, final, raw);
    if (prefix === '>') {
      if (final === 'c' && inter === '') this.reply({ type: 'reply', kind: 'da2', params: numbers(fields), time: this.now });
      else this.unknownRaw(raw());
      return;
    }
    if (prefix !== '') return this.unknownRaw(raw());
    if (inter !== '') return this.unknownRaw(raw()); // ANSI-mode DECRPM and the like: never asked for

    switch (final) {
      case 'u':
        return this.csiU(fields, altMods, raw);
      case '~':
      case '$':
      case '^':
      case '@':
        return this.tildeKey(fields, final, altMods, raw);
      case '_':
        // Only a terminal in 9001 sends these; anywhere else `CSI … _` is noise.
        if (!this.win32Records) return this.unknownRaw(raw());
        for (const ev of decodeWin32Record(fields.map((f) => f[0]), this.win32, this.now)) this.out.push(ev);
        return;
      case 'I':
      case 'O':
        if (fields.length === 0) this.out.push({ type: 'focus', focused: final === 'I', time: this.now });
        else this.unknownRaw(raw());
        return;
      case 'R':
        return this.cprOrF3(fields, altMods);
      case 'n':
        this.reply({ type: 'reply', kind: 'dsr', status: fields[0]?.[0] ?? 0, time: this.now });
        return;
      case 't':
        return this.windowReport(fields, raw);
      case 'M':
        // urxvt 1015: CSI Cb ; Cx ; Cy M in decimal.
        if (fields.length === 3) {
          const [cb, x, y] = [fields[0]![0], fields[1]![0], fields[2]![0]];
          if (cb !== undefined && x !== undefined && y !== undefined) return this.legacyMouse(cb - 32, x - 1, y - 1);
        }
        return this.unknownRaw(raw());
      default: {
        const entry = CSI_LETTER_KEYS.get(final);
        if (!entry) return this.unknownRaw(raw());
        const { mods, action, kitty } = keyModsAndAction(fields);
        this.emitKey(entry.key, entry.mods | mods | altMods, kitty ? 'kitty' : 'legacy', {}, action);
      }
    }
  }

  /** `CSI ? …` replies: DA1, kitty flags, DECRPM, DECXCPR, colour scheme and visibility reports. */
  private privateReply(fields: readonly Param[], inter: string, final: string, raw: () => string): void {
    const now = this.now;
    if (inter === '$' && final === 'y') {
      const mode = fields[0]?.[0];
      const value = fields[1]?.[0] ?? 0;
      if (mode === undefined) return this.unknownRaw(raw());
      const v = value >= 0 && value <= 4 ? (value as 0 | 1 | 2 | 3 | 4) : 0;
      return this.reply({ type: 'reply', kind: 'decrpm', mode, value: v, time: now });
    }
    if (inter !== '') return this.unknownRaw(raw());
    switch (final) {
      case 'c':
        return this.reply({ type: 'reply', kind: 'da1', attrs: numbers(fields), time: now });
      case 'u':
        return this.reply({ type: 'reply', kind: 'kittyKeyboard', flags: fields[0]?.[0] ?? 0, time: now });
      case 'R': {
        const row = fields[0]?.[0];
        const col = fields[1]?.[0];
        if (row === undefined || col === undefined) return this.unknownRaw(raw());
        return this.reply({ type: 'reply', kind: 'cpr', row: Math.max(0, row - 1), col: Math.max(0, col - 1), time: now });
      }
      case 'n': {
        const code = fields[0]?.[0];
        const value = fields[1]?.[0];
        if (code === COLOR_SCHEME_REPORT && (value === 1 || value === 2)) return this.reply({ type: 'reply', kind: 'colorScheme', dark: value === 1, time: now });
        if (code === VISIBILITY_REPORT && (value === 1 || value === 2)) {
          this.out.push({ type: 'visibility', visible: value === 1, time: now });
          return;
        }
        return this.unknownRaw(raw());
      }
      default:
        return this.unknownRaw(raw());
    }
  }

  /** `CSI code[:shifted[:base]] [; mods[:event] [; text]] u`: kitty keys, tmux and modifyOtherKeys format 1. */
  private csiU(fields: readonly Param[], altMods: number, raw: () => string): void {
    const ev = csiUKey(fields, altMods, this.now, 'kitty');
    if (ev) this.out.push(ev);
    else this.unknownRaw(raw());
  }

  /** `CSI n [; mods[:event]] ~` and rxvt's `$ ^ @` endings; also paste start and modifyOtherKeys. */
  private tildeKey(fields: readonly Param[], final: string, altMods: number, raw: () => string): void {
    const num = fields[0]?.[0];
    if (final === '~' && num === 200 && fields.length === 1) {
      this.paste = { chunks: [], size: 0, truncated: false };
      return;
    }
    if (final === '~' && num === 201 && fields.length === 1) return; // a stray end marker
    if (final === '~' && num === 27 && fields.length >= 3) {
      // xterm modifyOtherKeys (formatOtherKeys 0): CSI 27 ; mods ; code ~
      const ev = csiUKey([fields[2]!, fields[1]!], altMods, this.now, 'legacy');
      if (ev) this.out.push(ev);
      else this.unknownRaw(raw());
      return;
    }
    const key = num === undefined ? undefined : TILDE_KEYS.get(num);
    if (key === undefined) return this.unknownRaw(raw());
    const { mods, action, kitty } = keyModsAndAction(fields.length >= 2 ? fields : []);
    const rxvt = final === '$' ? Mod.Shift : final === '^' ? Mod.Ctrl : final === '@' ? Mod.Ctrl | Mod.Shift : 0;
    this.emitKey(key, mods | rxvt | altMods, kitty ? 'kitty' : 'legacy', {}, action);
  }

  /**
   * `CSI r ; c R` is a cursor position report when one was expected, and Ctrl/Shift/Alt+F3 in legacy
   * xterm input otherwise (`CSI 1 ; m R`, m ≤ 16). Other shapes cannot be F3 and are CPRs.
   */
  private cprOrF3(fields: readonly Param[], altMods: number): void {
    const row = fields[0]?.[0];
    const col = fields[1]?.[0];
    const hasEvent = fields[1]?.[1] !== undefined;
    if (fields.length === 2 && row !== undefined && col !== undefined && !hasEvent) {
      const keyShape = row === 1 && col >= 2 && col <= MAX_LEGACY_MOD_PARAM;
      if (this.takeExpected('cpr') || !keyShape) {
        // Pushed directly: the expectation was already counted.
        this.out.push({ type: 'reply', kind: 'cpr', row: Math.max(0, row - 1), col: Math.max(0, col - 1), time: this.now });
        return;
      }
    }
    const { mods, action, kitty } = keyModsAndAction(fields);
    this.emitKey('f3', mods | altMods, kitty ? 'kitty' : 'legacy', {}, action);
  }

  /** `CSI Ps ; … t`: in-band resize (48, from 2048) or a window report (4, 6, 8, …). */
  private windowReport(fields: readonly Param[], raw: () => string): void {
    const op = fields[0]?.[0];
    if (op === undefined) return this.unknownRaw(raw());
    const params = numbers(fields.slice(1));
    if (op === 48) {
      const [rows, cols, heightPx, widthPx] = params;
      if (rows === undefined || cols === undefined) return this.unknownRaw(raw());
      this.out.push({
        type: 'resize',
        cols,
        rows,
        ...(widthPx !== undefined && widthPx > 0 ? { widthPx } : {}),
        ...(heightPx !== undefined && heightPx > 0 ? { heightPx } : {}),
        time: this.now,
      });
      return;
    }
    this.reply({ type: 'reply', kind: 'window', op, params, time: this.now });
  }

  // ─── Strings: OSC, DCS, APC ──────────────────────────────────────────────────────────────────

  private parseString(b: Uint8Array, start: number, kind: StringKind, eof: boolean): number {
    const n = b.length;
    const bodyStart = start + 2;
    let k = bodyStart;
    let termAt = -1;
    let termLen = 0;
    let abortAt = -1;
    while (k < n) {
      const c = b[k]!;
      if (c === 0x07 && kind === 'osc') {
        termAt = k;
        termLen = 1;
        break;
      }
      if (c === ESC) {
        if (k + 1 >= n) break; // maybe the first half of ST
        if (b[k + 1] === 0x5c) {
          termAt = k;
          termLen = 2;
        } else {
          abortAt = k;
        }
        break;
      }
      k++;
    }
    const bodyEnd = termAt >= 0 ? termAt : abortAt >= 0 ? abortAt : k;
    const plausible: Plausibility = stringStart(kind, b, bodyStart, bodyEnd, termAt >= 0 || abortAt >= 0);
    const introducer = STRING_INTRODUCERS[kind];
    if (plausible === 'no') {
      this.emitAltIntroducer(introducer);
      return bodyStart;
    }
    if (termAt >= 0) {
      this.reply(parseStringReply(kind, b.subarray(bodyStart, termAt), bytesToString(b, start, termAt + termLen), this.now));
      return termAt + termLen;
    }
    if (abortAt >= 0) {
      // Cut short by another sequence: a reply that started is dropped, a guess is typed keys.
      if (plausible === 'maybe') {
        this.emitAltIntroducer(introducer);
        return bodyStart;
      }
      this.unknown(b, start, abortAt);
      return abortAt;
    }
    if (bodyEnd - bodyStart > MAX_STRING_BYTES) {
      this.unknown(b, start, n);
      return n;
    }
    if (!eof) return this.need(start);
    if (plausible === 'yes' || this.inWindow(this.now)) {
      this.unknown(b, start, n);
      return n;
    }
    this.emitAltIntroducer(introducer);
    return bodyStart;
  }

  // ─── Paste ───────────────────────────────────────────────────────────────────────────────────

  /** Inside a bracketed paste: everything up to `ESC [ 201 ~` is literal text. */
  private scanPaste(b: Uint8Array, i: number, eof: boolean): number {
    const n = b.length;
    let from = i;
    for (;;) {
      const e = b.indexOf(ESC, from);
      if (e < 0) {
        this.appendPaste(b, i, n);
        return n;
      }
      let m = 0;
      while (m < PASTE_END.length && e + m < n && b[e + m] === PASTE_END[m]) m++;
      if (m === PASTE_END.length) {
        this.appendPaste(b, i, e);
        this.endPaste();
        return e + PASTE_END.length;
      }
      if (e + m >= n && !eof) {
        // Possibly the start of the end marker, split across chunks: keep it pending.
        this.appendPaste(b, i, e);
        return this.need(e);
      }
      from = e + 1;
    }
  }

  private appendPaste(b: Uint8Array, from: number, to: number): void {
    const p = this.paste!;
    if (to <= from) return;
    const room = this.maxPasteBytes - p.size;
    if (room <= 0) {
      p.truncated = true;
      return;
    }
    const take = Math.min(room, to - from);
    if (take < to - from) p.truncated = true;
    p.chunks.push(b.slice(from, from + take));
    p.size += take;
  }

  private endPaste(): void {
    const p = this.paste!;
    this.paste = undefined;
    let all = concatAll(p.chunks, p.size);
    if (p.truncated) all = all.subarray(0, codePointBoundary(all));
    this.out.push({ type: 'paste', text: bytesToString(all), truncated: p.truncated, time: this.now });
  }

  // ─── Mouse ───────────────────────────────────────────────────────────────────────────────────

  /** SGR 1006 (`CSI < b ; x ; y M|m`), cell or pixel (1016) coordinates. */
  private sgrMouse(fields: readonly Param[], release: boolean, raw: () => string): void {
    const cb = fields[0]?.[0];
    const x = fields[1]?.[0];
    const y = fields[2]?.[0];
    if (cb === undefined || x === undefined || y === undefined || fields.length !== 3) return this.unknownRaw(raw());
    const decoded = decodeButtons(cb, release);
    if (!decoded) return;
    const mods = mouseMods(cb);
    if (this.cellPx) {
      const px = Math.max(0, x - 1);
      const py = Math.max(0, y - 1);
      this.emitMouse(decoded.action, decoded.button, decoded.wheel, Math.floor(px / this.cellPx.width), Math.floor(py / this.cellPx.height), px, py, mods);
    } else {
      this.emitMouse(decoded.action, decoded.button, decoded.wheel, Math.max(0, x - 1), Math.max(0, y - 1), undefined, undefined, mods);
    }
  }

  /** X10 and urxvt reports: zero-based cells already; a release does not name its button. */
  private legacyMouse(cb: number, x: number, y: number): void {
    if (cb < 0) return;
    const low = cb & 3;
    const motion = (cb & 32) !== 0;
    const wheel = (cb & 64) !== 0;
    let decoded: DecodedButtons | undefined;
    if (!wheel && !motion && low === 3) {
      decoded = { action: 'up', button: this.legacyMouseButton ?? 'none', wheel: undefined };
      this.legacyMouseButton = undefined;
    } else {
      decoded = decodeButtons(cb, false);
      if (decoded?.action === 'down') this.legacyMouseButton = decoded.button;
    }
    if (decoded) this.emitMouse(decoded.action, decoded.button, decoded.wheel, Math.max(0, x), Math.max(0, y), undefined, undefined, mouseMods(cb));
  }

  private emitMouse(
    action: MouseAction,
    button: MouseButton,
    wheel: WheelDirection | undefined,
    x: number,
    y: number,
    px: number | undefined,
    py: number | undefined,
    mods: number,
  ): void {
    const last = this.lastMouse;
    const dx = last ? x - last.x : 0;
    const dy = last ? y - last.y : 0;
    const dpx = px === undefined ? undefined : last?.px !== undefined ? px - last.px : 0;
    const dpy = py === undefined ? undefined : last?.py !== undefined ? py - last.py : 0;
    this.lastMouse = { x, y, px, py };
    const prev = this.out[this.out.length - 1];
    if (action === 'wheel' && prev?.type === 'mouse' && prev.action === 'wheel' && prev.wheel === wheel && prev.mods === mods) {
      // One trackpad swipe sends dozens of reports per chunk: merge them into notches.
      this.out[this.out.length - 1] = mouseEvent('wheel', 'none', wheel, (prev.notches ?? 1) + 1, x, y, px, py, prev.dx + dx, prev.dy + dy, addOpt(prev.dpx, dpx), addOpt(prev.dpy, dpy), mods, this.now);
      return;
    }
    this.out.push(mouseEvent(action, button, wheel, action === 'wheel' ? 1 : undefined, x, y, px, py, dx, dy, dpx, dpy, mods, this.now));
  }

  // ─── Output helpers ──────────────────────────────────────────────────────────────────────────

  private emitKey(key: KeyName, mods: number, source: InputSource, extra: { readonly text?: string; readonly shifted?: string } = {}, action: KeyAction = 'press'): void {
    const ev: Mutable<KeyEvent> = { type: 'key', action, key, code: key, mods, source, time: this.now };
    if (extra.shifted !== undefined) ev.shifted = extra.shifted;
    if (extra.text !== undefined && action !== 'release') ev.text = extra.text;
    this.out.push(ev);
  }

  private reply(reply: TermReply): void {
    if (reply.kind !== 'unknown') this.takeExpected(reply.kind);
    this.out.push(reply);
  }

  private unknown(b: Uint8Array, from: number, to: number): void {
    this.unknownRaw(bytesToString(b, from, to));
  }

  private unknownRaw(raw: string): void {
    this.out.push({ type: 'reply', kind: 'unknown', raw, time: this.now });
  }
}

// ─── Pure helpers ──────────────────────────────────────────────────────────────────────────────

function stringKind(byte: number): StringKind | undefined {
  return byte === 0x5d ? 'osc' : byte === 0x50 ? 'dcs' : byte === 0x5f ? 'apc' : undefined;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function concatAll(chunks: readonly Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Parses CSI parameter bytes (`1;5:3`, `97:65:97;2`) into fields of sub-parameters. An empty field
 * or sub-parameter is undefined; a field with anything but digits and colons is undefined too.
 * No parameter bytes at all gives no fields.
 */
function parseParams(b: Uint8Array, from: number, to: number): Param[] {
  if (from >= to) return [];
  const fields: Param[] = [];
  let sub: (number | undefined)[] = [];
  let value: number | undefined;
  let bad = false;
  const endSub = (): void => {
    sub.push(bad ? undefined : value);
    value = undefined;
    bad = false;
  };
  for (let k = from; k < to; k++) {
    const c = b[k]!;
    if (c >= 0x30 && c <= 0x39) {
      // Clamp instead of overflowing: no legitimate parameter is anywhere near this.
      value = Math.min(0x7fffffff, (value ?? 0) * 10 + (c - 0x30));
    } else if (c === 0x3a) {
      endSub();
    } else if (c === 0x3b) {
      endSub();
      fields.push(sub);
      sub = [];
    } else {
      bad = true;
    }
  }
  endSub();
  fields.push(sub);
  return fields;
}

/** The main value of every field, skipping empty ones. */
function numbers(fields: readonly Param[]): number[] {
  const out: number[] = [];
  for (const f of fields) if (f[0] !== undefined) out.push(f[0]);
  return out;
}

/**
 * Modifiers and event type from `CSI 1 ; mods[:event] X`, or the old one-parameter form
 * (`CSI 5 D` for Ctrl+Left). `kitty` is true when an event type was present, which only the kitty
 * protocol sends.
 */
function keyModsAndAction(fields: readonly Param[]): { mods: number; action: KeyAction; kitty: boolean } {
  if (fields.length >= 2) {
    const event = fields[1]![1];
    return { mods: modsFromParam(fields[1]![0] ?? 1), action: eventAction(event), kitty: event !== undefined };
  }
  if (fields.length === 1) {
    const v = fields[0]![0];
    if (v !== undefined && v > 1) return { mods: modsFromParam(v), action: 'press', kitty: false };
  }
  return { mods: 0, action: 'press', kitty: false };
}

function eventAction(event: number | undefined): KeyAction {
  return event === 2 ? 'repeat' : event === 3 ? 'release' : 'press';
}

/**
 * A key from `[code:shifted:base, mods:event, text]` fields (CSI u). Upper-case letter codes (tmux,
 * modifyOtherKeys) are normalised to the lower-case key with Shift, as the contract names keys.
 */
function csiUKey(fields: readonly Param[], altMods: number, time: number, source: InputSource): KeyEvent | undefined {
  const keyField = fields[0] ?? [];
  const codeNum = keyField[0];
  if (codeNum === undefined) return undefined;
  let key = keyFromCodePoint(codeNum);
  if (key === undefined) return undefined;
  let mods = modsFromParam(fields[1]?.[0] ?? 1) | altMods;
  const action = eventAction(fields[1]?.[1]);
  let shifted = printableFromCodePoint(keyField[1]);
  if (key.length === 1 && key >= 'A' && key <= 'Z') {
    shifted ??= key;
    key = key.toLowerCase();
    mods |= Mod.Shift;
  }
  const baseNum = keyField[2];
  const code = (baseNum !== undefined ? keyFromCodePoint(baseNum) : undefined) ?? key;
  let text: string | undefined;
  const textField = fields[2];
  if (textField && action !== 'release') {
    let s = '';
    for (const cp of textField) {
      if (cp !== undefined && cp >= 0x20 && cp <= 0x10ffff && !isControlCodePoint(cp) && !(cp >= 0xd800 && cp <= 0xdfff)) s += String.fromCodePoint(cp);
    }
    if (s !== '') text = s;
  }
  const ev: Mutable<KeyEvent> = { type: 'key', action, key, code, mods, source, time };
  if (shifted !== undefined) ev.shifted = shifted;
  if (text !== undefined) ev.text = text;
  return ev;
}

function printableFromCodePoint(cp: number | undefined): string | undefined {
  if (cp === undefined || cp < 0x20 || cp > 0x10ffff || isControlCodePoint(cp) || (cp >= 0xd800 && cp <= 0xdfff)) return undefined;
  if (cp >= 57344 && cp <= 63743) return undefined;
  return String.fromCodePoint(cp);
}

interface DecodedButtons {
  readonly action: MouseAction;
  readonly button: MouseButton;
  readonly wheel: WheelDirection | undefined;
}

const WHEEL_DIRECTIONS: readonly WheelDirection[] = ['up', 'down', 'left', 'right'];
const BASIC_BUTTONS: readonly MouseButton[] = ['left', 'middle', 'right', 'none'];
const EXTRA_BUTTONS: readonly MouseButton[] = ['back', 'forward', 'none', 'none'];

/**
 * The SGR button byte: low two bits pick the button, +4 Shift, +8 Alt, +16 Ctrl, +32 motion,
 * +64 wheel (64–67: up, down, left, right), +128 buttons 8–11 (back, forward). Returns undefined for
 * reports that mean nothing (a wheel "release", which some terminals send).
 */
function decodeButtons(cb: number, release: boolean): DecodedButtons | undefined {
  const low = cb & 3;
  if (cb & 64) {
    if (release || cb & 128) return undefined;
    return { action: 'wheel', button: 'none', wheel: WHEEL_DIRECTIONS[low]! };
  }
  const button = (cb & 128 ? EXTRA_BUTTONS : BASIC_BUTTONS)[low]!;
  if (cb & 32) return { action: button === 'none' ? 'move' : 'drag', button, wheel: undefined };
  if (button === 'none') return release ? undefined : { action: 'move', button, wheel: undefined };
  return { action: release ? 'up' : 'down', button, wheel: undefined };
}

function mouseMods(cb: number): number {
  let mods = 0;
  if (cb & 4) mods |= Mod.Shift;
  if (cb & 8) mods |= Mod.Alt;
  if (cb & 16) mods |= Mod.Ctrl;
  return mods;
}

function addOpt(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

function mouseEvent(
  action: MouseAction,
  button: MouseButton,
  wheel: WheelDirection | undefined,
  notches: number | undefined,
  x: number,
  y: number,
  px: number | undefined,
  py: number | undefined,
  dx: number,
  dy: number,
  dpx: number | undefined,
  dpy: number | undefined,
  mods: number,
  time: number,
): MouseInputEvent {
  const ev: Mutable<MouseInputEvent> = { type: 'mouse', action, button, x, y, dx, dy, mods, time };
  if (wheel !== undefined) ev.wheel = wheel;
  if (notches !== undefined) ev.notches = notches;
  if (px !== undefined) ev.px = px;
  if (py !== undefined) ev.py = py;
  if (dpx !== undefined) ev.dpx = dpx;
  if (dpy !== undefined) ev.dpy = dpy;
  return ev;
}
