import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Root directory for all claude-game state. Override with CLAUDE_GAME_HOME. */
export const HOME = process.env.CLAUDE_GAME_HOME ?? path.join(os.homedir(), '.claude-game');
export const SESSIONS_DIR = path.join(HOME, 'sessions');
export const CONFIG_FILE = path.join(HOME, 'config.json');
export const SCORES_FILE = path.join(HOME, 'scores.json');
export const PROFILE_FILE = path.join(HOME, 'profile.json');
/** Pre-registry lock file (older versions); removed when a game starts. */
export const PID_FILE = path.join(HOME, 'game.pid');
/** One file per running game (see instances.ts). */
export const INSTANCES_DIR = path.join(HOME, 'instances');
/** Markers so one finish is notified once, however many games are open. */
export const NOTIFIED_DIR = path.join(HOME, 'notified');
/** Working directory for nested `claude -p` calls, so they never touch the user's project. */
export const AI_DIR = path.join(HOME, 'ai');

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** Write JSON atomically (tmp file + rename) so readers never see half a file. */
export function writeJson(file: string, data: unknown): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4));
const sleepMs = (ms: number) => Atomics.wait(sleepCell, 0, 0, ms);

/**
 * Read-modify-write a JSON file under a short exclusive lock, so two games finishing at the same
 * moment (in different terminals) can't overwrite each other's scores or XP.
 * If the lock can't be had quickly, it goes ahead anyway: a lost update beats a frozen game.
 */
export function updateJson<T>(file: string, fallback: T, fn: (current: T) => T): T {
  ensureDir(path.dirname(file));
  const lock = `${file}.lock`;
  let held = false;
  for (let i = 0; i < 40 && !held; i++) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      held = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') break;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 2000) fs.rmSync(lock, { force: true }); // holder died
      } catch {
        /* gone already */
      }
      sleepMs(5);
    }
  }
  try {
    const next = fn(readJson<T>(file, fallback));
    writeJson(file, next);
    return next;
  } finally {
    if (held) fs.rmSync(lock, { force: true });
  }
}
