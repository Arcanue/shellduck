import fs from 'node:fs';
import path from 'node:path';
import { INSTANCES_DIR, NOTIFIED_DIR, PID_FILE, ensureDir, readJson, writeJson } from './paths.js';
import { procIdentity, runsScript, sameProcess } from './proc.js';

/*
 * Every running claude-game registers itself in ~/.claude-game/instances/<pid>.json, so
 * `claude-game status` can list the open games and several open games don't all fire the same
 * desktop notification. (The tmux split, auto-open and its launch lock and snooze are gone: the
 * Ducky Games hub replaces them.)
 */

export type InstanceKind =
  /** `claude-game` (or `claude-game open`) in a terminal or window. */
  | 'terminal'
  /** /play inside Claude Code's own terminal (the legacy arcade plugin). */
  | 'embedded';

export interface Instance {
  pid: number;
  /** Process start time (Linux), to spot a recycled pid. */
  start?: string;
  /** Our CLI script path, also to spot a recycled pid. */
  script?: string;
  kind: InstanceKind;
  /** The Claude session this game sits next to, if any. */
  sessionId?: string;
  startedAt: number;
}

const file = (pid: number) => path.join(INSTANCES_DIR, `${pid}.json`);

function alive(i: Instance): boolean {
  return sameProcess(i.pid, i.start) && runsScript(i.pid, i.script);
}

/** Running games, oldest first. Entries of games that died without cleaning up are removed. */
export function liveInstances(): Instance[] {
  let names: string[];
  try {
    names = fs.readdirSync(INSTANCES_DIR);
  } catch {
    return [];
  }
  const out: Instance[] = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const full = path.join(INSTANCES_DIR, n);
    const i = readJson<Instance | undefined>(full, undefined);
    if (i && Number.isInteger(i.pid) && alive(i)) out.push(i);
    else if (i || Date.now() - safeMtime(full) > 5000) fs.rmSync(full, { force: true }); // unreadable & old = junk
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

function safeMtime(f: string): number {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
}

/** Register this process as a running game. Returns the function that unregisters it. */
export function registerInstance(info: Omit<Instance, 'pid' | 'start' | 'script' | 'startedAt'>): () => void {
  const me: Instance = {
    ...info,
    pid: process.pid,
    start: procIdentity(process.pid),
    script: process.argv[1] ? safeRealpath(process.argv[1]) : undefined,
    startedAt: Date.now(),
  };
  try {
    writeJson(file(process.pid), me);
    // The pre-registry lock file: drop it so older hooks don't think a game is open forever.
    fs.rmSync(PID_FILE, { force: true });
  } catch {
    /* a read-only home must not stop the game */
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    try {
      fs.rmSync(file(process.pid), { force: true });
    } catch {
      /* ignore */
    }
  };
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

// ── Notify once: several open games must not all pop the same desktop notification ───────────

/** True for the first caller with this key (across all processes), false for everyone after. */
export function claimOnce(key: string, now = Date.now()): boolean {
  try {
    ensureDir(NOTIFIED_DIR);
    const f = path.join(NOTIFIED_DIR, key.replace(/[^a-zA-Z0-9_.-]/g, '_'));
    fs.closeSync(fs.openSync(f, 'wx'));
    if (Math.random() < 0.1) pruneNotified(now);
    return true;
  } catch (e) {
    // Can't write at all? Better a duplicate notification than none.
    return (e as NodeJS.ErrnoException).code !== 'EEXIST';
  }
}

function pruneNotified(now: number): void {
  try {
    for (const n of fs.readdirSync(NOTIFIED_DIR)) {
      const f = path.join(NOTIFIED_DIR, n);
      if (now - safeMtime(f) > 24 * 3600_000) fs.rmSync(f, { force: true });
    }
  } catch {
    /* ignore */
  }
}

