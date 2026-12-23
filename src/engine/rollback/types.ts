/**
 * Public types of the rollback core: the simulation a session owns, the link it talks over, its
 * settings, and what it reports. The algorithm is described in `index.ts`.
 */

import type { InputCodec } from '../contracts/index.js';

// ─── The simulation ──────────────────────────────────────────────────────────────────────────────

/**
 * The simulation a rollback session drives. Four calls, nothing else: the session never looks inside
 * the state. `I` is one player's input, `E` an event a step produces (a sound cue, a result),
 * `Snap` whatever `save` returns.
 *
 * Rules (the sync-test checks them):
 * - `step` is deterministic in the state and its arguments: no clock, no `Math.random`, no
 *   module-level variables, no iteration over arrival order (docs/architecture/engine.md §6).
 * - `save` captures **everything** `step` reads, the RNG and pending events included, and the
 *   snapshot stays valid and unchanged for as long as the session keeps it (copy, do not alias).
 * - `load(save())` changes nothing: `hash()` is the same before and after.
 */
export interface RollbackSim<I, E = never, Snap = unknown> {
  /**
   * Advances one frame. `inputs[p]` is player p's input: exactly one per player, every frame
   * (`codec.neutral` for a seat nobody plays). The array is reused by the session: copy what you
   * keep. Returns the events this step produced, if any.
   */
  step(inputs: readonly I[], frame: number): readonly E[] | undefined | void;
  /** A copy of the whole state. Called once per step, re-simulated ones included: keep it cheap. */
  save(): Snap;
  /** Replaces the state with a saved one. */
  load(snapshot: Snap): void;
  /** 32-bit hash of the state, equal on every machine for equal states. */
  hash(): number;
}

// ─── The link ────────────────────────────────────────────────────────────────────────────────────

/**
 * One unreliable datagram path to one remote peer. This is all the rollback core needs from a
 * network: datagrams may be lost, duplicated, reordered or late, and each arrives whole or not at
 * all. Tests use `createSimNetwork` (sim-link.ts); the LAN transport (`src/net`) adapts its
 * unreliable channel to this in a few lines. Authentication and encryption belong to the transport:
 * what `receive` returns is still parsed as untrusted bytes.
 */
export interface RollbackLink {
  /** Sends one datagram (at most `RollbackConfig.maxDatagramBytes`). Must not throw; the bytes are the link's to keep. */
  send(datagram: Uint8Array): void;
  /** Every datagram that arrived since the last call, oldest first (an empty array when none). */
  receive(): readonly Uint8Array[];
}

// ─── Settings ────────────────────────────────────────────────────────────────────────────────────

/** Session settings. `ROLLBACK_DEFAULTS` holds the LAN defaults (report 05 §4.6). */
export interface RollbackConfig {
  /** Simulation rate, for turning milliseconds into frames (`meta.simHz`). */
  readonly simHz: number;
  /**
   * Most frames simulated on predicted input at any time. It bounds everything: a rollback never
   * re-simulates more than this many frames, one `advance()` never runs more than `maxPrediction + 1`
   * steps, and the session keeps `maxPrediction + 2` snapshots. 8 frames cover a 90 ms Wi-Fi stall
   * at 60 Hz; past it the session waits for the missing input instead of guessing further.
   */
  readonly maxPrediction: number;
  /**
   * Frames between sampling the local input and applying it. Chosen from the measured round trip
   * within `min..max` (timing.ts `recommendInputDelay`); `min === max` fixes it.
   */
  readonly inputDelay: { readonly min: number; readonly max: number };
  /** Frames the recommended delay must differ from the current one before it changes by one. */
  readonly delayAdjustFrames: number;
  /** Peers compare state hashes every this many frames (1 in sync tests). */
  readonly checksumInterval: number;
  /** Skip a tick when this many frames ahead of the slowest peer (the research's "more than 1 frame ahead"). */
  readonly syncThreshold: number;
  /** Ticks between two time-sync decisions. */
  readonly syncIntervalFrames: number;
  /** Silence from a peer after which it is reported as interrupted. */
  readonly interruptAfterMs: number;
  /** Silence from a peer after which it is dropped from the match. */
  readonly disconnectAfterMs: number;
  /** Silence allowed before a peer's first packet (the two sides do not start on the same millisecond). */
  readonly startGraceMs: number;
  /** Largest datagram sent (1200 bytes never fragments, report 05 §4.3). */
  readonly maxDatagramBytes: number;
  /** Datagrams handled per peer in one `advance()`; the rest are dropped and counted. */
  readonly maxDatagramsPerTick: number;
  /** Identifies the match; packets carrying another id are dropped (a rematch on the same link). */
  readonly matchId: number;
}

/** LAN defaults: delay 1–4 frames, 8 frames of prediction, hashes compared once a second at 60 Hz. */
export const ROLLBACK_DEFAULTS: RollbackConfig = Object.freeze({
  simHz: 60,
  maxPrediction: 8,
  inputDelay: Object.freeze({ min: 1, max: 4 }),
  delayAdjustFrames: 120,
  checksumInterval: 60,
  syncThreshold: 1,
  syncIntervalFrames: 12,
  interruptAfterMs: 500,
  disconnectAfterMs: 2000,
  startGraceMs: 10_000,
  maxDatagramBytes: 1200,
  maxDatagramsPerTick: 64,
  matchId: 0,
});

/** Hard limits of the protocol (wire.ts) and the session. */
export const ROLLBACK_LIMITS = Object.freeze({
  minPlayers: 2,
  maxPlayers: 4,
  /** Largest `maxPrediction` (the snapshot ring and the input rings are sized from it). */
  maxPrediction: 32,
  /** Largest input delay. */
  maxInputDelay: 12,
  /** Inputs of one player in one packet: the redundancy window. */
  maxInputsPerSection: 64,
  /** Frame numbers at or above this are refused (a 60 Hz match lasting 200 days). */
  maxFrame: 0x3fffffff,
});

// ─── Side effects ────────────────────────────────────────────────────────────────────────────────

/**
 * How a step's events leave the session. A step can run several times for one frame (prediction,
 * then re-simulation), so the session decides when each event is delivered:
 * - **Immediate events** (`immediateKey` returns a string: sound cues) are delivered the first time
 *   their `(frame, key)` appears and never again for that frame, however often it is re-simulated.
 *   One that a later re-simulation no longer produces has still been heard: it is counted in
 *   `RollbackStats.ghostEffects`.
 * - **Everything else** (results, scores, achievements) is delivered once, when its frame is
 *   confirmed: every player's real input for it has arrived and it will never be re-simulated.
 * Either way every event of the final, confirmed timeline is delivered exactly once.
 */
export interface EffectPolicy<E> {
  /**
   * A key for an event that should be delivered at once (two events with the same key in one frame
   * are told apart by their order), or null to wait until the frame is confirmed. Default: null for all.
   */
  immediateKey?(event: E): string | null;
  /** Receives each delivered event. `confirmed` is false for immediate events delivered on prediction. */
  deliver(event: E, frame: number, confirmed: boolean): void;
}

// ─── Reports ─────────────────────────────────────────────────────────────────────────────────────

/** Why a peer was dropped. */
export type PeerGoneReason =
  /** Silent for `disconnectAfterMs`. */
  | 'timeout'
  /** It said goodbye (`close()`). */
  | 'bye'
  /** Another peer dropped it first; a match only continues with peers everybody can reach. */
  | 'relayed';

/** What a session tells its host (`RollbackOptions.onEvent`). */
export type RollbackEvent =
  /** Nothing valid arrived from `player` for `interruptAfterMs`: show "connection unstable". */
  | { readonly type: 'peer-interrupted'; readonly player: number; readonly silentMs: number }
  /** An interrupted peer is back. */
  | { readonly type: 'peer-resumed'; readonly player: number }
  /** `player` is out of the match. Its inputs are still being collected up to the frame all remaining peers have. */
  | { readonly type: 'peer-gone'; readonly player: number; readonly reason: PeerGoneReason }
  /**
   * The remaining peers agree: `player`'s last input is the one for `lastFrame` (-1: it never sent
   * one), and from `lastFrame + 1` on its input is `codec.neutral` on every machine. A host that
   * wants a bot to take the seat over switches it on here, from that frame (game.ts `takeOver`).
   */
  | { readonly type: 'peer-final'; readonly player: number; readonly lastFrame: number }
  /** The other peers dropped this session: it has stopped for good (`status` is 'dropped'). */
  | { readonly type: 'dropped'; readonly by: number }
  /** A confirmed frame hashed differently here and on `player`: the simulation is not deterministic. */
  | { readonly type: 'desync'; readonly frame: number; readonly player: number; readonly local: number; readonly remote: number }
  /** The input delay changed (shown in a net HUD). */
  | { readonly type: 'input-delay'; readonly frames: number };

/** Where a session stands. */
export type RollbackStatus =
  /** Advancing. */
  | 'running'
  /** At the prediction limit, waiting for a peer's input. */
  | 'stalled'
  /** Closed locally with `close()`. */
  | 'closed'
  /** Dropped by the other peers. */
  | 'dropped';

/** Why one `advance()` did not step the simulation. */
export type AdvanceWait =
  /** It stepped. */
  | 'none'
  /** `maxPrediction` frames are already running on guesses. */
  | 'prediction'
  /** This peer is ahead of the others and idles one tick so they catch up. */
  | 'sync'
  /** The session is closed or was dropped. */
  | 'ended';

/** The outcome of one `advance()`. */
export interface AdvanceResult {
  /** True when a new frame was simulated; false means the local input was **not** consumed. */
  readonly advanced: boolean;
  readonly wait: AdvanceWait;
  /** Frames simulated so far (the next frame's number). */
  readonly frame: number;
  /** Frames re-simulated by this call's rollback (0 when none). */
  readonly resimulated: number;
}

/** Counters of one session. All monotonic; "max" fields are the worst case seen. */
export interface RollbackStats {
  /** `advance()` calls. */
  ticks: number;
  /** Ticks that did not step: at the prediction limit, or idling for time sync. */
  stalledTicks: number;
  syncWaitTicks: number;
  /** Rollbacks, and the frames they re-simulated. */
  rollbacks: number;
  resimulatedFrames: number;
  /** Deepest rollback, in frames (never above `maxPrediction`). */
  maxRollbackFrames: number;
  /** Most simulation steps in one `advance()` (never above `maxPrediction + 1`). */
  maxStepsPerTick: number;
  /** Most frames running on predicted input at once (never above `maxPrediction`). */
  maxPredictedFrames: number;
  /** Remote inputs that differed from the prediction a frame was simulated with. */
  mispredictions: number;
  /** Immediate events delivered on a prediction that the confirmed timeline does not contain. */
  ghostEffects: number;
  /** Datagrams sent and received (valid ones). */
  packetsSent: number;
  packetsReceived: number;
  bytesSent: number;
  /** Datagrams dropped because they did not parse, or failed a range check. */
  malformed: number;
  /** Why the last malformed datagram was dropped. */
  lastMalformed: string | undefined;
  /** Datagrams dropped because one tick brought more than `maxDatagramsPerTick`. */
  flooded: number;
  /** Input sections ignored because they did not continue what we have (a peer skipping frames). */
  gaps: number;
  /** Hash comparisons with peers, and how many differed. */
  checksumsCompared: number;
  desyncs: number;
}

/** What a session knows about one remote peer. */
export interface PeerInfo {
  readonly player: number;
  readonly state: 'connected' | 'interrupted' | 'gone';
  /** Smoothed round trip in ms, undefined until measured. */
  readonly rttMs: number | undefined;
  /** How many frames this session runs ahead of the peer (negative: behind). */
  readonly advantage: number;
  /** The last frame of the peer's input we hold (-1: none). */
  readonly lastFrame: number;
  /** The last frame of our input the peer has acknowledged. */
  readonly acked: number;
}

// ─── The session ─────────────────────────────────────────────────────────────────────────────────

/** How to start a rollback session. */
export interface RollbackOptions<I, E = never, Snap = unknown> {
  readonly sim: RollbackSim<I, E, Snap>;
  /** Input encoding; `codec.neutral` is predicted before a peer's first input and used for empty seats. */
  readonly codec: InputCodec<I>;
  /** Seats in the match, 2 to 4. A seat that is neither local nor remote gets `codec.neutral` (the sim drives it, e.g. a bot). */
  readonly players: number;
  /** This computer's seat. */
  readonly localPlayer: number;
  /** One link per remote seat. */
  readonly remotes: readonly { readonly player: number; readonly link: RollbackLink }[];
  /** A monotonic millisecond clock (`clock.now`), for timeouts and latency only: never for the simulation. */
  readonly now: () => number;
  readonly config?: Partial<RollbackConfig>;
  readonly effects?: EffectPolicy<E>;
  readonly onEvent?: (event: RollbackEvent) => void;
  /**
   * Called once per confirmed frame, in order, with every player's final input for it (the array is
   * reused: copy to keep) and, on checksum frames, the hash of the state after it. A recording of
   * these calls plus the seed is a complete replay.
   */
  readonly onConfirmed?: (frame: number, inputs: readonly I[], hash: number | undefined) => void;
}

/** A running rollback session: one per computer, one simulation each. */
export interface RollbackSession<I> {
  /**
   * One tick at `simHz`: receive, roll back and re-simulate if a late input disagreed with its
   * prediction, step one new frame with `localInput` (applied `inputDelay` frames later), confirm
   * what can be confirmed, send. When the result says `advanced: false` the input was not used.
   */
  advance(localInput: I): AdvanceResult;
  /**
   * Receives and sends without stepping, for a host whose loop is paused: peers keep hearing from
   * this session, so they wait at their prediction limit instead of timing it out.
   */
  poll(): void;
  /**
   * Leaves the match: tells every peer (three datagrams each, no acknowledgement), then stops.
   * Peers that miss all three drop this session by timeout instead.
   */
  close(): void;
  readonly status: RollbackStatus;
  /** Frames simulated so far. */
  readonly frame: number;
  /** The last confirmed frame (-1 before the first): everything up to it is final. */
  readonly confirmedFrame: number;
  /** The current input delay in frames. */
  readonly inputDelay: number;
  readonly stats: Readonly<RollbackStats>;
  readonly peers: readonly PeerInfo[];
}
