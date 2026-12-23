/**
 * Token Muncher's art: the original game's palette, sprites and block fonts (render.ts, title.ts,
 * src/ui), and `Canvas`, a scratch cell grid with the original's drawing helpers (`put`, `tint`,
 * `light`, `wash`) over engine colours, flushed into a Surface in one pass.
 *
 * Why a canvas: the original blends colours into what is already in a cell (the glow walls spill
 * onto the floor, the light pools, the trail). A Surface can be read back, but only one cell at a
 * time through a snapshot; the canvas keeps the colours in typed arrays for the length of one
 * render, then writes every cell once. It is created per render and never outlives it.
 *
 * The block-font tables are copied from `src/ui/BlockFont.tsx` rather than imported, since that file
 * also holds an Ink component (games may import only contracts and their own files).
 */

import type { Color, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, ColorKind, DEFAULT_COLOR, blue, colorKind, green, hex, mix, red, rgb } from '../../engine/contracts/index.js';

// ─── Palette (render.ts, title.ts, src/ui/theme.ts) ──────────────────────────────────────────────

export const BG = hex('#100E16');
export const PANEL_BG = hex('#1E1A26');
export const CARD_BG = hex('#1A1622');
export const TOKEN = hex('#C9B79C');
export const DEBUGGER_A = hex('#5EE0F0');
export const DEBUGGER_B = hex('#E9FBFF');
export const DOOR = hex('#FF8FC8');
export const SPARK = hex('#FF9A5C');
export const SPARK_HOT = hex('#FFD9B8');
export const SPARK_WARM = hex('#FFB27E');
export const FRIGHT = hex('#3E63E8');
export const FRIGHT_FACE = hex('#C9D6FF');
export const FRIGHT_END = hex('#F4F6FF');
export const FRIGHT_END_FACE = hex('#C4283F');
export const PUPIL = hex('#1B1838');
export const FRIGHT_WALL = hex('#4F7BFF');
export const EYES_BG = hex('#2A2840');
export const DEATH_RED = hex('#FF5A3C');
export const DEATH_WASH = hex('#FF3355');
export const POPUP_INK = hex('#14101C');
export const CHIP_INK = hex('#1A1410');
export const DEBUGGER_INK = hex('#08262B');
export const READY = hex('#FFE066');
export const LIFE = hex('#FF9A5C');
export const WHITE = hex('#FFFFFF');
export const BLACK = hex('#000000');
/** src/ui/theme.ts `colors`. */
export const UI = Object.freeze({
  claude: hex('#E2825F'),
  cream: hex('#FAF6EE'),
  text: hex('#EDE7DD'),
  soft: hex('#C9C0B4'),
  dim: hex('#A39A8F'),
  faint: hex('#5E5650'),
  surface: hex('#221C18'),
  surfaceHi: hex('#3D3028'),
  danger: hex('#FF6B7A'),
  gold: hex('#FFC857'),
});
/** The game's accent (the original's ACCENT). */
export const ACCENT = hex('#F2D45C');
/** The level-clear rainbow (src/ui/theme.ts PARTY). */
export const PARTY: readonly Color[] = Object.freeze(['#FF5C57', '#FF9F43', '#FFE066', '#5FD97A', '#5EE0D6', '#6C9BFF', '#C792EA', '#FF8FC8'].map(hex));

/** Colours parsed once per hex string (the rules keep colours as '#rrggbb'). */
const PARSED = new Map<string, Color>();
export function col(c: string): Color {
  let v = PARSED.get(c);
  if (v === undefined) {
    v = hex(c);
    PARSED.set(c, v);
  }
  return v;
}

export const fmt = (n: number): string => n.toLocaleString('en-US');

// ─── The canvas ──────────────────────────────────────────────────────────────────────────────────

export const BOLD = 1;
export const INVERSE = 2;

/** How the frame reaches the terminal: full colour, 16 colours (no glows), or no colour at all. */
export interface Ink {
  /** No colour: glyphs and attributes only. */
  readonly mono: boolean;
  /** No soft glows, light pools or washes (16 colours and mono: they quantize to noise). */
  readonly flat: boolean;
  /** ASCII only (glyph tier 0). */
  readonly ascii: boolean;
}

export class Canvas {
  readonly ch: string[];
  readonly fg: Uint32Array;
  readonly bg: Uint32Array;
  readonly at: Uint8Array;
  readonly w: number;
  readonly h: number;
  /** 16 colours or mono: no tints, washes or light pools (they would only shift the palette). */
  readonly flat: boolean;

  constructor(w: number, h: number, fill: Color, flat: boolean) {
    this.w = w;
    this.h = h;
    this.flat = flat;
    const n = Math.max(0, w * h);
    this.ch = new Array<string>(n).fill(' ');
    this.fg = new Uint32Array(n).fill(UI.cream);
    this.bg = new Uint32Array(n).fill(fill);
    this.at = new Uint8Array(n);
  }

  inside(col: number, row: number): boolean {
    return col >= 0 && row >= 0 && col < this.w && row < this.h;
  }

  /** The original's `put`: a glyph in `fg`, keeping the cell's background unless `bg` is given. */
  put(col: number, row: number, ch: string, fg: Color, bold = false, bg?: Color, attrs = 0): void {
    if (!this.inside(col, row)) return;
    const i = row * this.w + col;
    this.ch[i] = ch;
    this.fg[i] = fg;
    this.at[i] = (bold ? BOLD : 0) | attrs;
    if (bg !== undefined) this.bg[i] = bg;
  }

  bgAt(col: number, row: number): Color {
    return this.inside(col, row) ? this.bg[row * this.w + col]! : BG;
  }

  setBg(col: number, row: number, bg: Color): void {
    if (this.inside(col, row)) this.bg[row * this.w + col] = bg;
  }

  /** Blends `color` into the cell's background. */
  tint(col: number, row: number, color: Color, amount: number): void {
    if (this.flat || !this.inside(col, row)) return;
    const i = row * this.w + col;
    this.bg[i] = mix(this.bg[i]!, color, amount);
  }

  text(col: number, row: number, s: string, fg: Color, bold = false, bg?: Color): number {
    let i = 0;
    for (const ch of s) this.put(col + i++, row, ch, fg, bold, bg);
    return i;
  }

  /**
   * A soft pool of light around a point, quantized into 3 rings so neighbouring cells share colours
   * (and the presenter sends few of them).
   */
  light(cx: number, cy: number, color: Color, rx: number, ry: number, amount: number, maxRow = this.h, minRow = 0): void {
    if (amount <= 0 || this.flat) return;
    for (let y = Math.max(minRow, Math.floor(cy - ry)); y <= Math.min(maxRow - 1, Math.ceil(cy + ry)); y++) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(this.w - 1, Math.ceil(cx + rx)); x++) {
        const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (d >= 1) continue;
        const k = Math.ceil((1 - Math.sqrt(d)) * 3) / 3;
        const i = y * this.w + x;
        this.bg[i] = mix(this.bg[i]!, color, amount * k);
      }
    }
  }

  /** Blends `color` into every background of the first `rows` rows. */
  wash(rows: number, color: Color, amount: number): void {
    if (this.flat) return;
    const n = Math.min(this.h, rows) * this.w;
    for (let i = 0; i < n; i++) this.bg[i] = mix(this.bg[i]!, color, amount);
  }

  /** Fades every glyph of the first `rows` rows towards `to` (the pause dim). */
  fadeFg(rows: number, to: Color, amount: number): void {
    const n = Math.min(this.h, rows) * this.w;
    for (let i = 0; i < n; i++) this.fg[i] = mix(this.fg[i]!, to, amount);
  }

  /**
   * Writes the canvas into `view` with its top-left at (x, y), skipping canvas cells outside
   * `[sx, sx + sw) × [sy, sy + sh)` (a cropped window). In mono every colour is the terminal's own.
   */
  /**
   * Snaps every colour in rows [0, rows) to `bits` bits a channel. A dimmed maze (behind the pause
   * and game-over cards) is a whole-board repaint; snapped, neighbouring cells share their colour
   * codes and the frame costs far fewer bytes. No-op when flat.
   */
  snap(rows: number, bits: number): void {
    if (this.flat) return;
    const step = 1 << (8 - bits);
    const q = (v: number): number => Math.min(255, Math.round(v / step) * step);
    const sn = (c: Color): Color => (colorKind(c) === ColorKind.Rgb ? rgb(q(red(c)), q(green(c)), q(blue(c))) : c);
    for (let i = 0; i < Math.min(rows, this.h) * this.w; i++) {
      this.fg[i] = sn(this.fg[i]!);
      this.bg[i] = sn(this.bg[i]!);
    }
  }

  flush(view: Surface, x: number, y: number, mono: boolean, sx = 0, sy = 0, sw = this.w, sh = this.h): void {
    const style: { fg: Color; bg: Color; attrs: number } = { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR, attrs: 0 };
    const s = style as Style;
    for (let row = Math.max(0, sy); row < Math.min(this.h, sy + sh); row++) {
      for (let c = Math.max(0, sx); c < Math.min(this.w, sx + sw); c++) {
        const i = row * this.w + c;
        const a = this.at[i]!;
        style.attrs = (a & BOLD ? Attr.Bold : 0) | (a & INVERSE ? Attr.Inverse : 0);
        if (mono) {
          style.fg = DEFAULT_COLOR;
          style.bg = DEFAULT_COLOR;
        } else {
          style.fg = this.fg[i]!;
          style.bg = this.bg[i]!;
        }
        view.set(x + c - sx, y + row - sy, this.ch[i]!, s);
      }
    }
  }
}

// ─── Sprites (render.ts) ─────────────────────────────────────────────────────────────────────────

// Quadrant blocks by bits: upper-left 1, upper-right 2, lower-left 4, lower-right 8.
export const QUAD = [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█'];

/** An 8×4 bitmap ('X' = on) as 2 rows × 4 columns of quadrant glyphs. */
function sprite(rows: readonly string[]): string[][] {
  const cols = rows[0]!.length / 2;
  return [0, 1].map((r) =>
    Array.from({ length: cols }, (_, c) => {
      const at = (y: number, x: number): number => (rows[y]![x] === 'X' ? 1 : 0);
      const y = r * 2;
      const x = c * 2;
      return QUAD[at(y, x) | (at(y, x + 1) << 1) | (at(y + 1, x) << 2) | (at(y + 1, x + 1) << 3)]!;
    }),
  );
}

/** The spark: a little four-armed star that twinkles as it moves (4×2 cells). */
export const SPARK_SPRITES: readonly string[][][] = [
  sprite(['...XX...', 'XXXXXXXX', 'XXXXXXXX', '...XX...']),
  sprite(['X..XX..X', '.XXXXXX.', '.XXXXXX.', 'X..XX..X']),
  sprite(['XX....XX', '..XXXX..', '..XXXX..', 'XX....XX']),
  sprite(['X..XX..X', '.XXXXXX.', '.XXXXXX.', 'X..XX..X']),
];
export const BURST: readonly string[][][] = [
  sprite(['X..XX..X', '.X.XX.X.', '.X.XX.X.', 'X..XX..X']),
  sprite(['X.....X.', '........', '........', '.X.....X']),
  sprite(['........', '...X....', '....X...', '........']),
];
/** The same star drawn into 3×2 cells: the arms one pixel shorter, the core and its twinkle kept. */
export const SPARK_SPRITES_3: readonly string[][][] = [
  sprite(['..XX..', 'XXXXXX', 'XXXXXX', '..XX..']),
  sprite(['X.XX.X', '.XXXX.', '.XXXX.', 'X.XX.X']),
  sprite(['X....X', '.XXXX.', '.XXXX.', 'X....X']),
  sprite(['X.XX.X', '.XXXX.', '.XXXX.', 'X.XX.X']),
];
export const BURST_3: readonly string[][][] = [
  sprite(['X.XX.X', '.X..X.', '.X..X.', 'X.XX.X']),
  sprite(['X....X', '......', '......', 'X....X']),
  sprite(['......', '..X...', '...X..', '......']),
];
/** ASCII stand-ins for the 4×2 sprites (glyph tier 0). */
export const SPARK_ASCII: readonly string[][][] = [
  [[' ', '*', '*', ' '], [' ', '*', '*', ' ']],
  [['\\', '*', '*', '/'], ['/', '*', '*', '\\']],
  [['\\', '+', '+', '/'], ['/', '+', '+', '\\']],
  [['\\', '*', '*', '/'], ['/', '*', '*', '\\']],
];
export const BURST_ASCII: readonly string[][][] = [
  [['\\', '*', '*', '/'], ['/', '*', '*', '\\']],
  [['*', ' ', ' ', '*'], ['*', ' ', ' ', '*']],
  [[' ', '.', '.', ' '], [' ', ' ', ' ', ' ']],
];
/** ASCII stand-ins for the 3×2 sprites. */
export const SPARK_ASCII_3: readonly string[][][] = [
  [['-', '*', '-'], [' ', '|', ' ']],
  [['\\', '*', '/'], ['/', '*', '\\']],
  [['\\', '+', '/'], ['/', '+', '\\']],
  [['\\', '*', '/'], ['/', '*', '\\']],
];
export const BURST_ASCII_3: readonly string[][][] = [
  [['\\', '*', '/'], ['/', '*', '\\']],
  [['*', ' ', '*'], ['*', ' ', '*']],
  [[' ', '.', ' '], [' ', ' ', ' ']],
];

// Only symbols that every terminal font draws one cell wide.
export const SPARK_FRAMES = ['✻', '✻', '✦', '✻', '✻', '✦'];
export const DEATH_FRAMES = ['✻', '✦', '✦', '+', '+', '·', '·', ' '];
export const DEATH_FRAMES_ASCII = ['*', '*', '+', '+', '+', '.', '.', ' '];

/** Draws a 4×2 or 3×2 sprite; the inner columns use the `core` colour. */
export function drawSprite(cv: Canvas, X: number, Y: number, spr: readonly string[][], fg: Color, core: Color): void {
  spr.forEach((line, r) =>
    line.forEach((ch, c) => {
      if (ch === ' ') return;
      cv.put(X + c, Y + r, ch, c > 0 && c < line.length - 1 ? core : fg, true);
    }),
  );
}

// ─── Block fonts (src/ui/BlockFont.tsx) ──────────────────────────────────────────────────────────

const BIG: Readonly<Record<string, readonly string[]>> = {
  A: [' ██ ', '█  █', '████', '█  █', '█  █'],
  C: [' ███', '█   ', '█   ', '█   ', ' ███'],
  D: ['███ ', '█  █', '█  █', '█  █', '███ '],
  E: ['████', '█   ', '███ ', '█   ', '████'],
  G: [' ███', '█   ', '█ ██', '█  █', ' ███'],
  H: ['█  █', '█  █', '████', '█  █', '█  █'],
  K: ['█  █', '█ █ ', '██  ', '█ █ ', '█  █'],
  M: ['█   █', '██ ██', '█ █ █', '█   █', '█   █'],
  N: ['█   █', '██  █', '█ █ █', '█  ██', '█   █'],
  O: [' ██ ', '█  █', '█  █', '█  █', ' ██ '],
  P: ['███ ', '█  █', '███ ', '█   ', '█   '],
  R: ['███ ', '█  █', '███ ', '█ █ ', '█  █'],
  S: [' ███', '█   ', ' ██ ', '   █', '███ '],
  T: ['███', ' █ ', ' █ ', ' █ ', ' █ '],
  U: ['█  █', '█  █', '█  █', '█  █', ' ██ '],
  V: ['█   █', '█   █', '█   █', ' █ █ ', '  █  '],
  '!': ['█', '█', '█', ' ', '█'],
  ' ': ['  ', '  ', '  ', '  ', '  '],
};

const MINI: Readonly<Record<string, readonly string[]>> = {
  '0': ['█▀█', '█ █', '▀▀▀'],
  '1': ['▀█ ', ' █ ', '▀▀▀'],
  '2': ['▀▀█', '█▀▀', '▀▀▀'],
  '3': ['▀▀█', ' ▀█', '▀▀▀'],
  '4': ['█ █', '▀▀█', '  ▀'],
  '5': ['█▀▀', '▀▀█', '▀▀▀'],
  '6': ['█▀▀', '█▀█', '▀▀▀'],
  '7': ['▀▀█', '  █', '  ▀'],
  '8': ['█▀█', '█▀█', '▀▀▀'],
  '9': ['█▀█', '▀▀█', '▀▀▀'],
  A: ['█▀█', '█▀█', '▀ ▀'],
  C: ['█▀▀', '█  ', '▀▀▀'],
  D: ['█▀▄', '█ █', '▀▀ '],
  E: ['█▀▀', '█▀▀', '▀▀▀'],
  G: ['█▀▀', '█ █', '▀▀▀'],
  H: ['█ █', '█▀█', '▀ ▀'],
  K: ['█ █', '█▀▄', '▀ ▀'],
  M: ['█▄█', '█ █', '▀ ▀'],
  N: ['█▀█', '█ █', '▀ ▀'],
  O: ['█▀█', '█ █', '▀▀▀'],
  P: ['█▀█', '█▀▀', '▀  '],
  R: ['█▀█', '█▀▄', '▀ ▀'],
  S: ['█▀▀', '▀▀█', '▀▀▀'],
  T: ['▀█▀', ' █ ', ' ▀ '],
  U: ['█ █', '█ █', '▀▀▀'],
  V: ['█ █', '█ █', ' ▀ '],
  W: ['█ █', '█▄█', '▀ ▀'],
  Y: ['█ █', '▀█▀', ' ▀ '],
  '!': ['█', '█', '▄'],
  ' ': [' ', ' ', ' '],
};

function lines(font: Readonly<Record<string, readonly string[]>>, rows: number, text: string): string[] {
  const out = Array.from({ length: rows }, () => '');
  const chars = [...text.toUpperCase()];
  chars.forEach((ch, i) => {
    const g = font[ch] ?? font[' ']!;
    for (let r = 0; r < rows; r++) out[r] += g[r]! + (i < chars.length - 1 ? ' ' : '');
  });
  return out;
}

/** `text` in the 5-row headline font (the letters of TOKEN MUNCHER and GAME OVER). */
export function blockLines(text: string): string[] {
  return lines(BIG, 5, text);
}

/** `text` in the 3-row half-block font (digits, PAUSED, GAME OVER). */
export function miniLines(text: string): string[] {
  return lines(MINI, 3, text);
}

export function fontWidth(rows: readonly string[]): number {
  return [...rows[0]!].length;
}
