/**
 * The timeline: a simulation plus a ring of its recent snapshots. It steps, rolls back,
 * re-simulates and decides when each event a step produced leaves the session (types.ts
 * `EffectPolicy`). The network session and the sync-test both run their simulation through it, so
 * the code a sync-test exercises is the code a LAN match runs.
 *
 * Slots: `slot[f]` holds the state at the **start** of frame f (after f steps), its hash on
 * checksum frames, and the events frame f produced the last time it was simulated. The live state
 * always equals `slot[frame]`. A frame is *settled* once it will never be simulated again; settling
 * delivers its confirmed events and frees its slot. The ring holds frames `settled + 1 … frame`.
 */

import type { EffectPolicy, RollbackSim } from './types.js';

/** Counters the timeline keeps for its owner. */
export interface TimelineStats {
  rollbacks: number;
  resimulatedFrames: number;
  maxRollbackFrames: number;
  ghostEffects: number;
}

/** A simulation with rollback. */
export interface Timeline<I> {
  /** Frames simulated: the number of the next frame. */
  readonly frame: number;
  /** The last settled frame (-1: none). */
  readonly settled: number;
  /** Snapshots the ring can hold. */
  readonly capacity: number;
  /** Simulates frame `frame` with `inputs` and saves the state that follows. */
  step(inputs: readonly I[]): void;
  /**
   * Loads the state at the start of frame `to` and re-simulates up to where the timeline was, asking
   * `inputsFor(f)` for each frame's inputs. Returns the frames re-simulated. `to` must lie in
   * `settled + 1 … frame`.
   */
  rollback(to: number, inputsFor: (frame: number) => readonly I[]): number;
  /** Settles every frame up to `through` (clamped to `frame - 1`), calling `onSettle` for each in order. */
  settle(through: number, onSettle?: (frame: number, hashAfter: number | undefined) => void): void;
  /** Hash of the state at the start of `frame`, when that frame is in the ring and is a checksum frame. */
  hashAt(frame: number): number | undefined;
  readonly stats: Readonly<TimelineStats>;
}

/** Options for `createTimeline`. */
export interface TimelineOptions<I, E, Snap> {
  readonly sim: RollbackSim<I, E, Snap>;
  /** Frames that may be simulated beyond the last settled one (the ring holds two more snapshots). */
  readonly window: number;
  /** Hash the state at the start of every frame divisible by this (1: every frame). */
  readonly hashEvery: number;
  readonly effects?: EffectPolicy<E> | undefined;
}

const NO_EVENTS: readonly never[] = Object.freeze([]);

/** Wraps `sim`, whose current state becomes frame 0. */
export function createTimeline<I, E, Snap>(options: TimelineOptions<I, E, Snap>): Timeline<I> {
  const { sim, hashEvery } = options;
  const effects = options.effects;
  const immediateKey = effects?.immediateKey?.bind(effects);
  if (!(Number.isInteger(options.window) && options.window >= 1)) throw new RangeError(`window must be an integer ≥ 1, got ${options.window}`);
  if (!(Number.isInteger(hashEvery) && hashEvery >= 1)) throw new RangeError(`hashEvery must be an integer ≥ 1, got ${hashEvery}`);
  const capacity = options.window + 2;
  const states = new Array<Snap | undefined>(capacity).fill(undefined);
  const hashes = new Array<number | undefined>(capacity).fill(undefined);
  const events = new Array<readonly E[]>(capacity).fill(NO_EVENTS);
  /** Keys of the immediate events already delivered, per unsettled frame. */
  const delivered = new Map<number, Set<string>>();
  const stats: TimelineStats = { rollbacks: 0, resimulatedFrames: 0, maxRollbackFrames: 0, ghostEffects: 0 };
  let frame = 0;
  let settled = -1;

  const save = (f: number): void => {
    const i = f % capacity;
    states[i] = sim.save();
    hashes[i] = f % hashEvery === 0 ? sim.hash() >>> 0 : undefined;
  };

  /** The key of the n-th event with `key` in one frame. */
  const nth = (key: string, n: number): string => (n === 0 ? key : `${key}#${n}`);

  /** Delivers the immediate events of frame `f` that were not delivered by an earlier simulation of it. */
  const deliverImmediate = (f: number, list: readonly E[]): void => {
    if (effects === undefined || immediateKey === undefined || list.length === 0) return;
    let seen = delivered.get(f);
    let counts: Map<string, number> | undefined;
    for (const event of list) {
      const key = immediateKey(event);
      if (key === null) continue;
      const n = counts?.get(key) ?? 0;
      (counts ??= new Map()).set(key, n + 1);
      const id = nth(key, n);
      if (seen?.has(id) === true) continue;
      if (seen === undefined) {
        seen = new Set();
        delivered.set(f, seen);
      }
      seen.add(id);
      effects.deliver(event, f, false);
    }
  };

  const run = (inputs: readonly I[]): void => {
    const list = sim.step(inputs, frame) ?? NO_EVENTS;
    events[frame % capacity] = list;
    deliverImmediate(frame, list);
    frame++;
    save(frame);
  };

  save(0);

  return {
    get frame() {
      return frame;
    },
    get settled() {
      return settled;
    },
    capacity,
    step(inputs) {
      if (frame - settled > options.window) throw new RangeError(`cannot simulate frame ${frame}: ${options.window} frames are already unsettled`);
      run(inputs);
    },
    rollback(to, inputsFor) {
      if (!(Number.isInteger(to) && to > settled && to <= frame)) throw new RangeError(`cannot roll back to frame ${to}: the ring holds ${settled + 1}..${frame}`);
      const end = frame;
      const depth = end - to;
      if (depth === 0) return 0;
      sim.load(states[to % capacity] as Snap);
      frame = to;
      while (frame < end) run(inputsFor(frame));
      stats.rollbacks++;
      stats.resimulatedFrames += depth;
      if (depth > stats.maxRollbackFrames) stats.maxRollbackFrames = depth;
      return depth;
    },
    settle(through, onSettle) {
      const last = Math.min(through, frame - 1);
      while (settled < last) {
        const f = settled + 1;
        const list = events[f % capacity]!;
        const seen = delivered.get(f);
        let immediate = 0;
        if (effects !== undefined) {
          for (const event of list) {
            if (immediateKey !== undefined && immediateKey(event) !== null) immediate++;
            else effects.deliver(event, f, true);
          }
        }
        if (seen !== undefined) {
          // Everything in the final list was delivered when it was simulated; what is left over in
          // `seen` was delivered on a prediction that did not hold.
          stats.ghostEffects += seen.size - immediate;
          delivered.delete(f);
        }
        events[f % capacity] = NO_EVENTS;
        settled = f;
        onSettle?.(f, hashes[(f + 1) % capacity]);
      }
    },
    hashAt(f) {
      return f > settled && f <= frame ? hashes[f % capacity] : undefined;
    },
    stats,
  };
}
