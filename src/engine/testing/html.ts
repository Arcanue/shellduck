/**
 * ScreenSnapshot → a standalone HTML page that looks like the terminal: colours, bold / italic /
 * underline / strikethrough / inverse / dim, wide glyphs, on the impersonated terminal's own
 * default colours. shot.mjs turns it into a PNG with headless Chrome.
 *
 * Layout is a fixed cell grid (every cell an inline-block of exactly cellWidth × cellHeight), so
 * columns line up whatever the font's real advance is, and the page size is known before Chrome
 * renders it. Block elements (U+2580–U+259F, sextants U+1FB00–U+1FB3B) are drawn as CSS rectangles
 * rather than font glyphs: fonts leave hairline gaps between rows, and half-block pixel art is the
 * engine's main way of drawing games.
 */

import type { CellColor, ScreenCell, ScreenSnapshot } from './screen.js';

/** VS Code's default ANSI palette (ptyrun.py answers OSC 4 with the same values). */
export const DEFAULT_PALETTE: readonly string[] = Object.freeze([
  '#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
  '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff',
]);

/** Rendering options. */
export interface HtmlOptions {
  /** Page title and caption. */
  readonly title?: string;
  /** Default foreground / background, '#rrggbb' or 'rrggbb' (the recording's profile colours). */
  readonly fg?: string;
  readonly bg?: string;
  readonly palette?: readonly string[];
  /** Cell size in CSS pixels (default 9 × 18 with a 15 px font). */
  readonly cellWidth?: number;
  readonly cellHeight?: number;
  readonly fontSize?: number;
  readonly fontFamily?: string;
  /** Padding around the grid in CSS pixels (default 12). */
  readonly padding?: number;
  /** Draw the cursor as an outlined cell when it is visible (default false: games hide it). */
  readonly cursor?: boolean;
  /** A caption line under the grid (size, profile, replay point). Default: none. */
  readonly caption?: string;
}

const CAPTION_HEIGHT = 22;

/** Pixel size of the page for a grid, so headless Chrome can be given an exact window. */
export function htmlPageSize(cols: number, rows: number, opts: HtmlOptions = {}): { width: number; height: number } {
  const cw = opts.cellWidth ?? 9;
  const ch = opts.cellHeight ?? 18;
  const pad = opts.padding ?? 12;
  return { width: cols * cw + 2 * pad, height: rows * ch + 2 * pad + (opts.caption ? CAPTION_HEIGHT : 0) };
}

function hex(color: string): string {
  return color.startsWith('#') ? color : `#${color}`;
}

/** The CSS colour of a palette index (0–255). */
export function paletteColor(index: number, palette: readonly string[] = DEFAULT_PALETTE): string {
  if (index < 16) return palette[index] ?? DEFAULT_PALETTE[index]!;
  if (index < 232) {
    const i = index - 16;
    const lv = [0, 95, 135, 175, 215, 255];
    return rgbHex(lv[Math.floor(i / 36)]!, lv[Math.floor(i / 6) % 6]!, lv[i % 6]!);
  }
  const g = 8 + (index - 232) * 10;
  return rgbHex(g, g, g);
}

function rgbHex(r: number, g: number, b: number): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function resolve(color: CellColor, fallback: string, palette: readonly string[]): string {
  if (color.mode === 'default') return fallback;
  if (color.mode === 'palette') return paletteColor(color.index, palette);
  return rgbHex((color.rgb >> 16) & 255, (color.rgb >> 8) & 255, color.rgb & 255);
}

/** Mixes two '#rrggbb' colours (for dim text: the foreground pulled toward the background). */
function mix(a: string, b: string, t: number): string {
  const pa = Number.parseInt(a.slice(1), 16);
  const pb = Number.parseInt(b.slice(1), 16);
  const ch = (shift: number): number => Math.round(((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t);
  return rgbHex(ch(16), ch(8), ch(0));
}

/** A filled rectangle inside a cell, in fractions of the cell: x, y, width, height. */
type Rect4 = readonly [number, number, number, number];

const Q = { ul: [0, 0, 0.5, 0.5], ur: [0.5, 0, 0.5, 0.5], ll: [0, 0.5, 0.5, 0.5], lr: [0.5, 0.5, 0.5, 0.5] } as const satisfies Record<string, Rect4>;

/** Rectangles for a block-element or sextant code point, or undefined for any other glyph. */
export function blockRects(cp: number): readonly Rect4[] | undefined {
  if (cp === 0x2580) return [[0, 0, 1, 0.5]];
  if (cp >= 0x2581 && cp <= 0x2588) {
    const k = cp - 0x2580;
    return [[0, 1 - k / 8, 1, k / 8]];
  }
  if (cp >= 0x2589 && cp <= 0x258f) {
    const k = 0x2590 - cp; // 2589 = 7/8 … 258F = 1/8
    return [[0, 0, k / 8, 1]];
  }
  if (cp === 0x2590) return [[0.5, 0, 0.5, 1]];
  if (cp === 0x2594) return [[0, 0, 1, 1 / 8]];
  if (cp === 0x2595) return [[7 / 8, 0, 1 / 8, 1]];
  const quadrants: Readonly<Record<number, readonly Rect4[]>> = {
    0x2596: [Q.ll],
    0x2597: [Q.lr],
    0x2598: [Q.ul],
    0x2599: [Q.ul, Q.ll, Q.lr],
    0x259a: [Q.ul, Q.lr],
    0x259b: [Q.ul, Q.ur, Q.ll],
    0x259c: [Q.ul, Q.ur, Q.lr],
    0x259d: [Q.ur],
    0x259e: [Q.ur, Q.ll],
    0x259f: [Q.ur, Q.ll, Q.lr],
  };
  if (quadrants[cp]) return quadrants[cp];
  if (cp >= 0x1fb00 && cp <= 0x1fb3b) {
    // Sextants enumerate the 2×3 patterns 1..62 in bit order (bit 0 top-left, bit 1 top-right,
    // bit 2 middle-left, …), skipping 21 and 42, which are the half blocks ▌ and ▐.
    let n = cp - 0x1fb00 + 1;
    if (n >= 21) n++;
    if (n >= 42) n++;
    const rects: Rect4[] = [];
    for (let bit = 0; bit < 6; bit++) {
      if (n & (1 << bit)) rects.push([(bit % 2) * 0.5, Math.floor(bit / 2) / 3, 0.5, 1 / 3]);
    }
    return rects;
  }
  return undefined;
}

/** Shade characters: drawn as the foreground at partial opacity over the background. */
const SHADES: Readonly<Record<number, number>> = { 0x2591: 0.25, 0x2592: 0.5, 0x2593: 0.75 };

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

interface CellStyle {
  readonly fg: string;
  readonly bg: string | undefined;
  readonly css: string;
}

function cellStyle(c: ScreenCell, fg0: string, bg0: string, palette: readonly string[]): CellStyle {
  let fg = resolve(c.fg, fg0, palette);
  let bg: string | undefined = c.bg.mode === 'default' ? undefined : resolve(c.bg, bg0, palette);
  if (c.inverse) {
    const f = fg;
    fg = bg ?? bg0;
    bg = f;
  }
  if (c.dim) fg = mix(fg, bg ?? bg0, 0.4);
  if (c.invisible) fg = bg ?? bg0;
  const deco = [c.underline ? 'underline' : '', c.strikethrough ? 'line-through' : '', c.overline ? 'overline' : ''].filter(Boolean).join(' ');
  let css = `color:${fg}`;
  if (bg) css += `;background:${bg}`;
  if (c.bold) css += ';font-weight:700';
  if (c.italic) css += ';font-style:italic';
  if (deco) css += `;text-decoration:${deco}`;
  return { fg, bg, css };
}

/** Renders a snapshot as a standalone HTML page. */
export function screenToHtml(s: ScreenSnapshot, opts: HtmlOptions = {}): string {
  const cw = opts.cellWidth ?? 9;
  const ch = opts.cellHeight ?? 18;
  const fontSize = opts.fontSize ?? 15;
  const pad = opts.padding ?? 12;
  const fg0 = hex(opts.fg ?? 'd8d8d8');
  const bg0 = hex(opts.bg ?? '1d1f21');
  const palette = opts.palette ?? DEFAULT_PALETTE;
  const font = opts.fontFamily ?? 'Menlo, "SF Mono", "DejaVu Sans Mono", "Liberation Mono", Consolas, monospace';
  const size = htmlPageSize(s.cols, s.rows, opts);
  const rows: string[] = [];
  for (let y = 0; y < s.rows; y++) {
    const row = s.cells[y]!;
    let html = '';
    let openCss: string | undefined;
    for (let x = 0; x < s.cols; x++) {
      const c = row[x]!;
      if (c.width === 0) continue;
      const st = cellStyle(c, fg0, bg0, palette);
      if (st.css !== openCss) {
        if (openCss !== undefined) html += '</span>';
        html += `<span style="${st.css}">`;
        openCss = st.css;
      }
      const cursorHere = opts.cursor === true && s.cursorVisible && s.cursor.x === x && s.cursor.y === y;
      const cls = [c.width === 2 ? 'w' : '', cursorHere ? 'cur' : ''].filter(Boolean).join(' ');
      const clsAttr = cls ? ` class="${cls}"` : '';
      const cp = c.chars.codePointAt(0) ?? 32;
      const rects = c.chars.length <= 2 ? blockRects(cp) : undefined;
      const shade = SHADES[cp];
      if (rects || shade !== undefined) {
        const bg = st.bg ?? bg0;
        const layers = rects
          ? rects.map(([rx, ry, rw, rh]) => `linear-gradient(${st.fg},${st.fg}) ${rx * cw}px ${ry * ch}px/${rw * cw}px ${rh * ch}px no-repeat`)
          : [`linear-gradient(${mix(bg, st.fg, shade!)},${mix(bg, st.fg, shade!)})`];
        html += `<t${clsAttr} style="background:${layers.join(',')},${bg}"></t>`;
      } else {
        html += `<t${clsAttr}>${escapeHtml(c.chars)}</t>`;
      }
    }
    if (openCss !== undefined) html += '</span>';
    rows.push(`<div class="r">${html}</div>`);
  }
  const title = escapeHtml(opts.title ?? 'terminal');
  const caption = opts.caption ? `<div class="cap">${escapeHtml(opts.caption)}</div>` : '';
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title>
<meta name="harness-size" content="${size.width}x${size.height}">
<style>
html,body{margin:0;padding:0;background:${bg0}}
.term{padding:${pad}px;width:${s.cols * cw}px;color:${fg0};font:${fontSize}px/${ch}px ${font};font-variant-ligatures:none;font-kerning:none}
.r{display:flex;height:${ch}px;white-space:pre}
.r span{display:flex}
t{display:inline-block;width:${cw}px;height:${ch}px;text-align:center;overflow:visible}
t.w{width:${2 * cw}px}
t.cur{outline:1px solid ${fg0};outline-offset:-1px}
.cap{height:${CAPTION_HEIGHT}px;line-height:${CAPTION_HEIGHT}px;font:12px ${font};color:${mix(fg0, bg0, 0.45)}}
</style></head>
<body><div class="term">
${rows.join('\n')}
${caption}</div></body></html>
`;
}
