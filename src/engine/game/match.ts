/**
 * The match core: one game's state plus the rules for turning queued, sampled, bot and scripted
 * inputs into the `SeatInput[]` each `step` receives. The game host, the demo runner and the
 * deterministic simulation harness all step games through it, so a replay, an attract demo and a
 * live match apply inputs in exactly the same order.
 *
 * Input order (contracts/game.ts `step`): by seat, then arrival. For one seat that is: inputs queued
 * from `input()` in arrival order, then the step's `sample()` result, then scripted inputs, then the
 * seat's bot. Nulls never reach the game.
 *
 * Lockstep and rollback games (`codec` set and `meta.net` 'lockstep' or 'rollback') get **exactly one
 * input per seat**, sorted by seat, every step: the sampled input for the local seat, the bot's for
 * bot seats, a scripted one where given, and `codec.neutral` for everything missing, because a null
 * would leave the peer waiting (contracts/game.ts `sample`).
 */

import type { BotLevel, GameEvent, GameModule, GameOpts, JsonValue, Rng, SeatInput } from '../contracts/index.js';
import { createRng, hash32 } from '../contracts/index.js';

/** Bot strength for seats that do not name one. */
export const DEFAULT_BOT_LEVEL: BotLevel = 'normal';

/**
 * The seed of the host-owned RNG a bot in seat `player` draws from. Both LAN peers derive it from the
 * match seed alone, so a bot standing in for a player stays in sync on both (contracts/game.ts `bot`).
 * Frozen like the RNG itself: changing it changes every recorded bot replay.
 */
export function botRngSeed(matchSeed: number, player: number): number {
  return hash32(`ducky/bot/${matchSeed >>> 0}/${player}`);
}

/**
 * The seed for the `restarts`-th restart of a match that began with `seed`: deterministic, so a
 * session log (seed + restart count) is enough to reproduce any run, yet different every restart.
 */
export function restartSeed(seed: number, restarts: number): number {
  return hash32(`ducky/restart/${seed >>> 0}/${restarts}`);
}

/** True when the game takes exactly one input per seat per step (lockstep and rollback netcode). */
export function usesStrictInputs<I>(game: Pick<GameModule<unknown, I>, 'codec' | 'meta'>): boolean {
  return game.codec !== undefined && (game.meta.net === 'lockstep' || game.meta.net === 'rollback');
}

/** A save to continue from instead of `init` (Continue shelf). */
export interface MatchRestore {
  /** `serialize` output of the same `meta.saveVersion`. */
  readonly data: JsonValue;
  /** Steps the saved match had completed, so frame-counted timers in the state keep their meaning. */
  readonly frame: number;
}

/** How to start a match. */
export interface MatchOptions<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  readonly opts: GameOpts;
  /** Continue from a save (needs `deserialize`). */
  readonly restore?: MatchRestore;
  /**
   * Whether 'bot' and 'provider' seats are driven by `game.bot` (default true). Providers fall back to
   * the local bot at their seat's level until the provider layer lands (contracts/game.ts SeatInfo).
   */
  readonly bots?: boolean;
}

/** What one step should apply besides the queued inputs and the bots. */
export interface StepInputs<I> {
  /** The local seat's `sample()` result for this step. */
  readonly sampled?: { readonly player: number; readonly input: I | null };
  /** Scripted inputs for this step (replays, tests), in arrival order. */
  readonly scripted?: readonly SeatInput<I>[];
}

/** A running match. */
export interface Match<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  readonly opts: GameOpts;
  /** The live state. Only `step` changes it; read it, never write it. */
  readonly state: S;
  /** Steps completed; also the frame number the next step gets. */
  readonly frame: number;
  /** Seats whose inputs come from `game.bot`. */
  readonly botSeats: readonly number[];
  /** True for lockstep/rollback games (see the file comment). */
  readonly strictInputs: boolean;
  /** Inputs waiting for the next step. */
  readonly queued: number;
  /** Queues an input from `input()` for the next step. */
  queue(player: number, input: I): void;
  /** Drops every queued input (pause, focus loss: stale presses must not fire on resume). */
  clearQueue(): void;
  /** Runs one step and returns the events it produced (drained from the state). */
  step(extra?: StepInputs<I>): readonly GameEvent[];
  /** The inputs the last step applied, in the order the game saw them (for recording and resimulation). */
  readonly lastInputs: readonly SeatInput<I>[];
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);
const NO_INPUTS: readonly SeatInput<never>[] = Object.freeze([]);

/** Starts a match: `init` (or `deserialize`) plus the host-owned bot RNGs. */
export function createMatch<S, I>(options: MatchOptions<S, I>): Match<S, I> {
  const { game, seed, opts } = options;
  let state: S;
  let frame = 0;
  if (options.restore !== undefined) {
    if (game.deserialize === undefined) throw new Error(`${game.meta.id} cannot continue from a save: it has no deserialize()`);
    if (!(Number.isInteger(options.restore.frame) && options.restore.frame >= 0)) throw new RangeError(`restore.frame must be an integer ≥ 0, got ${options.restore.frame}`);
    state = game.deserialize(options.restore.data);
    frame = options.restore.frame;
  } else {
    state = game.init(seed, opts);
  }

  const seatCount = opts.seats.length;
  const botSeats: number[] = [];
  const botLevels: BotLevel[] = [];
  const botRngs: (Rng | undefined)[] = [];
  if (options.bots !== false && game.bot !== undefined) {
    opts.seats.forEach((seat, player) => {
      if (seat.kind !== 'bot' && seat.kind !== 'provider') return;
      botSeats.push(player);
      botLevels[player] = seat.level ?? DEFAULT_BOT_LEVEL;
      botRngs[player] = createRng(botRngSeed(seed, player));
    });
  }

  const strict = usesStrictInputs(game);
  const neutral = game.codec?.neutral;
  let queue: SeatInput<I>[] = [];
  let lastInputs: readonly SeatInput<I>[] = NO_INPUTS;

  const botInput = (player: number): I | null => {
    const rng = botRngs[player];
    if (rng === undefined || game.bot === undefined) return null;
    return game.bot(state, player, botLevels[player]!, rng);
  };

  /** Inputs by seat, then arrival (the general case). */
  const assembleOrdered = (extra: StepInputs<I> | undefined): SeatInput<I>[] => {
    const perSeat: SeatInput<I>[][] = [];
    const add = (si: SeatInput<I>): void => {
      (perSeat[si.player] ??= []).push(si);
    };
    for (const si of queue) add(si);
    const sampled = extra?.sampled;
    if (sampled !== undefined && sampled.input !== null) add({ player: sampled.player, input: sampled.input });
    if (extra?.scripted !== undefined) for (const si of extra.scripted) add(si);
    for (const player of botSeats) {
      const input = botInput(player);
      if (input !== null) add({ player, input });
    }
    const out: SeatInput<I>[] = [];
    // Seats beyond the seat list (a malformed script) still come out in seat order, after the rest.
    for (const seatInputs of perSeat) if (seatInputs !== undefined) out.push(...seatInputs);
    return out;
  };

  /** Exactly one input per seat (lockstep and rollback). The last one given for a seat wins. */
  const assembleStrict = (extra: StepInputs<I> | undefined): SeatInput<I>[] => {
    const chosen: (I | undefined)[] = new Array<I | undefined>(seatCount);
    for (const si of queue) if (si.player >= 0 && si.player < seatCount) chosen[si.player] = si.input;
    const sampled = extra?.sampled;
    if (sampled !== undefined && sampled.input !== null && sampled.player >= 0 && sampled.player < seatCount) chosen[sampled.player] = sampled.input;
    if (extra?.scripted !== undefined) for (const si of extra.scripted) if (si.player >= 0 && si.player < seatCount) chosen[si.player] = si.input;
    for (const player of botSeats) {
      const input = botInput(player);
      if (input !== null) chosen[player] = input;
    }
    const out: SeatInput<I>[] = [];
    for (let player = 0; player < seatCount; player++) out.push({ player, input: chosen[player] ?? (neutral as I) });
    return out;
  };

  return {
    game,
    seed,
    opts,
    get state() {
      return state;
    },
    get frame() {
      return frame;
    },
    botSeats: Object.freeze(botSeats),
    strictInputs: strict,
    get queued() {
      return queue.length;
    },
    queue(player, input) {
      queue.push({ player, input });
    },
    clearQueue() {
      queue = [];
    },
    step(extra) {
      const inputs = strict ? assembleStrict(extra) : assembleOrdered(extra);
      queue = [];
      lastInputs = inputs;
      game.step(state, inputs, frame);
      frame++;
      return game.events?.drain(state) ?? NO_EVENTS;
    },
    get lastInputs() {
      return lastInputs;
    },
  };
}
