/**
 * The session registry (session-registry.ts `SessionRegistry`): starts the session sources, merges
 * what they report (store.ts), persists hook-derived and reconciled records, applies the timing
 * rules, checks liveness, and runs jumps through the window chain.
 *
 * Loops (all on the injected Scheduler, all off the frame path):
 * - each source on its own `intervalMs` ('claude-agents' only while sessions are on screen, through
 *   `setVisible` or a `holdVisible` hold, AND the hub window is focused, `setFocused`), plus fs.watch
 *   nudges from the file sources;
 * - maintenance every SESSION_TIMING.rescanMs: liveness when due (every `livenessMs`: pid alive and
 *   same start time; a hook-reported session's pid comes from the writer's `agentpid=` once it checks
 *   out, else from walking up from the hook's `$PPID`, never adopting a shell or console host, also
 *   right before a jump), done → idle, gone → listed last for 10 min then removed (file deleted,
 *   and tombstoned so a late re-read of the file cannot bring it back), a session with no known
 *   agent process and no event for SESSION_TIMING.pidlessStaleMs → gone, stale → removed after 12 h
 *   unless alive.
 * Changes are batched per microtask into `SessionChange`s, so one scan is one notification.
 *
 * Persisting: a record accepted from any source except the record-file source is written to
 * `sessions/<agent>-<id>.json` through the injected AtomicWriter, one write per key at a time, the
 * latest record winning. Backfilled fields are persisted for hub-owned records only (the mod owns
 * its own file).
 */

import { BUILTIN_SESSION_SOURCES, type SessionChange, type SessionRegistryDeps, type SessionSource } from '../contracts/session-registry.js';
import { isSafeTtyPath, SESSION_TIMING, sessionKey, shownState, validateSessionRecord, type SessionRecord } from '../contracts/sessions.js';
import type { JumpResult } from '../contracts/windows.js';
import { internalAgentDirs, isInternalCwd, type WatchDir } from './fsutil.js';
import { backgroundDirections, endedDirections, focusTargetFor, isBackgroundSession, JUMP_GUARD_MS, JUMP_TIMEOUT_DIRECTIONS, jumpWithoutChain, UNKNOWN_SESSION_DIRECTIONS } from './jump.js';
import { checkAgentPid, compareStart, createProcessProbe, lookupAgentProcess, startVerdictFor, type AgentLookup, type ProcInfo, type ProcessProbe } from './liveness.js';
import { createRecordPersister } from './persist.js';
import { createSourceHost } from './source-host.js';
import { createClaudeAgentsSource } from './sources/claude-agents.js';
import { createFilesSource } from './sources/files.js';
import { createInboxSource } from './sources/inbox.js';
import { createSessionStore, type StoreEntry } from './store.js';
import { readsRecordFiles, realScheduler, type BackfillFields, type BuiltinSourceContext, type EmitOptions, type HubSessionRegistry, type JumpEvent, type Scheduler } from './types.js';

/** Ids of the built-in sources, in the order they scan (contracts/session-registry.ts BUILTIN_SESSION_SOURCES). */
export type BuiltinSourceId = (typeof BUILTIN_SESSION_SOURCES)[number];

/** A failed agent-process lookup the probe could not answer is retried after this long, doubling. */
export const RESOLVE_RETRY_MS = 15_000;
/** The longest wait between retries of an unanswered lookup. */
export const RESOLVE_RETRY_MAX_MS = 5 * 60_000;
/**
 * A session the registry dropped (gone for SESSION_TIMING.goneHideMs, or stale) is ignored this long
 * when a source reports the same record again (its file is deleted in the background, and a rescan in
 * between could read it back). A newer report (a higher seq: the session resumed) always gets in.
 */
export const TOMBSTONE_MS = 60_000;

/** Extras of `createSessionRegistry` beyond the contract's deps (all optional). */
export interface SessionRegistryOptions {
  /** The hub's environment (only `CLAUDE_CONFIG_DIR` is used, for `claude agents`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Process lookups (default: the platform's probe through `deps.runner`). */
  readonly probe?: ProcessProbe;
  readonly scheduler?: Scheduler;
  /** Directory watcher for the file sources; `false` relies on rescans alone. */
  readonly watch?: WatchDir | false;
  /** Liveness period (default 3 s; 10 s on Windows, where the probe is PowerShell). */
  readonly livenessMs?: number;
  /** Built-in sources to register (default all; `false` for none). */
  readonly builtins?: false | readonly BuiltinSourceId[];
  /**
   * The user's home for the legacy classic games' AI directory (`~/.claude-game/ai`, see
   * fsutil.ts `legacyClassicAiDir`); default `HOME` from `env`, else `os.homedir()`.
   */
  readonly homedir?: string;
}

/** The built-in sources (what `createSessionRegistry` registers unless told otherwise). */
export function builtinSessionSources(options: SessionRegistryOptions = {}, only?: readonly BuiltinSourceId[]): SessionSource[] {
  const common = { ...(options.watch !== undefined ? { watch: options.watch } : {}), ...(options.scheduler !== undefined ? { scheduler: options.scheduler } : {}) };
  const all: Record<BuiltinSourceId, () => SessionSource> = {
    'claude-files': () => createFilesSource(common),
    'hook-inbox': () => createInboxSource(common),
    'claude-agents': () => createClaudeAgentsSource({ ...(options.env !== undefined ? { env: options.env } : {}), ...(options.homedir !== undefined ? { homedir: options.homedir } : {}) }),
  };
  return (only ?? BUILTIN_SESSION_SOURCES).map((id) => all[id]());
}

/** Creates the registry and starts it (see `ready`). Never throws. */
export function createSessionRegistry(deps: SessionRegistryDeps, options: SessionRegistryOptions = {}): HubSessionRegistry {
  const store = createSessionStore(deps.platform);
  const scheduler = options.scheduler ?? realScheduler;
  const probe = options.probe ?? createProcessProbe(deps.platform, deps.runner);
  const livenessMs = options.livenessMs ?? (deps.platform === 'win32' ? 10_000 : 3_000);
  const listeners = new Set<(change: SessionChange) => void>();
  const jumpListeners = new Set<(event: JumpEvent) => void>();
  const pending = { added: new Set<string>(), updated: new Set<string>(), removed: new Set<string>(), view: new Set<string>(), alerts: new Set<string>() };
  /** Agent-process lookups per session key, per candidate (`a:<agentpid>`, `p:<hook ppid>`). */
  const resolveTried = new Map<string, Map<string, { readonly conclusive: boolean; readonly at: number; readonly failures: number }>>();
  const observedStart = new Map<string, { readonly pid: number; readonly start: string }>();
  /** Sessions dropped lately: key → the dropped record's seq, ignored until `until` (TOMBSTONE_MS). */
  const tombstones = new Map<string, { readonly seq: number; readonly until: number }>();
  const inFlightJumps = new Map<string, Promise<JumpResult>>();
  const internalDirs = internalAgentDirs(deps.paths.ai, options.env ?? process.env, deps.platform, options.homedir);
  let jumpQueue: Promise<unknown> = Promise.resolve();
  /** `setVisible(true)` in force. */
  let visibleFlag = false;
  /** `holdVisible` holds in force. */
  let visibleHolds = 0;
  /** The hub window has the focus (IF-1: starts true). */
  let focused = true;
  let stopped = false;
  let flushQueued = false;
  let livenessAt = Number.NEGATIVE_INFINITY;
  let livenessRunning: Promise<void> | undefined;
  let maintenanceTimer: unknown;
  let unwatchSources: (() => void) | undefined;

  const log = (message: string): void => {
    try {
      deps.log(message);
    } catch {
      // A broken logger must not break the registry.
    }
  };
  const errText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  if (options.builtins !== false) {
    for (const source of builtinSessionSources(options, options.builtins)) if (!deps.sources.has(source.id)) deps.sources.register(source);
  }

  // ─── Changes ───────────────────────────────────────────────────────────────────────────────────

  const scheduleFlush = (): void => {
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(flush);
  };

  function flush(): void {
    flushQueued = false;
    const changes: SessionChange[] = [];
    const take = (kind: SessionChange['kind'], set: Set<string>, exclude: readonly Set<string>[] = []): void => {
      const keys = [...set].filter((k) => !exclude.some((x) => x.has(k)));
      set.clear();
      if (keys.length === 0) return;
      const alerts = kind === 'added' || kind === 'updated' ? keys.filter((k) => pending.alerts.has(k)) : [];
      changes.push({ kind, keys, alerts });
    };
    take('added', pending.added);
    take('updated', pending.updated, [pending.removed]);
    take('removed', pending.removed);
    pending.alerts.clear();
    take('view', pending.view, []);
    for (const change of changes) {
      for (const listener of [...listeners]) {
        try {
          listener(change);
        } catch (error) {
          log(`sessions: a change listener failed: ${errText(error)}`);
        }
      }
    }
  }

  /** Forgets what the liveness checks learned about a session that left the store (they would only grow). */
  const dropProcessFacts = (key: string): void => {
    observedStart.delete(key);
    resolveTried.delete(key);
  };

  const markRemoved = (key: string): void => {
    dropProcessFacts(key);
    pending.added.delete(key);
    pending.updated.delete(key);
    pending.view.delete(key);
    pending.alerts.delete(key);
    pending.removed.add(key);
    scheduleFlush();
  };

  const markUpdated = (key: string): void => {
    if (!pending.added.has(key)) pending.updated.add(key);
    pending.removed.delete(key);
    scheduleFlush();
  };

  // ─── Ingest, backfill, forget ──────────────────────────────────────────────────────────────────

  function ingest(sourceId: string, fromFile: boolean, record: SessionRecord, emitOptions: EmitOptions = {}): void {
    if (stopped) return;
    const check = validateSessionRecord(record);
    if (!check.ok) {
      log(`sessions/${sourceId}: refused a record (${check.problems.join('; ')})`);
      return;
    }
    const rec = check.record;
    // Shellduck's own AI opponents work in <home>/ai (the legacy classic games in ~/.claude-game/ai):
    // never sessions, whoever reports them.
    if (isInternalCwd(rec.cwd, internalDirs, deps.platform)) return;
    const key = sessionKey(rec.agent, rec.id);
    // A session dropped a moment ago, reported again with the record it was dropped with (a rescan read
    // its file before the background delete): ignored. A newer report means it resumed.
    const tomb = tombstones.get(key);
    if (tomb !== undefined) {
      if (deps.now() > tomb.until || rec.seq > tomb.seq) tombstones.delete(key);
      else return;
    }
    const wasGone = store.get(key)?.record.state === 'gone';
    const out = store.accept(rec, deps.now(), emitOptions);
    if (!out.accepted) return;
    // Back from gone without its process (the store dropped the stale pid): look for it afresh.
    if (wasGone && out.record !== undefined && out.record.state !== 'gone' && out.record.agentPid === undefined) dropProcessFacts(key);
    if (out.added) {
      pending.added.add(key);
      pending.removed.delete(key);
      scheduleFlush();
    } else markUpdated(key);
    if (out.alert) pending.alerts.add(key);
    if (!fromFile) persist(key);
  }

  function backfill(key: string, fields: BackfillFields): void {
    if (stopped) return;
    const rec = store.backfill(key, fields);
    if (rec === undefined) return;
    markUpdated(key);
    if (rec.source !== 'mod') persist(key);
  }

  function forget(key: string): void {
    if (store.remove(key)) markRemoved(key);
  }

  // ─── Persistence ───────────────────────────────────────────────────────────────────────────────

  const persister = createRecordPersister({ paths: deps.paths, platform: deps.platform, writer: deps.writer, current: (key) => store.get(key)?.record, log });
  const persist = (key: string): void => persister.persist(key);

  // ─── Timing and liveness ───────────────────────────────────────────────────────────────────────

  function tick(): void {
    const now = deps.now();
    for (const key of store.shownChanges(now)) pending.view.add(key);
    for (const [key, t] of [...tombstones]) if (now > t.until) tombstones.delete(key);
    const aliveWindow = Math.max(livenessMs * 3, 30_000);
    for (const e of store.entries()) {
      const r = e.record;
      const goneLongAgo = r.state === 'gone' && now - r.since >= SESSION_TIMING.goneHideMs;
      const stale = r.state !== 'gone' && now - r.seq >= SESSION_TIMING.staleMs && !(e.aliveAt !== undefined && now - e.aliveAt <= aliveWindow);
      if (goneLongAgo || stale) {
        store.remove(e.key);
        markRemoved(e.key);
        tombstones.set(e.key, { seq: r.seq, until: now + TOMBSTONE_MS });
        persister.remove(r);
        continue;
      }
      // No agent process to check (never found) and silent for long: it cannot linger as live.
      if (r.state !== 'gone' && r.agentPid === undefined && !isBackgroundSession(r) && now - r.seq >= SESSION_TIMING.pidlessStaleMs) {
        markGone(e, `has no known agent process and reported nothing for ${Math.round(SESSION_TIMING.pidlessStaleMs / 60_000)} min`, Math.min(now, r.seq + SESSION_TIMING.pidlessStaleMs));
      }
    }
    if (pending.view.size > 0) scheduleFlush();
  }

  function markGone(entry: StoreEntry, why: string, since?: number): void {
    const r = entry.record;
    const now = deps.now();
    log(`sessions: ${entry.key} ${why}; marking it gone`);
    ingest('liveness', false, { ...r, state: 'gone', seq: Math.max(now, r.seq + 1), since: since ?? now, source: 'reconcile' });
  }

  /** 'different' when `info` shows another process under the recorded pid (it was reused). */
  function startVerdict(entry: StoreEntry, info: ProcInfo): 'same' | 'different' | 'unknown' {
    const pid = entry.record.agentPid;
    const observed = observedStart.get(entry.key);
    return startVerdictFor(entry.record.agent, [entry.record.agentStart, observed?.pid === pid ? observed?.start : undefined], info);
  }

  function noteAlive(entry: StoreEntry, info: ProcInfo, now: number): void {
    entry.aliveAt = now;
    if (info.start !== undefined) observedStart.set(entry.key, { pid: info.pid, start: info.start });
    const r = entry.record;
    // A stored start that cannot be compared (another format, or lstart text from another time zone)
    // is replaced with what the probe sees now, so later checks compare like with like.
    const startStale = r.agentStart !== undefined && info.start !== undefined && compareStart(r.agentStart, info.start) === 'unknown';
    backfill(entry.key, {
      ...((r.agentStart === undefined || startStale) && info.start !== undefined ? { agentStart: info.start } : {}),
      ...(info.tty !== undefined && isSafeTtyPath(info.tty) && info.tty !== r.tty ? { tty: info.tty } : {}),
    });
  }

  async function liveness(): Promise<void> {
    const now = deps.now();
    livenessAt = now;
    const live = store.entries().filter((e) => e.record.state !== 'gone');
    const checks = live.filter((e) => e.record.agentPid !== undefined);
    const resolve = live.filter((e) => e.record.agentPid === undefined);
    if (checks.length > 0) {
      const table = await probe.inspect(checks.map((e) => e.record.agentPid!));
      if (table !== undefined) {
        for (const e of checks) {
          const pid = e.record.agentPid;
          if (store.get(e.key) !== e || pid === undefined || e.record.state === 'gone') continue;
          const info = table.get(pid);
          if (info === undefined) markGone(e, `agent ${pid} exited`);
          else if (startVerdict(e, info) === 'different') markGone(e, `pid ${pid} now belongs to another process`);
          else noteAlive(e, info, now);
        }
      }
    }
    for (const e of resolve) await resolveAgent(e, now);
  }

  /**
   * Whether the lookup `candidate` may run for `key` now: never after a conclusive answer for that
   * candidate (a new hook parent or agentpid is a new candidate), and after an unanswered one (the
   * probe failed: a `ps` hiccup) only once RESOLVE_RETRY_MS (doubling, at most RESOLVE_RETRY_MAX_MS)
   * has passed.
   */
  const mayLookUp = (key: string, candidate: string, now: number): boolean => {
    const a = resolveTried.get(key)?.get(candidate);
    if (a === undefined) return true;
    if (a.conclusive) return false;
    return now - a.at >= Math.min(RESOLVE_RETRY_MAX_MS, RESOLVE_RETRY_MS * 2 ** Math.max(0, a.failures - 1));
  };

  const noteLookUp = (key: string, candidate: string, now: number, conclusive: boolean): void => {
    let tried = resolveTried.get(key);
    if (tried === undefined) resolveTried.set(key, (tried = new Map()));
    tried.set(candidate, { conclusive, at: now, failures: (tried.get(candidate)?.failures ?? 0) + 1 });
  };

  /**
   * Finds a hook-reported session's agent process: first the pid its writer resolved (`agentpid=`,
   * checked by name and start time), then a walk up from its hook's parent (`$PPID`). A shell or
   * console host is never adopted; on Windows, where the hook's parent is always cmd.exe, a JS runtime
   * found under that pid is a reused pid, so the runtime fallback is off. A process that started after
   * the session's last event cannot be the one its hook saw (a reused pid).
   */
  async function resolveAgent(e: StoreEntry, now: number): Promise<void> {
    const r = e.record;
    if (r.agentPid !== undefined) return;
    const seenAt = r.seq;
    const steps: { readonly id: string; readonly run: () => Promise<AgentLookup> }[] = [];
    const candidate = r.hookAgentPid;
    const ppid = r.hookPpid;
    if (candidate !== undefined) steps.push({ id: `a:${candidate}`, run: () => checkAgentPid(probe, r.agent, candidate, seenAt) });
    if (ppid !== undefined) steps.push({ id: `p:${ppid}`, run: () => lookupAgentProcess(probe, r.agent, ppid, { seenAt, runtimeFallback: deps.platform !== 'win32' }) });
    for (const step of steps) {
      if (!mayLookUp(e.key, step.id, now)) continue;
      const found = await step.run();
      noteLookUp(e.key, step.id, now, found.kind !== 'unknown');
      if (found.kind === 'none') log(`sessions: ${e.key}: no agent process from ${step.id} (${found.why})`);
      if (found.kind !== 'found') continue;
      if (store.get(e.key) !== e || e.record.agentPid !== undefined) return;
      backfill(e.key, { agentPid: found.info.pid });
      noteAlive(e, found.info, now);
      return;
    }
  }

  async function maintain(force = false): Promise<void> {
    if (stopped) return;
    if ((force || deps.now() - livenessAt >= livenessMs) && livenessRunning === undefined) {
      livenessRunning = liveness()
        .catch((error: unknown) => log(`sessions: liveness check failed: ${errText(error)}`))
        .finally(() => {
          livenessRunning = undefined;
        });
      await livenessRunning;
    }
    tick();
  }

  // ─── Sources ───────────────────────────────────────────────────────────────────────────────────

  function contextFor(source: SessionSource): BuiltinSourceContext {
    const fromFile = readsRecordFiles(source);
    return {
      paths: deps.paths,
      runner: deps.runner,
      platform: deps.platform,
      now: () => deps.now(),
      emit: (record, emitOptions) => ingest(source.id, fromFile, record, emitOptions),
      forget: (agent, id) => forget(sessionKey(agent, id)),
      current: () => store.records(),
      log: (message) => log(`sessions/${source.id}: ${message}`),
      backfill: (agent, id, fields) => backfill(sessionKey(agent, id), fields),
    };
  }

  /** Sessions are on screen. */
  const isVisible = (): boolean => visibleFlag || visibleHolds > 0;
  /** 'onlyWhenVisible' sources may poll: sessions on screen and the hub window focused. */
  const isActive = (): boolean => !stopped && isVisible() && focused;

  const host = createSourceHost({
    sources: deps.sources,
    scheduler,
    context: contextFor,
    isVisible: isActive,
    afterTimer: () => void maintain(),
    log,
  });

  /** Runs the 'onlyWhenVisible' sources once, now, when they just became allowed to poll. */
  const activityChanged = (wasActive: boolean): void => {
    if (wasActive || !isActive()) return;
    void (async () => {
      await ready;
      if (!isActive()) return;
      await host.refreshVisible();
      await maintain();
    })();
  };

  const ready = (async () => {
    try {
      await host.startAll();
      await host.refreshAll('start');
      await maintain(true);
      if (stopped) return;
      maintenanceTimer = scheduler.setInterval(() => void maintain(), SESSION_TIMING.rescanMs);
      unwatchSources = deps.sources.onChange(() => void host.sync().then(() => maintain()));
    } catch (error) {
      log(`sessions: start failed: ${errText(error)}`);
    }
  })();

  // ─── Jumps ─────────────────────────────────────────────────────────────────────────────────────

  const emitJump = (event: JumpEvent): void => {
    for (const listener of [...jumpListeners]) {
      try {
        listener(event);
      } catch (error) {
        log(`sessions: a jump listener failed: ${errText(error)}`);
      }
    }
  };

  function markSeen(key: string): void {
    const e = store.get(key);
    if (e === undefined || e.seen) return;
    e.seen = true;
    e.shown = shownState(e.record, true, deps.now());
    pending.view.add(key);
    scheduleFlush();
  }

  function guard(p: Promise<JumpResult>): Promise<JumpResult> {
    return new Promise((resolve) => {
      const timer = scheduler.setTimeout(() => resolve(jumpWithoutChain(JUMP_TIMEOUT_DIRECTIONS)), JUMP_GUARD_MS);
      p.then(
        (result) => {
          scheduler.clearTimeout(timer);
          resolve(result);
        },
        (error: unknown) => {
          scheduler.clearTimeout(timer);
          log(`sessions: the window chain failed: ${errText(error)}`);
          resolve(jumpWithoutChain('Switching failed; see the hub log.'));
        },
      );
    });
  }

  async function doJump(key: string, fresh: boolean): Promise<JumpResult> {
    // A session newer than the last liveness pass (a Codex hook seconds ago) has no agent pid yet:
    // find it first, so the chain gets its tty instead of only the app.
    const first = store.get(key);
    if (first !== undefined && first.record.state !== 'gone') await resolveAgent(first, deps.now());
    const entry = store.get(key);
    if (entry === undefined) return jumpWithoutChain(UNKNOWN_SESSION_DIRECTIONS);
    if (entry.record.state === 'gone') return jumpWithoutChain(endedDirections(entry.record));
    if (isBackgroundSession(entry.record)) {
      entry.precision = 'none';
      markSeen(key);
      return jumpWithoutChain(backgroundDirections(entry.record));
    }
    // Revalidate the agent first: a dead or reused pid means the session ended.
    const pid = entry.record.agentPid;
    if (pid !== undefined) {
      const table = await probe.inspect([pid]);
      const info = table?.get(pid);
      if (table !== undefined && store.get(key) === entry && (info === undefined || startVerdict(entry, info) === 'different')) {
        const ended = entry.record;
        markGone(entry, `agent ${pid} is not running`);
        return jumpWithoutChain(endedDirections(ended));
      }
      if (info !== undefined && store.get(key) === entry) noteAlive(entry, info, deps.now());
    }
    const current = store.get(key)?.record ?? entry.record;
    const result = await guard(Promise.resolve().then(() => deps.windows.focus(focusTargetFor(current), fresh ? { fresh: true } : undefined)));
    const after = store.get(key);
    if (after !== undefined) {
      if (result.resolved !== undefined) backfill(key, { target: { ...result.resolved, resolvedAt: result.resolved.resolvedAt ?? deps.now() } });
      after.precision = result.precision;
      pending.view.add(key);
      markSeen(key);
      scheduleFlush();
    }
    return result;
  }

  async function runJump(key: string, fresh: boolean): Promise<JumpResult> {
    emitJump({ type: 'started', key });
    let result: JumpResult;
    try {
      result = await doJump(key, fresh);
    } catch (error) {
      log(`sessions: jump to ${key} failed: ${errText(error)}`);
      result = jumpWithoutChain('Switching failed; see the hub log.');
    }
    emitJump({ type: 'finished', key, result });
    return result;
  }

  // ─── The registry ──────────────────────────────────────────────────────────────────────────────

  const registry: HubSessionRegistry = {
    ready,
    list: (listOptions) => store.list(deps.now(), listOptions),
    get: (key) => store.view(key, deps.now()),
    counts: () => store.counts(deps.now()),
    mostUrgent: () => store.mostUrgent(deps.now()),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onJump(listener) {
      jumpListeners.add(listener);
      return () => {
        jumpListeners.delete(listener);
      };
    },
    markSeen,
    hide(key) {
      const e = store.get(key);
      if (e === undefined || e.hidden) return;
      e.hidden = true;
      pending.view.add(key);
      scheduleFlush();
    },
    unhide(key) {
      const e = store.get(key);
      if (e === undefined || !e.hidden) return;
      e.hidden = false;
      pending.view.add(key);
      scheduleFlush();
    },
    isVisible,
    setVisible(next) {
      if (next === visibleFlag) return;
      const was = isActive();
      visibleFlag = next;
      activityChanged(was);
    },
    holdVisible() {
      const was = isActive();
      visibleHolds++;
      activityChanged(was);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        visibleHolds = Math.max(0, visibleHolds - 1);
      };
    },
    setFocused(next) {
      if (next === focused) return;
      const was = isActive();
      focused = next;
      activityChanged(was);
    },
    async refresh(reason = 'nudge') {
      await ready;
      if (stopped) return;
      await host.refreshAll(reason);
      await maintain();
    },
    jump(key, jumpOptions = {}) {
      const existing = inFlightJumps.get(key);
      if (existing !== undefined) return existing;
      const p = jumpQueue.then(() => runJump(key, jumpOptions.fresh === true));
      jumpQueue = p.catch(() => undefined);
      inFlightJumps.set(key, p);
      const clear = (): void => {
        if (inFlightJumps.get(key) === p) inFlightJumps.delete(key);
      };
      p.then(clear, clear);
      return p;
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      unwatchSources?.();
      if (maintenanceTimer !== undefined) scheduler.clearInterval(maintenanceTimer);
      await ready.catch(() => undefined);
      await host.stop();
      await persister.settled();
    },
  };
  return registry;
}
