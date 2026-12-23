/**
 * Vitest benchmarks for the Surface hot paths: `npx vitest bench --run src/engine/render/bench`.
 * The cases live in render-cases.ts so the doctor command can run them without vitest
 * (render-bench.ts). Vitest 5 benchmarks are registered through the test context's `bench`.
 *
 * Numbers here run a little slower than under plain Node: vitest's module runner turns imported
 * bindings into tracked getters. The render modules copy their imports to module constants so the
 * per-cell loops avoid that, but helpers inside contracts/ still pay it (the half-block blit is
 * about 3× slower here than under `npx tsx src/engine/render/bench/render-bench.ts`).
 */

import { describe, test } from 'vitest';
import { RENDER_BENCH_CASES } from './render-cases.js';

describe('surface 160×48', () => {
  for (const c of RENDER_BENCH_CASES) {
    test(c.name, async ({ bench }) => {
      await bench(c.name, c.setup()).run({ time: 300, warmupIterations: 20 });
    });
  }
});
