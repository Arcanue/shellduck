import { describe, expect, it } from 'vitest';
import type { BotLevel, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BOT_READY_S, BOT_RETRY_S, CLOUD_HOPPER_DEMO, DEMO_FPS, DEMO_LOOP_MS, DEMO_SEEDS, DEMO_STEPS_PER_FRAME, HopperDemoRun, OPENING_SCORE, demoGiveUp, giveUpScore, hopperBot } from './demo.js';
import { cloudHopper } from './engine.js';
import { initHopper, stepHopper } from './module-state.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const seat = (level: BotLevel): readonly SeatInfo[] => [{ kind: 'bot', name: 'Bot', level }];
const rng = createRng(1);

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('bot', () => {
  it('waits on Get Ready, then starts the run', () => {
    const st = initHopper(1, {});
    expect(hopperBot(st, 0, 'normal', rng)).toBeNull();
    while (st.sim.t < BOT_READY_S) stepHopper(st, []);
    expect(hopperBot(st, 0, 'normal', rng)).toBe('flap');
  });

  it('never acts while paused and waits on the game-over card before flying again', () => {
    const st = initHopper(1, {});
    stepHopper(st, [{ player: 0, input: 'flap' }]);
    st.paused = true;
    expect(hopperBot(st, 0, 'hard', rng)).toBeNull();
    st.paused = false;
    while (!st.over) stepHopper(st, []);
    expect(hopperBot(st, 0, 'hard', rng)).toBeNull();
    while (st.overT < BOT_RETRY_S) stepHopper(st, []);
    expect(hopperBot(st, 0, 'hard', rng)).toBe('flap');
  });

  it('does not change the state it looks at', () => {
    const st = runSimulation({ game: cloudHopper, seed: 4, steps: 600, opts: { seats: seat('hard') } }).state;
    const before = JSON.stringify(st, (_k, v: unknown) => (v instanceof Uint32Array ? [...v] : v));
    for (const level of ['easy', 'normal', 'hard'] as const) hopperBot(st, 0, level, rng);
    expect(JSON.stringify(st, (_k, v: unknown) => (v instanceof Uint32Array ? [...v] : v))).toBe(before);
  });

  it("flies the legacy autopilot's 60 spires at 'hard' on several seeds", () => {
    for (const seed of [1, 2, 3, 0xbeef]) {
      const r = runSimulation({ game: cloudHopper, seed, steps: 120 * 60, opts: { seats: seat('hard') } });
      expect(r.state.sim.phase).toBe('play');
      expect(r.state.sim.score).toBeGreaterThanOrEqual(60);
    }
  });

  it('gives up at a score set by the seed, the run and the level', () => {
    expect(giveUpScore({ seed: 1, run: 0 }, 'hard')).toBe(Number.POSITIVE_INFINITY);
    for (let seed = 0; seed < 200; seed++) {
      const easy = giveUpScore({ seed, run: 0 }, 'easy');
      const normal = giveUpScore({ seed, run: 0 }, 'normal');
      expect(easy).toBeGreaterThanOrEqual(2);
      expect(easy).toBeLessThanOrEqual(5);
      expect(normal).toBeGreaterThanOrEqual(5);
      expect(normal).toBeLessThanOrEqual(11);
      expect(giveUpScore({ seed, run: 0 }, 'normal')).toBe(normal);
    }
    const spread = new Set(Array.from({ length: 50 }, (_, seed) => giveUpScore({ seed, run: 0 }, 'normal')));
    expect(spread.size).toBeGreaterThan(4);
    const runs = new Set(Array.from({ length: 20 }, (_, run) => giveUpScore({ seed: 9, run }, 'normal')));
    expect(runs.size).toBeGreaterThan(2);
  });

  it("crashes at its give-up score at 'normal'", () => {
    const r = runSimulation({ game: cloudHopper, seed: 0xc10d, steps: 30 * 60, opts: { seats: seat('normal') } });
    const result = r.events.find((e) => e.event.type === 'result')?.event;
    expect(result).toMatchObject({ type: 'result', outcome: 'complete', scores: [giveUpScore({ seed: 0xc10d, run: 0 }, 'normal')] });
  });

  it('is deterministic over several runs, restarts included', () => {
    expect(checkDeterminism({ game: cloudHopper, seed: 21, steps: 90 * 60, opts: { seats: seat('easy') } })).toEqual({ ok: true });
  });
});

describe('attract-mode demo', () => {
  it('is a custom demo at a valid rate and loop length', () => {
    expect(CLOUD_HOPPER_DEMO.kind).toBe('custom');
    expect(demoFps(CLOUD_HOPPER_DEMO)).toBe(DEMO_FPS);
    if (CLOUD_HOPPER_DEMO.kind !== 'custom') throw new Error('unreachable');
    expect(CLOUD_HOPPER_DEMO.seeds.length).toBeGreaterThanOrEqual(3);
    expect(CLOUD_HOPPER_DEMO.seeds.length).toBeLessThanOrEqual(5);
    expect(CLOUD_HOPPER_DEMO.loopMs).toBeGreaterThanOrEqual(20_000);
    expect(CLOUD_HOPPER_DEMO.loopMs).toBeLessThanOrEqual(30_000);
    expect(DEMO_STEPS_PER_FRAME * DEMO_FPS).toBe(cloudHopper.meta.simHz);
  });

  it('ends every seed in a crash and the game-over card inside the loop', () => {
    const loopFrames = (DEMO_LOOP_MS / 1000) * DEMO_FPS;
    for (const seed of DEMO_SEEDS) {
      const run = new HopperDemoRun({ width: 60, height: 28 }, seed);
      let frames = 0;
      while (!run.finished && frames < loopFrames) {
        run.step();
        frames++;
      }
      expect(run.finished, `seed ${seed.toString(16)}`).toBe(true);
      expect(frames).toBeLessThan(loopFrames - DEMO_FPS);
      expect(run.state.over).toBe(true);
      expect(run.state.sim.score).toBe(demoGiveUp(seed));
    }
  });

  // GM-10: the preview spent its opening on the Get Ready hover and easy spires; no highlight early.
  it('opens on a highlight: the Copper Feather callout inside the first three seconds of every seed', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new HopperDemoRun({ width: 60, height: 28 }, seed);
      expect(run.state.sim.phase).toBe('play');
      expect(run.state.sim.score).toBe(OPENING_SCORE);
      let at = -1;
      for (let frame = 0; frame < 3 * DEMO_FPS && at < 0; frame++) {
        run.step();
        if (run.state.callouts.some((c) => c.text === 'COPPER FEATHER' || c.sub === 'COPPER FEATHER')) at = frame;
      }
      expect(at, `seed ${seed.toString(16)}`).toBeGreaterThanOrEqual(0);
      expect(run.state.sim.score).toBe(OPENING_SCORE + 1);
    }
    // And it is drawn: the callout's text shows in the preview (text fallback at glyph tier 0).
    const run = new HopperDemoRun({ width: 44, height: 18 }, DEMO_SEEDS[0]!);
    const view = createSurface({ size: { width: 44, height: 18 }, caps: { glyphTier: 0, pixelModes: ['cell'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    let seen = false;
    for (let frame = 0; frame < 3 * DEMO_FPS && !seen; frame++) {
      run.step();
      run.draw(view, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      seen = view.toText().includes('COPPER FEATHER');
    }
    expect(seen).toBe(true);
  });

  it('opens the same way for the same seed (a pure function of the seed)', () => {
    const a = new HopperDemoRun({ width: 44, height: 18 }, 0xf00d);
    const b = new HopperDemoRun({ width: 44, height: 18 }, 0xf00d);
    for (let i = 0; i < 30; i++) {
      a.step();
      b.step();
    }
    expect(a.state.sim).toEqual(b.state.sim);
  });

  for (const [w, h] of [
    [32, 11],
    [48, 14],
    [80, 24],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      // A warm-up loop first, so the measurement is of jitted code like a long-running picker.
      runDemoHeadless(cloudHopper, view, { theme: TEST_THEME, frames: 60 });
      // Wall time: a busy machine (the full suite) only makes a run slower, so up to three runs are
      // made and one must hold the same budget (as in Wake Riders' demo test).
      let report = runDemoHeadless(cloudHopper, view, { theme: TEST_THEME, index: 1 });
      for (let i = 1; i < 3 && !(report.meanFrameMs < DEMO_FRAME_BUDGET_MS * TIME_SLACK && framesOver(report) <= Math.ceil(report.frameMs.length * 0.05)); i++) {
        report = runDemoHeadless(cloudHopper, view, { theme: TEST_THEME, index: 1 });
      }
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.finished).toBe(true);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      // Occasional GC pauses are tolerated by the runner (strikes), so only a sliver may run over.
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    }, 30_000);
  }

  it('draws the demo the same way twice', () => {
    const a = surface(48, 14);
    const b = surface(48, 14);
    runDemoHeadless(cloudHopper, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(cloudHopper, b, { theme: TEST_THEME, frames: 150, index: 2 });
    expect(a.toText()).toBe(b.toText());
    for (let y = 0; y < 14; y++) for (let x = 0; x < 48; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });
});
