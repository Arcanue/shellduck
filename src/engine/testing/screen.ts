/**
 * The emulated screen: @xterm/headless 6 fed with an app's output, frozen into plain
 * `ScreenSnapshot`s that tests can read (text, regions, colours, attributes) and the HTML exporter
 * can draw.
 *
 * Widths. xterm.js ships Unicode 6 widths, which call most emoji narrow. The engine measures with
 * `string-width` 9 (glyph tiers G0–G3), so this module registers a width provider backed by the same
 * library: the emulated screen then agrees with the Surface about where every glyph lands, which is
 * what replay comparisons need. (Real terminals differ among themselves on emoji widths; that is the
 * glyph tiers' job, not the emulator's.)
 */

import { createRequire } from 'node:module';

import type { IBufferCell, IUnicodeVersionProvider, Terminal as XTerminal } from '@xterm/headless';
import stringWidth from 'string-width';

import type { Point, Rect } from '../contracts/geometry.js';
import { ModeTracker, type ModeState } from './modes.js';

// @xterm/headless is CommonJS with no ESM named exports Node can detect; require() works the same
// under Node, tsx and vitest.
const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless') as typeof import('@xterm/headless');

/** A cell colour as the terminal stored it. */
export type CellColor =
  | { readonly mode: 'default' }
  /** 0–255: 0–15 are the ANSI colours (SGR 30–37, 90–97), the rest the 256-colour cube and greys. */
  | { readonly mode: 'palette'; readonly index: number }
  /** 24-bit, 0xRRGGBB. */
  | { readonly mode: 'rgb'; readonly rgb: number };

/** One cell of a snapshot. */
export interface ScreenCell {
  /** The cell's text; '' for the right half of a wide glyph, ' ' for an empty cell. */
  readonly chars: string;
  /** 1, 2 for the left half of a wide glyph, 0 for its right half. */
  readonly width: number;
  readonly fg: CellColor;
  readonly bg: CellColor;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly blink: boolean;
  readonly inverse: boolean;
  readonly invisible: boolean;
  readonly strikethrough: boolean;
  readonly overline: boolean;
}

const DEFAULT_COLOR: CellColor = Object.freeze({ mode: 'default' });

/** Text of cells [x0, x1) in one row: wide glyphs once, a wide glyph cut by the edge as a space. */
function rowText(row: readonly ScreenCell[], x0: number, x1: number): string {
  let out = '';
  for (let x = x0; x < x1; x++) {
    const c = row[x];
    if (!c) {
      out += ' ';
      continue;
    }
    if (c.width === 0) {
      // Right half of a wide glyph: printed with its left half, unless that half is outside.
      if (x === x0) out += ' ';
      continue;
    }
    if (c.width === 2 && x + 1 >= x1) {
      out += ' ';
      continue;
    }
    out += c.chars;
  }
  return out;
}

/**
 * An immutable copy of the screen at one moment. Coordinates are zero-based cells, like the
 * engine's Surface and mouse events.
 */
export class ScreenSnapshot {
  readonly cols: number;
  readonly rows: number;
  /** cells[y][x]. */
  readonly cells: readonly (readonly ScreenCell[])[];
  readonly cursor: Point;
  /** Which buffer was showing: the alternate screen while a full-screen app runs. */
  readonly buffer: 'normal' | 'alternate';
  /** Terminal state the output left (modes, kitty stacks, SGR); see modes.ts. */
  readonly modes: ModeState;
  /** Each row's text with trailing spaces removed (wide glyphs appear once). */
  readonly lines: readonly string[];

  constructor(
    cols: number,
    rows: number,
    cells: readonly (readonly ScreenCell[])[],
    cursor: Point,
    buffer: 'normal' | 'alternate',
    modes: ModeState,
  ) {
    this.cols = cols;
    this.rows = rows;
    this.cells = cells;
    this.cursor = cursor;
    this.buffer = buffer;
    this.modes = modes;
    this.lines = cells.map((row) => rowText(row, 0, cols).trimEnd());
  }

  /** Whether the cursor was visible (`CSI ? 25 h`). */
  get cursorVisible(): boolean {
    return this.modes.cursorVisible;
  }

  /**
   * Whether the output stopped inside a DEC 2026 synchronized update. A real terminal keeps
   * showing the previous frame until the update ends, so this screen is a torn frame no user sees.
   */
  get inSyncUpdate(): boolean {
    return this.modes.modes.get(2026) === true;
  }

  /** The whole screen as text, one line per row (trailing spaces trimmed). */
  text(): string {
    return this.lines.join('\n');
  }

  /** The cell at (x, y), or undefined outside the screen. */
  cell(x: number, y: number): ScreenCell | undefined {
    return this.cells[y]?.[x];
  }

  /** Text of a rectangle, one string per row, padded to its width (wide glyphs cut at an edge become spaces). */
  region(r: Rect): string[] {
    const out: string[] = [];
    const x0 = Math.max(0, r.x);
    const x1 = Math.min(this.cols, r.x + r.width);
    for (let y = r.y; y < r.y + r.height; y++) {
      const row = this.cells[y];
      if (!row || x1 <= x0) {
        out.push(' '.repeat(Math.max(0, r.width)));
        continue;
      }
      // Pad by cells outside the screen on either side (a wide glyph is one string slot, two cells).
      out.push(' '.repeat(x0 - r.x) + rowText(row, x0, x1) + ' '.repeat(r.x + r.width - x1));
    }
    return out;
  }

  /** Whether the screen shows `needle` (a string within one row, or a RegExp over text()). */
  contains(needle: string | RegExp): boolean {
    if (typeof needle === 'string') return this.lines.some((l) => l.includes(needle));
    return needle.test(this.text());
  }

  /** Where `text` first appears (cell coordinates of its first character), or undefined. */
  find(text: string): Point | undefined {
    for (let y = 0; y < this.rows; y++) {
      const line = this.lines[y]!;
      const idx = line.indexOf(text);
      if (idx < 0) continue;
      // Convert the string index to a cell column (wide glyphs take two cells, one string slot).
      let col = 0;
      let seen = 0;
      const row = this.cells[y]!;
      while (col < this.cols && seen < idx) {
        const c = row[col]!;
        if (c.width !== 0) seen += c.chars.length;
        col += c.width === 2 ? 2 : 1;
      }
      return { x: col, y };
    }
    return undefined;
  }
}

/** Unicode widths from string-width (see the file comment), cached per code point. */
function stringWidthProvider(): IUnicodeVersionProvider {
  const cache = new Map<number, 0 | 1 | 2>();
  const wcwidth = (cp: number): 0 | 1 | 2 => {
    let w = cache.get(cp);
    if (w === undefined) {
      if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) w = 0;
      else if (cp < 0x300) w = 1;
      else {
        const n = stringWidth(String.fromCodePoint(cp));
        w = n >= 2 ? 2 : n <= 0 ? 0 : 1;
      }
      cache.set(cp, w);
    }
    return w;
  };
  return {
    version: 'string-width',
    wcwidth,
    // Mirrors xterm.js's own Unicode 6 provider: a zero-width code point joins the preceding
    // character and keeps its width. Property layout: state << 3 | width << 1 | shouldJoin.
    charProperties(cp: number, preceding: number): number {
      let width: number = wcwidth(cp);
      let join = width === 0 && preceding !== 0;
      if (join) {
        const old = (preceding >> 1) & 3;
        if (old === 0) join = false;
        else if (old > width) width = old;
      }
      return ((width & 3) << 1) | (join ? 1 : 0);
    },
  };
}

function colorOf(cell: IBufferCell, which: 'fg' | 'bg'): CellColor {
  const isDefault = which === 'fg' ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return DEFAULT_COLOR;
  const value = which === 'fg' ? cell.getFgColor() : cell.getBgColor();
  const isRgb = which === 'fg' ? cell.isFgRGB() : cell.isBgRGB();
  return isRgb ? { mode: 'rgb', rgb: value } : { mode: 'palette', index: value };
}

/** Options for a headless screen. */
export interface HeadlessScreenOptions {
  readonly cols: number;
  readonly rows: number;
  /** Lines of scrollback kept (default 0: only the visible screen matters). */
  readonly scrollback?: number;
}

/**
 * @xterm/headless plus a ModeTracker over the same bytes. xterm parses asynchronously; call
 * `flush()` (or `capture()`) before reading.
 *
 * Writes go straight to xterm, which keeps them in order and parses a backlog in one pass. Waiting
 * for each write's callback before the next would cost a timer tick per chunk (seconds for a busy
 * recording). Only a resize has to wait, because xterm applies it at once rather than in order:
 * while one is pending, later writes queue behind it.
 */
export class HeadlessScreen {
  private readonly term: XTerminal;
  private readonly tracker = new ModeTracker();
  /** Settles when everything issued so far has been applied. */
  private done: Promise<void> = Promise.resolve();
  /** Set while a resize waits for earlier writes; later operations chain behind it. */
  private gate: Promise<void> | undefined;

  constructor(opts: HeadlessScreenOptions) {
    this.term = new Terminal({
      cols: opts.cols,
      rows: opts.rows,
      scrollback: opts.scrollback ?? 0,
      allowProposedApi: true,
      convertEol: false,
    });
    this.term.unicode.register(stringWidthProvider());
    this.term.unicode.activeVersion = 'string-width';
  }

  get cols(): number {
    return this.term.cols;
  }

  get rows(): number {
    return this.term.rows;
  }

  /** Queues app output. */
  write(bytes: Uint8Array | string): Promise<void> {
    const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
    this.tracker.feed(data);
    const issue = (): Promise<void> => new Promise<void>((resolve) => this.term.write(data, resolve));
    if (this.gate) this.chain(this.gate.then(issue));
    else this.done = issue();
    return this.done;
  }

  /** Queues a resize (after everything written so far, like a real terminal). */
  resize(cols: number, rows: number): Promise<void> {
    this.chain(this.done.then(() => this.term.resize(cols, rows)));
    return this.done;
  }

  private chain(p: Promise<void>): void {
    this.gate = p;
    this.done = p;
    void p.then(() => {
      if (this.gate === p) this.gate = undefined;
    });
  }

  /** Resolves once everything queued has been parsed. */
  flush(): Promise<void> {
    return this.done;
  }

  /** The screen as it is now (call after `flush()`). */
  snapshot(): ScreenSnapshot {
    const buf = this.term.buffer.active;
    const cols = this.term.cols;
    const rows = this.term.rows;
    const cells: ScreenCell[][] = [];
    const scratch = buf.getNullCell();
    for (let y = 0; y < rows; y++) {
      const line = buf.getLine(buf.viewportY + y);
      const row: ScreenCell[] = [];
      for (let x = 0; x < cols; x++) {
        const c = line?.getCell(x, scratch);
        if (!c) {
          row.push(EMPTY_CELL);
          continue;
        }
        const width = c.getWidth();
        const chars = c.getChars();
        row.push({
          chars: width === 0 ? '' : chars === '' ? ' ' : chars,
          width,
          fg: colorOf(c, 'fg'),
          bg: colorOf(c, 'bg'),
          bold: c.isBold() !== 0,
          dim: c.isDim() !== 0,
          italic: c.isItalic() !== 0,
          underline: c.isUnderline() !== 0,
          blink: c.isBlink() !== 0,
          inverse: c.isInverse() !== 0,
          invisible: c.isInvisible() !== 0,
          strikethrough: c.isStrikethrough() !== 0,
          overline: c.isOverline() !== 0,
        });
      }
      cells.push(row);
    }
    return new ScreenSnapshot(cols, rows, cells, { x: buf.cursorX, y: buf.cursorY }, buf.type, this.tracker.snapshot());
  }

  /** flush() then snapshot(). */
  async capture(): Promise<ScreenSnapshot> {
    await this.flush();
    return this.snapshot();
  }

  dispose(): void {
    this.term.dispose();
  }
}

const EMPTY_CELL: ScreenCell = Object.freeze({
  chars: ' ',
  width: 1,
  fg: DEFAULT_COLOR,
  bg: DEFAULT_COLOR,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  blink: false,
  inverse: false,
  invisible: false,
  strikethrough: false,
  overline: false,
});
