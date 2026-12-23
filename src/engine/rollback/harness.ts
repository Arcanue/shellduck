/**
 * A swarm: 2 to 4 rollback sessions on one simulated network, ticked in virtual time. For tests of
 * the rollback core and of any game that plays over it: build the swarm with the game's simulation,
 * script the network (latency, loss, 90 ms stalls, a cut cable, a frozen peer), run thousands of
 * frames in milliseconds of real time, then ask `compareSwarm` whether every peer confirmed the
 * same inputs and the same state hashes.
 *
 * Each peer ticks on its own schedule (its own start time, its own tick length, so clocks can
 * drift) and reads its own clock (offset from the others, so nothing can lean on a shared one).
 * Nothing here uses real time, real sockets or `Math.random`.
 */

import type { InputCodec } from '../contracts/index.js';
import { createRollbackSession } from './session.js';
import { createSimNetwork, type LinkConditions, type SimNetwork } from './sim-link.js';
import type { AdvanceResult, RollbackConfig, RollbackEvent, RollbackSession, RollbackSim } from './types.js';

/** One delivered effect. */
export interface SwarmEffect<E> {
  readonly event: E;
  readonly frame: number;
  readonly confirmed: boolean;
}

/** One peer of a swarm and everything it reported. */
export interface SwarmPeer<I, E, Snap> {
  readonly player: number;
  readonly session: RollbackSession<I>;
  readonly sim: RollbackSim<I, E, Snap>;
  /** State hash after `n` confirmed frames, for every checksum frame count `n`. */
  readonly hashes: Map<number, number>;
  /** Every seat's final input per confirmed frame (index = frame). */
  readonly confirmedInputs: (readonly I[])[];
  /** Effects in delivery order. */
  readonly effects: SwarmEffect<E>[];
  /** Session events in order. */
  readonly events: RollbackEvent[];
  /** Local inputs the session consumed, in order. */
  readonly consumed: I[];
  /** `advance()` calls. */
  ticks: number;
  /** The result of the last `advance()`. */
  last: AdvanceResult | undefined;
  /** While true the peer does not tick (a frozen or suspended process). */
  frozen: boolean;
}

/** How to build a swarm. */
export interface SwarmOptions<I, E, Snap> {
  /** Seats in the match. */
  readonly players: number;
  /** Seats that are computers in the swarm (default: every seat). Other seats are empty: the sim drives them. */
  readonly humans?: readonly number[];
  /** A fresh simulation for one peer. Every peer must start from the same state. */
  readonly createSim: (player: number) => RollbackSim<I, E, Snap>;
  readonly codec: InputCodec<I>;
  /** The local input of `player` at its `tick`-th tick, when its session has simulated `frame` frames. */
  readonly input: (player: number, tick: number, frame: number) => I;
  /** Seed of the network's loss and jitter. */
  readonly seed: number;
  /** How datagrams from one seat to another travel (default: a perfect wire). */
  readonly conditions?: (from: number, to: number) => LinkConditions;
  readonly config?: Partial<RollbackConfig> | ((player: number) => Partial<RollbackConfig>);
  /** Which events are delivered at once (types.ts `EffectPolicy.immediateKey`); default: none. */
  readonly immediateKey?: (event: E) => string | null;
  /** Tick length per peer in ms (default `1000 / simHz`): a slightly different value is a drifting clock. */
  readonly tickMs?: (player: number) => number;
  /** When each peer's first tick happens (default 0). */
  readonly startMs?: (player: number) => number;
}

/** A running swarm. */
export interface Swarm<I, E, Snap> {
  readonly peers: readonly SwarmPeer<I, E, Snap>[];
  readonly network: SimNetwork;
  readonly codec: InputCodec<I>;
  /** Seats in the match. */
  readonly players: number;
  /** Virtual time in ms. */
  readonly timeMs: number;
  /** The peer in `player`'s seat. */
  peer(player: number): SwarmPeer<I, E, Snap>;
  /** Ticks every peer on schedule for `ms` of virtual time. */
  runFor(ms: number): void;
  /** Runs until `done()` holds (checked after every tick) or `maxMs` more have passed; returns whether it held. */
  runUntil(done: () => boolean, maxMs: number): boolean;
  /** Runs until every live peer confirmed `frames` frames; returns whether they did within `maxMs`. */
  runUntilConfirmed(frames: number, maxMs: number): boolean;
}

/** Builds a swarm; nothing runs until `runFor` or `runUntil`. */
export function createSwarm<I, E = never, Snap = unknown>(options: SwarmOptions<I, E, Snap>): Swarm<I, E, Snap> {
  let time = 0;
  const network = createSimNetwork({ now: () => time, seed: options.seed });
  const humans = options.humans ?? Array.from({ length: options.players }, (_, p) => p);
  const configOf = (player: number): Partial<RollbackConfig> => (typeof options.config === 'function' ? options.config(player) : (options.config ?? {}));
  for (const a of humans) {
    for (const b of humans) if (a !== b && options.conditions !== undefined) network.setConditions(a, b, options.conditions(a, b));
  }

  const nextTick = new Map<number, number>();
  const tickMs = new Map<number, number>();
  const peers: SwarmPeer<I, E, Snap>[] = humans.map((player) => {
    const sim = options.createSim(player);
    const config = configOf(player);
    const hashes = new Map<number, number>();
    const confirmedInputs: (readonly I[])[] = [];
    const effects: SwarmEffect<E>[] = [];
    const events: RollbackEvent[] = [];
    const immediateKey = options.immediateKey;
    const session = createRollbackSession<I, E, Snap>({
      sim,
      codec: options.codec,
      players: options.players,
      localPlayer: player,
      remotes: humans.filter((p) => p !== player).map((p) => ({ player: p, link: network.endpoint(player, p) })),
      // Every peer has its own clock: only differences of one clock's readings may matter.
      now: () => time + player * 1_000_003,
      config,
      effects: {
        ...(immediateKey !== undefined ? { immediateKey } : {}),
        deliver: (event, frame, confirmed) => effects.push({ event, frame, confirmed }),
      },
      onEvent: (event) => events.push(event),
      onConfirmed(frame, inputs, hash) {
        confirmedInputs[frame] = inputs.slice();
        if (hash !== undefined) hashes.set(frame + 1, hash);
      },
    });
    nextTick.set(player, options.startMs?.(player) ?? 0);
    tickMs.set(player, options.tickMs?.(player) ?? 1000 / (config.simHz ?? 60));
    return { player, session, sim, hashes, confirmedInputs, effects, events, consumed: [], ticks: 0, last: undefined, frozen: false };
  });

  const peer = (player: number): SwarmPeer<I, E, Snap> => {
    const found = peers.find((p) => p.player === player);
    if (found === undefined) throw new RangeError(`seat ${player} is not a peer of this swarm`);
    return found;
  };

  /** Ticks the peer whose tick is due next; returns false when that tick lies beyond `limit`. */
  const tickNext = (limit: number): boolean => {
    let due: SwarmPeer<I, E, Snap> | undefined;
    let at = Number.POSITIVE_INFINITY;
    for (const p of peers) {
      const t = nextTick.get(p.player)!;
      if (t < at) {
        at = t;
        due = p;
      }
    }
    if (due === undefined || at > limit) return false;
    time = Math.max(time, at);
    nextTick.set(due.player, at + tickMs.get(due.player)!);
    if (due.frozen) return true;
    const input = options.input(due.player, due.ticks, due.session.frame);
    due.ticks++;
    due.last = due.session.advance(input);
    if (due.last.advanced) due.consumed.push(input);
    return true;
  };

  const runUntil = (done: () => boolean, maxMs: number): boolean => {
    const limit = time + maxMs;
    while (!done()) {
      if (!tickNext(limit)) {
        time = limit;
        return done();
      }
    }
    return true;
  };

  return {
    peers,
    network,
    codec: options.codec,
    players: options.players,
    get timeMs() {
      return time;
    },
    peer,
    runFor(ms) {
      const limit = time + ms;
      while (tickNext(limit)) {
        // Tick until the next one would pass the limit.
      }
      time = limit;
    },
    runUntil,
    runUntilConfirmed(frames, maxMs) {
      const live = (p: SwarmPeer<I, E, Snap>): boolean => !p.frozen && (p.session.status === 'running' || p.session.status === 'stalled');
      return runUntil(() => peers.every((p) => !live(p) || p.session.confirmedFrame >= frames - 1), maxMs);
    },
  };
}

/** What `compareSwarm` found. */
export interface SwarmReport {
  /** True when no peer disagrees with another about any confirmed frame. */
  readonly ok: boolean;
  /** Frames at least two peers confirmed and agreed on (inputs, and hashes on checksum frames). */
  readonly framesCompared: number;
  /** Hashes at least two peers reported and agreed on. */
  readonly hashesCompared: number;
  /** The first frame peers disagree about, if any. */
  readonly mismatch?: { readonly frame: number; readonly what: 'inputs' | 'hash'; readonly players: readonly [number, number] };
}

/**
 * Compares what the peers confirmed: every frame two peers both confirmed must have the same inputs
 * for every seat, and every hash two peers both recorded must be equal. `among` limits the check to
 * some seats (peers that left the match stop confirming and are compared up to where they got).
 */
export function compareSwarm<I, E, Snap>(swarm: Swarm<I, E, Snap>, among?: readonly number[]): SwarmReport {
  const peers = swarm.peers.filter((p) => among === undefined || among.includes(p.player));
  const a = new DataView(new ArrayBuffer(1024));
  const b = new DataView(new ArrayBuffer(1024));
  /** True when two peers confirmed the same bytes for every seat. */
  const sameInputs = (x: readonly I[], y: readonly I[]): boolean => {
    if (x.length !== y.length) return false;
    for (let seat = 0; seat < x.length; seat++) {
      const n = swarm.codec.encode(x[seat]!, a, 0);
      if (swarm.codec.encode(y[seat]!, b, 0) !== n) return false;
      for (let i = 0; i < n; i++) if (a.getUint8(i) !== b.getUint8(i)) return false;
    }
    return true;
  };
  let framesCompared = 0;
  let hashesCompared = 0;
  const longest = Math.max(0, ...peers.map((p) => p.confirmedInputs.length));
  for (let frame = 0; frame < longest; frame++) {
    let first: (typeof peers)[number] | undefined;
    let pairs = 0;
    let hashPairs = 0;
    for (const p of peers) {
      const inputs = p.confirmedInputs[frame];
      if (inputs === undefined) continue;
      if (first === undefined) {
        first = p;
        continue;
      }
      if (!sameInputs(inputs, first.confirmedInputs[frame]!)) return { ok: false, framesCompared, hashesCompared, mismatch: { frame, what: 'inputs', players: [first.player, p.player] } };
      pairs++;
      const mine = first.hashes.get(frame + 1);
      const theirs = p.hashes.get(frame + 1);
      if (mine === undefined || theirs === undefined) continue;
      if (mine !== theirs) return { ok: false, framesCompared, hashesCompared, mismatch: { frame, what: 'hash', players: [first.player, p.player] } };
      hashPairs++;
    }
    if (pairs > 0) framesCompared++;
    if (hashPairs > 0) hashesCompared++;
  }
  return { ok: true, framesCompared, hashesCompared };
}

/**
 * The ground truth for a peer: steps a fresh simulation straight through the inputs the peer
 * confirmed, with no rollback at all, and returns the first frame count whose hash differs from the
 * one the peer recorded (undefined when all agree). `sim` must start from the match's initial state.
 */
export function replayConfirmed<I, E, Snap>(sim: RollbackSim<I, E, Snap>, peer: Pick<SwarmPeer<I, E, Snap>, 'confirmedInputs' | 'hashes'>): number | undefined {
  for (let frame = 0; frame < peer.confirmedInputs.length; frame++) {
    sim.step(peer.confirmedInputs[frame]!, frame);
    const recorded = peer.hashes.get(frame + 1);
    if (recorded !== undefined && recorded !== sim.hash() >>> 0) return frame + 1;
  }
  return undefined;
}
