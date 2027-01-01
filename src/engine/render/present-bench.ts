/**
 * Presenter benchmarks: encode time and bytes per frame at the reference size of 160×48 cells, for
 * the frame shapes that matter (synthesis §3.8: encode ≤ 0.5 ms per frame; bytes within
 * `FRAME_BUDGETS`). `sudocade doctor --bench` can call `runPresentBench()` without vitest;
 * `present-bench-main.ts` prints the table from the command line.
 *
 * Only `present()` is timed (diff + encode + hand-over to a sink that discards the bytes); drawing the
 * next frame happens in an untimed `prepare` step. Fixtures are seeded, so numbers compare run to
 * run. Timing uses `performance.now()`; benchmarks are not simulation code.
 */

import { FRAME_BUDGETS } from '../contracts/caps.js';
import { indexed, rgb, type Color, type ColorDepth } from '../contracts/color.js';
import { createRng } from '../contracts/rng.js';
import { Attr, createPixelBuffer, type PixelBuffer, type RootSurface } from '../contracts/surface.js';
import { createQuantizer } from './color-quantize.js';
import { CellPresenter } from './present-cell.js';
import { InlineSink, createSinkHooks } from './present-sink.js';
import { testCaps } from './present-fixture.js';
import { createSurface } from './surface.js';
import { defaultMeasure } from './text-measure.js';

/** The reference frame size. */
export const PRESENT_BENCH_COLS = 160;
export const PRESENT_BENCH_ROWS = 48;

/** One prepared benchmark: `prepare` draws the next frame (untimed), `present` encodes it (timed). */
export interface PresentBenchRun {
  prepare(): void;
  /** Presents and returns the bytes encoded. */
  present(): number;
}

/** A benchmark case. */
export interface PresentBenchCase {
  readonly name: string;
  readonly detail: string;
  setup(): PresentBenchRun;
}

/** The timing of one case. */
export interface PresentBenchResult {
  readonly name: string;
  readonly detail: string;
  readonly iterations: number;
  /** Mean milliseconds per `present()`. */
  readonly meanMs: number;
  readonly minMs: number;
  readonly p99Ms: number;
  /** Mean bytes per frame. */
  readonly meanBytes: number;
  readonly maxBytes: number;
}

interface Fixture {
  readonly surface: RootSurface;
  readonly presenter: CellPresenter;
}

function fixture(depth: ColorDepth = 'truecolor', rgbBits: 4 | 5 | 6 | 8 = 8, repaint: 'diff' | 'full' = 'diff'): Fixture {
  const caps = testCaps({ colorDepth: depth });
  const surface = createSurface({
    size: { width: PRESENT_BENCH_COLS, height: PRESENT_BENCH_ROWS },
    caps: { glyphTier: 3, pixelModes: caps.pixelModes, colorDepth: depth },
    measure: defaultMeasure,
  });
  const hooks = createSinkHooks();
  const sink = new InlineSink(() => undefined, hooks);
  const presenter = new CellPresenter(
    { caps, quantizer: createQuantizer(depth, { rgbBits }), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint },
    sink,
    hooks,
  );
  // Paint once so every case starts from a screen that matches the surface.
  presenter.present(surface, { fence: false });
  return { surface, presenter };
}

/** A smooth image with noise, like a textured raycaster frame. `phase` shifts it (camera turning). */
function sceneImage(width: number, height: number, seed: number, phase: number): PixelBuffer {
  const rng = createRng(seed);
  const img = createPixelBuffer(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = rng.int(24);
      img.data[y * width + x] = rgb(((x + phase) * 255) / width + n, (y * 255) / height, 128 + n);
    }
  }
  return img;
}

/** The same image built from a small palette (palette art, report 05 §2.8 #1). */
function paletteImage(width: number, height: number, seed: number, palette: readonly Color[]): PixelBuffer {
  const rng = createRng(seed);
  const img = createPixelBuffer(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) img.data[y * width + x] = palette[((x >> 3) + (y >> 2) + rng.int(2)) % palette.length]!;
  }
  return img;
}

/** A static hub-like screen: panels, borders, a title and rows of text. */
function drawChrome(s: RootSurface): void {
  const panel = rgb(30, 34, 48);
  s.clear();
  s.box({ x: 0, y: 0, width: 40, height: 48 }, { border: 'rounded', fill: { bg: panel }, title: 'Sessions', style: { fg: rgb(255, 205, 60) } });
  for (let i = 0; i < 20; i++) s.text(2, 2 + i * 2, `session ${i}  ● working  12:0${i % 10}`, { fg: rgb(200, 210, 230), bg: panel, ...(i % 3 === 0 ? { attrs: Attr.Bold } : {}) });
  s.box({ x: 40, y: 0, width: 120, height: 48 }, { border: 'rounded', title: 'Cloud Hopper', style: { fg: rgb(80, 200, 190) } });
}

function circleSprite(size: number, colour: Color): PixelBuffer {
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

/** The benchmark cases. */
export const PRESENT_BENCH_CASES: readonly PresentBenchCase[] = Object.freeze([
  {
    name: 'full change, truecolor half blocks',
    detail: 'every cell changes (camera turning over a textured 160×96 image), 24-bit',
    setup(): PresentBenchRun {
      const { surface, presenter } = fixture();
      const frames = [0, 7, 14, 21].map((p) => sceneImage(160, 96, 1, p));
      let i = 0;
      return {
        prepare: () => surface.blit(frames[i++ % frames.length]!, 0, 0, { mode: 'half' }),
        present: () => presenter.present(surface, { fence: false }).bytes,
      };
    },
  },
  {
    name: 'full change, truecolor 5-bit',
    detail: 'the same frames quantized to 5 bits per channel (neighbours share SGR codes)',
    setup(): PresentBenchRun {
      const { surface, presenter } = fixture('truecolor', 5);
      const frames = [0, 7, 14, 21].map((p) => sceneImage(160, 96, 1, p));
      let i = 0;
      return {
        prepare: () => surface.blit(frames[i++ % frames.length]!, 0, 0, { mode: 'half' }),
        present: () => presenter.present(surface, { fence: false }).bytes,
      };
    },
  },
  {
    name: 'full change, 16-colour palette art',
    detail: 'every cell changes, 16 indexed colours (palette art), 256-colour terminal',
    setup(): PresentBenchRun {
      const { surface, presenter } = fixture('256');
      const palette = Array.from({ length: 16 }, (_, k) => indexed(16 + k * 13));
      const frames = [1, 2, 3, 4].map((seed) => paletteImage(160, 96, seed, palette));
      let i = 0;
      return {
        prepare: () => surface.blit(frames[i++ % frames.length]!, 0, 0, { mode: 'half' }),
        present: () => presenter.present(surface, { fence: false }).bytes,
      };
    },
  },
  {
    name: 'sparse change, sprites over static chrome',
    detail: 'hub chrome plus 8 moving 6×6 sprites and a clock (a typical game frame)',
    setup(): PresentBenchRun {
      const { surface, presenter } = fixture();
      drawChrome(surface);
      presenter.present(surface, { fence: false });
      const sprites = Array.from({ length: 8 }, (_, k) => circleSprite(6, rgb(255 - k * 20, 120 + k * 10, 60)));
      const game = surface.view({ x: 41, y: 1, width: 118, height: 46 });
      let t = 0;
      return {
        prepare: () => {
          t++;
          game.fill({ x: 0, y: 0, width: 118, height: 46 }, { bg: rgb(12, 16, 28) });
          for (const [k, sp] of sprites.entries()) game.blit(sp, (t * (k + 1)) % 230, 10 + k * 9, { mode: 'half' });
          surface.text(150, 0, `12:${String(t % 60).padStart(2, '0')}`, { fg: rgb(255, 205, 60) });
        },
        present: () => presenter.present(surface, { fence: false }).bytes,
      };
    },
  },
  {
    name: 'no change, full damage',
    detail: 'the game redraws an identical frame: everything is compared, nothing is sent',
    setup(): PresentBenchRun {
      const { surface, presenter } = fixture();
      const img = sceneImage(160, 96, 3, 0);
      surface.blit(img, 0, 0, { mode: 'half' });
      presenter.present(surface, { fence: false });
      return {
        prepare: () => surface.blit(img, 0, 0, { mode: 'half' }),
        present: () => presenter.present(surface, { fence: false }).bytes,
      };
    },
  },
  {
    name: 'full repaint, hub chrome',
    detail: 'invalidate() then present a text-heavy screen (focus regained, resume)',
    setup(): PresentBenchRun {
      const { surface, presenter } = fixture();
      drawChrome(surface);
      return {
        prepare: () => presenter.invalidate(),
        present: () => presenter.present(surface, { fence: false }).bytes,
      };
    },
  },
  {
    name: 'ConPTY full mode, textured frame',
    detail: "repaint: 'full' re-sends every row each frame (Windows), 24-bit",
    setup(): PresentBenchRun {
      const { surface, presenter } = fixture('truecolor', 8, 'full');
      const frames = [0, 7].map((p) => sceneImage(160, 96, 1, p));
      let i = 0;
      return {
        prepare: () => surface.blit(frames[i++ % frames.length]!, 0, 0, { mode: 'half' }),
        present: () => presenter.present(surface, { fence: false }).bytes,
      };
    },
  },
]);

/** Options for `runPresentBench`. */
export interface PresentBenchOptions {
  /** Time budget per case in ms (default 300). */
  readonly timeMs?: number;
  /** Untimed warm-up iterations (default 30). */
  readonly warmup?: number;
  /** Only cases whose name contains this. */
  readonly filter?: string;
  readonly cases?: readonly PresentBenchCase[];
}

/** Runs the cases one after another (synchronously) and returns their timings. */
export function runPresentBench(options: PresentBenchOptions = {}): PresentBenchResult[] {
  const timeMs = options.timeMs ?? 300;
  const warmup = options.warmup ?? 30;
  const cases = (options.cases ?? PRESENT_BENCH_CASES).filter((c) => options.filter === undefined || c.name.includes(options.filter));
  const results: PresentBenchResult[] = [];
  for (const c of cases) {
    const run = c.setup();
    for (let i = 0; i < warmup; i++) {
      run.prepare();
      run.present();
    }
    const samples: number[] = [];
    let bytes = 0;
    let maxBytes = 0;
    const deadline = performance.now() + timeMs;
    do {
      run.prepare();
      const t0 = performance.now();
      const b = run.present();
      samples.push(performance.now() - t0);
      bytes += b;
      if (b > maxBytes) maxBytes = b;
    } while (performance.now() < deadline || samples.length < 5);
    samples.sort((a, b) => a - b);
    const total = samples.reduce((a, b) => a + b, 0);
    results.push({
      name: c.name,
      detail: c.detail,
      iterations: samples.length,
      meanMs: total / samples.length,
      minMs: samples[0]!,
      p99Ms: samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))]!,
      meanBytes: bytes / samples.length,
      maxBytes,
    });
  }
  return results;
}

/** Formats results as a plain-text table. */
export function formatPresentBench(results: readonly PresentBenchResult[]): string {
  const nameW = Math.max(4, ...results.map((r) => r.name.length));
  const head = `${'case'.padEnd(nameW)}  ${'mean ms'.padStart(8)}  ${'min ms'.padStart(8)}  ${'p99 ms'.padStart(8)}  ${'KB/frame'.padStart(9)}  ${'iters'.padStart(6)}`;
  const rows = results.map(
    (r) =>
      `${r.name.padEnd(nameW)}  ${r.meanMs.toFixed(3).padStart(8)}  ${r.minMs.toFixed(3).padStart(8)}  ${r.p99Ms.toFixed(3).padStart(8)}  ${(r.meanBytes / 1024).toFixed(1).padStart(9)}  ${String(r.iterations).padStart(6)}`,
  );
  return [head, ...rows].join('\n');
}
