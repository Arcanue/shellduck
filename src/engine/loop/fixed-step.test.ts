import { describe, expect, it } from 'vitest';
import type { Clock, FixedStepConfig, LoopHooks } from '../contracts/index.js';
import { manualClock, systemClock, type ManualClock, type PreciseClock } from './clock.js';
import { applyWindowEvent, createFixedStepLoop, resolveFixedStepConfig } from './fixed-step.js';

interface RenderCall {
  readonly alpha: number;
  readonly frame: number;
  readonly now: number;
}

/** A loop on a manual clock that records every hook call. */
function harness(config: Pick<FixedStepConfig, 'simHz'> & Partial<FixedStepConfig>, extra: Partial<LoopHooks> = {}, clock: ManualClock = manualClock()) {
  const steps: number[] = [];
  const stepTimes: number[] = [];
  const renders: RenderCall[] = [];
  const hooks: LoopHooks = {
    step(frame) {
      steps.push(frame);
      stepTimes.push(clock.now());
    },
    render(alpha, frame, now) {
      renders.push({ alpha, frame, now });
    },
    ...extra,
  };
  const loop = createFixedStepLoop(clock, config, hooks);
  return { clock, loop, steps, stepTimes, renders };
}

describe('createFixedStepLoop(): stepping', () => {
  it('runs exactly simHz steps per simulated second, at the right times', () => {
    const { clock, loop, steps, stepTimes } = harness({ simHz: 60 });
    loop.start();
    clock.advance(1000);
    expect(steps).toHaveLength(60);
    expect(steps.slice(0, 3)).toEqual([0, 1, 2]);
    expect(loop.stats.frame).toBe(60);
    // Each step runs at its own deadline (k × 16.67 ms), not in a burst.
    for (let k = 0; k < 60; k++) expect(stepTimes[k]).toBeCloseTo((k + 1) * (1000 / 60), 3);
    clock.advance(4000);
    expect(steps).toHaveLength(300);
    expect(loop.stats.droppedSteps).toBe(0);
  });

  it('keeps step counts exact for rates that do not divide 1000', () => {
    for (const simHz of [7, 30, 60, 144]) {
      const { clock, loop } = harness({ simHz });
      loop.start();
      clock.advance(3000);
      expect(loop.stats.frame).toBe(simHz * 3);
    }
  });

  it('renders at its own rate, independent of the sim rate', () => {
    const { clock, loop, renders } = harness({ simHz: 60, renderFps: 30 });
    loop.start();
    clock.advance(1000);
    // One render at start plus one every 33.3 ms.
    expect(renders).toHaveLength(31);
    expect(renders[0]).toEqual({ alpha: 0, frame: -1, now: 0 });
    const fast = harness({ simHz: 20, renderFps: 60 });
    fast.loop.start();
    fast.clock.advance(1000);
    expect(fast.steps).toHaveLength(20);
    expect(fast.renders).toHaveLength(61);
  });

  it('hands render the interpolation alpha and the last completed step', () => {
    const { clock, loop, renders } = harness({ simHz: 10, renderFps: 40 });
    loop.start();
    clock.advance(260);
    const seen = renders.map((r) => [Number(r.now.toFixed(3)), Number(r.alpha.toFixed(6)), r.frame]);
    expect(seen).toEqual([
      [0, 0, -1],
      [25, 0.25, -1],
      [50, 0.5, -1],
      [75, 0.75, -1],
      [100, 0, 0],
      [125, 0.25, 0],
      [150, 0.5, 0],
      [175, 0.75, 0],
      [200, 0, 1],
      [225, 0.25, 1],
      [250, 0.5, 1],
    ]);
    for (const r of renders) {
      expect(r.alpha).toBeGreaterThanOrEqual(0);
      expect(r.alpha).toBeLessThan(1);
    }
  });

  it('clamps a long stall and drops the backlog beyond maxCatchUpSteps (spiral-of-death guard)', () => {
    const { clock, loop, steps } = harness({ simHz: 60, maxCatchUpSteps: 5, maxDeltaMs: 250 });
    loop.start();
    clock.flush();
    clock.stall(1000);
    clock.flush();
    // 1000 ms is clamped to 250 ms = 15 steps due; 5 run, 10 are dropped.
    expect(steps).toHaveLength(5);
    expect(loop.stats.droppedSteps).toBe(10);
    expect(loop.stats.lateMs).toBeCloseTo(1000 - 1000 / 60, 3);
    // Afterwards the cadence is normal again: no second burst.
    clock.advance(1000);
    expect(steps.length).toBeGreaterThanOrEqual(64);
    expect(steps.length).toBeLessThanOrEqual(66);
    expect(loop.stats.droppedSteps).toBe(10);
  });

  it('catches up small hitches within the cap', () => {
    const { clock, loop, steps } = harness({ simHz: 60 });
    loop.start();
    clock.flush();
    clock.stall(50);
    clock.flush();
    expect(steps).toHaveLength(3);
    expect(loop.stats.droppedSteps).toBe(0);
  });

  it('reports how late each wake-up was', () => {
    const { clock, loop } = harness({ simHz: 50, renderFps: 50 });
    loop.start();
    clock.advance(20);
    expect(loop.stats.lateMs).toBeLessThan(0.001);
    clock.stall(27);
    clock.flush();
    expect(loop.stats.lateMs).toBeCloseTo(7, 3);
  });

  it('validates its configuration', () => {
    expect(() => resolveFixedStepConfig({ simHz: 0 })).toThrow(RangeError);
    expect(() => resolveFixedStepConfig({ simHz: 30, maxCatchUpSteps: 0 })).toThrow(RangeError);
    expect(() => resolveFixedStepConfig({ simHz: 30, maxDeltaMs: -1 })).toThrow(RangeError);
    expect(() => resolveFixedStepConfig({ simHz: 30, renderFps: 0 })).toThrow(RangeError);
    expect(resolveFixedStepConfig({ simHz: 30 })).toEqual({ simHz: 30, maxCatchUpSteps: 5, maxDeltaMs: 250, renderFps: 30 });
  });
});

describe('createFixedStepLoop(): start, stop and render rate', () => {
  it('does nothing before start() and after stop()', () => {
    const { clock, loop, steps, renders } = harness({ simHz: 30 });
    expect(loop.running).toBe(false);
    clock.advance(500);
    expect(steps).toHaveLength(0);
    loop.start();
    loop.start();
    expect(loop.running).toBe(true);
    clock.advance(100);
    expect(steps).toHaveLength(3);
    loop.stop();
    expect(loop.running).toBe(false);
    expect(clock.pending).toBe(0);
    const rendered = renders.length;
    clock.advance(500);
    loop.requestRender();
    clock.flush();
    expect(steps).toHaveLength(3);
    expect(renders).toHaveLength(rendered);
  });

  it('restarts without replaying the time it was stopped', () => {
    const { clock, loop, steps } = harness({ simHz: 30 });
    loop.start();
    clock.advance(100);
    loop.stop();
    clock.advance(10_000);
    loop.start();
    clock.advance(100);
    expect(steps).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('setRenderFps() changes the cadence and rejects nonsense', () => {
    const { clock, loop, renders } = harness({ simHz: 60, renderFps: 30 });
    loop.start();
    clock.advance(1000);
    expect(renders).toHaveLength(31);
    loop.setRenderFps(15);
    expect(loop.stats.renderFps).toBe(15);
    clock.advance(1000);
    expect(renders.length - 31).toBe(15);
    loop.setRenderFps(15);
    expect(() => loop.setRenderFps(0)).toThrow(RangeError);
    expect(() => loop.setRenderFps(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('measures the achieved render rate over the last second', () => {
    const { clock, loop } = harness({ simHz: 60, renderFps: 30 });
    loop.start();
    clock.advance(2000);
    expect(loop.stats.achievedFps).toBe(30);
    loop.setRenderFps(20);
    clock.advance(2000);
    expect(loop.stats.achievedFps).toBe(20);
    loop.pause('menu');
    clock.advance(1500);
    expect(loop.stats.achievedFps).toBe(0);
  });
});

describe('createFixedStepLoop(): pause and resume', () => {
  it('stops stepping and rendering while paused, and never fast-forwards on resume', () => {
    const { clock, loop, steps, renders } = harness({ simHz: 60, renderFps: 30 });
    loop.start();
    clock.advance(100);
    expect(steps).toHaveLength(6);
    loop.pause('menu');
    expect(loop.pausedBy.has('menu')).toBe(true);
    expect(clock.pending).toBe(0);
    const rendered = renders.length;
    clock.advance(5000);
    expect(steps).toHaveLength(6);
    expect(renders).toHaveLength(rendered);
    loop.resume('menu');
    clock.flush();
    // Resuming renders at once (whatever covered the view goes away) but runs no catch-up steps.
    expect(steps).toHaveLength(6);
    expect(renders).toHaveLength(rendered + 1);
    expect(renders.at(-1)?.alpha).toBe(0);
    clock.advance(100);
    expect(steps).toHaveLength(12);
  });

  it('resets the accumulator when pausing, so a partial step is not carried over', () => {
    const { clock, loop, steps } = harness({ simHz: 10, renderFps: 10 });
    loop.start();
    clock.advance(90);
    loop.pause('host');
    loop.resume('host');
    clock.advance(90);
    expect(steps).toHaveLength(0);
    clock.advance(10);
    expect(steps).toHaveLength(1);
  });

  it('stays paused until every reason is lifted', () => {
    const { clock, loop, steps } = harness({ simHz: 30 });
    loop.start();
    loop.pause('focus');
    loop.pause('menu');
    loop.pause('menu');
    loop.resume('focus');
    clock.advance(1000);
    expect(steps).toHaveLength(0);
    expect([...loop.pausedBy]).toEqual(['menu']);
    loop.resume('hidden');
    loop.resume('menu');
    clock.advance(1000);
    expect(steps).toHaveLength(30);
  });

  it('can be paused before it starts', () => {
    const { clock, loop, steps, renders } = harness({ simHz: 30 });
    loop.pause('too-small');
    loop.start();
    clock.advance(1000);
    expect(steps).toHaveLength(0);
    expect(renders).toHaveLength(0);
    loop.resume('too-small');
    clock.advance(1000);
    expect(steps).toHaveLength(30);
  });

  it('requestRender() renders once while paused', () => {
    const { clock, loop, steps, renders } = harness({ simHz: 30 });
    loop.start();
    clock.advance(100);
    loop.pause('overlay');
    const rendered = renders.length;
    loop.requestRender();
    loop.requestRender();
    clock.advance(1000);
    expect(renders).toHaveLength(rendered + 1);
    expect(renders.at(-1)).toMatchObject({ alpha: 0, frame: 2, now: 100 });
    expect(steps).toHaveLength(3);
  });

  it('applyWindowEvent() maps focus and visibility to pause reasons', () => {
    const { loop } = harness({ simHz: 30 });
    expect(applyWindowEvent(loop, { type: 'focus', focused: false, time: 0 })).toBe(true);
    expect(applyWindowEvent(loop, { type: 'visibility', visible: false, time: 0 })).toBe(true);
    expect([...loop.pausedBy].sort()).toEqual(['focus', 'hidden']);
    applyWindowEvent(loop, { type: 'focus', focused: true, time: 0 });
    applyWindowEvent(loop, { type: 'visibility', visible: true, time: 0 });
    expect(loop.pausedBy.size).toBe(0);
    expect(applyWindowEvent(loop, { type: 'paste', text: 'x', truncated: false, time: 0 })).toBe(false);
  });
});

describe('createFixedStepLoop(): idle mode', () => {
  it('stops waking while the game is idle and resumes with an immediate step on wake()', () => {
    let idle = false;
    const { clock, loop, steps, renders } = harness({ simHz: 30 }, { idle: () => idle });
    loop.start();
    clock.advance(100);
    expect(steps).toHaveLength(3);
    idle = true;
    clock.advance(40);
    const stepsAtIdle = steps.length;
    const rendersAtIdle = renders.length;
    expect(clock.pending).toBe(0);
    clock.advance(10_000);
    expect(steps).toHaveLength(stepsAtIdle);
    expect(renders).toHaveLength(rendersAtIdle);

    // Input arrives: the step runs and shows right away, not a step period later.
    idle = false;
    loop.wake();
    clock.flush();
    expect(steps).toHaveLength(stepsAtIdle + 1);
    expect(renders).toHaveLength(rendersAtIdle + 1);
    expect(renders.at(-1)?.now).toBe(clock.now());
    clock.advance(1000);
    expect(steps.length - stepsAtIdle).toBe(31);
  });

  it('draws the step that made the game idle even when it lands between render slots (Phase 0 gate D1)', () => {
    // 60 Hz steps, 30 fps renders: every other step wakes with no render slot due.
    let idle = false;
    const { clock, loop, steps, renders } = harness({ simHz: 60, renderFps: 30 }, { step: () => steps.push(steps.length), idle: () => idle });
    loop.start();
    clock.advance(1000 / 30); // a render slot: steps 0 and 1, then a render
    const rendersBefore = renders.length;
    const stepsBefore = steps.length;
    // The next step goes idle (a pause key applied by the step). It runs alone, half-way to the next slot.
    idle = true;
    clock.advance(1000 / 60 + 0.01);
    expect(steps.length).toBe(stepsBefore + 1);
    expect(clock.pending).toBe(0);
    // Drawn at once, not left for the next input.
    expect(renders).toHaveLength(rendersBefore + 1);
    expect(renders.at(-1)?.frame).toBe(steps.length - 1);
    clock.advance(10_000);
    expect(renders).toHaveLength(rendersBefore + 1);
  });

  it('draws the state a step left when it paused the loop', () => {
    let loopRef: ReturnType<typeof harness>['loop'] | undefined;
    let n = 0;
    const { clock, loop, renders } = harness({ simHz: 60, renderFps: 30 }, {
      step: () => {
        n++;
        if (n === 3) loopRef?.pause('menu');
      },
    });
    loopRef = loop;
    loop.start();
    clock.advance(1000 / 30);
    const before = renders.length;
    clock.advance(1000 / 60 + 0.01); // step 3 pauses, between render slots
    expect(renders).toHaveLength(before + 1);
    clock.advance(5000);
    expect(renders).toHaveLength(before + 1);
  });

  it('holds a render slot that falls before the step applying queued input (Phase 0 gate D2)', () => {
    let pending = false;
    const stepAt: number[] = [];
    const { clock, loop, renders } = harness(
      { simHz: 60, renderFps: 30 },
      {
        step: () => {
          stepAt.push(clock.now());
          pending = false;
        },
        pending: () => pending,
      },
    );
    loop.start();
    clock.advance(40);
    loop.requestRender(); // re-anchors the render grid: slots now fall between steps
    clock.flush();
    const before = renders.length;
    clock.advance(70 - clock.now());
    pending = true; // a key arrives after the step at 66.7 ms
    clock.advance(1000 / 60); // past the 73.3 ms slot and the 83.3 ms step
    expect(renders).toHaveLength(before + 1);
    // The held frame went out right after the step that applied the key, and includes it.
    expect(renders.at(-1)?.now).toBeCloseTo(stepAt.at(-1)!, 6);
    expect(renders.at(-1)?.frame).toBe(stepAt.length - 1);
    // Without pending input the grid runs as usual.
    clock.advance(1000);
    expect(loop.stats.achievedFps).toBe(30);
  });

  it('wake() is a no-op while not idle; requestRender() renders once while idle', () => {
    const { clock, loop, steps, renders } = harness({ simHz: 30 }, { idle: () => true });
    loop.start();
    clock.advance(100);
    expect(steps).toHaveLength(0);
    expect(renders).toHaveLength(1);
    loop.requestRender();
    clock.flush();
    expect(renders).toHaveLength(2);
    expect(steps).toHaveLength(0);
    expect(clock.pending).toBe(0);
    const awake = harness({ simHz: 30 });
    awake.loop.start();
    awake.clock.advance(50);
    awake.loop.wake();
    awake.clock.flush();
    expect(awake.steps).toHaveLength(1);
  });
});

describe('createFixedStepLoop(): backpressure', () => {
  it('skips render slots while ready() is false but keeps stepping', () => {
    let ready = true;
    const { clock, loop, steps, renders } = harness({ simHz: 60, renderFps: 30 }, { ready: () => ready });
    loop.start();
    clock.advance(100);
    const rendered = renders.length;
    ready = false;
    clock.advance(1000);
    expect(renders).toHaveLength(rendered);
    expect(loop.stats.skippedRenders).toBe(30);
    expect(steps.length).toBeGreaterThanOrEqual(65);
    ready = true;
    clock.advance(100);
    expect(renders.length).toBeGreaterThan(rendered);
  });

  it('requestRender() bypasses ready() and restarts the cadence from now', () => {
    const { clock, loop, renders } = harness({ simHz: 30, renderFps: 10 }, { ready: () => false });
    loop.start();
    clock.advance(150);
    expect(renders).toHaveLength(0);
    loop.requestRender();
    clock.flush();
    expect(renders).toHaveLength(1);
    expect(renders[0]?.now).toBe(150);
  });
});

describe('createFixedStepLoop(): re-entrancy', () => {
  it('lets a step stop the loop without running further steps', () => {
    const clock = manualClock();
    const steps: number[] = [];
    const loop = createFixedStepLoop(clock, { simHz: 60 }, {
      step(frame) {
        steps.push(frame);
        if (frame === 2) loop.stop();
      },
      render() {},
    });
    loop.start();
    clock.flush();
    clock.stall(100);
    clock.flush();
    expect(steps).toEqual([0, 1, 2]);
    expect(clock.pending).toBe(0);
  });

  it('lets a step pause the loop and still honours a render it requested', () => {
    const clock = manualClock();
    const renders: number[] = [];
    const loop = createFixedStepLoop(clock, { simHz: 10, renderFps: 1 }, {
      step(frame) {
        if (frame === 1) {
          loop.pause('menu');
          loop.requestRender();
        }
      },
      render(_alpha, frame) {
        renders.push(frame);
      },
    });
    loop.start();
    clock.advance(1000);
    expect(loop.stats.frame).toBe(2);
    expect(renders).toEqual([-1, 1]);
    expect(clock.pending).toBe(0);
  });

  it('lets a render change the rate or pause without double-arming', () => {
    const clock = manualClock();
    let renders = 0;
    const loop = createFixedStepLoop(clock, { simHz: 30, renderFps: 30 }, {
      step() {},
      render() {
        renders++;
        if (renders === 3) loop.setRenderFps(10);
        if (renders === 6) loop.pause('host');
        if (renders <= 2) {
          // Two requests from inside a render still mean one more render, not two.
          loop.requestRender();
          loop.requestRender();
        }
      },
    });
    loop.start();
    clock.flush();
    expect(renders).toBe(3);
    expect(clock.pending).toBe(1);
    clock.advance(10_000);
    expect(clock.pending).toBe(0);
    expect(renders).toBe(6);
  });
});

describe('createFixedStepLoop(): high precision', () => {
  function preciseManual(): ManualClock & PreciseClock & { precise: number[]; plain: number[] } {
    const inner = manualClock();
    const precise: number[] = [];
    const plain: number[] = [];
    return Object.assign(Object.create(inner) as ManualClock, {
      now: () => inner.now(),
      at(at: number, cb: () => void) {
        plain.push(at);
        return inner.at(at, cb);
      },
      atPrecise(at: number, cb: () => void) {
        precise.push(at);
        return inner.at(at, cb);
      },
      advance: (ms: number) => inner.advance(ms),
      flush: () => inner.flush(),
      precise,
      plain,
    });
  }

  it('uses the clock’s precise deadlines for steps and frames when asked to', () => {
    const clock = preciseManual();
    const loop = createFixedStepLoop(clock, { simHz: 60, highPrecision: true }, { step() {}, render() {} });
    loop.start();
    clock.advance(100);
    expect(clock.precise.length).toBeGreaterThan(5);
    expect(loop.stats.frame).toBe(6);
    const plainBefore = clock.plain.length;
    loop.pause('menu');
    loop.requestRender();
    expect(clock.plain.length).toBe(plainBefore + 1);
  });

  it('uses plain deadlines by default', () => {
    const clock = preciseManual();
    const loop = createFixedStepLoop(clock, { simHz: 60 }, { step() {}, render() {} });
    loop.start();
    clock.advance(100);
    expect(clock.precise).toHaveLength(0);
    expect(loop.stats.frame).toBe(6);
  });
});

describe('createFixedStepLoop() on the system clock', () => {
  it('steps in real time and stops cleanly', async () => {
    const clock: Clock = systemClock();
    let steps = 0;
    let renders = 0;
    const loop = createFixedStepLoop(clock, { simHz: 100, renderFps: 50 }, {
      step() {
        steps++;
      },
      render() {
        renders++;
      },
    });
    loop.start();
    await new Promise((resolve) => setTimeout(resolve, 120));
    loop.stop();
    const after = steps;
    // Generous bounds: CI machines stall, but a dead or runaway loop is caught.
    expect(after).toBeGreaterThanOrEqual(3);
    expect(after).toBeLessThanOrEqual(30);
    expect(renders).toBeGreaterThanOrEqual(2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(steps).toBe(after);
  });
});
