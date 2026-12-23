/**
 * Plays the controls test game on the terminal it runs in, for the pty harness:
 *
 *   node --import tsx src/engine/input/schemes/testing/mover-play.ts [--scheme hold|latch|cruise|turn]
 *
 * The scheme defaults to the terminal's (release events: hold; none: latch). Never run it on a terminal
 * you are using: it takes over the screen like any game (the harness gives it its own pty).
 */

import { createNodeTermIO, playGame, signalExitCode } from '../../../index.js';
import { isControlScheme } from '../choose.js';
import { createControls } from '../controls.js';
import { bindControls } from '../bind.js';
import { mover } from './mover.js';

const argv = process.argv.slice(2);
const at = argv.indexOf('--scheme');
const named = at >= 0 ? argv[at + 1] : undefined;
const scheme = isControlScheme(named) ? named : 'auto';

const game = bindControls(mover, (spec, caps) => createControls(spec, { caps, simHz: mover.meta.simHz, scheme }));
const outcome = await playGame({
  game,
  io: createNodeTermIO(),
  seed: 1,
  cache: null,
  onSignal: (signal) => {
    setTimeout(() => process.exit(signalExitCode(signal)), 1500).unref();
  },
});
if (outcome.message !== undefined) process.stderr.write(`${outcome.message}\n`);
process.exitCode = outcome.exitCode;
