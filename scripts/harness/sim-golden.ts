/**
 * Checks the golden replays of every engine game (src/games/{beamcatcher,cloud-hopper,puddleton-caper,snake,tic-tac-toe}/golden.ts)
 * under whatever runtime runs this file. vitest checks the same pins under Node (V8); CI also runs
 * this file under Bun (JavaScriptCore) to prove each simulation computes bit for bit the same there.
 *
 *   bun scripts/harness/sim-golden.ts                exit 0 when every pin holds, 1 otherwise
 *   node --import tsx scripts/harness/sim-golden.ts  the same under Node
 *   npx tsx scripts/harness/sim-golden.ts --print    prints the current hashes, for re-pinning
 *
 * A new engine game with golden replays adds its module to GOLDEN_SETS below (CONTRIBUTING.md).
 */

import * as beamcatcher from '../../src/games/beamcatcher/golden.js';
import * as cloudHopper from '../../src/games/cloud-hopper/golden.js';
import * as puddletonCaper from '../../src/games/puddleton-caper/golden.js';
import * as snake from '../../src/games/snake/golden.js';
import * as ticTacToe from '../../src/games/tic-tac-toe/golden.js';

/** What the runner needs from one game's golden module (each game keeps its own run shape). */
interface GoldenMismatch {
  readonly name: string;
  readonly atSeconds: number;
  readonly expected: number | string;
  readonly actual: number | string;
}
interface GoldenSet {
  readonly game: string;
  readonly runs: readonly { readonly name: string }[];
  check(): GoldenMismatch[];
  print(): string[];
}

const GOLDEN_SETS: readonly GoldenSet[] = [
  { game: 'beamcatcher', runs: beamcatcher.BEAMCATCHER_GOLDEN, check: () => beamcatcher.checkGolden(), print: () => beamcatcher.printGolden() },
  {
    game: 'cloud-hopper',
    runs: cloudHopper.CLOUD_HOPPER_GOLDEN,
    check: () => cloudHopper.checkGolden(),
    print: () => cloudHopper.CLOUD_HOPPER_GOLDEN.map((run) => `${run.name}: [${cloudHopper.replayGolden(run).join(', ')}]`),
  },
  { game: 'puddleton-caper', runs: puddletonCaper.CAPER_GOLDEN, check: () => puddletonCaper.checkGolden(), print: () => puddletonCaper.printGolden() },
  { game: 'snake', runs: snake.SNAKE_GOLDEN, check: () => snake.checkGolden(), print: () => snake.printGolden() },
  { game: 'tic-tac-toe', runs: ticTacToe.TTT_GOLDEN, check: () => ticTacToe.checkGolden(), print: () => ticTacToe.printGolden() },
];

const runtime = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' ? 'bun' : `node ${process.version}`;

let failed = 0;
for (const set of GOLDEN_SETS) {
  if (process.argv.includes('--print')) {
    for (const line of set.print()) console.log(`${set.game} / ${line}`);
    continue;
  }
  const failures = set.check();
  for (const f of failures) {
    console.error(`golden mismatch (${runtime}) in ${set.game} "${f.name}" at ${f.atSeconds} s: expected ${f.expected}, got ${f.actual}`);
  }
  if (failures.length === 0) console.log(`${set.game} golden replays hold under ${runtime} (${set.runs.length} runs)`);
  else failed++;
}
if (!process.argv.includes('--print')) {
  if (failed === 0) console.log(`all golden replays hold under ${runtime} (${GOLDEN_SETS.length} games)`);
  process.exitCode = failed === 0 ? 0 : 1;
}
