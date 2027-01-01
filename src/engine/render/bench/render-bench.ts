/**
 * A dependency-free runner for the render micro-benchmarks, so `sudocade doctor --bench` can measure
 * the hot paths on the user's own machine without vitest installed. `surface.bench.ts` runs the
 * same cases under vitest bench. There is deliberately no "run when executed directly" guard: once
 * bundled into the CLI, `import.meta.url` is the CLI's own URL and the guard would fire on startup.
 *
 * Timing uses the monotonic `performance.now()`; benchmarks are not simulation code, so the
 * determinism rule for `step()` does not apply. The fixtures themselves are seeded.
 */

import { RENDER_BENCH_CASES, type RenderBenchCase } from './render-cases.js';

/** The timing of one case. */
export interface RenderBenchResult {
  readonly name: string;
  readonly detail: string;
  readonly iterations: number;
  /** Mean milliseconds per iteration. */
  readonly meanMs: number;
  /** Fastest single iteration, in milliseconds: the least noisy number on a busy machine. */
  readonly minMs: number;
  /** 99th-percentile iteration time, in milliseconds (frame-time spikes are what users see). */
  readonly p99Ms: number;
}

/** Options for `runRenderBench`. */
export interface RenderBenchOptions {
  /** Time budget per case, in milliseconds (default 250). */
  readonly timeMs?: number;
  /** Warm-up iterations before timing, so the JIT has compiled the hot paths (default 20). */
  readonly warmup?: number;
  /** Only run cases whose name contains this string. */
  readonly filter?: string;
  /** The cases to run (default: every render case). */
  readonly cases?: readonly RenderBenchCase[];
}

/** Runs the cases one after another and returns their timings. Synchronous. */
export function runRenderBench(options: RenderBenchOptions = {}): RenderBenchResult[] {
  const timeMs = options.timeMs ?? 250;
  const warmup = options.warmup ?? 20;
  const filter = options.filter;
  const cases = (options.cases ?? RENDER_BENCH_CASES).filter((c) => filter === undefined || c.name.includes(filter));
  const results: RenderBenchResult[] = [];
  for (const c of cases) {
    const run = c.setup();
    for (let i = 0; i < warmup; i++) run();
    const samples: number[] = [];
    const deadline = performance.now() + timeMs;
    let now = performance.now();
    do {
      const t0 = now;
      run();
      now = performance.now();
      samples.push(now - t0);
    } while (now < deadline || samples.length < 5);
    samples.sort((a, b) => a - b);
    const total = samples.reduce((a, b) => a + b, 0);
    results.push({
      name: c.name,
      detail: c.detail,
      iterations: samples.length,
      meanMs: total / samples.length,
      minMs: samples[0]!,
      p99Ms: samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))]!,
    });
  }
  return results;
}

/** Formats results as a plain-text table (for logs and doctor output). */
export function formatRenderBench(results: readonly RenderBenchResult[]): string {
  const nameW = Math.max(4, ...results.map((r) => r.name.length));
  const head = `${'case'.padEnd(nameW)}  ${'mean ms'.padStart(9)}  ${'min ms'.padStart(9)}  ${'p99 ms'.padStart(9)}  ${'iters'.padStart(7)}`;
  const rows = results.map(
    (r) => `${r.name.padEnd(nameW)}  ${r.meanMs.toFixed(3).padStart(9)}  ${r.minMs.toFixed(3).padStart(9)}  ${r.p99Ms.toFixed(3).padStart(9)}  ${String(r.iterations).padStart(7)}`,
  );
  return [head, ...rows].join('\n');
}
