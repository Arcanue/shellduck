/**
 * Plays the engine Quack Bluff straight from source, for the pty harness and for development:
 *
 *   node --import tsx src/games/quack-bluff/dev-play.ts [--seed N] [--bots 1-5] [--level easy|normal|hard]
 *        [--no-wild] [--no-exact] [--dice 1-5] [--sidebar] [--attract]
 *
 * `--bots N` seats you and N bots at the level the host gives them (`playGame` seats `players.min`
 * players, so the module is wrapped with that minimum and the table size option). Everything else is
 * the real module, the way `sudocade play` and the hub run it. Never run it on a terminal you are using
 * for something else (the harness gives it its own pty).
 */

import type { BotLevel, GameModule, OptionValue } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { quackBluff } from './engine.js';
import { OPTION, type QbGame, type QbInput } from './state.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const levelArg = arg('--level');
const level: BotLevel | undefined = levelArg === 'easy' || levelArg === 'normal' || levelArg === 'hard' ? levelArg : undefined;
const botsArg = Number(arg('--bots') ?? '3');
const bots = Number.isInteger(botsArg) && botsArg >= 1 && botsArg <= 5 ? botsArg : 3;
const diceArg = Number(arg('--dice') ?? '5');

const options: Record<string, OptionValue> = { [OPTION.table]: bots + 1 };
if (argv.includes('--no-wild')) options[OPTION.wild] = false;
if (argv.includes('--no-exact')) options[OPTION.exact] = false;
if (Number.isInteger(diceArg) && diceArg >= 1 && diceArg <= 5) options[OPTION.dice] = diceArg;

const game: GameModule<QbGame, QbInput> = {
  ...quackBluff,
  meta: { ...quackBluff.meta, players: { min: bots + 1, max: 6 } },
  init: (s, opts) => quackBluff.init(s, { ...opts, options: { ...opts.options, ...options } }),
};

const outcome = await playGame({
  game,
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
