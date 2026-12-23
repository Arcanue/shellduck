import { describe, expect, it } from 'vitest';

import { createRng, type JsonValue } from '../../engine/contracts/index.js';
import { wakeBot } from './bot.js';
import { IN_PAUSE, type WakeInput } from './module-input.js';
import { SNAPSHOT_BYTES, deserializeWake, hashWake, restoreWake, serializeWake, snapshotWake } from './module-save.js';
import { PHASE_COUNTDOWN, PHASE_MATCH_END, PHASE_RACE, PHASE_ROUND_END, PHASE_SETUP, cue, drainWake, initWake, type WakeState } from './module-state.js';
import { stepWake } from './module-step.js';
import { place, raceOf, run, seatsOf, tick, wakeOpts } from './testing.js';
import { RIGHT } from './arena.js';

/** A match of one person (steered by a bot here, so it lasts) against computer riders. */
function soloMatch(seed: number, options: Record<string, string | number | boolean> = {}): WakeState {
  return initWake(seed, wakeOpts(seatsOf(1, 1), { setup: false, riders: 4, rounds: 2, ...options }));
}

/** Steps `s` once with every seat bot-steered from `rng` (a stand-in for the host's seat bots). */
function botStep(s: WakeState, rng: ReturnType<typeof createRng>, extra: WakeInput = 0): void {
  const inputs = [];
  for (let seat = 0; seat < s.seats; seat++) inputs.push({ player: seat, input: wakeBot(s, seat, 'normal', rng) | (seat === 0 ? extra : 0) });
  stepWake(s, inputs);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe('snapshot, restore and hash', () => {
  it('a snapshot is always SNAPSHOT_BYTES long and far below the 64 KiB cap', () => {
    expect(SNAPSHOT_BYTES).toBe(5952);
    expect(SNAPSHOT_BYTES).toBeLessThan(64 * 1024);
    expect(snapshotWake(soloMatch(1))).toHaveLength(SNAPSHOT_BYTES);
    expect(snapshotWake(initWake(1, wakeOpts(seatsOf(1, 1))))).toHaveLength(SNAPSHOT_BYTES);
  });

  it('restores the identical state at every point of a whole match, events included', () => {
    const s = soloMatch(42);
    const rng = createRng(7);
    const phases = new Set<number>();
    let checked = 0;
    for (let step = 0; step < 20_000 && s.phase !== PHASE_MATCH_END; step++) {
      botStep(s, rng);
      phases.add(s.phase);
      // Before draining: a rollback snapshot is taken with the step's events still inside.
      if (step % 37 === 0 || s.evN > 0) {
        const bytes = snapshotWake(s);
        const back = restoreWake(bytes);
        expect(same(snapshotWake(back), bytes)).toBe(true);
        expect(hashWake(back)).toBe(hashWake(s));
        expect(drainWake(back)).toEqual(drainWake(restoreWake(bytes)));
        checked++;
      }
      drainWake(s);
    }
    expect(s.phase).toBe(PHASE_MATCH_END);
    expect([...phases].sort()).toEqual([PHASE_COUNTDOWN, PHASE_RACE, PHASE_ROUND_END, PHASE_MATCH_END]);
    expect(checked).toBeGreaterThan(100);
  });

  it('a restored state plays on exactly like the original', () => {
    const a = soloMatch(9);
    const rngA = createRng(3);
    for (let k = 0; k < 500; k++) {
      botStep(a, rngA);
      drainWake(a);
    }
    const b = restoreWake(snapshotWake(a));
    const rngB = createRng(rngA.snapshot());
    for (let k = 0; k < 1500; k++) {
      botStep(a, rngA);
      botStep(b, rngB);
      expect(drainWake(b)).toEqual(drainWake(a));
      if (k % 50 === 0) expect(hashWake(b)).toBe(hashWake(a));
    }
    expect(same(snapshotWake(a), snapshotWake(b))).toBe(true);
  });

  it('is canonical: drained events leave no trace, and equal states have equal bytes', () => {
    const a = raceOf(2);
    const b = raceOf(2);
    cue(a, 3, 10);
    cue(a, 4);
    drainWake(a);
    expect(same(snapshotWake(a), snapshotWake(b))).toBe(true);
    expect(hashWake(a)).toBe(hashWake(b));
    cue(a, 3, 10);
    expect(hashWake(a)).not.toBe(hashWake(b));
  });

  it('the hash follows everything the rules read', () => {
    const base = raceOf(2);
    const h = hashWake(base);
    const edits: ((s: WakeState) => void)[] = [
      (s) => void (s.r[0]!.x += 1),
      (s) => void (s.r[1]!.dir = (s.r[1]!.dir + 1) & 3),
      (s) => void (s.r[0]!.progress -= 1),
      (s) => void (s.r[0]!.fuel -= 1),
      (s) => void (s.r[0]!.prev = 1),
      (s) => void (s.r[1]!.q0 = 2),
      (s) => void (s.owner[100] = 1),
      (s) => void (s.rng[2] = (s.rng[2]! + 1) >>> 0),
      (s) => void (s.roundStep += 1),
      (s) => void (s.rings = 1),
      (s) => void (s.paused = true),
      (s) => void (s.target = 5),
      (s) => void (s.r[1]!.points = 1),
      (s) => void (s.t += 1),
    ];
    for (const edit of edits) {
      const s = raceOf(2);
      edit(s);
      expect(hashWake(s), edit.toString()).not.toBe(h);
    }
    expect(hashWake(raceOf(2))).toBe(h);
    // A different seed is a different match.
    expect(hashWake(raceOf(2, {}, 2))).not.toBe(h);
  });

  it('refuses malformed bytes with a RangeError', () => {
    const good = snapshotWake(soloMatch(5));
    expect(() => restoreWake(good.subarray(0, good.length - 1))).toThrow(RangeError);
    expect(() => restoreWake(new Uint8Array(0))).toThrow(RangeError);
    expect(() => restoreWake(new Uint8Array(SNAPSHOT_BYTES))).toThrow(RangeError);
    expect(() => restoreWake('nope' as unknown as Uint8Array)).toThrow(RangeError);
    const breaks: readonly (readonly [number, number, string])[] = [
      [0, 9, 'version'],
      [1, 3, 'mode'],
      [2, 0, 'seats'],
      [2, 5, 'seats'],
      [3, 1, 'riders'],
      [3, 5, 'riders'],
      [4, 3, 'level'],
      [5, 6, 'pond'],
      [6, 4, 'target'],
      [7, 5, 'phase'],
      [8, 2, 'pause'],
      [9, 5, 'cursor'],
      [10, 5, 'winner'],
      [12, 5, 'arena'],
      [13, 9, 'rings'],
      [14, 4, 'tour'],
      [15, 16, 'achievements'],
      [20, 1, 'reeds'],
      [39, 1, 'round step'],
      [60, 56, 'rider place'],
      [61, 32, 'rider place'],
      [64, 4, 'rider heading'],
      [65, 16, 'rider flags'],
      [66, 5, 'rider wipeout'],
      [70, 3, 'rider heading'],
      [71, 121, 'rider boost'],
      [72, 31, 'rider boost'],
      [73, 3, 'rider boost'],
      [74, 3, 'rider'],
      [75, 4, 'rider'],
      [80, 0x30, 'rider keys'],
      [81, 16, 'rider keys'],
      [60 + 2 * 32 + 20, 1, 'rider keys'],
      [82, 1, 'rider padding'],
      [91, 1, 'rider motion'],
    ];
    for (const [at, value, what] of breaks) {
      const bytes = good.slice();
      bytes[at] = value;
      expect(() => restoreWake(bytes), `byte ${at} = ${value}`).toThrow(new RegExp(`bad ${what}`));
    }
    // Events past the cap, wakes of riders that do not exist, wakes from the future, stamps on open water.
    const events = good.slice();
    events[60 + 4 * 32] = 33;
    expect(() => restoreWake(events)).toThrow(/bad event count/);
    const owner = good.slice();
    owner[60 + 4 * 32 + 4 + 32 * 12 + 10] = 5;
    expect(() => restoreWake(owner)).toThrow(/bad wake owner/);
    const future = good.slice();
    future[60 + 4 * 32 + 4 + 32 * 12 + 10] = 1;
    future[60 + 4 * 32 + 4 + 32 * 12 + 1792 + 20] = 200;
    expect(() => restoreWake(future)).toThrow(/bad wake clock/);
    const stamp = good.slice();
    stamp[60 + 4 * 32 + 4 + 32 * 12 + 1792 + 20] = 1;
    expect(() => restoreWake(stamp)).toThrow(/bad wake clock/);
  });

  it('survives any corruption: bytes are refused with a RangeError or give a state that plays on', () => {
    const s = soloMatch(11);
    const rng = createRng(1);
    for (let k = 0; k < 700; k++) {
      botStep(s, rng);
      drainWake(s);
    }
    const good = snapshotWake(s);
    const chaos = createRng(0xbad);
    let accepted = 0;
    for (let trial = 0; trial < 3000; trial++) {
      const bytes = good.slice();
      const flips = 1 + chaos.int(3);
      // Mostly the header and the riders, where every byte means something.
      for (let f = 0; f < flips; f++) bytes[chaos.int(4) === 0 ? chaos.int(bytes.length) : chaos.int(60 + 4 * 32 + 40)] = chaos.int(256);
      let state: WakeState;
      try {
        state = restoreWake(bytes);
      } catch (error) {
        expect(error).toBeInstanceOf(RangeError);
        continue;
      }
      accepted++;
      const r = createRng(trial);
      for (let k = 0; k < 12; k++) {
        botStep(state, r);
        drainWake(state);
      }
      expect(same(snapshotWake(restoreWake(snapshotWake(state))), snapshotWake(state))).toBe(true);
    }
    expect(accepted).toBeGreaterThan(100);
  });
});

describe('saving for the Continue shelf', () => {
  it('saves a local match under way, and nothing else', () => {
    expect(serializeWake(initWake(1, wakeOpts(seatsOf(1, 1))))).toBeNull();
    expect(serializeWake(initWake(1, wakeOpts(seatsOf(2), {}, 'lan')))).toBeNull();
    expect(serializeWake(initWake(1, wakeOpts(seatsOf(0, 2), {}, 'attract')))).toBeNull();
    const s = soloMatch(3);
    expect(serializeWake(s)).not.toBeNull();
    const done = soloMatch(3);
    const rng = createRng(1);
    for (let k = 0; k < 30_000 && done.phase !== PHASE_MATCH_END; k++) {
      botStep(done, rng);
      drainWake(done);
    }
    expect(done.phase).toBe(PHASE_MATCH_END);
    expect(serializeWake(done)).toBeNull();
  });

  it('pause, save and restore give back the identical match, which resumes unpaused', () => {
    const s = soloMatch(21);
    const rng = createRng(5);
    for (let k = 0; k < 420; k++) {
      botStep(s, rng);
      drainWake(s);
    }
    expect(s.phase).toBe(PHASE_RACE);
    const before = snapshotWake(s);
    // Pause (the pause cue is pending), save through JSON as the shelf does, restore.
    tick(s, [IN_PAUSE]);
    expect(s.paused).toBe(true);
    stepWake(s, [{ player: 0, input: 0 }]);
    const saved = JSON.parse(JSON.stringify(serializeWake(s))) as JsonValue;
    const back = deserializeWake(saved);
    expect(back.paused).toBe(false);
    expect(back.evN).toBe(0);
    // Identical to the match as it was when the pause key came, byte for byte.
    expect(same(snapshotWake(back), before)).toBe(true);
    // And it plays on like a match that was never saved.
    const never = restoreWake(before);
    const rngA = createRng(99);
    const rngB = createRng(99);
    for (let k = 0; k < 600; k++) {
      botStep(back, rngA);
      botStep(never, rngB);
      expect(drainWake(back)).toEqual(drainWake(never));
    }
    expect(hashWake(back)).toBe(hashWake(never));
  });

  it('refuses saves that are not its own', () => {
    const save = serializeWake(soloMatch(3)) as { abi: string; state: string };
    expect(() => deserializeWake(null)).toThrow(RangeError);
    expect(() => deserializeWake([])).toThrow(RangeError);
    expect(() => deserializeWake('x')).toThrow(RangeError);
    expect(() => deserializeWake({ ...save, abi: 'wake-riders/0' })).toThrow(/another version/);
    expect(() => deserializeWake({ abi: save.abi })).toThrow(RangeError);
    expect(() => deserializeWake({ ...save, state: save.state.slice(2) })).toThrow(RangeError);
    expect(() => deserializeWake({ ...save, state: `zz${save.state.slice(2)}` })).toThrow(RangeError);
    expect(() => deserializeWake({ ...save, state: `09${save.state.slice(2)}` })).toThrow(/bad version/);
    // A LAN match's bytes are no save either.
    const lan = initWake(1, wakeOpts(seatsOf(2), {}, 'lan'));
    const hex = Array.from(snapshotWake(lan), (b) => b.toString(16).padStart(2, '0')).join('');
    expect(() => deserializeWake({ abi: save.abi, state: hex })).toThrow(/not a local match/);
    expect(deserializeWake(save).phase).not.toBe(PHASE_SETUP);
  });

  it('a save taken in every part of a round resumes there', () => {
    const s = raceOf(1, { riders: 2 });
    place(s, 0, 10, 10, RIGHT);
    run(s, 3);
    for (let guard = 0; guard < 4000 && s.round < 2; guard++) {
      const save = serializeWake(s);
      if (save === null) break;
      const back = deserializeWake(save);
      expect(back.phase).toBe(s.phase);
      expect(back.round).toBe(s.round);
      expect(back.t).toBe(s.t);
      run(s, 1);
    }
    expect(s.round).toBe(2);
  });
});
