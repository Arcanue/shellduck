/**
 * The seats of a local match, and the **AI seat interface**: what a game implements so the built-in
 * bot, Claude, Codex or a plugin's provider can sit opposite the player.
 *
 * ## Seats
 *
 * `defaultSeats(meta)` is the quick match (`sudocade play`, attract demos, Enter on a game with nothing
 * chosen): solo, or the player against bots.
 *
 * - attract mode: a bot in every seat the game needs (at least one), all at 'hard';
 * - a game that offers 'solo': one local seat (plus bots when it needs more players);
 * - otherwise ('vs-ai' only, e.g. Tic-Tac-Toe): the local player in seat 0 and bots after it.
 *
 * `seatsFor(meta, opponent)` is the match the player chose in the game's Options: the same layout,
 * with the opponent seats held by the built-in bot at a strength ('local' + level) or by a provider
 * (`kind: 'provider'`, `provider: <id>`, `level: 'normal'` as the fallback strength).
 *
 * ## The AI seat interface (for a game that wants an AI opponent)
 *
 * A game can seat a provider when `providerSeatProblems(game)` is empty. It needs:
 *
 * 1. `meta.modes` includes `'vs-ai'` and the match has at least two seats.
 * 2. `bot(state, player, level, rng)`. It plays the seat whenever no model answers: the forced move
 *    (one legal candidate: no request is made for it), the fallback after a timeout, an error or an
 *    illegal answer (always at 'normal'), and the whole match when the provider cannot be used.
 * 3. `candidates(state, player)`: every legal move for `player` in this position, best engine score
 *    first, each with a short `id` that is unique in the position, a `label` a person could read, and
 *    the `input` the host applies when the id is chosen. **Return `[]` at once when the seat has
 *    nothing to decide** (not its turn, an animation running, the round over): the host polls it
 *    after every applied input and a few times a second while the game steps. For a simultaneous
 *    game (blind commit) return the choices as soon as the seat may lock in, whatever the other seat
 *    has done. At most 40 candidates reach the model (the best ones).
 * 4. `publicState(state, player)`: the position as plain text, **only what that seat may know**. It
 *    is sent to a model: never the other seat's hidden hand, an uncommitted choice or the secret
 *    word. Start it with one line naming the game and the seat's side ("You play O"); the system
 *    prompt carries only the game's title and tagline besides the answer format.
 * 5. Nothing in `init` or `step` reads `SeatInfo.kind`, `.provider` or `.name` (contracts/game.ts);
 *    draw the opponent's name from the render context's seats ("Claude (O) thinking").
 * 6. `idle(state)` may stay as it is: the host keeps the game stepping while a provider thinks and
 *    lets it idle again once the move is applied.
 *
 * What the host (the provider seat driver, `src/providers/seat-driver.ts`) guarantees in return: one
 * warm provider process per match, started with the match and closed when it ends or restarts; a
 * request holds `publicState`, the candidates' ids, labels and scores and nothing else; the answer is
 * one candidate id, checked against the list; 15 seconds per move (PROVIDER_TIMEOUT_MS), after which,
 * as after any error, the 'normal' bot moves and the player sees a toast; no request at all in a match
 * with a remote seat. The inputs the model chose are applied through the same path as a bot's, so a
 * recorded match replays from its inputs like any other.
 *
 * Catalog: a game that passes the check sets `vsProviders: AI_SEATS_LIVE` on its hub entry
 * (`src/games/catalog.ts`), which puts the opponent chooser in its Options.
 */

import type { AnyGameModule, BotLevel, GameMeta, PlayMode, SeatInfo } from '../contracts/index.js';

/**
 * The name of a bot seat. Deliberately plain: 'Pip' is the duck's default name (DECISIONS.md D7, the
 * player names it at hatch in Phase 2), so a bot must never borrow it; games draw it as the
 * opponent's name (Tic-Tac-Toe's tally).
 */
export const DEFAULT_BOT_NAME = 'Bot';

/** The provider id that means "the game's own bot". */
export const LOCAL_OPPONENT = 'local';

/** Bot strengths, weakest first (the Options rows "Easy, Normal, Hard"). */
export const BOT_LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

/** The strength a provider's seat falls back to (synthesis §3.6: "the local Normal bot moves instead"). */
export const FALLBACK_BOT_LEVEL: BotLevel = 'normal';

/** Options for `defaultSeats`. */
export interface DefaultSeatsOptions {
  readonly attract?: boolean;
  /** Bot strength for opponent seats (default 'normal'). */
  readonly level?: BotLevel;
  /** The local player's name (default 'You'). */
  readonly name?: string;
}

/** The play mode and seats for a quick local match of `meta`. */
export function defaultSeats(meta: Pick<GameMeta, 'modes' | 'players'>, options: DefaultSeatsOptions = {}): { readonly mode: PlayMode | 'attract'; readonly seats: readonly SeatInfo[] } {
  const count = Math.max(1, meta.players.min);
  if (options.attract === true) {
    return { mode: 'attract', seats: Array.from({ length: count }, () => ({ kind: 'bot' as const, name: DEFAULT_BOT_NAME, level: 'hard' as const })) };
  }
  const level = options.level ?? 'normal';
  const you: SeatInfo = { kind: 'local', name: options.name ?? 'You' };
  const bots = Array.from({ length: count - 1 }, (): SeatInfo => ({ kind: 'bot', name: DEFAULT_BOT_NAME, level }));
  const mode: PlayMode = meta.modes.includes('solo') && count === 1 ? 'solo' : meta.modes.includes('vs-ai') ? 'vs-ai' : (meta.modes[0] ?? 'solo');
  return { mode, seats: [you, ...bots] };
}

/** Who the player chose to play against. */
export interface OpponentChoice {
  /** `LOCAL_OPPONENT` for the game's own bot, else a provider id from the provider registry. */
  readonly provider: string;
  /** The bot's strength when `provider` is local (default 'normal'). Providers ignore it. */
  readonly level?: BotLevel;
  /** The seat's display name for a provider ('Claude'); cleaned and capped here. */
  readonly name?: string;
}

/** A seat name safe to draw: no control characters, at most 16 columns of plain text. */
export function seatName(name: string | undefined, fallback: string): string {
  const cleaned = (name ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return cleaned === '' ? fallback : [...cleaned].slice(0, 16).join('');
}

/**
 * The seats of a match against `opponent`: the local player in seat 0, the opponent after it. A game
 * without an opponent seat (solo only) gets its default seats: there is nobody to choose.
 */
export function seatsFor(meta: Pick<GameMeta, 'modes' | 'players'>, opponent: OpponentChoice, options: Pick<DefaultSeatsOptions, 'name'> = {}): { readonly mode: PlayMode | 'attract'; readonly seats: readonly SeatInfo[] } {
  const base = defaultSeats(meta, { ...options, level: opponent.level ?? 'normal' });
  if (opponent.provider === LOCAL_OPPONENT || base.mode !== 'vs-ai') return base;
  const name = seatName(opponent.name, 'AI');
  return { mode: base.mode, seats: base.seats.map((seat): SeatInfo => (seat.kind === 'bot' ? { kind: 'provider', name, provider: opponent.provider, level: FALLBACK_BOT_LEVEL } : seat)) };
}

/** What stops `game` from seating a provider, in words (empty: it can). See the file comment. */
export function providerSeatProblems(game: Pick<AnyGameModule, 'meta' | 'bot' | 'candidates' | 'publicState'>): string[] {
  const problems: string[] = [];
  if (!game.meta.modes.includes('vs-ai')) problems.push("meta.modes has no 'vs-ai'");
  if (game.meta.players.min < 2 && game.meta.players.max < 2) problems.push('the game has no opponent seat');
  if (game.bot === undefined) problems.push('no bot(): nothing could move when the provider does not answer');
  if (game.candidates === undefined) problems.push('no candidates(): the model would have nothing legal to choose from');
  if (game.publicState === undefined) problems.push('no publicState(): the model would not know the position');
  return problems;
}

/** True when a provider can sit in `game`'s opponent seat. */
export function canSeatProvider(game: Pick<AnyGameModule, 'meta' | 'bot' | 'candidates' | 'publicState'>): boolean {
  return providerSeatProblems(game).length === 0;
}
