/**
 * Folding hook events (`inbox/*.evt`) into session records: pure, shared by the hub's `hook-inbox`
 * source (which then deletes the files) and the read-only `readSessionSnapshot`.
 *
 * Order: events are folded oldest first by file mtime, the name as the tie-break (pids are not
 * monotonic). A folded event's seq is `inboxEventSeq` (the writer's `ts=` when it gave one). A
 * coarse seq (file name seconds, mtime) is bumped by `foldSeq` past a hook record it ties with, so
 * "permission → tool" inside one second keeps its order; an exact `ts=` seq is never bumped past a
 * newer one, so an async hook folded late cannot overwrite a newer state.
 *
 * An `agentpid=` header (the win32 writer's own lookup of the agent) becomes the record's
 * `hookAgentPid`, a candidate the registry verifies before adopting it as `agentPid`.
 */

import {
  hookEventState,
  INBOX_EVENT_EXT,
  INBOX_LIMITS,
  inboxEventSeq,
  foldSeq,
  hasExactSeq,
  parseInboxEvent,
  parseInboxFileName,
  type InboxEvent,
  type InboxFileName,
} from '../contracts/inbox.js';
import { SUDOCADE_INTERNAL_ENV, mergeRecord, sessionKey, shouldReplace, validateSessionRecord, type SessionRecord } from '../contracts/sessions.js';
import type { FileFacts } from './fsutil.js';

/** One event file, decoded. */
export interface DecodedEvent {
  readonly file: string;
  readonly name: InboxFileName;
  readonly event: InboxEvent;
  readonly mtimeMs: number;
}

/** What to do with one inbox file. */
export type InboxVerdict =
  | { readonly kind: 'fold'; readonly decoded: DecodedEvent }
  /** Never fold it; delete it (when allowed). `why` is for the debug log, never the payload. */
  | { readonly kind: 'drop'; readonly why: string }
  /** Leave it for the next scan (a writer may still be finishing). */
  | { readonly kind: 'wait' };

/** Inbox file names worth reading: finished event files. */
export function isEventFileName(name: string): boolean {
  return name.endsWith(INBOX_EVENT_EXT) && !name.startsWith('.');
}

/** Oldest first by mtime, the name as the tie-break. */
export function sortInboxFiles<T extends Pick<FileFacts, 'name' | 'mtimeMs'>>(files: readonly T[]): T[] {
  return [...files].sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
}

/**
 * True when an event file's header says it came from one of Sudocade's own agent processes (a writer
 * that forgot to stay silent under SUDOCADE_INTERNAL). Defence in depth: writers already exit early.
 */
export function isInternalEventText(text: string): boolean {
  for (const line of text.split('\n')) {
    const l = line.replace(/\r$/, '');
    if (l === '--') return false;
    if (l.startsWith(`${SUDOCADE_INTERNAL_ENV}=`)) {
      const v = l.slice(SUDOCADE_INTERNAL_ENV.length + 1);
      return v !== '' && v !== '0';
    }
  }
  return false;
}

/**
 * Decides about a file listed in `inbox/` whose content is `text` (undefined when it was not read).
 * Files that are not event files, or whose content does not decode, wait out
 * INBOX_LIMITS.junkGraceMs and are then dropped; anything older than INBOX_LIMITS.maxAgeMs is
 * dropped unread.
 */
export function judgeInboxFile(facts: Pick<FileFacts, 'name' | 'mtimeMs'>, text: string | undefined, now: number): InboxVerdict {
  const age = now - facts.mtimeMs;
  if (age > INBOX_LIMITS.maxAgeMs) return { kind: 'drop', why: 'older than a day' };
  const name = isEventFileName(facts.name) ? parseInboxFileName(facts.name) : undefined;
  const junk = (why: string): InboxVerdict => (age > INBOX_LIMITS.junkGraceMs ? { kind: 'drop', why } : { kind: 'wait' });
  if (name === undefined) return junk('not an event file');
  if (text === undefined) return junk('unreadable');
  if (isInternalEventText(text)) return { kind: 'drop', why: 'internal agent' };
  const parsed = parseInboxEvent(text);
  if (!parsed.ok) return junk(parsed.problem);
  const ev = parsed.event;
  if (ev.agent !== name.agent || ev.event !== name.event) return { kind: 'drop', why: 'header does not match the name' };
  if (ev.session === undefined) return { kind: 'drop', why: 'no session id' };
  return { kind: 'fold', decoded: { file: facts.name, name, event: ev, mtimeMs: facts.mtimeMs } };
}

/**
 * The record one event makes for its session, given the record the hub holds now; undefined when
 * the event changes nothing (a notification without a message).
 */
export function foldInboxEvent(existing: SessionRecord | undefined, decoded: DecodedEvent): SessionRecord | undefined {
  const ev = decoded.event;
  if (ev.session === undefined) return undefined;
  const change = hookEventState(ev.event, ev.payload);
  if (change === undefined) return undefined;
  const seq = foldSeq(existing, inboxEventSeq(decoded.name, ev.ts, decoded.mtimeMs), hasExactSeq(ev));
  const candidate = {
    v: 1,
    agent: ev.agent,
    id: ev.session,
    seq,
    state: change.state,
    since: seq,
    cwd: ev.cwd ?? '',
    env: ev.env,
    source: 'hook',
    ...(change.waitingFor !== undefined ? { waitingFor: change.waitingFor } : {}),
    ...(ev.ppid !== undefined ? { hookPpid: ev.ppid } : {}),
    ...(ev.agentPid !== undefined ? { hookAgentPid: ev.agentPid } : {}),
  };
  const checked = validateSessionRecord(candidate);
  return checked.ok ? checked.record : undefined;
}

/**
 * Folds decoded events (already in fold order) over `records`, the way the registry would merge
 * them; returns the records each event produced, in order, plus the final table. Used by the
 * snapshot, and by the source to compute `foldSeq` against what it already folded in this scan.
 */
export function foldAll(
  records: ReadonlyMap<string, SessionRecord>,
  events: readonly DecodedEvent[],
): { readonly emitted: readonly SessionRecord[]; readonly table: Map<string, SessionRecord> } {
  const table = new Map(records);
  const emitted: SessionRecord[] = [];
  for (const decoded of events) {
    const id = decoded.event.session;
    if (id === undefined) continue;
    const key = sessionKey(decoded.event.agent, id);
    const existing = table.get(key);
    const rec = foldInboxEvent(existing, decoded);
    if (rec === undefined) continue;
    emitted.push(rec);
    if (shouldReplace(existing, rec)) table.set(key, mergeRecord(existing, rec));
  }
  return { emitted, table };
}
