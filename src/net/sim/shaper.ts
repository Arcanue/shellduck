/**
 * The heart of NetSim: for each datagram sent over one direction of a link, decide whether it is
 * lost, when each copy arrives, and whether a byte is damaged.
 *
 * Everything is decided from a seeded generator and the send time, never from a wall clock, so a
 * test that sends the same datagrams at the same simulated times gets the same fate for each, on
 * every machine and runtime. Each datagram consumes exactly DRAWS_PER_DATAGRAM random numbers
 * whatever happens to it, and the stall timetable has a generator of its own; so changing one knob
 * (say the loss rate) changes only what that knob governs and leaves every other decision of the
 * run as it was.
 *
 * How a datagram's arrival time is built:
 *
 *   send time
 *   + wait until the end of a stall, if one is in progress      (spikes, scripted stalls)
 *   + latency ± jitter                                          (never below zero)
 *   + reorderDelayMs, if this datagram is one that is held back (reorder)
 *
 * A duplicated datagram gets a second arrival with its own jitter and hold-back draw.
 */

import { createRng, hash32 } from '../../engine/contracts/rng.js';
import type { Rng } from '../../engine/contracts/rng.js';
import { resolveConditions } from './conditions.js';
import type { LinkConditions, ResolvedConditions } from './conditions.js';

/** Random numbers each datagram consumes: loss, duplicate, then jitter, hold-back, damage, damage position for each of two copies. */
export const DRAWS_PER_DATAGRAM = 10;

/** One arrival of a datagram. */
export interface Arrival {
  /** When it arrives, on the simulation's clock. */
  readonly at: number;
  /** When set: the byte at `index` (modulo the datagram's length) is XORed with `mask` on the way. */
  readonly damage: { readonly index: number; readonly mask: number } | undefined;
}

/** What a link did, since it was made. */
export interface LinkStats {
  /** Datagrams handed to the link. */
  sent: number;
  /** Datagrams lost to the loss rate. */
  lost: number;
  /** Datagrams lost to a scripted outage or a cut link. */
  blocked: number;
  /** Arrivals planned (a duplicated datagram counts twice). */
  delivered: number;
  /** Datagrams that arrived twice. */
  duplicated: number;
  /** Arrivals held back to be overtaken. */
  reordered: number;
  /** Datagrams that waited for a stall to end. */
  stalled: number;
  /** Arrivals with a damaged byte. */
  corrupted: number;
}

/** A fresh, zeroed LinkStats. */
export function zeroLinkStats(): LinkStats {
  return { sent: 0, lost: 0, blocked: 0, delivered: 0, duplicated: 0, reordered: 0, stalled: 0, corrupted: 0 };
}

/** One direction of a simulated link. */
export class LinkShaper {
  private conditions: ResolvedConditions;
  private readonly packets: Rng;
  private readonly timetable: Rng;
  private readonly startMs: number;
  /** Start of the stall in progress, or of the next one. */
  private spikeAt: number;
  /** When true, nothing gets through (the link is cut). */
  cut = false;
  readonly stats: LinkStats = zeroLinkStats();

  /** `startMs` is the clock reading the link's scripted windows and first stall are counted from. */
  constructor(conditions: LinkConditions | undefined, seed: number, startMs: number) {
    this.conditions = resolveConditions(conditions);
    this.packets = createRng(seed >>> 0);
    this.timetable = createRng(hash32(`spikes|${seed >>> 0}`));
    this.startMs = startMs;
    this.spikeAt = startMs + (this.conditions.spikes?.firstAtMs ?? 0);
  }

  /** Replaces the conditions from now on. The random streams and the stall timetable carry on. */
  setConditions(conditions: LinkConditions | undefined, now: number): void {
    const hadSpikes = this.conditions.spikes !== undefined;
    this.conditions = resolveConditions(conditions);
    if (!hadSpikes && this.conditions.spikes !== undefined) this.spikeAt = now + this.conditions.spikes.firstAtMs;
  }

  /** The end of the stall in progress at `now`, or `now` when traffic flows. */
  private stallEnd(now: number): number {
    let until = now;
    const spikes = this.conditions.spikes;
    if (spikes !== undefined && spikes.durationMs > 0) {
      // Move the timetable forward past every stall that is over.
      while (now >= this.spikeAt + spikes.durationMs) this.spikeAt += spikes.everyMs + this.timetable.next() * spikes.everyJitterMs;
      if (now >= this.spikeAt) until = this.spikeAt + spikes.durationMs;
    }
    for (const w of this.conditions.stalls) {
      const from = this.startMs + w.atMs;
      if (now >= from && now < from + w.durationMs) until = Math.max(until, from + w.durationMs);
    }
    return until;
  }

  private inOutage(now: number): boolean {
    for (const w of this.conditions.outages) {
      const from = this.startMs + w.atMs;
      if (now >= from && now < from + w.durationMs) return true;
    }
    return false;
  }

  /** Decides the fate of one datagram sent at `now`: no arrival (lost), one, or two (duplicated). */
  plan(now: number): readonly Arrival[] {
    const c = this.conditions;
    const s = this.stats;
    // Always the same number of draws, in the same order, whatever the outcome.
    const draws: number[] = [];
    for (let i = 0; i < DRAWS_PER_DATAGRAM; i++) draws.push(this.packets.next());
    s.sent++;
    if (this.cut || this.inOutage(now)) {
      s.blocked++;
      return [];
    }
    if (draws[0]! < c.loss) {
      s.lost++;
      return [];
    }
    const copies = draws[1]! < c.duplicate ? 2 : 1;
    if (copies === 2) s.duplicated++;
    const release = this.stallEnd(now);
    if (release > now) s.stalled++;
    const arrivals: Arrival[] = [];
    for (let k = 0; k < copies; k++) {
      const base = 2 + k * 4;
      let delay = Math.max(0, c.latencyMs + (2 * draws[base]! - 1) * c.jitterMs);
      if (draws[base + 1]! < c.reorder) {
        delay += c.reorderDelayMs;
        s.reordered++;
      }
      let damage: Arrival['damage'];
      if (draws[base + 2]! < c.corrupt) {
        const position = draws[base + 3]!;
        damage = { index: Math.floor(position * 0x10000), mask: 1 << (Math.floor(position * 8 * 0x10000) % 8) };
        s.corrupted++;
      }
      arrivals.push({ at: release + delay, damage });
      s.delivered++;
    }
    return arrivals;
  }
}

/** A copy of `data` as it arrives: with one bit flipped when `arrival` says the datagram was damaged. */
export function applyDamage(data: Uint8Array, arrival: Arrival): Uint8Array {
  const out = data.slice();
  if (arrival.damage !== undefined && out.length > 0) out[arrival.damage.index % out.length]! ^= arrival.damage.mask;
  return out;
}
