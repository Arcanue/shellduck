/**
 * Render layer (owner: the render builder; see docs/architecture/engine.md §Ownership).
 *
 * Responsibilities: the typed-array Surface (cells, graphemes, links, damage, views, pixel blits),
 * glyph measurement, colour quantization, the CellPresenter (diff + SGR-deduplicated encode into a
 * preallocated buffer, DEC 2026 brackets, DSR fences) and the writer worker that owns fd 1.
 *
 * Module map:
 * - `surface.ts`, `surface-core.ts`  RootSurface and views (`createSurface`)
 * - `surface-tables.ts`              grapheme pool and hyperlink table
 * - `surface-damage.ts`              per-row dirty spans
 * - `surface-check.ts`               invariant checker for replay tests
 * - `text-measure.ts`, `text-layout.ts`  widths as the terminal draws them, truncate and wrap
 * - `color-*.ts`                     Oklab matching, quantizers, palette dithering
 * - `glyph-*.ts`, `pixel-*.ts`       block glyph tables, plots and blits in every pixel mode
 * - `present-*.ts`                   the CellPresenter: encoder, SGR, cursor moves, fences, sinks
 * - `writer-*.ts`                    the writer worker (shared-memory and transfer transports)
 * - `bench/render-bench.ts`, `present-bench.ts`  the numbers behind `sudocade doctor --bench`
 *
 * Imports only `contracts/` and `util/` (engine.md §2).
 */

export { createSurface } from './surface.js';
export { createGraphemePool, createLinkTable } from './surface-tables.js';
export { createGlyphMeasure } from './text-measure.js';
export { createQuantizer, fitPicture, pictureColor256, reduceRgbBits } from './color-quantize.js';
export { rgbToOklab } from './color-space.js';
export { checkSurfaceInvariants } from './surface-check.js';
export { createPaletteMatcher, ditherPixels } from './color-dither.js';
export { truncateText, wrapText } from './text-layout.js';
export { CellPresenter, createCellPresenter, encoderCapsOf } from './present-cell.js';
export type { CellFrameStats, CellPresenterOptions, CellPresenterTotals } from './present-cell.js';
export type { FenceStats } from './present-fences.js';
export { formatRenderBench, runRenderBench } from './bench/render-bench.js';
export type { RenderBenchOptions, RenderBenchResult } from './bench/render-bench.js';
export { PRESENT_BENCH_COLS, PRESENT_BENCH_ROWS, formatPresentBench, runPresentBench } from './present-bench.js';
export type { PresentBenchOptions, PresentBenchResult } from './present-bench.js';
