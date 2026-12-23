/**
 * A small pixel kit for the pictures of the games: a canvas of half-block pixels with the shapes the
 * renderer needs, two letter faces, easing, and a memory for motion that is not part of the state.
 */

import type { Color, Surface, ThemeTokens } from '../contracts/index.js';
import { ColorKind, TRANSPARENT, colorKind, resolveRgb, rgb } from '../contracts/index.js';

/** A colour from its hex number. */
export const c = (n: number): Color => rgb((n >> 16) & 255, (n >> 8) & 255, n & 255);

/** `a` pulled towards `b` by `t` (0..1); a colour that is not RGB is kept or replaced whole. */
export function blend(a: Color, b: Color, t: number): Color {
  if (t <= 0 || b === TRANSPARENT) return a;
  if (t >= 1 || a === TRANSPARENT) return b;
  if (colorKind(a) !== ColorKind.Rgb || colorKind(b) !== ColorKind.Rgb) return t < 0.5 ? a : b;
  const k = Math.round(t * 256);
  const ch = (s: number): number => ((a >>> s) & 255) + ((((b >>> s) & 255) - ((a >>> s) & 255)) * k >> 8);
  return rgb(ch(16), ch(8), ch(0));
}

/** Whether a theme draws light text on a dark ground. */
export function isDarkTheme(t: ThemeTokens): boolean {
  const v = resolveRgb(t.surface.base) ?? 0;
  return ((v >> 16) & 255) * 0.3 + ((v >> 8) & 255) * 0.59 + (v & 255) * 0.11 < 128;
}

// ─── Easing ──────────────────────────────────────────────────────────────────────────────────────

export const clamp01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t);
export const easeOut = (t: number): number => 1 - (1 - clamp01(t)) ** 3;
export const easeInOut = (t: number): number => (clamp01(t) < 0.5 ? 4 * clamp01(t) ** 3 : 1 - (-2 * clamp01(t) + 2) ** 3 / 2);
/** Goes a little past the end and settles: things that land. */
export const easeOutBack = (t: number): number => 1 + 2.4 * (clamp01(t) - 1) ** 3 + 1.4 * (clamp01(t) - 1) ** 2;
/** A repeatable number in 0..1 for (`i`, `salt`): scenery that is the same in every frame. */
export const noise = (i: number, salt = 0): number => {
  let n = (Math.imul(i | 0, 374761393) + Math.imul(salt | 0, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};

// ─── Motion ──────────────────────────────────────────────────────────────────────────────────────

interface Beat {
  value: number;
  /** What it was before, and when it changed (engine ms; -Infinity: it was so from the start). */
  from: number;
  at: number;
}

/**
 * What the picture remembers of a match between frames, so a value that jumped in the state can
 * glide on the screen. Looks only: it hangs on the state object, never in it, and a state seen for
 * the first time (a restore, a test) shows its values settled. With reduced motion nothing glides.
 */
export class Motion {
  now = 0;
  still = false;
  readonly #beats = new Map<string, Beat>();

  #beat(key: string, value: number): Beat {
    let b = this.#beats.get(key);
    if (b === undefined) this.#beats.set(key, (b = { value, from: value, at: Number.NEGATIVE_INFINITY }));
    else if (this.still || this.now < b.at) {
      b.value = b.from = value;
      b.at = Number.NEGATIVE_INFINITY;
    }
    return b;
  }

  /** Milliseconds since `value` last changed (Infinity when it has not, or with reduced motion). */
  since(key: string, value: number): number {
    const b = this.#beat(key, value);
    if (b.value !== value) {
      b.from = b.value;
      b.value = value;
      b.at = this.now;
    }
    return this.now - b.at;
  }

  /** What `key` was before its last change. */
  before(key: string): number {
    return this.#beats.get(key)?.from ?? 0;
  }

  /** `value`, reached over `ms` from wherever the picture shows it now. */
  glide(key: string, value: number, ms: number, ease: (t: number) => number = easeOut): number {
    const b = this.#beat(key, value);
    const shown = b.from + (b.value - b.from) * ease((this.now - b.at) / ms);
    if (b.value === value) return this.now - b.at >= ms ? value : shown;
    b.from = shown;
    b.value = value;
    b.at = this.now;
    return shown;
  }

  /**
   * A mark that shows what a bar just lost: when `value` drops it stays where the picture shows it
   * for `hold` ms, then follows over `ms`. A value that rises takes the mark with it at once.
   */
  trail(key: string, value: number, hold: number, ms: number): number {
    const b = this.#beat(key, value);
    const shown = b.from + (b.value - b.from) * easeOut((this.now - b.at - hold) / ms);
    if (b.value === value) return shown;
    b.from = Math.max(shown, value);
    b.value = value;
    b.at = this.now;
    return b.from;
  }
}

const MOTIONS = new WeakMap<object, Motion>();

/** The motion memory of `state`, set to this frame's time. */
export function motionOf(state: object, timeMs: number, still: boolean): Motion {
  let m = MOTIONS.get(state);
  if (m === undefined) MOTIONS.set(state, (m = new Motion()));
  m.now = timeMs;
  m.still = still;
  return m;
}

// ─── Letters ─────────────────────────────────────────────────────────────────────────────────────

/** One face of capitals, digits and a little punctuation. */
export interface Face {
  readonly height: number;
  readonly glyphs: ReadonlyMap<string, readonly string[]>;
  /** Width of a space and of a character the face does not have. */
  readonly gap: number;
}

function face(height: number, gap: number, blocks: readonly string[]): Face {
  const glyphs = new Map<string, readonly string[]>();
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const rows = lines.slice(1, 1 + height).map((l) => l.trim().split(/\s+/));
    lines[0]!
      .trim()
      .split(/\s+/)
      .forEach((n, i) => glyphs.set(n, Object.freeze(rows.map((r) => r[i]!))));
  }
  return Object.freeze({ height, gap, glyphs });
}

export const FONT_7: Face = face(7, 3, [
  `
A     B     C     D     E    F    G     H     I
.###. ####. .#### ####. #### #### .#### #...# ###
#...# #...# #.... #...# #... #... #.... #...# .#.
#...# #...# #.... #...# #... #... #.... #...# .#.
##### ####. #.... #...# ###. ###. #.### ##### .#.
#...# #...# #.... #...# #... #... #...# #...# .#.
#...# #...# #.... #...# #... #... #...# #...# .#.
#...# ####. .#### ####. #### #... .###. #...# ###`,
  `
J    K     L    M     N     O     P     Q     R
..## #...# #... #...# #...# .###. ####. .###. ####.
...# #..#. #... ##.## ##..# #...# #...# #...# #...#
...# #.#.. #... #.#.# #.#.# #...# #...# #...# #...#
...# ##... #... #.#.# #..## #...# ####. #...# ####.
...# #.#.. #... #...# #...# #...# #.... #.#.# #.#..
#..# #..#. #... #...# #...# #...# #.... #..#. #..#.
.##. #...# #### #...# #...# .###. #.... .##.# #...#`,
  `
S     T     U     V     W     X     Y     Z
.#### ##### #...# #...# #...# #...# #...# #####
#.... ..#.. #...# #...# #...# #...# #...# ....#
#.... ..#.. #...# #...# #...# .#.#. .#.#. ...#.
.###. ..#.. #...# #...# #.#.# ..#.. ..#.. ..#..
....# ..#.. #...# .#.#. #.#.# .#.#. ..#.. .#...
....# ..#.. #...# .#.#. ##.## #...# ..#.. #....
####. ..#.. .###. ..#.. #...# #...# ..#.. #####`,
  `
0     1   2     3     4     5     6     7     8     9
.###. .#. .###. ####. #..#. ##### .###. ##### .###. .###.
#...# ##. #...# ....# #..#. #.... #.... ....# #...# #...#
#..## .#. ....# ....# #..#. ####. #.... ...#. #...# #...#
#.#.# .#. ..##. .###. ##### ....# ####. ..#.. .###. .####
##..# .#. .#... ....# ...#. ....# #...# ..#.. #...# ....#
#...# .#. #.... ....# ...#. #...# #...# ..#.. #...# ....#
.###. ### ##### ####. ...#. .###. .###. ..#.. .###. .###.`,
  `
!   ?     .  ,  -   '  :  +   /   &     %     #
.## .###. .. .. ... #. .. ... ..# .##.. #...# .#.#.
.## #...# .. .. ... #. ## ... ..# #..#. ....# #####
.## ....# .. .. ... .. ## .#. .#. #.#.. ...#. .#.#.
.## ..##. .. .. ### .. .. ### .#. .#... ..#.. .#.#.
.## ..#.. .. .. ... .. ## .#. .#. #.#.# .#... .#.#.
... ..... ## .# ... .. ## ... #.. #..#. #.... #####
.## ..#.. ## #. ... .. .. ... #.. .##.# #...# .#.#.`,
]);

export const FONT_5: Face = face(5, 2, [
  `
A   B   C   D   E   F   G   H   I J   K   L   M
.#. ##. .## ##. ### ### .## #.# # ..# #.# #.. #...#
#.# #.# #.. #.# #.. #.. #.. #.# # ..# #.# #.. ##.##
### ##. #.. #.# ##. ##. #.# ### # ..# ##. #.. #.#.#
#.# #.# #.. #.# #.. #.. #.# #.# # #.# #.# #.. #...#
#.# ##. .## ##. ### #.. .## #.# # .#. #.# ### #...#`,
  `
N    O   P   Q    R   S   T   U   V   W     X   Y   Z
#..# ### ##. .##. ##. .## ### #.# #.# #...# #.# #.# ###
##.# #.# #.# #..# #.# #.. .#. #.# #.# #...# #.# #.# ..#
#.## #.# ##. #..# ##. .#. .#. #.# #.# #.#.# .#. .#. .#.
#..# #.# #.. #.## #.# ..# .#. #.# #.# ##.## #.# .#. #..
#..# ### #.. .### #.# ##. .#. ### .#. #...# #.# .#. ###`,
  `
0   1  2   3   4   5   6   7   8   9   ! ?   . , -   ' : + / & % #
### .# ##. ##. #.# ### .## ### ### ### # ##. . . .. # . ... ..# .#. #.# #.#
#.# ## ..# ..# #.# #.. #.. ..# #.# #.# # ..# . . .. . # .#. ..# #.. ..# ###
#.# .# .#. .#. ### ##. ### .#. ### ### # .#. . . ## . . ### .#. .#. .#. #.#
#.# .# #.. ..# ..# ..# #.# .#. #.# ..# . ... . # .. . # .#. #.. #.# #.. ###
### .# ### ##. ..# ##. ### .#. ### ##. # .#. # # .. . . ... #.. .## #.# #.#`,
]);

/** Pixels one line of `text` takes. */
export function textWidth(text: string, font: Face = FONT_7, scale = 1): number {
  let w = 0;
  for (const ch of text.toUpperCase()) w += (font.glyphs.get(ch)?.[0]?.length ?? font.gap) + 1;
  return Math.max(0, w - 1) * scale;
}

/** The largest scale (up to `most`) at which `text` fits `room` pixels; 0 when not even 1 does. */
export function fitScale(text: string, room: number, most: number, font: Face = FONT_7): number {
  for (let s = most; s >= 1; s--) if (textWidth(text, font, s) + s <= room) return s;
  return 0;
}

export interface LetterOptions {
  readonly font?: Face;
  readonly scale?: number;
  readonly color: Color;
  /** Colour of the lower half of the letters. */
  readonly low?: Color;
  /** A drop shadow one letter pixel down and right. */
  readonly shadow?: Color;
  readonly align?: 'left' | 'center' | 'right';
  /** Vertical offset in pixels of letter `i`. */
  readonly dy?: (index: number) => number;
}

// ─── The canvas ──────────────────────────────────────────────────────────────────────────────────

/** A picture of `width` × `height` half-block pixels. It is a PixelBuffer: `Surface.blit` takes it. */
export class Pix {
  width: number;
  height: number;
  stride: number;
  data: Uint32Array;

  constructor(width: number, height: number, fill: Color = TRANSPARENT) {
    this.width = Math.max(1, width | 0);
    this.height = Math.max(1, height | 0);
    this.stride = this.width;
    this.data = new Uint32Array(this.width * this.height).fill(fill);
  }

  /** The same canvas at another size (its contents are lost when the size changes). */
  resize(width: number, height: number): this {
    const w = Math.max(1, width | 0);
    const h = Math.max(1, height | 0);
    if (w !== this.width || h !== this.height) {
      this.width = this.stride = w;
      this.height = h;
      this.data = new Uint32Array(w * h);
    }
    return this;
  }

  /** Draws the picture with its top-left at cell (`x`, `y`). */
  put(view: Surface, x = 0, y = 0): void {
    view.blit(this, x, y * 2, { mode: 'half' });
  }

  get(x: number, y: number): Color {
    return x < 0 || y < 0 || x >= this.width || y >= this.height ? TRANSPARENT : this.data[y * this.width + x]!;
  }

  set(x: number, y: number, color: Color, a = 1): void {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height || color === TRANSPARENT) return;
    const i = py * this.width + px;
    this.data[i] = a >= 1 ? color : blend(this.data[i]!, color, a);
  }

  fill(color: Color): void {
    this.data.fill(color);
  }

  rect(x: number, y: number, w: number, h: number, color: Color, a = 1): void {
    if (color === TRANSPARENT || a <= 0) return;
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    if (x1 <= x0) return;
    for (let py = y0; py < y1; py++) {
      const row = py * this.width;
      if (a >= 1) this.data.fill(color, row + x0, row + x1);
      else for (let px = x0; px < x1; px++) this.data[row + px] = blend(this.data[row + px]!, color, a);
    }
  }

  /** A filled rect with its corners cut by `r` pixels. */
  roundRect(x: number, y: number, w: number, h: number, r: number, color: Color, a = 1): void {
    const k = Math.max(0, Math.min(r, w >> 1, h >> 1));
    for (let row = 0; row < h; row++) {
      const edge = Math.min(row, h - 1 - row);
      const cut = edge >= k ? 0 : Math.round(k - Math.sqrt(Math.max(0, k * k - (k - edge - 0.5) ** 2)));
      this.rect(x + cut, y + row, w - 2 * cut, 1, color, a);
    }
  }

  /** The outline of a rect, one pixel wide. */
  frame(x: number, y: number, w: number, h: number, color: Color, a = 1): void {
    this.rect(x, y, w, 1, color, a);
    this.rect(x, y + h - 1, w, 1, color, a);
    this.rect(x, y + 1, 1, h - 2, color, a);
    this.rect(x + w - 1, y + 1, 1, h - 2, color, a);
  }

  /** A filled ellipse around (`cx`, `cy`), half a pixel wider than its radii so a circle has flat sides. */
  ellipse(cx: number, cy: number, rx: number, ry: number, color: Color, a = 1): void {
    if (rx <= 0 || ry <= 0) return;
    for (let y = Math.ceil(cy - ry); y <= cy + ry; y++) {
      const k = 1 - ((y - cy) / (ry + 0.4)) ** 2;
      if (k < 0) continue;
      const half = (rx + 0.4) * Math.sqrt(k);
      const x0 = Math.ceil(cx - half);
      const x1 = Math.floor(cx + half);
      if (x1 >= x0) this.rect(x0, y, x1 - x0 + 1, 1, color, a);
    }
  }

  /** The outline of an ellipse (a ripple). */
  ring(cx: number, cy: number, rx: number, ry: number, color: Color, a = 1): void {
    const steps = Math.max(8, Math.ceil(2 * Math.PI * Math.max(rx, ry)));
    let last = -1;
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * 2 * Math.PI;
      const x = Math.round(cx + rx * Math.cos(t));
      const y = Math.round(cy + ry * Math.sin(t));
      const at = y * 4096 + x;
      if (at === last) continue;
      last = at;
      this.set(x, y, color, a);
    }
  }

  /** A line; `r` > 0 draws it with a round brush of that radius. */
  line(x0: number, y0: number, x1: number, y1: number, color: Color, r = 0, a = 1): void {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      if (r <= 0) this.set(x, y, color, a);
      else this.ellipse(x, y, r, r, color, a);
    }
  }

  /** A filled convex polygon. */
  poly(points: readonly (readonly [number, number])[], color: Color, a = 1): void {
    const ys = points.map((p) => p[1]);
    for (let y = Math.max(0, Math.ceil(Math.min(...ys))); y <= Math.min(this.height - 1, Math.floor(Math.max(...ys))); y++) {
      let l = Number.POSITIVE_INFINITY;
      let r = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i]!;
        const [bx, by] = points[(i + 1) % points.length]!;
        if (y < Math.min(ay, by) || y > Math.max(ay, by)) continue;
        const px = ay === by ? ax : ax + ((y - ay) * (bx - ax)) / (by - ay);
        l = Math.min(l, px, ay === by ? bx : px);
        r = Math.max(r, px, ay === by ? bx : px);
      }
      if (r >= l) this.rect(Math.round(l), y, Math.round(r) - Math.round(l) + 1, 1, color, a);
    }
  }

  /** Colours shared out over rows `y`..`y + h` in flat bands (flat bands are cheap to send). */
  bands(y: number, h: number, stops: readonly Color[], x = 0, w = this.width): void {
    stops.forEach((color, i) => {
      const top = Math.round((h * i) / stops.length);
      this.rect(x, y + top, w, Math.round((h * (i + 1)) / stops.length) - top, color);
    });
  }

  /** Copies `src` with its top-left at (`dx`, `dy`), skipping transparent pixels. */
  stamp(src: { readonly width: number; readonly height: number; readonly data: Uint32Array }, dx: number, dy: number, o: { readonly flip?: boolean; readonly tint?: Color; readonly alpha?: number } = {}): void {
    const x0 = Math.round(dx);
    const y0 = Math.round(dy);
    const t = o.alpha ?? 1;
    for (let y = Math.max(0, -y0); y < src.height && y0 + y < this.height; y++) {
      for (let x = Math.max(0, -x0); x < src.width && x0 + x < this.width; x++) {
        const color = src.data[y * src.width + (o.flip === true ? src.width - 1 - x : x)]!;
        if (color === TRANSPARENT) continue;
        const at = (y0 + y) * this.width + x0 + x;
        const paint = o.tint ?? color;
        this.data[at] = t >= 1 ? paint : blend(this.data[at]!, paint, t);
      }
    }
  }

  /** One line of capitals with its top at `y`; returns its width in pixels. */
  letters(text: string, x: number, y: number, o: LetterOptions): number {
    const font = o.font ?? FONT_7;
    const k = Math.max(1, Math.round(o.scale ?? 1));
    const width = textWidth(text, font, k);
    const left = Math.round(o.align === 'center' ? x - width / 2 : o.align === 'right' ? x - width : x);
    for (const pass of o.shadow === undefined ? [1] : [0, 1]) {
      let at = left;
      let i = 0;
      for (const ch of text.toUpperCase()) {
        const rows = font.glyphs.get(ch);
        const dy = Math.round(o.dy?.(i++) ?? 0);
        rows?.forEach((row, r) => {
          const color = pass === 0 ? o.shadow! : o.low !== undefined && r * 2 >= font.height ? o.low : o.color;
          for (let q = 0; q < row.length; q++) if (row[q] === '#') this.rect(at + q * k + (pass === 0 ? k : 0), y + r * k + dy + (pass === 0 ? k : 0), k, k, color);
        });
        at += ((rows?.[0]?.length ?? font.gap) + 1) * k;
      }
    }
    return width;
  }
}
