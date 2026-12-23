/**
 * What Puddleton Caper costs, measured as Featherstorm's budget test does: frames through the real
 * cell presenter, bytes a frame against the rung's target (FRAME_BUDGETS.gpu: 64 KiB at 30 fps,
 * 200 KiB hard cap), CPU a frame against engine.md §8, the preview against `previewByteBudget`.
 */
import { describe, expect, it } from 'vitest';
import type { FrameStats, RenderCtx, RootSurface, Size } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, createRng, rect, seedRng } from '../../engine/contracts/index.js';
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
import { caperBot } from './bot.js';
import { CAPER_DEMO, DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS, DEMO_STEPS, DEMO_STEPS_PER_FRAME, CaperDemoRun } from './demo.js';
import { DETAIL_COARSE, DETAIL_FULL, DETAIL_PLAIN, DETAIL_TUNING, createDetail, observeDetail } from './detail.js';
import { puddletonCaper } from './engine.js';
import { drainCaper, initCaper, stepCaper } from './module-state.js';
import { addHeat } from './sim-patrol.js';
import { WHO } from './sim-types.js';
import { renderCaper } from './surface-render.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
const sorted = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);
const median = (values: readonly number[]): number => sorted(values)[values.length >> 1] ?? 0;
const p95 = (values: readonly number[]): number => sorted(values)[Math.min(values.length - 1, Math.floor(values.length * 0.95))] ?? 0;
const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);

function ctx(over: Partial<RenderCtx> = {}): RenderCtx {
  return { alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over };
}

function stage(width: number, height: number, depth: 'truecolor' | '256' = 'truecolor') {
  const caps = testCaps({ colorDepth: depth });
  const root = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: depth }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter({ caps, quantizer: createQuantizer(depth), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
  presenter.present(root, { fence: false });
  return { root, present: (): number => presenter.present(root, { fence: false }).bytes };
}

interface Ride {
  readonly story?: number;
  readonly clock?: number;
  readonly heat?: number;
  readonly seconds?: number;
  readonly depth?: 'truecolor' | '256';
  readonly detail?: number;
  readonly fps?: number;
}

/** The autopilot plays; every frame's cost. The cut to a new scene (the first frame) is not counted. */
function ride(width: number, height: number, o: Ride = {}) {
  const { root, present } = stage(width, height, o.depth);
  const stepsPerFrame = 60 / (o.fps ?? 30);
  const state = initCaper(7);
  state.story = o.story ?? 0;
  if (o.clock !== undefined) state.clock = o.clock;
  if (o.heat !== undefined) addHeat(state, o.heat);
  const rng = createRng(seedRng(1));
  const out = { bytes: [] as number[], sim: [] as number[], raster: [] as number[], encode: [] as number[] };
  for (let f = 0; f < ((o.seconds ?? 60) * 60) / stepsPerFrame; f++) {
    const t0 = performance.now();
    for (let k = 0; k < stepsPerFrame; k++) {
      const input = caperBot(state, 0, 'normal', rng);
      stepCaper(state, input === null ? [] : [{ player: 0, input }]);
      drainCaper(state);
    }
    const t1 = performance.now();
    renderCaper(state, root, ctx({ timeMs: f * 33 }), { detail: o.detail ?? DETAIL_FULL });
    const t2 = performance.now();
    const bytes = present();
    const t3 = performance.now();
    if (f < 2) continue;
    out.bytes.push(bytes);
    out.sim.push((t1 - t0) / stepsPerFrame);
    out.raster.push(t2 - t1);
    out.encode.push(t3 - t2);
  }
  return out;
}

describe('bytes per frame in play', { timeout: 60_000 }, () => {
  it.each([
    [80, 23, 'day', { clock: 11 * 60 }],
    [120, 35, 'day', { clock: 11 * 60 }],
    [160, 47, 'day', { clock: 11 * 60 }],
    [160, 47, 'dusk', { clock: 18 * 60 + 20 }],
    [160, 47, 'night, a chase', { clock: 22 * 60, story: 5, heat: 4 }],
  ] as const)('%i×%i by %s: inside the 64 KiB target', (w, h, _name, o) => {
    const run = ride(w, h, o);
    const worst = Math.max(...run.bytes);
    console.info(`caper ${w}x${h} ${_name}: avg ${kb(mean(run.bytes))} p95 ${kb(p95(run.bytes))} max ${kb(worst)} KB; sim ${median(run.sim).toFixed(3)} raster ${median(run.raster).toFixed(3)} encode ${median(run.encode).toFixed(3)} ms`);
    // The run is the same every time, so this is the worst frame, not a lucky one (60.7 KB when written).
    expect(worst, `worst ${kb(worst)} KB`).toBeLessThanOrEqual(FRAME_BUDGETS.gpu.bytesPerFrame);
  });

  it('on slower links the coarsest detail is inside the hard caps of the rungs, and cheaper', () => {
    expect(1000 / FRAME_BUDGETS.ssh.fps).toBeGreaterThan(DETAIL_TUNING.slowMs);
    for (const [w, h] of [[80, 23], [120, 35]] as const) {
      const full = ride(w, h, { clock: 11 * 60, depth: '256', fps: 20 });
      const ssh = ride(w, h, { clock: 11 * 60, depth: '256', detail: DETAIL_COARSE, fps: 20 });
      console.info(`caper ssh ${w}x${h}: full avg ${kb(mean(full.bytes))}, coarse avg ${kb(mean(ssh.bytes))} p95 ${kb(p95(ssh.bytes))} max ${kb(Math.max(...ssh.bytes))} KB`);
      expect(mean(ssh.bytes)).toBeLessThan(mean(full.bytes) * 0.85);
      expect(Math.max(...ssh.bytes)).toBeLessThanOrEqual(FRAME_BUDGETS.ssh.hardCapBytes);
      // A small window is inside the target too; a large one now and then waits for the next frame.
      if (w === 80) expect(Math.max(...ssh.bytes)).toBeLessThanOrEqual(FRAME_BUDGETS.ssh.bytesPerFrame);
    }
  });

  it('a paused game sends nothing', () => {
    const { root, present } = stage(160, 47);
    const state = initCaper(7);
    renderCaper(state, root, ctx());
    present();
    renderCaper(state, root, ctx({ timeMs: 1000 }));
    expect(present()).toBe(0);
  });
});

describe('CPU per frame (engine.md §8, at 160×48)', { timeout: 60_000 }, () => {
  it('simulates, rasterises and encodes inside the per-frame budget', () => {
    ride(80, 23, { seconds: 10 });
    const run = ride(160, 47, { clock: 18 * 60 + 20, story: 5, heat: 3 });
    // Medians: a shared machine's hiccups are not the game's cost.
    expect(median(run.sim), 'sim').toBeLessThan(1 * TIME_SLACK);
    expect(median(run.raster), 'raster').toBeLessThan(1 * TIME_SLACK);
    expect(median(run.encode), 'encode').toBeLessThan(0.5 * TIME_SLACK);
    expect(p95(run.sim) * 2 + p95(run.raster) + p95(run.encode)).toBeLessThan(8 * TIME_SLACK);
  });
});

describe('the detail ladder', () => {
  it('steps down one level at a time when frames are late, and climbs back', () => {
    const d = createDetail();
    let t = 0;
    const seen: number[] = [];
    const feed = (gap: number, ms: number): void => {
      for (const end = t + ms; t < end; t += gap) {
        const level = observeDetail(d, t);
        if (seen[seen.length - 1] !== level) seen.push(level);
      }
    };
    feed(33, 3000);
    feed(80, 6000);
    feed(33, 4 * DETAIL_TUNING.climbMs);
    expect(seen).toEqual([DETAIL_FULL, DETAIL_PLAIN, DETAIL_COARSE, DETAIL_PLAIN, DETAIL_FULL]);
    // A pause is not a late frame.
    const still = createDetail();
    for (let i = 0; i < 40; i++) observeDetail(still, i * 2000);
    expect(still.level).toBe(DETAIL_FULL);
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
  const demo = startDemo({ game: puddletonCaper, clock, display: previewDisplay(display, () => viewport), viewport, theme: DUCK, cpuNow: () => 0 });
  demo.start();
  for (let ms = 0; ms < SECONDS * 1000; ms += 1000 / 60) clock.advance(1000 / 60);
  demo.stop();
  let worst = 0;
  for (let from = 0; from + GATE_WINDOW_MS <= SECONDS * 1000; from += 1000) worst = Math.max(worst, mean(sent.filter((f) => f.at >= from && f.at < from + GATE_WINDOW_MS).map((f) => f.bytes)));
  return { slot, loops: demo.stats.loops, frames: sent.length, worst, max: Math.max(0, ...sent.map((f) => f.bytes)) };
}

describe('the picker preview', { timeout: 60_000 }, () => {
  it.each([
    [120, 40],
    [160, 48],
    [200, 60],
  ] as const)('in a %i×%i hub: inside the preview budget over any 15 seconds, one slot repaint at most', (w, h) => {
    const m = previewRun(w, h);
    const budget = previewByteBudget(m.slot);
    console.info(`caper preview ${w}x${h} slot ${m.slot.width}x${m.slot.height}: worst 15 s ${Math.round(m.worst)} B (budget ${budget.avgBytes}), max ${m.max} B (${budget.peakBytes})`);
    expect(m.loops).toBeGreaterThanOrEqual(1);
    expect(m.frames).toBeGreaterThan(SECONDS * 4);
    expect(m.worst).toBeLessThanOrEqual(budget.avgBytes);
    expect(m.max).toBeLessThanOrEqual(budget.peakBytes);
  });

  it('steps and draws inside the preview CPU budget', () => {
    expect(demoFps(CAPER_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_STEPS_PER_FRAME * DEMO_FPS).toBe(60);
    for (const [w, h] of [[32, 11], [44, 24], [60, 36]] as const) {
      const view = createSurface({ size: { width: w, height: h }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
      const r = runDemoHeadless(puddletonCaper, view, { index: 0, frames: DEMO_FPS * 20, theme: TEST_THEME });
      expect(median(r.frameMs), `${w}×${h} median frame`).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(r), `${w}×${h} frames over budget`).toBeLessThanOrEqual(Math.ceil(r.frameMs.length * 0.05));
    }
  });

  it.each(DEMO_SEEDS)('reel %i: opens on a van sliding round a canal corner, the patrol behind it, and ends inside its loop', (seed) => {
    const demo = new CaperDemoRun({ width: 44, height: 24 }, seed);
    const view = createSurface({ size: { width: 44, height: 24 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    const first = demo.state;
    expect(first.cars.find((c) => c.id === first.player.car)!.kind).toBe(1);
    expect(first.cars.filter((c) => c.who === WHO.PATROL).length).toBeGreaterThanOrEqual(1);
    const shots = new Set<unknown>();
    let slid = 0;
    let frames = 0;
    while (!demo.finished && frames < 2000) {
      demo.step();
      shots.add(demo.state);
      if (demo.state === first) slid = Math.max(slid, demo.state.skids.length);
      demo.draw(view, { timeMs: frames * (1000 / DEMO_FPS), theme: TEST_THEME, reducedMotion: false });
      frames++;
    }
    expect(slid, 'tyre marks in the first shot').toBeGreaterThan(5);
    expect(shots.size).toBe(8);
    expect(demo.finished).toBe(true);
    expect((DEMO_STEPS / 60) * 1000).toBeLessThanOrEqual(DEMO_LOOP_MS);
    expect(view.toText()).not.toMatch(/[A-Za-z0-9]/);
  });
});
