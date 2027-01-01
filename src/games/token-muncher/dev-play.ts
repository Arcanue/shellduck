/**
 * Plays the engine Token Muncher straight from source, for the pty harness and for development
 * before the catalog lists it (then `sudocade play token-muncher` does the same):
 *
 *   node --import tsx src/games/token-muncher/dev-play.ts [--seed N] [--sidebar] [--attract]
 *
 * Never run it on a terminal you are using for something else: it takes over the screen like any
 * game (the harness gives it its own pty).
 */

import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { tokenMuncher } from './engine.js';

const argv = process.argv.slice(2);
const seedAt = argv.indexOf('--seed');
const seed = seedAt >= 0 ? Number(argv[seedAt + 1]) : undefined;

const outcome = await playGame({
  game: tokenMuncher,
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
