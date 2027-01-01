/**
 * Plays the engine Tic-Tac-Toe straight from source, for the pty harness and for development:
 *
 *   node --import tsx src/games/tic-tac-toe/dev-play.ts [--seed N] [--level easy|normal|hard] [--attract]
 *
 * `playGame` (engine/app/play.ts) seats the players itself (`defaultSeats`: you as X, a bot as O),
 * and the match drives the bot seat through the module's own `bot`, exactly as `sudocade play
 * tic-tac-toe` and the hub do. `--level` picks how well that bot plays: it is passed to `playGame`
 * as `botLevel`, which seats the bot at that level (default 'normal').
 * Never run it on a terminal you are using for something else (the harness gives it its own pty).
 */

import type { BotLevel } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { ticTacToe } from './engine.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const levelArg = arg('--level');
const level: BotLevel | undefined = levelArg === 'easy' || levelArg === 'normal' || levelArg === 'hard' ? levelArg : undefined;

const outcome = await playGame({
  game: ticTacToe,
  io: createNodeTermIO(),
  ...(level !== undefined ? { botLevel: level } : {}),
  ...(seed !== undefined && Number.isSafeInteger(seed) ? { seed } : {}),
  ...(argv.includes('--sidebar') ? { sidebar: 'expanded' as const } : {}),
  ...(argv.includes('--attract') ? { attract: true } : {}),
  onSignal: (signal) => {
    setTimeout(() => process.exit(signalExitCode(signal)), 1500).unref();
  },
});
if (outcome.message !== undefined) process.stderr.write(`${outcome.message}\n`);
process.exitCode = outcome.exitCode;
