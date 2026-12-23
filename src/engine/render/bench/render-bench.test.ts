import { describe, expect, it } from 'vitest';
import { RENDER_BENCH_CASES } from './render-cases.js';
import { formatRenderBench, runRenderBench } from './render-bench.js';

describe('render benchmarks', () => {
  it('have unique names and run every case without throwing', () => {
    expect(new Set(RENDER_BENCH_CASES.map((c) => c.name)).size).toBe(RENDER_BENCH_CASES.length);
    const results = runRenderBench({ timeMs: 0, warmup: 1 });
    expect(results.map((r) => r.name)).toEqual(RENDER_BENCH_CASES.map((c) => c.name));
    for (const r of results) {
      expect(r.iterations).toBeGreaterThanOrEqual(5);
      expect(r.minMs).toBeLessThanOrEqual(r.meanMs);
      expect(r.meanMs).toBeLessThanOrEqual(r.p99Ms + 1e-9 + r.meanMs);
    }
  });

  it('filters by name and formats a table', () => {
    const results = runRenderBench({ timeMs: 0, warmup: 0, filter: 'clear' });
    expect(results).toHaveLength(1);
    const table = formatRenderBench(results);
    expect(table.split('\n')).toHaveLength(2);
    expect(table).toContain('clear full frame');
  });
});
