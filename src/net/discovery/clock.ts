/**
 * Time for discovery. Discovery is not a game simulation, so the real clock is the wall clock; tests
 * use `VirtualClock` so TTL expiry, probe spacing and query back-off run instantly and exactly.
 */

export type TimerHandle = { readonly __timer: unique symbol };

export interface Clock {
  /** Milliseconds, monotonic within one clock. */
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, Math.max(0, ms));
    // Discovery timers never keep the process alive on their own.
    t.unref?.();
    return t as unknown as TimerHandle;
  },
  clearTimeout: (h) => clearTimeout(h as unknown as ReturnType<typeof setTimeout>),
};

interface Pending {
  readonly id: number;
  readonly at: number;
  readonly fn: () => void;
}

/** A clock that moves only when `advance` is called. Timers due at the same time run in creation order. */
export class VirtualClock implements Clock {
  private time = 0;
  private seq = 0;
  private pending: Pending[] = [];

  constructor(start = 0) {
    this.time = start;
  }

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = ++this.seq;
    this.pending.push({ id, at: this.time + Math.max(0, ms), fn });
    return id as unknown as TimerHandle;
  }

  clearTimeout(handle: TimerHandle): void {
    const id = handle as unknown as number;
    this.pending = this.pending.filter((p) => p.id !== id);
  }

  /** Runs every timer due within `ms`, in time order, moving the clock to each one. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      let next: Pending | undefined;
      for (const p of this.pending) if (p.at <= end && (!next || p.at < next.at || (p.at === next.at && p.id < next.id))) next = p;
      if (!next) break;
      this.pending = this.pending.filter((p) => p !== next);
      this.time = next.at;
      next.fn();
    }
    this.time = end;
  }

  /** Timers still waiting (for "leaves nothing running" checks). */
  get timers(): number {
    return this.pending.length;
  }
}
