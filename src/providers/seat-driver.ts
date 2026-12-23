/**
 * The provider seat driver: lets a provider (Claude, Codex, a plugin's) play a seat of an engine game
 * without the game or the match core knowing (the AI seat interface: `src/engine/app/seats.ts`).
 *
 * It wraps the game module for one live match. The match core already asks `game.bot()` for every
 * 'provider' seat on every step (engine/game/match.ts); the wrapped `bot()` answers for those seats:
 *
 * - **Nothing to decide** (`candidates()` is empty): no input.
 * - **One legal move**: the game's own bot plays it. No request is made for a forced move.
 * - **Two or more**: one request goes to the provider's warm session (`publicState` plus the
 *   candidates' ids, labels and scores), and the seat waits. When the answer names a candidate, that
 *   candidate's input is the seat's input on the next step.
 * - **No usable answer** (15 s passed, the process died, the answer was not the JSON asked for or
 *   named a move that is not legal, nobody is signed in): the game's bot moves at 'normal', and the
 *   host is told (`onEvent` 'fallback'), so the player sees a toast. Never silently.
 * - After `maxFailures` failures in a row, when the provider cannot be used at all, or once the
 *   match's token budget is used up, the bot keeps the seat for the rest of the match (one more
 *   event, `rest: true`), so a broken CLI costs one wait, not one per move.
 *
 * The wrapped `idle()` keeps the loop stepping while a seat is asking or about to move, so a
 * turn-based game that sleeps between moves still picks the answer up; the wrapped `step()` notes
 * that inputs were applied, which is when positions change and `candidates()` is worth asking again
 * (it is also polled slowly, for games whose position changes on a timer).
 *
 * One warm session per provider seat per match: started in `init`/`deserialize` (starting spends
 * nothing), closed and replaced on a restart, closed by `close()` when the match ends. A request is
 * never made in a match with a remote seat: nothing a LAN peer does can cause a model call.
 *
 * Determinism: the simulation stays pure. A provider's choice reaches it as an ordinary seat input,
 * recorded with the others (`Match.lastInputs`), so a recorded match replays without any provider.
 */

import type { BotLevel, Candidate, GameModule, GameOpts, JsonValue, MatchSession, OpponentProvider, Rng, SeatInfo, SeatInput } from '../engine/contracts/index.js';
import { PROVIDER_TIMEOUT_MS } from '../engine/contracts/index.js';
import { FALLBACK_BOT_LEVEL } from '../engine/app/seats.js';
import { MAX_SAY_CHARS, spokenLine } from './prompt.js';
import { failureKindOf, ProviderError, type MoveDecisionDetail, type ProviderFailureKind, type Spent } from './types.js';

/** Failures in a row after which the bot keeps the seat for the rest of the match. */
export const MAX_SEAT_FAILURES = 3;
/** Tokens one provider seat may use in one match before the bot takes over. */
export const MATCH_TOKEN_BUDGET = 250_000;
/** `bot()` calls between two looks at `candidates()` while nothing was applied (about 2 a second at 30 Hz). */
export const CANDIDATE_POLL_STEPS = 15;

/** Why the bot has a provider's seat for the rest of the match. */
export type SeatOffReason =
  /** The provider is not in the registry (a plugin that went away). */
  | 'unavailable'
  /** The game does not implement the AI seat interface. */
  | 'unsupported'
  /** The match has a remote seat: no model call may depend on a peer. */
  | 'lan'
  /** The provider's session could not start, or nobody is signed in. */
  | 'cannot-start'
  /** MAX_SEAT_FAILURES failures in a row. */
  | 'failures'
  /** MATCH_TOKEN_BUDGET used up. */
  | 'budget';

/** What the driver reports (for toasts and usage; never prompt or answer text). */
export type SeatDriverEvent =
  /** A provider seat's session was started (the match began, or restarted). */
  | { readonly type: 'match-start'; readonly player: number; readonly provider: string }
  /** A request was sent. */
  | { readonly type: 'ask'; readonly player: number; readonly provider: string; readonly candidates: number }
  /** A legal answer arrived. */
  | { readonly type: 'move'; readonly player: number; readonly provider: string; readonly choiceId: string; readonly ms: number; readonly spent: Spent }
  /** No usable answer: the bot moves instead. `rest`: and keeps the seat for the rest of the match. */
  | { readonly type: 'fallback'; readonly player: number; readonly provider: string; readonly kind: ProviderFailureKind; readonly ms: number; readonly spent: Spent; readonly rest?: SeatOffReason }
  /** The bot has the seat without a failed request (the provider is missing, a LAN match, the budget). */
  | { readonly type: 'off'; readonly player: number; readonly provider: string; readonly reason: SeatOffReason }
  /** The seat's session was closed. */
  | { readonly type: 'match-end'; readonly player: number; readonly provider: string };

/** Options of `createSeatDriver`. */
export interface SeatDriverOptions<S, I> {
  readonly game: GameModule<S, I>;
  /** The seats of the match (the `GameOpts.seats` it starts with). */
  readonly seats: readonly SeatInfo[];
  /** Looks a provider up (the provider registry's `get`). */
  readonly provider: (id: string) => OpponentProvider | undefined;
  /** The model a provider should use (`ModelInfo.id`); undefined: the provider's default. */
  readonly model?: (provider: string) => string | undefined;
  readonly onEvent?: (event: SeatDriverEvent) => void;
  /**
   * Whether the provider is asked for a line to the player with each move. Read at the start of a
   * match (the model is told how to talk only then) and again for every move.
   */
  readonly talk?: () => boolean;
  /**
   * What the provider said about the move that is being played now, as one short line
   * (`spokenLine`). It is still a model's text: clean it as such before it is shown. Not part of
   * `onEvent`, which never carries text of an answer. Not called for a game that puts the line in a
   * bubble of its own (`GameModule.quip`).
   */
  readonly onSay?: (player: number, text: string) => void;
  /** Time limit of one move (default PROVIDER_TIMEOUT_MS). */
  readonly timeoutMs?: number;
  readonly maxFailures?: number;
  readonly tokenBudget?: number;
  /** Milliseconds, for the durations in events (default `performance.now`). */
  readonly now?: () => number;
  /** Timers (tests inject their own). */
  readonly timers?: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void };
}

/** A game module wrapped for one live match. */
export interface SeatDriver<S, I> {
  /** Run this instead of the game's own module. */
  readonly game: GameModule<S, I>;
  /** The seats a provider plays (after the checks; a seat the bot took over stays listed). */
  readonly players: readonly number[];
  /** Requests waiting for an answer now. */
  readonly asking: number;
  /** Ends every provider session and calls off what is waiting. Idempotent. */
  close(): Promise<void>;
}

type Phase = 'watch' | 'asking' | 'answered' | 'fallback';

interface Seat<I> {
  readonly player: number;
  readonly providerId: string;
  readonly provider: OpponentProvider | undefined;
  session: Promise<MatchSession> | undefined;
  phase: Phase;
  /** Look at `candidates()` on the next `bot()` call. */
  check: boolean;
  sincePoll: number;
  /** The position has exactly one legal move: the game's bot plays it. */
  forced: boolean;
  ask: { readonly publicState: string; readonly candidates: readonly Candidate<I>[]; readonly abort: AbortController } | undefined;
  answerId: string | undefined;
  /** What it said with the answer, one short line. */
  quip: string | undefined;
  /** The line as an input of a game with bubbles of its own: the seat's next input, after its move. */
  bubble: I | undefined;
  /** The model was told how to talk when this session started. */
  talks: boolean;
  failures: number;
  tokens: number;
  /** Bumped on every restart and on close: answers from before are dropped. */
  epoch: number;
  off: SeatOffReason | undefined;
}

/** The rules line of a match's system prompt: the game's title and tagline. */
export function rulesOf(meta: { readonly title: string; readonly tagline: string }): string {
  return `${meta.title}. ${meta.tagline}`;
}

/** Wraps `game` so its provider seats are played by their providers. */
export function createSeatDriver<S, I>(options: SeatDriverOptions<S, I>): SeatDriver<S, I> {
  const { game } = options;
  const emit = (event: SeatDriverEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // A listener's bug must not stop the match.
    }
  };
  /** Only a game that shows what is said is worth the tokens. */
  const hasBubble = game.talk !== undefined || game.quip !== undefined;
  const maxChars = Math.min(MAX_SAY_CHARS, game.quip?.maxChars ?? MAX_SAY_CHARS);
  /** The move is being played: say what came with it. A bubble must not stop the match either. */
  const speak = (seat: Seat<I>, text: string): void => {
    try {
      if (game.quip === undefined) options.onSay?.(seat.player, text);
      else seat.bubble = game.quip.input(text) ?? undefined;
    } catch {
      // Then it says nothing.
    }
  };
  const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const maxFailures = Math.max(1, options.maxFailures ?? MAX_SEAT_FAILURES);
  const budget = options.tokenBudget ?? MATCH_TOKEN_BUDGET;
  const now = options.now ?? (() => performance.now());
  const timers = options.timers ?? { set: (run: () => void, ms: number): unknown => setTimeout(run, ms), clear: (handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  let closed = false;

  const lan = options.seats.some((s) => s.kind === 'remote');
  const supported = game.bot !== undefined && game.candidates !== undefined && game.publicState !== undefined;
  const seats = new Map<number, Seat<I>>();
  options.seats.forEach((info, player) => {
    if (info.kind !== 'provider' || info.provider === undefined) return;
    seats.set(player, {
      player,
      providerId: info.provider,
      provider: options.provider(info.provider),
      session: undefined,
      phase: 'watch',
      check: true,
      sincePoll: 0,
      forced: false,
      ask: undefined,
      answerId: undefined,
      quip: undefined,
      bubble: undefined,
      talks: false,
      failures: 0,
      tokens: 0,
      epoch: 0,
      off: undefined,
    });
  });

  const turnOff = (seat: Seat<I>, reason: SeatOffReason): void => {
    seat.off = reason;
    seat.phase = 'watch';
  };

  const endSession = (seat: Seat<I>): Promise<void> => {
    const session = seat.session;
    seat.session = undefined;
    if (session === undefined) return Promise.resolve();
    return session.then(
      (s) => s.close().catch(() => undefined),
      () => undefined,
    );
  };

  const callOff = (seat: Seat<I>): void => {
    seat.epoch++;
    seat.ask?.abort.abort();
    seat.ask = undefined;
    seat.answerId = undefined;
    seat.quip = undefined;
    seat.bubble = undefined;
    seat.phase = 'watch';
    seat.forced = false;
  };

  /** A new match (init, restart, a restored save): fresh sessions, nothing carried over. */
  function begin(): void {
    if (closed) return;
    for (const seat of seats.values()) {
      const had = seat.session !== undefined;
      callOff(seat);
      void endSession(seat);
      if (had) emit({ type: 'match-end', player: seat.player, provider: seat.providerId });
      seat.check = true;
      seat.sincePoll = 0;
      seat.failures = 0;
      seat.tokens = 0;
      seat.off = undefined;
      const why: SeatOffReason | undefined = lan ? 'lan' : !supported ? 'unsupported' : seat.provider === undefined ? 'unavailable' : undefined;
      if (why !== undefined || seat.provider === undefined) {
        turnOff(seat, why ?? 'unavailable');
        emit({ type: 'off', player: seat.player, provider: seat.providerId, reason: why ?? 'unavailable' });
        continue;
      }
      const model = options.model?.(seat.providerId);
      seat.talks = hasBubble && options.talk?.() === true;
      let session: Promise<MatchSession>;
      try {
        session = seat.provider.startMatch({ game: game.meta.id, simAbi: game.meta.simAbi, player: seat.player, rules: rulesOf(game.meta), ...(model !== undefined ? { model } : {}), ...(seat.talks ? { talk: { maxChars } } : {}) });
      } catch (error) {
        session = Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
      // Looked at when the first move is asked for; a failed start must not be an unhandled rejection.
      session.catch(() => undefined);
      seat.session = session;
      emit({ type: 'match-start', player: seat.player, provider: seat.providerId });
    }
  }

  function fail(seat: Seat<I>, kind: ProviderFailureKind, ms: number, spent: Spent, starting: boolean): void {
    seat.ask = undefined;
    seat.answerId = undefined;
    seat.failures++;
    seat.tokens += spent.tokens ?? 0;
    seat.phase = 'fallback';
    const rest: SeatOffReason | undefined = starting || kind === 'not-installed' || kind === 'not-signed-in' ? 'cannot-start' : seat.failures >= maxFailures ? 'failures' : seat.tokens >= budget ? 'budget' : undefined;
    if (rest !== undefined) seat.off = rest;
    emit({ type: 'fallback', player: seat.player, provider: seat.providerId, kind, ms, spent, ...(rest !== undefined ? { rest } : {}) });
  }

  function ask(seat: Seat<I>, state: S, candidates: readonly Candidate<I>[]): void {
    const session = seat.session;
    if (session === undefined) return;
    const publicState = game.publicState!(state, seat.player);
    const abort = new AbortController();
    const epoch = seat.epoch;
    const started = now();
    const talk = seat.talks && options.talk?.() === true;
    let timedOut = false;
    let starting = true;
    seat.ask = { publicState, candidates, abort };
    seat.phase = 'asking';
    const timer = timers.set(() => {
      timedOut = true;
      abort.abort();
    }, timeoutMs);
    emit({ type: 'ask', player: seat.player, provider: seat.providerId, candidates: candidates.length });
    const run = async (): Promise<MoveDecisionDetail> => {
      const s = await session;
      starting = false;
      if (abort.signal.aborted) throw new ProviderError('aborted', 'called off');
      return s.decide({ game: game.meta.id, publicState, candidates: candidates.map((c) => ({ id: c.id, label: c.label, score: c.score })), ...(talk ? { talk } : {}) }, abort.signal);
    };
    // The time limit holds even for a session that ignores the signal: the race ends the wait.
    const limit = new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new ProviderError('aborted', 'called off')), { once: true }));
    limit.catch(() => undefined);
    Promise.race([run(), limit])
      .then(
        (decision) => {
          if (closed || seat.epoch !== epoch) return;
          const ms = Math.round(now() - started);
          const spent: Spent = { ...(decision.tokens !== undefined ? { tokens: decision.tokens } : {}), ...(decision.costUsd !== undefined ? { costUsd: decision.costUsd } : {}) };
          if (typeof decision.choiceId !== 'string' || !candidates.some((c) => c.id === decision.choiceId)) {
            fail(seat, 'illegal', ms, spent, false);
            return;
          }
          seat.failures = 0;
          seat.tokens += spent.tokens ?? 0;
          seat.answerId = decision.choiceId;
          seat.quip = talk && typeof decision.quip === 'string' ? spokenLine(decision.quip, maxChars) : undefined;
          seat.phase = 'answered';
          emit({ type: 'move', player: seat.player, provider: seat.providerId, choiceId: decision.choiceId, ms, spent });
        },
        (error: unknown) => {
          if (closed || seat.epoch !== epoch) return;
          const kind = timedOut ? 'timeout' : failureKindOf(error);
          // Called off by the driver itself (a restart, the end of the match) and not by the clock: nothing to report.
          if (kind === 'aborted') return;
          fail(seat, kind, Math.round(now() - started), error instanceof ProviderError && error.spent !== undefined ? error.spent : {}, starting);
        },
      )
      .finally(() => timers.clear(timer));
  }

  /** The input of the answer, when it still names a legal move in `state`. */
  function answerInput(seat: Seat<I>, state: S): I | undefined {
    const asked = seat.ask;
    const id = seat.answerId;
    if (asked === undefined || id === undefined) return undefined;
    // Nothing moved since the question: the candidate asked about is the one to play.
    const list = game.publicState!(state, seat.player) === asked.publicState ? asked.candidates : game.candidates!(state, seat.player);
    return list.find((c) => c.id === id)?.input;
  }

  function botFor(state: S, player: number, level: BotLevel, rng: Rng): I | null {
    const own = game.bot!;
    const seat = seats.get(player);
    if (seat === undefined || closed) return own(state, player, level, rng);
    if (seat.bubble !== undefined) {
      const words = seat.bubble;
      seat.bubble = undefined;
      return words;
    }
    if (seat.off !== undefined && seat.phase !== 'fallback') return own(state, player, FALLBACK_BOT_LEVEL, rng);
    if (seat.phase === 'asking') return null;
    if (seat.phase === 'answered') {
      const input = answerInput(seat, state);
      const quip = seat.quip;
      seat.ask = undefined;
      seat.answerId = undefined;
      seat.quip = undefined;
      seat.phase = 'watch';
      seat.check = true;
      if (input !== undefined) {
        if (quip !== undefined && quip !== '') speak(seat, quip);
        if (seat.tokens >= budget && seat.off === undefined) {
          seat.off = 'budget';
          emit({ type: 'off', player: seat.player, provider: seat.providerId, reason: 'budget' });
        }
        return input;
      }
      // The position moved on under the answer: look again.
    }
    if (seat.phase === 'fallback') {
      const input = own(state, player, FALLBACK_BOT_LEVEL, rng);
      if (input !== null) {
        seat.phase = 'watch';
        seat.check = true;
        return input;
      }
      // The bot is still "thinking"; stop waiting for it once the seat has nothing to decide.
      if (++seat.sincePoll >= CANDIDATE_POLL_STEPS) {
        seat.sincePoll = 0;
        if (game.candidates!(state, player).length === 0) seat.phase = 'watch';
      }
      return null;
    }
    if (!seat.check && ++seat.sincePoll < CANDIDATE_POLL_STEPS) return seat.forced ? own(state, player, level, rng) : null;
    seat.check = false;
    seat.sincePoll = 0;
    const candidates = game.candidates!(state, player);
    seat.forced = candidates.length === 1;
    if (candidates.length >= 2) {
      ask(seat, state, candidates);
      return null;
    }
    return seat.forced ? own(state, player, level, rng) : null;
  }

  const busy = (): boolean => {
    if (closed) return false;
    for (const seat of seats.values()) {
      if (seat.phase !== 'watch' || seat.bubble !== undefined) return true;
      if (seat.off === undefined && seat.check) return true;
    }
    return false;
  };

  const wrapped: GameModule<S, I> = {
    ...game,
    init(seed: number, opts: GameOpts): S {
      const state = game.init(seed, opts);
      begin();
      return state;
    },
    ...(game.deserialize !== undefined
      ? {
          deserialize(data: JsonValue): S {
            const state = game.deserialize!(data);
            begin();
            return state;
          },
        }
      : {}),
    step(state: S, inputs: readonly SeatInput<I>[], frame: number): void {
      game.step(state, inputs, frame);
      if (inputs.length > 0) for (const seat of seats.values()) seat.check = true;
    },
    ...(game.bot !== undefined ? { bot: botFor } : {}),
    idle(state: S): boolean {
      return !busy() && game.idle?.(state) === true;
    },
  };

  return {
    game: wrapped,
    players: Object.freeze([...seats.keys()]),
    get asking() {
      let n = 0;
      for (const seat of seats.values()) if (seat.phase === 'asking') n++;
      return n;
    },
    async close() {
      if (closed) return;
      closed = true;
      const ends: Promise<void>[] = [];
      for (const seat of seats.values()) {
        const had = seat.session !== undefined;
        callOff(seat);
        ends.push(endSession(seat));
        if (had) emit({ type: 'match-end', player: seat.player, provider: seat.providerId });
      }
      await Promise.all(ends);
    },
  };
}
