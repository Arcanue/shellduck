/**
 * A tiny 5-pixel-tall block font for Snake's logo and big numbers, drawn in half-block pixels
 * (one pixel = one column by half a row). Only the glyphs the game shows are defined.
 */

/** Glyph rows, top to bottom; '#' is ink. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  S: ['###', '#..', '###', '..#', '###'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#'],
  A: ['.##.', '#..#', '####', '#..#', '#..#'],
  K: ['#..#', '#.#.', '##..', '#.#.', '#..#'],
  E: ['###', '#..', '##.', '#..', '###'],
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#', '##', '.#', '.#', '.#'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '.##', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '..#', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  ' ': ['..', '..', '..', '..', '..'],
});

/** Glyph height in pixels. */
export const FONT_H = 5;

/** True when every character of `text` has a glyph. */
export function fontHas(text: string): boolean {
  for (const ch of text) if (GLYPHS[ch] === undefined) return false;
  return true;
}

/** Width in pixels of `text` at `scale` (one pixel of space between glyphs). */
export function fontWidth(text: string, scale = 1): number {
  let w = 0;
  let n = 0;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g === undefined) continue;
    w += g[0]!.length;
    n++;
  }
  return (w + Math.max(0, n - 1)) * scale;
}

/**
 * Calls `ink(px, py)` for every inked pixel of `text` drawn at pixel (x, y), `scale` pixels per font
 * pixel. Unknown characters are skipped.
 */
export function fontPixels(text: string, x: number, y: number, scale: number, ink: (px: number, py: number) => void): void {
  let cx = x;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g === undefined) continue;
    for (let row = 0; row < g.length; row++) {
      const line = g[row]!;
      for (let col = 0; col < line.length; col++) {
        if (line[col] !== '#') continue;
        for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) ink(cx + col * scale + dx, y + row * scale + dy);
      }
    }
    cx += (g[0]!.length + 1) * scale;
  }
}
