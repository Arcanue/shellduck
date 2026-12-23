/**
 * The acceptance runs of the rollback core: two, three and four peers with a different latency on
 * every link, 10% loss, jitter and 90 ms stalls, for 10,000 frames, over several seeds. Every peer
 * must confirm the same inputs and the same state hash for **every** frame, the hashes must be what
 * a straight run of those inputs gives, the bounds of `index.ts` must hold, and every event of the
 * confirmed timeline must have been delivered exactly once.
 */

import { describe, expect, it } from 'vitest';
import { compareSwarm } from './harness.js';
import type { LinkConditions } from './sim-link.js';
import { ROLLBACK_DEFAULTS } from './types.js';
import { bumperSwarm, heldInputs, syncProblems, SIM_SEED, type BumperSwarm } from './testing/scripts.js';
import { bumperEventKey, createBumpers, type BumperEvent } from './testing/toy-sims.js';

const FRAMES = 10_000;
const P = ROLLBACK_DEFAULTS.maxPrediction;

/** A different path for every pair and direction: 3 to 27 ms, 10% loss, a 90 ms stall every 1.5 to 2.1 s. */
function rough(from: number, to: number): LinkConditions {
  return {
    latencyMs: [3, 11, 19, 27][(from + 2 * to) % 4]!,
    jitterMs: 4,
    loss: 0.1,
    spike: { everyMs: 1500 + 100 * (from + to), forMs: 90, offsetMs: 200 * from + 70 * to },
  };
}

function soak(players: number, seed: number): BumperSwarm {
  const swarm = bumperSwarm(players, { seed, input: heldInputs(seed), conditions: rough });
  // 10,000 frames are 167 s; stalls and waits may stretch that, but not to double.
  expect(swarm.runUntilConfirmed(FRAMES, 340_000)).toBe(true);
  return swarm;
}

/** Every event of a straight run of the inputs a peer confirmed, as `frame:key`, cues and the rest apart. */
function referenceEvents(swarm: BumperSwarm, frames: number): { cues: string[]; others: string[] } {
  const sim = createBumpers(swarm.players, SIM_SEED);
  const cues: string[] = [];
  const others: string[] = [];
  const inputs = swarm.peers[0]!.confirmedInputs;
  for (let frame = 0; frame < frames; frame++) {
    for (const event of (sim.step(inputs[frame]!, frame) ?? []) as readonly BumperEvent[]) (event.type === 'cue' ? cues : others).push(`${frame}:${bumperEventKey(event)}`);
  }
  return { cues, others };
}

function checkSoak(swarm: BumperSwarm): void {
  // 1. In sync: equal inputs and equal hashes on every confirmed frame, equal to a straight run.
  expect(syncProblems(swarm)).toEqual([]);
  const report = compareSwarm(swarm);
  expect(report.framesCompared).toBeGreaterThanOrEqual(FRAMES);
  expect(report.hashesCompared).toBeGreaterThanOrEqual(FRAMES);

  const reference = referenceEvents(swarm, FRAMES);
  expect(reference.cues.length).toBeGreaterThan(1500);
  expect(reference.others.filter((e) => e.includes(':score:')).length).toBeGreaterThan(100);
  expect(reference.others.filter((e) => e.includes(':result:'))).toHaveLength(1);
  // A key names one event of a frame, so "heard twice" below can only mean delivered twice.
  expect(new Set(reference.cues).size).toBe(reference.cues.length);

  for (const peer of swarm.peers) {
    const stats = peer.session.stats;
    // 3. The bounds.
    expect(stats.maxPredictedFrames).toBeLessThanOrEqual(P);
    expect(stats.maxRollbackFrames).toBeLessThanOrEqual(P);
    expect(stats.maxStepsPerTick).toBeLessThanOrEqual(P + 1);
    // The network really was rough, and the session really did roll back.
    expect(stats.rollbacks).toBeGreaterThan(40);
    expect(stats.maxRollbackFrames).toBeGreaterThanOrEqual(3);
    expect(stats.malformed).toBe(0);
    expect(stats.desyncs).toBe(0);
    // With a hash on every frame a datagram only carries the newest, so a lost one skips a frame's
    // comparison (at the default of one hash a second each is repeated in 60 datagrams).
    expect(stats.checksumsCompared).toBeGreaterThan(FRAMES * 0.6);
    expect(peer.events.filter((e) => e.type !== 'input-delay')).toEqual([]);
    expect(peer.session.status).not.toBe('dropped');

    // 5. Side effects, for the frames this peer confirmed up to the reference's end.
    const confirmed = peer.effects.filter((e) => e.confirmed && e.frame < FRAMES).map((e) => `${e.frame}:${bumperEventKey(e.event)}`);
    expect(confirmed).toEqual(reference.others);
    const heard = peer.effects.filter((e) => !e.confirmed && e.frame < FRAMES).map((e) => `${e.frame}:${bumperEventKey(e.event)}`);
    const heardCount = new Map<string, number>();
    for (const cue of heard) heardCount.set(cue, (heardCount.get(cue) ?? 0) + 1);
    // No (frame, cue) was ever heard twice, however often its frame was re-simulated …
    expect([...heardCount.values()].every((n) => n === 1)).toBe(true);
    // … and every cue of the confirmed timeline was heard.
    const missing = reference.cues.filter((cue) => !heardCount.has(cue));
    expect(missing).toEqual([]);
    // What else was heard is the price of predicting: counted, and a small share.
    const ghosts = heard.length - reference.cues.length;
    expect(ghosts).toBeGreaterThanOrEqual(0);
    expect(ghosts).toBe(stats.ghostEffects);
    expect(ghosts).toBeLessThan(reference.cues.length * 0.05);
  }
}

describe('rollback soak: 10,000 frames, 10% loss, 90 ms stalls, a different latency per link', () => {
  for (const players of [2, 3, 4]) {
    for (const seed of [1, 2, 3]) {
      it(`${players} peers stay in sync (seed ${seed})`, () => {
        checkSoak(soak(players, seed));
      });
    }
  }

  it('is the same run every time: the harness and the session are deterministic', () => {
    const summary = (swarm: BumperSwarm): unknown => swarm.peers.map((p) => [p.session.frame, p.session.stats.rollbacks, p.session.stats.resimulatedFrames, p.hashes.get(2000)]);
    const run = (): BumperSwarm => {
      const swarm = bumperSwarm(3, { seed: 5, input: heldInputs(5), conditions: rough });
      swarm.runUntilConfirmed(2000, 80_000);
      return swarm;
    };
    expect(summary(run())).toEqual(summary(run()));
  });

  it('holds with no input delay at all, where every remote input is late', () => {
    const swarm = bumperSwarm(2, { seed: 9, input: heldInputs(9), conditions: rough, config: { inputDelay: { min: 0, max: 0 } } });
    expect(swarm.runUntilConfirmed(3000, 120_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    for (const peer of swarm.peers) {
      expect(peer.session.stats.maxRollbackFrames).toBeLessThanOrEqual(P);
      expect(peer.session.stats.maxStepsPerTick).toBeLessThanOrEqual(P + 1);
    }
  });

  it('holds at 30 Hz with drifting clocks and staggered starts', () => {
    const swarm = bumperSwarm(4, {
      seed: 4,
      input: heldInputs(4),
      conditions: rough,
      config: { simHz: 30 },
      tickMs: (player) => (1000 / 30) * (1 + (player - 1.5) * 0.004),
      startMs: (player) => player * 130,
    });
    expect(swarm.runUntilConfirmed(3000, 240_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    const frames = swarm.peers.map((p) => p.session.frame);
    expect(Math.max(...frames) - Math.min(...frames)).toBeLessThanOrEqual(4);
    expect(swarm.peers.reduce((n, p) => n + p.session.stats.syncWaitTicks, 0)).toBeGreaterThan(10);
  });
});
