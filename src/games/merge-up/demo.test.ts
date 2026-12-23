import { describe, expect, it } from 'vitest';
import type { BotLevel, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BOT_RETRY_STEPS, chooseMove, evaluate, mergeBot } from './bot.js';
import { DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS, MERGE_UP_DEMO, MergeDemoRun, demoBoard } from './demo.js';
import { mergeUp } from './engine.js';
import { maxTile, move } from './logic.js';
import { ANIM_STEPS, initMerge, stepMerge } from './module-state.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const seat = (level: BotLevel): readonly SeatInfo[] => [{ kind: 'bot', name: 'Bot', level }];

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('bot', () => {
  it('waits for each move to settle, keeps going from the goal card, and deals again after the end', () => {
    const rng = createRng(1);
    const st = initMerge(1, {});
    st.anim.age = ANIM_STEPS;
    expect(mergeBot(st, 0, 'normal', rng)).toMatchObject({ kind: 'slide' });
    stepMerge(st, [{ player: 0, input: mergeBot(st, 0, 'normal', rng)! }]);
    expect(mergeBot(st, 0, 'normal', rng)).toBeNull();
    st.paused = true;
    st.anim.age = ANIM_STEPS;
    expect(mergeBot(st, 0, 'hard', rng)).toBeNull();
    st.paused = false;
    st.phase = 'won';
    expect(mergeBot(st, 0, 'hard', rng)).toEqual({ kind: 'go' });
    st.phase = 'over';
    st.overFrames = 0;
    expect(mergeBot(st, 0, 'hard', rng)).toBeNull();
    st.overFrames = BOT_RETRY_STEPS;
    expect(mergeBot(st, 0, 'hard', rng)).toEqual({ kind: 'go' });
  });

  it('only ever picks a move that changes the board, and none when the board is stuck', () => {
    const rng = createRng(2);
    const stuck = [
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ];
    for (const level of ['easy', 'normal', 'hard'] as const) {
      expect(chooseMove(stuck, level, rng)).toBeNull();
      const one = [
        [2, 4, 2, 4],
        [4, 2, 4, 2],
        [2, 4, 2, 4],
        [4, 2, 4, 0],
      ];
      const d = chooseMove(one, level, rng)!;
      expect(move(one, d).changed).toBe(true);
    }
  });

  it('prefers the biggest tile in a corner and free cells', () => {
    const corner = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [256, 64, 16, 4],
    ];
    const middle = [
      [0, 0, 0, 0],
      [0, 64, 0, 0],
      [0, 256, 16, 0],
      [0, 0, 4, 0],
    ];
    expect(evaluate(corner)).toBeGreaterThan(evaluate(middle));
  });

  it('does not change the state it looks at', () => {
    const st = runSimulation({ game: mergeUp, seed: 4, steps: 600, opts: { seats: seat('hard') } }).state;
    const json = (): string => JSON.stringify(st, (_k, v: unknown) => (v instanceof Uint32Array ? [...v] : v));
    const before = json();
    for (const level of ['easy', 'normal', 'hard'] as const) mergeBot(st, 0, level, createRng(3));
    expect(json()).toBe(before);
  });

  it('plays better the harder it is set', () => {
    const score = (level: BotLevel): number =>
      [1, 2, 3].reduce((sum, seed) => {
        const st = runSimulation({ game: mergeUp, seed, steps: 2400, opts: { seats: seat(level) } }).state;
        return sum + st.score + st.best;
      }, 0);
    const easy = score('easy');
    const hard = score('hard');
    expect(hard).toBeGreaterThan(easy);
  });
});

describe('attract-mode demo', () => {
  it('is a custom demo at a valid rate and loop length', () => {
    expect(MERGE_UP_DEMO.kind).toBe('custom');
    expect(demoFps(MERGE_UP_DEMO)).toBe(DEMO_FPS);
    if (MERGE_UP_DEMO.kind !== 'custom') throw new Error('unreachable');
    expect(MERGE_UP_DEMO.seeds.length).toBeGreaterThanOrEqual(3);
    expect(MERGE_UP_DEMO.seeds.length).toBeLessThanOrEqual(5);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
    expect(DEMO_LOOP_MS).toBeLessThanOrEqual(30_000);
  });

  it('opens on a highlight: a new big tile or the goal inside the first three seconds of every seed', () => {
    const tiles = new Set<string>();
    for (const seed of DEMO_SEEDS) {
      const run = new MergeDemoRun({ width: 60, height: 20 }, seed);
      const top = maxTile(run.state.board);
      tiles.add(JSON.stringify(demoBoard(seed)));
      let at = -1;
      for (let frame = 0; frame < 3 * DEMO_FPS && at < 0; frame++) {
        run.step();
        if (run.state.callout !== null && (run.state.callout.tone === 'tile' || run.state.callout.tone === 'goal')) at = frame;
      }
      expect(at, `seed ${seed.toString(16)}`).toBeGreaterThanOrEqual(0);
      expect(maxTile(run.state.board)).toBeGreaterThan(top);
    }
    expect(tiles.size).toBeGreaterThan(2);
  });

  it('plays sensibly for the whole loop: steady moves, never a refused one, the score climbing', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new MergeDemoRun({ width: 60, height: 20 }, seed);
      let bumps = 0;
      for (let frame = 0; frame < (DEMO_LOOP_MS / 1000) * DEMO_FPS && !run.finished; frame++) {
        run.step();
        if (run.state.bump !== null) bumps++;
      }
      expect(bumps, `seed ${seed.toString(16)}`).toBe(0);
      expect(run.state.moves).toBeGreaterThan(50);
      expect(run.state.score).toBeGreaterThan(1000);
      expect(run.state.phase === 'play' || run.state.phase === 'over').toBe(true);
    }
  });

  it('opens the same way for the same seed (a pure function of the seed)', () => {
    const a = new MergeDemoRun({ width: 44, height: 18 }, 0xf00d);
    const b = new MergeDemoRun({ width: 44, height: 18 }, 0xf00d);
    for (let i = 0; i < 60; i++) {
      a.step();
      b.step();
    }
    expect(a.state.board).toEqual(b.state.board);
    expect([...a.state.rng]).toEqual([...b.state.rng]);
  });

  for (const [w, h] of [
    [30, 13],
    [48, 16],
    [80, 24],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      // A warm-up loop first, so the measurement is of jitted code like a long-running picker.
      runDemoHeadless(mergeUp, view, { theme: TEST_THEME, frames: 60 });
      const report = runDemoHeadless(mergeUp, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      // Occasional GC pauses are tolerated by the runner (strikes), so only a sliver may run over.
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }

  it('draws the demo the same way twice', () => {
    const a = surface(48, 16);
    const b = surface(48, 16);
    runDemoHeadless(mergeUp, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(mergeUp, b, { theme: TEST_THEME, frames: 150, index: 2 });
    expect(a.toText()).toBe(b.toText());
    for (let y = 0; y < 16; y++) for (let x = 0; x < 48; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });
});
