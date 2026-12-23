/**
 * The last part of a hub's exit, held to a time limit.
 *
 * Once the terminal is restored the user has their shell (or a closed window) back, and what is left
 * is file work: the socket and `hub.json` go, the session registry settles its record writes, the
 * settings and library stores flush, the log closes. Each of these awaits the disk (an atomic write
 * is an fsync, which on macOS asks the drive to flush), and none of them had a limit of its own. On
 * a machine whose disk is busy (a burst of crash reports, a backup, a full queue) one of them can
 * wait for seconds; the process then stays long after its screen has gone, and `runHub`'s backstop
 * does not help because it only starts once `runHubMain` has returned (gate §11 O9: a hub still
 * there 10 s after `q`).
 *
 * `drainWithin()` runs the steps in order and stops waiting when the limit has passed: the steps not
 * yet started are started together (they still get the time until the process ends), the report
 * names the step that was waited for, and the caller returns. A hub is then gone at most
 * HUB_EXIT_DRAIN_MS plus the backstop after its terminal came back, whatever the disk does. Nothing
 * the user cares about is in these steps: the live game was saved before the terminal was restored,
 * and every store writes through a temporary file and a rename, so a write that does not finish
 * leaves the previous file.
 */

/** How long the steps after the terminal restore may take together. A calm exit needs about 20 ms. */
export const HUB_EXIT_DRAIN_MS = 3_000;

/** A step that took this long is named in the log, so the next slow exit says where it waited. */
export const HUB_EXIT_SLOW_STEP_MS = 250;

export interface DrainStep {
  readonly name: string;
  run(): Promise<unknown> | unknown;
}

export interface DrainReport {
  /** Wall time of the whole drain. */
  readonly ms: number;
  /** Every step that finished (or failed) within the limit, in order, with its time. */
  readonly steps: readonly { readonly name: string; readonly ms: number; readonly error?: string }[];
  /** The step the limit ran out on; undefined when every step finished. */
  readonly gaveUpOn?: string;
  /** Steps started without being waited for, after the limit ran out. */
  readonly unawaited: readonly string[];
}

export interface DrainDeps {
  /** Milliseconds, monotonic (default `performance.now`). */
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

const realDeps: DrainDeps = {
  now: () => performance.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const errText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Runs `steps` one after the other, waiting at most `limitMs` in all. A step that throws or rejects
 * is recorded and the drain goes on (an exit must not stop at a failed cleanup).
 */
export async function drainWithin(steps: readonly DrainStep[], limitMs: number, deps: DrainDeps = realDeps): Promise<DrainReport> {
  const t0 = deps.now();
  const done: { name: string; ms: number; error?: string }[] = [];
  const TIMEOUT = Symbol('timeout');
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const started = deps.now();
    const left = limitMs - (started - t0);
    let error: string | undefined;
    // Started even when no time is left: it may be quick, and it gets until the process ends.
    const running = (async () => step.run())().then(
      () => undefined,
      (e: unknown) => void (error = errText(e)),
    );
    let timer: unknown;
    const out = await Promise.race([
      running,
      new Promise<typeof TIMEOUT>((resolve) => {
        timer = deps.setTimer(() => resolve(TIMEOUT), Math.max(0, left));
      }),
    ]);
    deps.clearTimer(timer);
    if (out === TIMEOUT) {
      const rest = steps.slice(i + 1);
      for (const later of rest) void (async () => later.run())().catch(() => undefined);
      return { ms: deps.now() - t0, steps: done, gaveUpOn: step.name, unawaited: rest.map((s) => s.name) };
    }
    done.push({ name: step.name, ms: deps.now() - started, ...(error !== undefined ? { error } : {}) });
  }
  return { ms: deps.now() - t0, steps: done, unawaited: [] };
}

/**
 * One log line for a drain that was slow or cut short; undefined for a normal one. For example
 * `exit waited 3004 ms: ipc 12 ms, sessions gave up (limit 3000 ms); not waited for: settings, library`.
 */
export function describeDrain(report: DrainReport, limitMs: number, slowMs: number = HUB_EXIT_SLOW_STEP_MS): string | undefined {
  const slow = report.steps.filter((s) => s.ms >= slowMs);
  if (report.gaveUpOn === undefined && slow.length === 0) return undefined;
  const parts = (report.gaveUpOn === undefined ? slow : report.steps).map((s) => `${s.name} ${Math.round(s.ms)} ms`);
  if (report.gaveUpOn !== undefined) parts.push(`${report.gaveUpOn} gave up (limit ${limitMs} ms)`);
  const rest = report.unawaited.length > 0 ? `; not waited for: ${report.unawaited.join(', ')}` : '';
  return `exit waited ${Math.round(report.ms)} ms: ${parts.join(', ')}${rest}`;
}
