/**
 * How a `GameModule` plugs into the rollback core, with no change to the game contract:
 *
 * - `gameSim` turns a module that has `codec`, `snapshot` and `restore` into a `RollbackSim`: `step`
 *   is `game.step` plus `events.drain`, `save` is `snapshot`, `load` is `restore`, `hash` is the
 *   game's own or `hash32` of the snapshot. Bot seats are driven inside the simulation from
 *   host-owned generators that are saved with every snapshot, so a bot stays in sync on every peer
 *   through any number of rollbacks.
 * - `gameEffects` is the delivery rule of contracts/game.ts `GameEvents.drain`: a cue is heard the
 *   first time its (frame, cue) appears; music, scores, stats, achievements and results wait until
 *   their frame is confirmed.
 * - `createRollbackMatch` wraps both in the shape of the game host's `Match` (game/match.ts), so
 *   `startGameSession` runs a LAN match through the same loop, input sampling, event dispatch and
 *   rendering as a solo one.
 * - `syncTestGame` runs a module through the sync-test on scripted or bot inputs: the one-line check
 *   a rollback game puts in its own tests.
 */

import type { BotLevel, GameEvent, GameModule, GameOpts, InputCodec, Rng, SeatInput } from '../contracts/index.js';
import { RNG_STATE_WORDS, createRng, hash32 } from '../contracts/index.js';
import { createRollbackSession } from './session.js';
import { createSyncTest, type SyncTestProblem } from './sync-test.js';
import type { AdvanceResult, EffectPolicy, RollbackConfig, RollbackEvent, RollbackLink, RollbackSession, RollbackSim } from './types.js';

/** What `gameSim` saves per frame: the game's snapshot and the bot generators' states. */
export interface GameSnapshot {
  readonly state: Uint8Array;
  readonly bots: Uint32Array;
}

/** A game module as a rollback simulation. */
export interface GameSim<S, I> extends RollbackSim<I, GameEvent, GameSnapshot> {
  /** The live state, for rendering. A rollback replaces the object: read it afresh every frame. */
  readonly state: S;
  /** Seats the local bot plays from frame 0. */
  readonly botSeats: readonly number[];
  /** The inputs the newest step applied, in seat order. */
  readonly lastInputs: readonly SeatInput<I>[];
  /**
   * Hands `player`'s seat to the local bot from `fromFrame` on. Call it from the session's
   * 'peer-final' event with `lastFrame + 1`: every remaining peer gets the same event with the same
   * frame, and the session re-simulates from there.
   */
  takeOver(player: number, fromFrame: number, level?: BotLevel): void;
}

/** Options for `gameSim`. */
export interface GameSimOptions<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  readonly opts: GameOpts;
  /** Drive 'bot' and 'provider' seats with `game.bot` (default true). */
  readonly bots?: boolean;
}

const DEFAULT_LEVEL: BotLevel = 'normal';
const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * The seed of a seat's bot generator. The same derivation as game/match.ts `botRngSeed` (this layer
 * sits below the game host and cannot import it), so a bot plays the same match under rollback as
 * in a local run; game.test.ts pins the two together.
 */
export function rollbackBotSeed(matchSeed: number, player: number): number {
  return hash32(`ducky/bot/${matchSeed >>> 0}/${player}`);
}

/** Wraps a rollback-ready game module (`codec`, `snapshot`, `restore`) as a `RollbackSim`. */
export function gameSim<S, I>(options: GameSimOptions<S, I>): GameSim<S, I> {
  const { game, seed, opts } = options;
  const { codec, snapshot, restore } = game;
  if (codec === undefined || snapshot === undefined || restore === undefined) {
    throw new Error(`${game.meta.id} cannot roll back: it needs codec, snapshot() and restore()`);
  }
  const seatCount = opts.seats.length;
  let state = game.init(seed, opts);
  /** The snapshot of the current state when it is known (saved or loaded and not stepped since). */
  let current: Uint8Array | undefined;
  let lastInputs: readonly SeatInput<I>[] = [];

  // One generator per seat, in one array, so a snapshot copies them all at once. A seat's bot plays
  // from `botFrom[seat]` on (never, for a seat a person plays until the end).
  const botWords = new Uint32Array(seatCount * RNG_STATE_WORDS);
  const botRngs: Rng[] = [];
  const botFrom = new Array<number>(seatCount).fill(Number.POSITIVE_INFINITY);
  const botLevels = new Array<BotLevel>(seatCount).fill(DEFAULT_LEVEL);
  const botSeats: number[] = [];
  for (let player = 0; player < seatCount; player++) {
    const words = botWords.subarray(player * RNG_STATE_WORDS, (player + 1) * RNG_STATE_WORDS);
    words.set(createRng(rollbackBotSeed(seed, player)).snapshot());
    botRngs.push(createRng(words));
    const seat = opts.seats[player]!;
    if (options.bots !== false && game.bot !== undefined && (seat.kind === 'bot' || seat.kind === 'provider')) {
      botFrom[player] = 0;
      botLevels[player] = seat.level ?? DEFAULT_LEVEL;
      botSeats.push(player);
    }
  }

  return {
    get state() {
      return state;
    },
    botSeats,
    get lastInputs() {
      return lastInputs;
    },
    takeOver(player, fromFrame, level) {
      if (game.bot === undefined) throw new Error(`${game.meta.id} has no bot() to take a seat over`);
      if (!(Number.isInteger(player) && player >= 0 && player < seatCount)) throw new RangeError(`seat ${player} is not in this match`);
      botFrom[player] = Math.min(botFrom[player]!, fromFrame);
      botLevels[player] = level ?? opts.seats[player]!.level ?? DEFAULT_LEVEL;
    },
    step(inputs, frame) {
      const seatInputs: SeatInput<I>[] = [];
      for (let player = 0; player < seatCount; player++) {
        let input = inputs[player] ?? codec.neutral;
        if (frame >= botFrom[player]! && game.bot !== undefined) input = game.bot(state, player, botLevels[player]!, botRngs[player]!) ?? codec.neutral;
        seatInputs.push({ player, input });
      }
      lastInputs = seatInputs;
      current = undefined;
      game.step(state, seatInputs, frame);
      return game.events?.drain(state) ?? NO_EVENTS;
    },
    save() {
      current = snapshot(state);
      return { state: current, bots: botWords.slice() };
    },
    load(saved) {
      state = restore(saved.state);
      // Not `saved.state`: a hash taken now must be of what `restore` really produced, so the
      // sync-test sees a restore that loses something.
      current = undefined;
      botWords.set(saved.bots);
    },
    hash() {
      if (game.hash !== undefined) return game.hash(state) >>> 0;
      return hash32(current ?? snapshot(state));
    },
  };
}

/**
 * When a game's events leave a rollback session (contracts/game.ts `GameEvents.drain`): cues at
 * once, de-duplicated per frame; everything else when confirmed.
 */
export function gameEffects(deliver: (event: GameEvent, frame: number, confirmed: boolean) => void): EffectPolicy<GameEvent> {
  return {
    immediateKey: (event) => (event.type === 'cue' ? event.cue : null),
    deliver,
  };
}

// ─── A Match for the game host ───────────────────────────────────────────────────────────────────

/** What one step applies besides queued inputs: the shape of game/match.ts `StepInputs`. */
export interface RollbackStepInputs<I> {
  readonly sampled?: { readonly player: number; readonly input: I | null };
  readonly scripted?: readonly SeatInput<I>[];
}

/** How to start a rollback match. The first three fields are game/match.ts `MatchOptions`. */
export interface RollbackMatchOptions<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  readonly opts: GameOpts;
  readonly bots?: boolean;
  /** This computer's seat. */
  readonly localPlayer: number;
  /** One link per seat a remote computer plays (seats of kind 'remote'). */
  readonly remotes: readonly { readonly player: number; readonly link: RollbackLink }[];
  /** A monotonic millisecond clock (`clock.now`). */
  readonly now: () => number;
  /** Session settings; `simHz` defaults to `meta.simHz`. */
  readonly config?: Partial<RollbackConfig>;
  readonly onEvent?: (event: RollbackEvent) => void;
  /** Every confirmed frame's inputs, for a replay log (types.ts `RollbackOptions.onConfirmed`). */
  readonly onConfirmed?: (frame: number, inputs: readonly I[], hash: number | undefined) => void;
  /** Hand a dropped player's seat to the local bot at the frame all peers agree on (default false: the seat idles on `codec.neutral`). */
  readonly botTakeOver?: boolean;
  /**
   * Hold cues too until their frame is confirmed (default false). By default a cue is heard the
   * moment its frame is first simulated, which keeps sound on the beat but lets through the odd cue
   * of a frame that a late input then changes (`stats.ghostEffects`). With true nothing is ever
   * heard that did not happen, at the price of cues arriving as late as the slowest peer's input.
   */
  readonly confirmedCues?: boolean;
}

/**
 * A rollback match in the shape of the game host's `Match` (game/match.ts), which it satisfies
 * structurally: `step()` is one session tick and returns the events to dispatch now (cues heard for
 * the first time, and everything from frames that just became confirmed).
 */
export interface RollbackMatch<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  readonly opts: GameOpts;
  readonly state: S;
  /** Frames simulated. It does not grow on a tick the session waited (see `lastAdvance`). */
  readonly frame: number;
  readonly botSeats: readonly number[];
  readonly strictInputs: boolean;
  readonly queued: number;
  queue(player: number, input: I): void;
  clearQueue(): void;
  step(extra?: RollbackStepInputs<I>): readonly GameEvent[];
  readonly lastInputs: readonly SeatInput<I>[];
  /** The session underneath, for status, statistics and the net HUD. */
  readonly session: RollbackSession<I>;
  /** What the last `step()` did; `advanced: false` means the session waited and the input is kept for the next tick. */
  readonly lastAdvance: AdvanceResult | undefined;
  /**
   * Keeps the connection alive without stepping: call it at the tick rate while the host's loop is
   * paused (menu, lost focus), or the peers take this one for gone after `disconnectAfterMs`. Events
   * that become due meanwhile are kept for the next `step()`.
   */
  poll(): void;
  /** Leaves the match (the session says goodbye to every peer). */
  close(): void;
}

/** Local inputs that may wait in line for a tick that steps (see `createRollbackMatch` `step`). */
const CARRY_INPUTS = 4;
/** Consecutive waited ticks after which inputs in line are stale: the game has visibly stood still. */
const CARRY_TICKS = 6;

/** Starts a rollback match for a game whose `meta.net` is 'rollback' or 'lockstep'. */
export function createRollbackMatch<S, I>(options: RollbackMatchOptions<S, I>): RollbackMatch<S, I> {
  const { game, seed, opts } = options;
  const sim = gameSim({ game, seed, opts, ...(options.bots !== undefined ? { bots: options.bots } : {}) });
  const codec = game.codec as InputCodec<I>;
  let due: GameEvent[] = [];
  let queued: I | undefined;
  let queuedCount = 0;
  let lastAdvance: AdvanceResult | undefined;
  /** Local inputs not applied yet, oldest first; more than one only after a tick the session waited on. */
  let line: I[] = [];
  let waited = 0;
  const scratchA = new DataView(new ArrayBuffer(1024));
  const scratchB = new DataView(new ArrayBuffer(1024));
  /** True when two inputs are the same bytes on the wire. */
  const same = (a: I, b: I): boolean => {
    if (a === b) return true;
    const n = codec.encode(a, scratchA, 0);
    if (codec.encode(b, scratchB, 0) !== n) return false;
    for (let i = 0; i < n; i++) if (scratchA.getUint8(i) !== scratchB.getUint8(i)) return false;
    return true;
  };

  const session = createRollbackSession<I, GameEvent, GameSnapshot>({
    sim,
    codec,
    players: opts.seats.length,
    localPlayer: options.localPlayer,
    remotes: options.remotes,
    now: options.now,
    config: { simHz: game.meta.simHz, ...options.config },
    effects: options.confirmedCues === true ? { deliver: (event) => due.push(event) } : gameEffects((event) => due.push(event)),
    onEvent(event) {
      if (event.type === 'peer-final' && options.botTakeOver === true && game.bot !== undefined) sim.takeOver(event.player, event.lastFrame + 1);
      options.onEvent?.(event);
    },
    ...(options.onConfirmed !== undefined ? { onConfirmed: options.onConfirmed } : {}),
  });

  const take = (): readonly GameEvent[] => {
    const out = due;
    due = [];
    return out;
  };

  return {
    game,
    seed,
    opts,
    get state() {
      return sim.state;
    },
    get frame() {
      return session.frame;
    },
    botSeats: sim.botSeats,
    strictInputs: true,
    get queued() {
      return queuedCount;
    },
    queue(player, input) {
      if (player !== options.localPlayer) return;
      queued = input;
      queuedCount++;
    },
    clearQueue() {
      queued = undefined;
      queuedCount = 0;
      line = [];
    },
    step(extra) {
      // One input for the local seat, the last one given winning (game/match.ts `assembleStrict`).
      let input = queued ?? codec.neutral;
      const sampled = extra?.sampled;
      if (sampled !== undefined && sampled.input !== null && sampled.player === options.localPlayer) input = sampled.input;
      for (const scripted of extra?.scripted ?? []) if (scripted.player === options.localPlayer) input = scripted.input;
      queued = undefined;
      queuedCount = 0;
      // A tick the session waits on (time sync, the prediction limit) must not swallow a key press
      // that was sampled for it: the input stays in line and goes out on the next tick that steps.
      // A sample equal to the one before it is not queued, so the line is empty again, and the
      // local input on time, as soon as an input is held for two ticks. After a longer wait the
      // game has stood still on screen and what was pressed meanwhile is dropped.
      if (waited > CARRY_TICKS) line = [];
      if (line.length === 0 || !same(line[line.length - 1]!, input)) line.push(input);
      if (line.length > CARRY_INPUTS) line.shift();
      lastAdvance = session.advance(line[0]!);
      if (lastAdvance.advanced) {
        line.shift();
        waited = 0;
      } else if (lastAdvance.wait === 'ended') {
        line = [];
      } else {
        waited++;
      }
      return take();
    },
    get lastInputs() {
      return sim.lastInputs;
    },
    session,
    get lastAdvance() {
      return lastAdvance;
    },
    poll: () => session.poll(),
    close: () => session.close(),
  };
}

// ─── Sync-test for a game ────────────────────────────────────────────────────────────────────────

/** Options for `syncTestGame`. */
export interface SyncTestGameOptions<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  /** Frames to run. */
  readonly frames: number;
  readonly opts: GameOpts;
  /** The input of a seat nobody's bot plays, per frame (default `codec.neutral`). */
  readonly input?: (player: number, frame: number) => I;
  /** Frames rolled back after every step (default 2). */
  readonly distance?: number;
  readonly bots?: boolean;
}

/**
 * Runs a game through the sync-test: every frame is rolled back `distance` frames and re-simulated,
 * and any difference in state hash or in the events produced is reported. An empty result means the
 * game's `step`, `snapshot`, `restore` and `events.drain` are rollback-safe for these inputs.
 */
export function syncTestGame<S, I>(options: SyncTestGameOptions<S, I>): readonly SyncTestProblem[] {
  const sim = gameSim(options);
  const codec = options.game.codec as InputCodec<I>;
  const seats = options.opts.seats.length;
  const test = createSyncTest<I, GameEvent, GameSnapshot>({
    sim,
    eventKey: (event) => JSON.stringify(event),
    ...(options.distance !== undefined ? { distance: options.distance } : {}),
  });
  const inputs = new Array<I>(seats).fill(codec.neutral);
  for (let frame = 0; frame < options.frames; frame++) {
    if (options.input !== undefined) for (let player = 0; player < seats; player++) inputs[player] = options.input(player, frame);
    test.advance(inputs);
  }
  test.finish();
  return test.problems;
}
