/**
 * Plays the engine chess straight from source, for the pty harness and for development:
 *
 *   node --import tsx src/games/chess/dev-play.ts [--seed N] [--level easy|normal|hard] [--attract] [--sidebar]
 *
 * `playGame` (engine/app/play.ts) seats the players itself (`defaultSeats`: you and a bot), and the
 * match drives the bot seat through the module's own `bot`, exactly as `sudocade play chess` and the
 * hub do. `--level` is the bot's strength until you pick another on the setup screen (default
 * 'normal'). Never run it on a terminal you are using for something else (the harness gives it its
 * own pty).
 */

import type { BotLevel } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { chess } from './engine.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const levelArg = arg('--level');
const level: BotLevel | undefined = levelArg === 'easy' || levelArg === 'normal' || levelArg === 'hard' ? levelArg : undefined;

const outcome = await playGame({
  game: chess,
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
