/**
 * The game catalogs: `ENGINE_GAMES` (every game that runs on the new engine, loadable by id without
 * importing its code) and `HUB_GAMES` (what the hub lists: engine games plus the classic Ink games
 * in ./index.ts that are not ported yet).
 *
 * Adding a game: import its metadata (`./<id>/meta.ts`, a module with no imports beyond contracts)
 * and append `{ meta, load: () => import('./<id>/engine.js').then((m) => m.default) }` (owner of this
 * file: the lead; game builders send their entry with their port). Plugin games register in the
 * game registry instead (contracts/registry.ts); the hub seeds that registry from this list.
 */

import type { AnyGameModule, GameCatalogEntry } from '../engine/contracts/index.js';
import { classicHubEntry, engineHubEntry, type EngineEntryExtras, type HubGameEntry } from '../hub/contracts/catalog.js';
import { BEAMCATCHER_META } from './beamcatcher/meta.js';
import { BLOCK_DROP_META } from './block-drop/meta.js';
import { LOB_META } from './bread-lobbers/meta.js';
import { SWEEP_META } from './bug-sweeper/meta.js';
import { BYTE_RUNNER_META } from './byte-runner/meta.js';
import { CHESS_META } from './chess/meta.js';
import { BEAK_BRAWL_META } from './beak-brawl/meta.js';
import { CLOUD_HOPPER_META } from './cloud-hopper/meta.js';
import { FEATHERSTORM_META } from './featherstorm/meta.js';
import { FIAR_META } from './four-in-a-row/meta.js';
import { HM_META } from './hangman/meta.js';
import { HOW_TO } from './how-to.js';
import { MERGE_UP_META } from './merge-up/meta.js';
import { POND_PUSH_META } from './pond-push/meta.js';
import { CAPER_META } from './puddleton-caper/meta.js';
import { QB_META } from './quack-bluff/meta.js';
import { RPS_META } from './rps/meta.js';
import { SNAKE_META } from './snake/meta.js';
import { SPLASH_META } from './splash-arena/meta.js';
import { SPLAT_META } from './splat-standoff/meta.js';
import { SUDOKU_META } from './sudoku/meta.js';
import { TOKEN_MUNCHER_META } from './token-muncher/meta.js';
import { TTT_META } from './tic-tac-toe/meta.js';
import { WAKE_META } from './wake-riders/meta.js';

/** Engine games, in picker order. */
export const ENGINE_GAMES: readonly GameCatalogEntry[] = Object.freeze([
  Object.freeze({ meta: CLOUD_HOPPER_META, load: () => import('./cloud-hopper/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: SNAKE_META, load: () => import('./snake/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: TTT_META, load: () => import('./tic-tac-toe/engine.js').then((m) => m.default), loadNet: () => import('./tic-tac-toe/module-net.js').then((m) => m.TTT_NET) }),
  Object.freeze({ meta: WAKE_META, load: () => import('./wake-riders/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: SPLAT_META, load: () => import('./splat-standoff/engine.js').then((m) => m.default), loadNet: () => import('./splat-standoff/module-net.js').then((m) => m.SPLAT_NET) }),
  Object.freeze({ meta: FEATHERSTORM_META, load: () => import('./featherstorm/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: CAPER_META, load: () => import('./puddleton-caper/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: TOKEN_MUNCHER_META, load: () => import('./token-muncher/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: BYTE_RUNNER_META, load: () => import('./byte-runner/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: BLOCK_DROP_META, load: () => import('./block-drop/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: CHESS_META, load: () => import('./chess/engine.js').then((m) => m.default), loadNet: () => import('./chess/module-net.js').then((m) => m.CHESS_NET) }),
  Object.freeze({ meta: FIAR_META, load: () => import('./four-in-a-row/engine.js').then((m) => m.default), loadNet: () => import('./four-in-a-row/module-net.js').then((m) => m.FIAR_NET) }),
  Object.freeze({ meta: SUDOKU_META, load: () => import('./sudoku/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: MERGE_UP_META, load: () => import('./merge-up/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: SWEEP_META, load: () => import('./bug-sweeper/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: RPS_META, load: () => import('./rps/engine.js').then((m) => m.default), loadNet: () => import('./rps/module-net.js').then((m) => m.RPS_NET) }),
  Object.freeze({ meta: HM_META, load: () => import('./hangman/engine.js').then((m) => m.default), loadNet: () => import('./hangman/module-net.js').then((m) => m.HM_NET) }),
  Object.freeze({ meta: LOB_META, load: () => import('./bread-lobbers/engine.js').then((m) => m.default), loadNet: () => import('./bread-lobbers/net-seat.js').then((m) => m.LOB_NET) }),
  Object.freeze({ meta: QB_META, load: () => import('./quack-bluff/engine.js').then((m) => m.default), loadNet: () => import('./quack-bluff/module-net.js').then((m) => m.QB_NET) }),
  Object.freeze({ meta: POND_PUSH_META, load: () => import('./pond-push/engine.js').then((m) => m.default), loadNet: () => import('./pond-push/module-net.js').then((m) => m.POND_NET) }),
  Object.freeze({ meta: SPLASH_META, load: () => import('./splash-arena/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: BEAK_BRAWL_META, load: () => import('./beak-brawl/engine.js').then((m) => m.default) }),
  Object.freeze({ meta: BEAMCATCHER_META, load: () => import('./beamcatcher/engine.js').then((m) => m.default) }),
]);

/** The catalog entry for `id`, if it is an engine game. */
export function findEngineGame(id: string): GameCatalogEntry | undefined {
  return ENGINE_GAMES.find((g) => g.meta.id === id);
}

/**
 * Loads a game module by id; rejects when `id` is not an engine game, or when the loaded module's
 * own `meta.id` disagrees with its catalog entry (a copy-paste slip that would mix up saves).
 */
export async function loadEngineGame(id: string): Promise<AnyGameModule> {
  const entry = findEngineGame(id);
  if (!entry) throw new Error(`Unknown engine game "${id}"`);
  const game = await entry.load();
  if (game.meta.id !== entry.meta.id) throw new Error(`Engine game "${id}" loaded a module whose meta.id is "${game.meta.id}"`);
  return game;
}

// ─── The hub catalog ─────────────────────────────────────────────────────────────────────────────

/**
 * Every game the hub lists, engine and classic (hub contracts catalog.ts). With the ports done every game is an engine game; a
 * classic entry (`classicHubEntry`, run as `ducky classic <id>`) is still possible for a future legacy game. Taglines are the hub's own neutral wording.
 */

/**
 * Whether the hub can seat Claude or Codex in a game (`HubGameInfo.vsProviders`). On since Phase 2:
 * an engine game that passes `canSeatProvider` (engine/app/seats.ts) offers its opponent in its
 * Options. A classic entry cannot seat one, whatever its flag says: the hub offers a provider only
 * for engine games (the legacy CLI keeps its own Real Claude opponent, DEC-5).
 * `VERSUS_AI_CAPABLE` lists the games that offer one once they are ported.
 */
export const AI_SEATS_LIVE = true;

/** Games that can seat an AI opponent once AI seats exist (turn-based or blind-commit versus games). */
export const VERSUS_AI_CAPABLE: readonly string[] = Object.freeze(['chess', 'four-in-a-row', 'tic-tac-toe', 'rps', 'hangman', 'splat-standoff', 'bread-lobbers', 'quack-bluff', 'pond-push']);

const engineEntry = (id: string): GameCatalogEntry => {
  const entry = findEngineGame(id);
  if (entry === undefined) throw new Error(`HUB_GAMES: no engine game "${id}"`);
  return entry;
};

/** One game of the hub: its engine metadata, what is said here, and its how-to. */
const game = (id: string, extras: EngineEntryExtras): HubGameEntry => {
  const howTo = HOW_TO[id];
  return engineHubEntry(engineEntry(id), howTo !== undefined ? { ...extras, howTo } : extras);
};

/** The hub's games, in catalog order. */
export const HUB_GAMES: readonly HubGameEntry[] = Object.freeze([
  game('cloud-hopper', { controls: 'Space, Up, W or Enter flap · P pause · R restart · click flaps' }),
  game('snake', { controls: 'Arrows, WASD or hjkl steer · Click aims · P pause · R restart' }),
  // Versus, Arcade and Training play against the built-in bots (Easy, Normal, Hard). Tactics is the one mode
  // an agent seat can take (BEAK_TACTICS_AGENT in beak-brawl/engine.ts); the hub-wide vsProviders flag is
  // per game, so it follows AI_SEATS_LIVE only once the provider layer can seat a mode, not the whole game.
  game('beak-brawl', { controls: 'Arrows or WASD move · F light · G heavy · H special · T brace · R throw · P pause (taps scheme without key releases)' }),
  game('wake-riders', { controls: 'Arrows or WASD steer · Space boost · C switches controls · P pause', schemes: ['latch', 'cruise'] }),
  game('token-muncher', { controls: 'Arrows, WASD or hjkl steer · Click a tile to walk there · P pause · R restart' }),
  game('byte-runner', { controls: 'Arrows, A/D or h/l run · Space, Up, W or k jump (twice: double) · Down drops · Hold the mouse to run, click above to jump · P pause · R restart' }),
  game('block-drop', { controls: 'Left/Right move · Up or X turn · Z turn back · Down sink · Space drop · C pocket · Click to steer, turn and drop · P pause' }),
  game('chess', { controls: 'Click, drag or arrows + Enter to move · Type moves like Nf3 · U take back · T turn board · P menu', vsProviders: AI_SEATS_LIVE }),
  game('four-in-a-row', { controls: 'Left/Right aim · Enter, Space or Down drop · 1-7 quick drop · Click a column', vsProviders: AI_SEATS_LIVE }),
  game('tic-tac-toe', { controls: 'Arrows move · Enter place · 1-9 quick place · Click a square', vsProviders: AI_SEATS_LIVE }),
  game('sudoku', { controls: 'Arrows move · 1-9 fill · N pencil marks · U undo · H hint · E mistakes · Click a cell or a digit' }),
  game('merge-up', { controls: 'Arrows, WASD or hjkl slide · U undo · R new game · P pause · Click the board or a button' }),
  game('bug-sweeper', { controls: 'Click reveals · Right click flags · Click a number to chord · Arrows + Space/F · Wheel scrolls · P pause · N new · M sizes' }),
  game('rps', { controls: 'R rock · P paper · S scissors (or 1-3) · Left/Right + Enter · Click a throw', vsProviders: AI_SEATS_LIVE }),
  game('hangman', { controls: 'A-Z guess · ? hint · Tab swap roles · Click letters · Esc menu', vsProviders: AI_SEATS_LIVE }),
  game('splat-standoff', { controls: 'Left/Right or 1-5 pick a spot · F shoot · B brace · R reload · L lob · Enter lock in · Tab aim · Shift+Left/Right dive · H rules · Click works too · X skips the drill', vsProviders: AI_SEATS_LIVE }),
  game('featherstorm', { controls: 'W/S walk, X stop · Mouse look · Click fire · Left/Right turn · Space fire · E use · A/D step · J/L aim · M map · Right click or Enter use · 1-2 swap · P pause', schemes: ['hold', 'latch'] }),
  game('puddleton-caper', { controls: 'Arrows or WASD drive and walk · E use · Space slide · F boost · H honk · M map · Tab jobs · X stop · C switches controls · P pause', schemes: ['hold', 'cruise'] }),
  game('bread-lobbers', { controls: 'Arrows aim and power · A/D waddle · 1-6 bread · Space throw · or drag back and let go', vsProviders: AI_SEATS_LIVE }),
  game('quack-bluff', { controls: 'Up/Down quantity · Left/Right face · Enter bid · B call Bluff · E spot on · or click', vsProviders: AI_SEATS_LIVE }),
  game('pond-push', { controls: 'Tab or 1-4 pick a duck · Left/Right turn · Up/Down push · Enter lock in · or drag from a duck', vsProviders: AI_SEATS_LIVE }),
  game('splash-arena', { controls: 'Arrows, WASD or hjkl swim · Space drops a Splash Seed · E kick · X stop · T controls · P pause' }),
  game('beamcatcher', { controls: 'Left/Right or A/D fly · Space shield · F or Enter blast · 1-3 cards · C switches controls · P pause · R restart · or drag, right click shields', schemes: ['hold', 'latch'] }),
]);

/**
 * The hub's built-in games for this environment. Normally `HUB_GAMES`. `DUCKY_CLASSIC_IDS` (a comma list of ids)
 * lists those games as classic entries instead, run as `ducky classic <id>`: the old Ink version of a ported
 * game, for comparing it with the port, and how the hub's classic hand-over is tested now that every
 * built-in game runs on the engine.
 */
export function hubBuiltins(env: Readonly<Record<string, string | undefined>>): readonly HubGameEntry[] {
  const ids = (env['DUCKY_CLASSIC_IDS'] ?? '').split(',').map((id) => id.trim()).filter((id) => id !== '');
  if (ids.length === 0) return HUB_GAMES;
  return Object.freeze(HUB_GAMES.map((e) => (ids.includes(e.info.id) ? classicHubEntry(e.info) : e)));
}

/** The hub entry for `id`. */
export function findHubGame(id: string): HubGameEntry | undefined {
  return HUB_GAMES.find((g) => g.info.id === id);
}
