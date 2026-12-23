// The picker preview: every run opens with a chain of five bursts rippling across the pond inside
// its first two seconds, the bots then play the round out, and the whole thing stays inside the
// preview's budgets: step and draw in 2 ms a frame, and 4 KB a frame on average in the picker's slot.
import { describe, expect, it } from 'vitest';
import type { FrameStats, RootSurface, Size } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../../engine/contracts/index.js';
import type { GameDisplay } from '../../engine/game/display.js';
import { DEMO_FRAME_BUDGET_MS, DEMO_MAX_FPS, DEMO_MIN_FPS, demoFps, runDemoHeadless, startDemo } from '../../engine/game/demo.js';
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
import { DEMO_CHAIN_COLUMNS, DEMO_CHAIN_ROW, DEMO_FIRST_FUSE, DEMO_FPS, DEMO_LINGER_TICKS, DEMO_LOOP_MS, DEMO_SEEDS, SPLASH_DEMO, SplashDemoRun, wetCount } from './demo.js';
import { splashArena } from './engine.js';
import { CHAIN_TICKS, FX_CHAIN, Phase, TICK_HZ, cellAt } from './rules.js';
import { hashSplash } from './snapshot.js';
import { splashLayout } from './surface-layout.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number, mono = false): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: mono ? 'mono' : 'truecolor' }, measure: defaultMeasure });
}

/** Seconds into a run by which the whole chain has gone off. */
const CHAIN_BY_S = 2;

describe('splash arena attract demo', () => {
  it('is a custom demo at a rate and length the picker allows', () => {
    expect(SPLASH_DEMO.kind).toBe('custom');
    expect(splashArena.demo).toBe(SPLASH_DEMO);
    expect(demoFps(SPLASH_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_FPS).toBe(TICK_HZ);
    expect(DEMO_FPS).toBeGreaterThanOrEqual(DEMO_MIN_FPS);
    expect(DEMO_FPS).toBeLessThanOrEqual(DEMO_MAX_FPS);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
    expect(DEMO_LOOP_MS).toBeLessThanOrEqual(30_000);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
    expect(new Set(DEMO_SEEDS).size).toBe(DEMO_SEEDS.length);
    // The seeds show different ponds.
    expect(new Set(DEMO_SEEDS.map((seed) => new SplashDemoRun(seed).state.layout)).size).toBeGreaterThanOrEqual(2);
  });

  it.each(DEMO_SEEDS.map((seed) => [`0x${seed.toString(16)}`, seed] as const))(
    `seed %s: a chain of five bursts ripples across the pond inside the first ${CHAIN_BY_S} seconds`,
    (_name, seed) => {
      const run = new SplashDemoRun(seed);
      const st = run.state;
      // Straight into play: four bots, no countdown, no card.
      expect(st).toMatchObject({ attract: 1, ducksN: 4, phase: Phase.Play });
      expect(st.seeds.filter((s) => s.y === DEMO_CHAIN_ROW).map((s) => s.x)).toEqual([...DEMO_CHAIN_COLUMNS]);
      /** The tick each seed of the row burst in (the seed is gone and its cell is water). */
      const burstAt: number[] = DEMO_CHAIN_COLUMNS.map(() => -1);
      let chainLabel = 0;
      let mostWet = 0;
      for (let tick = 1; tick <= CHAIN_BY_S * DEMO_FPS; tick++) {
        run.step();
        DEMO_CHAIN_COLUMNS.forEach((x, k) => {
          const there = st.seeds.some((s) => s.x === x && s.y === DEMO_CHAIN_ROW);
          if (burstAt[k]! < 0 && !there && st.wet[cellAt(x, DEMO_CHAIN_ROW)]! > 0) burstAt[k] = tick;
        });
        for (const fx of st.fx) if (fx.kind === FX_CHAIN) chainLabel = Math.max(chainLabel, fx.a);
        mostWet = Math.max(mostWet, wetCount(st));
      }
      // All five went, one after the other, left to right: a ripple, not one flash.
      expect(burstAt[0]).toBe(DEMO_FIRST_FUSE);
      for (let k = 1; k < burstAt.length; k++) expect(burstAt[k]! - burstAt[k - 1]!, `seed ${k + 1} after seed ${k}`).toBe(CHAIN_TICKS);
      expect(burstAt[burstAt.length - 1]! / DEMO_FPS).toBeLessThanOrEqual(CHAIN_BY_S);
      // The pond shows it: the whole row is water at once, and the chain's length is written on it.
      expect(mostWet).toBeGreaterThanOrEqual(11);
      expect(chainLabel).toBe(5);
    },
  );

  it('the ripple is on screen: five different frames in a row, in pixels and in glyph cells', () => {
    for (const mono of [false, true]) {
      const run = new SplashDemoRun(DEMO_SEEDS[0]!);
      const view = surface(60, 28, mono);
      const frames: string[] = [];
      for (let tick = 1; tick <= DEMO_FIRST_FUSE + 5 * CHAIN_TICKS; tick++) {
        run.step();
        run.draw(view, { timeMs: tick * 83, theme: TEST_THEME, reducedMotion: false });
        if (tick >= DEMO_FIRST_FUSE && (tick - DEMO_FIRST_FUSE) % CHAIN_TICKS === 0) frames.push(JSON.stringify(Array.from(view.storage.cells)));
      }
      expect(new Set(frames).size, mono ? 'glyph cells' : 'pixels').toBe(frames.length);
      if (mono) expect(view.toText()).toMatch(/x5/);
    }
  });

  it('after the opening the bots play on: inside one loop they swim, drop seeds of their own, and the tide comes in', () => {
    for (const seed of DEMO_SEEDS) {
      const name = `seed 0x${seed.toString(16)}`;
      const run = new SplashDemoRun(seed);
      const frames = (DEMO_LOOP_MS / 1000) * DEMO_FPS;
      let seedsDropped = 0;
      let last = run.state.seeds.length;
      let tideAt = -1;
      const start = run.state.ducks.map((d) => `${d.x},${d.y}`);
      const visited = run.state.ducks.map(() => new Set<string>());
      for (let i = 1; i <= frames && !run.finished; i++) {
        run.step();
        if (run.state.seeds.length > last) seedsDropped += run.state.seeds.length - last;
        last = run.state.seeds.length;
        if (tideAt < 0 && run.state.sudden !== 0) tideAt = i;
        run.state.ducks.forEach((d, k) => visited[k]!.add(`${d.x},${d.y}`));
      }
      expect(seedsDropped, name).toBeGreaterThanOrEqual(3);
      expect(visited.filter((v, k) => v.size > 3 || !v.has(start[k]!)).length, name).toBeGreaterThanOrEqual(3);
      // The short clock: the tide is in by two thirds of the loop, unless the round was over before.
      if (!run.finished) expect(tideAt, name).toBeGreaterThan(0);
      if (tideAt > 0) expect(tideAt / DEMO_FPS, name).toBeLessThanOrEqual(21);
    }
  });

  it('a run left alone ends by itself a few seconds after its round, and then stays as it is', () => {
    for (const seed of DEMO_SEEDS) {
      const name = `seed 0x${seed.toString(16)}`;
      const run = new SplashDemoRun(seed);
      let ended = -1;
      let i = 0;
      for (; i < 80 * DEMO_FPS && !run.finished; i++) {
        run.step();
        // A winner ends the match (best of one); two ducks soaked together is a drawn round.
        if (ended < 0 && (run.state.phase === Phase.MatchOver || run.state.phase === Phase.RoundOver)) ended = i;
      }
      expect(run.finished, name).toBe(true);
      expect(ended, name).toBeGreaterThan(DEMO_FPS);
      expect(i - ended, name).toBe(DEMO_LINGER_TICKS + 1);
      if (run.state.phase === Phase.MatchOver) expect(run.state.matchWinner, name).toBeGreaterThanOrEqual(0);
      else expect(run.state.roundWinner, name).toBe(-1);
      const hash = hashSplash(run.state);
      run.step();
      expect(hashSplash(run.state)).toBe(hash);
    }
  });

  it('the same seed is the same preview, step for step, whatever the slot; drawing changes nothing', () => {
    const a = new SplashDemoRun(DEMO_SEEDS[2]!);
    const b = SPLASH_DEMO.kind === 'custom' ? (SPLASH_DEMO.create({ width: 60, height: 36 }, DEMO_SEEDS[2]!) as SplashDemoRun) : a;
    const view = surface(60, 36);
    for (let i = 0; i < 200; i++) {
      a.step();
      b.step();
      b.draw(view, { timeMs: i * 83, theme: TEST_THEME, reducedMotion: false });
      if (i % 10 === 0) expect(hashSplash(b.state), `frame ${i}`).toBe(hashSplash(a.state));
    }
    expect(hashSplash(b.state)).toBe(hashSplash(a.state));
    expect(hashSplash(new SplashDemoRun(DEMO_SEEDS[1]!).state)).not.toBe(hashSplash(new SplashDemoRun(DEMO_SEEDS[2]!).state));
  });

  it('draws the whole pond in every slot the picker has, with no HUD, no card and no word for a player', () => {
    // The slots of an 80×24, 100×30, 120×40, 160×48 and 200×60 window.
    for (const [w, h] of [
      [32, 11],
      [44, 18],
      [44, 24],
      [60, 28],
      [60, 36],
    ] as const) {
      const run = new SplashDemoRun(DEMO_SEEDS[0]!);
      const view = surface(w, h);
      for (let i = 0; i < DEMO_FIRST_FUSE + 4; i++) run.step();
      run.draw(view, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      const text = view.toText();
      const lay = splashLayout(w, h, true, false);
      // All 13 × 11 cells are in view, as pixel art from 44 columns up and as marks in the smallest slot.
      expect(lay.pixels, `${w}×${h}`).toBe(w >= 44);
      if (lay.pixels) {
        expect(text, `${w}×${h}`).toMatch(/[▀▄]/u);
        expect(lay.pond.width).toBe(13 * lay.s + 2 * lay.bank);
      } else {
        expect(lay.pond).toMatchObject({ width: 26, height: 11 });
        expect(text, `${w}×${h}`).toMatch(/\*\*/);
        expect(text).toMatch(/[1-4][v^>]|<[1-4]/);
      }
      expect(lay.pond.x + lay.pond.width).toBeLessThanOrEqual(w);
      expect(lay.pond.y + lay.pond.height).toBeLessThanOrEqual(h);
      for (const word of ['You', 'Space', 'Round', 'Controls', 'PAUSED']) expect(text, `${w}×${h}: ${word}`).not.toContain(word);
    }
  });
});

describe('splash arena attract demo: inside the preview budget', () => {
  it(`steps and draws a frame in ${DEMO_FRAME_BUDGET_MS} ms: a whole run of every seed, four hard bots thinking`, () => {
    for (const [w, h] of [
      [44, 24],
      [60, 36],
    ] as const) {
      for (let index = 0; index < DEMO_SEEDS.length; index++) {
        const view = surface(w, h);
        // A shared machine can stall any one frame: what must hold is that the demo is not over
        // budget as a habit (the runner's own rule is a window of frames, not one).
        let best: ReturnType<typeof runDemoHeadless> | undefined;
        for (let attempt = 0; attempt < 3 && (best === undefined || framesOver(best) > 2); attempt++) {
          const r = runDemoHeadless(splashArena, view, { theme: TEST_THEME, index });
          if (best === undefined || framesOver(r) < framesOver(best)) best = r;
        }
        const detail = `seed ${index} at ${w}×${h}: ${framesOver(best!)} frames over, max ${best!.maxFrameMs.toFixed(2)} ms, mean ${best!.meanFrameMs.toFixed(3)} ms`;
        expect(best!.frameMs.length, detail).toBeGreaterThan(8 * DEMO_FPS);
        expect(best!.finished, detail).toBe(true);
        expect(framesOver(best!), detail).toBeLessThanOrEqual(2);
        expect(best!.meanFrameMs, detail).toBeLessThan(DEMO_FRAME_BUDGET_MS / 4 * TIME_SLACK);
      }
    }
  });

  /** The demo in the picker's slot of a `width × height` window, presented as the hub presents a preview. */
  function measure(width: number, height: number): { slot: Size; frames: number; avgBytes: number; worstAvgBytes: number; maxBytes: number; loops: number } {
    const caps = testCaps({ colorDepth: 'truecolor' });
    const root: RootSurface = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
    const hooks = createSinkHooks();
    const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
    // The hub's first frame (its chrome) is not the preview's to pay for.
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
    const demo = startDemo({ game: splashArena, clock, display: previewDisplay(display, () => viewport), viewport, theme: DUCK, cpuNow: () => 0 });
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
  ] as const)('in the picker of a %i×%i window: inside the hub’s bytes for a preview, in every 15 second stretch of a minute', (width, height) => {
    const m = measure(width, height);
    const budget = previewByteBudget(m.slot);
    const detail = `preview ${m.slot.width}×${m.slot.height}: ${m.frames} frames, avg ${Math.round(m.avgBytes)} B, worst 15 s ${Math.round(m.worstAvgBytes)} B, max ${m.maxBytes} B, ${m.loops} loops`;
    // 4 KB a frame, more only for a slot larger than 60×36 (src/hub/preview.ts).
    expect(budget.avgBytes).toBeLessThanOrEqual(2 * FRAME_BUDGETS.hubIdle.bytesPerFrame);
    // The preview is alive: it reaches the end of a run and starts the next within the minute.
    expect(m.loops, detail).toBeGreaterThanOrEqual(1);
    expect(m.frames, detail).toBeGreaterThan(60 * (DEMO_MIN_FPS / 2));
    expect(m.avgBytes, detail).toBeLessThanOrEqual(budget.avgBytes);
    expect(m.worstAvgBytes, detail).toBeLessThanOrEqual(budget.avgBytes);
    expect(m.maxBytes, detail).toBeLessThanOrEqual(budget.peakBytes);
  });
});
