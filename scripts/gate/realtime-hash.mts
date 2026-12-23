// Phase 4 cross-runtime gate (roadmap "cross-runtime hash CI", risk R6): runs the fixed-point
// workload (src/engine/fixed/workload.ts: a million seeded operations over every function of the
// fixed-point library, the trig tables, the RNG and the state hash) and prints one JSON line with
// the digest. Node and Bun must print the same digest; src/engine/fixed/cross-runtime.test.ts runs
// both and also pins the golden value.
//
//   npx tsx scripts/gate/realtime-hash.mts [ops] [seed]      (Node, through tsx)
//   bun scripts/gate/realtime-hash.mts [ops] [seed]          (Bun runs TypeScript directly)
//
// CI step (to add to .github/workflows by the lead; Bun via oven-sh/setup-bun):
//   - run: test "$(npx tsx scripts/gate/realtime-hash.mts | jq -r .hex)" = "$(bun scripts/gate/realtime-hash.mts | jq -r .hex)"
// on each Node of the matrix (22.12, 24, 26). The vitest wrapper does the same whenever `bun` is on
// PATH, so the plain `npm test` already covers it on a machine with Bun.
import { runWorkload, WORKLOAD_OPS, WORKLOAD_SEED } from '../../src/engine/fixed/workload.js';

const ops = process.argv[2] === undefined ? WORKLOAD_OPS : Number(process.argv[2]);
const seed = process.argv[3] === undefined ? WORKLOAD_SEED : Number(process.argv[3]);
if (!Number.isSafeInteger(ops) || ops < 0 || !Number.isSafeInteger(seed)) {
  process.stderr.write('usage: realtime-hash.mts [ops] [seed]\n');
  process.exit(2);
}
const runtime = typeof (globalThis as { Bun?: { version: string } }).Bun === 'undefined' ? `node ${process.versions.node}` : `bun ${(globalThis as unknown as { Bun: { version: string } }).Bun.version}`;
const result = runWorkload(ops, seed);
process.stdout.write(`${JSON.stringify({ runtime, ops: result.ops, seed, hex: result.hex })}\n`);
