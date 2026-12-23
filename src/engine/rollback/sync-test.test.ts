import { describe, expect, it } from 'vitest';
import { createRng } from '../contracts/index.js';
import { createSyncTest } from './sync-test.js';
import type { RollbackSim } from './types.js';
import { bumperEventKey, createBumpers, type BumperBug, type BumperEvent } from './testing/toy-sims.js';

/** Runs `frames` frames of bumpers with busy scripted inputs through a sync-test. */
function run(bug: BumperBug, frames: number, distance?: number, players = 2) {
  const rng = createRng(99);
  const test = createSyncTest<number, BumperEvent, Int32Array>({
    sim: createBumpers(players, 5, bug),
    eventKey: bumperEventKey,
    ...(distance !== undefined ? { distance } : {}),
  });
  for (let frame = 0; frame < frames; frame++) test.advance(Array.from({ length: players }, () => rng.int(32)));
  test.finish();
  return test;
}

describe('createSyncTest()', () => {
  it('passes a deterministic simulation, at several distances and player counts', () => {
    for (const distance of [1, 2, 7]) {
      const test = run('none', 600, distance);
      expect(test.problems).toEqual([]);
      expect(test.ok).toBe(true);
      expect(test.frame).toBe(600);
    }
    expect(run('none', 400, 2, 3).ok).toBe(true);
    expect(run('none', 400, 3, 4).ok).toBe(true);
  });

  it('really re-simulates every frame', () => {
    const sim = createBumpers(2, 5);
    const test = createSyncTest({ sim, distance: 3 });
    for (let frame = 0; frame < 100; frame++) test.advance([1, 2]);
    // One first run per frame plus up to three re-simulated frames after each: 1 + 2 + 3 + 97 × 3.
    expect(sim.stepsRun).toBe(100 + 1 + 2 + 98 * 3);
  });

  it('catches a counter kept outside the saved state', () => {
    const test = run('hidden-counter', 200);
    expect(test.ok).toBe(false);
    const first = test.problems[0]!;
    expect(first.kind).toBe('desync');
    expect(first.frame).toBeLessThan(14);
    expect(first.detail).toMatch(/first run 0x[0-9a-f]{8}, re-simulation from frame \d+ 0x[0-9a-f]{8}/);
  });

  it('catches Math.random in a step', () => {
    const test = run('math-random', 200);
    expect(test.ok).toBe(false);
    expect(test.problems[0]!.kind).toBe('desync');
    expect(test.problems[0]!.frame).toBeLessThan(40);
  });

  it('catches a save that forgets part of the state, naming save/load', () => {
    const test = run('unsaved-field', 200);
    expect(test.ok).toBe(false);
    expect(test.problems.map((p) => p.kind)).toContain('save-load');
    const first = test.problems.find((p) => p.kind === 'save-load')!;
    expect(first.detail).toMatch(/after load\(save\(\)\)/);
  });

  it('catches the same bug without the save/load check, as a desync', () => {
    const rng = createRng(99);
    const test = createSyncTest({ sim: createBumpers(2, 5, 'unsaved-field'), checkSaveLoad: false });
    for (let frame = 0; frame < 200; frame++) test.advance([rng.int(32), rng.int(32)]);
    expect(test.problems.length).toBeGreaterThan(0);
    expect(new Set(test.problems.map((p) => p.kind))).toEqual(new Set(['desync']));
  });

  it('catches events that differ between two simulations of the same frame', () => {
    const test = run('flaky-event', 300);
    expect(test.ok).toBe(false);
    expect(test.problems.map((p) => p.kind)).toContain('events');
    // The state itself is deterministic in this variant: only the events gave it away.
    expect(test.problems.map((p) => p.kind)).not.toContain('desync');
    expect(test.problems.find((p) => p.kind === 'events')!.detail).toMatch(/first run: \[.*\], re-simulation: \[.*\]/);
  });

  it('reports each frame once and stops recording after maxProblems', () => {
    const rng = createRng(1);
    const test = createSyncTest({ sim: createBumpers(2, 5, 'math-random'), maxProblems: 3 });
    const added: number[] = [];
    for (let frame = 0; frame < 400; frame++) added.push(test.advance([rng.int(32), rng.int(32)]).length);
    expect(test.problems).toHaveLength(3);
    expect(added.reduce((a, b) => a + b, 0)).toBe(3);
    expect(new Set(test.problems.map((p) => `${p.kind}/${p.frame}`)).size).toBe(3);
  });

  it('delivers effects exactly as a network session would: cues once, the rest once on confirmation', () => {
    const rng = createRng(4);
    const heard: string[] = [];
    const confirmed: string[] = [];
    const test = createSyncTest<number, BumperEvent, Int32Array>({
      sim: createBumpers(2, 8),
      distance: 4,
      effects: {
        immediateKey: (event) => (event.type === 'cue' ? bumperEventKey(event) : null),
        deliver: (event, frame, isConfirmed) => (isConfirmed ? confirmed : heard).push(`${frame}:${bumperEventKey(event)}`),
      },
    });
    const inputs: number[][] = [];
    for (let frame = 0; frame < 500; frame++) {
      inputs.push([rng.int(32), rng.int(32)]);
      test.advance(inputs[frame]!);
    }
    test.finish();
    const reference = createBumpers(2, 8);
    const cues: string[] = [];
    const others: string[] = [];
    inputs.forEach((frameInputs, frame) => {
      for (const event of reference.step(frameInputs, frame) ?? []) (event.type === 'cue' ? cues : others).push(`${frame}:${bumperEventKey(event as BumperEvent)}`);
    });
    expect(cues.length).toBeGreaterThan(20);
    expect(heard).toEqual(cues);
    expect(confirmed).toEqual(others);
  });

  it('validates its distance', () => {
    const sim: RollbackSim<number> = { step: () => undefined, save: () => 0, load: () => {}, hash: () => 0 };
    expect(() => createSyncTest({ sim, distance: 0 })).toThrow(RangeError);
    expect(() => createSyncTest({ sim, distance: 1.5 })).toThrow(RangeError);
  });
});
