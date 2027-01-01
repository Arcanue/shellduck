/**
 * What Splat Standoff costs: its frames through the real cell presenter at the three window sizes
 * the hub is checked at, against the byte targets of engine.md §8 (64 KB a frame on a local GPU
 * terminal, down to 8 KB on the slowest tier), and the time a step and a draw take against the
 * 1 ms stage budgets at 160×48.
 *
 * A whole match is played by two bots at 30 fps, drawn as the player in seat 0 sees it: planning
 * with the timer running down, every reveal with its flights and splats, the set and match cards.
 */

import { describe, expect, it } from 'vitest';
import type { RenderCtx } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, createRng } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { splatBot } from './bot.js';
import { NEXT_DELAY, drainSplat, initSplat, stepSplat, type SplatGame, type SplatInput } from './module-state.js';
import { renderSplat } from './surface-render.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

interface Cost {
  /** Bytes of every frame after the first, and the first (a full paint). */
  readonly frames: number[];
  readonly first: number;
  readonly stepMs: number[];
  readonly drawMs: number[];
  readonly state: SplatGame;
}

/** Plays `steps` steps of a bot match (seat 0 drawn as the local player) and measures every frame. */
function play(width: number, height: number, steps: number, seed = 7): Cost {
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
  presenter.present(root, { fence: false });
  // The play view as `sudocade play` gives it: the window less the hint bar and the sidebar strip.
  const view = root.view({ x: 0, y: 0, width: width - 3, height: height - 1 });
  const state = initSplat(seed, { mode: 'vs-ai', options: { howto: 'off', planSeconds: 15 } });
  const rngs = [createRng(seed), createRng(seed + 1)];
  const ctx = (frame: number): RenderCtx => ({ alpha: 0, frame, player: 0, mode: 'vs-ai', timeMs: (frame * 1000) / 30, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu' });
  const frames: number[] = [];
  const stepMs: number[] = [];
  const drawMs: number[] = [];
  let first = 0;
  for (let f = 0; f < steps; f++) {
    const inputs: { player: number; input: SplatInput }[] = [];
    // Seat 0 plays as slowly as a person might: its bot waits a few seconds, so the timer is seen running.
    for (const p of [0, 1]) {
      if (p === 0 && state.phaseFrames < 100) continue;
      const input = splatBot(state, p, 'normal', rngs[p]!);
      if (input !== null) inputs.push({ player: p, input });
    }
    if ((state.phase === 'set-over' || state.phase === 'match-over') && state.phaseFrames === NEXT_DELAY + 30) inputs.push({ player: 0, input: { kind: 'next' } });
    const t0 = performance.now();
    stepSplat(state, inputs);
    drainSplat(state);
    const t1 = performance.now();
    renderSplat(state, view, ctx(f));
    const t2 = performance.now();
    stepMs.push(t1 - t0);
    drawMs.push(t2 - t1);
    const bytes = presenter.present(root, { fence: false }).bytes;
    if (f === 0) first = bytes;
    else frames.push(bytes);
  }
  return { frames, first, stepMs, drawMs, state };
}

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
const sorted = (v: readonly number[]): number[] => [...v].sort((a, b) => a - b);
const median = (v: readonly number[]): number => sorted(v)[Math.floor(v.length / 2)] ?? 0;
const p95 = (v: readonly number[]): number => sorted(v)[Math.floor(v.length * 0.95)] ?? 0;
const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);

describe('splat standoff: bytes per frame', () => {
  for (const [width, height] of [
    [80, 24],
    [160, 48],
    [200, 60],
  ] as const) {
    it(`a whole match at ${width}×${height} stays far inside the frame budget`, () => {
      const cost = play(width, height, 6000);
      // The match got somewhere: rounds were revealed and at least one set ended.
      expect(cost.state.history.length + cost.state.match * 10).toBeGreaterThan(8);
      const max = Math.max(...cost.frames);
      // The first frame paints everything; no later frame comes near it or the budget.
      expect(cost.first).toBeLessThan(FRAME_BUDGETS.gpu.bytesPerFrame);
      expect(max, `largest frame ${kb(max)} KB`).toBeLessThan(FRAME_BUDGETS.gpu.bytesPerFrame / 2);
      // Mostly the game stands still: on average a frame is a timer tick or less.
      expect(mean(cost.frames), `mean ${kb(mean(cost.frames))} KB`).toBeLessThan(1024);
      expect(p95(cost.frames), `p95 ${kb(p95(cost.frames))} KB`).toBeLessThan(8 * 1024);
      // Six thousand steps of drawing: about 5 s alone, so a loaded machine needs the room (the byte budgets above are not loosened).
    }, 60_000);
  }

  it('even the slowest tier (8 KB a frame at 15 fps) is not strained at 80×24', () => {
    const cost = play(80, 24, 3000);
    expect(p95(cost.frames)).toBeLessThan(4 * 1024);
    expect(Math.max(...cost.frames)).toBeLessThan(16 * 1024);
  });
});

/**
 * Each frame's cost as the least it took over several passes of the same (deterministic) match. A
 * shared machine preempts the test at random frames, and a pass that was preempted at frame f is not
 * what frame f costs; the same frame in another pass usually was not. The budget stays 1 ms (CR-04).
 */
function steadyCost(passes: readonly (readonly number[])[]): number[] {
  const n = Math.min(...passes.map((p) => p.length));
  return Array.from({ length: n }, (_, f) => Math.min(...passes.map((p) => p[f]!)));
}

describe('splat standoff: time per frame at 160×48', { timeout: 60_000 }, () => {
  it('steps and draws inside the 1 ms stage budgets', () => {
    play(160, 48, 300);
    const runs = [play(160, 48, 3000), play(160, 48, 3000), play(160, 48, 3000)];
    const stepMs = steadyCost(runs.map((r) => r.stepMs));
    const drawMs = steadyCost(runs.map((r) => r.drawMs));
    // Typical frames, and nearly all of them: the bots' thinking steps included.
    expect(median(stepMs), `step median ${median(stepMs).toFixed(3)} ms`).toBeLessThan(TIME_SLACK);
    expect(p95(stepMs), `step p95 ${p95(stepMs).toFixed(3)} ms`).toBeLessThan(TIME_SLACK);
    expect(median(drawMs), `draw median ${median(drawMs).toFixed(3)} ms`).toBeLessThan(TIME_SLACK);
    expect(p95(drawMs), `draw p95 ${p95(drawMs).toFixed(3)} ms`).toBeLessThan(TIME_SLACK);
  });

  it('measures past a busy machine: a frame preempted in one pass is costed by the passes that were not', () => {
    // 3000 frames of 0.3 ms; each pass is preempted (5 ms) at a different 10 % of the frames.
    const pass = (k: number): number[] => Array.from({ length: 3000 }, (_, f) => (f % 10 === k ? 5 : 0.3));
    const passes = [pass(1), pass(4), pass(7)];
    // One pass alone reads the preemption as the game's cost: its p95 is far over the budget.
    expect(p95(passes[0]!)).toBeGreaterThan(1);
    expect(p95(steadyCost(passes))).toBeCloseTo(0.3, 6);
    // A frame that is slow in every pass is the game's real cost and still counts.
    const slow = passes.map((p) => p.map((v, f) => (f % 10 === 0 ? 5 : v)));
    expect(p95(steadyCost(slow))).toBe(5);
  });
});
