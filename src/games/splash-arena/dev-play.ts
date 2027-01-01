/**
 * Plays Splash Arena straight from source, for the pty harness and for development before the
 * catalog lists it (then `sudocade play splash-arena` does the same):
 *
 *   node --import tsx src/games/splash-arena/dev-play.ts [--seed N] [--level easy|normal|hard]
 *     [--rivals 1..3] [--mode classic|party] [--best-of 1|3|5] [--arena 0..5] [--round-seconds 20..300]
 *     [--quick] [--sidebar] [--attract]
 *
 * The match options are the ones the setup card sets (and `--round-seconds`, which has no row on the
 * card); `--quick` skips the card. Never run it on a terminal you are using for something else: it
 * takes over the screen like any game (the harness gives it its own pty).
 */

import type { BotLevel, GameModule, OptionValue } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { splashArena } from './engine.js';
import type { SplashInput, SplashState } from './rules.js';

const argv = process.argv.slice(2);
const value = (flag: string): string | undefined => {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : undefined;
};
const number = (flag: string): number | undefined => {
  const n = Number(value(flag));
  return value(flag) !== undefined && Number.isSafeInteger(n) ? n : undefined;
};

const seed = number('--seed');
const levelArg = value('--level');
const level: BotLevel | undefined = levelArg === 'easy' || levelArg === 'normal' || levelArg === 'hard' ? levelArg : undefined;
const options: Record<string, OptionValue> = {};
const rivals = number('--rivals');
if (rivals !== undefined) options['rivals'] = rivals;
const mode = value('--mode');
if (mode === 'classic' || mode === 'party') options['mode'] = mode;
const bestOf = number('--best-of');
if (bestOf !== undefined) options['bestOf'] = bestOf;
const arena = number('--arena');
if (arena !== undefined) options['arena'] = arena;
const roundSeconds = number('--round-seconds');
if (roundSeconds !== undefined) options['roundSeconds'] = roundSeconds;
if (argv.includes('--quick')) options['quickStart'] = true;

// The host passes no game options yet, so the flags are folded in here.
const game: GameModule<SplashState, SplashInput> = {
  ...splashArena,
  init: (s, opts) => splashArena.init(s, { ...opts, options: { ...opts.options, ...options } }),
};

const outcome = await playGame({
  game,
  io: createNodeTermIO(),
  ...(seed !== undefined ? { seed } : {}),
  ...(level !== undefined ? { botLevel: level } : {}),
  ...(argv.includes('--sidebar') ? { sidebar: 'expanded' as const } : {}),
  ...(argv.includes('--attract') ? { attract: true } : {}),
  onSignal: (signal) => {
    setTimeout(() => process.exit(signalExitCode(signal)), 1500).unref();
  },
});
if (outcome.message !== undefined) process.stderr.write(`${outcome.message}\n`);
process.exitCode = outcome.exitCode;
