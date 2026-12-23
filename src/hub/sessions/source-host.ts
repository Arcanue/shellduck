/**
 * Runs the session sources for the registry: starts each registered source with its context, polls
 * it on its own `intervalMs` (`onlyWhenVisible` sources only while the registry says they may: sessions
 * on screen and the hub window focused),
 * serialises its refreshes (a refresh asked for during one runs once more after it, never twice in
 * parallel), and follows the source registry so plugin sources come and go at runtime (O11).
 */

import type { Registry } from '../../engine/contracts/index.js';
import type { RefreshReason, SessionSource, SessionSourceHandle } from '../contracts/session-registry.js';
import type { BuiltinSourceContext, Scheduler } from './types.js';

/** What the host needs from the registry. */
export interface SourceHostDeps {
  readonly sources: Registry<SessionSource>;
  readonly scheduler: Scheduler;
  /** The context a source is started with. */
  context(source: SessionSource): BuiltinSourceContext;
  /**
   * Whether `onlyWhenVisible` sources may run: sessions are on screen and the hub window is focused.
   * Checked on every timer tick and every refresh, so a poll in flight when it turns false is the last.
   */
  isVisible(): boolean;
  /** Runs after every timer refresh (the registry's maintenance). */
  afterTimer(): void;
  log(message: string): void;
}

/** The running sources. */
export interface SourceHost {
  /** Starts every registered source (in registration order); does not refresh them. */
  startAll(): Promise<void>;
  /** Refreshes the sources in registration order; `onlyWhenVisible` ones only while `isVisible()`. */
  refreshAll(reason: RefreshReason): Promise<void>;
  /** Refreshes only the `onlyWhenVisible` sources (sessions just came on screen). */
  refreshVisible(): Promise<void>;
  /** Starts sources registered since, stops unregistered ones. */
  sync(): Promise<void>;
  /** Stops every source and its timer. */
  stop(): Promise<void>;
}

interface Running {
  readonly source: SessionSource;
  handle?: SessionSourceHandle | undefined;
  inFlight?: Promise<void> | undefined;
  queued?: Promise<void> | undefined;
  timer?: unknown;
}

const errText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createSourceHost(deps: SourceHostDeps): SourceHost {
  const running = new Map<string, Running>();
  let stopped = false;

  function refreshOne(rs: Running, reason: RefreshReason): Promise<void> {
    if (rs.handle === undefined || stopped) return Promise.resolve();
    if (rs.inFlight !== undefined) {
      rs.queued ??= rs.inFlight.then(() => {
        rs.queued = undefined;
        return refreshOne(rs, reason);
      });
      return rs.queued;
    }
    const handle = rs.handle;
    rs.inFlight = (async () => {
      try {
        await handle.refresh(reason);
      } catch (error) {
        deps.log(`sessions/${rs.source.id}: refresh failed: ${errText(error)}`);
      }
    })().finally(() => {
      rs.inFlight = undefined;
    });
    return rs.inFlight;
  }

  async function stopRunning(rs: Running): Promise<void> {
    if (rs.timer !== undefined) deps.scheduler.clearInterval(rs.timer);
    rs.timer = undefined;
    try {
      await rs.handle?.stop();
    } catch (error) {
      deps.log(`sessions/${rs.source.id}: failed to stop: ${errText(error)}`);
    }
    rs.handle = undefined;
  }

  async function startSource(source: SessionSource): Promise<Running | undefined> {
    const rs: Running = { source };
    running.set(source.id, rs);
    try {
      rs.handle = await source.start(deps.context(source));
    } catch (error) {
      deps.log(`sessions/${source.id}: failed to start: ${errText(error)}`);
    }
    if (stopped || running.get(source.id) !== rs) {
      await stopRunning(rs);
      return undefined;
    }
    if (source.intervalMs !== undefined && source.intervalMs > 0) {
      rs.timer = deps.scheduler.setInterval(() => {
        if (source.onlyWhenVisible === true && !deps.isVisible()) return;
        void refreshOne(rs, 'timer').then(() => deps.afterTimer());
      }, source.intervalMs);
    }
    return rs;
  }

  const shouldRun = (rs: Running): boolean => rs.source.onlyWhenVisible !== true || deps.isVisible();

  return {
    async startAll() {
      for (const source of deps.sources.list()) await startSource(source);
    },
    async refreshAll(reason) {
      // In registration order: the record files first (state), then the inbox, then reconciliation.
      for (const rs of [...running.values()]) if (shouldRun(rs)) await refreshOne(rs, reason);
    },
    async refreshVisible() {
      for (const rs of [...running.values()]) if (rs.source.onlyWhenVisible === true && deps.isVisible()) await refreshOne(rs, 'visible');
    },
    async sync() {
      if (stopped) return;
      const listed = new Map(deps.sources.list().map((s) => [s.id, s]));
      for (const [id, rs] of [...running]) {
        if (listed.get(id) === rs.source) continue;
        running.delete(id);
        await stopRunning(rs);
      }
      for (const source of listed.values()) {
        if (running.has(source.id)) continue;
        const rs = await startSource(source);
        if (rs !== undefined && (source.onlyWhenVisible !== true || deps.isVisible())) await refreshOne(rs, 'start');
      }
    },
    async stop() {
      stopped = true;
      for (const rs of [...running.values()]) await stopRunning(rs);
      running.clear();
    },
  };
}
