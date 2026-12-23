/**
 * Wake Riders' picker preview: what it shows (a real match, rounds decided inside every loop, the
 * same for the same seed) and what it costs, in the slots the picker gives a preview and through
 * the same runner, colour reduction and presenter as the hub (the pattern of
 * src/hub/game-host.preview-budget.test.ts, which holds catalog games to the same numbers).
 */

import { describe, expect, it } from 'vitest';

import type { FrameStats, RootSurface, Size } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, DEMO_MAX_FPS, DEMO_MIN_FPS, demoBudgetMs, demoFps, demoOpts, runDemoHeadless, startDemo } from '../../engine/game/demo.js';
import type { GameDisplay } from '../../engine/game/display.js';
import { checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { manualClock } from '../../engine/loop/index.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { demoSlot } from '../../hub/app/ui/sizes.js';
import { previewByteBudget, previewDisplay } from '../../hub/preview.js';
import { ARENAS } from './arena.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_OPTIONS, DEMO_SEEDS, WAKE_DEMO } from './demo.js';
import { wakeRiders } from './engine.js';
import { MODE_ATTRACT, PHASE_SETUP, SIM_HZ, arenaOf } from './module-state.js';
import { wakeLayout } from './surface-layout.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

/** Windows, and the preview slot the picker shows in each. */
const WINDOWS = [
  [80, 24],
  [100, 30],
  [120, 40],
  [160, 48],
  [200, 60],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

const attract = (size: Size) => demoOpts(wakeRiders, 'bot', size, DEMO_OPTIONS, 'hard');

describe('attract-mode demo', () => {
  it('is a bot demo at a valid rate and loop length', () => {
    expect(WAKE_DEMO.kind).toBe('bot');
    expect(wakeRiders.demo).toBe(WAKE_DEMO);
    expect(demoFps(WAKE_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_FPS).toBeGreaterThanOrEqual(DEMO_MIN_FPS);
    expect(DEMO_FPS).toBeLessThanOrEqual(DEMO_MAX_FPS);
    // Whole steps per frame: five simulation steps, one pond cell, per picture.
    expect(SIM_HZ % DEMO_FPS).toBe(0);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
    expect(new Set(DEMO_SEEDS).size).toBe(DEMO_SEEDS.length);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
    expect(DEMO_LOOP_MS).toBeLessThanOrEqual(30_000);
  });

  it('starts a four-rider race at once: no setup card, nobody to wait for', () => {
    const r = runSimulation({ game: wakeRiders, seed: DEMO_SEEDS[0]!, steps: 1, opts: attract({ width: 44, height: 24 }) });
    expect(r.state.mode).toBe(MODE_ATTRACT);
    expect(r.state.phase).not.toBe(PHASE_SETUP);
    expect(r.state.riders).toBe(4);
    expect(arenaOf(r.state).id).toBe('puddle');
  });

  it('decides a round or more inside every loop, on every seed, and nobody throws themselves away at the start', () => {
    const steps = (DEMO_LOOP_MS / 1000) * SIM_HZ;
    for (const seed of DEMO_SEEDS) {
      let firstOut = -1;
      let rounds = 0;
      const r = runSimulation({
        game: wakeRiders,
        seed,
        steps,
        opts: attract({ width: 44, height: 24 }),
        onStep: (state, frame) => {
          if (firstOut < 0 && state.round === 1 && state.r.slice(0, state.riders).some((x) => !x.alive)) firstOut = frame;
          rounds = Math.max(rounds, state.round);
        },
      });
      const points = r.state.r.slice(0, r.state.riders).reduce((n, x) => n + x.points, 0);
      const name = `seed ${seed.toString(16)}`;
      expect(points + r.state.draws, name).toBeGreaterThanOrEqual(1);
      expect(rounds, name).toBeGreaterThanOrEqual(2);
      // Three seconds of riding before the first duck is in the water: a preview of a race, not of a pile-up.
      expect(firstOut, name).toBeGreaterThan(3 * SIM_HZ);
    }
  });

  it('is the same preview for the same seed', () => {
    expect(checkDeterminism({ game: wakeRiders, seed: DEMO_SEEDS[1]!, steps: 1800, opts: attract({ width: 44, height: 24 }) })).toEqual({ ok: true });
    const a = surface(44, 24);
    const b = surface(44, 24);
    runDemoHeadless(wakeRiders, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(wakeRiders, b, { theme: TEST_THEME, frames: 150, index: 2 });
    expect(a.toText()).toBe(b.toText());
    for (let y = 0; y < 24; y++) for (let x = 0; x < 44; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });

  it('shows the whole puddle in every slot from 100×30 up, and the middle of it in the smallest', () => {
    const puddle = ARENAS.find((a) => a.id === 'puddle')!;
    for (const [w, h] of WINDOWS) {
      const slot = demoSlot({ width: w, height: h });
      const lay = wakeLayout(slot.width, slot.height, true, puddle.bounds, false);
      if (w >= 100) {
        expect(lay.visW, `${w}×${h}`).toBe(puddle.bounds.w);
        expect(lay.visH, `${w}×${h}`).toBe(puddle.bounds.h);
      } else {
        expect(lay.visW * lay.visH).toBeGreaterThan((puddle.bounds.w * puddle.bounds.h) / 2);
      }
    }
  });

  for (const [w, h] of WINDOWS) {
    const slot = demoSlot({ width: w, height: h });
    it(`keeps step plus draw within the demo budget in the ${slot.width}×${slot.height} slot (${w}×${h} window)`, () => {
      const view = surface(slot.width, slot.height);
      // A warm-up loop first, so the measurement is of jitted code like a long-running picker.
      runDemoHeadless(wakeRiders, view, { theme: TEST_THEME, frames: 120 });
      // The budget is wall time, and a busy machine (the full suite runs many files at once) can only
      // make a run slower. So up to three runs are made and one must hold the same budget: the demo
      // runner itself backs off and retries under load in the same way (finish CR-05).
      const report = bestDemoRun(() => runDemoHeadless(wakeRiders, view, { theme: TEST_THEME, index: 1 }), (r) => r.meanFrameMs < DEMO_FRAME_BUDGET_MS * TIME_SLACK && framesOver(r) <= Math.ceil(r.frameMs.length * 0.05));
      expect(report.frameMs.length).toBeGreaterThan(100);
      const budget = demoBudgetMs(slot);
      expect(budget).toBeGreaterThanOrEqual(DEMO_FRAME_BUDGET_MS);
      expect(report.meanFrameMs, `mean ${report.meanFrameMs.toFixed(3)} ms, max ${report.maxFrameMs.toFixed(3)} ms`).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      // Occasional GC pauses are tolerated by the runner (strikes), so only a sliver may run over.
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    }, 30_000);
  }
});

/** Runs `run` until `ok` holds, at most `tries` times, and returns that run (else the last one). */
function bestDemoRun<R>(run: () => R, ok: (r: R) => boolean, tries = 3): R {
  let report = run();
  for (let i = 1; i < tries && !ok(report); i++) report = run();
  return report;
}

/** Seconds of picker time: a title card, a whole run, and well into the next. */
const SECONDS = 40;
const GATE_FROM_MS = 2000;
const GATE_WINDOW_MS = 15_000;

interface Measured {
  readonly frames: number;
  readonly gateFrames: number;
  readonly gateAvgBytes: number;
  readonly worstAvgBytes: number;
  readonly avgBytes: number;
  readonly maxBytes: number;
  readonly loops: number;
}

/** The preview as the hub runs and presents it in a `width`×`height` window. */
function measure(width: number, height: number): Measured {
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root: RootSurface = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter(
    { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' },
    new InlineSink(() => {}, hooks),
    hooks,
  );
  // The hub's first frame (its chrome) is not the preview's to pay for.
  presenter.present(root, { fence: false });
  const clock = manualClock();
  const sent: { readonly at: number; readonly bytes: number }[] = [];
  const display: GameDisplay = {
    surface: () => root,
    present(): FrameStats | undefined {
      const stats = presenter.present(root, { fence: false });
      if (stats.bytes > 0) sent.push({ at: clock.now(), bytes: stats.bytes });
      return stats;
    },
    backpressure: false,
  };
  const slot = demoSlot({ width, height });
  const viewport = rect(width - slot.width - 4, 6, slot.width, slot.height);
  const demo = startDemo({ game: wakeRiders, clock, display: previewDisplay(display, () => viewport), viewport, theme: TEST_THEME, cpuNow: () => 0 });
  demo.start();
  for (let ms = 0; ms < SECONDS * 1000; ms += 1000 / 60) clock.advance(1000 / 60);
  demo.stop();
  const within = (from: number): readonly number[] => sent.filter((f) => f.at >= from && f.at < from + GATE_WINDOW_MS).map((f) => f.bytes);
  const avg = (bytes: readonly number[]): number => bytes.reduce((a, b) => a + b, 0) / Math.max(1, bytes.length);
  let worstAvgBytes = 0;
  for (let from = 0; from + GATE_WINDOW_MS <= SECONDS * 1000; from += 1000) worstAvgBytes = Math.max(worstAvgBytes, avg(within(from)));
  const gate = within(GATE_FROM_MS);
  return {
    frames: sent.length,
    gateFrames: gate.length,
    gateAvgBytes: avg(gate),
    worstAvgBytes,
    avgBytes: avg(sent.map((f) => f.bytes)),
    maxBytes: Math.max(0, ...sent.map((f) => f.bytes)),
    loops: demo.stats.loops,
  };
}

describe('picker preview frame budget (FRAME_BUDGETS.hubIdle)', () => {
  for (const [w, h] of WINDOWS) {
    const slot = demoSlot({ width: w, height: h });
    it(`${w}×${h} (preview ${slot.width}×${slot.height}): at most ${FRAME_BUDGETS.hubIdle.bytesPerFrame} bytes a frame on average, a slot repaint at most`, () => {
      const m = measure(w, h);
      const budget = previewByteBudget(slot);
      const detail = `${m.frames} frames (${m.gateFrames} in the gate's window), avg ${Math.round(m.avgBytes)} B, gate window ${Math.round(m.gateAvgBytes)} B, worst 15 s ${Math.round(m.worstAvgBytes)} B, max ${m.maxBytes} B`;
      expect(m.loops, detail).toBeGreaterThanOrEqual(1);
      // A preview that went still would pass every byte check with no frames at all.
      expect(m.gateFrames, detail).toBeGreaterThan((GATE_WINDOW_MS / 1000) * (DEMO_MIN_FPS / 2));
      expect(m.gateAvgBytes, detail).toBeLessThanOrEqual(budget.avgBytes);
      expect(m.worstAvgBytes, detail).toBeLessThanOrEqual(budget.avgBytes);
      expect(m.avgBytes, detail).toBeLessThanOrEqual(budget.avgBytes);
      expect(m.maxBytes, detail).toBeLessThanOrEqual(budget.peakBytes);
    });
  }
});
