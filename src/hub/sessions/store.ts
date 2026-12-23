/**
 * The in-memory session table: one entry per session key, the merge rules applied on every report,
 * the user's view state (seen, hidden), and the views the shell shows. No I/O and no timers, so the
 * state machine is unit-tested on its own; the registry (registry.ts) drives it.
 *
 * Rules on top of sessions.ts `shouldReplace` / `mergeRecord`:
 * - Clock skew: a record dated more than FUTURE_SKEW_MS ahead of the hub's clock is treated as
 *   written now, and a stored record that is in the future (the clock went back) compares as now,
 *   so one bad timestamp can never freeze a session.
 * - A new agent pid (a resumed session in a new process) drops the old process's start time, tty
 *   and cached window target unless the report brings its own.
 * - So does a gone session that comes back with a report that names no agent pid (resumed in a new
 *   process, or marked gone by mistake): the old pid (and the old writer-named `hookAgentPid`) is
 *   dropped too, so the registry finds the process again from the report's hook parent instead of
 *   marking the session gone over and over.
 * - Seen and hidden reset whenever the state changes.
 * - An alert is raised when a session enters needs-permission, needs-input or error, unless the
 *   report is older than INBOX_ALERT_MAX_AGE_MS (a replay) or the emit was quiet.
 */

import { INBOX_ALERT_MAX_AGE_MS } from '../contracts/inbox.js';
import type { ListOptions } from '../contracts/session-registry.js';
import {
  compareSessions,
  countSessions,
  mergeRecord,
  sessionKey,
  shouldReplace,
  shownState,
  type SessionCounts,
  type SessionRecord,
  type SessionState,
  type SessionView,
} from '../contracts/sessions.js';
import type { Precision } from '../contracts/windows.js';
import { expectedPrecision } from './precision.js';
import type { BackfillFields } from './types.js';

/** A record dated further ahead than this is treated as written now. */
export const FUTURE_SKEW_MS = 60_000;

/** States that raise an alert when a session enters them. */
export function isAttentionState(state: SessionState): boolean {
  return state === 'needs-permission' || state === 'needs-input' || state === 'error';
}

/** Clamps a record's times against the hub's clock (see the file comment). */
export function clampRecord(record: SessionRecord, now: number): SessionRecord {
  const seq = record.seq > now + FUTURE_SKEW_MS ? now : record.seq;
  let since = Math.min(record.since, seq);
  if (since > now + FUTURE_SKEW_MS) since = now;
  return seq === record.seq && since === record.since ? record : { ...record, seq, since };
}

/**
 * The record after `incoming` is offered to `existing`, or undefined when it is refused. Pure: the
 * sessions.ts rules plus the clock-skew and new-process rules of the file comment.
 */
export function acceptRecord(existing: SessionRecord | undefined, incoming: SessionRecord, now: number): SessionRecord | undefined {
  const rec = clampRecord(incoming, now);
  if (existing !== undefined) {
    // A stored record from the future (the clock went back since) counts as a minute old.
    const cmp = existing.seq > now + FUTURE_SKEW_MS ? { ...existing, seq: now - FUTURE_SKEW_MS } : existing;
    if (!shouldReplace(cmp, rec)) return undefined;
  }
  let merged = clampRecord(mergeRecord(existing, rec), now);
  if (existing !== undefined && existing.state === 'gone' && rec.state !== 'gone' && rec.agentPid === undefined && (existing.agentPid !== undefined || existing.hookAgentPid !== undefined)) {
    // Back from gone with no process named: the old process's facts (and the pid its writer named)
    // would only send it back to gone.
    const { agentPid: _p, agentStart: _s, tty: _t, target: _g, hookAgentPid: _h, ...rest } = merged;
    merged = {
      ...rest,
      ...(rec.agentStart !== undefined ? { agentStart: rec.agentStart } : {}),
      ...(rec.tty !== undefined ? { tty: rec.tty } : {}),
      ...(rec.target !== undefined ? { target: rec.target } : {}),
      ...(rec.hookAgentPid !== undefined ? { hookAgentPid: rec.hookAgentPid } : {}),
    };
  } else if (existing !== undefined && rec.agentPid !== undefined && existing.agentPid !== undefined && rec.agentPid !== existing.agentPid) {
    // A different process now: what we knew about the old one no longer applies.
    const { agentStart: _s, tty: _t, target: _g, ...rest } = merged;
    merged = {
      ...rest,
      ...(rec.agentStart !== undefined ? { agentStart: rec.agentStart } : {}),
      ...(rec.tty !== undefined ? { tty: rec.tty } : {}),
      ...(rec.target !== undefined ? { target: rec.target } : {}),
    };
  }
  return merged;
}

/** One session in the table. */
export interface StoreEntry {
  readonly key: string;
  record: SessionRecord;
  seen: boolean;
  hidden: boolean;
  /** The shown state last reported to listeners (for 'view' changes when time passes). */
  shown: SessionState;
  /** Precision the last jump reached. */
  precision?: Precision;
  /** Epoch ms when liveness last saw the agent process alive. */
  aliveAt?: number;
  /** Consecutive `claude agents` polls that did not list this session. */
  absent: number;
}

/** The outcome of offering a record. */
export interface AcceptOutcome {
  readonly accepted: boolean;
  readonly added: boolean;
  readonly stateChanged: boolean;
  /** The session just entered an attention state (and the report was fresh and not quiet). */
  readonly alert: boolean;
  readonly record?: SessionRecord;
}

/** The table. */
export interface SessionStore {
  get(key: string): StoreEntry | undefined;
  entries(): readonly StoreEntry[];
  records(): readonly SessionRecord[];
  /** Offers a (validated) record. */
  accept(record: SessionRecord, now: number, options?: { readonly quiet?: boolean }): AcceptOutcome;
  /** Fills in fields of a known record without changing seq, state or source; the new record or undefined (unknown or unchanged). */
  backfill(key: string, fields: BackfillFields): SessionRecord | undefined;
  remove(key: string): boolean;
  view(key: string, now: number): SessionView | undefined;
  list(now: number, options?: ListOptions): SessionView[];
  counts(now: number): SessionCounts;
  mostUrgent(now: number): SessionView | undefined;
  /** Keys whose shown state changed since the last call (done → idle with time), updating the memo. */
  shownChanges(now: number): string[];
}

/** A new table. `platform` feeds the precision estimate shown before any jump. */
export function createSessionStore(platform: string): SessionStore {
  const map = new Map<string, StoreEntry>();

  const toView = (e: StoreEntry, now: number): SessionView => {
    const shown = shownState(e.record, e.seen, now);
    // A session that has ended has no window to jump to: no precision (DEC-1).
    const precision = shown === 'gone' ? undefined : (e.precision ?? expectedPrecision(e.record, platform));
    return {
      key: e.key,
      record: e.record,
      shown,
      seen: e.seen,
      hidden: e.hidden,
      ...(precision !== undefined ? { precision } : {}),
    };
  };

  const allViews = (now: number): SessionView[] => [...map.values()].map((e) => toView(e, now));

  const store: SessionStore = {
    get: (key) => map.get(key),
    entries: () => [...map.values()],
    records: () => [...map.values()].map((e) => e.record),

    accept(record, now, options = {}) {
      const key = sessionKey(record.agent, record.id);
      const entry = map.get(key);
      const merged = acceptRecord(entry?.record, record, now);
      if (merged === undefined) return { accepted: false, added: false, stateChanged: false, alert: false };
      const previous = entry?.record.state;
      const stateChanged = previous !== merged.state;
      const fresh = now - merged.seq <= INBOX_ALERT_MAX_AGE_MS;
      const alert = options.quiet !== true && fresh && stateChanged && isAttentionState(merged.state);
      if (entry === undefined) {
        const seen = false;
        map.set(key, { key, record: merged, seen, hidden: false, shown: shownState(merged, seen, now), absent: 0 });
        return { accepted: true, added: true, stateChanged: true, alert, record: merged };
      }
      entry.record = merged;
      entry.absent = 0;
      if (stateChanged) {
        entry.seen = false;
        entry.hidden = false;
      }
      entry.shown = shownState(merged, entry.seen, now);
      return { accepted: true, added: false, stateChanged, alert, record: merged };
    },

    backfill(key, fields) {
      const entry = map.get(key);
      if (entry === undefined) return undefined;
      const r = entry.record;
      const next: SessionRecord = { ...r };
      let changed = false;
      for (const k of ['agentPid', 'agentStart', 'tty', 'title', 'target'] as const) {
        const v = fields[k];
        if (v === undefined) continue;
        if (k === 'target' ? JSON.stringify(v) === JSON.stringify(r.target) : v === r[k]) continue;
        (next as unknown as Record<string, unknown>)[k] = v;
        changed = true;
      }
      if (!changed) return undefined;
      entry.record = next;
      return next;
    },

    remove: (key) => map.delete(key),

    view(key, now) {
      const e = map.get(key);
      return e === undefined ? undefined : toView(e, now);
    },

    list(now, options = {}) {
      return allViews(now)
        .filter((v) => (options.includeHidden === true || !v.hidden) && (options.includeGone === true || v.shown !== 'gone') && (options.agent === undefined || v.record.agent === options.agent))
        .sort(compareSessions);
    },

    counts: (now) => countSessions(allViews(now)),

    mostUrgent(now) {
      const views = store.list(now);
      return views.find((v) => isAttentionState(v.shown)) ?? views.find((v) => v.shown === 'done');
    },

    shownChanges(now) {
      const keys: string[] = [];
      for (const e of map.values()) {
        const shown = shownState(e.record, e.seen, now);
        if (shown !== e.shown) {
          e.shown = shown;
          keys.push(e.key);
        }
      }
      return keys;
    },
  };
  return store;
}
