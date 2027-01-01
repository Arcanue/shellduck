/**
 * Plays the engine Bug Sweeper straight from source, for the pty harness and for development before
 * the catalog lists it (then `sudocade play bug-sweeper` does the same):
 *
 *   node --import tsx src/games/bug-sweeper/dev-play.ts [--seed N] [--board beginner|intermediate|expert|monorepo] [--sidebar] [--attract]
 *
 * `--board` skips the size menu (it sets the match option `difficulty`, as an Options screen would).
 * Never run it on a terminal you are using for something else: it takes over the screen like any
 * game (the harness gives it its own pty).
 */

import type { GameModule } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { difficultyIndex } from './difficulty.js';
import { bugSweeper } from './engine.js';
import type { SweepGame, SweepInput } from './module-state.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const board = arg('--board');
const game: GameModule<SweepGame, SweepInput> =
  board !== undefined && difficultyIndex(board) >= 0
    ? { ...bugSweeper, init: (s, opts) => bugSweeper.init(s, { ...opts, options: { ...opts.options, difficulty: board } }) }
    : bugSweeper;

const outcome = await playGame({
  game,
  io: createNodeTermIO(),
  ...(seed !== undefined && Number.isSafeInteger(seed) ? { seed } : {}),
  ...(argv.includes('--sidebar') ? { sidebar: 'expanded' as const } : {}),
  ...(argv.includes('--attract') ? { attract: true } : {}),
  onSignal: (signal) => {
    setTimeout(() => process.exit(signalExitCode(signal)), 1500).unref();
  },
});
if (outcome.message !== undefined) process.stderr.write(`${outcome.message}\n`);
process.exitCode = outcome.exitCode;
