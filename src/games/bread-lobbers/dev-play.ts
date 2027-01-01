/**
 * Plays Bread Lobbers straight from source, for the pty harness and for development:
 *
 *   node --import tsx src/games/bread-lobbers/dev-play.ts [--seed N] [--level easy|normal|hard]
 *        [--bots 1|2|3] [--turn-seconds N] [--attract] [--sidebar]
 *
 * `playGame` (engine/app/play.ts) seats the players itself (`defaultSeats`: you in seat 0 and bots
 * after you, as many as `meta.players.min` asks for), and the match drives the bot seats through the
 * module's own `bot`, exactly as `sudocade play bread-lobbers` and the hub do. Like the hub, that is you
 * and one bot; the match-setup card before the first turn adds house ducks (up to three opponents),
 * sets each bot duck's level and the turn limit. `--bots` seats real bot seats instead, by raising
 * `players.min` on a copy of the module; `--turn-seconds` passes the game's own option (0 for no
 * turn limit) the same way.
 * Never run it on a terminal you are using for something else (the harness gives it its own pty).
 */

import type { BotLevel, GameModule } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { breadLobbers } from './engine.js';
import { MAX_DUCKS, MAX_TURN_SECONDS } from './rules.js';
import type { LobGame, LobInput } from './types.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const levelArg = arg('--level');
const level: BotLevel | undefined = levelArg === 'easy' || levelArg === 'normal' || levelArg === 'hard' ? levelArg : undefined;
const botsArg = Number(arg('--bots') ?? '1');
const bots = Number.isInteger(botsArg) ? Math.max(1, Math.min(MAX_DUCKS - 1, botsArg)) : 1;
const turnArg = arg('--turn-seconds') === undefined ? undefined : Number(arg('--turn-seconds'));
const turnSeconds = turnArg !== undefined && Number.isInteger(turnArg) && turnArg >= 0 && turnArg <= MAX_TURN_SECONDS ? turnArg : undefined;

/** The module as seated here: `bots` opponents, and the turn limit asked for. */
function seatedGame(opponents: number, seconds?: number): GameModule<LobGame, LobInput> {
  return {
    ...breadLobbers,
    meta: { ...breadLobbers.meta, players: { ...breadLobbers.meta.players, min: opponents + 1 } },
    init: (s, opts) => breadLobbers.init(s, seconds === undefined ? opts : { ...opts, options: { ...opts.options, turnSeconds: seconds } }),
  };
}

const outcome = await playGame({
  game: seatedGame(bots, turnSeconds),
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
