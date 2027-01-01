/**
 * The demo runner: attract mode for the picker preview (report 03 §4.4, synthesis §4.4).
 *
 * A demo is always the game's own renderer driven by its own logic, never separate art and never a
 * model call. Timeline: the title card shows at once and stays for the dwell (600 ms), then a demo
 * run plays at 8–15 fps for `loopMs` of game time (or until the match produces a result, or a custom
 * run says it finished), then the title card for 1 s, then the next seed or recording, forever.
 * The title card hands over to each run through a short ordered-dither dissolve (DEMO_DISSOLVE_FRAMES
 * mixed frames, about 200 ms): more of the demo shows through the card every frame. Demos are muted.
 * Reduced motion, a 'static' spec and an error show the title card only; so does a demo that keeps
 * blowing its budget, until it tries again.
 *
 * Budget (report 03 §4.4): step plus draw ≤ 2 ms per demo frame, because the preview runs next to the
 * hub's input path and next to agents all day (hub idle ≤3% CPU, synthesis §3.8). The 2 ms are for a
 * preview of up to DEMO_BUDGET_CELLS cells; a larger one gets proportionally more (`demoBudgetMs`).
 * The runner times every frame. A demo over budget in too many recent frames (DEMO_BUDGET_STRIKES of
 * DEMO_BUDGET_WINDOW) is first drawn at DEMO_MIN_FPS, where the same share of a second pays for a
 * costlier frame; over budget there too, it is replaced by its title card, so one slow game cannot
 * make the whole hub sluggish. Both steps are reported (`onBudgetExceeded`). The title card is not
 * for good: the demo tries again after DEMO_BUDGET_RETRY_MS (doubling with every fallback in a row),
 * because the usual cause is a busy minute on the machine, not the game.
 */

import type {
  AnyGameModule,
  CellSnapshot,
  Clock,
  DemoRun,
  DemoSpec,
  DrawCtx,
  GameEvent,
  GameOpts,
  PauseReason,
  Rect,
  RenderCtx,
  SeatInfo,
  SeatInput,
  Size,
  Surface,
  ThemeTokens,
} from '../contracts/index.js';
import { rect, rectIntersect } from '../contracts/index.js';
import { createFixedStepLoop } from '../loop/index.js';
import type { FixedStepLoop } from '../contracts/index.js';
import { drawTitleCard } from './cards.js';
import type { GameDisplay } from './display.js';
import { createMatch, type Match } from './match.js';

/**
 * Step plus draw per demo frame (report 03 §4.4), for a preview of up to DEMO_BUDGET_CELLS cells at
 * the demo's own rate. A larger preview gets proportionally more (`demoBudgetMs`), and a demo drawn at
 * a lower rate gets the same share of a second per frame (`budgetMs × fps / drawFps`).
 */
export const DEMO_FRAME_BUDGET_MS = 2;
/** The preview area the budget is written for: the hub's medium preview (44×18 to 44×24) and smaller. */
export const DEMO_BUDGET_CELLS = 1024;
/** Title card time before the first run (the picker's dwell, report 03 §4.4). */
export const DEMO_DWELL_MS = 600;
/** Title card time between runs. */
export const DEMO_TITLE_MS = 1000;
/** Demo rates: default and the allowed range. */
export const DEMO_DEFAULT_FPS = 12;
export const DEMO_MIN_FPS = 8;
export const DEMO_MAX_FPS = 15;
/** Default run length in game time. */
export const DEMO_DEFAULT_LOOP_MS = 25_000;
/** Budget enforcement: frames remembered, over-budget frames tolerated among them, warm-up frames ignored. */
export const DEMO_BUDGET_WINDOW = 24;
export const DEMO_BUDGET_STRIKES = 6;
export const DEMO_WARMUP_FRAMES = 3;
/**
 * After a budget fallback the title card stays this long, then the demo tries again: a busy minute
 * must not leave a preview still for good. The wait doubles with every fallback in a row, up to the cap.
 */
export const DEMO_BUDGET_RETRY_MS = 20_000;
export const DEMO_BUDGET_RETRY_MAX_MS = 5 * 60_000;
/** Mixed frames of the title-card-to-demo dissolve (at the demo's 12–15 fps: about 200 ms). */
export const DEMO_DISSOLVE_FRAMES = 3;

/** A 4×4 ordered-dither (Bayer) matrix: the order in which cells of a 4×4 block switch over. */
const BAYER_4X4: readonly number[] = Object.freeze([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]);

/**
 * Whether cell (x, y) already shows the demo on mixed frame `step` (1…DEMO_DISSOLVE_FRAMES) of the
 * dissolve: an ordered dither, so frame k shows k/(N+1) of the demo spread evenly over the preview.
 */
export function dissolveShowsDemo(x: number, y: number, step: number): boolean {
  const rank = BAYER_4X4[(y & 3) * 4 + (x & 3)]!;
  return (rank + 0.5) / 16 < step / (DEMO_DISSOLVE_FRAMES + 1);
}

/** One demo run, whatever its kind. */
export interface DemoRunState {
  /** Advances one demo frame; returns true when the run is over. */
  advance(): boolean;
  /** Draws the current frame. */
  draw(view: Surface, now: number): void;
  /** The preview was resized mid-run. */
  resize(size: Size): void;
}

/** What building a run needs. */
export interface DemoRunContext {
  readonly game: AnyGameModule;
  /** Which run this is (cycles through seeds or recordings). */
  readonly index: number;
  readonly size: Size;
  readonly fps: number;
  readonly theme: () => ThemeTokens;
}

/** The demo rate a spec asks for, clamped to 8–15 fps. */
export function demoFps(spec: DemoSpec<unknown>): number {
  if (spec.kind === 'static') return DEMO_DEFAULT_FPS;
  const fps = spec.fps ?? DEMO_DEFAULT_FPS;
  return Math.min(DEMO_MAX_FPS, Math.max(DEMO_MIN_FPS, Math.round(fps)));
}

/** The per-frame budget of a preview of `size` cells: `base` up to DEMO_BUDGET_CELLS, then in proportion. */
export function demoBudgetMs(size: Size, base: number = DEMO_FRAME_BUDGET_MS): number {
  return base * Math.max(1, (size.width * size.height) / DEMO_BUDGET_CELLS);
}

/** True when the spec (and the player's setting) allows a moving demo at all. */
export function isAnimatedDemo(spec: DemoSpec<unknown>, reducedMotion: boolean): boolean {
  return spec.kind !== 'static' && !reducedMotion;
}

/** Game options for a demo match: attract mode, every seat played by a bot or the recording. */
export function demoOpts(game: AnyGameModule, kind: 'bot' | 'replay', size: Size, options: GameOpts['options'], level: SeatInfo['level']): GameOpts {
  const seats: SeatInfo[] = [];
  const count = Math.max(1, game.meta.players.min);
  for (let i = 0; i < count; i++) {
    // Replay seats are 'remote': their inputs come from the recording, so no bot may play them.
    seats.push(kind === 'bot' ? { kind: 'bot', name: `Bot ${i + 1}`, level: level ?? 'normal' } : { kind: 'remote', name: `Replay ${i + 1}` });
  }
  return { mode: 'attract', seats, viewport: size, options, perks: [] };
}

/** Builds the run for `ctx.index` from the game's DemoSpec (never for 'static'). */
export function createDemoRun(ctx: DemoRunContext): DemoRunState {
  const { game, fps } = ctx;
  const spec: DemoSpec<unknown> = game.demo;
  const loopMs = spec.kind === 'static' ? 0 : (spec.loopMs ?? DEMO_DEFAULT_LOOP_MS);
  switch (spec.kind) {
    case 'static':
      throw new Error('a static demo has no runs');
    case 'custom': {
      const seed = spec.seeds[ctx.index % spec.seeds.length]!;
      let run: DemoRun = spec.create(ctx.size, seed);
      let frames = 0;
      return {
        advance() {
          run.step();
          frames++;
          return run.finished === true || frames * 1000 >= loopMs * fps;
        },
        draw(view, now) {
          run.draw(view, { timeMs: now, theme: ctx.theme(), reducedMotion: false });
        },
        resize(size) {
          // A custom run sized itself at creation; start it again at the new size.
          run = spec.create(size, seed);
          frames = 0;
        },
      };
    }
    case 'bot':
    case 'replay': {
      let match: Match<unknown, unknown>;
      let scripted: Map<number, SeatInput<unknown>[]> | undefined;
      if (spec.kind === 'bot') {
        const seed = spec.seeds[ctx.index % spec.seeds.length]!;
        match = createMatch({ game, seed, opts: demoOpts(game, 'bot', ctx.size, spec.options ?? {}, spec.level) });
      } else {
        const recording = spec.recordings[ctx.index % spec.recordings.length]!;
        match = createMatch({ game, seed: recording.seed, opts: demoOpts(game, 'replay', ctx.size, recording.options ?? {}, undefined), bots: false });
        scripted = new Map();
        for (const di of recording.inputs) {
          const list = scripted.get(di.frame) ?? [];
          list.push({ player: di.player, input: di.input });
          scripted.set(di.frame, list);
        }
      }
      const simHz = game.meta.simHz;
      // Whole steps per demo frame from an integer accumulator: exact for any simHz/fps pair.
      let stepAcc = 0;
      let finished = false;
      const renderCtx: { -readonly [K in keyof RenderCtx]: RenderCtx[K] } = {
        alpha: 0,
        frame: -1,
        player: 0,
        mode: 'attract',
        timeMs: 0,
        theme: ctx.theme(),
        reducedMotion: false,
      };
      return {
        advance() {
          stepAcc += simHz;
          const steps = Math.floor(stepAcc / fps);
          stepAcc -= steps * fps;
          for (let i = 0; i < steps && !finished; i++) {
            const inputs = scripted?.get(match.frame);
            const events: readonly GameEvent[] = match.step(inputs !== undefined ? { scripted: inputs } : undefined);
            if (events.some((e) => e.type === 'result')) finished = true;
          }
          return finished || match.frame * 1000 >= loopMs * simHz;
        },
        draw(view, now) {
          renderCtx.frame = match.frame - 1;
          renderCtx.timeMs = now;
          renderCtx.theme = ctx.theme();
          game.render(match.state, view, renderCtx);
        },
        resize(size) {
          game.onViewport?.(match.state, size);
        },
      };
    }
  }
}

/** Draws the game's title card: its own `titleCard()`, or the host's when it has none or it throws. */
export function drawGameTitleCard(view: Surface, game: AnyGameModule, ctx: DrawCtx): void {
  if (game.titleCard !== undefined) {
    try {
      game.titleCard(view, ctx);
      return;
    } catch {
      // Fall through to the host's card: a broken title card must not blank the preview.
    }
  }
  drawTitleCard(view, game.meta, ctx);
}

/** Where a demo runner is in its timeline. */
export type DemoPhase = 'title' | 'demo' | 'static' | 'stopped';

/** Why a demo shows only its title card. */
export type DemoStaticReason = 'spec' | 'reduced-motion' | 'budget' | 'error';

/** Per-frame cost numbers. */
export interface DemoStats {
  /** Demo frames drawn (title-card frames excluded). */
  readonly frames: number;
  /** Frames whose step plus draw exceeded the budget. */
  readonly overBudgetFrames: number;
  readonly lastFrameMs: number;
  readonly maxFrameMs: number;
  readonly meanFrameMs: number;
  /** Runs completed. */
  readonly loops: number;
  /** Index of the current (or next) run. */
  readonly run: number;
}

/** What `onBudgetExceeded` reports. */
export interface DemoBudgetReport extends DemoStats {
  readonly gameId: string;
  /** The budget of one frame at `drawFps` in this viewport. */
  readonly budgetMs: number;
  /** What the runner did: drew at a lower rate from now on, or put the title card up. */
  readonly action: 'slower' | 'still';
  /** The rate the frames over budget were drawn at. */
  readonly drawFps: number;
  /** 'still' only: ms until the demo tries again (undefined: it stays still). */
  readonly retryInMs: number | undefined;
}

/** Options for `startDemo`. */
export interface DemoRunnerOptions {
  readonly game: AnyGameModule;
  readonly clock: Clock;
  /** Where the preview draws. `present()` is called after every drawn frame (the hub may coalesce). */
  readonly display: GameDisplay;
  readonly viewport: Rect;
  readonly theme: ThemeTokens;
  readonly reducedMotion?: boolean;
  /** Title card time before the first run (default DEMO_DWELL_MS; the picker's dwell setting). */
  readonly dwellMs?: number;
  /** A high-resolution timer for the budget (default `clock.now`; tests inject a fake). */
  readonly cpuNow?: () => number;
  /**
   * The process's CPU time in ms. When given, a frame costs the smaller of its time on `cpuNow` and
   * its CPU time: a busy machine stretches the first (the process waits its turn mid-frame), the
   * process's other threads add to the second. Neither is the demo's own cost.
   */
  readonly cpuTime?: () => number;
  /** Per-frame budget of a preview of up to DEMO_BUDGET_CELLS cells (default DEMO_FRAME_BUDGET_MS). */
  readonly budgetMs?: number;
  /** Draw slower, then fall back to the title card, when over budget (default true; benchmarks turn it off). */
  readonly enforceBudget?: boolean;
  /** Wait before a demo that fell back for the budget tries again (default DEMO_BUDGET_RETRY_MS; 0: never). */
  readonly budgetRetryMs?: number;
  /** The demo went over budget: it now draws slower, or shows its title card until the retry. */
  readonly onBudgetExceeded?: (report: DemoBudgetReport) => void;
  /** A game call threw; the preview shows the title card from then on. */
  readonly onError?: (error: unknown) => void;
}

/** A running preview. */
export interface DemoRunner {
  readonly phase: DemoPhase;
  /** Why the demo is static, when it is. */
  readonly staticReason: DemoStaticReason | undefined;
  /** The demo's own rate (its steps always run at it). */
  readonly fps: number;
  /** The rate frames are drawn at now: `fps`, or DEMO_MIN_FPS after the demo went over budget. */
  readonly drawFps: number;
  readonly stats: DemoStats;
  readonly pausedBy: ReadonlySet<PauseReason>;
  /** Starts the timeline again after `stop()` (title card first). No-op when running. */
  start(): void;
  /** Stops the timeline; the last frame stays on screen. */
  stop(): void;
  /** Adds a pause reason (hub unfocused, an overlay open, a game running). */
  pause(reason: PauseReason): void;
  resume(reason: PauseReason): void;
  setViewport(viewport: Rect): void;
  setTheme(theme: ThemeTokens): void;
  setReducedMotion(reducedMotion: boolean): void;
}

/** Starts a preview of `game` in `viewport`: title card now, demo after the dwell. */
export function startDemo(options: DemoRunnerOptions): DemoRunner {
  const { game, clock, display } = options;
  const spec: DemoSpec<unknown> = game.demo;
  const fps = demoFps(spec);
  const periodMs = 1000 / fps;
  const baseBudgetMs = options.budgetMs ?? DEMO_FRAME_BUDGET_MS;
  const enforce = options.enforceBudget !== false;
  const retryMs = options.budgetRetryMs ?? DEMO_BUDGET_RETRY_MS;
  const cpuNow = options.cpuNow ?? (() => clock.now());
  const cpuTime = options.cpuTime;
  /** Starts timing a piece of game code; the returned function gives its cost so far. */
  const stopwatch = (): (() => number) => {
    const t0 = cpuNow();
    if (cpuTime === undefined) return () => cpuNow() - t0;
    const c0 = cpuTime();
    return () => Math.min(cpuNow() - t0, cpuTime() - c0);
  };

  let viewport = options.viewport;
  let theme = options.theme;
  let reducedMotion = options.reducedMotion ?? false;
  let phase: DemoPhase = 'stopped';
  let staticReason: DemoStaticReason | undefined = spec.kind === 'static' ? 'spec' : undefined;
  let titleLeftMs = 0;
  let titleDirty = true;
  let run: DemoRunState | undefined;
  let runIndex = 0;
  let stepCost = 0;
  /** The title card under a starting run, cell by cell, while the dissolve lasts. */
  let dissolve: { readonly cells: readonly (CellSnapshot | undefined)[]; readonly width: number; readonly height: number; step: number } | undefined;
  const pausedBy = new Set<PauseReason>();

  // Stats.
  let frames = 0;
  let overBudgetFrames = 0;
  let lastFrameMs = 0;
  let maxFrameMs = 0;
  let totalMs = 0;
  let loops = 0;
  const recent = new Uint8Array(DEMO_BUDGET_WINDOW);
  let windowOver = 0;
  /** Frames since the window was last cleared (a start, a new rate, a retry): the warm-up counts from here. */
  let windowFrames = 0;
  /** The rate frames are drawn at: `fps` until the demo goes over budget, then DEMO_MIN_FPS. */
  let drawFps = fps;
  /** Budget fallbacks in a row (a run that ends on its own clears it): the retry wait doubles with each. */
  let budgetFalls = 0;
  let cancelRetry: (() => void) | undefined;
  /** The retry came due while the preview was paused: it happens on resume. */
  let retryDue = false;

  const stats: DemoStats = {
    get frames() {
      return frames;
    },
    get overBudgetFrames() {
      return overBudgetFrames;
    },
    get lastFrameMs() {
      return lastFrameMs;
    },
    get maxFrameMs() {
      return maxFrameMs;
    },
    get meanFrameMs() {
      return frames === 0 ? 0 : totalMs / frames;
    },
    get loops() {
      return loops;
    },
    get run() {
      return runIndex;
    },
  };

  const viewSize = (): Size => {
    const s = display.surface();
    const r = rectIntersect(viewport, rect(0, 0, s.width, s.height));
    return { width: r.width, height: r.height };
  };

  const drawCtx = (now: number): DrawCtx => ({ timeMs: now, theme, reducedMotion });

  const drawTitle = (now: number): void => {
    drawGameTitleCard(display.surface().view(viewport), game, drawCtx(now));
    titleDirty = false;
    display.present();
  };

  const loop: FixedStepLoop = createFixedStepLoop(
    clock,
    { simHz: fps, renderFps: fps, maxCatchUpSteps: 1 },
    {
      step: () => {
        if (phase === 'title') {
          titleLeftMs -= periodMs;
          if (titleLeftMs <= 1e-6) safely(beginRun);
          stepCost = 0;
          return;
        }
        if (phase !== 'demo' || run === undefined) return;
        const current = run;
        let over = false;
        const cost = stopwatch();
        const ok = safely(() => {
          over = current.advance();
        });
        stepCost = cost();
        if (ok && over && phase === 'demo') endRun();
      },
      render: (_alpha, _frame, now) => {
        if (phase === 'title') {
          if (titleDirty) drawTitle(now);
          return;
        }
        if (phase !== 'demo' || run === undefined) return;
        const current = run;
        const cost = stopwatch();
        const view = display.surface().view(viewport);
        if (!safely(() => current.draw(view, now))) return;
        if (dissolve !== undefined) mixTitle(view);
        // A frame pays for the steps of its period: at a lowered draw rate, for about two.
        record((stepCost * fps) / drawFps + cost());
        stepCost = 0;
        if (phase === 'demo') display.present();
      },
      ready: () => !display.backpressure,
    },
  );

  /** Runs game code; on a throw, switches to the title card for good and reports. False on error. */
  function safely(fn: () => void): boolean {
    try {
      fn();
      return true;
    } catch (error) {
      goStatic('error');
      options.onError?.(error);
      return false;
    }
  }

  function beginRun(): void {
    run = createDemoRun({ game, index: runIndex, size: viewSize(), fps, theme: () => theme });
    // Every run starts at the demo's own rate again: a slow moment during the last one is over.
    setDrawFps(fps);
    stepCost = 0;
    phase = 'demo';
    dissolve = reducedMotion ? undefined : snapshotTitle();
  }

  /** The title card as it is on screen now (the dissolve's starting picture). */
  function snapshotTitle(): typeof dissolve {
    const view = display.surface().view(viewport);
    const cells: (CellSnapshot | undefined)[] = [];
    for (let y = 0; y < view.height; y++) for (let x = 0; x < view.width; x++) cells.push(view.cellAt(x, y));
    return { cells, width: view.width, height: view.height, step: 0 };
  }

  /** One mixed frame: puts the title card back over the cells the dither has not switched yet. */
  function mixTitle(view: Surface): void {
    const d = dissolve!;
    d.step++;
    if (d.step > DEMO_DISSOLVE_FRAMES || view.width !== d.width || view.height !== d.height) {
      dissolve = undefined;
      return;
    }
    for (let y = 0; y < d.height; y++) {
      for (let x = 0; x < d.width; x++) {
        const cell = d.cells[y * d.width + x];
        // Continuation cells come back with their wide lead; a lead decides for both of its cells.
        if (cell === undefined || cell.width === 0 || dissolveShowsDemo(x, y, d.step)) continue;
        view.set(x, y, cell.glyph === '' ? ' ' : cell.glyph, { fg: cell.fg, bg: cell.bg, attrs: cell.attrs, underlineColor: cell.underlineColor, ...(cell.link !== 0 ? { link: cell.link } : {}) });
      }
    }
  }

  function endRun(): void {
    budgetFalls = 0;
    loops++;
    runIndex++;
    run = undefined;
    dissolve = undefined;
    phase = 'title';
    titleLeftMs = DEMO_TITLE_MS;
    titleDirty = true;
  }

  /** The budget of one drawn frame now: by the preview's area, and by how many steps a frame carries. */
  function frameBudgetMs(): number {
    return (demoBudgetMs(viewSize(), baseBudgetMs) * fps) / drawFps;
  }

  function clearWindow(): void {
    recent.fill(0);
    windowOver = 0;
    windowFrames = 0;
  }

  function setDrawFps(next: number): void {
    if (next === drawFps) return;
    drawFps = next;
    loop.setRenderFps(next);
    clearWindow();
  }

  function record(ms: number): void {
    frames++;
    windowFrames++;
    lastFrameMs = ms;
    totalMs += ms;
    if (ms > maxFrameMs) maxFrameMs = ms;
    const budgetMs = frameBudgetMs();
    const over = ms > budgetMs;
    if (over) overBudgetFrames++;
    if (windowFrames <= DEMO_WARMUP_FRAMES) return;
    const slot = windowFrames % DEMO_BUDGET_WINDOW;
    windowOver += (over ? 1 : 0) - recent[slot]!;
    recent[slot] = over ? 1 : 0;
    if (!enforce || windowOver < DEMO_BUDGET_STRIKES) return;
    const report = { ...snapshotStats(), gameId: game.meta.id, budgetMs, drawFps };
    if (drawFps > DEMO_MIN_FPS) {
      // First draw less often: the same share of a second then pays for a costlier frame.
      setDrawFps(DEMO_MIN_FPS);
      options.onBudgetExceeded?.({ ...report, action: 'slower', retryInMs: undefined });
      return;
    }
    goStatic('budget');
    const wait = retryMs > 0 ? Math.min(DEMO_BUDGET_RETRY_MAX_MS, retryMs * 2 ** budgetFalls) : undefined;
    budgetFalls++;
    if (wait !== undefined) cancelRetry = clock.at(clock.now() + wait, retryAfterBudget);
    options.onBudgetExceeded?.({ ...report, action: 'still', retryInMs: wait });
  }

  /** The wait after a budget fallback is over: the demo starts again (on resume, when paused now). */
  function retryAfterBudget(): void {
    cancelRetry = undefined;
    if (phase !== 'static' || staticReason !== 'budget') return;
    if (pausedBy.size > 0) {
      retryDue = true;
      return;
    }
    retryDue = false;
    staticReason = undefined;
    clearWindow();
    begin();
  }

  function dropRetry(): void {
    cancelRetry?.();
    cancelRetry = undefined;
    retryDue = false;
  }

  function snapshotStats(): DemoStats {
    return { frames, overBudgetFrames, lastFrameMs, maxFrameMs, meanFrameMs: stats.meanFrameMs, loops, run: runIndex };
  }

  function goStatic(reason: DemoStaticReason): void {
    staticReason = reason;
    run = undefined;
    dissolve = undefined;
    loop.stop();
    if (phase === 'stopped') return;
    phase = 'static';
    drawTitle(clock.now());
  }

  function begin(): void {
    if (!isAnimatedDemo(spec, reducedMotion) || staticReason === 'budget' || staticReason === 'error') {
      staticReason ??= reducedMotion ? 'reduced-motion' : 'spec';
      phase = 'static';
      drawTitle(clock.now());
      return;
    }
    phase = 'title';
    titleLeftMs = options.dwellMs ?? DEMO_DWELL_MS;
    titleDirty = true;
    loop.start();
  }

  const runner: DemoRunner = {
    get phase() {
      return phase;
    },
    get staticReason() {
      return phase === 'static' ? staticReason : undefined;
    },
    fps,
    get drawFps() {
      return drawFps;
    },
    stats,
    get pausedBy() {
      return pausedBy;
    },
    start() {
      if (phase !== 'stopped') return;
      begin();
    },
    stop() {
      loop.stop();
      dropRetry();
      // A later start() is a new try, not the rest of a budget fallback.
      if (staticReason === 'budget') staticReason = undefined;
      run = undefined;
      dissolve = undefined;
      phase = 'stopped';
    },
    pause(reason) {
      pausedBy.add(reason);
      loop.pause(reason);
    },
    resume(reason) {
      pausedBy.delete(reason);
      loop.resume(reason);
      if (retryDue && pausedBy.size === 0) retryAfterBudget();
    },
    setViewport(next) {
      const before = viewSize();
      viewport = next;
      const after = viewSize();
      if (phase === 'static') {
        drawTitle(clock.now());
        return;
      }
      titleDirty = true;
      if (run !== undefined && (before.width !== after.width || before.height !== after.height)) {
        const current = run;
        safely(() => current.resize(after));
      }
      loop.requestRender();
    },
    setTheme(next) {
      theme = next;
      if (phase === 'static') drawTitle(clock.now());
      else {
        titleDirty = true;
        loop.requestRender();
      }
    },
    setReducedMotion(next) {
      if (next === reducedMotion) return;
      reducedMotion = next;
      if (phase === 'stopped') return;
      // Restart the timeline under the new setting (static ↔ animated).
      loop.stop();
      run = undefined;
      if (staticReason === 'reduced-motion' || staticReason === 'spec') staticReason = spec.kind === 'static' ? 'spec' : undefined;
      begin();
    },
  };
  begin();
  return runner;
}

/** Options for `runDemoHeadless`. */
export interface HeadlessDemoOptions {
  /** Demo frames to run (default one full loop at the demo's fps, capped at 600). */
  readonly frames?: number;
  /** Which run (seed or recording) to play (default 0). */
  readonly index?: number;
  readonly theme: ThemeTokens;
  /** Timer for the per-frame cost (default `performance.now`). */
  readonly cpuNow?: () => number;
  /** Engine-clock time handed to draw calls for frame `i` (default `i × period`). */
  readonly timeOf?: (frame: number) => number;
}

/** What `runDemoHeadless` measured. */
export interface HeadlessDemoResult {
  /** Step plus draw per frame, ms. */
  readonly frameMs: readonly number[];
  readonly maxFrameMs: number;
  readonly meanFrameMs: number;
  /** Frames over DEMO_FRAME_BUDGET_MS, warm-up frames excluded. */
  readonly overBudget: number;
  /** The run ended on its own (loop length, result or `finished`) before `frames`. */
  readonly finished: boolean;
}

/**
 * Plays a demo run synchronously into `view`, timing every frame: the budget test a game's own
 * suite can run in CI ("our demo stays under 2 ms"), and the source of `sudocade doctor --bench` preview
 * numbers. Static demos have no frames.
 */
export function runDemoHeadless(game: AnyGameModule, view: Surface, options: HeadlessDemoOptions): HeadlessDemoResult {
  const spec: DemoSpec<unknown> = game.demo;
  if (spec.kind === 'static') return { frameMs: [], maxFrameMs: 0, meanFrameMs: 0, overBudget: 0, finished: true };
  const fps = demoFps(spec);
  const cpuNow = options.cpuNow ?? (() => performance.now());
  const total = options.frames ?? Math.min(600, Math.ceil(((spec.loopMs ?? DEMO_DEFAULT_LOOP_MS) * fps) / 1000));
  const run = createDemoRun({ game, index: options.index ?? 0, size: { width: view.width, height: view.height }, fps, theme: () => options.theme });
  const frameMs: number[] = [];
  let finished = false;
  for (let i = 0; i < total && !finished; i++) {
    const t0 = cpuNow();
    finished = run.advance();
    run.draw(view, options.timeOf?.(i) ?? (i * 1000) / fps);
    frameMs.push(cpuNow() - t0);
  }
  const counted = frameMs.slice(DEMO_WARMUP_FRAMES);
  return {
    frameMs,
    maxFrameMs: frameMs.reduce((a, b) => Math.max(a, b), 0),
    meanFrameMs: frameMs.length === 0 ? 0 : frameMs.reduce((a, b) => a + b, 0) / frameMs.length,
    overBudget: counted.filter((ms) => ms > DEMO_FRAME_BUDGET_MS).length,
    finished,
  };
}
