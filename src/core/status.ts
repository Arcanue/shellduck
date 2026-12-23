import fs from 'node:fs';
import path from 'node:path';
import { SESSIONS_DIR, ensureDir, readJson, writeJson } from './paths.js';
import { sameProcess } from './proc.js';

export type SessionState = 'working' | 'done' | 'attention';

/** One Claude Code session, as last reported by the hooks. Stored in ~/.claude-game/sessions/<id>.json */
export interface SessionStatus {
  sessionId: string;
  state: SessionState;
  /** Folder name of the project Claude is working in. */
  project: string;
  cwd: string;
  /** When the current prompt was submitted. */
  startedAt: number;
  updatedAt: number;
  /** When Claude finished (state=done). */
  finishedAt?: number;
  /** Notification text, e.g. "Claude needs your permission to use Bash". */
  message?: string;
  /** The Claude Code process (when the hook could find it): once it is gone, so is the session. */
  claudePid?: number;
  claudeStart?: string;
}

const STALE_MS = 12 * 60 * 60 * 1000;

function sessionFile(id: string): string {
  return path.join(SESSIONS_DIR, `${id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
}

export function getSession(id: string): SessionStatus | undefined {
  return readJson<SessionStatus | undefined>(sessionFile(id), undefined);
}

export function putSession(s: SessionStatus): void {
  writeJson(sessionFile(s.sessionId), s);
}

export function removeSession(id: string): void {
  fs.rmSync(sessionFile(id), { force: true });
}

/** Is this session over: Claude's terminal was closed (no SessionEnd hook ran), or nothing for 12h? */
export function isGone(s: SessionStatus, now = Date.now(), processAlive = sameProcess): boolean {
  if (now - s.updatedAt > STALE_MS) return true;
  return s.claudePid !== undefined && !processAlive(s.claudePid, s.claudeStart);
}

/** All live sessions, newest first. Sessions that are over are pruned. */
export function readSessions(): SessionStatus[] {
  let names: string[];
  try {
    ensureDir(SESSIONS_DIR);
    names = fs.readdirSync(SESSIONS_DIR);
  } catch {
    return [];
  }
  const out: SessionStatus[] = [];
  const now = Date.now();
  for (const f of names) {
    if (!f.endsWith('.json')) continue;
    const full = path.join(SESSIONS_DIR, f);
    const s = readJson<SessionStatus | undefined>(full, undefined);
    if (!s || typeof s.sessionId !== 'string') continue;
    if (isGone(s, now)) {
      fs.rmSync(full, { force: true });
      continue;
    }
    out.push(s);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** A finished session stops being news after this long; the app falls back to free play. */
export const DONE_FRESH_MS = 15 * 60 * 1000;

export type Activity =
  | { mode: 'attention'; session: SessionStatus }
  | { mode: 'working'; session: SessionStatus; count: number }
  | { mode: 'done'; session: SessionStatus }
  | { mode: 'idle' };

/**
 * What Claude Code is up to, most urgent first: needs you > working > just finished > idle.
 * "idle" means free play: no session, or only sessions that finished a while ago.
 */
export function claudeActivity(sessions: SessionStatus[], now = Date.now()): Activity {
  const attention = sessions.find((s) => s.state === 'attention');
  if (attention) return { mode: 'attention', session: attention };
  const working = sessions.filter((s) => s.state === 'working');
  if (working.length) return { mode: 'working', session: working[0]!, count: working.length };
  const done = sessions.find((s) => s.state === 'done' && now - (s.finishedAt ?? s.updatedAt) < DONE_FRESH_MS);
  if (done) return { mode: 'done', session: done };
  return { mode: 'idle' };
}
