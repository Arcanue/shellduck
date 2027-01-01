/**
 * `readSessionSnapshot` (session-registry.ts `ReadSessionSnapshot`): the sessions without a hub, for
 * `sudocade status` and `sudocade doctor`. Read-only: it validates the record files, optionally folds the
 * inbox in memory, applies the timing rules the hub applies (a dead agent is gone, a session with no
 * agent pid and no event for SESSION_TIMING.pidlessStaleMs is gone, gone ones are listed last until
 * SESSION_TIMING.goneHideMs, stale ones dropped) and sorts. It never writes, deletes or runs a
 * program; the only process call is the optional `kill(pid, 0)` existence check (it sends no signal).
 */

import { joinPath, TEMP_FILE_PATTERN, type SudocadePaths } from '../contracts/home.js';
import { MAX_INBOX_EVENT_BYTES } from '../contracts/inbox.js';
import type { ReadSessionSnapshot, SnapshotOptions } from '../contracts/session-registry.js';
import {
  compareSessions,
  mergeRecord,
  SESSION_TIMING,
  sessionFileName,
  sessionKey,
  shouldReplace,
  shownState,
  validateSessionRecord,
  type SessionRecord,
  type SessionView,
} from '../contracts/sessions.js';
import { foldAll, judgeInboxFile, sortInboxFiles, type DecodedEvent } from './fold.js';
import { internalAgentDirs, isInternalCwd, listRegularFiles, pidExists, readRegularFile } from './fsutil.js';
import { isBackgroundSession } from './jump.js';
import { expectedPrecision } from './precision.js';
import { RECORD_FILE_MAX_BYTES } from './sources/files.js';
import { clampRecord } from './store.js';

/** Injectable process facts of the snapshot. */
export interface SnapshotDeps {
  readonly platform?: string;
  /** Whether a pid exists (default `process.kill(pid, 0)`); undefined means "cannot tell". */
  readonly isAlive?: (pid: number) => boolean | undefined;
  /** The environment for the legacy classic games' AI directory (default `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The user's home for the same (default from `env`, else `os.homedir()`). */
  readonly homedir?: string;
}

/** `process.kill(pid, 0)`: true when it exists (EPERM: someone else's), false when it does not (fsutil's). */
export { pidExists };

/** Reads the sessions as `sudocade status` shows them without a hub. */
export const readSessionSnapshot: (paths: SudocadePaths, now: number, options?: SnapshotOptions, deps?: SnapshotDeps) => Promise<readonly SessionView[]> = async (
  paths,
  now,
  options = {},
  deps = {},
) => {
  const platform = deps.platform ?? process.platform;
  const isAlive = deps.isAlive ?? pidExists;
  const internalDirs = internalAgentDirs(paths.ai, deps.env ?? process.env, platform, deps.homedir);
  const table = new Map<string, SessionRecord>();
  const offer = (rec: SessionRecord): void => {
    // Sudocade's own opponents (<home>/ai, and the legacy classic games' ~/.claude-game/ai).
    if (isInternalCwd(rec.cwd, internalDirs, platform)) return;
    const key = sessionKey(rec.agent, rec.id);
    const existing = table.get(key);
    const clamped = clampRecord(rec, now);
    if (shouldReplace(existing, clamped)) table.set(key, mergeRecord(existing, clamped));
  };

  const files = (await listRegularFiles(paths.sessions, platform, (n) => n.endsWith('.json') && !n.startsWith('.') && !TEMP_FILE_PATTERN.test(n))) ?? [];
  const reads = await Promise.all(files.map(async (f) => ({ f, r: await readRegularFile(joinPath(platform, paths.sessions, f.name), RECORD_FILE_MAX_BYTES) })));
  for (const { f, r } of reads) {
    if (!r.ok) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.text);
    } catch {
      continue;
    }
    const check = validateSessionRecord(parsed);
    if (check.ok && sessionFileName(check.record.agent, check.record.id) === f.name) offer(check.record);
  }

  if (options.foldInbox === true) {
    const listed = sortInboxFiles((await listRegularFiles(paths.inbox, platform)) ?? []);
    const decoded: DecodedEvent[] = [];
    for (const f of listed) {
      const r = await readRegularFile(joinPath(platform, paths.inbox, f.name), MAX_INBOX_EVENT_BYTES, true);
      const verdict = judgeInboxFile(f, r.ok ? r.text : undefined, now);
      if (verdict.kind === 'fold') decoded.push(verdict.decoded);
    }
    const { emitted } = foldAll(table, decoded);
    // Offer each folded record in order, as the hub would (foldAll already computed fold seqs).
    for (const rec of emitted) offer(rec);
  }

  const views: SessionView[] = [];
  for (const [key, rec] of table) {
    let record = rec;
    if (record.state !== 'gone' && record.agentPid !== undefined && isAlive(record.agentPid) === false) {
      record = { ...record, state: 'gone', since: Math.max(record.seq, record.since) };
    }
    const alive = record.agentPid !== undefined && isAlive(record.agentPid) === true;
    if (record.state !== 'gone' && now - record.seq >= SESSION_TIMING.staleMs && !alive) continue;
    // No agent process to check and silent for long: gone since then, as the hub would mark it.
    if (record.state !== 'gone' && record.agentPid === undefined && !isBackgroundSession(record) && now - record.seq >= SESSION_TIMING.pidlessStaleMs) {
      record = { ...record, state: 'gone', since: record.seq + SESSION_TIMING.pidlessStaleMs };
    }
    if (record.state === 'gone' && now - record.since >= SESSION_TIMING.goneHideMs) continue;
    const shown = shownState(record, false, now);
    // Gone sessions younger than goneHideMs are listed (last) unless the caller asks otherwise.
    if (shown === 'gone' && options.includeGone === false) continue;
    // An ended session has no window to jump to: no precision, as in the hub's own views.
    const precision = shown === 'gone' ? undefined : expectedPrecision(record, platform);
    views.push({ key, record, shown, seen: false, hidden: false, ...(precision !== undefined ? { precision } : {}) });
  }
  return views.sort(compareSessions);
};

/** Type check: the export satisfies the contract's signature. */
const _contract: ReadSessionSnapshot = readSessionSnapshot;
void _contract;
