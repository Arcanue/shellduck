/**
 * The fixed-step loop (Fiedler's "Fix Your Timestep!", report 05 §3.1).
 *
 * Simulation advances in fixed steps of `1000 / simHz` ms fed by an accumulator of real elapsed
 * time; rendering runs on its own grid of `1000 / renderFps` ms and receives how far real time has
 * moved past the last step (alpha) for interpolation. One timer is armed at a time, at the earlier
 * of the next step deadline and the next render deadline, always as an **absolute** time so lateness
 * never accumulates into drift.
 *
 * Guards:
 * - Elapsed time is clamped to `maxDeltaMs` per wake, so a laptop sleep or a debugger stop is not
 *   replayed as a burst of steps.
 * - At most `maxCatchUpSteps` steps run per wake; the rest of the backlog is dropped and counted
 *   (spiral-of-death guard), keeping the fractional remainder so alpha stays continuous.
 * - Pausing resets the accumulator, so resuming never fast-forwards.
 * - While paused or idle nothing is armed at all (CPU ≈ 0) except a one-off render after
 *   `requestRender()`.
 *
 * Hooks may call back into the loop (pause, stop, requestRender, setRenderFps) from inside `step` or
 * `render`: the loop re-checks its state after every hook and re-arms once at the end of the wake.
 */

import type { Clock, FixedStepConfig, FixedStepLoop, InputEvent, LoopHooks, LoopStats, PauseReason } from '../contracts/index.js';
import { FIXED_STEP_DEFAULTS } from '../contracts/index.js';
import { DEFAULT_SPIN_MS, isPreciseClock } from './clock.js';

/**
 * Tolerance for comparing accumulated floating-point times with step and render deadlines. Deadlines
 * like `16.666…` ms are not exactly representable; without a tolerance a manual clock advanced by
 * exactly one second could run 59 steps at 60 Hz instead of 60. Timers are armed half a tolerance
 * early and deadlines count as reached within a whole one, so rounding can never make a wake miss
 * the step or frame it was armed for (which would cost an extra wake-up and a millisecond).
 */
const TIME_EPSILON_MS = 1e-6;

/** Largest alpha handed to `render`: the contract promises alpha in [0, 1). */
const ALPHA_MAX = 1 - 2 ** -20;

/** Render timestamps kept for `achievedFps` (comfortably more than any render rate in one second). */
const FPS_HISTORY = 256;

/** Extra loop options that are not part of the shared contract. */
export interface FixedStepOptions {
  /**
   * How long before each deadline a precise clock starts spinning when `highPrecision` is on
   * (default DEFAULT_SPIN_MS).
   */
  readonly spinMs?: number;
}

/** Validates a config and fills defaults. Throws RangeError on values the loop cannot run with. */
export function resolveFixedStepConfig(config: Pick<FixedStepConfig, 'simHz'> & Partial<FixedStepConfig>): FixedStepConfig {
  const full: FixedStepConfig = { ...FIXED_STEP_DEFAULTS, ...config };
  if (!(Number.isFinite(full.simHz) && full.simHz > 0)) throw new RangeError(`simHz must be a positive number, got ${full.simHz}`);
  if (!(Number.isInteger(full.maxCatchUpSteps) && full.maxCatchUpSteps >= 1)) throw new RangeError(`maxCatchUpSteps must be an integer ≥ 1, got ${full.maxCatchUpSteps}`);
  if (!(Number.isFinite(full.maxDeltaMs) && full.maxDeltaMs > 0)) throw new RangeError(`maxDeltaMs must be a positive number, got ${full.maxDeltaMs}`);
  assertFps(full.renderFps);
  return full;
}

function assertFps(fps: number): void {
  if (!(Number.isFinite(fps) && fps > 0 && fps <= 1000)) throw new RangeError(`render fps must be in (0, 1000], got ${fps}`);
}

/** A fixed-step loop driven by `clock`. Missing config fields come from FIXED_STEP_DEFAULTS. */
export function createFixedStepLoop(
  clock: Clock,
  config: Pick<FixedStepConfig, 'simHz'> & Partial<FixedStepConfig>,
  hooks: LoopHooks,
  options: FixedStepOptions = {},
): FixedStepLoop {
  const cfg = resolveFixedStepConfig(config);
  const stepMs = 1000 / cfg.simHz;
  const spinMs = options.spinMs ?? DEFAULT_SPIN_MS;
  const precise = cfg.highPrecision === true && isPreciseClock(clock) ? clock : undefined;

  const pausedBy = new Set<PauseReason>();
  let running = false;
  let idling = false;
  let renderRequested = false;

  // Time bookkeeping. `lastTime` is the clock reading the accumulator was last advanced to.
  let lastTime = clock.now();
  let acc = 0;
  let nextRenderAt = lastTime;
  let renderPeriod = 1000 / cfg.renderFps;
  let renderFps = cfg.renderFps;

  // Timer state.
  let cancelTimer: (() => void) | undefined;
  let armedFor = 0;
  let ticking = false;

  // Stats.
  let steps = 0;
  let droppedSteps = 0;
  let skippedRenders = 0;
  let lateMs = 0;
  const renderTimes = new Float64Array(FPS_HISTORY);
  let renderCount = 0;
  /** `steps` as of the last render: when it differs, some simulated state was never drawn. */
  let drawnSteps = 0;

  const active = (): boolean => running && pausedBy.size === 0 && !idling;

  const disarm = (): void => {
    cancelTimer?.();
    cancelTimer = undefined;
  };

  /** Arms the one timer for the next thing due. A no-op inside a wake (the wake re-arms at its end). */
  const arm = (): void => {
    if (ticking) return;
    disarm();
    if (!running) return;
    let deadline: number;
    if (renderRequested) {
      deadline = clock.now();
    } else if (active()) {
      // Arm half a tolerance early, so the wake always sees the deadline as reached (see below).
      const stepAt = lastTime + Math.max(0, stepMs - acc - TIME_EPSILON_MS / 2);
      deadline = Math.min(stepAt, nextRenderAt - TIME_EPSILON_MS / 2);
    } else {
      return;
    }
    armedFor = deadline;
    cancelTimer = precise !== undefined && active() && !renderRequested ? precise.atPrecise(deadline, tick, spinMs) : clock.at(deadline, tick);
  };

  const render = (now: number): void => {
    const alpha = Math.min(Math.max(acc / stepMs, 0), ALPHA_MAX);
    renderTimes[renderCount % FPS_HISTORY] = now;
    renderCount++;
    drawnSteps = steps;
    hooks.render(alpha, steps - 1, now);
  };

  /** Runs due steps, then a render if one is due. Returns early when a hook paused or stopped the loop. */
  const runActive = (now: number): void => {
    const elapsed = Math.min(Math.max(0, now - lastTime), cfg.maxDeltaMs);
    lastTime = now;
    acc += elapsed;

    let ran = 0;
    while (acc + TIME_EPSILON_MS >= stepMs) {
      if (ran >= cfg.maxCatchUpSteps) {
        const dropped = Math.floor((acc + TIME_EPSILON_MS) / stepMs);
        droppedSteps += dropped;
        acc = Math.max(0, acc - dropped * stepMs);
        break;
      }
      hooks.step(steps);
      steps++;
      ran++;
      acc = Math.max(0, acc - stepMs);
      if (!active()) {
        // A step paused or stopped the loop. A render it asked for still happens, and so does one
        // for the state it left: nothing else would draw it until the next wake.
        if (running && (renderRequested || drawnSteps !== steps)) {
          renderRequested = false;
          render(now);
        }
        return;
      }
    }

    const slotDue = now + TIME_EPSILON_MS >= nextRenderAt;
    if (renderRequested) {
      // Requested renders bypass `ready()` (contract) and start a new cadence, so an ack-driven render
      // is not followed by a grid slot a moment later.
      renderRequested = false;
      render(now);
      nextRenderAt = now + renderPeriod;
    } else if (slotDue && ran === 0 && hooks.pending?.() === true) {
      // Input is waiting for the next step: draw right after it rather than now without it.
      nextRenderAt = lastTime + Math.max(0, stepMs - acc);
    } else if (slotDue) {
      if (hooks.ready !== undefined && !hooks.ready()) skippedRenders++;
      else render(now);
      nextRenderAt += renderPeriod;
      if (nextRenderAt <= now + TIME_EPSILON_MS) nextRenderAt = now + renderPeriod;
    }

    if (running && pausedBy.size === 0 && hooks.idle?.() === true) {
      idling = true;
      // The step that made the game idle (a pause card, a game-over screen) often lands between
      // render slots. Idle arms no timer, so draw it now or it stays undrawn until the next input:
      // on terminals without key-release events that froze the screen (Phase 0 gate, D1).
      if (drawnSteps !== steps) render(now);
    }
  };

  function tick(): void {
    cancelTimer = undefined;
    const now = clock.now();
    lateMs = Math.max(0, now - armedFor);
    ticking = true;
    try {
      if (active()) {
        runActive(now);
      } else if (running && renderRequested) {
        renderRequested = false;
        render(now);
      }
    } finally {
      ticking = false;
    }
    arm();
  }

  const stats: LoopStats = {
    get frame() {
      return steps;
    },
    get renderFps() {
      return renderFps;
    },
    get droppedSteps() {
      return droppedSteps;
    },
    get skippedRenders() {
      return skippedRenders;
    },
    get achievedFps() {
      const since = clock.now() - 1000;
      const n = Math.min(renderCount, FPS_HISTORY);
      let count = 0;
      for (let i = 0; i < n; i++) if (renderTimes[i]! > since) count++;
      return count;
    },
    get lateMs() {
      return lateMs;
    },
  };

  return {
    start() {
      if (running) return;
      running = true;
      idling = false;
      lastTime = clock.now();
      acc = 0;
      nextRenderAt = lastTime;
      arm();
    },
    stop() {
      running = false;
      renderRequested = false;
      disarm();
    },
    pause(reason) {
      const wasActive = pausedBy.size === 0;
      pausedBy.add(reason);
      if (wasActive) {
        acc = 0;
        arm();
      }
    },
    resume(reason) {
      if (!pausedBy.delete(reason) || pausedBy.size > 0) return;
      // Start a fresh cadence: no fast-forward, an immediate render to replace whatever covered the
      // view, and a fresh look at idle().
      lastTime = clock.now();
      acc = 0;
      idling = false;
      nextRenderAt = lastTime;
      arm();
    },
    get pausedBy() {
      return pausedBy;
    },
    get running() {
      return running;
    },
    setRenderFps(fps) {
      assertFps(fps);
      if (fps === renderFps) return;
      const lastSlot = nextRenderAt - renderPeriod;
      renderFps = fps;
      renderPeriod = 1000 / fps;
      // Keep the phase of the previous slot so a rate change neither bursts nor stalls.
      nextRenderAt = lastSlot + renderPeriod;
      arm();
    },
    requestRender() {
      if (!running) return;
      renderRequested = true;
      arm();
    },
    wake() {
      if (!idling) return;
      idling = false;
      // Input just arrived: prime one step so it is simulated and shown at once rather than a full
      // step period later (input-to-photon ≤ 1 frame, synthesis §2).
      lastTime = clock.now();
      acc = stepMs;
      nextRenderAt = Math.min(nextRenderAt, lastTime);
      arm();
    },
    stats,
  };
}

/**
 * Applies a window focus or visibility event to `loop`'s pause reasons ('focus', 'hidden'), as every
 * running loop must (report 05 §3.1: idle CPU about 0 while the hub sits next to agents). Returns true
 * when the event was one of those, so callers can stop routing it.
 */
export function applyWindowEvent(loop: Pick<FixedStepLoop, 'pause' | 'resume'>, event: InputEvent): boolean {
  if (event.type === 'focus') {
    if (event.focused) loop.resume('focus');
    else loop.pause('focus');
    return true;
  }
  if (event.type === 'visibility') {
    if (event.visible) loop.resume('hidden');
    else loop.pause('hidden');
    return true;
  }
  return false;
}
