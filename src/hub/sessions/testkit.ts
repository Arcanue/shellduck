/**
 * Test helpers for the sessions service: a temporary home, an atomic writer, a scripted process
 * table, a hand-driven scheduler and record/event builders. Used by the `*.test.ts` files here only;
 * nothing in it touches the real home, a real agent or a real window.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicTempPath, sudocadePaths, type AtomicWriter, type SudocadePaths } from '../contracts/home.js';
import { formatInboxEvent, inboxFileName, type HookEvent, type InboxEvent } from '../contracts/inbox.js';
import type { SessionRecord } from '../contracts/sessions.js';
import type { ProcInfo, ProcessProbe } from './liveness.js';
import type { Scheduler } from './types.js';

/** A fresh home under the OS temp dir with the directories the hub creates. */
export interface TempHome {
  readonly paths: SudocadePaths;
  cleanup(): void;
}

export function tempHome(): TempHome {
  const dir = mkdtempSync(join(tmpdir(), 'sudocade-sessions-'));
  const paths = sudocadePaths({ env: { SUDOCADE_HOME: dir }, platform: process.platform, homedir: dir });
  for (const d of [paths.sessions, paths.inbox, paths.pending, paths.run, paths.ai]) mkdirSync(d, { recursive: true, mode: 0o700 });
  return { paths, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** An AtomicWriter (temp + rename) that also counts its writes. */
export function testWriter(): AtomicWriter & { readonly writes: string[] } {
  const writes: string[] = [];
  let n = 0;
  const writeFile = async (target: string, data: string | Uint8Array): Promise<void> => {
    const temp = atomicTempPath(target, process.pid, `t${(n++).toString(36)}`);
    await fsp.writeFile(temp, data, { mode: 0o600 });
    await fsp.rename(temp, target);
    writes.push(target);
  };
  return {
    writes,
    writeFile,
    writeJson: (target, value) => writeFile(target, `${JSON.stringify(value)}\n`),
  };
}

/** A process table the test edits; `inspect` answers from it (or fails while `broken`). */
export interface FakeProbe extends ProcessProbe {
  readonly table: Map<number, ProcInfo>;
  broken: boolean;
  readonly calls: number[][];
}

export function fakeProbe(entries: readonly ProcInfo[] = []): FakeProbe {
  const table = new Map(entries.map((e) => [e.pid, e]));
  const calls: number[][] = [];
  const probe: FakeProbe = {
    kind: 'fake',
    table,
    broken: false,
    calls,
    async inspect(pids) {
      calls.push([...pids]);
      if (probe.broken) return undefined;
      const out = new Map<number, ProcInfo>();
      for (const p of pids) {
        const info = table.get(p);
        if (info !== undefined) out.set(p, info);
      }
      return out;
    },
  };
  return probe;
}

/** Timers that run only when the test advances them. */
export interface ManualScheduler extends Scheduler {
  /** Runs every timer due within `ms` (intervals repeatedly), in time order. */
  advance(ms: number): void;
  pending(): number;
}

export function manualScheduler(): ManualScheduler {
  let clock = 0;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; at: number; every?: number }>();
  return {
    setInterval(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, at: clock + ms, every: Math.max(1, ms) });
      return id;
    },
    clearInterval: (h) => void timers.delete(h as number),
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, at: clock + ms });
      return id;
    },
    clearTimeout: (h) => void timers.delete(h as number),
    advance(ms) {
      const end = clock + ms;
      for (;;) {
        let due: [number, { fn: () => void; at: number; every?: number }] | undefined;
        for (const entry of timers) if (entry[1].at <= end && (due === undefined || entry[1].at < due[1].at)) due = entry;
        if (due === undefined) break;
        const [id, t] = due;
        clock = t.at;
        if (t.every !== undefined) t.at += t.every;
        else timers.delete(id);
        t.fn();
      }
      clock = end;
    },
    pending: () => timers.size,
  };
}

/** A valid record with defaults. */
export function record(patch: Partial<SessionRecord> & Pick<SessionRecord, 'id'>): SessionRecord {
  return { v: 1, agent: 'claude', seq: 1_000, state: 'idle', since: patch.seq ?? 1_000, cwd: '/home/tester/proj', env: {}, source: 'mod', ...patch };
}

/** Writes a record file the way the mod would (whole file, then a chosen mtime). */
export function writeRecordFile(paths: SudocadePaths, rec: SessionRecord | Record<string, unknown>, name?: string): string {
  const r = rec as { agent: string; id: string };
  const file = join(paths.sessions, name ?? `${r.agent}-${r.id}.json`);
  writeFileSync(file, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
  return file;
}

/** Drops an inbox event file (as the sh shim would) and sets its mtime. */
export function writeEventFile(
  paths: SudocadePaths,
  ev: { readonly agent?: string; readonly event: HookEvent; readonly session?: string; readonly epochS: number; readonly pid?: number; readonly mtimeMs?: number; readonly payload?: Record<string, unknown> } & Partial<Pick<InboxEvent, 'ppid' | 'ts' | 'cwd' | 'env' | 'agentPid'>>,
  raw?: string,
): string {
  const agent = ev.agent ?? 'codex';
  const name = inboxFileName(ev.epochS, ev.pid ?? 4242, agent, ev.event);
  const payload = ev.payload ?? (ev.session !== undefined ? { session_id: ev.session, cwd: ev.cwd ?? '/home/tester/proj' } : undefined);
  const text =
    raw ??
    formatInboxEvent({
      agent,
      event: ev.event,
      env: ev.env ?? {},
      ...(ev.ppid !== undefined ? { ppid: ev.ppid } : {}),
      ...(ev.agentPid !== undefined ? { agentPid: ev.agentPid } : {}),
      ...(ev.ts !== undefined ? { ts: ev.ts } : {}),
      ...(payload !== undefined ? { payload } : {}),
    });
  const file = join(paths.inbox, name);
  writeFileSync(file, text, { mode: 0o600 });
  const mtime = (ev.mtimeMs ?? ev.epochS * 1000) / 1000;
  utimesSync(file, mtime, mtime);
  return file;
}

/** Lets queued microtasks (change batches) run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}
