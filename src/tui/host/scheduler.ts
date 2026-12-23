/**
 * Frame scheduling for a UI root (hub.md §9.4): paints happen only when something asked for one
 * (`UiRootOptions.requestPaint`, input, a slot owner's frame), at most once per `minFrameMs`, and
 * keep coming while an animation runs. Input can ask for an urgent frame that skips the wait, so a
 * key press is on screen in the same turn (report 03 §4.0: input beats animation).
 */

/** How the scheduler paints and keeps time. */
export interface FrameSchedulerOptions {
  /**
   * Paints one frame. True while animations want more frames, or the ms until the next frame that
   * can differ (a slow scene then costs its own rate, not the frame budget's).
   */
  readonly frame: () => boolean | number;
  /** Minimum time between frames (default 16 ms, about 60 fps). */
  readonly minFrameMs?: number;
  readonly now?: () => number;
  /** Timer hooks (default setTimeout/clearTimeout), for tests and the engine clock. */
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

/** A frame scheduler. */
export interface FrameScheduler {
  /** Asks for a frame (coalesced; `urgent` paints in a microtask, ignoring the frame budget). */
  request(urgent?: boolean): void;
  /** True while a frame is scheduled. */
  readonly pending: boolean;
  /** Frames painted so far. */
  readonly frames: number;
  /** Cancels the pending frame and stops scheduling. */
  dispose(): void;
}

/** Creates a frame scheduler. */
export function createFrameScheduler(options: FrameSchedulerOptions): FrameScheduler {
  const minFrame = options.minFrameMs ?? 16;
  const now = options.now ?? (() => performance.now());
  const setTimer = options.setTimer ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let handle: unknown;
  let scheduled = false;
  /** The pending frame is an animation's next tick: any request may bring it forward. */
  let dueAt = Number.NEGATIVE_INFINITY;
  let micro = false;
  let disposed = false;
  let last = -Infinity;
  let frames = 0;

  const run = (): void => {
    if (disposed) return;
    if (handle !== undefined) clearTimer(handle);
    handle = undefined;
    scheduled = false;
    micro = false;
    last = now();
    frames++;
    const next = options.frame();
    if (next === false || disposed) return;
    if (next === true) scheduler.request();
    else schedule(Math.max(last + minFrame, now() + next));
  };

  /** A frame at `at`, or sooner when one is pending for earlier. */
  function schedule(at: number): void {
    if (disposed || (scheduled && dueAt <= at)) return;
    if (handle !== undefined) clearTimer(handle);
    scheduled = true;
    dueAt = at;
    handle = setTimer(run, Math.max(0, at - now()));
  }

  const scheduler: FrameScheduler = {
    request(urgent = false): void {
      if (disposed) return;
      if (urgent && !micro) {
        micro = true;
        scheduled = true;
        dueAt = Number.NEGATIVE_INFINITY;
        queueMicrotask(() => {
          if (micro) run();
        });
        return;
      }
      schedule(last + minFrame);
    },
    get pending() {
      return scheduled;
    },
    get frames() {
      return frames;
    },
    dispose(): void {
      disposed = true;
      if (handle !== undefined) clearTimer(handle);
      handle = undefined;
      scheduled = false;
      micro = false;
    },
  };
  return scheduler;
}
