/**
 * The games the hub can play over LAN, and what one has to be for that.
 *
 * A LAN game is an adapter: what the lobby needs to know about it (id, title, seats, options, its
 * sim-ABI token) and `play`, which runs it on a started match through one of the game models of
 * `src/net/session` and returns something the Multiplayer section can draw and send moves to. A
 * peer can only ever name one by its id, and an id this build does not have is refused by the lobby.
 *
 * Where they come from (nothing to add to a shared list):
 * - **Engine games** say so in their own catalog entry: `meta.net` 'turn', 'commit-reveal' or
 *   'host-secret' and `loadNet()`, which loads the game's `NetTurnSpec`, `NetChoiceSpec` or
 *   `NetSecretSpec` (src/net/games; the last is the one with a `secret`).
 *   `lanGamesFromCatalog` loads those when LAN play starts; a match runs on the game's own screen.
 * - A plugin registers its own adapter in the registry from `createLanGameRegistry`.
 */

import type { AnyGameModule, GameCatalogEntry, GameModule, GameResultEvent, Registry } from '../../engine/contracts/index.js';
import { createRegistry } from '../../engine/util/index.js';
import type { LanPlayView } from '../contracts/index.js';
import { systemRandom } from '../../net/crypto/index.js';
import { createChoiceScreen, createSecretScreen, createTurnScreen, netSimAbi, type NetChoiceSpec, type NetScreen, type NetSecretSpec, type NetTurnSpec } from '../../net/games/index.js';
import type { MatchLink, TableGame } from '../../net/session/index.js';

/** One option of a LAN game, with the words for it. */
export interface LanGameOption {
  readonly key: string;
  readonly label: string;
  readonly values: readonly { readonly value: string; readonly label: string }[];
  readonly default: string;
}

/** A match being played on the game's own screen. */
export interface LanPlay {
  readonly screen?: NetScreen<unknown, unknown>;
  /** The match in words, for tests of the table that need no screen (testing/stones.ts). */
  view?(): LanPlayView;
  /** One of the view's actions. */
  act?(id: string): void;
  onChange(listener: () => void): () => void;
  /**
   * The game's own result events, as a local versus match reports them (neutral: 'win' + `winner`),
   * with this computer's seat to read them by, and the game's own rating of it (`events.xpFor`).
   * Only games on the engine's network seat have it; the hub's progression takes these results
   * through here and nowhere else (no XP logic in LAN code).
   */
  onResult?(listener: (result: GameResultEvent, localSeat: number, rating: number | undefined) => void): () => void;
  /** Stops listening to the match. */
  dispose(): void;
}

/** A game the hub can play over LAN. */
export interface LanGameAdapter {
  /** `[a-z0-9-]`, at most 40 characters: what the lobby sends. */
  readonly id: string;
  readonly title: string;
  /** Changes whenever the rules or the messages do: both computers must have the same. */
  readonly simAbi: string;
  readonly seats: { readonly min: number; readonly max: number };
  readonly options?: readonly LanGameOption[];
  /** What a player who does not come back means for the result (default: no contest). */
  readonly timeoutIs?: 'forfeit' | 'no-contest';
  /** Runs the game on `link`. */
  play(link: MatchLink): LanPlay;
}

/** A match on the game's own screen, with its result for the duck. */
function screenPlay(screen: NetScreen<unknown, unknown>): LanPlay {
  return { screen, onChange: (l) => screen.onChange(l), onResult: (l) => screen.onResult((result) => l(result, screen.link.localSeat, screen.module.events?.xpFor?.(result, screen.link.localSeat))), dispose: () => screen.dispose() };
}

function engineAdapter<S, I>(module: GameModule<S, I>, spec: { readonly netAbi: string }, open: (link: MatchLink) => NetScreen<S, I>): LanGameAdapter {
  return Object.freeze({
    id: module.meta.id,
    title: module.meta.title,
    simAbi: netSimAbi(module, spec),
    // Tables seat two for now, also for the games that could take four.
    seats: Object.freeze({ min: 2, max: 2 }),
    play: (link: MatchLink): LanPlay => screenPlay(open(link) as NetScreen<unknown, unknown>),
  });
}

/** An engine game played in turns, on its own rules (game model A). */
export const turnGameAdapter = <S, I>(module: GameModule<S, I>, spec: NetTurnSpec<S, I>): LanGameAdapter => engineAdapter(module, spec, (link) => createTurnScreen(module, spec, link));

/** An engine game in which everybody chooses at once (game model B). */
export const choiceGameAdapter = <S, I>(module: GameModule<S, I>, spec: NetChoiceSpec<S, I>): LanGameAdapter => engineAdapter(module, spec, (link) => createChoiceScreen(module, spec, link, { random: systemRandom }));

/** An engine game whose players keep something from each other (secrets.ts). */
export const secretGameAdapter = <S, I>(module: GameModule<S, I>, spec: NetSecretSpec<S, I>): LanGameAdapter => engineAdapter(module, spec, (link) => createSecretScreen(module, spec, link, { random: systemRandom }));

const TURN_PARTS = ['start', 'toMove', 'winner', 'move', 'input', 'snapshot', 'restore'];
const CHOICE_PARTS = ['start', 'choosing', 'winner', 'choice', 'valid', 'play', 'snapshot'];
const SECRET_PARTS = ['start', 'waits', 'winner', 'secret', 'fits', 'deal', 'act', 'legal', 'opens', 'honest', 'play', 'snapshot'];

function specProblems(spec: unknown, parts: readonly string[], size: string, max: number, limit: string): string[] {
  if (spec === null || typeof spec !== 'object') return ['the LAN spec is not an object'];
  const s = spec as Record<string, unknown>;
  const problems: string[] = [];
  const bytes = s[size];
  const ms = s[limit];
  if (typeof s['netAbi'] !== 'string' || s['netAbi'] === '') problems.push('netAbi is not a string');
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1 || bytes > max) problems.push(`${size} is not 1..${max}`);
  if (ms !== undefined && !(typeof ms === 'number' && ms > 0)) problems.push(`${limit} is not a positive number`);
  for (const name of parts) if (typeof s[name] !== 'function') problems.push(`${name}() is missing`);
  return problems;
}

/** Problems with a spec a catalog entry loaded (empty when it can be used as a `NetTurnSpec`). */
export const netTurnSpecProblems = (spec: unknown): string[] => specProblems(spec, TURN_PARTS, 'maxMoveBytes', 1024, 'turnLimitMs');
/** The same for a `NetChoiceSpec`. */
export const netChoiceSpecProblems = (spec: unknown): string[] => specProblems(spec, CHOICE_PARTS, 'maxChoiceBytes', 251, 'chooseLimitMs');
/** The same for a `NetSecretSpec`. */
export const netSecretSpecProblems = (spec: unknown): string[] => specProblems(spec, SECRET_PARTS, 'maxActBytes', 251, 'actLimitMs');

const NETS: readonly string[] = ['turn', 'commit-reveal', 'host-secret'];

/** Whether an entry can be played with a friend: it says how, and it has the part for it. */
export const playsWithFriends = (entry: Pick<GameCatalogEntry, 'meta' | 'loadNet'>): boolean => NETS.includes(entry.meta.net) && entry.loadNet !== undefined;

/**
 * The LAN games of the engine catalog, with their modules loaded. A game that fails to load or whose
 * spec does not check out is left out and reported through `skip` (the others still play).
 */
export async function lanGamesFromCatalog(entries: readonly GameCatalogEntry[], skip: (id: string, why: string) => void = () => undefined): Promise<LanGameAdapter[]> {
  const out: LanGameAdapter[] = [];
  for (const entry of entries) {
    if (!playsWithFriends(entry)) continue;
    try {
      const [module, spec] = (await Promise.all([entry.load(), entry.loadNet!()])) as [AnyGameModule, unknown];
      const secrets = spec !== null && typeof spec === 'object' && 'secret' in spec;
      const turns = entry.meta.net === 'turn';
      const problems = secrets ? netSecretSpecProblems(spec) : turns ? netTurnSpecProblems(spec) : netChoiceSpecProblems(spec);
      if (problems.length > 0) throw new Error(problems.join('; '));
      if (module.meta.id !== entry.meta.id) throw new Error(`the module's id is "${module.meta.id}"`);
      const game = module as unknown as GameModule<unknown, unknown>;
      out.push(secrets ? secretGameAdapter(game, spec as NetSecretSpec<unknown, unknown>) : turns ? turnGameAdapter(game, spec as NetTurnSpec<unknown, unknown>) : choiceGameAdapter(game, spec as NetChoiceSpec<unknown, unknown>));
    } catch (error) {
      skip(entry.meta.id, error instanceof Error ? error.message : String(error));
    }
  }
  return out;
}

/** How many games can be played with a friend, without loading any (for `sudocade doctor`). */
export function lanGameCount(entries: readonly GameCatalogEntry[]): number {
  return entries.filter(playsWithFriends).length;
}

/** A registry of LAN games holding `games`; plugins register theirs. */
export function createLanGameRegistry(games: readonly LanGameAdapter[] = []): Registry<LanGameAdapter> {
  const registry = createRegistry<LanGameAdapter>('LAN game', (g) => g.id);
  for (const game of games) registry.register(game);
  return registry;
}

/** An adapter as the lobby's table sees it. */
export function tableGameOf(adapter: LanGameAdapter): TableGame {
  return {
    id: adapter.id,
    simAbi: adapter.simAbi,
    seats: adapter.seats,
    ...(adapter.options !== undefined ? { options: adapter.options.map((o) => ({ key: o.key, values: o.values.map((v) => v.value), default: o.default })) } : {}),
    ...(adapter.timeoutIs !== undefined ? { timeoutIs: adapter.timeoutIs } : {}),
  };
}
