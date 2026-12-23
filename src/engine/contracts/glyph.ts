/**
 * Glyph safety tiers, pixel modes and border sets.
 *
 * Terminals disagree about which characters exist and how wide they are (report 02 §5). Half blocks,
 * box drawing and arrows are East-Asian-*Ambiguous*: one cell normally, two in CJK ambiguous-wide
 * mode. Sextants and octants exist only where the terminal draws them itself. Emoji widths vary
 * everywhere. So every glyph the engine draws belongs to a safety tier, the capability probe decides
 * the highest tier the terminal can take, and layout-critical art carries a fallback for each tier.
 */

/**
 * Glyph safety tier (report 02 §5). A terminal's tier is the highest set it renders at a known width:
 *
 * - **0 (G0)**: ASCII 0x20–0x7E only. Tier D, the Linux console, and any terminal in ambiguous-wide
 *   mode (where box drawing and half blocks become two cells wide).
 * - **1 (G1)**: box drawing, block elements (`█ ▀ ▄ ▌ ▐ ░ ▒ ▓`), quadrants, simple markers and
 *   arrows. Safe in every target GUI terminal.
 * - **2 (G2)**: G1 plus braille, sextants, octants, smooth mosaics and Powerline glyphs, which only
 *   terminals with built-in block drawing get right (allowlist in `term/`).
 * - **3 (G3)**: emoji, VS16 and ZWJ sequences measured at their expected width. Even then they stay
 *   out of game grids and layout-critical text; G3 only allows them in free-flowing text.
 */
export type GlyphTier = 0 | 1 | 2 | 3;

/**
 * How a pixel buffer maps onto cells. Each cell shows at most two colours (fg and bg), so the finer
 * modes trade colour accuracy for edge sharpness (report 05 §2.2):
 *
 * | Mode       | Pixels per cell | Glyphs                    | Needs                         |
 * |------------|-----------------|---------------------------|-------------------------------|
 * | `cell`     | 1×1             | space with a background   | colour only (ambiguous-wide)  |
 * | `half`     | 1×2             | `▀` `▄` (square pixels)   | G1, narrow ambiguous glyphs   |
 * | `quadrant` | 2×2             | U+2596–259F plus halves   | G1, narrow ambiguous glyphs   |
 * | `sextant`  | 2×3             | U+1FB00–1FB3B             | G2 allowlist (`unicode.sextants`) |
 * | `octant`   | 2×4             | U+1CD00–1CDE5             | G2 allowlist (`unicode.octants`)  |
 *
 * `half` is the universal baseline; finer modes are optional enhancements.
 */
export type PixelMode = 'cell' | 'half' | 'quadrant' | 'sextant' | 'octant';

/** Pixel modes from coarsest to finest; a blit that cannot use its mode falls back leftwards. */
export const PIXEL_MODES: readonly PixelMode[] = Object.freeze(['cell', 'half', 'quadrant', 'sextant', 'octant']);

/** Pixels per cell for each mode: `x` across, `y` down. */
export const PIXELS_PER_CELL: Readonly<Record<PixelMode, { readonly x: number; readonly y: number }>> = Object.freeze({
  cell: { x: 1, y: 1 },
  half: { x: 1, y: 2 },
  quadrant: { x: 2, y: 2 },
  sextant: { x: 2, y: 3 },
  octant: { x: 2, y: 4 },
});

/** Code points the pixel layer and presenter treat specially. */
export const BlockGlyph = {
  /** U+0020: a cell showing only its background. */
  Space: 0x20,
  /** U+2580 `▀`: top pixel = fg, bottom pixel = bg. The canonical half-block glyph. */
  UpperHalf: 0x2580,
  /** U+2584 `▄`: top pixel = bg, bottom pixel = fg. Used when the top pixel is the terminal default. */
  LowerHalf: 0x2584,
  /** U+2588 `█`: both pixels = fg. Read back but never written by the half-block encoder. */
  FullBlock: 0x2588,
} as const;

/** The eight characters of a box border. Each must be a single narrow grapheme. */
export interface BorderChars {
  readonly topLeft: string;
  readonly top: string;
  readonly topRight: string;
  readonly left: string;
  readonly right: string;
  readonly bottomLeft: string;
  readonly bottom: string;
  readonly bottomRight: string;
}

/** Named border styles. `ascii` is the G0 fallback every other style degrades to. */
export type BorderStyle = 'ascii' | 'single' | 'rounded' | 'heavy' | 'double' | 'block';

const border = (s: string): BorderChars => {
  const c = [...s];
  return Object.freeze({
    topLeft: c[0]!,
    top: c[1]!,
    topRight: c[2]!,
    left: c[3]!,
    right: c[4]!,
    bottomLeft: c[5]!,
    bottom: c[6]!,
    bottomRight: c[7]!,
  });
};

/** Border character sets. All non-ASCII ones are G1 (box drawing U+2500–257F, blocks U+2580–259F). */
export const BORDERS: Readonly<Record<BorderStyle, BorderChars>> = Object.freeze({
  ascii: border('+-+||+-+'),
  single: border('┌─┐││└─┘'),
  rounded: border('╭─╮││╰─╯'),
  heavy: border('┏━┓┃┃┗━┛'),
  double: border('╔═╗║║╚═╝'),
  block: border('▛▀▜▌▐▙▄▟'),
});

/** The minimum glyph tier each border style needs. */
export const BORDER_TIER: Readonly<Record<BorderStyle, GlyphTier>> = Object.freeze({
  ascii: 0,
  single: 1,
  rounded: 1,
  heavy: 1,
  double: 1,
  block: 1,
});

/**
 * The border to actually draw: the requested style when the terminal's glyph tier allows it, else
 * ASCII. Report 02 §4.1: rounded on A/B, light or ASCII on C, ASCII on D and in ambiguous-wide mode.
 */
export function borderFor(style: BorderStyle, tier: GlyphTier): BorderChars {
  return BORDER_TIER[style] <= tier ? BORDERS[style] : BORDERS.ascii;
}

/**
 * A glyph with per-tier forms, for icons, markers and any layout-critical character (report 02 §5:
 * every glyph token carries an ASCII fallback). `g0` is required and must be printable ASCII; each
 * richer form is optional and must occupy the same number of columns as `g0` at its tier, so
 * swapping forms never moves a layout.
 *
 * ```ts
 * const star: TieredGlyph = { g0: '*', g2: '★' };   // '★' needs the G2 font allowlist
 * ```
 */
export interface TieredGlyph {
  readonly g0: string;
  readonly g1?: string;
  readonly g2?: string;
  readonly g3?: string;
}

/** The richest form of `glyph` that the terminal's glyph tier allows, falling back towards `g0`. */
export function pickGlyph(glyph: TieredGlyph, tier: GlyphTier): string {
  if (tier >= 3 && glyph.g3 !== undefined) return glyph.g3;
  if (tier >= 2 && glyph.g2 !== undefined) return glyph.g2;
  if (tier >= 1 && glyph.g1 !== undefined) return glyph.g1;
  return glyph.g0;
}
