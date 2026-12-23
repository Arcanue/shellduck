/**
 * Beak Brawl from source with a Continue save, for the pty harness (the hub's Continue shelf does the
 * same once the catalog lists the game, hub/game-host.ts):
 *
 *   node --import tsx src/games/beak-brawl/arcade/dev-save-play.ts --save FILE [--continue FILE]
 *        [the flags of dev-play.ts: --seed N, --start menu|select|fight|arcade|training|lesson, ...]
 *
 * `--save FILE`: when the game ends, what `serialize()` returns is written to FILE, as the hub writes
 * `saves/<id>.json` (the file is removed when there is nothing to keep). `--continue FILE`: the game
 * starts from that save through `deserialize()` instead of `init`.
 *
 * Never run it on a terminal you are using for something else: the harness gives it its own pty.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

import type { GameModule, JsonValue, OptionValue } from '../../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../../engine/index.js';
import type { GameSession } from '../../../engine/game/session.js';
import { beakBrawl } from '../engine.js';
import type { BrawlInput } from '../module-keymap.js';
import type { BrawlState } from '../module-state.js';

const argv = process.argv.slice(2);
const value = (flag: string): string | undefined => {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : undefined;
};
const seedText = value('--seed');
const seed = seedText !== undefined ? Number(seedText) : undefined;
const saveTo = value('--save');
const continueFrom = value('--continue');

const options: Record<string, OptionValue> = {};
for (const name of ['start', 'mode', 'fighter', 'foe', 'stage', 'level']) {
  const v = value(`--${name}`);
  if (v !== undefined) options[name] = v;
}
const saved = continueFrom !== undefined ? (JSON.parse(readFileSync(continueFrom, 'utf8')) as { data: JsonValue }) : undefined;

const game: GameModule<BrawlState, BrawlInput> = {
  ...beakBrawl,
  init: (s, opts) => (saved !== undefined ? beakBrawl.deserialize!(saved.data) : beakBrawl.init(s, { ...opts, options: { ...opts.options, ...options } })),
};

let session: GameSession | undefined;
const outcome = await playGame({
  game,
  io: createNodeTermIO(),
  ...(seed !== undefined && Number.isSafeInteger(seed) ? { seed } : {}),
  onStart: (handle) => {
    session = handle.session;
  },
  onSignal: (signal) => {
    setTimeout(() => process.exit(signalExitCode(signal)), 1500).unref();
  },
});
if (saveTo !== undefined && session !== undefined) {
  const data = session.serialize();
  if (data !== null) writeFileSync(saveTo, JSON.stringify({ v: 1, gameId: beakBrawl.meta.id, saveVersion: beakBrawl.meta.saveVersion, frame: session.frame, data }));
  else if (existsSync(saveTo)) rmSync(saveTo);
}
if (outcome.message !== undefined) process.stderr.write(`${outcome.message}\n`);
process.exitCode = outcome.exitCode;
