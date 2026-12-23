import { describe, expect, it } from 'vitest';
import type { RootSurface } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS } from './demo.js';
import { tokenMuncher } from './engine.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('token-muncher attract preview', () => {
  it('is the hard autopilot playing the real game, muted, on a new seed each loop', () => {
    const demo = tokenMuncher.demo;
    expect(demo.kind).toBe('bot');
    if (demo.kind !== 'bot') return;
    expect(demo.level).toBe('hard');
    expect(demoFps(demo)).toBe(DEMO_FPS);
    expect(demo.loopMs).toBe(DEMO_LOOP_MS);
    expect(new Set(DEMO_SEEDS).size).toBe(DEMO_SEEDS.length);
  });

  it('plays the maze from the first frame (no title screen) and keeps playing through a loop', () => {
    const view = surface(44, 22);
    const report = runDemoHeadless(tokenMuncher, view, { theme: TEST_THEME });
    expect(report.finished).toBe(true);
    const t = view.toText();
    expect(t).not.toContain('to start');
    expect(t).toContain('SCORE');
  });

  for (const [w, h] of [
    [32, 11],
    [44, 22],
    [60, 28],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(tokenMuncher, view, { theme: TEST_THEME, frames: 60 });
      // Wall time: a busy machine only makes a run slower, so up to three runs are made.
      let report = runDemoHeadless(tokenMuncher, view, { theme: TEST_THEME, index: 1 });
      for (let i = 1; i < 3 && !(report.meanFrameMs < DEMO_FRAME_BUDGET_MS * TIME_SLACK && framesOver(report) <= Math.ceil(report.frameMs.length * 0.05)); i++) {
        report = runDemoHeadless(tokenMuncher, view, { theme: TEST_THEME, index: 1 });
      }
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    }, 30_000);
  }

  it('draws the demo the same way twice', () => {
    const a = surface(44, 22);
    const b = surface(44, 22);
    runDemoHeadless(tokenMuncher, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(tokenMuncher, b, { theme: TEST_THEME, frames: 150, index: 2 });
    for (let y = 0; y < 22; y++) for (let x = 0; x < 44; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });
});
