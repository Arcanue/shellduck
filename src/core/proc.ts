import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

/*
 * Small, dependency-free process helpers. Everything here is best effort: on an unknown platform
 * or a permission error the answer is "don't know" (undefined), and callers fall back to the old,
 * simpler behavior instead of guessing.
 */

const isLinux = process.platform === 'linux';

/** Is a process with this pid running? (EPERM = it exists but belongs to someone else.) */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface ProcInfo {
  ppid: number;
  /** Short command name, e.g. "claude", "node", "sh". */
  comm: string;
  /** Full command line (Linux) or the executable path (macOS). */
  cmdline: string;
  /** Kernel start time (Linux): with the pid, it names one process even after the pid is reused. */
  start?: string;
  /** Does it have a controlling terminal? undefined = unknown. */
  hasTty?: boolean;
}

function readProcLinux(pid: number): ProcInfo | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // "pid (comm) state ppid pgrp session tty_nr ..."; comm may contain spaces and parens.
    const close = stat.lastIndexOf(')');
    const comm = stat.slice(stat.indexOf('(') + 1, close);
    const rest = stat.slice(close + 2).split(' ');
    let cmdline = '';
    try {
      cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
    } catch {
      /* kernel threads, races */
    }
    return { ppid: Number(rest[1]), comm, cmdline, start: rest[19], hasTty: Number(rest[4]) !== 0 };
  } catch {
    return undefined;
  }
}

function readProcPs(pid: number): ProcInfo | undefined {
  const r = spawnSync('ps', ['-o', 'ppid=', '-o', 'tty=', '-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000 });
  if (r.status !== 0) return undefined;
  const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(r.stdout.trim());
  if (!m) return undefined;
  const comm = m[3]!.trim();
  return { ppid: Number(m[1]), comm: comm.split('/').pop() ?? comm, cmdline: comm, hasTty: !/^\?+$/.test(m[2]!) };
}

function readProc(pid: number): ProcInfo | undefined {
  if (isLinux) return readProcLinux(pid);
  if (process.platform === 'darwin' || process.platform.endsWith('bsd')) return readProcPs(pid);
  return undefined;
}

/** A stable identity for a running process: "pid" plus its start time where the OS tells us. */
export function procIdentity(pid: number): string | undefined {
  if (!isAlive(pid)) return undefined;
  return isLinux ? readProcLinux(pid)?.start : '';
}

/** Is `pid` still the same process we saw earlier (not dead, not a reused pid)? */
export function sameProcess(pid: number, start: string | undefined): boolean {
  if (!isAlive(pid)) return false;
  if (!start || !isLinux) return true;
  const now = readProcLinux(pid)?.start;
  return now === undefined || now === start;
}

/** Does `pid` run our CLI (guards against a recycled pid after a crash)? Unknown → true. */
export function runsScript(pid: number, script: string | undefined): boolean {
  if (!isAlive(pid)) return false;
  if (!isLinux || !script) return true;
  const info = readProcLinux(pid);
  if (!info || !info.cmdline) return true;
  return info.cmdline.includes(script);
}

export interface ClaudeProcess {
  pid: number;
  start?: string;
  /** False for `claude -p` / SDK runs (no terminal): those never get a game window. */
  interactive?: boolean;
}

/**
 * The Claude Code process that ran this hook, found by walking up from our parent
 * (Claude → sh → node). Undefined when it can't be told apart (then nothing is pruned or skipped).
 */
export function findClaudeProcess(from = process.ppid): ClaudeProcess | undefined {
  let pid = from;
  for (let depth = 0; depth < 6 && pid > 1; depth++) {
    const info = readProc(pid);
    if (!info) return undefined;
    // The native binary is named "claude"; an npm install runs as node/bun with Claude Code's cli.js.
    // Shells are never matched, even if their command text mentions claude.
    const runtime = /^(node|bun|deno)(\.exe)?$/i.test(info.comm);
    const looksLikeClaude =
      /^claude(\.exe)?$/i.test(info.comm) ||
      (runtime && !/claude-game/.test(info.cmdline) && /@anthropic-ai[\\/]claude-code|[\\/]claude(\.js|\.mjs)?(\s|$)/.test(info.cmdline));
    if (looksLikeClaude) return { pid, start: info.start, interactive: info.hasTty };
    pid = info.ppid;
  }
  return undefined;
}
