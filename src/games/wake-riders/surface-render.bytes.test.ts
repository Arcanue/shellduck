/**
 * What Wake Riders costs in play: its frames through the real cell presenter in 120×40 and 200×60
 * windows (117×39 and 197×59 play views beside the hub's sidebar strip, truecolor), against the
 * 64 KB frame budget, and its simulation and drawing time against engine.md §8 (per frame at
 * 160×48: sim ≤ 1 ms, raster ≤ 1 ms). The live numbers (CPU share, bytes from a pty) are measured
 * with the harness; this file keeps them from growing unnoticed.
 */

import { describe, expect, it } from 'vitest';

import type { RenderCtx } from '../../engine/contracts/index.js';
import { Attr, FRAME_BUDGETS, createRng, rect } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { IN_GO, IN_PAUSE } from './module-input.js';
import { PHASE_COUNTDOWN, PHASE_MATCH_END, PHASE_RACE, PHASE_ROUND_END, PHASE_SETUP, drainWake, initWake, type WakeState } from './module-state.js';
import { stepWake } from './module-step.js';
import { pilotStep, soloMatch } from './render-states.js';
import { renderWake } from './surface-render.js';
import { seatsOf, tap, wakeOpts } from './testing.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

const BUDGET = FRAME_BUDGETS.gpu.bytesPerFrame;
/** Simulation steps per drawn frame: the hub draws at 30 fps. */
const STEPS_PER_FRAME = 2;

interface Screen {
  readonly window: { readonly width: number; readonly height: number };
  readonly view: { readonly width: number; readonly height: number };
}

const SCREENS: readonly Screen[] = [
  { window: { width: 120, height: 40 }, view: { width: 117, height: 39 } },
  { window: { width: 200, height: 60 }, view: { width: 197, height: 59 } },
];

/** A hub-sized screen with the game in its play view, and what each frame costs. */
function stage(screen: Screen, state: WakeState) {
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: screen.window, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter(
    { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' },
    new InlineSink(() => {}, hooks),
    hooks,
  );
  presenter.present(root, { fence: false });
  const view = root.view({ x: 0, y: 0, ...screen.view });
  const rng = createRng(1);
  const ctx = (over: Partial<RenderCtx>): RenderCtx => ({ alpha: 0, frame: 0, player: 0, mode: 'vs-ai', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over });
  let frames = 0;
  return {
    state,
    /** Draws the state and returns the frame's bytes. `menuOpen`: under the hub's pause menu, which dims the whole view. */
    frame(over: Partial<RenderCtx> = {}): number {
      renderWake(state, view, ctx({ timeMs: (frames++ * 1000) / 30, ...over }));
      if (over.menuOpen === true) view.restyle(rect(0, 0, screen.view.width, screen.view.height), { attrs: Attr.Dim });
      return presenter.present(root, { fence: false }).bytes;
    },
    /** Plays with a pilot in the person's seat until `done`, drawing at 30 fps; returns each frame's bytes. */
    play(done: (s: WakeState) => boolean, maxFrames = 30 * 240): number[] {
      const out: number[] = [];
      for (let f = 0; f < maxFrames && !done(state); f++) {
        for (let k = 0; k < STEPS_PER_FRAME; k++) pilotStep(state, rng);
        out.push(this.frame());
      }
      return out;
    },
  };
}

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
const avg = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
const p95 = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)] ?? 0;

describe('wake riders: bytes per frame in play', () => {
  for (const screen of SCREENS) {
    const size = `${screen.window.width}×${screen.window.height}`;

    it(`${size}: a whole match stays far inside the frame budget`, () => {
      const s = stage(screen, soloMatch(11, { rounds: 2 }));
      const first = s.frame();
      const frames = s.play((st) => st.phase === PHASE_MATCH_END && st.t > 60);
      expect(s.state.phase).toBe(PHASE_MATCH_END);
      const detail = `first ${kb(first)} KB, ${frames.length} frames, avg ${Math.round(avg(frames))} B, p95 ${Math.round(p95(frames))} B, max ${kb(Math.max(...frames))} KB`;
      // The first picture of the pond is the largest frame there is.
      expect(first, detail).toBeLessThanOrEqual(BUDGET);
      expect(Math.max(...frames), detail).toBeLessThanOrEqual(BUDGET / 2);
      // Racing changes a handful of cells a frame: riders, the wake behind them, a HUD digit.
      expect(avg(frames), detail).toBeLessThanOrEqual(2 * 1024);
      expect(p95(frames), detail).toBeLessThanOrEqual(4 * 1024);
    });

    it(`${size}: the cards, the pause and the host's menu each fit in one frame of the budget`, () => {
      const s = stage(screen, initWake(5, wakeOpts(seatsOf(1, 1))));
      expect(s.state.phase).toBe(PHASE_SETUP);
      const costs: Record<string, number> = { 'setup card': s.frame() };
      tap(s.state, IN_GO);
      expect(s.state.phase).toBe(PHASE_COUNTDOWN);
      costs['countdown'] = s.frame();
      s.play((st) => st.phase === PHASE_RACE && st.roundStep > 120);
      tap(s.state, IN_PAUSE);
      expect(s.state.paused).toBe(true);
      costs['pause'] = s.frame();
      // Nothing moves while paused.
      expect(s.frame()).toBeLessThan(256);
      costs['host menu'] = s.frame({ menuOpen: true });
      costs['menu closed'] = s.frame();
      tap(s.state, IN_PAUSE);
      expect(s.state.paused).toBe(false);
      costs['resume'] = s.frame();
      s.play((st) => st.phase === PHASE_ROUND_END && st.t > 2);
      costs['round end'] = s.frame();
      s.play((st) => st.phase === PHASE_MATCH_END);
      costs['match end'] = s.frame();
      for (const [name, bytes] of Object.entries(costs)) expect(bytes, `${name}: ${kb(bytes)} KB of ${JSON.stringify(Object.fromEntries(Object.entries(costs).map(([k, v]) => [k, kb(v)])))}`).toBeLessThanOrEqual(BUDGET);
    });
  }
});

describe('wake riders: time per frame in play (engine.md §8)', () => {
  /** Best of a few repeats: the machine is shared, and a budget is about the code, not the neighbours. */
  function best(repeats: number, run: () => number): number {
    let low = Number.POSITIVE_INFINITY;
    for (let n = 0; n < repeats; n++) low = Math.min(low, run());
    return low;
  }

  it('simulates a frame (two steps, three computer riders deciding) in well under 1 ms', () => {
    const perFrame = best(5, () => {
      const state = soloMatch(21, { rounds: 5, level: 'hard' });
      const rng = createRng(2);
      for (let k = 0; k < 600; k++) pilotStep(state, rng);
      const steps = 3000;
      const t0 = performance.now();
      for (let k = 0; k < steps; k++) pilotStep(state, rng);
      return ((performance.now() - t0) / steps) * STEPS_PER_FRAME;
    });
    expect(perFrame, `${perFrame.toFixed(3)} ms a frame`).toBeLessThan(1 * TIME_SLACK);
  });

  it('simulates a frame without inputs from outside (rollback resimulation) at the same cost', () => {
    const perFrame = best(5, () => {
      const state = initWake(22, wakeOpts(seatsOf(1, 1, 'hard'), { setup: false, riders: 4, rounds: 5 }));
      for (let k = 0; k < 300; k++) {
        stepWake(state, []);
        drainWake(state);
      }
      const t0 = performance.now();
      const steps = 2000;
      for (let k = 0; k < steps; k++) {
        stepWake(state, []);
        drainWake(state);
      }
      return ((performance.now() - t0) / steps) * STEPS_PER_FRAME;
    });
    expect(perFrame, `${perFrame.toFixed(3)} ms a frame`).toBeLessThan(1 * TIME_SLACK);
  });

  for (const [width, height, budget] of [
    // The budget is 1 ms at 160×48; larger windows in proportion to their cells.
    [117, 39, 1],
    [157, 47, 1],
    [197, 59, (200 * 60) / (160 * 48)],
  ] as const) {
    it(`draws a frame at ${width}×${height} within ${budget.toFixed(2)} ms`, () => {
      const state = soloMatch(23, { rounds: 5 });
      const rng = createRng(3);
      for (let k = 0; k < 900; k++) pilotStep(state, rng);
      expect(state.phase === PHASE_RACE || state.phase === PHASE_ROUND_END || state.phase === PHASE_COUNTDOWN).toBe(true);
      const view = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
      const ctx: RenderCtx = { alpha: 0, frame: 0, player: 0, mode: 'vs-ai', timeMs: 0, theme: TEST_THEME, reducedMotion: false };
      for (let k = 0; k < 200; k++) renderWake(state, view, ctx);
      const perFrame = best(5, () => {
        const frames = 300;
        const t0 = performance.now();
        for (let k = 0; k < frames; k++) {
          pilotStep(state, rng);
          renderWake(state, view, ctx);
        }
        const both = performance.now() - t0;
        const t1 = performance.now();
        for (let k = 0; k < frames; k++) pilotStep(state, rng);
        return (both - (performance.now() - t1)) / frames;
      });
      expect(perFrame, `${perFrame.toFixed(3)} ms a frame`).toBeLessThan(budget * TIME_SLACK);
    });
  }
});
