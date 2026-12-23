import { describe, expect, it } from 'vitest';
import type { RootSurface } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS, SUDOKU_DEMO, SudokuDemoRun, demoDifficulty } from './demo.js';
import { sudoku } from './engine.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('sudoku attract demo', () => {
  it('is a custom demo at a valid rate, loop length and seed count', () => {
    expect(SUDOKU_DEMO.kind).toBe('custom');
    expect(demoFps(SUDOKU_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_FPS).toBeGreaterThanOrEqual(8);
    expect(DEMO_FPS).toBeLessThanOrEqual(15);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
    expect(DEMO_LOOP_MS).toBeLessThanOrEqual(30_000);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
    for (const seed of DEMO_SEEDS) expect(['easy', 'medium']).toContain(demoDifficulty(seed));
  });

  it('opens straight on a puzzle and fills its first digit inside the first second', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new SudokuDemoRun({ width: 60, height: 20 }, seed);
      expect(run.state.phase).toBe('play');
      const filled = run.state.values.filter((v) => v > 0).length;
      for (let f = 0; f < DEMO_FPS; f++) run.step();
      expect(run.state.values.filter((v) => v > 0).length, `seed ${seed}`).toBeGreaterThan(filled);
    }
  });

  it('plays sensibly: only right digits, and solves every preview puzzle inside the loop', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new SudokuDemoRun({ width: 80, height: 24 }, seed);
      const frames = (DEMO_LOOP_MS / 1000) * DEMO_FPS;
      let f = 0;
      for (; f < frames && !run.finished; f++) {
        run.step();
        const st = run.state;
        for (let i = 0; i < 81; i++) if (st.values[i]! > 0) expect(st.values[i], `seed ${seed} cell ${i}`).toBe(st.solution[i]);
      }
      expect(run.state.phase, `seed ${seed}`).toBe('over');
      expect(run.finished, `seed ${seed}`).toBe(true);
      expect(run.state.mistakes).toBe(0);
      expect(run.state.hintsUsed).toBe(0);
    }
  });

  it('is a pure function of the seed and the size', () => {
    const a = new SudokuDemoRun({ width: 48, height: 14 }, DEMO_SEEDS[1]!);
    const b = new SudokuDemoRun({ width: 48, height: 14 }, DEMO_SEEDS[1]!);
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
      runDemoHeadless(sudoku, view, { theme: TEST_THEME, frames: 60, index: 3 });
      for (const index of [0, 1]) {
        const report = runDemoHeadless(sudoku, view, { theme: TEST_THEME, index });
        expect(report.frameMs.length).toBeGreaterThan(50);
        expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
        expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
      }
    });
  }

  it('draws the demo the same way twice', () => {
    const a = surface(48, 14);
    const b = surface(48, 14);
    runDemoHeadless(sudoku, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(sudoku, b, { theme: TEST_THEME, frames: 150, index: 2 });
    expect(a.toText()).toBe(b.toText());
  });
});
