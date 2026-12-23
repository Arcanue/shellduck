import { describe, expect, it } from 'vitest';
import type { AnyGameModule, DemoRun, DemoSpec, GameModule, Size } from '../contracts/index.js';
import { rect } from '../contracts/index.js';
import { manualClock } from '../loop/index.js';
import {
  DEMO_BUDGET_CELLS,
  DEMO_BUDGET_RETRY_MS,
  DEMO_BUDGET_STRIKES,
  DEMO_DEFAULT_FPS,
  DEMO_DISSOLVE_FRAMES,
  DEMO_DWELL_MS,
  DEMO_FRAME_BUDGET_MS,
  DEMO_MIN_FPS,
  DEMO_TITLE_MS,
  DEMO_WARMUP_FRAMES,
  createDemoRun,
  demoBudgetMs,
  demoFps,
  demoOpts,
  dissolveShowsDemo,
  isAnimatedDemo,
  runDemoHeadless,
  startDemo,
  type DemoBudgetReport,
  type DemoRunnerOptions,
} from './demo.js';
import { TEST_THEME, fakeDisplay } from './testing/fakes.js';
import { createTextSurface } from './testing/text-surface.js';
import { duel, turnGame, walker, type WalkerInput, type WalkerState } from './testing/toy-games.js';
import { TIME_SLACK } from '../testing/slack.js';

/** A custom demo that records what the runner asks of it. */
function customGame(options: { readonly seeds?: readonly number[]; readonly fps?: number; readonly loopMs?: number; readonly throwAt?: number; readonly finishAt?: number } = {}) {
  const created: { seed: number; size: Size }[] = [];
  let steps = 0;
  const spec: DemoSpec<WalkerInput> = {
    kind: 'custom',
    seeds: options.seeds ?? [5, 6],
    fps: options.fps ?? 10,
    loopMs: options.loopMs ?? 500,
    create(size, seed) {
      created.push({ seed, size });
      let frames = 0;
      const run: DemoRun = {
        step() {
          frames++;
          steps++;
          if (options.throwAt !== undefined && steps === options.throwAt) throw new Error('demo broke');
        },
        draw(view, ctx) {
          view.clear();
          view.text(0, 0, `seed ${seed} frame ${frames} t ${Math.round(ctx.timeMs)}`);
        },
        get finished() {
          return options.finishAt !== undefined && frames >= options.finishAt;
        },
      };
      return run;
    },
  };
  const game: GameModule<WalkerState, WalkerInput> = { ...walker, demo: spec };
  return { game, created, steps: () => steps };
}

function setup(over: Partial<DemoRunnerOptions> & { readonly game?: AnyGameModule } = {}, size = { width: 30, height: 6 }) {
  const clock = manualClock();
  const surface = createTextSurface(size.width + 4, size.height + 2);
  const display = fakeDisplay(surface, { returnStats: false });
  const budgetReports: DemoBudgetReport[] = [];
  const errors: unknown[] = [];
  const demo = startDemo({
    game: walker,
    clock,
    display,
    viewport: rect(2, 1, size.width, size.height),
    theme: TEST_THEME,
    // Free frames unless a test says otherwise.
    cpuNow: () => 0,
    onBudgetExceeded: (r) => budgetReports.push(r),
    onError: (e) => errors.push(e),
    ...over,
  });
  return { clock, surface, display, demo, budgetReports, errors };
}

describe('demo helpers', () => {
  it('clamps the demo rate to 8–15 fps', () => {
    expect(demoFps({ kind: 'bot', seeds: [1] })).toBe(DEMO_DEFAULT_FPS);
    expect(demoFps({ kind: 'bot', seeds: [1], fps: 30 })).toBe(15);
    expect(demoFps({ kind: 'bot', seeds: [1], fps: 2 })).toBe(8);
    expect(demoFps({ kind: 'bot', seeds: [1], fps: 9.6 })).toBe(10);
    expect(demoFps({ kind: 'static' })).toBe(DEMO_DEFAULT_FPS);
  });

  it('animates unless the spec is static or motion is reduced', () => {
    expect(isAnimatedDemo({ kind: 'bot', seeds: [1] }, false)).toBe(true);
    expect(isAnimatedDemo({ kind: 'bot', seeds: [1] }, true)).toBe(false);
    expect(isAnimatedDemo({ kind: 'static' }, false)).toBe(false);
  });

  it('builds attract-mode options with bots, or remote seats for recordings', () => {
    const bots = demoOpts(duel, 'bot', { width: 30, height: 8 }, { speed: 2 }, 'hard');
    expect(bots.mode).toBe('attract');
    expect(bots.seats.map((s) => [s.kind, s.level])).toEqual([
      ['bot', 'hard'],
      ['bot', 'hard'],
    ]);
    expect(bots.options).toEqual({ speed: 2 });
    expect(demoOpts(walker, 'replay', { width: 30, height: 8 }, {}, undefined).seats.map((s) => s.kind)).toEqual(['remote']);
  });

  it('runs whole sim steps per demo frame from an integer accumulator', () => {
    // simHz 30 at 12 fps is 2.5 steps per frame: 2, 3, 2, 3, …
    const game = { ...walker, demo: { kind: 'bot' as const, seeds: [1], fps: 12, loopMs: 1000 } };
    const run = createDemoRun({ game, index: 0, size: { width: 30, height: 8 }, fps: 12, theme: () => TEST_THEME });
    const view = createTextSurface(30, 8);
    const ticks: number[] = [];
    let done = false;
    for (let i = 0; i < 12 && !done; i++) {
      done = run.advance();
      run.draw(view, 0);
      ticks.push(Number(/t=(\d+)/.exec(view.rowText(0))![1]));
    }
    expect(ticks).toEqual([2, 5, 7, 10, 12, 15, 17, 20, 22, 25, 27, 30]);
    expect(done).toBe(true);
  });

  it('replays recordings at their frames with no bots', () => {
    const game: GameModule<WalkerState, WalkerInput> = {
      ...walker,
      demo: { kind: 'replay', fps: 10, loopMs: 1000, recordings: [{ seed: 4, inputs: [{ frame: 0, player: 0, input: 'right' }, { frame: 4, player: 0, input: 'jump' }] }] },
    };
    const run = createDemoRun({ game: game as AnyGameModule, index: 0, size: { width: 30, height: 8 }, fps: 10, theme: () => TEST_THEME });
    const view = createTextSurface(30, 8);
    run.advance();
    run.advance();
    run.draw(view, 0);
    expect(view.rowText(0)).toMatch(/^x=1 t=6 /);
    expect(view.rowText(1).trimEnd()).toBe('attract p0 30x8');
  });

  it('refuses to build a run for a static demo', () => {
    expect(() => createDemoRun({ game: turnGame, index: 0, size: { width: 10, height: 3 }, fps: 12, theme: () => TEST_THEME })).toThrow(/static/);
  });
});

describe('startDemo(): timeline', () => {
  it('shows the title card for the dwell, then plays the demo inside its viewport', () => {
    const { clock, demo, display } = setup();
    expect(demo.phase).toBe('title');
    expect(demo.fps).toBe(10);
    clock.flush();
    expect(display.presents).toBe(1);
    expect(display.last).toContain('Walker');
    expect(display.last).toContain('Walk left and right.');
    // The title card is drawn once, not every frame.
    clock.advance(DEMO_DWELL_MS - 1);
    expect(display.presents).toBe(1);
    expect(demo.phase).toBe('title');
    clock.advance(1);
    expect(demo.phase).toBe('demo');
    // The first frames dissolve from the title card (the next describe); after them, the demo alone.
    clock.advance(DEMO_DISSOLVE_FRAMES * 100);
    const rows = display.last.split('\n');
    expect(rows[0]!.trim()).toBe('');
    expect(rows[1]!.slice(0, 2)).toBe('  ');
    expect(rows[1]!.slice(2)).toMatch(/^x=-?\d+ t=9 f=8/);
    expect(rows[2]!.slice(2).trimEnd()).toBe('attract p0 30x6');
    clock.advance(1000 - DEMO_DISSOLVE_FRAMES * 100);
    expect(demo.stats.frames).toBe(11);
    expect(display.last).toMatch(/t=30 f=29/);
  });

  it('cycles seeds with the title card between loops', () => {
    const { game, created } = customGame({ seeds: [5, 6], fps: 10, loopMs: 500 });
    const { clock, demo, display } = setup({ game });
    clock.advance(DEMO_DWELL_MS);
    expect(created.map((c) => c.seed)).toEqual([5]);
    expect(created[0]!.size).toEqual({ width: 30, height: 6 });
    clock.advance(500);
    expect(demo.phase).toBe('title');
    expect(demo.stats.loops).toBe(1);
    expect(display.last).toContain('Walker');
    clock.advance(DEMO_TITLE_MS);
    expect(demo.phase).toBe('demo');
    expect(created.map((c) => c.seed)).toEqual([5, 6]);
    clock.advance(500 + DEMO_TITLE_MS);
    expect(created.map((c) => c.seed)).toEqual([5, 6, 5]);
    expect(demo.stats.run).toBe(2);
  });

  it('ends a run early when it says it finished, or when the match has a result', () => {
    const { game, created } = customGame({ finishAt: 2, loopMs: 30_000 });
    const { clock } = setup({ game });
    clock.advance(DEMO_DWELL_MS + 200 + DEMO_TITLE_MS);
    expect(created).toHaveLength(2);
    const ending = { ...walker, demo: { kind: 'bot' as const, seeds: [1], fps: 10, loopMs: 30_000, options: { endAt: 9 } } };
    const bot = setup({ game: ending });
    bot.clock.advance(DEMO_DWELL_MS + 300);
    expect(bot.demo.phase).toBe('title');
    expect(bot.demo.stats.loops).toBe(1);
  });

  it('pauses and resumes with the hub', () => {
    const { clock, demo, display } = setup();
    clock.advance(DEMO_DWELL_MS + 300);
    const presents = display.presents;
    demo.pause('focus');
    expect([...demo.pausedBy]).toEqual(['focus']);
    clock.advance(5000);
    expect(display.presents).toBe(presents);
    demo.resume('focus');
    clock.advance(300);
    expect(display.presents).toBeGreaterThan(presents);
    expect(demo.phase).toBe('demo');
  });

  it('skips frames while the presenter has a fence out', () => {
    const { clock, demo, display } = setup();
    clock.advance(DEMO_DWELL_MS + 100);
    const frames = demo.stats.frames;
    display.backpressure = true;
    clock.advance(1000);
    expect(demo.stats.frames).toBe(frames);
  });

  it('stop() freezes the preview; start() begins again', () => {
    const { clock, demo, display } = setup();
    clock.advance(DEMO_DWELL_MS + 300);
    demo.stop();
    expect(demo.phase).toBe('stopped');
    const presents = display.presents;
    clock.advance(5000);
    expect(display.presents).toBe(presents);
    expect(clock.pending).toBe(0);
    demo.start();
    expect(demo.phase).toBe('title');
    demo.start();
    clock.advance(DEMO_DWELL_MS);
    expect(demo.phase).toBe('demo');
  });

  it('follows the viewport and the theme', () => {
    const { game, created } = customGame();
    const { clock, demo, display, surface } = setup({ game });
    clock.advance(DEMO_DWELL_MS + 100);
    demo.setViewport(rect(0, 0, 20, 4));
    clock.flush();
    expect(created.at(-1)!.size).toEqual({ width: 20, height: 4 });
    expect(display.last.split('\n')[0]).toMatch(/^seed 5 frame 0/);
    // Same size: the run keeps going.
    demo.setViewport(rect(1, 0, 20, 4));
    expect(created).toHaveLength(2);
    demo.setTheme({ ...TEST_THEME, surface: { ...TEST_THEME.surface, base: 0x03010203 } });
    demo.stop();
    const still = setup({ reducedMotion: true });
    still.demo.setTheme({ ...TEST_THEME, accent: { ...TEST_THEME.accent, primary: 0x03aabbcc } });
    const titleRow = still.display.last.split('\n').findIndex((r) => r.includes('Walker'));
    const col = still.display.last.split('\n')[titleRow]!.indexOf('Walker');
    expect(still.surface.cellAt(col, titleRow)?.fg).toBe(0x03aabbcc);
    expect(surface.width).toBe(34);
  });
});

describe('startDemo(): the title card dissolves into the demo', () => {
  /** A demo that fills its whole view with '#'. */
  const filler: GameModule<WalkerState, WalkerInput> = {
    ...walker,
    demo: {
      kind: 'custom',
      seeds: [1],
      fps: 15,
      loopMs: 2000,
      create: (): DemoRun => ({
        step() {},
        draw(view) {
          view.fill({ x: 0, y: 0, width: view.width, height: view.height }, {}, '#');
        },
      }),
    },
  };
  const share = (surface: ReturnType<typeof createTextSurface>, w: number, h: number): number => {
    let n = 0;
    for (let y = 1; y < 1 + h; y++) for (let x = 2; x < 2 + w; x++) if (surface.cellAt(x, y)?.glyph === '#') n++;
    return n / (w * h);
  };

  // GM-10: the preview cut from the title card to the demo in one frame.
  it('shows three mixed frames (about 200 ms), each with more of the demo, then the demo alone', () => {
    const { clock, surface, demo } = setup({ game: filler }, { width: 32, height: 12 });
    clock.advance(DEMO_DWELL_MS - 1);
    expect(share(surface, 32, 12)).toBe(0);
    const shares: number[] = [];
    for (let i = 0; i < DEMO_DISSOLVE_FRAMES + 2; i++) {
      clock.advance(i === 0 ? 1 : 1000 / 15);
      shares.push(share(surface, 32, 12));
    }
    expect(demo.phase).toBe('demo');
    expect(shares.slice(0, 3)).toEqual([0.25, 0.5, 0.75]);
    expect(shares.slice(3)).toEqual([1, 1]);
    expect((DEMO_DISSOLVE_FRAMES * 1000) / 15).toBe(200);
    // The title card's own text is still there, under the dither, on the first mixed frame.
    clock.advance(2000);
    expect(demo.phase).toBe('title');
  });

  it('mixes again after every title card between runs', () => {
    const { clock, surface } = setup({ game: filler }, { width: 32, height: 12 });
    clock.advance(DEMO_DWELL_MS + 2000 + DEMO_TITLE_MS - 1);
    expect(share(surface, 32, 12)).toBe(0);
    clock.advance(1);
    expect(share(surface, 32, 12)).toBe(0.25);
  });

  it('spreads every mixed frame evenly: a quarter, a half, three quarters of each 4×4 block', () => {
    for (let step = 1; step <= DEMO_DISSOLVE_FRAMES; step++) {
      let n = 0;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (dissolveShowsDemo(x, y, step)) n++;
      expect(n).toBe(step * 4);
    }
  });

  it('never dissolves under reduced motion (the title card stays, with no demo at all)', () => {
    const { clock, surface, demo } = setup({ game: filler, reducedMotion: true }, { width: 32, height: 12 });
    clock.advance(5000);
    expect(demo.phase).toBe('static');
    expect(share(surface, 32, 12)).toBe(0);
  });
});

describe('startDemo(): static previews', () => {
  it('shows only the title card for static specs, with no timers', () => {
    const { clock, demo, display } = setup({ game: turnGame });
    expect(demo.phase).toBe('static');
    expect(demo.staticReason).toBe('spec');
    expect(display.presents).toBe(1);
    expect(display.last).toContain('Turn');
    expect(clock.pending).toBe(0);
  });

  it('honours reduced motion, and switches live', () => {
    const { clock, demo, display } = setup({ reducedMotion: true });
    expect(demo.phase).toBe('static');
    expect(demo.staticReason).toBe('reduced-motion');
    expect(display.last).toContain('Walker');
    expect(clock.pending).toBe(0);
    demo.setReducedMotion(false);
    expect(demo.phase).toBe('title');
    expect(demo.staticReason).toBeUndefined();
    clock.advance(DEMO_DWELL_MS + 100);
    expect(demo.phase).toBe('demo');
    demo.setReducedMotion(true);
    expect(demo.phase).toBe('static');
    expect(display.last).not.toContain('x=');
    expect(clock.pending).toBe(0);
  });

  it('uses the game’s own title card, and the host’s when that throws', () => {
    const custom = setup({ game: { ...walker, titleCard: (view) => view.text(0, 0, 'MY CARD') }, reducedMotion: true });
    expect(custom.display.last).toContain('MY CARD');
    const broken = setup({
      game: {
        ...walker,
        titleCard: () => {
          throw new Error('x');
        },
      },
      reducedMotion: true,
    });
    expect(broken.display.last).toContain('Walker');
  });

  it('falls back to the title card for good when the demo throws', () => {
    const { game } = customGame({ throwAt: 3 });
    const { clock, demo, display, errors } = setup({ game });
    clock.advance(DEMO_DWELL_MS + 1000);
    expect(demo.phase).toBe('static');
    expect(demo.staticReason).toBe('error');
    expect(errors.map(String)).toEqual(['Error: demo broke']);
    expect(display.last).toContain('Walker');
    expect(clock.pending).toBe(0);
    demo.setReducedMotion(true);
    demo.setReducedMotion(false);
    expect(demo.staticReason).toBe('error');
  });
});

describe('startDemo(): the 2 ms budget', () => {
  /** A CPU timer where every reading costs `ms`: each step and each draw then measure `ms`. */
  const costly = (ms: number) => {
    let t = 0;
    return () => (t += ms);
  };
  /** One long run, so loop boundaries stay out of the counts. */
  const longDemo: AnyGameModule = { ...walker, demo: { kind: 'bot', seeds: [1], fps: 10, loopMs: 30_000 } };

  it('keeps a demo that stays under budget and reports its cost', () => {
    const { clock, demo, budgetReports } = setup({ game: longDemo, cpuNow: costly(0.5) });
    clock.advance(DEMO_DWELL_MS + 3000);
    expect(demo.phase).toBe('demo');
    // The run's first frame is drawn before any step: 0.5 ms; every later frame is 1 ms.
    expect(demo.stats.frames).toBe(31);
    expect(demo.stats.lastFrameMs).toBe(1);
    expect(demo.stats.maxFrameMs).toBe(1);
    expect(demo.stats.meanFrameMs).toBeCloseTo(31 / 31 - 0.5 / 31, 5);
    expect(demo.stats.overBudgetFrames).toBe(0);
    expect(budgetReports).toEqual([]);
  });

  it('draws a demo that keeps blowing the budget at 8 fps first, then replaces it with its title card', () => {
    const { clock, demo, display, budgetReports } = setup({ game: longDemo, cpuNow: costly(1.5) });
    // 3 warm-up frames and 6 over budget at the demo's 10 fps (a step and a draw: 3 ms against 2).
    clock.advance(DEMO_DWELL_MS + 900);
    expect(demo.phase).toBe('demo');
    expect(demo.drawFps).toBe(DEMO_MIN_FPS);
    expect(budgetReports).toHaveLength(1);
    expect(budgetReports[0]).toMatchObject({ gameId: 'walker', action: 'slower', budgetMs: 2, drawFps: 10, frames: DEMO_WARMUP_FRAMES + DEMO_BUDGET_STRIKES });
    expect(budgetReports[0]!.maxFrameMs).toBe(3);
    // At 8 fps a frame carries 10/8 of a step and may cost 10/8 of the budget: 3.375 ms against 2.5.
    clock.advance(3000);
    expect(demo.phase).toBe('static');
    expect(demo.staticReason).toBe('budget');
    expect(display.last).toContain('Walker');
    expect(budgetReports).toHaveLength(2);
    expect(budgetReports[1]).toMatchObject({ action: 'still', budgetMs: 2.5, drawFps: DEMO_MIN_FPS, retryInMs: DEMO_BUDGET_RETRY_MS, frames: 2 * (DEMO_WARMUP_FRAMES + DEMO_BUDGET_STRIKES) });
    expect(budgetReports[1]!.maxFrameMs).toBeCloseTo(3.375, 6);
    // Nothing runs but the timer of the retry.
    expect(clock.pending).toBe(1);
  });

  it('stays at 8 fps when that fits the budget, and is back at its own rate with the next run', () => {
    // Draws cost 2.2 ms and steps nothing: over at 10 fps (2 ms), fine at 8 fps (2.5 ms).
    let cpu = 0;
    const game: AnyGameModule = {
      ...walker,
      demo: {
        kind: 'custom',
        seeds: [1, 2],
        fps: 10,
        loopMs: 4000,
        create: () => ({
          step() {},
          draw() {
            cpu += 2.2;
          },
        }),
      },
    };
    const { clock, demo, budgetReports } = setup({ game, cpuNow: () => cpu });
    clock.advance(DEMO_DWELL_MS + 3000);
    expect(demo.phase).toBe('demo');
    expect(demo.drawFps).toBe(DEMO_MIN_FPS);
    expect(budgetReports.map((r) => r.action)).toEqual(['slower']);
    // The run ends (4 s), the title card shows, the next run starts at 10 fps.
    clock.advance(1000 + DEMO_TITLE_MS + 300);
    expect(demo.stats.loops).toBe(1);
    expect(demo.phase).toBe('demo');
    expect(demo.drawFps).toBe(10);
  });

  it('tries again after the wait, and waits twice as long after the next fallback in a row', () => {
    const { clock, demo, budgetReports } = setup({ game: longDemo, cpuNow: costly(1.5) });
    /** Advances in 100 ms steps until the demo is still for the budget. */
    const untilStill = (): void => {
      for (let i = 0; i < 100 && demo.staticReason !== 'budget'; i++) clock.advance(100);
      expect(demo.staticReason).toBe('budget');
    };
    untilStill();
    const framesAtFall = demo.stats.frames;
    clock.advance(DEMO_BUDGET_RETRY_MS - 100);
    expect(demo.phase).toBe('static');
    expect(demo.stats.frames).toBe(framesAtFall);
    // The wait is over: title card for the dwell, then the demo plays again at its own rate.
    clock.advance(100);
    expect(demo.phase).toBe('title');
    clock.advance(DEMO_DWELL_MS + 300);
    expect(demo.phase).toBe('demo');
    expect(demo.drawFps).toBe(10);
    expect(demo.stats.frames).toBeGreaterThan(framesAtFall);
    // Still too slow: the second fallback waits twice as long.
    untilStill();
    expect(budgetReports.map((r) => r.action)).toEqual(['slower', 'still', 'slower', 'still']);
    expect(budgetReports[3]!.retryInMs).toBe(2 * DEMO_BUDGET_RETRY_MS);
    clock.advance(2 * DEMO_BUDGET_RETRY_MS - 100);
    expect(demo.phase).toBe('static');
    clock.advance(100);
    expect(demo.phase).toBe('title');
  });

  it('a demo that comes back and fits the budget plays on, and its next fallback waits the short time again', () => {
    let ms = 1.5;
    let t = 0;
    const game: AnyGameModule = { ...walker, demo: { kind: 'bot', seeds: [1, 2], fps: 10, loopMs: 3000 } };
    const { clock, demo, budgetReports } = setup({ game, cpuNow: () => (t += ms) });
    clock.advance(DEMO_DWELL_MS + 4000);
    expect(demo.staticReason).toBe('budget');
    // The machine has time again by the retry.
    ms = 0.5;
    clock.advance(DEMO_BUDGET_RETRY_MS + DEMO_DWELL_MS + 3000 + DEMO_TITLE_MS + 500);
    expect(demo.phase).toBe('demo');
    expect(demo.stats.loops).toBe(1);
    expect(budgetReports).toHaveLength(2);
    ms = 1.5;
    clock.advance(4000);
    expect(demo.staticReason).toBe('budget');
    expect(budgetReports[3]!.retryInMs).toBe(DEMO_BUDGET_RETRY_MS);
  });

  it('holds a retry that comes due while the preview is paused until it resumes', () => {
    const { clock, demo } = setup({ game: longDemo, cpuNow: costly(1.5) });
    clock.advance(DEMO_DWELL_MS + 4000);
    expect(demo.staticReason).toBe('budget');
    demo.pause('focus');
    clock.advance(DEMO_BUDGET_RETRY_MS + 5000);
    expect(demo.phase).toBe('static');
    expect(clock.pending).toBe(0);
    demo.resume('focus');
    expect(demo.phase).toBe('title');
    clock.advance(DEMO_DWELL_MS + 300);
    expect(demo.phase).toBe('demo');
  });

  it('never tries again with budgetRetryMs 0, and drops a pending retry on stop()', () => {
    const never = setup({ game: longDemo, cpuNow: costly(1.5), budgetRetryMs: 0 });
    never.clock.advance(DEMO_DWELL_MS + 4000);
    expect(never.demo.staticReason).toBe('budget');
    expect(never.budgetReports[1]).toMatchObject({ action: 'still', retryInMs: undefined });
    expect(never.clock.pending).toBe(0);

    const stopped = setup({ game: longDemo, cpuNow: costly(1.5) });
    stopped.clock.advance(DEMO_DWELL_MS + 4000);
    expect(stopped.clock.pending).toBe(1);
    stopped.demo.stop();
    expect(stopped.clock.pending).toBe(0);
    // A new start is a new try.
    stopped.demo.start();
    expect(stopped.demo.phase).toBe('title');
  });

  it('gives a larger preview a proportionally larger budget', () => {
    expect(demoBudgetMs({ width: 30, height: 6 })).toBe(DEMO_FRAME_BUDGET_MS);
    expect(demoBudgetMs({ width: 44, height: 18 })).toBe(DEMO_FRAME_BUDGET_MS);
    expect(demoBudgetMs({ width: 60, height: 36 })).toBeCloseTo((DEMO_FRAME_BUDGET_MS * 60 * 36) / DEMO_BUDGET_CELLS, 9);
    expect(demoBudgetMs({ width: 60, height: 36 }, 1)).toBeCloseTo((60 * 36) / DEMO_BUDGET_CELLS, 9);
    // 3 ms a frame: too much for 30×6 (2 ms), fine in the hub's largest preview (60×36: 4.2 ms).
    const small = setup({ game: longDemo, cpuNow: costly(1.5) });
    small.clock.advance(DEMO_DWELL_MS + 5000);
    expect(small.demo.staticReason).toBe('budget');
    const large = setup({ game: longDemo, cpuNow: costly(1.5) }, { width: 60, height: 36 });
    large.clock.advance(DEMO_DWELL_MS + 5000);
    expect(large.demo.phase).toBe('demo');
    expect(large.demo.drawFps).toBe(10);
    expect(large.demo.stats.overBudgetFrames).toBe(0);
    expect(large.budgetReports).toEqual([]);
  });

  it('counts the smaller of wall time and CPU time when it has both', () => {
    // A busy machine: every piece of game code takes 5 ms on the wall clock and 0.4 ms of CPU.
    const busy = setup({ game: longDemo, cpuNow: costly(5), cpuTime: costly(0.4) });
    busy.clock.advance(DEMO_DWELL_MS + 5000);
    expect(busy.demo.phase).toBe('demo');
    expect(busy.demo.stats.maxFrameMs).toBeCloseTo(0.8, 6);
    expect(busy.budgetReports).toEqual([]);
    // Other threads of the process at work: 9 ms of CPU over a 0.4 ms frame.
    const threads = setup({ game: longDemo, cpuNow: costly(0.4), cpuTime: costly(9) });
    threads.clock.advance(DEMO_DWELL_MS + 5000);
    expect(threads.demo.stats.maxFrameMs).toBeCloseTo(0.8, 6);
    expect(threads.budgetReports).toEqual([]);
    // Really too slow on both clocks.
    const slow = setup({ game: longDemo, cpuNow: costly(5), cpuTime: costly(4) });
    slow.clock.advance(DEMO_DWELL_MS + 5000);
    expect(slow.demo.staticReason).toBe('budget');
  });

  it('tolerates the odd slow frame', () => {
    // A demo whose every 8th draw costs 5 ms on the fake CPU clock; the rest are free.
    let cpu = 0;
    let draws = 0;
    const game: AnyGameModule = {
      ...walker,
      demo: {
        kind: 'custom',
        seeds: [1],
        fps: 10,
        loopMs: 30_000,
        create: () => ({
          step() {},
          draw() {
            if (++draws % 8 === 0) cpu += 5;
          },
        }),
      },
    };
    const { clock, demo, budgetReports } = setup({ game, cpuNow: () => cpu });
    clock.advance(DEMO_DWELL_MS + 10_000);
    expect(demo.phase).toBe('demo');
    expect(demo.stats.frames).toBe(101);
    expect(demo.stats.overBudgetFrames).toBe(12);
    expect(demo.stats.maxFrameMs).toBe(5);
    expect(budgetReports).toEqual([]);
  });

  it('only measures when enforcement is off', () => {
    const { clock, demo, budgetReports } = setup({ game: longDemo, cpuNow: costly(1.5), enforceBudget: false });
    clock.advance(DEMO_DWELL_MS + 3000);
    expect(demo.phase).toBe('demo');
    expect(demo.stats.frames).toBe(31);
    expect(demo.stats.overBudgetFrames).toBe(30);
    expect(budgetReports).toEqual([]);
  });

  it('does not count the title card against the budget', () => {
    const { clock, demo } = setup({ cpuNow: costly(1.5) });
    clock.advance(DEMO_DWELL_MS - 1);
    expect(demo.stats.frames).toBe(0);
  });
});

describe('runDemoHeadless()', () => {
  it('plays one loop and times every frame', () => {
    let t = 0;
    const result = runDemoHeadless(walker, createTextSurface(30, 8), { theme: TEST_THEME, cpuNow: () => (t += 0.25) });
    // loopMs 2000 at 10 fps: 20 frames, and the run ends itself on the last.
    expect(result.frameMs).toHaveLength(20);
    expect(result.finished).toBe(true);
    expect(result.maxFrameMs).toBe(0.25);
    expect(result.meanFrameMs).toBe(0.25);
    expect(result.overBudget).toBe(0);
  });

  it('counts over-budget frames after the warm-up', () => {
    let t = 0;
    const result = runDemoHeadless(walker, createTextSurface(30, 8), { theme: TEST_THEME, frames: 10, cpuNow: () => (t += 3) });
    expect(result.frameMs).toHaveLength(10);
    expect(result.finished).toBe(false);
    expect(result.overBudget).toBe(10 - DEMO_WARMUP_FRAMES);
  });

  it('has nothing to run for static demos', () => {
    expect(runDemoHeadless(turnGame, createTextSurface(10, 3), { theme: TEST_THEME })).toEqual({ frameMs: [], maxFrameMs: 0, meanFrameMs: 0, overBudget: 0, finished: true });
  });

  it('keeps the toy demos under the real 2 ms budget', () => {
    for (const game of [walker, duel] as AnyGameModule[]) {
      const result = runDemoHeadless(game, createTextSurface(40, 10), { theme: TEST_THEME, frames: 60 });
      expect(result.meanFrameMs).toBeLessThan(2 * TIME_SLACK);
    }
  });
});
