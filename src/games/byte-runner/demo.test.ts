import { describe, expect, it } from 'vitest';
import type { BotLevel, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { PLANS, choosePlan, runnerBot } from './bot.js';
import { BYTE_RUNNER_DEMO, DEMO_FPS, DEMO_LINGER_STEPS, DEMO_LOOP_MS, DEMO_SEEDS, RunnerDemoRun, decodeTape, demoLevel, encodeTape, recordDemoTape } from './demo.js';
import { DEMO_TAPES } from './demo-tapes.js';
import { byteRunner } from './engine.js';
import { LEVELS } from './levels.js';
import { Btn } from './module-keymap.js';
import { INTRO_SKIP, SIM_HZ, initRunner, stepRunner } from './module-state.js';

const seat = (level: BotLevel): readonly SeatInfo[] => [{ kind: 'bot', name: 'Bot', level }];

function surface(width: number, height: number, glyphTier: 0 | 1 = 1): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('autopilot', () => {
  it('starts the run, waits on the level card a moment, never acts while paused', () => {
    const rng = createRng(1);
    const st = initRunner(1, { mode: 'solo' });
    expect(runnerBot(st, 0, 'normal', rng)).toEqual({ b: Btn.go });
    stepRunner(st, [{ player: 0, input: { b: Btn.go } }]);
    expect(runnerBot(st, 0, 'normal', rng)).toBeNull();
    while (st.phaseFrames < INTRO_SKIP + 30) stepRunner(st, []);
    expect(runnerBot(st, 0, 'normal', rng)).toEqual({ b: Btn.go });
    st.paused = true;
    expect(runnerBot(st, 0, 'normal', rng)).toBeNull();
  });

  it('does not change the state it looks at', () => {
    const st = runSimulation({ game: byteRunner, seed: 4, steps: 900, opts: { seats: seat('hard') } }).state;
    const before = canonicalHash(st);
    for (const level of ['easy', 'normal', 'hard'] as const) for (let i = 0; i < 5; i++) choosePlan(st.g, level, createRng(i));
    expect(canonicalHash(st)).toBe(before);
  });

  it('plays sensibly: ships all four levels inside two minutes at normal, collecting bits and stomping bugs', () => {
    const r = runSimulation({ game: byteRunner, seed: 0x5b8d, steps: 120 * SIM_HZ, opts: { seats: seat('normal') } });
    const result = r.events.find((e) => e.event.type === 'result')?.event;
    expect(result).toMatchObject({ type: 'result', outcome: 'win' });
    if (result?.type !== 'result') throw new Error('unreachable');
    expect(result.stats?.['levels']).toBe(4);
    expect(result.stats?.['bits']).toBeGreaterThan(80);
    expect(result.stats?.['stomps']).toBeGreaterThan(5);
    expect(result.stats?.['deaths']).toBeLessThanOrEqual(2);
  }, 30_000);

  it('keeps a decision cheap enough for the preview', () => {
    const st = runSimulation({ game: byteRunner, seed: 2, steps: 600, opts: { seats: seat('normal') } }).state;
    const rng = createRng(3);
    for (let i = 0; i < 20; i++) choosePlan(st.g, 'normal', rng);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) choosePlan(st.g, 'normal', rng);
    // Every candidate plays forward through the real physics. The preview decides every third step
    // (about once a frame), so a decision must leave most of the 2 ms frame for the drawing.
    // A shared CI computer gets twice the time, like the other timing tests (tui/testing/perf.test.ts).
    expect((performance.now() - t0) / 100).toBeLessThan(process.env.CI !== undefined ? 3 : 1.5);
    expect(PLANS.length).toBeLessThanOrEqual(12);
  });
});

describe('attract-mode demo', () => {
  it('is a custom demo at a valid rate and loop length, one seed per level', () => {
    expect(BYTE_RUNNER_DEMO.kind).toBe('custom');
    expect(demoFps(BYTE_RUNNER_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_LOOP_MS).toBeGreaterThanOrEqual(20_000);
    expect(DEMO_LOOP_MS).toBeLessThanOrEqual(30_000);
    expect(DEMO_SEEDS.length).toBe(LEVELS.length);
    expect(new Set(DEMO_SEEDS.map(demoLevel)).size).toBe(LEVELS.length);
  });

  // CR-02: the live planner made the preview too costly on a busy machine; the preview replays tapes.
  it('replays a recorded tape for every preview seed, matching a fresh live recording', () => {
    for (const seed of DEMO_SEEDS) {
      const tape = DEMO_TAPES[seed];
      expect(tape, `no tape for seed ${seed.toString(16)}`).toBeDefined();
      // A mismatch means the physics or the planner changed: re-record (see demo-tapes.ts).
      expect(recordDemoTape(seed), `stale tape for seed 0x${seed.toString(16)}`).toBe(tape);
      const taped = new RunnerDemoRun({ width: 60, height: 20 }, seed);
      const live = new RunnerDemoRun({ width: 60, height: 20 }, seed, { live: true });
      while (!taped.finished || !live.finished) {
        if (!taped.finished) taped.step();
        if (!live.finished) live.step();
      }
      expect(canonicalHash(taped.state)).toBe(canonicalHash(live.state));
      expect(taped.sent).toEqual(live.sent);
    }
  }, 30_000);

  it('never runs the planner while replaying a tape', () => {
    const seed = DEMO_SEEDS[2]!;
    const run = new RunnerDemoRun({ width: 60, height: 20 }, seed);
    // The planner draws from the run's rng to break ties: make any use of it throw.
    (run as unknown as { rng: unknown }).rng = new Proxy({}, { get: () => { throw new Error('the planner ran'); } });
    while (!run.finished) run.step();
    expect(['clear', 'over']).toContain(run.state.phase);
  });

  it('codes tapes compactly and reads back what it wrote', () => {
    const codes = ['e', 'e', 'e', 'f', 'e', '.', '.', 'a', 'b', 'c', 'd'];
    expect(encodeTape(codes)).toBe('e3fe.2abcd');
    expect(decodeTape(encodeTape(codes))).toEqual(codes);
    expect(() => decodeTape('e3x')).toThrow(/bad demo tape/);
  });

  it('opens already running in its level, with no ready screen or level card', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new RunnerDemoRun({ width: 60, height: 20 }, seed);
      expect(run.state.phase).toBe('play');
      expect(run.state.g.levelIndex).toBe(demoLevel(seed));
      const x0 = run.state.g.player.x;
      for (let f = 0; f < 3 * DEMO_FPS; f++) run.step();
      expect(run.state.g.player.x, `seed ${seed.toString(16)}`).toBeGreaterThan(x0 + 15);
    }
  });

  it('ends every seed inside the loop: on the results card after a deploy, or on the game-over card', () => {
    const loopFrames = (DEMO_LOOP_MS / 1000) * DEMO_FPS;
    let deployed = 0;
    for (const seed of DEMO_SEEDS) {
      const run = new RunnerDemoRun({ width: 60, height: 20 }, seed);
      let frames = 0;
      while (!run.finished && frames < loopFrames + 2) {
        run.step();
        frames++;
      }
      expect(run.finished, `seed ${seed.toString(16)}`).toBe(true);
      expect(['clear', 'over', 'play', 'dying', 'portal']).toContain(run.state.phase);
      if (run.state.phase === 'clear') {
        expect(run.state.phaseFrames).toBeGreaterThanOrEqual(DEMO_LINGER_STEPS);
        deployed++;
      }
    }
    // Every preview shows the deploy portal and the results card.
    expect(deployed).toBe(DEMO_SEEDS.length);
  });

  it('is a pure function of the seed, and never reports a result, record or achievement', () => {
    const a = new RunnerDemoRun({ width: 44, height: 18 }, DEMO_SEEDS[1]!);
    const b = new RunnerDemoRun({ width: 80, height: 24 }, DEMO_SEEDS[1]!);
    for (let i = 0; i < 90; i++) {
      a.step();
      b.step();
    }
    expect(canonicalHash(a.state)).toBe(canonicalHash(b.state));
    expect(a.state.attract).toBe(true);
    expect(a.state.events).toEqual([]);
  });

  it('draws its level with no prompts to press anything (attract mode), at glyph tier 0 too', () => {
    for (const tier of [1, 0] as const) {
      const view = surface(60, 20, tier);
      const run = new RunnerDemoRun({ width: 60, height: 20 }, DEMO_SEEDS[0]!);
      for (let i = 0; i < 24; i++) run.step();
      run.draw(view, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      const text = view.toText();
      expect(text).toMatch(/SCORE|1\/4/);
      expect(text).not.toMatch(/Space|Enter|click/);
    }
  });

  for (const [w, h] of [
    [32, 11],
    [48, 14],
    [80, 24],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      // A warm-up loop first, so the measurement is of jitted code like a long-running picker.
      runDemoHeadless(byteRunner, view, { theme: TEST_THEME, frames: 60 });
      const report = runDemoHeadless(byteRunner, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS);
      // Occasional GC pauses are tolerated by the runner (strikes), so only a sliver may run over.
      expect(report.overBudget).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }

  it('draws the demo the same way twice', () => {
    const a = surface(48, 14);
    const b = surface(48, 14);
    runDemoHeadless(byteRunner, a, { theme: TEST_THEME, frames: 150, index: 2 });
    runDemoHeadless(byteRunner, b, { theme: TEST_THEME, frames: 150, index: 2 });
    expect(a.toText()).toBe(b.toText());
    for (let y = 0; y < 14; y++) for (let x = 0; x < 48; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });
});
