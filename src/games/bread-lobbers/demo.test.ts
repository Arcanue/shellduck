// The attract preview: every seed opens with an aimed throw whose crater is open within seconds,
// the bots then play on, and the whole thing stays inside the preview's budgets: step and draw in
// 2 ms a frame, and the picker's byte budget (4 KB a frame on average) in the slot the hub gives it.
import { describe, expect, it } from 'vitest';
import type { FrameStats, RootSurface, Size } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../../engine/contracts/index.js';
import type { GameDisplay } from '../../engine/game/display.js';
import { DEMO_FRAME_BUDGET_MS, DEMO_MAX_FPS, DEMO_MIN_FPS, demoFps, runDemoHeadless, startDemo } from '../../engine/game/demo.js';
import { canonicalHash } from '../../engine/game/sim.js';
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
import { DUCK } from '../../tui/themes/index.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS, DEMO_STEPS_PER_FRAME, LOB_DEMO, LobDemoRun, OPENING_AIM_AT, OPENING_FIRE_AT } from './demo.js';
import { planBest } from './bot.js';
import { breadLobbers } from './engine.js';
import { SIM_HZ } from './rules.js';
import { SHAPES } from './terrain.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

const solid = (cells: Uint8Array): number => cells.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0);
const SLOT: Size = { width: 44, height: 24 };
/** Seconds into a run by which the opening throw's crater must be open. */
const CRATER_BY_S = 3;

describe('bread-lobbers attract demo', () => {
  it('is a custom demo at a rate the picker allows, with seeds for every kind of bank and 2, 3 and 4 ducks', () => {
    expect(LOB_DEMO.kind).toBe('custom');
    expect(breadLobbers.demo).toBe(LOB_DEMO);
    expect(demoFps(LOB_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_FPS).toBeGreaterThanOrEqual(DEMO_MIN_FPS);
    expect(DEMO_FPS).toBeLessThanOrEqual(DEMO_MAX_FPS);
    expect(DEMO_STEPS_PER_FRAME).toBe(SIM_HZ / DEMO_FPS);
    expect(Number.isInteger(DEMO_STEPS_PER_FRAME)).toBe(true);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
    expect(DEMO_LOOP_MS).toBeLessThanOrEqual(30_000);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
    expect(new Set(DEMO_SEEDS).size).toBe(DEMO_SEEDS.length);
    const runs = DEMO_SEEDS.map((seed) => new LobDemoRun(SLOT, seed).state);
    expect(new Set(runs.map((st) => st.seats))).toEqual(new Set([2, 3, 4]));
    expect(new Set(runs.map((st) => SHAPES[st.shape])).size).toBe(SHAPES.length);
  });

  it.each(DEMO_SEEDS.map((seed) => [`0x${seed.toString(16)}`, seed] as const))(
    `seed %s: the aim shows in the first half second, the bread is thrown by the first second, and its crater is open inside ${CRATER_BY_S} s, on a duck`,
    (_name, seed) => {
      const run = new LobDemoRun(SLOT, seed);
      const st = run.state;
      expect(st.phase).toBe('aim'); // no how-to-play card in a preview
      const before = solid(st.cells);
      const thrower = st.turn;
      let aimedAt = -1;
      let thrownAt = -1;
      let craterAt = -1;
      let doneAt = -1;
      for (let frame = 1; frame <= CRATER_BY_S * DEMO_FPS * 3 && doneAt < 0; frame++) {
        run.step();
        if (aimedAt < 0 && st.aimedAt >= 0) aimedAt = frame;
        if (thrownAt < 0 && st.phase === 'flight') thrownAt = frame;
        if (craterAt < 0 && solid(st.cells) < before - 20) craterAt = frame;
        if (st.last !== null && st.last.done) doneAt = frame;
      }
      expect(aimedAt, 'the dotted arc').toBeGreaterThan(0);
      expect(aimedAt / DEMO_FPS).toBeLessThanOrEqual(0.5);
      expect(thrownAt).toBeGreaterThan(aimedAt); // the aim is on screen for a moment before the throw
      expect(thrownAt / DEMO_FPS).toBeLessThanOrEqual(1);
      expect(craterAt, 'a crater').toBeGreaterThan(thrownAt);
      expect(craterAt / DEMO_FPS).toBeLessThanOrEqual(CRATER_BY_S);
      const rec = st.last!;
      expect(rec.seat).toBe(thrower);
      // It was aimed: it hurt another duck, and nobody else.
      expect(rec.damage.some((v, i) => v >= 15 && i !== thrower), `damage ${rec.damage.join('/')}`).toBe(true);
      expect(rec.damage[thrower]).toBe(0);
    },
  );

  it('the opening is on the engine\'s clock: the aim shows at step 12 and stays up until the throw at step 24', () => {
    expect(OPENING_AIM_AT).toBe(12);
    expect(OPENING_FIRE_AT).toBe(24);
    expect(OPENING_FIRE_AT / SIM_HZ).toBeLessThan(1);
    const run = new LobDemoRun(SLOT, DEMO_SEEDS[0]!);
    for (let i = 0; i < 4; i++) run.step();
    expect(run.state.turnFrames).toBe(12);
    expect(run.state.aimedAt).toBe(-1);
    run.step();
    expect(run.state.aimedAt).toBe(OPENING_AIM_AT);
    // The arc is on screen for four frames of the preview before the bread flies.
    for (let i = 0; i < 3; i++) run.step();
    expect(run.state.phase).toBe('aim');
    run.step();
    expect(run.state.phase).toBe('flight');
  });

  it('the opening throw is the planner\'s best, however its thinking was spread', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new LobDemoRun(SLOT, seed);
      const best = planBest(run.state, run.state.turn);
      for (let i = 0; i < 5; i++) run.step();
      const d = run.state.ducks[run.state.turn]!;
      expect({ angle: d.angle, power: d.power, weapon: d.weapon }).toEqual(best);
    }
  });

  it('after the opening the bots play on: several turns and more craters inside one loop, with nobody stuck', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new LobDemoRun(SLOT, seed);
      const before = solid(run.state.cells);
      const frames = (DEMO_LOOP_MS / 1000) * DEMO_FPS;
      let longestWait = 0;
      let wait = 0;
      let lastTurn = run.state.turnCount;
      for (let i = 0; i < frames; i++) {
        run.step();
        if (run.state.turnCount !== lastTurn || run.state.phase !== 'aim') wait = 0;
        else wait++;
        lastTurn = run.state.turnCount;
        longestWait = Math.max(longestWait, wait);
      }
      expect(run.state.turnCount, `seed ${seed}`).toBeGreaterThanOrEqual(4);
      expect(before - solid(run.state.cells)).toBeGreaterThan(150);
      // No duck stands aiming for more than two seconds of preview.
      expect(longestWait / DEMO_FPS).toBeLessThanOrEqual(2);
      expect(run.finished).toBe(false);
    }
  });

  it('a preview left running plays round after round', () => {
    const run = new LobDemoRun(SLOT, DEMO_SEEDS[1]!);
    for (let i = 0; i < 240 * DEMO_FPS && run.state.round < 2; i++) run.step();
    expect(run.state.round).toBe(2);
  });

  it('the same seed is the same preview, step for step, and drawing it changes nothing', () => {
    const a = new LobDemoRun(SLOT, DEMO_SEEDS[2]!);
    const b = new LobDemoRun({ width: 60, height: 36 }, DEMO_SEEDS[2]!);
    const view = surface(60, 36);
    for (let i = 0; i < 150; i++) {
      a.step();
      b.step();
      b.draw(view, { timeMs: i * 100, theme: TEST_THEME, reducedMotion: false });
      if (i % 10 === 0) expect(canonicalHash(b.state), `frame ${i}`).toBe(canonicalHash(a.state));
    }
    expect(canonicalHash(b.state)).toBe(canonicalHash(a.state));
  });

  it('draws the action in every preview slot the picker has: the thrower and the bread are in view', () => {
    for (const [w, h] of [
      [28, 14],
      [44, 24],
      [52, 28],
      [60, 36],
    ] as const) {
      const run = new LobDemoRun({ width: w, height: h }, DEMO_SEEDS[0]!);
      const view = surface(w, h);
      run.step();
      run.step();
      run.draw(view, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      const hp = String(run.state.ducks[run.state.turn]!.hp);
      expect(view.toText(), `${w}x${h}`).toContain(hp);
      expect(view.toText()).not.toContain('Space or click');
    }
  });
});

describe('bread-lobbers attract demo: inside the preview budget', () => {
  it(`steps and draws a frame in ${DEMO_FRAME_BUDGET_MS} ms: a whole loop of every seed, bots thinking included`, () => {
    for (const [w, h] of [
      [44, 24],
      [60, 36],
    ] as const) {
      for (let index = 0; index < DEMO_SEEDS.length; index++) {
        const view = surface(w, h);
        // A shared machine can stall any one frame: what must hold is that the demo is not over budget
        // as a habit (the runner's own rule is a window of frames, not one).
        let best: ReturnType<typeof runDemoHeadless> | undefined;
        for (let attempt = 0; attempt < 3 && (best === undefined || framesOver(best) > 2); attempt++) {
          const r = runDemoHeadless(breadLobbers, view, { theme: TEST_THEME, index });
          if (best === undefined || framesOver(r) < framesOver(best)) best = r;
        }
        expect(best!.frameMs.length).toBe((DEMO_LOOP_MS / 1000) * DEMO_FPS);
        expect(framesOver(best!), `seed ${index} at ${w}x${h}: ${framesOver(best!)} frames over, max ${best!.maxFrameMs.toFixed(2)} ms, mean ${best!.meanFrameMs.toFixed(3)} ms`).toBeLessThanOrEqual(2);
        expect(best!.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS / 4 * TIME_SLACK);
      }
    }
  });

  /** The demo in the picker's slot of a `width × height` window, presented as the hub presents a preview. */
  function measure(width: number, height: number): { slot: Size; frames: number; avgBytes: number; worstAvgBytes: number; maxBytes: number; loops: number } {
    const caps = testCaps({ colorDepth: 'truecolor' });
    const root: RootSurface = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
    const hooks = createSinkHooks();
    const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
    presenter.present(root, { fence: false });
    const clock = manualClock();
    const sent: { at: number; bytes: number }[] = [];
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
    const demo = startDemo({ game: breadLobbers, clock, display: previewDisplay(display, () => viewport), viewport, theme: DUCK, cpuNow: () => 0 });
    demo.start();
    const SECONDS = 60;
    for (let ms = 0; ms < SECONDS * 1000; ms += 1000 / 60) clock.advance(1000 / 60);
    demo.stop();
    const avg = (b: readonly number[]): number => b.reduce((x, y) => x + y, 0) / Math.max(1, b.length);
    let worstAvgBytes = 0;
    for (let from = 0; from + 15_000 <= SECONDS * 1000; from += 1000) worstAvgBytes = Math.max(worstAvgBytes, avg(sent.filter((f) => f.at >= from && f.at < from + 15_000).map((f) => f.bytes)));
    return { slot, frames: sent.length, avgBytes: avg(sent.map((f) => f.bytes)), worstAvgBytes, maxBytes: Math.max(0, ...sent.map((f) => f.bytes)), loops: demo.stats.loops };
  }

  it.each([
    [120, 40],
    [160, 48],
    [200, 60],
  ] as const)('in the picker of a %i×%i window: within the bytes the hub allows a preview over any 15 seconds, and never more than a repaint of the slot', (width, height) => {
    const m = measure(width, height);
    const budget = previewByteBudget(m.slot);
    const detail = `slot ${m.slot.width}×${m.slot.height}: ${m.frames} frames, avg ${Math.round(m.avgBytes)} B, worst 15 s ${Math.round(m.worstAvgBytes)} B, max ${m.maxBytes} B`;
    expect(budget.avgBytes).toBeLessThanOrEqual(2 * FRAME_BUDGETS.hubIdle.bytesPerFrame);
    expect(m.loops, detail).toBeGreaterThanOrEqual(2);
    // A preview that went still would pass every byte check with no frames at all.
    expect(m.frames, detail).toBeGreaterThan(60 * (DEMO_MIN_FPS / 2));
    expect(m.avgBytes, detail).toBeLessThanOrEqual(budget.avgBytes);
    expect(m.worstAvgBytes, detail).toBeLessThanOrEqual(budget.avgBytes);
    expect(m.maxBytes, detail).toBeLessThanOrEqual(budget.peakBytes);
  });
});
