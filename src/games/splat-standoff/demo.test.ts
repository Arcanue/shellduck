// Splat Standoff's attract preview: a scripted opening that shows the game (a splat, then a block)
// inside the first seconds, bots after it, step plus draw inside the demo budget, and the bytes the
// picker pays for it inside the preview budget (the same measurement as
// src/hub/game-host.preview-budget.test.ts, which covers a game once the catalog lists it).
import { describe, expect, it } from 'vitest';
import type { FrameStats, RootSurface } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../../engine/contracts/index.js';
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
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS, DEMO_STEPS_PER_FRAME, OPENING, SCRIPT_GAP, SPLAT_DEMO, SplatDemoRun } from './demo.js';
import { splatStandoff } from './engine.js';
import { REVEAL_HOLD_ATTRACT, T_DONE, T_LAND } from './module-state.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('splat-standoff attract demo', () => {
  it('is a custom demo at a valid rate with 3–5 seeds', () => {
    expect(SPLAT_DEMO.kind).toBe('custom');
    expect(demoFps(SPLAT_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_FPS * DEMO_STEPS_PER_FRAME).toBe(splatStandoff.meta.simHz);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
  });

  it('opens on a round anyone can follow: a splat inside four seconds, then a block', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new SplatDemoRun({ width: 44, height: 18 }, seed);
      const view = surface(44, 18);
      const draw = (): string => {
        run.draw(view, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        return view.toText();
      };
      // Start spots, then the first plans; the splat has landed and is named on screen.
      const toSplat = Math.ceil((2 * (SCRIPT_GAP + 1) + T_LAND + 2) / DEMO_STEPS_PER_FRAME);
      for (let i = 0; i < toSplat; i++) run.step();
      expect(toSplat / DEMO_FPS).toBeLessThan(4);
      expect(run.state.phase).toBe('reveal');
      expect(run.state.last?.sides).toMatchObject([{ action: 'shoot', target: 3, result: 'hit' }, { action: 'shoot', target: 2, result: 'miss', hurt: true }]);
      const splat = draw();
      expect(splat).toContain(' SPLAT! ');
      expect(splat).toContain('Pink shot at 4: SPLAT!');
      // Both ducks' feathers are on the preview, and the hit shows on them.
      expect(splat).toMatch(/Blue ◆◆◇/);
      expect(splat).toMatch(/Pink ◆◆◆/);
      // The second round: the same shot thuds into a Brace.
      const toThunk = Math.ceil((T_DONE + REVEAL_HOLD_ATTRACT + SCRIPT_GAP + 1 + T_LAND + 2) / DEMO_STEPS_PER_FRAME);
      for (let i = 0; i < toThunk; i++) run.step();
      expect((toSplat + toThunk) / DEMO_FPS).toBeLessThan(9);
      expect(run.state.last?.sides).toMatchObject([{ action: 'shoot', result: 'blocked' }, { action: 'brace', chipped: true }]);
      expect(draw()).toContain(' THUNK! ');
      expect(run.state.history).toHaveLength(2);
    }
    expect(OPENING).toHaveLength(3);
  });

  it('hands over to bots and keeps playing to the end of the loop', () => {
    const run = new SplatDemoRun({ width: 44, height: 18 }, DEMO_SEEDS[1]!);
    for (let i = 0; i < (DEMO_LOOP_MS / 1000) * DEMO_FPS; i++) run.step();
    expect(run.state.history.length).toBeGreaterThanOrEqual(5);
    expect(run.finished).toBe(false);
    // A different seed plays a different match after the opening.
    const other = new SplatDemoRun({ width: 44, height: 18 }, DEMO_SEEDS[2]!);
    for (let i = 0; i < (DEMO_LOOP_MS / 1000) * DEMO_FPS; i++) other.step();
    expect(JSON.stringify(other.state.history)).not.toBe(JSON.stringify(run.state.history));
  });

  for (const [w, h] of [
    [32, 11],
    [44, 18],
    [60, 28],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(splatStandoff, view, { theme: TEST_THEME, frames: 40 });
      const report = runDemoHeadless(splatStandoff, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }

  // The picker's slot at each window size, presented as the hub presents a preview.
  for (const [width, height] of [
    [120, 40],
    [160, 48],
    [200, 60],
  ] as const) {
    const slot = demoSlot({ width, height });
    it(`stays inside the picker's preview byte budget at ${width}×${height} (slot ${slot.width}×${slot.height})`, () => {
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
      const viewport = rect(width - slot.width - 4, 6, slot.width, slot.height);
      const demo = startDemo({ game: splatStandoff, clock, display: previewDisplay(display, () => viewport), viewport, theme: DUCK, cpuNow: () => 0 });
      demo.start();
      const SECONDS = 60;
      for (let ms = 0; ms < SECONDS * 1000; ms += 1000 / 60) clock.advance(1000 / 60);
      demo.stop();
      expect(demo.stats.loops).toBeGreaterThanOrEqual(1);
      const budget = previewByteBudget(slot);
      const avg = (bytes: readonly number[]): number => bytes.reduce((a, b) => a + b, 0) / Math.max(1, bytes.length);
      let worst = 0;
      for (let from = 0; from + 15_000 <= SECONDS * 1000; from += 1000) worst = Math.max(worst, avg(sent.filter((f) => f.at >= from && f.at < from + 15_000).map((f) => f.bytes)));
      expect(sent.length).toBeGreaterThan(100);
      expect(avg(sent.map((f) => f.bytes))).toBeLessThanOrEqual(budget.avgBytes);
      expect(worst).toBeLessThanOrEqual(budget.avgBytes);
      expect(Math.max(...sent.map((f) => f.bytes))).toBeLessThanOrEqual(budget.peakBytes);
    });
  }
});
