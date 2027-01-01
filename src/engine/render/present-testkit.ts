/**
 * Test support for the presenter: a correctness oracle built on
 * `@xterm/headless` 6, a scripted sink that can hold frames back (to exercise superseding), and a
 * seeded generator of random surface content.
 *
 * The oracle feeds the presenter's bytes to a real terminal emulator and compares the emulated
 * screen with the Surface cell by cell: glyph, width, colours (after the presenter's quantizer),
 * every attribute, underline style and colour, and OSC 8 links. Its width rules are registered from
 * the engine's own `TextMeasure`, so emulator and Surface agree on where each glyph lands; real
 * terminals differ among themselves on emoji widths, which is the glyph tiers' business, not the
 * presenter's.
 *
 * Not part of the runtime: only tests import this module.
 */

import { createRequire } from 'node:module';
import type { IUnicodeVersionProvider, Terminal as XTerminal } from '@xterm/headless';
import type { TerminalCaps } from '../contracts/caps.js';
import { ColorKind, type Color, type Quantizer, ansi, indexed, rgb } from '../contracts/color.js';
import type { Rng } from '../contracts/rng.js';
import {
  Attr,
  CELL_WORDS,
  META_CONTINUATION,
  META_WIDE,
  UNDERLINE_MASK,
  UnderlineStyle,
  graphemeIdOf,
  isGraphemeRef,
  metaLink,
  underline,
  type RootSurface,
  type Style,
  type SurfaceStorage,
} from '../contracts/surface.js';
import type { FrameSink } from './present-sink.js';
import { buildAttrMap } from './present-sgr.js';
import type { TextMeasure } from './text-measure.js';

export { testCaps, type TestCapsOverrides } from './present-fixture.js';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless') as typeof import('@xterm/headless');

// ─── The oracle ──────────────────────────────────────────────────────────────────────────────────

/** xterm.js unicode state: the previous code point was a ZWJ, or an unpaired regional indicator. */
const STATE_ZWJ = 1;
const STATE_RI = 2;

/**
 * An xterm.js width provider that follows the engine's measure, including the cluster rules a
 * grapheme-clustering terminal applies (ZWJ sequences, VS16, skin-tone modifiers, flags, keycaps),
 * for the clusters the property tests generate.
 */
function measureProvider(measure: TextMeasure): IUnicodeVersionProvider {
  const u = measure.unicode;
  const wcwidth = (cp: number): 0 | 1 | 2 => measure.codePointWidth(cp);
  return {
    version: 'sudocade-measure',
    wcwidth,
    charProperties(cp: number, preceding: number): number {
      const prevState = preceding >> 3;
      const prevWidth = (preceding >> 1) & 3;
      let width: number = wcwidth(cp);
      let join = false;
      let state = 0;
      const isRi = cp >= 0x1f1e6 && cp <= 0x1f1ff;
      if (preceding !== 0 && prevWidth > 0) {
        if (prevState === STATE_ZWJ && u.zwjJoined) {
          join = true;
          width = Math.max(prevWidth, width);
        } else if (cp === 0xfe0f) {
          join = true;
          width = u.vs16Wide ? 2 : prevWidth;
        } else if (cp >= 0x1f3fb && cp <= 0x1f3ff) {
          join = true;
          width = 2;
        } else if (isRi && prevState === STATE_RI) {
          join = true;
          width = 2;
        } else if (width === 0) {
          join = true;
          width = prevWidth;
        }
      }
      if (cp === 0x200d) state = STATE_ZWJ;
      else if (isRi && !join) state = STATE_RI;
      return (state << 3) | ((width & 3) << 1) | (join ? 1 : 0);
    },
  };
}

/** One cell difference between the emulated screen and the Surface. */
export interface OracleMismatch {
  readonly x: number;
  readonly y: number;
  readonly field: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

/** What the comparison needs to know about how the presenter encoded colours and attributes. */
export interface OracleCompareOptions {
  readonly quantizer: Quantizer;
  readonly caps: TerminalCaps;
}

/** The colour xterm stores for a quantized packed colour: 'default', a palette index, or rgb. */
function expectedColor(c: Color): string {
  switch (c >>> 24) {
    case ColorKind.Ansi16:
      return `p${c & 0x0f}`;
    case ColorKind.Indexed:
      return `p${c & 0xff}`;
    case ColorKind.Rgb:
      return `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;
    default:
      return 'default';
  }
}

interface InternalCell {
  getWidth(): number;
  getChars(): string;
  isFgDefault(): boolean;
  isBgDefault(): boolean;
  isFgRGB(): boolean;
  isBgRGB(): boolean;
  getFgColor(): number;
  getBgColor(): number;
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  isOverline(): number;
  /** xterm.js internals: extended attributes (underline style and colour, OSC 8 id). */
  extended?: { underlineStyle: number; underlineColor: number; urlId: number };
}

function actualColor(cell: InternalCell, which: 'fg' | 'bg'): string {
  if (which === 'fg' ? cell.isFgDefault() : cell.isBgDefault()) return 'default';
  const v = which === 'fg' ? cell.getFgColor() : cell.getBgColor();
  if (which === 'fg' ? cell.isFgRGB() : cell.isBgRGB()) return `#${v.toString(16).padStart(6, '0')}`;
  return `p${v}`;
}

/** A headless xterm.js that the presenter's bytes are replayed into. */
export class XtermOracle {
  readonly term: XTerminal;
  private parsed: Promise<void> = Promise.resolve();
  /** Replies the terminal sent (DSR fence answers, …), as strings. */
  readonly replies: string[] = [];

  constructor(cols: number, rows: number, measure: TextMeasure) {
    this.term = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true, convertEol: false });
    this.term.unicode.register(measureProvider(measure));
    this.term.unicode.activeVersion = 'sudocade-measure';
    this.term.onData((d) => this.replies.push(d));
    // Like the engine, draw on the alternate screen: it never reflows on resize.
    this.write('\x1b[?1049h');
  }

  /** Queues bytes (copied). */
  write(bytes: Uint8Array | string): void {
    const data = typeof bytes === 'string' ? bytes : bytes.slice();
    this.parsed = this.parsed.then(() => new Promise<void>((resolve) => this.term.write(data, resolve)));
  }

  /** Resizes after everything queued so far. */
  resize(cols: number, rows: number): void {
    this.parsed = this.parsed.then(() => this.term.resize(cols, rows));
  }

  /** Resolves once everything queued has been parsed. */
  flush(): Promise<void> {
    return this.parsed;
  }

  /** Cursor position (after `flush`). */
  get cursor(): { x: number; y: number } {
    const b = this.term.buffer.active;
    return { x: b.cursorX, y: b.cursorY };
  }

  /** The screen's text, one line per row (after `flush`). */
  lines(): string[] {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let y = 0; y < this.term.rows; y++) out.push(b.getLine(b.baseY + y)?.translateToString(false) ?? '');
    return out;
  }

  /** Compares the emulated screen with `storage` (after `flush`). Empty means identical. */
  compare(storage: SurfaceStorage, options: OracleCompareOptions, limit = 20): OracleMismatch[] {
    const out: OracleMismatch[] = [];
    const { width, height, cells } = storage;
    const q = options.quantizer.quantize;
    const caps = options.caps;
    const attrMap = buildAttrMap({ underlineStyles: caps.underline.styles });
    const buf = this.term.buffer.active;
    const core = (this.term as unknown as { _core: { _oscLinkService?: { getLinkData(id: number): { id?: string; uri: string } | undefined } } })._core;
    const report = (x: number, y: number, field: string, expected: unknown, actual: unknown): boolean => {
      out.push({ x, y, field, expected, actual });
      return out.length >= limit;
    };
    if (this.term.cols !== width || this.term.rows !== height) {
      report(-1, -1, 'size', `${width}x${height}`, `${this.term.cols}x${this.term.rows}`);
      return out;
    }
    for (let y = 0; y < height; y++) {
      // Rows from the top of the screen: a resize can leave lines above it (reflow).
      const line = buf.getLine(buf.baseY + y);
      for (let x = 0; x < width; x++) {
        const off = (y * width + x) * CELL_WORDS;
        const glyph = cells[off]!;
        const meta = cells[off + 4]!;
        const cell = line?.getCell(x) as InternalCell | undefined;
        if (cell === undefined) {
          if (report(x, y, 'cell', 'present', 'missing')) return out;
          continue;
        }
        const cont = (meta & META_CONTINUATION) !== 0;
        const wide = (meta & META_WIDE) !== 0;
        const expWidth = cont ? 0 : wide ? 2 : 1;
        if (cell.getWidth() !== expWidth && report(x, y, 'width', expWidth, cell.getWidth())) return out;
        if (!cont) {
          const expChars = isGraphemeRef(glyph) ? storage.graphemes.get(graphemeIdOf(glyph)) : String.fromCodePoint(glyph);
          const chars = cell.getChars() === '' ? ' ' : cell.getChars();
          if (chars !== expChars && report(x, y, 'glyph', expChars, chars)) return out;
        }
        const expFg = expectedColor(q(cells[off + 1]!) >>> 0);
        const expBg = expectedColor(q(cells[off + 2]!) >>> 0);
        if (actualColor(cell, 'fg') !== expFg && report(x, y, 'fg', expFg, actualColor(cell, 'fg'))) return out;
        if (actualColor(cell, 'bg') !== expBg && report(x, y, 'bg', expBg, actualColor(cell, 'bg'))) return out;
        const attrs = attrMap[meta & 0xfff]!;
        const flags: [string, number, number][] = [
          ['bold', attrs & Attr.Bold, cell.isBold()],
          ['dim', attrs & Attr.Dim, cell.isDim()],
          ['italic', attrs & Attr.Italic, cell.isItalic()],
          ['blink', attrs & Attr.Blink, cell.isBlink()],
          ['inverse', attrs & Attr.Inverse, cell.isInverse()],
          ['invisible', attrs & Attr.Invisible, cell.isInvisible()],
          ['strike', attrs & Attr.Strike, cell.isStrikethrough()],
          ['overline', attrs & Attr.Overline, cell.isOverline()],
        ];
        for (const [name, want, got] of flags) if (want !== 0 !== (got !== 0) && report(x, y, name, want !== 0, got !== 0)) return out;

        const link = caps.hyperlinks ? metaLink(meta) : 0;
        const target = link === 0 ? undefined : storage.links.get(link);
        const urlId = cell.extended?.urlId ?? 0;
        const actualLink = urlId === 0 ? undefined : core._oscLinkService?.getLinkData(urlId);
        const expLink = target === undefined ? 'none' : `${target.id ?? ''}|${target.uri}`;
        const gotLink = actualLink === undefined ? 'none' : `${actualLink.id ?? ''}|${actualLink.uri}`;
        if (expLink !== gotLink && report(x, y, 'link', expLink, gotLink)) return out;
        // xterm.js shows links as dashed underlines, so underline state is only checkable without one.
        if (urlId === 0) {
          const style = (attrs & UNDERLINE_MASK) >> 3;
          const gotStyle = cell.extended?.underlineStyle ?? (cell.isUnderline() ? 1 : 0);
          const gotUl = cell.isUnderline() !== 0 ? gotStyle : 0;
          if (style !== gotUl && report(x, y, 'underline', style, gotUl)) return out;
          if (style !== 0 && caps.underline.colors) {
            const raw = cell.extended?.underlineColor ?? 0;
            const mode = raw & 0x3000000;
            const got = mode === 0 ? 'default' : mode === 0x3000000 ? `#${(raw & 0xffffff).toString(16).padStart(6, '0')}` : `p${raw & 0xff}`;
            const exp = expectedColor(q(cells[off + 3]!) >>> 0);
            // xterm.js stores SGR 59 ("default underline colour") as 0x3FFFFFF, the same value as
            // RGB white, so the two cannot be told apart here.
            const ambiguous = (raw & 0x3ffffff) === 0x3ffffff && exp === 'default';
            if (got !== exp && !ambiguous && report(x, y, 'underlineColor', exp, got)) return out;
          }
        }
      }
    }
    return out;
  }
}

// ─── A sink the test drives ──────────────────────────────────────────────────────────────────────

/**
 * A FrameSink that holds what it is given until the test calls `deliver()`, like a writer worker that
 * has not got round to it yet. Until then the last frame can be taken back, exactly as the shared
 * transport allows; raw bytes keep their order around it.
 */
export class ScriptedSink implements FrameSink {
  readonly kind = 'inline';
  backlogged = false;
  private items: { kind: 'frame' | 'raw'; bytes: Uint8Array; id: number }[] = [];
  private lastWritten = 0;
  /** Everything delivered, in order. */
  readonly delivered: Uint8Array[] = [];
  /** Frames taken back. */
  readonly reclaimed: number[] = [];
  /** When set, delivered bytes also go here (an oracle). */
  target: ((bytes: Uint8Array) => void) | undefined;

  writeRaw(bytes: Uint8Array): void {
    this.items.push({ kind: 'raw', bytes: bytes.slice(), id: 0 });
  }

  submitFrame(bytes: Uint8Array, frameId: number): void {
    this.items.push({ kind: 'frame', bytes: bytes.slice(), id: frameId });
  }

  reclaimLast(frameId: number): boolean {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i]!;
      if (item.kind !== 'frame') continue;
      if (item.id !== frameId) return false;
      this.items.splice(i, 1);
      this.reclaimed.push(frameId);
      return true;
    }
    return false;
  }

  written(): number {
    return this.lastWritten;
  }

  /** Writes everything held, in order. */
  deliver(): void {
    for (const item of this.items) {
      this.delivered.push(item.bytes);
      this.target?.(item.bytes);
      if (item.kind === 'frame') this.lastWritten = item.id;
    }
    this.items = [];
  }

  /** Bytes held and not yet delivered. */
  get held(): number {
    return this.items.length;
  }

  abortSync(): void {
    this.items = [];
  }

  close(teardown: Uint8Array | undefined): Promise<void> {
    if (teardown !== undefined) this.items.push({ kind: 'raw', bytes: teardown.slice(), id: 0 });
    this.deliver();
    return Promise.resolve();
  }

  /** All delivered bytes as one string (for assertions). */
  text(): string {
    return this.delivered.map((b) => new TextDecoder().decode(b)).join('');
  }
}

// ─── Random content ──────────────────────────────────────────────────────────────────────────────

/**
 * Glyphs the property tests draw: ASCII, Latin, box drawing and blocks, sextants, CJK and Hangul,
 * fullwidth Latin, single emoji, combining sequences, VS16, ZWJ, skin-tone, flag and keycap clusters.
 */
export const ORACLE_ALPHABET: readonly string[] = Object.freeze([
  ...'abcXYZ019 .,;:!?#@~-_=+*/\\|<>()[]{}'.split(''),
  'é',
  'ñ',
  'ß',
  'Ø',
  '─',
  '│',
  '╭',
  '╮',
  '┼',
  '▀',
  '▄',
  '█',
  '░',
  '▓',
  '\u{1fb00}',
  '\u{1fb1e}',
  '中',
  '文',
  '漢',
  '한',
  'Ａ',
  '🦆',
  '😀',
  '🎮',
  'e\u0301',
  'a\u0308',
  '❤\ufe0f',
  '👩\u200d💻',
  '👍🏽',
  '🇯🇵',
  '1\ufe0f\u20e3',
]);

const LINKS: readonly (readonly [string, string | undefined])[] = [
  ['https://example.com/a', undefined],
  ['https://example.com/b', 'bee'],
  ['file:///tmp/x', undefined],
];

/** A random colour of any kind. */
export function randomColor(rng: Rng): Color {
  switch (rng.int(6)) {
    case 0:
      return 0;
    case 1:
      return ansi(rng.int(16));
    case 2:
      return indexed(rng.int(256));
    default:
      return rgb(rng.int(256), rng.int(256), rng.int(256));
  }
}

/** A random style: colours often left undefined (kept), attributes and underline often set. */
export function randomStyle(rng: Rng, surface: RootSurface, palette?: readonly Color[]): Style {
  const color = (): Color => (palette !== undefined ? rng.pick(palette) : randomColor(rng));
  let attrs = 0;
  if (rng.chance(0.4)) {
    for (const bit of [Attr.Bold, Attr.Dim, Attr.Italic, Attr.Blink, Attr.Inverse, Attr.Invisible, Attr.Strike, Attr.Overline]) if (rng.chance(0.2)) attrs |= bit;
    if (rng.chance(0.3)) attrs |= underline(rng.pick([UnderlineStyle.Single, UnderlineStyle.Double, UnderlineStyle.Curly, UnderlineStyle.Dotted, UnderlineStyle.Dashed]));
  }
  let link: number | undefined;
  if (rng.chance(0.1)) {
    const [uri, id] = rng.pick(LINKS);
    link = surface.storage.links.intern(uri, id);
  }
  return {
    ...(rng.chance(0.7) ? { fg: color() } : {}),
    ...(rng.chance(0.6) ? { bg: color() } : {}),
    ...(attrs !== 0 ? { attrs } : {}),
    ...(rng.chance(0.3) ? { underlineColor: color() } : {}),
    ...(link !== undefined ? { link } : {}),
  };
}

/** A random string of `n` graphemes from the alphabet. */
export function randomText(rng: Rng, n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += rng.pick(ORACLE_ALPHABET);
  return s;
}

/**
 * Applies `ops` random drawing operations to the surface: text (also through views, to exercise the
 * edge rules), fills, single glyphs, boxes, restyles, clears and half-block pixels. A `palette`
 * limits colours (quantized-art scenes); otherwise every colour kind appears.
 */
export function scribble(surface: RootSurface, rng: Rng, ops: number, palette?: readonly Color[]): void {
  const W = surface.width;
  const H = surface.height;
  for (let i = 0; i < ops; i++) {
    const x = rng.int(W + 4) - 2;
    const y = rng.int(H);
    const style = randomStyle(rng, surface, palette);
    switch (rng.int(10)) {
      case 0:
      case 1:
      case 2:
        surface.text(x, y, randomText(rng, 1 + rng.int(12)), style);
        break;
      case 3:
        surface.fill({ x, y, width: rng.int(W), height: 1 + rng.int(4) }, style, rng.chance(0.5) ? ' ' : rng.pick(ORACLE_ALPHABET));
        break;
      case 4:
        surface.set(x, y, rng.pick(ORACLE_ALPHABET), style);
        break;
      case 5:
        surface.box({ x, y, width: 2 + rng.int(W), height: 2 + rng.int(H) }, { style, ...(rng.chance(0.5) ? { title: randomText(rng, 5) } : {}) });
        break;
      case 6:
        surface.restyle({ x, y, width: rng.int(W), height: 1 + rng.int(3) }, style);
        break;
      case 7:
        if (rng.chance(0.15)) surface.clear(rng.chance(0.5) ? {} : { bg: randomColor(rng) });
        else surface.fill({ x, y, width: rng.int(W), height: rng.int(3) }, {}, ' ');
        break;
      case 8:
        for (let k = 0; k < 8; k++) surface.plot(rng.int(W), rng.int(H * 2), palette !== undefined ? rng.pick(palette) : randomColor(rng));
        break;
      default: {
        const v = surface.view({ x: rng.int(W), y: rng.int(H), width: 1 + rng.int(W), height: 1 + rng.int(H) });
        v.text(rng.int(4) - 1, rng.int(Math.max(1, v.height)), randomText(rng, 1 + rng.int(8)), style);
      }
    }
  }
}
