/**
 * Time: the Clock, the fixed-step loop and the adaptive quality ladder.
 *
 * Simulation runs in fixed steps at the game's `simHz`; rendering runs at its own rate and receives
 * an interpolation alpha (Fiedler's "Fix Your Timestep!", report 05 §3.1). Timers are `setTimeout`
 * to **absolute deadlines** (p99 lateness 1.1 ms on Node, 2.0 ms on Bun), never `setInterval` (drifts)
 * or a busy spin (100% CPU on Bun) or `Atomics.wait` (wakes 3–5 ms late on macOS).
 *
 * The loop pauses while any pause reason is active (focus lost, window hidden, pause menu, a session
 * jump, a too-small window): the hub runs next to agents all day, so idle CPU must be about 0.
 *
 * One wake-up, in order: run due steps (the host samples input right before each `step`), then, when
 * a render is due and `ready()` allows it, `render`. The host's render hook draws, calls
 * `presenter.present()` and feeds the ladder; when a fence ack arrives for a frame that had to be
 * skipped, the host calls `requestRender()`, so pacing follows the terminal rather than the timer.
 */

import type { ColorDepth } from './color.js';
import type { PixelMode } from './glyph.js';

/** Monotonic time and absolute-deadline timers. Tests use a manual clock that advances on demand. */
export interface Clock {
  /** Milliseconds on a monotonic clock (`performance.now()` in production). */
  now(): number;
  /**
   * Runs `callback` once at (or just after) the absolute time `at`. Returns a cancel function.
   * A deadline in the past fires on the next turn of the event loop.
   */
  at(at: number, callback: () => void): () => void;
}

/** Why the loop is paused. Several can hold at once; the loop runs only when none does. */
export type PauseReason = 'focus' | 'hidden' | 'menu' | 'overlay' | 'session-jump' | 'too-small' | 'net-wait' | 'host';

/** Fixed-step settings. */
export interface FixedStepConfig {
  /** Simulation rate (30 or 60 for real-time games). */
  readonly simHz: number;
  /** Most sim steps run in one wake-up before the backlog is dropped (spiral-of-death guard). */
  readonly maxCatchUpSteps: number;
  /** Elapsed time is clamped to this per wake-up, so a sleep or debugger stop is not "replayed". */
  readonly maxDeltaMs: number;
  /** Starting render rate; the ladder changes it at run time. */
  readonly renderFps: number;
  /**
   * Wake a little early and spin the last ~1 ms to each step deadline (report 05 §3.1: p99 lateness
   * 0.1 ms instead of 1–2 ms). Costs CPU, so only fighters ask for it, and the loop drops it while
   * unfocused, hidden or on battery-saver.
   */
  readonly highPrecision?: boolean;
}

/** Defaults from report 05 §3.1. */
export const FIXED_STEP_DEFAULTS: Omit<FixedStepConfig, 'simHz'> = Object.freeze({
  maxCatchUpSteps: 5,
  maxDeltaMs: 250,
  renderFps: 30,
});

/** What the loop calls. */
export interface LoopHooks {
  /** Advances the simulation by one fixed step. `frame` counts steps from 0. */
  step(frame: number): void;
  /**
   * Draws and presents. `alpha` in [0, 1) is how far real time has moved past the last step, for
   * interpolating positions; `frame` is the last step run; `now` is the clock reading this render
   * belongs to, for cosmetic animation (`DrawCtx.timeMs`). Called at the render rate, or once after
   * `requestRender()` while paused or idle.
   */
  render(alpha: number, frame: number, now: number): void;
  /**
   * When defined and false, the loop skips this render slot and counts it in `stats.skippedRenders`
   * (the presenter has MAX_FENCES_IN_FLIGHT fences out). Steps still run. Not consulted for
   * `requestRender()`.
   */
  ready?(): boolean;
  /**
   * When defined and true, the game cannot change without input, so the loop stops waking up until
   * `wake()` (CPU ≈ 0 for board games waiting on a move).
   */
  idle?(): boolean;
  /**
   * When defined and true, input is queued that the next step will apply. A render slot that comes
   * due before that step (render slots and step deadlines drift apart after `requestRender()`,
   * `resume()` or `wake()`) is held until right after the step, at most one step period, so the
   * frame shows the input instead of going out a frame early without it (Phase 0 gate, D2).
   */
  pending?(): boolean;
}

/** Live loop numbers for the ladder and `--perf`. */
export interface LoopStats {
  /** Steps run so far. */
  readonly frame: number;
  /** Render rate in effect. */
  readonly renderFps: number;
  /** Steps dropped by the catch-up guard. */
  readonly droppedSteps: number;
  /** Render slots skipped because `ready()` said no (backpressure). */
  readonly skippedRenders: number;
  /** Renders per second actually achieved over the last second (the ladder compares it to the target). */
  readonly achievedFps: number;
  /** Most recent wake-up lateness versus its deadline, ms. */
  readonly lateMs: number;
}

/** The fixed-step loop (implemented in `src/engine/loop`). */
export interface FixedStepLoop {
  /** Starts scheduling (no-op when running). */
  start(): void;
  /** Stops and cancels the pending timer. Steps already run are kept. */
  stop(): void;
  /** Adds a pause reason. Pausing also resets the accumulator, so resuming never fast-forwards. */
  pause(reason: PauseReason): void;
  /** Removes a pause reason; the loop resumes when none is left. */
  resume(reason: PauseReason): void;
  /** Active pause reasons. */
  readonly pausedBy: ReadonlySet<PauseReason>;
  /** True between start() and stop(). */
  readonly running: boolean;
  /** Changes the render rate (the ladder's fps hook). Sim rate never changes. */
  setRenderFps(fps: number): void;
  /** Renders once soon even if paused or idle (resize, theme change, overlay opened). */
  requestRender(): void;
  /** Leaves idle mode after input arrived. */
  wake(): void;
  readonly stats: LoopStats;
}

/** One rung of the quality ladder. */
export interface QualityStep {
  readonly fps: number;
  /** Pixel mode for blits (finest first: octant → half; report 05 §2.8 #10). */
  readonly pixelMode: PixelMode;
  /** Colour depth the presenter quantizes to (24-bit → 5-bit RGB → 256). */
  readonly colorDepth: ColorDepth;
  /** Bits per RGB channel at truecolor (8 exact, 5 for the reduced step). */
  readonly rgbBits: 4 | 5 | 6 | 8;
}

/** One frame's measurements, fed to the ladder after every present. */
export interface FrameSample {
  readonly bytes: number;
  readonly encodeMs: number;
  /** Fence latency of the frame acknowledged since the last sample, when one was. */
  readonly fenceLatencyMs?: number;
  /** The frame was skipped because of backpressure. */
  readonly skipped: boolean;
  /** Writer's synchronous write time for the frame, when reported. */
  readonly writeMs?: number;
  /**
   * The frame reached its byte cap and rows were held back for the next one
   * (`FrameStats.deferredRows`): it needed more bytes than the target, which is load.
   */
  readonly deferred?: boolean;
}

/**
 * Adaptive quality (report 02 §4.3): when fence latency exceeds the frame period for several frames,
 * or several frames carry more bytes than the budget aims for, step down fps first, then pixel
 * resolution, then colour depth; recover slowly (one rung after a sustained period of headroom).
 */
export interface QualityLadder {
  /** Rungs from best to worst. */
  readonly rungs: readonly QualityStep[];
  /** The rung in effect. */
  readonly current: QualityStep;
  /** Why it last moved, for a log. */
  readonly why?: string;
  /** Feeds a sample; returns the new rung when it changed, else undefined. */
  observe(sample: FrameSample, now: number): QualityStep | undefined;
  /** Returns to the best rung (new game, terminal changed). */
  reset(): void;
}
