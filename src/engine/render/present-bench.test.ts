import { describe, expect, it } from 'vitest';
import { PRESENT_BENCH_CASES, formatPresentBench, runPresentBench } from './present-bench.js';

describe('present bench', () => {
  it('every case runs and reports sensible numbers (smoke test; timings are not asserted)', () => {
    const results = runPresentBench({ timeMs: 5, warmup: 2 });
    expect(results.map((r) => r.name)).toEqual(PRESENT_BENCH_CASES.map((c) => c.name));
    for (const r of results) {
      expect(r.iterations).toBeGreaterThanOrEqual(5);
      expect(r.meanMs).toBeGreaterThanOrEqual(0);
      expect(r.p99Ms).toBeGreaterThanOrEqual(r.minMs);
    }
    const byName = new Map(results.map((r) => [r.name, r]));
    // A full-change truecolor frame sends every cell; an unchanged one sends nothing.
    expect(byName.get('full change, truecolor half blocks')!.meanBytes).toBeGreaterThan(160 * 48 * 20);
    expect(byName.get('no change, full damage')!.maxBytes).toBe(0);
    expect(byName.get('sparse change, sprites over static chrome')!.meanBytes).toBeLessThan(8 * 1024);
    expect(formatPresentBench(results).split('\n')).toHaveLength(results.length + 1);
  });

  it('filters by name', () => {
    expect(runPresentBench({ timeMs: 1, warmup: 0, filter: 'sparse' }).map((r) => r.name)).toEqual(['sparse change, sprites over static chrome']);
  });
});
