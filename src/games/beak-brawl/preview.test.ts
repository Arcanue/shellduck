/**
 * The picker preview: the attract demo run by the engine's real demo runner (title card, dissolve,
 * runs, title cards between seeds) in each slot the picker gives a preview, presented through the
 * cell presenter with GPU-terminal caps. The rule is the hub's (src/hub/preview.ts
 * previewByteBudget, measured the same way by scripts/gate/c7-budget.mts): frames that carried
 * bytes average at most FRAME_BUDGETS.hubIdle (4 KB) over any 15 seconds, and no frame is larger
 * than a repaint of the slot at 20 bytes a cell. The hub also reduces a preview's colours to 5 bits
 * a channel; this test does not, so the numbers here are the upper bound.
 *
 * And the cost: a demo frame (its steps and its draw) inside the runner's 2 ms budget.
 */

import { describe, expect, it } from 'vitest';
import type { FrameStats, RootSurface } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../../engine/contracts/index.js';
import type { GameDisplay } from '../../engine/game/display.js';
import { DEMO_FRAME_BUDGET_MS, DEMO_MIN_FPS, demoBudgetMs, demoFps, startDemo } from '../../engine/game/demo.js';
import { manualClock } from '../../engine/loop/index.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DUCK } from '../../tui/themes/index.js';
import { BEAK_BRAWL_DEMO, DEMO_SEEDS } from './demo.js';
import { beakBrawl } from './engine.js';
import { brawlBot, initBrawl } from './module-state.js';
import { renderBrawl } from './surface-render.js';
import { drawCtx, makeView, stepWith } from './test-view.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

/** The preview slot of the picker in an 80 × 24, 100 × 30, 120 × 40, 160 × 48 and 200 × 60 window (demoSlot). */
const SLOTS = [
  [32, 11],
  [44, 18],
  [44, 24],
  [60, 28],
  [60, 36],
] as const;
/** The hub's rule (src/hub/preview.ts PREVIEW_PEAK_BYTES_PER_CELL). */
const PEAK_BYTES_PER_CELL = 20;
const AVG_BYTES = FRAME_BUDGETS.hubIdle.bytesPerFrame;
const SECONDS = 60;
const WINDOW_MS = 15_000;

function measure(width: number, height: number) {
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root: RootSurface = createSurface({ size: { width: width + 8, height: height + 8 }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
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
  const errors: unknown[] = [];
  const demo = startDemo({ game: beakBrawl, clock, display, viewport: rect(4, 4, width, height), theme: DUCK, cpuNow: () => 0, onError: (e) => void errors.push(e) });
  demo.start();
  for (let ms = 0; ms < SECONDS * 1000; ms += 1000 / 60) clock.advance(1000 / 60);
  demo.stop();
  const avg = (bytes: readonly number[]): number => bytes.reduce((a, b) => a + b, 0) / Math.max(1, bytes.length);
  const within = (from: number): number[] => sent.filter((f) => f.at >= from && f.at < from + WINDOW_MS).map((f) => f.bytes);
  let worst = 0;
  for (let from = 0; from + WINDOW_MS <= SECONDS * 1000; from += 1000) worst = Math.max(worst, avg(within(from)));
  return { demo, errors, frames: sent.length, gate: within(2000), avg: avg(sent.map((f) => f.bytes)), worst, max: Math.max(0, ...sent.map((f) => f.bytes)) };
}

describe('beak brawl: the picker preview', () => {
  it('is a bot demo at 12 frames a second, one seed for each pairing', () => {
    expect(BEAK_BRAWL_DEMO.kind).toBe('bot');
    expect(demoFps(BEAK_BRAWL_DEMO)).toBe(12);
    expect(DEMO_SEEDS).toHaveLength(4);
    expect(beakBrawl.demo).toBe(BEAK_BRAWL_DEMO);
  });

  for (const [width, height] of SLOTS) {
    it(`${width}×${height}: moves, loops, and stays inside the preview's byte budget`, () => {
      const m = measure(width, height);
      const detail = `${m.frames} frames, avg ${Math.round(m.avg)} B, gate window ${Math.round(m.gate.reduce((a, b) => a + b, 0) / Math.max(1, m.gate.length))} B over ${m.gate.length} frames, worst 15 s ${Math.round(m.worst)} B, max ${m.max} B`;
      expect(m.errors, detail).toEqual([]);
      expect(m.demo.staticReason, detail).toBeUndefined();
      expect(m.demo.stats.loops, detail).toBeGreaterThanOrEqual(1);
      expect(m.demo.stats.overBudgetFrames, detail).toBe(0);
      // A preview that went still would pass every byte check with no frames at all.
      expect(m.gate.length, detail).toBeGreaterThan((WINDOW_MS / 1000) * (DEMO_MIN_FPS / 2));
      expect(m.worst, detail).toBeLessThanOrEqual(AVG_BYTES);
      expect(m.avg, detail).toBeLessThanOrEqual(AVG_BYTES);
      expect(m.max, detail).toBeLessThanOrEqual(width * height * PEAK_BYTES_PER_CELL);
    });
  }

  it('a demo frame (five steps and a draw) costs a small part of the 2 ms budget', () => {
    const state = initBrawl(DEMO_SEEDS[0]!, { mode: 'attract' });
    const view = makeView(60, 36);
    const ctx = drawCtx({ mode: 'attract' });
    const frame = (): void => {
      for (let k = 0; k < 5; k++) stepWith(state, brawlBot(state, 0), brawlBot(state, 1));
      renderBrawl(state, view, ctx);
    };
    for (let i = 0; i < 60; i++) frame();
    const n = 240;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) frame();
    const ms = (performance.now() - t0) / n;
    // The largest slot gets 4.2 ms; the smallest 2. A shared machine gets headroom, not a looser budget.
    expect(demoBudgetMs({ width: 60, height: 36 })).toBeGreaterThan(4);
    expect(ms).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
  });
});
