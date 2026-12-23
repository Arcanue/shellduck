/**
 * The sync-test (report 05 §4.6, after GGRS's SyncTestSession): a session with no network that puts
 * **every frame through a forced rollback**. After each step it loads the state from `distance`
 * frames back, re-simulates with the very same inputs and compares the hash of every re-simulated
 * frame with the first run. A simulation that reads a clock, `Math.random`, a module-level variable
 * or anything `save` forgot gives a different hash, and the test names the frame.
 *
 * Run it in a game's own tests on recorded or bot inputs: it goes through the same timeline (snapshot
 * ring, load, re-simulation, event delivery) as a LAN match, without the network.
 */

import { createTimeline } from './timeline.js';
import type { EffectPolicy, RollbackSim } from './types.js';

/** What a sync-test found wrong. */
export interface SyncTestProblem {
  /** The frame whose re-simulation differed (for 'save-load': the frame about to be simulated). */
  readonly frame: number;
  readonly kind:
    /** Re-simulating the frame with the same inputs gave another state. */
    | 'desync'
    /** `load(save())` changed the hash: `save` or `load` loses part of the state. */
    | 'save-load'
    /** Re-simulating the frame with the same inputs produced other events. */
    | 'events';
  readonly detail: string;
}

/** Options for `createSyncTest`. */
export interface SyncTestOptions<I, E, Snap> {
  readonly sim: RollbackSim<I, E, Snap>;
  /** Frames rolled back after every step (GGRS's check distance; default 2, at least 1). */
  readonly distance?: number;
  /** Also check before every step that `load(save())` leaves the hash unchanged (default true). */
  readonly checkSaveLoad?: boolean;
  /** Names an event, so the events of a re-simulated frame can be compared with the first run's. */
  readonly eventKey?: (event: E) => string;
  /** Receives events exactly as a network session would deliver them. */
  readonly effects?: EffectPolicy<E>;
  /** Stop recording after this many problems (default 20: after the first desync most frames differ). */
  readonly maxProblems?: number;
}

/** A running sync-test. */
export interface SyncTestSession<I> {
  /** Steps one frame with one input per player, then rolls back and compares. Returns the problems this frame added. */
  advance(inputs: readonly I[]): readonly SyncTestProblem[];
  /** Delivers the events of the frames still inside the rollback window (call once at the end of a run). */
  finish(): void;
  readonly frame: number;
  /** Every problem so far, oldest first. */
  readonly problems: readonly SyncTestProblem[];
  /** True while no problem was found. */
  readonly ok: boolean;
}

const hex = (h: number | undefined): string => (h === undefined ? 'none' : `0x${(h >>> 0).toString(16).padStart(8, '0')}`);

/** Starts a sync-test on `sim`, whose current state is frame 0. */
export function createSyncTest<I, E = never, Snap = unknown>(options: SyncTestOptions<I, E, Snap>): SyncTestSession<I> {
  const distance = options.distance ?? 2;
  if (!(Number.isInteger(distance) && distance >= 1)) throw new RangeError(`distance must be an integer ≥ 1, got ${distance}`);
  const maxProblems = options.maxProblems ?? 20;
  const inner = options.sim;
  const eventKey = options.eventKey;
  const problems: SyncTestProblem[] = [];
  /** Event keys of each frame's first simulation, until the frame leaves the window. */
  const firstEvents = new Map<number, string>();
  const reported = new Set<string>();

  const report = (problem: SyncTestProblem): void => {
    const id = `${problem.kind}/${problem.frame}`;
    if (reported.has(id) || problems.length >= maxProblems) return;
    reported.add(id);
    problems.push(problem);
  };

  const sim: RollbackSim<I, E, Snap> = {
    step(inputs, frame) {
      const events = inner.step(inputs, frame);
      if (eventKey !== undefined) {
        const keys = (events ?? []).map(eventKey).join('\n');
        const first = firstEvents.get(frame);
        if (first === undefined) firstEvents.set(frame, keys);
        else if (first !== keys) report({ frame, kind: 'events', detail: `first run: [${first.replaceAll('\n', ', ')}], re-simulation: [${keys.replaceAll('\n', ', ')}]` });
      }
      return events;
    },
    save: () => inner.save(),
    load: (snapshot) => inner.load(snapshot),
    hash: () => inner.hash(),
  };

  const timeline = createTimeline<I, E, Snap>({ sim, window: distance + 1, hashEvery: 1, effects: options.effects });
  const ring: (readonly I[])[] = new Array<readonly I[]>(timeline.capacity).fill([]);
  const expected = new Array<number | undefined>(distance + 1);

  return {
    advance(inputs) {
      const before = problems.length;
      const frame = timeline.frame;
      if (options.checkSaveLoad !== false) {
        const h0 = inner.hash() >>> 0;
        inner.load(inner.save());
        const h1 = inner.hash() >>> 0;
        if (h0 !== h1) report({ frame, kind: 'save-load', detail: `hash ${hex(h0)} became ${hex(h1)} after load(save())` });
      }
      ring[frame % ring.length] = inputs.slice();
      timeline.step(inputs);

      // Roll back `distance` frames (fewer at the start) and compare every state on the way forward.
      const to = Math.max(0, timeline.frame - distance);
      for (let f = to + 1; f <= timeline.frame; f++) expected[f - to] = timeline.hashAt(f);
      const end = timeline.frame;
      timeline.rollback(to, (f) => ring[f % ring.length]!);
      for (let f = to + 1; f <= end; f++) {
        const want = expected[f - to];
        const got = timeline.hashAt(f);
        if (want !== got) {
          report({ frame: f - 1, kind: 'desync', detail: `first run ${hex(want)}, re-simulation from frame ${to} ${hex(got)}` });
          break;
        }
      }
      timeline.settle(to - 1, (f) => firstEvents.delete(f));
      return problems.slice(before);
    },
    finish() {
      timeline.settle(timeline.frame - 1, (f) => firstEvents.delete(f));
    },
    get frame() {
      return timeline.frame;
    },
    problems,
    get ok() {
      return problems.length === 0;
    },
  };
}
