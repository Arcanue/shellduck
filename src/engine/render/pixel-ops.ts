/**
 * The pixel layer of a Surface: plotting, reading back and blitting pixel buffers in every pixel
 * mode (contracts glyph.ts `PixelMode`).
 *
 * Coordinates: `plot`, `pixelAt` and `fillPixels` address the half-block grid of the view
 * (`px` = column, `py` = row × 2 + half). Blits address the grid of their own mode
 * (`PIXELS_PER_CELL`). Everything is clipped to the view.
 *
 * Rules every writer here keeps:
 * - A cell whose covered pixels are all TRANSPARENT is left untouched, glyph and all, so a sprite's
 *   transparent margin never erases HUD text beside it.
 * - A cell that is written becomes a pixel cell (block glyph or space, no attributes); a wide glyph
 *   it cuts is repaired (invariant 1), even when the partner lies outside the view.
 * - With `transparent: false`, TRANSPARENT source pixels draw as DEFAULT (the terminal background),
 *   since a cell may never store TRANSPARENT (invariant 3).
 * - Partly covered cells keep their other pixels, read back with the same rules as `pixelAt`
 *   (half mode) or the block decode tables (finer modes).
 *
 * Performance: the half-block path is the raycaster path (report 05 §2.3) and has a dedicated
 * inner loop for rows where the source covers both halves; nothing here allocates per call except
 * the resampling fallback, which reuses the core's scratch buffer.
 */

import * as colorContract from '../contracts/color.js';
import type { Color } from '../contracts/color.js';
import type { Rect } from '../contracts/geometry.js';
import * as glyphContract from '../contracts/glyph.js';
import type { PixelMode } from '../contracts/glyph.js';
import * as surfaceContract from '../contracts/surface.js';
import type { BlitOptions, PixelBuffer } from '../contracts/surface.js';
import * as glyphBlocks from './glyph-blocks.js';
import type { BlockPixelMode } from './glyph-blocks.js';
import * as pixelFit from './pixel-fit.js';
import * as pixelResample from './pixel-resample.js';
import * as surfaceCore from './surface-core.js';
import type { MutableStorage, ViewState } from './surface-core.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { DEFAULT_COLOR, TRANSPARENT } = colorContract;
const { PIXELS_PER_CELL, PIXEL_MODES } = glyphContract;
const { CELL_WORDS, CellWord, META_WIDTH_MASK, encodeHalfCell, halfBottom, halfTop } = surfaceContract;
const { BLOCK_GRIDS, blockGlyphs, decodeBlockMask, isBlockMode } = glyphBlocks;
const { encodeBlockCell } = pixelFit;
const { resampleBox } = pixelResample;
const { clampPixelMode, detachWide, ensureScratchPixels, isLive } = surfaceCore;

// ─── Half-block grid: plot, read back, fill ──────────────────────────────────────────────────────

/** Sets one half-block pixel (see Surface.plot). */
export function plotPixel(v: ViewState, px: number, py: number, color: Color): void {
  const c = color >>> 0;
  if (c === TRANSPARENT || !isLive(v)) return;
  const rx = v.ox + Math.floor(px);
  const fy = Math.floor(py);
  const ry = v.oy + Math.floor(fy * 0.5);
  if (!(rx >= v.x0 && rx < v.x1 && ry >= v.y0 && ry < v.y1)) return;
  const st = v.core.storage;
  const cells = st.cells;
  const off = (ry * st.width + rx) * CELL_WORDS;
  if ((cells[off + CellWord.Meta]! & META_WIDTH_MASK) !== 0) detachWide(st, rx, ry);
  if (v.core.pixelMode === 'cell') {
    encodeHalfCell(cells, off, c, c);
  } else {
    const g = cells[off]!;
    const fg = cells[off + CellWord.Fg]!;
    const bg = cells[off + CellWord.Bg]!;
    if ((fy & 1) === 0) encodeHalfCell(cells, off, c, halfBottom(g, fg, bg));
    else encodeHalfCell(cells, off, halfTop(g, fg, bg), c);
  }
  st.damage.mark(rx, ry, 1, 1);
}

/**
 * Reads one half-block pixel back (see Surface.pixelAt). Outside the view, and on a stale view,
 * the answer is TRANSPARENT: there is no pixel there.
 */
export function readPixel(v: ViewState, px: number, py: number): Color {
  if (!isLive(v)) return TRANSPARENT;
  const rx = v.ox + Math.floor(px);
  const fy = Math.floor(py);
  const ry = v.oy + Math.floor(fy * 0.5);
  if (!(rx >= v.x0 && rx < v.x1 && ry >= v.y0 && ry < v.y1)) return TRANSPARENT;
  const st = v.core.storage;
  const off = (ry * st.width + rx) * CELL_WORDS;
  const cells = st.cells;
  const g = cells[off]!;
  const fg = cells[off + CellWord.Fg]!;
  const bg = cells[off + CellWord.Bg]!;
  return (fy & 1) === 0 ? halfTop(g, fg, bg) : halfBottom(g, fg, bg);
}

/** Fills a rect of half-block pixels (see Surface.fillPixels). */
export function fillPixelRect(v: ViewState, pixels: Rect, color: Color): void {
  const c = color >>> 0;
  if (c === TRANSPARENT || !isLive(v)) return;
  const pxa = Math.max(Math.floor(pixels.x), v.x0 - v.ox);
  const pxb = Math.min(Math.floor(pixels.x) + Math.floor(pixels.width), v.x1 - v.ox);
  const pya = Math.max(Math.floor(pixels.y), 2 * (v.y0 - v.oy));
  const pyb = Math.min(Math.floor(pixels.y) + Math.floor(pixels.height), 2 * (v.y1 - v.oy));
  if (!(pxa < pxb && pya < pyb)) return;
  const st = v.core.storage;
  const cells = st.cells;
  const cellMode = v.core.pixelMode === 'cell';
  const rx0 = v.ox + pxa;
  const rx1 = v.ox + pxb;
  const cy0 = pya >> 1;
  const cy1 = (pyb + 1) >> 1;
  for (let cy = cy0; cy < cy1; cy++) {
    const ry = v.oy + cy;
    const topIn = 2 * cy >= pya;
    const botIn = 2 * cy + 1 < pyb;
    detachWide(st, rx0, ry);
    detachWide(st, rx1 - 1, ry);
    let off = (ry * st.width + rx0) * CELL_WORDS;
    for (let rx = rx0; rx < rx1; rx++, off += CELL_WORDS) {
      if (cellMode || (topIn && botIn)) {
        encodeHalfCell(cells, off, c, c);
        continue;
      }
      const g = cells[off]!;
      const fg = cells[off + CellWord.Fg]!;
      const bg = cells[off + CellWord.Bg]!;
      encodeHalfCell(cells, off, topIn ? c : halfTop(g, fg, bg), botIn ? c : halfBottom(g, fg, bg));
    }
  }
  st.damage.mark(rx0, v.oy + cy0, rx1 - rx0, cy1 - cy0);
}

// ─── Blit ────────────────────────────────────────────────────────────────────────────────────────

/** Copies a pixel buffer into the view (see Surface.blit). */
export function blitPixels(v: ViewState, src: PixelBuffer, dx: number, dy: number, options?: BlitOptions): void {
  if (!isLive(v)) return;
  const core = v.core;
  const requested: PixelMode = options?.mode ?? core.pixelMode;
  // Never finer than the surface's own pixel mode: the quality ladder lowers that under load, and a
  // game passing the mode its buffer was drawn in must still get the coarser, cheaper output.
  const ceiling = PIXEL_MODES.indexOf(requested) > PIXEL_MODES.indexOf(core.pixelMode) ? core.pixelMode : requested;
  const mode = clampPixelMode(ceiling, core.caps.pixelModes);
  let keep = options?.transparent !== false;

  const s = options?.source;
  let sx0 = 0;
  let sy0 = 0;
  let sx1 = src.width;
  let sy1 = src.height;
  if (s !== undefined) {
    sx0 = Math.max(0, Math.floor(s.x));
    sy0 = Math.max(0, Math.floor(s.y));
    sx1 = Math.min(src.width, Math.floor(s.x) + Math.floor(s.width));
    sy1 = Math.min(src.height, Math.floor(s.y) + Math.floor(s.height));
  }
  if (!(sx0 < sx1 && sy0 < sy1) || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  let buf = src;
  let sw = sx1 - sx0;
  let sh = sy1 - sy0;
  let x = Math.floor(dx);
  let y = Math.floor(dy);

  if (mode !== requested) {
    const from = PIXELS_PER_CELL[requested];
    const to = PIXELS_PER_CELL[mode];
    if (!keep) {
      // Opaque blit: TRANSPARENT source pixels are DEFAULT before filtering, so only the area
      // outside the source comes out of the resampler as "keep what is there".
      buf = opaqueCopy(src, sx0, sy0, sw, sh);
      sx0 = 0;
      sy0 = 0;
      keep = true;
    }
    const r = resampleBox(buf, sx0, sy0, sw, sh, x, y, from.x / to.x, from.y / to.y, (n) => ensureScratchPixels(core, n).subarray(0, n));
    buf = r.buffer;
    sx0 = 0;
    sy0 = 0;
    sw = r.buffer.width;
    sh = r.buffer.height;
    x = r.qx;
    y = r.qy;
  }

  if (mode === 'half') blitHalf(v, buf, sx0, sy0, sw, sh, x, y, keep);
  else if (mode === 'cell') blitCell(v, buf, sx0, sy0, sw, sh, x, y, keep);
  else if (isBlockMode(mode)) blitBlock(v, mode, buf, sx0, sy0, sw, sh, x, y, keep);
}

/** A tight copy of a source region with TRANSPARENT replaced by DEFAULT (fresh allocation; slow path). */
function opaqueCopy(src: PixelBuffer, sx0: number, sy0: number, sw: number, sh: number): PixelBuffer {
  const data = new Uint32Array(sw * sh);
  for (let j = 0; j < sh; j++) {
    const row = (sy0 + j) * src.stride + sx0;
    for (let i = 0; i < sw; i++) {
      const c = src.data[row + i]!;
      data[j * sw + i] = c === TRANSPARENT ? DEFAULT_COLOR : c;
    }
  }
  return { width: sw, height: sh, data, stride: sw };
}

/**
 * Half-block blit: source pixel `(i, j)` lands on view pixel `(dx + i, dy + j)`, two per cell.
 * Rows where the source covers both halves of every cell take the fast loop (the full-viewport
 * raycaster frame is all such rows).
 */
function blitHalf(v: ViewState, src: PixelBuffer, sx0: number, sy0: number, sw: number, sh: number, dx: number, dy: number, keep: boolean): void {
  const px0 = Math.max(dx, v.x0 - v.ox);
  const px1 = Math.min(dx + sw, v.x1 - v.ox);
  const py0 = Math.max(dy, 2 * (v.y0 - v.oy));
  const py1 = Math.min(dy + sh, 2 * (v.y1 - v.oy));
  if (!(px0 < px1 && py0 < py1)) return;
  const st = v.core.storage;
  const cells = st.cells;
  const sd = src.data;
  const stride = src.stride;
  const n = px1 - px0;
  const rx0 = v.ox + px0;
  const sxa = sx0 + (px0 - dx);
  const cy0 = py0 >> 1;
  const cy1 = (py1 + 1) >> 1;

  for (let cy = cy0; cy < cy1; cy++) {
    const ry = v.oy + cy;
    const tp = 2 * cy;
    const topRow = tp >= py0 && tp < py1 ? (sy0 + tp - dy) * stride + sxa : -1;
    const botRow = tp + 1 >= py0 && tp + 1 < py1 ? (sy0 + tp + 1 - dy) * stride + sxa : -1;
    let off = (ry * st.width + rx0) * CELL_WORDS;
    if (topRow >= 0 && botRow >= 0) {
      for (let i = 0; i < n; i++, off += CELL_WORDS) {
        const t = sd[topRow + i]!;
        const b = sd[botRow + i]!;
        if (t !== TRANSPARENT && b !== TRANSPARENT) {
          if ((cells[off + CellWord.Meta]! & META_WIDTH_MASK) !== 0) detachWide(st, rx0 + i, ry);
          encodeHalfCell(cells, off, t, b);
        } else {
          halfCellSlow(st, off, rx0 + i, ry, t, b, true, true, keep);
        }
      }
    } else {
      for (let i = 0; i < n; i++, off += CELL_WORDS) {
        const t = topRow >= 0 ? sd[topRow + i]! : TRANSPARENT;
        const b = botRow >= 0 ? sd[botRow + i]! : TRANSPARENT;
        halfCellSlow(st, off, rx0 + i, ry, t, b, topRow >= 0, botRow >= 0, keep);
      }
    }
  }
  st.damage.mark(rx0, v.oy + cy0, n, cy1 - cy0);
}

/** One half-block cell with transparency or partial coverage. */
function halfCellSlow(st: MutableStorage, off: number, rx: number, ry: number, top: number, bottom: number, topIn: boolean, botIn: boolean, keep: boolean): void {
  let t = top;
  let b = bottom;
  if (!keep) {
    if (topIn && t === TRANSPARENT) t = DEFAULT_COLOR;
    if (botIn && b === TRANSPARENT) b = DEFAULT_COLOR;
  }
  if (t === TRANSPARENT && b === TRANSPARENT) return;
  const cells = st.cells;
  if ((cells[off + CellWord.Meta]! & META_WIDTH_MASK) !== 0) detachWide(st, rx, ry);
  if (t === TRANSPARENT || b === TRANSPARENT) {
    const g = cells[off]!;
    const fg = cells[off + CellWord.Fg]!;
    const bg = cells[off + CellWord.Bg]!;
    if (t === TRANSPARENT) t = halfTop(g, fg, bg);
    if (b === TRANSPARENT) b = halfBottom(g, fg, bg);
  }
  encodeHalfCell(cells, off, t, b);
}

/** Cell-mode blit: one source pixel per cell, drawn as a background-coloured space. */
function blitCell(v: ViewState, src: PixelBuffer, sx0: number, sy0: number, sw: number, sh: number, dx: number, dy: number, keep: boolean): void {
  const cx0 = Math.max(dx, v.x0 - v.ox);
  const cx1 = Math.min(dx + sw, v.x1 - v.ox);
  const cy0 = Math.max(dy, v.y0 - v.oy);
  const cy1 = Math.min(dy + sh, v.y1 - v.oy);
  if (!(cx0 < cx1 && cy0 < cy1)) return;
  const st = v.core.storage;
  const cells = st.cells;
  const sd = src.data;
  for (let cy = cy0; cy < cy1; cy++) {
    const ry = v.oy + cy;
    const srow = (sy0 + cy - dy) * src.stride + sx0 - dx;
    let off = (ry * st.width + v.ox + cx0) * CELL_WORDS;
    for (let cx = cx0; cx < cx1; cx++, off += CELL_WORDS) {
      let c = sd[srow + cx]!;
      if (c === TRANSPARENT) {
        if (keep) continue;
        c = DEFAULT_COLOR;
      }
      if ((cells[off + CellWord.Meta]! & META_WIDTH_MASK) !== 0) detachWide(st, v.ox + cx, ry);
      encodeHalfCell(cells, off, c, c);
    }
  }
  st.damage.mark(v.ox + cx0, v.oy + cy0, cx1 - cx0, cy1 - cy0);
}

const subpixels = new Uint32Array(8);

/** Quadrant, sextant or octant blit: gathers each cell's sub-pixels and fits two colours. */
function blitBlock(v: ViewState, mode: BlockPixelMode, src: PixelBuffer, sx0: number, sy0: number, sw: number, sh: number, dx: number, dy: number, keep: boolean): void {
  const grid = BLOCK_GRIDS[mode];
  const cols = grid.cols;
  const rows = grid.rows;
  const count = grid.count;
  const glyphs = blockGlyphs(mode);
  const px0 = Math.max(dx, (v.x0 - v.ox) * cols);
  const px1 = Math.min(dx + sw, (v.x1 - v.ox) * cols);
  const py0 = Math.max(dy, (v.y0 - v.oy) * rows);
  const py1 = Math.min(dy + sh, (v.y1 - v.oy) * rows);
  if (!(px0 < px1 && py0 < py1)) return;
  const cx0 = Math.floor(px0 / cols);
  const cx1 = Math.floor((px1 - 1) / cols) + 1;
  const cy0 = Math.floor(py0 / rows);
  const cy1 = Math.floor((py1 - 1) / rows) + 1;
  const st = v.core.storage;
  const cells = st.cells;
  const sd = src.data;
  const stride = src.stride;
  const colors = subpixels;

  for (let cy = cy0; cy < cy1; cy++) {
    const ry = v.oy + cy;
    for (let cx = cx0; cx < cx1; cx++) {
      let drawn = false;
      let kept = false;
      for (let j = 0; j < rows; j++) {
        const py = cy * rows + j;
        const rowIn = py >= py0 && py < py1;
        const srow = (sy0 + py - dy) * stride + sx0 - dx;
        for (let i = 0; i < cols; i++) {
          const px = cx * cols + i;
          let c = TRANSPARENT;
          if (rowIn && px >= px0 && px < px1) {
            c = sd[srow + px]!;
            if (c === TRANSPARENT && !keep) c = DEFAULT_COLOR;
          }
          if (c === TRANSPARENT) kept = true;
          else drawn = true;
          colors[j * cols + i] = c;
        }
      }
      if (!drawn) continue;
      const rx = v.ox + cx;
      const off = (ry * st.width + rx) * CELL_WORDS;
      if ((cells[off + CellWord.Meta]! & META_WIDTH_MASK) !== 0) detachWide(st, rx, ry);
      if (kept) {
        const g = cells[off]!;
        const fg = cells[off + CellWord.Fg]!;
        const bg = cells[off + CellWord.Bg]!;
        const mask = decodeBlockMask(mode, g);
        for (let k = 0; k < count; k++) {
          if (colors[k] === TRANSPARENT) colors[k] = mask > 0 && ((mask >>> k) & 1) === 1 ? fg : bg;
        }
      }
      encodeBlockCell(cells, off, colors, count, glyphs);
    }
  }
  st.damage.mark(v.ox + cx0, v.oy + cy0, cx1 - cx0, cy1 - cy0);
}
