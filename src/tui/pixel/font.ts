/**
 * Pixel lettering for titles: a 7-pixel face, drawn at whole-number scales, and a 5-pixel face for
 * tight columns. Capitals, digits and a little punctuation; anything else draws as a gap, so callers
 * keep titles to those (every title is upper-cased here).
 */

import type { Color } from '../../engine/contracts/index.js';
import type { PixelPainter } from './painter.js';

/** One face. */
export interface PixelFont {
  readonly height: number;
  readonly glyphs: ReadonlyMap<string, readonly string[]>;
  /** Width of a character the face does not have (and of a space). */
  readonly gap: number;
}

/** Reads faces drawn as rows of glyphs: a line of the characters, then `height` lines of pixels. */
function face(height: number, gap: number, blocks: readonly string[]): PixelFont {
  const glyphs = new Map<string, readonly string[]>();
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const names = lines[0]!.trim().split(/\s+/);
    const rows = lines.slice(1, 1 + height).map((l) => l.trim().split(/\s+/));
    names.forEach((n, i) => glyphs.set(n, Object.freeze(rows.map((r) => r[i]!))));
  }
  return Object.freeze({ height, gap, glyphs });
}

export const FONT_7: PixelFont = face(7, 3, [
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
!  ?     .  ,  -   '  :  +   /   &     %     #
## .###. .. .. ... #. .. ... ..# .##.. #...# .#.#.
## #...# .. .. ... #. ## ... ..# #..#. ....# #####
## ....# .. .. ... .. ## .#. .#. #.#.. ...#. .#.#.
## ..##. .. .. ### .. .. ### .#. .#... ..#.. .#.#.
## ..#.. .. .. ... .. ## .#. .#. #.#.# .#... .#.#.
.. ..... ## .# ... .. ## ... #.. #..#. #.... #####
## ..#.. ## #. ... .. .. ... #.. .##.# #...# .#.#.`,
  `
…
........
........
........
........
........
##.##.##
##.##.##`,
]);

export const FONT_5: PixelFont = face(5, 2, [
  `
A   B   C   D   E   F   G   H   I J   K   L   M
.#. ##. .## ##. ### ### .## #.# # ..# #.# #.. #...#
#.# #.# #.. #.# #.. #.. #.. #.# # ..# #.# #.. ##.##
### ##. #.. #.# ##. ##. #.# ### # ..# ##. #.. #.#.#
#.# #.# #.. #.# #.. #.. #.# #.# # #.# #.# #.. #...#
#.# ##. .## ##. ### #.. .## #.# # .#. #.# ### #...#`,
  `
N    O   P   Q   R   S   T   U   V   W     X   Y   Z
#..# ### ##. ### ##. .## ### #.# #.# #...# #.# #.# ###
##.# #.# #.# #.# #.# #.. .#. #.# #.# #...# #.# #.# ..#
#.## #.# ##. #.# ##. .#. .#. #.# #.# #.#.# .#. .#. .#.
#..# #.# #.. ### #.# ..# .#. #.# #.# ##.## #.# .#. #..
#..# ### #.. ..# #.# ##. .#. ### .#. #...# #.# .#. ###`,
  `
0   1  2   3   4   5   6   7   8   9   ! ?   . , -   ' : + / & % #
### .# ##. ##. #.# ### .## ### ### ### # ##. . . .. # . ... ..# .#. #.# #.#
#.# ## ..# ..# #.# #.. #.. ..# #.# #.# # ..# . . .. . # .#. ..# #.. ..# ###
#.# .# .#. .#. ### ##. ### .#. ### ### # .#. . . ## . . ### .#. .#. .#. #.#
#.# .# #.. ..# ..# ..# #.# .#. #.# ..# . ... . # .. . # .#. #.. #.# #.. ###
### .# ### ##. ..# ##. ### .#. ### ##. # .#. # # .. . . ... #.. .## #.# #.#`,
  `
…
.....
.....
.....
.....
#.#.#`,
]);

const pixelsOf = (font: PixelFont, ch: string): readonly string[] | undefined => font.glyphs.get(ch);
const widthOf = (font: PixelFont, ch: string): number => pixelsOf(font, ch)?.[0]?.length ?? font.gap;

/** Pixels one line of `text` takes at `scale` (letters one font pixel apart). */
export function pixelTextWidth(text: string, font: PixelFont = FONT_7, scale = 1): number {
  let w = 0;
  for (const ch of text.toUpperCase()) w += widthOf(font, ch) + 1;
  return Math.max(0, w - 1) * scale;
}

export interface PixelTextOptions {
  readonly font?: PixelFont;
  readonly scale?: number;
  /** Colour per font row, top to bottom (one colour, or a gradient's stops). */
  readonly fill: readonly Color[];
  /** A drop shadow, one font pixel down and right. */
  readonly shadow?: Color;
  readonly alpha?: number;
  /** Vertical offset in pixels of letter `i` (letters that bob on water, or drop in). */
  readonly dy?: (index: number) => number;
  /** Opacity of letter `i` (letters that appear one by one). */
  readonly letterAlpha?: (index: number) => number;
  /** Extra light at pixel column `x` of the line, 0..1 (a shine that sweeps across). */
  readonly shine?: (x: number) => number;
  readonly shineColor?: Color;
}

/** Draws one line of `text` with its top-left at (`x`, `y`); returns its width in pixels. */
export function drawPixelText(p: PixelPainter, text: string, x: number, y: number, o: PixelTextOptions): number {
  const font = o.font ?? FONT_7;
  const k = Math.max(1, Math.round(o.scale ?? 1));
  const draw = (ox: number, oy: number, shadow: Color | undefined): void => {
    let cx = 0;
    let index = 0;
    for (const ch of text.toUpperCase()) {
      const px = pixelsOf(font, ch);
      const w = widthOf(font, ch);
      if (px !== undefined) {
        const dy = Math.round(o.dy?.(index) ?? 0);
        const alpha = (o.alpha ?? 1) * (o.letterAlpha?.(index) ?? 1);
        for (let r = 0; r < font.height; r++) {
          const row = px[r]!;
          const fill = o.fill[Math.min(o.fill.length - 1, Math.floor((r * o.fill.length) / font.height))]!;
          for (let c = 0; c < row.length; c++) {
            if (row[c] !== '#') continue;
            const gx = (cx + c) * k;
            p.rect(x + ox + gx, y + oy + r * k + dy, k, k, shadow ?? fill, alpha);
            if (shadow === undefined && o.shine !== undefined && o.shineColor !== undefined) {
              const s = o.shine(gx);
              if (s > 0) p.rect(x + ox + gx, y + oy + r * k + dy, k, k, o.shineColor, s * alpha);
            }
          }
        }
      }
      cx += w + 1;
      index++;
    }
  };
  if (o.shadow !== undefined) draw(k, k, o.shadow);
  draw(0, 0, undefined);
  return pixelTextWidth(text, font, k);
}

/** How a title is set in a box: its lines, face and scale. */
export interface TitleFit {
  readonly lines: readonly string[];
  readonly font: PixelFont;
  readonly scale: number;
  /** Pixels of the widest line, and of all lines (with the shadow row and the leading). */
  readonly width: number;
  readonly height: number;
}

/** Leading between title lines, in font pixels. */
const LEADING = 2;

/**
 * The largest setting of `text` that fits `maxWidth × maxHeight` pixels: the 7-pixel face at the
 * largest scale, on up to `maxLines` lines broken at spaces, else the 5-pixel face. Undefined when
 * not even that fits, or a letter has no picture (Zoë, 小鸭): the caller then shows plain text.
 */
export function fitTitle(text: string, maxWidth: number, maxHeight: number, o: { readonly maxScale?: number; readonly maxLines?: number } = {}): TitleFit | undefined {
  const words = text.toUpperCase().split(/\s+/).filter((w) => w !== '');
  if (words.length === 0 || [...words.join('')].some((ch) => !FONT_7.glyphs.has(ch) || !FONT_5.glyphs.has(ch))) return undefined;
  const maxLines = Math.max(1, o.maxLines ?? 1);
  const wrap = (font: PixelFont, scale: number): string[] | undefined => {
    const lines: string[] = [];
    let line = '';
    for (const w of words) {
      const next = line === '' ? w : `${line} ${w}`;
      if (pixelTextWidth(next, font, scale) + scale <= maxWidth) line = next;
      else {
        if (line === '' || pixelTextWidth(w, font, scale) + scale > maxWidth) return undefined;
        lines.push(line);
        line = w;
      }
    }
    lines.push(line);
    return lines.length <= maxLines ? lines : undefined;
  };
  const tries: { font: PixelFont; scale: number }[] = [];
  for (let s = o.maxScale ?? 2; s >= 1; s--) tries.push({ font: FONT_7, scale: s });
  tries.push({ font: FONT_5, scale: 1 });
  for (const { font, scale } of tries) {
    const lines = wrap(font, scale);
    if (lines === undefined) continue;
    const height = lines.length * (font.height + LEADING) * scale - (LEADING - 1) * scale;
    if (height > maxHeight) continue;
    return { lines, font, scale, width: Math.max(...lines.map((l) => pixelTextWidth(l, font, scale))) + scale, height };
  }
  return undefined;
}

/** Draws a fitted title; lines are aligned inside `boxWidth` pixels. */
export function drawTitle(p: PixelPainter, fit: TitleFit, x: number, y: number, boxWidth: number, align: 'left' | 'center', o: Omit<PixelTextOptions, 'font' | 'scale'>): void {
  fit.lines.forEach((line, i) => {
    const w = pixelTextWidth(line, fit.font, fit.scale) + fit.scale;
    drawPixelText(p, line, x + (align === 'center' ? Math.max(0, Math.floor((boxWidth - w) / 2)) : 0), y + i * (fit.font.height + LEADING) * fit.scale, { ...o, font: fit.font, scale: fit.scale });
  });
}
