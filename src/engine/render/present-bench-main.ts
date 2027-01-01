/**
 * Prints the presenter benchmark table: `npx tsx src/engine/render/present-bench-main.ts [filter]`.
 *
 * A separate entry (rather than a run-if-main guard in present-bench.ts) so importing the bench
 * from `sudocade doctor --bench` never starts a run as a side effect.
 */

import { formatPresentBench, runPresentBench } from './present-bench.js';

const filter = process.argv[2];
const results = runPresentBench({ timeMs: 1000, ...(filter === undefined ? {} : { filter }) });
process.stdout.write(`${formatPresentBench(results)}\n`);
