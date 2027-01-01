/**
 * Packed 32-bit colours.
 *
 * Every colour in the engine (surface cells, pixel buffers, theme tokens) is one unsigned 32-bit
 * integer, so a cell's colours live in a `Uint32Array` and the presenter compares them with `===`.
 * The top byte says which kind of colour it is; the low 24 bits carry the value:
 *
 * ```text
 *  31        24 23                                0
 * ┌────────────┬──────────────────────────────────┐
 * │    kind    │ value                            │
 * └────────────┴──────────────────────────────────┘
 *   0x00 Default      value 0: the terminal's own default fg or bg (SGR 39 / 49)
 *   0x01 Ansi16       value 0..15: SGR 30–37/90–97 (fg) and 40–47/100–107 (bg)
 *   0x02 Indexed      value 0..255: SGR 38;5;n / 48;5;n
 *   0x03 Rgb          value 0xRRGGBB: SGR 38;2;r;g;b / 48;2;r;g;b
 *   0xFE Transparent  pixel buffers only: "leave the destination pixel alone"
 * ```
 *
 * Why this shape:
 * - **0 means default**, so a zero-filled `Uint32Array` is a valid blank surface.
 * - **Indexed and ANSI colours survive unquantized.** Palette art (≤64 colours per game, report 05
 *   §2.8) can be authored as indexed colours and costs 3× fewer bytes than truecolor.
 * - **ANSI-16 is separate from indexed 0–15** because Tier C terminals only understand the 16-colour
 *   SGR codes, and those 16 belong to the user's theme (report 02 §7 #17).
 * - Rgb values stay below 2^31, so bitwise maths on them never goes negative; only the transparent
 *   sentinel needs `>>> 0`.
 *
 * Quantization (truecolor → 256 → 16) is implemented in `src/engine/render`; this file only fixes
 * the encoding and the signatures.
 */

/** A packed colour (see the file comment for the layout). Stored in `Uint32Array`s. */
export type Color = number;

/** The kind tag stored in a colour's top byte. */
export const ColorKind = {
  Default: 0x00,
  Ansi16: 0x01,
  Indexed: 0x02,
  Rgb: 0x03,
  Transparent: 0xfe,
} as const;
export type ColorKind = (typeof ColorKind)[keyof typeof ColorKind];

/** How many colours a terminal can show. Drives quantization and theme variants. */
export type ColorDepth = 'truecolor' | '256' | '16' | 'mono';

/** The terminal's default foreground or background, whichever slot the colour is used in. */
export const DEFAULT_COLOR: Color = 0;

/** Pixel-buffer sentinel: blits skip these pixels. Never stored in a surface cell. */
export const TRANSPARENT: Color = 0xfe000000;

/** Named ANSI colours, for readable theme and test code. Values are the 0–15 SGR palette slots. */
export const Ansi = {
  Black: 0,
  Red: 1,
  Green: 2,
  Yellow: 3,
  Blue: 4,
  Magenta: 5,
  Cyan: 6,
  White: 7,
  BrightBlack: 8,
  BrightRed: 9,
  BrightGreen: 10,
  BrightYellow: 11,
  BrightBlue: 12,
  BrightMagenta: 13,
  BrightCyan: 14,
  BrightWhite: 15,
} as const;

const clampByte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** A 24-bit colour. Channels are rounded and clamped to 0–255. */
export function rgb(r: number, g: number, b: number): Color {
  return (ColorKind.Rgb << 24) | (clampByte(r) << 16) | (clampByte(g) << 8) | clampByte(b);
}

/** One of the 16 theme colours (SGR 30–37 / 90–97). Throws on an out-of-range index. */
export function ansi(index: number): Color {
  if (!Number.isInteger(index) || index < 0 || index > 15) throw new RangeError(`ANSI colour index out of range: ${index}`);
  return (ColorKind.Ansi16 << 24) | index;
}

/** One of the 256 indexed colours (SGR 38;5;n). Throws on an out-of-range index. */
export function indexed(index: number): Color {
  if (!Number.isInteger(index) || index < 0 || index > 255) throw new RangeError(`indexed colour out of range: ${index}`);
  return (ColorKind.Indexed << 24) | index;
}

/**
 * Parses `#rgb`, `#rrggbb` (the `#` is optional) into a 24-bit colour. Throws on anything else, so a
 * typo in a theme file fails loudly at load time instead of rendering black.
 */
export function hex(value: string): Color {
  const s = value.startsWith('#') ? value.slice(1) : value;
  if (!/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s)) throw new SyntaxError(`not a hex colour: ${JSON.stringify(value)}`);
  const full = s.length === 3 ? s[0]! + s[0]! + s[1]! + s[1]! + s[2]! + s[2]! : s;
  return (ColorKind.Rgb << 24) | Number.parseInt(full, 16);
}

/** The kind tag of a colour. */
export function colorKind(c: Color): number {
  return c >>> 24;
}

/** The low 24 bits: the RGB value for Rgb colours, the palette index for Ansi16/Indexed. */
export function colorValue(c: Color): number {
  return c & 0xffffff;
}

/** Red channel of an Rgb colour (meaningless for other kinds). */
export function red(c: Color): number {
  return (c >>> 16) & 0xff;
}

/** Green channel of an Rgb colour (meaningless for other kinds). */
export function green(c: Color): number {
  return (c >>> 8) & 0xff;
}

/** Blue channel of an Rgb colour (meaningless for other kinds). */
export function blue(c: Color): number {
  return c & 0xff;
}

/** The xterm defaults for the 16 theme colours, used when the terminal's real palette is unknown. */
export const XTERM_ANSI16: readonly number[] = Object.freeze([
  0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5, 0x7f7f7f, 0xff0000, 0x00ff00,
  0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff,
]);

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

/**
 * The 0xRRGGBB value of an xterm-256 index: 0–15 from `ansi16` (the terminal's palette when the
 * probe read it via OSC 4, else xterm's defaults), 16–231 the 6×6×6 cube, 232–255 the grey ramp.
 */
export function xterm256Rgb(index: number, ansi16: readonly number[] = XTERM_ANSI16): number {
  if (index < 16) return ansi16[index] ?? XTERM_ANSI16[index] ?? 0;
  if (index < 232) {
    const i = index - 16;
    return (CUBE_LEVELS[Math.floor(i / 36)]! << 16) | (CUBE_LEVELS[Math.floor(i / 6) % 6]! << 8) | CUBE_LEVELS[i % 6]!;
  }
  const v = 8 + (index - 232) * 10;
  return (v << 16) | (v << 8) | v;
}

/**
 * The 0xRRGGBB value a colour shows as, or `undefined` for Default and Transparent (their real
 * colour belongs to the terminal and is only known if the probe read OSC 10/11).
 */
export function resolveRgb(c: Color, ansi16?: readonly number[]): number | undefined {
  switch (c >>> 24) {
    case ColorKind.Rgb:
      return c & 0xffffff;
    case ColorKind.Ansi16:
      return xterm256Rgb(c & 0x0f, ansi16);
    case ColorKind.Indexed:
      return xterm256Rgb(c & 0xff, ansi16);
    default:
      return undefined;
  }
}

/**
 * Linear blend from `a` (t = 0) to `b` (t = 1) in sRGB, for fades, gradients and hover tints.
 * Palette colours are resolved through `ansi16` first. When either side is Default or Transparent
 * there is no RGB value to blend, so the result snaps to the nearer endpoint instead of guessing.
 */
export function mix(a: Color, b: Color, t: number, ansi16?: readonly number[]): Color {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  const ra = resolveRgb(a, ansi16);
  const rb = resolveRgb(b, ansi16);
  if (ra === undefined || rb === undefined) return k < 0.5 ? a : b;
  const ch = (shift: number): number => {
    const x = (ra >>> shift) & 0xff;
    const y = (rb >>> shift) & 0xff;
    return x + (y - x) * k;
  };
  return rgb(ch(16), ch(8), ch(0));
}

/** Minimum contrast for words and numbers (WCAG 2 AA), and for icons, borders and bars (WCAG 1.4.11). */
export const MIN_TEXT_CONTRAST = 4.5;
export const MIN_GLYPH_CONTRAST = 3;

function channelLuminance(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(value: number): number {
  return 0.2126 * channelLuminance((value >> 16) & 0xff) + 0.7152 * channelLuminance((value >> 8) & 0xff) + 0.0722 * channelLuminance(value & 0xff);
}

/**
 * WCAG 2 contrast ratio (1–21) of two colours, or undefined when either has no RGB (Default,
 * Transparent: the terminal's own colour). Palette colours resolve through `ansi16` (xterm's when
 * absent), so for those it is an estimate.
 */
export function colorContrast(a: Color, b: Color, ansi16?: readonly number[]): number | undefined {
  const x = resolveRgb(a, ansi16);
  const y = resolveRgb(b, ansi16);
  if (x === undefined || y === undefined) return undefined;
  const lx = relativeLuminance(x);
  const ly = relativeLuminance(y);
  return (Math.max(lx, ly) + 0.05) / (Math.min(lx, ly) + 0.05);
}

/**
 * `fg` when it reaches `min` against `bg` (or when there is no telling), else the first of
 * `fallbacks` that does, else the fallback (or `fg`) with the most contrast. Games use it to keep
 * their own colours for HUD text and fall back to theme tokens (`text.primary`, …) where a theme's
 * surface would swallow them.
 */
export function legibleOn(fg: Color, bg: Color, min: number, fallbacks: readonly Color[]): Color {
  const own = colorContrast(fg, bg);
  if (own === undefined || own >= min) return fg;
  let best = fg;
  let bestRatio = own;
  for (const c of fallbacks) {
    const r = colorContrast(c, bg);
    if (r === undefined) continue;
    if (r >= min) return c;
    if (r > bestRatio) {
      best = c;
      bestRatio = r;
    }
  }
  return best;
}

/** A readable form for logs, `sudocade doctor` and test failures: `#ff9a4d`, `ansi(3)`, `idx(208)`, `default`. */
export function colorToString(c: Color): string {
  switch (c >>> 24) {
    case ColorKind.Default:
      return 'default';
    case ColorKind.Ansi16:
      return `ansi(${c & 0x0f})`;
    case ColorKind.Indexed:
      return `idx(${c & 0xff})`;
    case ColorKind.Rgb:
      return `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;
    case ColorKind.Transparent:
      return 'transparent';
    default:
      return `invalid(0x${(c >>> 0).toString(16)})`;
  }
}

/**
 * Maps any colour to one the target depth can show. Implemented in `src/engine/render`: a perceptual
 * nearest-colour LUT for 256, the user's own palette (read via OSC 4) for 16, and identity for
 * truecolor. Must be pure and fast enough to call per changed cell (implementations cache by value).
 * Default and Transparent map to themselves.
 */
export type QuantizeFn = (color: Color) => Color;

/** A quantizer bound to one colour depth (and, for 16 colours, to one terminal palette). */
export interface Quantizer {
  /** The depth every output colour fits in. */
  readonly depth: ColorDepth;
  /** Maps a colour to the nearest one this depth can show. */
  readonly quantize: QuantizeFn;
  /**
   * Bits kept per RGB channel before encoding (8 = exact). Report 05 §2.8: 5 bits cut textured
   * frames by ~20% because neighbouring cells start sharing SGR codes. Ignored below truecolor.
   */
  readonly rgbBits: 4 | 5 | 6 | 8;
}

/** Builds a quantizer. `ansi16` is the terminal's palette when known (16-colour fitting needs it). */
export type QuantizerFactory = (depth: ColorDepth, options?: { readonly ansi16?: readonly number[]; readonly rgbBits?: 4 | 5 | 6 | 8 }) => Quantizer;
