/**
 * What Featherstorm costs, measured the way scripts/gate/c7-budget.mts measures the hub: frames
 * through the real cell presenter with GPU-terminal caps, bytes per frame against the rung's target
 * (FRAME_BUDGETS.gpu: 64 KiB at 30 fps, 200 KiB hard cap), CPU per frame against engine.md §8
 * (sim ≤ 1 ms, raster ≤ 1 ms, encode ≤ 0.5 ms at 160×48), and the picker preview against
 * `previewByteBudget` exactly as src/hub/game-host.preview-budget.test.ts does (which runs this game
 * too once the catalog lists it).
 *
 * Measured here on the machine that wrote it (truecolor, the autopilot's whole level at 30 fps):
 *   120×40: 10.2 KB a frame on average, 23.1 KB at worst.   200×60: 19.7 KB, 43.7 KB at worst.
 *   A full turn at keyboard speed: 17.5 KB at worst at 120×40, 31.4 KB at 200×60.
 *   160×48: sim 0.002 ms, raster 0.07 ms, encode 0.07 ms (medians).
 *   Preview: at worst 2.8, 4.8 and 5.6 KB a frame over 15 s in the 44×24, 60×28 and 60×36 slots.
 */

import { describe, expect, it } from 'vitest';
import type { FrameStats, RenderCtx, RootSurface, Size } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, createRng, rect } from '../../engine/contracts/index.js';
import type { GameDisplay } from '../../engine/game/display.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { startDemo } from '../../engine/game/index.js';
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
import { featherstormBot } from './bot.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_RUN_STEPS, DEMO_SEEDS, DEMO_STAGES, DEMO_STEPS_PER_FRAME, FEATHERSTORM_DEMO, FeatherstormDemoRun } from './demo.js';
import { DETAIL_COARSE, DETAIL_FULL, DETAIL_LEVELS, DETAIL_SPECS, DETAIL_TUNING, createDetail, observeDetail } from './detail.js';
import { featherstorm } from './engine.js';
import { drainFeatherstorm, initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { detailLevelOf, renderFeatherstorm, resetDetailLadders } from './surface-render.js';
import { bench, stand } from './test-bench.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const TARGET = FRAME_BUDGETS.gpu.bytesPerFrame;
const HARD_CAP = FRAME_BUDGETS.gpu.hardCapBytes;
const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const p95 = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * 0.95))] ?? 0;
const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);

function ctx(over: Partial<RenderCtx> = {}): RenderCtx {
  return { alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over };
}

/** A window with the game filling it, and the presenter a GPU terminal gets. */
function stage(width: number, height: number, depth: 'truecolor' | '256' = 'truecolor') {
  const caps = testCaps({ colorDepth: depth });
  const root = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: depth }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter({ caps, quantizer: createQuantizer(depth), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
  presenter.present(root, { fence: false });
  return { root, present: (): number => presenter.present(root, { fence: false }).bytes };
}

/** The autopilot's whole level at 30 fps (two steps a frame) unless told otherwise, every frame's cost. */
function playThrough(width: number, height: number, depth: 'truecolor' | '256' = 'truecolor', detail: number = DETAIL_FULL, stepsPerFrame = 2) {
  const { root, present } = stage(width, height, depth);
  const state = initFeatherstorm(1, {});
  const rng = createRng(1);
  const bytes: number[] = [];
  const sim: number[] = [];
  const raster: number[] = [];
  const encode: number[] = [];
  for (let f = 0; f < 2800 / stepsPerFrame && state.endT < 90; f++) {
    const t0 = performance.now();
    for (let k = 0; k < stepsPerFrame; k++) {
      const input = featherstormBot(state, 0, 'normal', rng);
      stepFeatherstorm(state, input === null ? [] : [{ player: 0, input }]);
      drainFeatherstorm(state);
    }
    const t1 = performance.now();
    renderFeatherstorm(state, root, ctx({ timeMs: f * (1000 / 30) }), { detail });
    const t2 = performance.now();
    bytes.push(present());
    const t3 = performance.now();
    sim.push((t1 - t0) / stepsPerFrame);
    raster.push(t2 - t1);
    encode.push(t3 - t2);
  }
  return { state, bytes, sim, raster, encode };
}

// CPU-heavy but deterministic: an explicit timeout, so a loaded full run does not hit vitest's 5 s default (CR-03). Budgets are unchanged.
describe('bytes per frame in play', { timeout: 60_000 }, () => {
  it.each([
    [120, 40, 12, 32],
    [200, 60, 20, 48],
  ] as const)('%i×%i: the whole level stays inside the 64 KiB target, with room to spare', (w, h, avgKb, maxKb) => {
    const run = playThrough(w, h);
    expect(run.state.phase).toBe('won');
    expect(run.bytes.length).toBeGreaterThan(900);
    const worst = Math.max(...run.bytes);
    // No frame over the rung's target, so the presenter's frame cap never has to hold one back.
    expect(worst, `worst frame ${kb(worst)} KB`).toBeLessThanOrEqual(TARGET);
    expect(worst).toBeLessThan(HARD_CAP);
    // And pinned well under it, so growth is noticed (measured: 10.2 / 23.1 KB and 19.7 / 43.7 KB).
    expect(kb(mean(run.bytes)), 'average').toBeLessThan(avgKb);
    expect(kb(worst), 'worst').toBeLessThan(maxKb);
  });

  it('costs less on a 256-colour terminal: indexed colours are shorter', () => {
    const rgb = playThrough(120, 40, 'truecolor');
    const indexed = playThrough(120, 40, '256');
    expect(mean(indexed.bytes)).toBeLessThan(mean(rgb.bytes) * 0.85);
  });

  it('on a slow link the coarsest detail fits the SSH and slow-terminal rungs (16 KB at 20 fps, 8 KB at 15 fps)', () => {
    // Frames 50 ms and more apart are what takes the detail ladder down (DETAIL_TUNING.slowMs), so
    // these rungs are drawn at the coarsest level. Measured worst frames: 4.2 KB at 80×24 and
    // 7.7 KB at 120×40 in truecolor; 3.0 and 6.0 KB in 256 colours.
    expect(1000 / FRAME_BUDGETS.ssh.fps).toBeGreaterThan(DETAIL_TUNING.slowMs);
    expect(1000 / FRAME_BUDGETS.slow.fps).toBeGreaterThan(DETAIL_TUNING.slowMs);
    for (const [w, h] of [[80, 24], [120, 40]] as const) {
      const ssh = playThrough(w, h, 'truecolor', DETAIL_COARSE, 60 / FRAME_BUDGETS.ssh.fps);
      expect(ssh.state.phase).toBe('won');
      expect(Math.max(...ssh.bytes), `${w}×${h} at 20 fps: ${kb(Math.max(...ssh.bytes))} KB`).toBeLessThanOrEqual(FRAME_BUDGETS.ssh.bytesPerFrame);
      const slow = playThrough(w, h, 'truecolor', DETAIL_COARSE, 60 / FRAME_BUDGETS.slow.fps);
      expect(slow.state.phase).toBe('won');
      expect(Math.max(...slow.bytes), `${w}×${h} at 15 fps: ${kb(Math.max(...slow.bytes))} KB`).toBeLessThanOrEqual(FRAME_BUDGETS.slow.bytesPerFrame);
    }
  });

  it.each([
    [120, 40],
    [200, 60],
  ] as const)('%i×%i: a full turn at keyboard speed, and at mouse speed, stays inside the target in every room', (w, h) => {
    for (const [x, y] of [[3, 6.5], [10, 6], [18.5, 4], [18.5, 15.5]] as const) {
      for (const perFrame of [8, 56, 192]) {
        const { root, present } = stage(w, h);
        const state = bench();
        stand(state, x, y, 0);
        renderFeatherstorm(state, root, ctx(), { detail: DETAIL_FULL });
        present();
        for (let a = perFrame; a < 4096; a += perFrame) {
          state.player.angle = a;
          // What the step would have recorded: two steps a frame.
          state.player.turned = Math.min(192, perFrame >> 1);
          renderFeatherstorm(state, root, ctx(), { detail: DETAIL_FULL });
          const bytes = present();
          expect(bytes, `${x},${y} turning ${perFrame} a frame at ${a}: ${kb(bytes)} KB`).toBeLessThanOrEqual(TARGET);
        }
      }
    }
  });

  it('a frame that changed nothing sends nothing, and a one-unit turn sends little', () => {
    const { root, present } = stage(200, 60);
    const state = bench();
    stand(state, 10, 6, 1000);
    renderFeatherstorm(state, root, ctx(), { detail: DETAIL_FULL });
    present();
    renderFeatherstorm(state, root, ctx({ timeMs: 5000 }), { detail: DETAIL_FULL });
    expect(present()).toBe(0);
    const bytes: number[] = [];
    for (let a = 1001; a < 1001 + 512; a++) {
      state.player.angle = a;
      state.player.turned = 1;
      renderFeatherstorm(state, root, ctx(), { detail: DETAIL_FULL });
      bytes.push(present());
    }
    // Measured: 5.1 KB on average in this, the busiest room, at 200×60.
    expect(kb(mean(bytes))).toBeLessThan(9);
    expect(Math.max(...bytes)).toBeLessThan(TARGET / 2);
  });
});

// CPU-heavy but deterministic: an explicit timeout, so a loaded full run does not hit vitest's 5 s default (CR-03). Budgets are unchanged.
describe('CPU per frame (engine.md §8, at 160×48)', { timeout: 60_000 }, () => {
  it('simulates, rasterises and encodes inside the per-frame budget', () => {
    playThrough(80, 24);
    const run = playThrough(160, 48);
    // Medians: a shared machine's hiccups are not the game's cost. Measured 0.002 / 0.07 / 0.07 ms.
    expect(median(run.sim), 'sim').toBeLessThan(1 * TIME_SLACK);
    expect(median(run.raster), 'raster').toBeLessThan(1 * TIME_SLACK);
    expect(median(run.encode), 'encode').toBeLessThan(0.5 * TIME_SLACK);
    // The whole frame leaves most of a 60 Hz tick free even at the 95th percentile.
    expect(p95(run.sim) * 2 + p95(run.raster) + p95(run.encode)).toBeLessThan(8 * TIME_SLACK);
  });
});

// CPU-heavy but deterministic: an explicit timeout, so a loaded full run does not hit vitest's 5 s default (CR-03). Budgets are unchanged.
describe('the detail ladder', { timeout: 60_000 }, () => {
  /** Feeds frames `gapMs` apart for `forMs` and returns the levels seen, in order of first appearance. */
  function feed(d: ReturnType<typeof createDetail>, clock: { t: number }, gapMs: number, forMs: number): number[] {
    const seen: number[] = [];
    for (const end = clock.t + forMs; clock.t < end; clock.t += gapMs) {
      const level = observeDetail(d, clock.t);
      if (seen[seen.length - 1] !== level) seen.push(level);
    }
    return seen;
  }

  it('lowers resolution a step at a time: softer texels, every second column, then whole cells', () => {
    expect(DETAIL_SPECS).toHaveLength(DETAIL_LEVELS);
    expect(DETAIL_SPECS.map((s) => s.lodBias)).toEqual([0, 1, 4, 4]);
    expect(DETAIL_SPECS.map((s) => s.stride)).toEqual([1, 1, 2, 2]);
    expect(DETAIL_SPECS.map((s) => s.cellRows)).toEqual([false, false, false, true]);
  });

  it('steps down under load, one level a second at most, and back up once frames are on time again', () => {
    const d = createDetail();
    const clock = { t: 0 };
    // 30 fps: nothing happens.
    expect(feed(d, clock, 33, 5000)).toEqual([DETAIL_FULL]);
    // 12 fps: down to the coarsest, one step at a time, never faster than the cooldown.
    const changes: number[] = [];
    let level = d.level;
    for (const end = clock.t + 6000; clock.t < end; clock.t += 80) {
      const now = observeDetail(d, clock.t);
      if (now !== level) {
        expect(now).toBe(level + 1);
        changes.push(clock.t);
        level = now;
      }
    }
    expect(level).toBe(DETAIL_COARSE);
    for (let i = 1; i < changes.length; i++) expect(changes[i]! - changes[i - 1]!).toBeGreaterThanOrEqual(DETAIL_TUNING.downCooldownMs);
    // Load gone: it climbs back, one step per stretch of on-time frames, to full detail.
    const up = feed(d, clock, 33, 4 * DETAIL_TUNING.climbMs + 2000);
    expect(up).toEqual([DETAIL_COARSE, 2, 1, DETAIL_FULL]);
  });

  it('waits twice as long before climbing again when a climb did not hold', () => {
    const d = createDetail(1);
    const clock = { t: 0 };
    feed(d, clock, 33, DETAIL_TUNING.climbMs + 200);
    expect(d.level).toBe(DETAIL_FULL);
    feed(d, clock, 80, 1200);
    expect(d.level).toBe(1);
    expect(d.climbWaitMs).toBe(DETAIL_TUNING.climbMs * 2);
    feed(d, clock, 33, DETAIL_TUNING.climbMs + 500);
    expect(d.level).toBe(1);
    feed(d, clock, 33, DETAIL_TUNING.climbMs);
    expect(d.level).toBe(DETAIL_FULL);
  });

  it('ignores gaps that are not frames: a pause, a hidden window', () => {
    const d = createDetail();
    const clock = { t: 0 };
    for (let i = 0; i < 40; i++) {
      observeDetail(d, clock.t);
      clock.t += 2000;
    }
    expect(d.level).toBe(DETAIL_FULL);
  });

  it('the renderer keeps a ladder per view, driven by when it is asked to draw', () => {
    resetDetailLadders();
    const s = createSurface({ size: { width: 80, height: 24 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    const state = bench();
    let t = 0;
    for (; t < 3000; t += 100) renderFeatherstorm(state, s, ctx({ timeMs: t }));
    expect(detailLevelOf(s)).toBeGreaterThan(DETAIL_FULL);
    const lowered = detailLevelOf(s);
    for (const end = t + 4 * DETAIL_TUNING.climbMs + 1000; t < end; t += 33) renderFeatherstorm(state, s, ctx({ timeMs: t }));
    expect(detailLevelOf(s)).toBe(DETAIL_FULL);
    expect(lowered).toBeLessThanOrEqual(DETAIL_COARSE);
    // The preview never asks the ladder: its quality is fixed.
    resetDetailLadders();
    for (t = 0; t < 3000; t += 100) renderFeatherstorm(state, s, ctx({ timeMs: t, mode: 'attract' }));
    expect(detailLevelOf(s)).toBe(DETAIL_FULL);
  });

  it('a lower level costs fewer bytes for the same turn', () => {
    const cost = (detail: number): number => {
      const { root, present } = stage(200, 60);
      const state = bench();
      stand(state, 10, 6, 0);
      renderFeatherstorm(state, root, ctx(), { detail });
      present();
      const bytes: number[] = [];
      for (let a = 8; a < 4096; a += 8) {
        state.player.angle = a;
        state.player.turned = 4;
        renderFeatherstorm(state, root, ctx(), { detail });
        bytes.push(present());
      }
      return mean(bytes);
    };
    const full = cost(DETAIL_FULL);
    const coarse = cost(DETAIL_COARSE);
    expect(coarse).toBeLessThan(full * 0.7);
  });
});

// ─── The picker preview ──────────────────────────────────────────────────────────────────────────

const SECONDS = 40;
const GATE_WINDOW_MS = 15_000;

function previewRun(width: number, height: number) {
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root: RootSurface = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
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
  const slot: Size = demoSlot({ width, height });
  const viewport = rect(width - slot.width - 4, 6, slot.width, slot.height);
  const demo = startDemo({ game: featherstorm, clock, display: previewDisplay(display, () => viewport), viewport, theme: DUCK, cpuNow: () => 0 });
  demo.start();
  for (let ms = 0; ms < SECONDS * 1000; ms += 1000 / 60) clock.advance(1000 / 60);
  demo.stop();
  const within = (from: number): number[] => sent.filter((f) => f.at >= from && f.at < from + GATE_WINDOW_MS).map((f) => f.bytes);
  let worstAvg = 0;
  for (let from = 0; from + GATE_WINDOW_MS <= SECONDS * 1000; from += 1000) worstAvg = Math.max(worstAvg, mean(within(from)));
  return { slot, loops: demo.stats.loops, frames: sent.length, gateFrames: within(2000).length, gateAvg: mean(within(2000)), worstAvg, max: Math.max(0, ...sent.map((f) => f.bytes)) };
}

// CPU-heavy but deterministic: an explicit timeout, so a loaded full run does not hit vitest's 5 s default (CR-03). Budgets are unchanged.
describe('the picker preview', { timeout: 60_000 }, () => {
  it.each([
    [120, 40],
    [160, 48],
    [200, 60],
  ] as const)('in a %i×%i hub: within the preview average over any 15 seconds, one slot repaint at most', (w, h) => {
    const m = previewRun(w, h);
    const budget = previewByteBudget(m.slot);
    expect(m.loops).toBeGreaterThanOrEqual(1);
    // It moves: at least 4 frames a second carry bytes in the gate's window.
    expect(m.gateFrames).toBeGreaterThanOrEqual((GATE_WINDOW_MS / 1000) * 4);
    expect(m.gateAvg, `gate window average ${Math.round(m.gateAvg)} B`).toBeLessThanOrEqual(budget.avgBytes);
    expect(m.worstAvg, `worst 15 s average ${Math.round(m.worstAvg)} B`).toBeLessThanOrEqual(budget.avgBytes);
    expect(m.max, `largest frame ${m.max} B`).toBeLessThanOrEqual(budget.peakBytes);
    // Measured 2.8–5.6 KB (truecolor, coarse texels): pinned at 70 % of the budget so growth is noticed.
    expect(m.worstAvg).toBeLessThan(budget.avgBytes * 0.7);
  });

  it('steps and draws inside the preview CPU budget', () => {
    expect(demoFps(FEATHERSTORM_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_STEPS_PER_FRAME * DEMO_FPS).toBe(60);
    for (const [w, h] of [[32, 11], [44, 24]] as const) {
      const view = createSurface({ size: { width: w, height: h }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
      const r = runDemoHeadless(featherstorm, view, { index: 0, frames: DEMO_FPS * 20, theme: TEST_THEME });
      expect(r.frameMs.length).toBeGreaterThan(DEMO_FPS * 10);
      expect(median(r.frameMs), `${w}×${h} median frame`).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(r), `${w}×${h} frames over budget`).toBeLessThanOrEqual(Math.ceil(r.frameMs.length * 0.05));
    }
  });

  it.each(DEMO_SEEDS.map((seed, i) => [seed, DEMO_STAGES[seed % DEMO_STAGES.length]!, i] as const))('seed %i opens at the %s and walks a believable stretch inside its loop', (seed, stage) => {
    const view = createSurface({ size: { width: 44, height: 24 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    const demo = new FeatherstormDemoRun({ width: 44, height: 24 }, seed);
    expect(DEMO_STAGES[demo.stage]).toBe(stage);
    const st = demo.state;
    expect(st.phase).toBe('play');
    const start = { x: st.player.x, y: st.player.y, pops: st.pops };
    const rooms = new Set<number>([st.zone]);
    let walked = 0;
    let frames = 0;
    let texts = 0;
    let last = '';
    while (!demo.finished && frames < 2000) {
      const before = { x: st.player.x, y: st.player.y };
      demo.step();
      walked += Math.hypot(st.player.x - before.x, st.player.y - before.y) / 65536;
      rooms.add(st.zone);
      demo.draw(view, { timeMs: frames * (1000 / DEMO_FPS), theme: TEST_THEME, reducedMotion: false });
      const text = view.toText();
      if (text !== last) texts++;
      last = text;
      frames++;
    }
    // It ends by itself inside the loop length the spec declares.
    expect(demo.finished).toBe(true);
    expect(frames * (1000 / DEMO_FPS)).toBeLessThanOrEqual(DEMO_LOOP_MS);
    expect(frames * DEMO_STEPS_PER_FRAME).toBeLessThanOrEqual(DEMO_RUN_STEPS + DEMO_STEPS_PER_FRAME);
    // Believable: it goes somewhere (rooms apart), meets pests and pops some, and is not soaked at once.
    expect(walked, 'tiles walked').toBeGreaterThan(8);
    expect(rooms.size, 'rooms visited').toBeGreaterThanOrEqual(2);
    expect(st.pops - start.pops, 'pests popped').toBeGreaterThanOrEqual(1);
    expect(st.phase === 'lost' ? st.frame : 9999, 'not soaked in the first ten seconds').toBeGreaterThan(600);
    expect(texts, 'frames that changed').toBeGreaterThan(frames / 3);
    // The preview shows the run and its fluff bar, never a card of the game's or the goal line.
    expect(view.toText()).not.toMatch(/PAUSED|Goal|Move or fire/);
  });

  it('is the same run every time for a seed, and declares a loop the hub can cycle', () => {
    const a = new FeatherstormDemoRun({ width: 44, height: 24 }, 0xf1);
    const b = new FeatherstormDemoRun({ width: 60, height: 36 }, 0xf1);
    for (let i = 0; i < 120; i++) {
      a.step();
      b.step();
    }
    expect(b.state).toEqual(a.state);
    expect(FEATHERSTORM_DEMO.kind).toBe('custom');
    expect(new Set(DEMO_SEEDS.map((s) => s % DEMO_STAGES.length)).size).toBe(DEMO_STAGES.length);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
  });
});
