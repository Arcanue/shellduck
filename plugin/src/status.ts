/**
 * Session status: the mod keeps `<home>/sessions/claude-<id>.json` (a SessionRecord, source 'mod')
 * up to date from the engine's own events (hub.md §5, research 06 §5.5).
 *
 * | Event                                  | State                                       |
 * |----------------------------------------|---------------------------------------------|
 * | session.start                          | idle                                        |
 * | session.state busy                     | working                                     |
 * | turn.start (main loop only)            | working                                     |
 * | session.state waiting (permission prompt, sandbox request, worker request) | needs-permission |
 * | session.state waiting (anything else)  | needs-input                                 |
 * | turn.complete answer / aborted / refusal, error (main loop only) | done / idle / error |
 * | session.state idle with no turn.complete within IDLE_SETTLE_MS, after working or needs-* | done |
 * | session.end (not `unload`)             | gone                                        |
 *
 * `turn.start` is there because `session.state` speaks only when the state changes: while background
 * agents run the session stays `busy` from one turn to the next, so a turn that one of them starts
 * would leave the record at the `done` of the turn before.
 *
 * Writes are atomic (temp file + rename, home.ts `atomicTempPath`) and serialized in event order.
 * The mod writes only when `<home>/sessions` already exists: `$.fs.write` creates missing folders
 * with modes the mod cannot choose, and the home must stay private (0700). `sudocade setup`,
 * `sudocade open` and the hub create it. A missing folder is looked for again at most every
 * HOME_RECHECK_MS, and after a `/play` (whose `sudocade open` may be what creates the home) at once and
 * then every HOME_WATCH_MS for up to HOME_WATCH_FOR_MS (`watchHome`), so the session shows in the
 * hub that `/play` opened within about a second. Every failure is swallowed: status must never
 * disturb Claude.
 */

import type { ModIo, SessionStateEvent, Timer, TurnCompleteEvent, TurnStartEvent } from './api.js';
import { atomicTempPath, cleanUntrustedText, SESSION_FIELD_LIMITS, sessionFileName, type SessionRecord, type SessionState, type TerminalEnv } from './contracts.js';
import { inDir, type ModHome } from './home.js';

/** How long an `idle` waits for the turn's `turn.complete` before it settles by itself. */
export const IDLE_SETTLE_MS = 300;
/** How often a missing `<home>/sessions` is looked for again. */
export const HOME_RECHECK_MS = 15_000;
/** After `/play`: how often a missing `<home>/sessions` is looked for. */
export const HOME_WATCH_MS = 1_000;
/** After `/play`: how long it is looked for (the hub's own start is well within it). */
export const HOME_WATCH_FOR_MS = 30_000;

/** What the reporter needs besides `$`. */
export interface StatusOptions {
  readonly home: ModHome;
  readonly env: TerminalEnv;
  /** CLAUDE_PID, when known. */
  readonly agentPid?: number;
  /** Random temp-name suffixes. */
  readonly nonce: () => string;
}

/** `waitingFor` words that mean the session waits for a permission answer. */
const PERMISSION_WAITS: ReadonlySet<string> = new Set(['permission prompt', 'sandbox request', 'worker request']);

/** The record state and `waitingFor` text for a `session.state` event. */
export function stateForEvent(e: SessionStateEvent, lastTool: string | undefined): { state: SessionState; waitingFor?: string } {
  if (e.status === 'busy') return { state: 'working' };
  if (e.status === 'idle') return { state: 'idle' };
  const why = e.waitingFor ?? '';
  if (PERMISSION_WAITS.has(why)) {
    if (why === 'sandbox request') return { state: 'needs-permission', waitingFor: 'permission to leave the sandbox' };
    if (why === 'worker request') return { state: 'needs-permission', waitingFor: 'a background agent asks for permission' };
    return { state: 'needs-permission', waitingFor: lastTool !== undefined ? `permission to use ${lastTool}` : 'permission' };
  }
  if (why === 'dialog open') return { state: 'needs-input', waitingFor: 'a dialog is open' };
  if (why === 'goal proposal') return { state: 'needs-input', waitingFor: 'a goal proposal' };
  return { state: 'needs-input', waitingFor: 'your input' };
}

/** A state a turn is still in. */
function isActive(state: SessionState): boolean {
  return state === 'working' || state === 'needs-permission' || state === 'needs-input';
}

/** The record state for the main loop's `turn.complete`. */
export function stateForTurn(reason: TurnCompleteEvent['reason']): SessionState {
  if (reason === 'answer') return 'done';
  if (reason === 'aborted') return 'idle';
  return 'error';
}

/** Keeps one session's record. All methods are safe to call in any order; none throws. */
export class StatusReporter {
  private id: string | undefined;
  private state: SessionState = 'idle';
  private since = 0;
  private waitingFor: string | undefined;
  private lastTool: string | undefined;
  private lastSeq = 0;
  private stopped = false;
  private idleTimer: Timer | undefined;
  /** Bumped by every event, so a settle timer knows whether anything happened since it was set. */
  private generation = 0;
  private chain: Promise<void> = Promise.resolve();
  private homeReady = false;
  private homeCheckedAt = Number.NEGATIVE_INFINITY;
  private homeWatch: Timer | undefined;

  private readonly io: ModIo;
  private readonly options: StatusOptions;

  constructor(io: ModIo, options: StatusOptions) {
    this.io = io;
    this.options = options;
  }

  /** The session id records are written for. */
  sessionId(): string | undefined {
    return this.id;
  }

  /** The state last recorded (for tests and the raise watcher). */
  current(): { readonly state: SessionState; readonly waitingFor?: string } {
    return this.waitingFor !== undefined ? { state: this.state, waitingFor: this.waitingFor } : { state: this.state };
  }

  /** Resolves once every queued write has finished. */
  settled(): Promise<void> {
    return this.chain;
  }

  /** Starts (or restarts, after a reload or a /clear) the session as idle. */
  start(id: string | undefined): Promise<void> {
    return this.enqueue(async () => {
      this.stopped = false;
      this.id = id;
      await this.apply('idle', undefined, true);
    });
  }

  /** `session.state`. */
  onState(e: SessionStateEvent): void {
    const generation = ++this.generation;
    this.cancelSettle();
    const next = stateForEvent(e, this.lastTool);
    if (next.state === 'idle') {
      // The turn's own turn.complete says how it ended; wait for it briefly (state is read in
      // order, after the events queued before this one).
      void this.enqueue(async () => {
        if (generation === this.generation && isActive(this.state)) this.scheduleSettle(generation);
      });
      return;
    }
    void this.enqueue(() => this.apply(next.state, next.waitingFor));
  }

  /** `turn.start` (subagent turns are ignored). */
  onTurnStart(e: TurnStartEvent): void {
    if (e.agentId !== undefined) return;
    this.generation++;
    this.cancelSettle();
    void this.enqueue(() => this.apply('working', undefined));
  }

  /** `turn.complete` (subagent turns are ignored). */
  onTurnComplete(e: TurnCompleteEvent): void {
    if (e.agentId !== undefined) return;
    this.generation++;
    this.cancelSettle();
    const state = stateForTurn(e.reason);
    void this.enqueue(() => this.apply(state, undefined));
  }

  /**
   * After a `/play` that started `sudocade open`: when `<home>/sessions` was missing, looks for it now and
   * every HOME_WATCH_MS for HOME_WATCH_FOR_MS, and writes the current record as soon as it is there.
   * Does nothing once the folder is known to exist.
   */
  watchHome(): void {
    if (this.homeReady || this.stopped) return;
    this.cancelHomeWatch();
    const check = (): Promise<void> =>
      this.enqueue(async () => {
        if (this.homeReady || this.stopped) return this.cancelHomeWatch();
        this.homeCheckedAt = Number.NEGATIVE_INFINITY;
        const now = await this.io.now();
        if (!(await this.ready(now))) return;
        this.cancelHomeWatch();
        await this.apply(this.state, this.waitingFor, true);
      });
    // (The check runs after this method returns, so it can cancel the timer set below.)
    void check();
    let ticks = 0;
    try {
      this.homeWatch = this.io.every(HOME_WATCH_MS, () => {
        ticks++;
        if (ticks * HOME_WATCH_MS > HOME_WATCH_FOR_MS) return this.cancelHomeWatch();
        void check();
      });
    } catch {
      // No timer: the HOME_RECHECK_MS look on the next event still finds the folder.
    }
  }

  /** True while `watchHome` is still looking (for tests). */
  isWatchingHome(): boolean {
    return this.homeWatch !== undefined;
  }

  /** `tool.call`: remembers the tool, for "permission to use <tool>". */
  onTool(tool: string): void {
    this.lastTool = cleanUntrustedText(tool, 60) || undefined;
  }

  /**
   * `session.end`. `unload` (this plugin turned off) writes nothing: the session goes on. `clear`
   * marks the old id gone; the caller then starts the new id. Anything else marks the session gone
   * and stops the reporter.
   */
  end(reason: string, endedId: string | undefined): Promise<void> {
    this.generation++;
    this.cancelSettle();
    if (reason !== 'clear') this.cancelHomeWatch();
    if (reason === 'unload') {
      return this.enqueue(async () => {
        this.stopped = true;
      });
    }
    return this.enqueue(async () => {
      if (endedId !== undefined) this.id = endedId;
      await this.apply('gone', undefined, true);
      // After a /clear the process goes on under a new id: write nothing until `rebind`.
      if (reason === 'clear') this.id = undefined;
      else this.stopped = true;
    });
  }

  /**
   * Moves the reporter to a new session id (after a /clear) and writes the current state for it:
   * whatever happened since the clear, or idle when nothing did.
   */
  rebind(id: string): Promise<void> {
    return this.enqueue(async () => {
      this.id = id;
      if (this.state === 'gone') await this.apply('idle', undefined, true);
      else await this.apply(this.state, this.waitingFor, true);
    });
  }

  private scheduleSettle(generation: number): void {
    this.cancelSettle();
    this.idleTimer = this.io.after(IDLE_SETTLE_MS, () => {
      this.idleTimer = undefined;
      if (generation !== this.generation) return;
      void this.enqueue(async () => {
        if (generation === this.generation && isActive(this.state)) await this.apply('done', undefined);
      });
    });
  }

  private cancelSettle(): void {
    this.idleTimer?.cancel();
    this.idleTimer = undefined;
  }

  private cancelHomeWatch(): void {
    this.homeWatch?.cancel();
    this.homeWatch = undefined;
  }

  private enqueue(op: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(op).catch(() => undefined);
    return this.chain;
  }

  /** Records `state` and writes the record (also when the state repeats and `force` is set). */
  private async apply(state: SessionState, waitingFor: string | undefined, force = false): Promise<void> {
    if (this.stopped && state !== 'gone') return;
    const now = await this.io.now();
    const changed = state !== this.state || waitingFor !== this.waitingFor;
    if (!changed && !force) return;
    if (state !== this.state || this.since === 0) this.since = now;
    this.state = state;
    this.waitingFor = waitingFor;
    await this.write(now);
  }

  private async ready(now: number): Promise<boolean> {
    if (this.homeReady) return true;
    if (now - this.homeCheckedAt < HOME_RECHECK_MS) return false;
    this.homeCheckedAt = now;
    this.homeReady = await this.io.exists(this.options.home.sessions).catch(() => false);
    return this.homeReady;
  }

  private async write(now: number): Promise<void> {
    const id = this.id;
    const name = id !== undefined ? sessionFileName('claude', id) : undefined;
    if (id === undefined || name === undefined || !(await this.ready(now))) return;
    const seq = Math.max(now, this.lastSeq + 1);
    this.lastSeq = seq;
    const cwd = await this.io.cwd().catch(() => '');
    const record: SessionRecord = {
      v: 1,
      agent: 'claude',
      id,
      seq,
      state: this.state,
      since: Math.min(this.since, seq),
      cwd: cleanUntrustedText(cwd, SESSION_FIELD_LIMITS.cwd),
      ...(this.waitingFor !== undefined ? { waitingFor: cleanUntrustedText(this.waitingFor, SESSION_FIELD_LIMITS.waitingFor) } : {}),
      ...(this.options.agentPid !== undefined ? { agentPid: this.options.agentPid } : {}),
      env: this.options.env,
      source: 'mod',
    };
    const target = inDir(this.options.home, this.options.home.sessions, name);
    const tmp = atomicTempPath(target, this.options.agentPid ?? 0, this.options.nonce());
    try {
      await this.io.write(tmp, `${JSON.stringify(record)}\n`);
      await this.io.rename(tmp, target);
    } catch {
      await this.io.remove(tmp).catch(() => undefined);
    }
  }
}
