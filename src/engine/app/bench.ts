/**
 * `sudocade doctor --bench`: how fast this machine and this terminal run a real game frame.
 *
 * The live bench runs Cloud Hopper in attract mode (the bot flies; nothing waits for a player) in
 * the actual terminal at its current size for 5 s at a fixed 30 fps, through the same writer worker
 * and fence pacing as `sudocade play`, and reports what the synthesis gates are written in (§3.8):
 * achieved fps, encode ms per frame, bytes per frame and process CPU (main thread plus the writer
 * worker; Node's `process.cpuUsage()` covers every thread). Off a terminal it runs the same game
 * headless into a discarding sink, as an estimate for a Ghostty-class terminal.
 *
 * Timing uses the wall clock and `process.cpuUsage()`; benchmarks are not simulation code.
 */

import type { AnyGameModule, FrameStats, Size, TerminalCaps } from '../contracts/index.js';
import type { Clock } from '../contracts/loop.js';
import { startGameSession } from '../game/index.js';
import { createActionTracker, createHeldKeys } from '../input/index.js';
import { systemClock } from '../loop/index.js';
import { createCellPresenter, createGlyphMeasure, createSurface } from '../render/index.js';
import { capsFromEnvironment } from '../term/index.js';
import { inputCapsOf, measureUnicodeOf, surfaceCapsOf } from './caps.js';
import { quantizerFor, randomSeed } from './play.js';
import { DEFAULT_BOT_NAME } from './seats.js';
import { DUCK_THEME } from './theme.js';

/** Default bench length (the task's gate: 5 s). */
export const BENCH_DURATION_MS: number = 5000;
/**
 * Run time before the measured window opens. The first seconds of a cold run are V8 compiling the
 * render and encode paths (21% CPU in second one, about 3% from second six on): averaging them in
 * made the bench read about 10% for a game that sustains about 3% (Phase 0 gate, §1).
 */
export const BENCH_WARMUP_MS: number = 2000;
/** Default bench rate: the default play rate (synthesis §3.8: 30 fps default, 60 opt-in). */
export const BENCH_FPS: number = 30;
/** The size the headless bench draws at when there is no terminal to ask. */
export const BENCH_HEADLESS_SIZE: Size = Object.freeze({ width: 120, height: 40 });

/** CPU time used so far, in microseconds (`process.cpuUsage()`). */
export interface CpuSample {
  readonly user: number;
  readonly system: number;
}

/** Mean, 95th percentile and maximum of a series. */
export interface Spread {
  readonly mean: number;
  readonly p95: number;
  readonly max: number;
}

/** What the bench measured. Field names are part of `sudocade doctor --json`. */
export interface BenchReport {
  /** 'live': in this terminal; 'headless': no terminal, bytes discarded. */
  readonly kind: 'live' | 'headless';
  readonly game: string;
  readonly size: Size;
  /** The measured window (after the warm-up). */
  readonly durationMs: number;
  /** Run time before the window, not measured (BENCH_WARMUP_MS). */
  readonly warmupMs: number;
  readonly targetFps: number;
  /** Frames presented (sent to the terminal, or discarded headless). */
  readonly frames: number;
  /** Frames the loop skipped (presenter backpressure, writer backlog). */
  readonly skipped: number;
  readonly fps: number;
  /** `present()` time: diff, encode and hand-over to the writer. */
  readonly encodeMs: Spread;
  readonly bytesPerFrame: { readonly mean: number; readonly max: number };
  readonly bytesPerSecond: number;
  /** Process CPU (all threads) as a percentage of one core over the run. */
  readonly cpuPercent: number;
  readonly cpuUserMs: number;
  readonly cpuSystemMs: number;
  /** Write-to-reply time of the DSR fences (the presenter's own tally), when the terminal answered them. */
  readonly fenceLatencyMs?: { readonly mean: number; readonly max: number };
}

/** Collects frame stats during a run. */
export interface BenchMeter {
  /** Starts the clocks (call right before the first frame). */
  start(): void;
  /** One presented or skipped frame. */
  frame(stats: FrameStats): void;
  /** The presenter's fence latency tally (`CellPresenter.fenceStats`), at the end of the run. */
  fences(meanMs: number, maxMs: number): void;
  /** Frames the loop skipped without calling present (backpressure). */
  skippedByLoop(count: number): void;
  finish(): BenchReport;
}

/** Options for `createBenchMeter`. */
export interface BenchMeterOptions {
  readonly kind: BenchReport['kind'];
  readonly game: string;
  readonly size: Size;
  readonly targetFps: number;
  readonly now: () => number;
  readonly cpu: () => CpuSample;
  /** Frames for this long after `start()` are not measured; the window opens after it (default 0). */
  readonly warmupMs?: number;
}

/** The value below which `p` of the sorted samples fall (nearest rank). */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[rank]!;
}

function spread(values: readonly number[]): Spread {
  if (values.length === 0) return { mean: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((a, b) => a + b, 0);
  return { mean: sum / values.length, p95: percentile(sorted, 0.95), max: sorted[sorted.length - 1]! };
}

/** A meter for one bench run. */
export function createBenchMeter(options: BenchMeterOptions): BenchMeter {
  const encode: number[] = [];
  const bytes: number[] = [];
  let fenceLatency: { mean: number; max: number } | undefined;
  let skipped = 0;
  let loopSkipped = 0;
  const warmupMs = Math.max(0, options.warmupMs ?? 0);
  let t0 = options.now();
  let cpu0 = options.cpu();
  let warmUntil = t0 + warmupMs;
  let measuring = warmupMs === 0;
  return {
    start() {
      t0 = options.now();
      cpu0 = options.cpu();
      warmUntil = t0 + warmupMs;
      measuring = warmupMs === 0;
    },
    frame(stats) {
      if (!measuring) {
        const now = options.now();
        if (now < warmUntil) return;
        // The window opens here. This frame's work was done before now, so it is not counted.
        measuring = true;
        t0 = now;
        cpu0 = options.cpu();
        return;
      }
      if (stats.skipped) {
        skipped++;
        return;
      }
      encode.push(stats.encodeMs);
      bytes.push(stats.bytes);
    },
    fences(meanMs, maxMs) {
      fenceLatency = { mean: meanMs, max: maxMs };
    },
    skippedByLoop(count) {
      loopSkipped = Math.max(loopSkipped, count);
    },
    finish() {
      const durationMs = Math.max(1, options.now() - t0);
      const cpu1 = options.cpu();
      const userMs = (cpu1.user - cpu0.user) / 1000;
      const systemMs = (cpu1.system - cpu0.system) / 1000;
      const totalBytes = bytes.reduce((a, b) => a + b, 0);
      return {
        kind: options.kind,
        game: options.game,
        size: options.size,
        durationMs,
        warmupMs,
        targetFps: options.targetFps,
        frames: bytes.length,
        skipped: skipped + loopSkipped,
        fps: (bytes.length * 1000) / durationMs,
        encodeMs: spread(encode),
        bytesPerFrame: { mean: bytes.length > 0 ? totalBytes / bytes.length : 0, max: bytes.length > 0 ? Math.max(...bytes) : 0 },
        bytesPerSecond: (totalBytes * 1000) / durationMs,
        cpuPercent: ((userMs + systemMs) / durationMs) * 100,
        cpuUserMs: userMs,
        cpuSystemMs: systemMs,
        ...(fenceLatency !== undefined ? { fenceLatencyMs: fenceLatency } : {}),
      };
    },
  };
}

/** The process's CPU usage (every thread). */
export function processCpu(): CpuSample {
  const { user, system } = process.cpuUsage();
  return { user, system };
}

/**
 * The environment the headless bench pretends to run in: a Ghostty-class GPU terminal (truecolor,
 * kitty keyboard, sync output), so its numbers compare with the gates in the synthesis.
 */
export function headlessBenchCaps(platform: string): TerminalCaps {
  return capsFromEnvironment({
    env: { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', COLORTERM: 'truecolor' },
    isTTY: true,
    platform,
    vtInput: true,
  });
}

/** Options for `runHeadlessBench`. */
export interface HeadlessBenchOptions {
  readonly game: AnyGameModule;
  readonly size?: Size;
  /** The measured window (default BENCH_DURATION_MS). */
  readonly durationMs?: number;
  /** Unmeasured run time before the window (default BENCH_WARMUP_MS). */
  readonly warmupMs?: number;
  readonly fps?: number;
  readonly clock?: Clock;
  readonly cpu?: () => CpuSample;
  readonly caps?: TerminalCaps;
  readonly seed?: number;
}

/**
 * Runs `game` in attract mode with no terminal: frames are encoded exactly as for a terminal and then
 * discarded. Fences are off (nothing would answer them).
 */
export async function runHeadlessBench(options: HeadlessBenchOptions): Promise<BenchReport> {
  const { game } = options;
  const size = options.size ?? BENCH_HEADLESS_SIZE;
  const fps = options.fps ?? BENCH_FPS;
  const clock = options.clock ?? systemClock();
  const caps = options.caps ?? headlessBenchCaps(process.platform);
  const root = createSurface({ size, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
  const presenter = await createCellPresenter({
    caps,
    quantizer: quantizerFor(caps, undefined),
    budget: caps.budget,
    fd: -1,
    writer: 'inline',
    sink: () => undefined,
    now: () => clock.now(),
  });
  const warmupMs = options.warmupMs ?? BENCH_WARMUP_MS;
  const meter = createBenchMeter({ kind: 'headless', game: game.meta.id, size, targetFps: fps, now: () => clock.now(), cpu: options.cpu ?? processCpu, warmupMs });
  const tracker = createActionTracker([], createHeldKeys(false));
  meter.start();
  const session = startGameSession({
    game,
    seed: options.seed ?? randomSeed(),
    opts: { mode: 'attract', seats: [{ kind: 'bot', name: DEFAULT_BOT_NAME, level: 'hard' }], viewport: size, options: {}, perks: [] },
    clock,
    display: {
      surface: () => root,
      present: () => {
        const stats = presenter.present(root, { cursor: null, fence: false });
        meter.frame(stats);
        return stats;
      },
      backpressure: false,
    },
    input: { onEvent: () => () => undefined },
    tracker,
    inputCaps: inputCapsOf(caps),
    viewport: { x: 0, y: 0, width: size.width, height: size.height },
    theme: DUCK_THEME.tokens,
    loop: { renderFps: fps },
  });
  const cancel = clock.at(clock.now() + warmupMs + (options.durationMs ?? BENCH_DURATION_MS), () => session.stop());
  await session.done;
  cancel();
  meter.skippedByLoop(session.loopStats.skippedRenders);
  const report = meter.finish();
  await presenter.dispose();
  return report;
}
