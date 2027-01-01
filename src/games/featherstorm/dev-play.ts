/**
 * Plays Featherstorm straight from source, for the pty harness and for development before the
 * catalog lists it (then `sudocade play featherstorm` does the same):
 *
 *   node --import tsx src/games/featherstorm/dev-play.ts [--seed N] [--sidebar] [--attract] [--debug] [--drag]
 *
 * `--debug` writes the player's position and heading and the nearest pest in sight on the HUD, which
 * is how the pty harness test plays the level by reading the screen. `--drag` turns mouse look off, as
 * Settings does: the view then turns only while a button is down.
 *
 * Never run it on a terminal you are using for something else: it takes over the screen like any
 * game (the harness gives it its own pty).
 */

import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { featherstorm } from './engine.js';
import { DEV } from './surface-render.js';

const argv = process.argv.slice(2);
const seedAt = argv.indexOf('--seed');
const seed = seedAt >= 0 ? Number(argv[seedAt + 1]) : undefined;
DEV.debugHud = argv.includes('--debug');

const outcome = await playGame({
  game: featherstorm,
  io: createNodeTermIO(),
  ...(seed !== undefined && Number.isSafeInteger(seed) ? { seed } : {}),
  ...(argv.includes('--sidebar') ? { sidebar: 'expanded' as const } : {}),
  ...(argv.includes('--attract') ? { attract: true } : {}),
  ...(argv.includes('--drag') ? { controls: { mouseLook: false } } : {}),
  onSignal: (signal) => {
    setTimeout(() => process.exit(signalExitCode(signal)), 1500).unref();
  },
});
if (outcome.message !== undefined) process.stderr.write(`${outcome.message}\n`);
process.exitCode = outcome.exitCode;
