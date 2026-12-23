/**
 * Micro-benchmark cases for the Surface half of the renderer, at the reference size of 160×48
 * cells (a full-screen terminal on a laptop; synthesis §3.7 budgets ≤ 4 ms per frame for drawing
 * plus encoding at this size).
 *
 * Each case builds its fixtures once in `setup` and returns a closure that draws one frame, so the
 * timed part measures only surface work. Fixtures are deterministic (seeded RNG): the numbers are
 * comparable run to run and machine to machine. Shared by `surface.bench.ts` (vitest bench) and
 * `render-bench.ts` (a plain script the doctor command can call).
 */

import { rgb, type Color } from '../../contracts/color.js';
import type { PixelMode } from '../../contracts/glyph.js';
import { createRng } from '../../contracts/rng.js';
import { createPixelBuffer, type PixelBuffer, type RootSurface } from '../../contracts/surface.js';
import { createPaletteMatcher, ditherPixels } from '../color-dither.js';
import { createQuantizer } from '../color-quantize.js';
import { createSurface } from '../surface.js';
import { defaultMeasure } from '../text-measure.js';

/** The reference frame size. */
export const BENCH_COLS = 160;
export const BENCH_ROWS = 48;

/** One benchmark: `setup` builds fixtures and returns the per-iteration work. */
export interface RenderBenchCase {
  readonly name: string;
  /** What one iteration does, for the report. */
  readonly detail: string;
  setup(): () => void;
}

const ALL_MODES: readonly PixelMode[] = ['cell', 'half', 'quadrant', 'sextant', 'octant'];

function benchSurface(): RootSurface {
  return createSurface({
    size: { width: BENCH_COLS, height: BENCH_ROWS },
    caps: { glyphTier: 2, pixelModes: ALL_MODES, colorDepth: 'truecolor' },
    measure: defaultMeasure,
  });
}

/** A smooth, deterministic test image (gradients plus noise), like a raycaster frame. */
function benchImage(width: number, height: number, seed: number): PixelBuffer {
  const rng = createRng(seed);
  const img = createPixelBuffer(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = rng.int(24);
      img.data[y * width + x] = rgb((x * 255) / width + n, (y * 255) / height, 128 + n);
    }
  }
  return img;
}

/** A small sprite with a transparent border, like an enemy or a pickup. */
function benchSprite(size: number, colour: Color): PixelBuffer {
  const s = createPixelBuffer(size, size);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - r;
      const dy = y + 0.5 - r;
      if (dx * dx + dy * dy < r * r) s.data[y * size + x] = colour;
    }
  }
  return s;
}

function blitCase(mode: 'half' | 'quadrant' | 'sextant' | 'octant', cols: number, rows: number): RenderBenchCase {
  const pw = BENCH_COLS * cols;
  const ph = BENCH_ROWS * rows;
  return {
    name: `blit ${mode} full frame`,
    detail: `${pw}×${ph} RGB pixels onto 160×48 cells`,
    setup() {
      const s = benchSurface();
      const a = benchImage(pw, ph, 1);
      const b = benchImage(pw, ph, 2);
      let flip = false;
      // Alternate two frames so every cell really changes, as in a moving raycaster view.
      return () => {
        flip = !flip;
        s.blit(flip ? a : b, 0, 0, { mode });
      };
    },
  };
}

/** Every case, in report order. */
export const RENDER_BENCH_CASES: readonly RenderBenchCase[] = [
  {
    name: 'clear full frame',
    detail: '160×48 cells reset to a background colour',
    setup() {
      const s = benchSurface();
      const style = { bg: rgb(16, 16, 24) };
      return () => s.clear(style);
    },
  },
  {
    name: 'fill full frame',
    detail: '160×48 cells filled with a glyph and colours',
    setup() {
      const s = benchSurface();
      const style = { fg: rgb(200, 200, 200), bg: rgb(10, 10, 40) };
      const rect = { x: 0, y: 0, width: BENCH_COLS, height: BENCH_ROWS };
      return () => s.fill(rect, style, '·');
    },
  },
  {
    name: 'text full frame (ASCII)',
    detail: '48 rows of 160 ASCII characters',
    setup() {
      const s = benchSurface();
      const line = 'The quick brown duck jumps over the lazy terminal. 0123456789 '.repeat(3).slice(0, BENCH_COLS);
      const style = { fg: rgb(230, 230, 230) };
      return () => {
        for (let y = 0; y < BENCH_ROWS; y++) s.text(0, y, line, style);
      };
    },
  },
  {
    name: 'text full frame (mixed)',
    detail: '48 rows mixing CJK, emoji, ZWJ sequences and accents',
    setup() {
      const s = benchSurface();
      const line = 'Score 世界 🦆 café 👩‍💻 Ünïcödé ok '.repeat(8);
      const style = { fg: rgb(230, 230, 230) };
      return () => {
        for (let y = 0; y < BENCH_ROWS; y++) s.text(0, y, line, style);
      };
    },
  },
  {
    name: 'box panels',
    detail: '24 bordered, filled, titled 40×12 panels',
    setup() {
      const s = benchSurface();
      const opts = { title: 'Leaderboard', fill: { bg: rgb(20, 20, 30) }, style: { fg: rgb(120, 120, 160) } };
      return () => {
        for (let i = 0; i < 24; i++) s.box({ x: (i % 4) * 40, y: Math.floor(i / 4) * 8, width: 40, height: 12 }, opts);
      };
    },
  },
  blitCase('half', 1, 2),
  blitCase('quadrant', 2, 2),
  blitCase('sextant', 2, 3),
  blitCase('octant', 2, 4),
  {
    name: 'blit fallback octant→half',
    detail: '320×192 octant frame box-filtered onto a half-block-only surface',
    setup() {
      const s = createSurface({
        size: { width: BENCH_COLS, height: BENCH_ROWS },
        caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' },
        measure: defaultMeasure,
      });
      const img = benchImage(BENCH_COLS * 2, BENCH_ROWS * 4, 3);
      return () => s.blit(img, 0, 0, { mode: 'octant' });
    },
  },
  {
    name: 'blit 64 sprites (half)',
    detail: '64 transparent 16×16 sprites over a filled frame',
    setup() {
      const s = benchSurface();
      const sprites = [benchSprite(16, rgb(220, 60, 60)), benchSprite(16, rgb(60, 220, 60))];
      const rng = createRng(4);
      const at = Array.from({ length: 64 }, () => [rng.int(BENCH_COLS - 16), rng.int(BENCH_ROWS * 2 - 16)] as const);
      return () => {
        for (let i = 0; i < at.length; i++) s.blit(sprites[i & 1]!, at[i]![0], at[i]![1], { mode: 'half' });
      };
    },
  },
  {
    name: 'plot full frame',
    detail: '160×96 single-pixel plots',
    setup() {
      const s = benchSurface();
      const img = benchImage(BENCH_COLS, BENCH_ROWS * 2, 5);
      return () => {
        const d = img.data;
        for (let y = 0; y < BENCH_ROWS * 2; y++) for (let x = 0; x < BENCH_COLS; x++) s.plot(x, y, d[y * BENCH_COLS + x]!);
      };
    },
  },
  {
    name: 'copyFrom full frame',
    detail: '160×48 cells copied between surfaces',
    setup() {
      const src = benchSurface();
      for (let y = 0; y < BENCH_ROWS; y++) src.text(0, y, 'copy 世界 🦆 '.repeat(14), { fg: rgb(1, 2, 3) });
      const dst = benchSurface();
      return () => dst.copyFrom(src, 0, 0);
    },
  },
  {
    name: 'dither full frame (16 colours)',
    detail: '160×96 pixels mapped onto a 16-colour palette with Bayer 4×4',
    setup() {
      const img = benchImage(BENCH_COLS, BENCH_ROWS * 2, 6);
      const out = createPixelBuffer(img.width, img.height);
      const palette = Array.from({ length: 16 }, (_, i) => rgb((i & 3) * 85, ((i >> 2) & 3) * 85, 128));
      const matcher = createPaletteMatcher(palette);
      return () => ditherPixels(img, out, matcher);
    },
  },
  {
    name: 'quantize full frame (256)',
    detail: '2 × 7680 RGB colours mapped to xterm-256',
    setup() {
      const q = createQuantizer('256').quantize;
      const img = benchImage(BENCH_COLS, BENCH_ROWS * 2, 7);
      const d = img.data;
      let sink = 0;
      return () => {
        for (let i = 0; i < d.length; i++) sink ^= q(d[i]!);
        if (sink === -1) throw new Error('unreachable');
      };
    },
  },
];
