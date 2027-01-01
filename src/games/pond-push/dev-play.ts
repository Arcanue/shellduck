/**
 * Plays the engine Pond Push straight from source, for the pty harness and for development:
 *
 *   node --import tsx src/games/pond-push/dev-play.ts [--seed N] [--level easy|normal|hard] [--players 2|3|4] [--plan-seconds N]
 *
 * `playGame` (engine/app/play.ts) seats the players itself (`defaultSeats`: you in seat 0, bots after
 * you, as many seats as the game's minimum), and the match drives the bot seats through the module's
 * own `bot`, exactly as `sudocade play pond-push` and the hub do. `--players` raises that minimum on a
 * copy of the module, so a three- or four-player match against bots can be played before the Options
 * screen offers a seat count. `--plan-seconds` shortens planning (5–30 s) the same way, for tests.
 * Never run it on a terminal you are using for something else (the harness gives it its own pty).
 */

import type { BotLevel, GameOpts } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { pondPush } from './engine.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const levelArg = arg('--level');
const level: BotLevel | undefined = levelArg === 'easy' || levelArg === 'normal' || levelArg === 'hard' ? levelArg : undefined;
const players = Math.min(4, Math.max(2, Number(arg('--players') ?? 2) || 2));
const planSeconds = arg('--plan-seconds') === undefined ? undefined : Number(arg('--plan-seconds'));

const game = {
  ...pondPush,
  meta: { ...pondPush.meta, players: { min: players, max: 4 } },
  init: (s: number, opts: GameOpts) => pondPush.init(s, planSeconds === undefined ? opts : { ...opts, options: { ...opts.options, planSeconds } }),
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
