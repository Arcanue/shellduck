import { describe, expect, it } from 'vitest';
import type { RootSurface } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS, SWEEP_DEMO, SweepDemoRun, demoDifficulty } from './demo.js';
import { bugSweeper } from './engine.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('bug-sweeper attract demo', () => {
  it('is a custom demo at a valid rate, loop length and seed count', () => {
    expect(SWEEP_DEMO.kind).toBe('custom');
    expect(demoFps(SWEEP_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_FPS).toBeGreaterThanOrEqual(8);
    expect(DEMO_FPS).toBeLessThanOrEqual(15);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
    expect(DEMO_LOOP_MS).toBeLessThanOrEqual(30_000);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
  });

  it('opens on the first reveal and its cascade inside the first second', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new SweepDemoRun({ width: 60, height: 20 }, seed);
      expect(run.state.board.w).toBe(bugSweeper.init(seed, { mode: 'attract', seats: [], viewport: { width: 60, height: 20 }, options: { difficulty: demoDifficulty(seed) }, perks: [] }).board.w);
      for (let f = 0; f < DEMO_FPS; f++) run.step();
      expect(run.state.board.status).toBe('playing');
      expect(run.state.board.opened).toBeGreaterThan(1);
    }
  });

  it('plays sensibly: flags only bugs, never reveals a bug it deduced, and clears small boards inside the loop', () => {
    let cleared = 0;
    for (const seed of DEMO_SEEDS) {
      const run = new SweepDemoRun({ width: 80, height: 24 }, seed);
      const frames = (DEMO_LOOP_MS / 1000) * DEMO_FPS;
      for (let f = 0; f < frames && !run.finished; f++) {
        run.step();
        const b = run.state.board;
        for (let i = 0; i < b.state.length; i++) if (b.state[i] === 2 && b.status === 'playing') expect(b.bug[i], `seed ${seed} flag at ${i}`).toBe(true);
      }
      if (run.state.board.status === 'won') cleared++;
      if (demoDifficulty(seed) === 'beginner') expect(run.finished, `seed ${seed}`).toBe(true);
    }
    expect(cleared).toBeGreaterThanOrEqual(2);
  });

  it('is a pure function of the seed and the size', () => {
    const a = new SweepDemoRun({ width: 48, height: 14 }, DEMO_SEEDS[1]!);
    const b = new SweepDemoRun({ width: 48, height: 14 }, DEMO_SEEDS[1]!);
    for (let i = 0; i < 60; i++) {
      a.step();
      b.step();
    }
    expect(a.state).toEqual(b.state);
  });

  for (const [w, h] of [
    [32, 11],
    [48, 14],
    [80, 24],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      // Warm-up first, so the measurement is of jitted code like a long-running picker.
      runDemoHeadless(bugSweeper, view, { theme: TEST_THEME, frames: 60, index: 3 });
      for (const index of [1, 3]) {
        const report = runDemoHeadless(bugSweeper, view, { theme: TEST_THEME, index });
        expect(report.frameMs.length).toBeGreaterThan(50);
        expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
        // Occasional GC pauses are tolerated by the runner (strikes), so only a sliver may run over.
        expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
      }
    });
  }

  it('draws the demo the same way twice', () => {
    const a = surface(48, 14);
    const b = surface(48, 14);
    runDemoHeadless(bugSweeper, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(bugSweeper, b, { theme: TEST_THEME, frames: 150, index: 2 });
    expect(a.toText()).toBe(b.toText());
  });
});
