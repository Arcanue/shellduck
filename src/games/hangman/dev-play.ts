/**
 * Plays the engine Hangman straight from source, for the pty harness and for development:
 *
 *   node --import tsx src/games/hangman/dev-play.ts [--seed N] [--level easy|normal|hard] [--attract] [--sidebar]
 *
 * `playGame` (engine/app/play.ts) seats the players itself (`defaultSeats`: you guessing first, a
 * bot setting the word), and the match drives the bot seat through the module's own `bot`, exactly
 * as `sudocade play hangman` and the hub do. `--level` picks how well that bot plays (default
 * 'normal'). Tab swaps the roles before the first guess. Every letter is a guess, so there is no Q
 * to quit: Esc opens the pause menu, Ctrl+C ends the run.
 * Never run it on a terminal you are using for something else (the harness gives it its own pty).
 */

import type { BotLevel } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { hangman } from './engine.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const levelArg = arg('--level');
const level: BotLevel | undefined = levelArg === 'easy' || levelArg === 'normal' || levelArg === 'hard' ? levelArg : undefined;

const outcome = await playGame({
  game: hangman,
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
