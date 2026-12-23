// The attract preview: the scripted opening shows a bid, raises, a Bluff! call, the reveal and the
// verdict within the preview's first seconds; it then plays on as bots; it stays within the demo
// frame budget; it draws the same way twice.
import { describe, expect, it } from 'vitest';
import type { RootSurface } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoBudgetMs, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_SCRIPT, DEMO_SEEDS, QB_DEMO, QbDemoRun } from './demo.js';
import { quackBluff } from './engine.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('quack-bluff demo', () => {
  it('is a custom demo at 10 fps with a loop and seeds', () => {
    expect(QB_DEMO.kind).toBe('custom');
    expect(demoFps(QB_DEMO)).toBe(DEMO_FPS);
    expect(QB_DEMO.kind === 'custom' ? QB_DEMO.loopMs : 0).toBe(DEMO_LOOP_MS);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(quackBluff.demo).toBe(QB_DEMO);
  });

  for (const seed of DEMO_SEEDS) {
    it(`seed ${seed}: bid, raise, Bluff!, the reveal and the verdict within six seconds, then bots play on`, () => {
      const run = new QbDemoRun({ width: 80, height: 24 }, seed);
      const view = surface(80, 24);
      const seen = new Set<string>();
      let verdictAt = -1;
      for (let f = 0; f < DEMO_FPS * 20; f++) {
        run.step();
        run.draw(view, { timeMs: (f * 1000) / DEMO_FPS, theme: TEST_THEME, reducedMotion: false });
        const t = view.toText();
        if (/Three 4s, bid by/.test(t)) seen.add('bid');
        if (/Four 4s, bid by/.test(t)) seen.add('raise');
        if (/Five 4s, bid by/.test(t)) seen.add('raise again');
        if (/called Bluff! on/.test(t)) seen.add('call');
        if (/Counting 4s and 1s/.test(t)) seen.add('reveal');
        if (/the bid holds|a bluff!/.test(t) && verdictAt < 0) verdictAt = f;
      }
      expect([...seen].sort()).toEqual(['bid', 'call', 'raise', 'raise again', 'reveal']);
      expect(verdictAt).toBeGreaterThan(0);
      expect(verdictAt).toBeLessThan(DEMO_FPS * 6);
      // After the script the bots carry on: a second round gets going.
      expect(run.state.round).toBeGreaterThanOrEqual(2);
      expect(run.state.history.length + run.state.log.length).toBeGreaterThan(DEMO_SCRIPT.length);
    });
  }

  for (const [w, h] of [
    [48, 16],
    [80, 24],
    [120, 40],
  ] as const) {
    it(`runs within the demo frame budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(quackBluff, view, { theme: TEST_THEME, frames: 40 });
      const report = runDemoHeadless(quackBluff, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(Math.max(DEMO_FRAME_BUDGET_MS, demoBudgetMs({ width: w, height: h })) * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }

  it('draws the demo the same way twice', () => {
    const a = surface(80, 24);
    const b = surface(80, 24);
    runDemoHeadless(quackBluff, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(quackBluff, b, { theme: TEST_THEME, frames: 150, index: 2 });
    expect(a.toText()).toBe(b.toText());
    for (let y = 0; y < 24; y++) for (let x = 0; x < 80; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });
});
