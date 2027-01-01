/**
 * Plays Beak Brawl straight from source, for the pty harness and for development before the
 * catalog lists it (then `sudocade play beak-brawl` does the same):
 *
 *   node --import tsx src/games/beak-brawl/dev-play.ts [--seed N] [--sidebar] [--attract]
 *        [--start menu|select|fight] [--mode versus|tactics|arcade|training|lesson] [--fighter quill|bruna|zip|mandy]
 *        [--foe random|quill|bruna|zip|mandy] [--stage pond-dock|mill-roof] [--level easy|normal|hard]
 *
 * Never run it on a terminal you are using for something else: it takes over the screen like any
 * game (the harness gives it its own pty).
 */

import type { GameModule, OptionValue } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { beakBrawl } from './engine.js';
import type { BrawlInput } from './module-keymap.js';
import type { BrawlState } from './module-state.js';

const argv = process.argv.slice(2);
const value = (flag: string): string | undefined => {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : undefined;
};
const seedText = value('--seed');
const seed = seedText !== undefined ? Number(seedText) : undefined;

// `playGame` starts a game with no options: the flags ride in through `init`.
const options: Record<string, OptionValue> = {};
for (const name of ['start', 'mode', 'fighter', 'foe', 'stage', 'level']) {
  const v = value(`--${name}`);
  if (v !== undefined) options[name] = v;
}
const game: GameModule<BrawlState, BrawlInput> = { ...beakBrawl, init: (s, opts) => beakBrawl.init(s, { ...opts, options: { ...opts.options, ...options } }) };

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
