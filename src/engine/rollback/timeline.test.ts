import { describe, expect, it } from 'vitest';
import { createTimeline } from './timeline.js';
import type { RollbackSim } from './types.js';
import { BUMPER_FIRE, bumperEventKey, createBumpers, type BumperEvent } from './testing/toy-sims.js';

/** A sim whose events are scripted per (frame, input), to pin down delivery exactly. */
function scriptedSim(script: (frame: number, input: number) => readonly string[]): RollbackSim<number, string, number> & { total: number } {
  const sim = {
    total: 0,
    step(inputs: readonly number[], frame: number) {
      sim.total += inputs[0]!;
      return script(frame, inputs[0]!);
    },
    save: () => sim.total,
    load(snapshot: number) {
      sim.total = snapshot;
    },
    hash: () => sim.total >>> 0,
  };
  return sim;
}

describe('createTimeline()', () => {
  it('steps, saves and reports the hash at the start of every checksum frame', () => {
    const sim = scriptedSim(() => []);
    const timeline = createTimeline({ sim, window: 4, hashEvery: 2 });
    expect(timeline.frame).toBe(0);
    expect(timeline.settled).toBe(-1);
    expect(timeline.capacity).toBe(6);
    expect(timeline.hashAt(0)).toBe(0);
    timeline.step([5]);
    timeline.step([7]);
    expect(timeline.frame).toBe(2);
    expect(timeline.hashAt(1)).toBeUndefined();
    expect(timeline.hashAt(2)).toBe(12);
    expect(timeline.hashAt(3)).toBeUndefined();
  });

  it('rolls back to a saved frame and re-simulates with new inputs', () => {
    const sim = scriptedSim(() => []);
    const timeline = createTimeline({ sim, window: 8, hashEvery: 1 });
    for (const input of [1, 2, 3, 4, 5]) timeline.step([input]);
    expect(sim.total).toBe(15);
    // Frames 2..4 again, with other inputs.
    const steps = timeline.rollback(2, (frame) => [frame * 10]);
    expect(steps).toBe(3);
    expect(timeline.frame).toBe(5);
    expect(sim.total).toBe(1 + 2 + 20 + 30 + 40);
    expect(timeline.hashAt(5)).toBe(93);
    expect(timeline.hashAt(2)).toBe(3);
    expect(timeline.stats).toEqual({ rollbacks: 1, resimulatedFrames: 3, maxRollbackFrames: 3, ghostEffects: 0 });
    // Rolling back to the present is nothing.
    expect(timeline.rollback(5, () => [0])).toBe(0);
    expect(timeline.stats.rollbacks).toBe(1);
  });

  it('refuses to step past its window and to roll back outside the ring', () => {
    const timeline = createTimeline({ sim: scriptedSim(() => []), window: 3, hashEvery: 1 });
    timeline.step([1]);
    timeline.step([1]);
    timeline.step([1]);
    expect(() => timeline.step([1])).toThrow(/3 frames are already unsettled/);
    timeline.settle(0);
    expect(timeline.settled).toBe(0);
    timeline.step([1]);
    expect(() => timeline.rollback(0, () => [1])).toThrow(/ring holds 1\.\.4/);
    expect(() => timeline.rollback(5, () => [1])).toThrow(RangeError);
    expect(() => timeline.rollback(1.5, () => [1])).toThrow(RangeError);
    expect(() => createTimeline({ sim: scriptedSim(() => []), window: 0, hashEvery: 1 })).toThrow(RangeError);
    expect(() => createTimeline({ sim: scriptedSim(() => []), window: 2, hashEvery: 0 })).toThrow(RangeError);
  });

  it('settles frames in order, never past the newest simulated frame, with the hash after each', () => {
    const timeline = createTimeline({ sim: scriptedSim(() => []), window: 8, hashEvery: 2 });
    for (const input of [1, 1, 1, 1, 1]) timeline.step([input]);
    const seen: [number, number | undefined][] = [];
    timeline.settle(99, (frame, hash) => seen.push([frame, hash]));
    expect(seen).toEqual([
      [0, undefined],
      [1, 2],
      [2, undefined],
      [3, 4],
      [4, undefined],
    ]);
    expect(timeline.settled).toBe(4);
    timeline.settle(99, () => seen.push([-1, undefined]));
    expect(seen).toHaveLength(5);
  });

  it('keeps the ring working over many more frames than it holds', () => {
    const sim = createBumpers(2, 3);
    const straight = createBumpers(2, 3);
    const timeline = createTimeline({ sim, window: 4, hashEvery: 1 });
    const inputAt = (frame: number): number[] => [(frame * 7) & 31, (frame * 13) & 31];
    for (let frame = 0; frame < 500; frame++) {
      timeline.step(inputAt(frame));
      straight.step(inputAt(frame), frame);
      if (frame % 3 === 0 && frame >= 3) timeline.rollback(frame - 2, inputAt);
      timeline.settle(frame - 3);
    }
    expect(sim.hash()).toBe(straight.hash());
    expect(timeline.stats.maxRollbackFrames).toBe(3);
  });
});

describe('createTimeline(): effects', () => {
  const policy = (log: string[]) => ({
    immediateKey: (event: string): string | null => (event.startsWith('cue') ? event : null),
    deliver: (event: string, frame: number, confirmed: boolean): void => {
      log.push(`${frame}:${event}:${confirmed ? 'confirmed' : 'now'}`);
    },
  });

  it('delivers an immediate event the first time it appears and a confirmed event when its frame settles', () => {
    const log: string[] = [];
    const sim = scriptedSim((frame) => (frame === 1 ? ['cue.jump', 'score'] : []));
    const timeline = createTimeline({ sim, window: 8, hashEvery: 1, effects: policy(log) });
    timeline.step([0]);
    timeline.step([0]);
    expect(log).toEqual(['1:cue.jump:now']);
    timeline.step([0]);
    timeline.settle(0);
    expect(log).toEqual(['1:cue.jump:now']);
    timeline.settle(1);
    expect(log).toEqual(['1:cue.jump:now', '1:score:confirmed']);
    timeline.settle(2);
    expect(log).toHaveLength(2);
    expect(timeline.stats.ghostEffects).toBe(0);
  });

  it('never repeats an immediate event when its frame is simulated again', () => {
    const log: string[] = [];
    const sim = scriptedSim((frame) => (frame === 1 ? ['cue.jump'] : []));
    const timeline = createTimeline({ sim, window: 8, hashEvery: 1, effects: policy(log) });
    for (let i = 0; i < 4; i++) timeline.step([0]);
    for (let i = 0; i < 5; i++) timeline.rollback(1, () => [0]);
    timeline.rollback(0, () => [0]);
    timeline.settle(3);
    expect(log).toEqual(['1:cue.jump:now']);
    expect(timeline.stats.ghostEffects).toBe(0);
  });

  it('delivers a confirmed-only event once however often its frame was predicted, and only the final version', () => {
    const log: string[] = [];
    // The result depends on the input: a wrong guess says "loss", the real input says "win".
    const sim = scriptedSim((frame, input) => (frame === 2 ? [input === 1 ? 'result.win' : 'result.loss'] : []));
    const timeline = createTimeline({ sim, window: 8, hashEvery: 1, effects: policy(log) });
    for (let i = 0; i < 5; i++) timeline.step([0]);
    expect(log).toEqual([]);
    timeline.rollback(2, () => [0]);
    timeline.rollback(2, (frame) => [frame === 2 ? 1 : 0]);
    expect(log).toEqual([]);
    timeline.settle(4);
    expect(log).toEqual(['2:result.win:confirmed']);
  });

  it('delivers an immediate event that only the re-simulation produced, and counts one that vanished as a ghost', () => {
    const log: string[] = [];
    const sim = scriptedSim((frame, input) => (frame === 1 ? (input === 1 ? ['cue.hit'] : ['cue.miss']) : []));
    const timeline = createTimeline({ sim, window: 8, hashEvery: 1, effects: policy(log) });
    timeline.step([0]);
    timeline.step([0]);
    timeline.step([0]);
    expect(log).toEqual(['1:cue.miss:now']);
    timeline.rollback(1, () => [1]);
    expect(log).toEqual(['1:cue.miss:now', '1:cue.hit:now']);
    // Back to the first version and forth again: both were heard already.
    timeline.rollback(1, () => [0]);
    timeline.rollback(1, () => [1]);
    expect(log).toHaveLength(2);
    timeline.settle(2);
    expect(timeline.stats.ghostEffects).toBe(1);
  });

  it('tells two equal immediate events in one frame apart by their order', () => {
    const log: string[] = [];
    const sim = scriptedSim((frame, input) => (frame === 0 ? new Array<string>(input).fill('cue.pop') : []));
    const timeline = createTimeline({ sim, window: 8, hashEvery: 1, effects: policy(log) });
    timeline.step([2]);
    expect(log).toEqual(['0:cue.pop:now', '0:cue.pop:now']);
    timeline.rollback(0, () => [3]);
    expect(log).toHaveLength(3);
    timeline.rollback(0, () => [1]);
    expect(log).toHaveLength(3);
    timeline.settle(0);
    // Three were heard; the confirmed frame has one.
    expect(timeline.stats.ghostEffects).toBe(2);
  });

  it('delivers everything on confirmation when the policy names no immediate events', () => {
    const log: string[] = [];
    const sim = scriptedSim((frame) => (frame === 0 ? ['cue.a', 'b'] : []));
    const timeline = createTimeline({ sim, window: 8, hashEvery: 1, effects: { deliver: (event, frame, confirmed) => log.push(`${frame}:${event}:${confirmed}`) } });
    timeline.step([0]);
    timeline.rollback(0, () => [0]);
    expect(log).toEqual([]);
    timeline.settle(0);
    expect(log).toEqual(['0:cue.a:true', '0:b:true']);
  });

  it('delivers the events of a real simulation exactly once under constant rollback', () => {
    // Reference: the same inputs straight through.
    const inputAt = (frame: number): number[] => [frame % 4 === 0 ? BUMPER_FIRE | 2 : 2, frame % 5 === 0 ? BUMPER_FIRE | 1 : 9];
    const reference: string[] = [];
    const straight = createBumpers(2, 11);
    for (let frame = 0; frame < 600; frame++) for (const event of straight.step(inputAt(frame), frame) ?? []) reference.push(`${frame}:${bumperEventKey(event as BumperEvent)}`);

    const heard: string[] = [];
    const confirmed: string[] = [];
    const timeline = createTimeline<number, BumperEvent, Int32Array>({
      sim: createBumpers(2, 11),
      window: 8,
      hashEvery: 1,
      effects: {
        immediateKey: (event) => (event.type === 'cue' ? bumperEventKey(event) : null),
        deliver: (event, frame, isConfirmed) => (isConfirmed ? confirmed : heard).push(`${frame}:${bumperEventKey(event)}`),
      },
    });
    // Every frame is first simulated on a wrong guess for player 1 (it fires whenever it can), then
    // corrected up to 6 frames later.
    const guess = (frame: number): number[] => [inputAt(frame)[0]!, BUMPER_FIRE];
    let known = -1;
    for (let frame = 0; frame < 600; frame++) {
      timeline.step(guess(frame));
      if (frame % 6 === 5) {
        timeline.rollback(known + 1, inputAt);
        known = frame;
        timeline.settle(known);
      }
    }
    timeline.settle(599);
    const cues = reference.filter((e) => e.includes(':cue:'));
    const others = reference.filter((e) => !e.includes(':cue:'));
    expect(others.length).toBeGreaterThan(10);
    // Confirmed-only events: exactly the reference, in order.
    expect(confirmed).toEqual(others);
    // Every reference cue was heard exactly once; what else was heard is counted as a ghost.
    for (const cue of new Set(cues)) expect(heard.filter((h) => h === cue)).toHaveLength(cues.filter((c) => c === cue).length);
    expect(heard.length - cues.length).toBe(timeline.stats.ghostEffects);
    expect(timeline.stats.ghostEffects).toBeGreaterThan(0);
  });
});
