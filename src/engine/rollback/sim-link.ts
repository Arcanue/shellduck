/**
 * An in-memory network for tests: `RollbackLink`s between numbered endpoints with scripted latency,
 * jitter, loss, duplication and periodic stalls, driven by a clock the test owns and a seeded
 * generator, so a run is the same every time (report 05 §4.11 "NetSim", §5.5).
 *
 * The periodic stall models what a Mac's Wi-Fi does while AWDL (AirDrop, AirPlay) hops channels:
 * for about 90 ms every second or two nothing gets through, then everything arrives at once
 * (report 05 §4.1). Jitter reorders datagrams by itself; loss is per datagram and per direction.
 *
 * Nothing here touches a socket. The LAN transport (`src/net`) implements the same two-method
 * `RollbackLink` over its unreliable channel.
 */

import { createRng, type Rng } from '../contracts/index.js';
import type { RollbackLink } from './types.js';

/** How one direction of a link behaves. Every field is optional; the default is a perfect wire. */
export interface LinkConditions {
  /** Base one-way delay in ms. */
  readonly latencyMs?: number;
  /** Extra delay per datagram, uniform in 0..jitterMs. */
  readonly jitterMs?: number;
  /** Probability a datagram is lost, 0..1. */
  readonly loss?: number;
  /** Probability a datagram arrives twice, 0..1. */
  readonly duplicate?: number;
  /**
   * A periodic stall: every `everyMs` (first at `offsetMs`), for `forMs`, datagrams sent are held
   * and delivered together when the stall ends, plus the usual latency.
   */
  readonly spike?: { readonly everyMs: number; readonly forMs: number; readonly offsetMs?: number };
}

/** Counters of one network. */
export interface SimNetworkStats {
  sent: number;
  delivered: number;
  lost: number;
  duplicated: number;
  /** Datagrams that waited out a stall. */
  held: number;
  /** Datagrams dropped by a cut link. */
  cut: number;
  /** Datagrams injected by a test. */
  injected: number;
}

/** A simulated network. */
export interface SimNetwork {
  /** The link endpoint `self` uses to talk to `peer` (created on first use; the same object every time). */
  endpoint(self: number, peer: number): RollbackLink;
  /** Sets how datagrams from `from` to `to` travel from now on. */
  setConditions(from: number, to: number, conditions: LinkConditions): void;
  /** Cuts both directions between two endpoints (everything sent is dropped) until `heal`. */
  cut(a: number, b: number): void;
  heal(a: number, b: number): void;
  /** Cuts an endpoint off from everyone (a computer that lost the network). */
  isolate(endpoint: number): void;
  /** Puts raw bytes on the wire as if `from` had sent them to `to`, arriving now (garbage, forgeries, replays). */
  inject(from: number, to: number, datagram: Uint8Array): void;
  readonly stats: Readonly<SimNetworkStats>;
}

/** Options for `createSimNetwork`. */
export interface SimNetworkOptions {
  /** The test's clock in ms. Datagrams become receivable when it passes their arrival time. */
  readonly now: () => number;
  /** Seed for loss, jitter and duplication. */
  readonly seed: number;
  /** Conditions for every direction not set otherwise. */
  readonly conditions?: LinkConditions;
}

interface Queued {
  readonly at: number;
  readonly seq: number;
  readonly bytes: Uint8Array;
}

interface Direction {
  readonly from: number;
  readonly to: number;
  conditions: LinkConditions;
  cut: boolean;
  /** Waiting datagrams, sorted by arrival time, then by send order. */
  readonly queue: Queued[];
}

const NONE: readonly Uint8Array[] = Object.freeze([]);
const key = (from: number, to: number): string => `${from}>${to}`;

/** Creates a network. Endpoints are any small integers (a session uses its seat number). */
export function createSimNetwork(options: SimNetworkOptions): SimNetwork {
  const rng: Rng = createRng(options.seed);
  const base: LinkConditions = options.conditions ?? {};
  const directions = new Map<string, Direction>();
  const endpoints = new Map<string, RollbackLink>();
  const isolated = new Set<number>();
  const stats: SimNetworkStats = { sent: 0, delivered: 0, lost: 0, duplicated: 0, held: 0, cut: 0, injected: 0 };
  let seq = 0;

  const direction = (from: number, to: number): Direction => {
    let d = directions.get(key(from, to));
    if (d === undefined) {
      d = { from, to, conditions: base, cut: false, queue: [] };
      directions.set(key(from, to), d);
    }
    return d;
  };

  const enqueue = (d: Direction, at: number, bytes: Uint8Array): void => {
    const item: Queued = { at, seq: seq++, bytes };
    let i = d.queue.length;
    while (i > 0 && d.queue[i - 1]!.at > at) i--;
    d.queue.splice(i, 0, item);
  };

  /** When a stall that covers `now` ends, or `now` when none does. */
  const afterSpike = (c: LinkConditions, now: number): number => {
    const spike = c.spike;
    if (spike === undefined || spike.everyMs <= 0 || spike.forMs <= 0) return now;
    const phase = now - (spike.offsetMs ?? 0);
    if (phase < 0) return now;
    const into = phase % spike.everyMs;
    return into < spike.forMs ? now + (spike.forMs - into) : now;
  };

  const sendOn = (d: Direction, bytes: Uint8Array): void => {
    stats.sent++;
    if (d.cut || isolated.has(d.from) || isolated.has(d.to)) {
      stats.cut++;
      return;
    }
    const c = d.conditions;
    if ((c.loss ?? 0) > 0 && rng.chance(c.loss ?? 0)) {
      stats.lost++;
      return;
    }
    const now = options.now();
    const release = afterSpike(c, now);
    if (release > now) stats.held++;
    const arrival = (): number => release + (c.latencyMs ?? 0) + ((c.jitterMs ?? 0) > 0 ? rng.next() * (c.jitterMs ?? 0) : 0);
    // A copy: the sender may reuse its buffer, and a receiver must never see later writes.
    enqueue(d, arrival(), bytes.slice());
    if ((c.duplicate ?? 0) > 0 && rng.chance(c.duplicate ?? 0)) {
      stats.duplicated++;
      enqueue(d, arrival(), bytes.slice());
    }
  };

  const receiveFrom = (d: Direction): readonly Uint8Array[] => {
    const now = options.now();
    let n = 0;
    while (n < d.queue.length && d.queue[n]!.at <= now) n++;
    if (n === 0) return NONE;
    stats.delivered += n;
    return d.queue.splice(0, n).map((q) => q.bytes);
  };

  return {
    endpoint(self, peer) {
      let link = endpoints.get(key(self, peer));
      if (link === undefined) {
        const out = direction(self, peer);
        const back = direction(peer, self);
        link = { send: (datagram) => sendOn(out, datagram), receive: () => receiveFrom(back) };
        endpoints.set(key(self, peer), link);
      }
      return link;
    },
    setConditions(from, to, conditions) {
      direction(from, to).conditions = conditions;
    },
    cut(a, b) {
      direction(a, b).cut = true;
      direction(b, a).cut = true;
    },
    heal(a, b) {
      direction(a, b).cut = false;
      direction(b, a).cut = false;
    },
    isolate(endpoint) {
      isolated.add(endpoint);
    },
    inject(from, to, datagram) {
      stats.injected++;
      enqueue(direction(from, to), options.now(), datagram.slice());
    },
    stats,
  };
}
