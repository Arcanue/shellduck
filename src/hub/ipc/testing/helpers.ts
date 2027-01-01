/**
 * Test helpers for the ipc and home modules: a temporary home (never the owner's real one), a fake
 * request handler, and the command that runs the TypeScript fixtures in child processes.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SudocadePaths } from '../../contracts/home.js';
import type { FocusReply, GameSlotSummary, StatusReport } from '../../contracts/ipc.js';
import { countSessions } from '../../contracts/sessions.js';
import { currentUid, pathsFor, type DirOwner } from '../../home/index.js';
import type { HubRequestHandler } from '../server.js';

/** The repository root (cwd for fixture children, so `--import tsx` resolves). */
export const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');

/** A temporary `SUDOCADE_HOME`. */
export interface TempHome {
  readonly dir: string;
  readonly paths: SudocadePaths;
  /** `{ SUDOCADE_HOME: dir }`. */
  readonly env: Readonly<Record<string, string>>;
  readonly owner: DirOwner;
  cleanup(): Promise<void>;
}

/** Makes a fresh temporary home (not created inside: tests decide what exists). */
export async function makeTempHome(prefix = 'sudocade-ipc-'): Promise<TempHome> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const uid = currentUid();
  const env = { SUDOCADE_HOME: dir };
  // As every command does (with the user name, which is part of the Windows pipe name).
  const paths = pathsFor({ env, platform: process.platform, homedir: dir });
  return {
    dir,
    paths,
    env,
    owner: { platform: process.platform, ...(uid !== undefined ? { uid } : {}) },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

/** A handler that records calls and answers like an idle hub of `version`. */
export interface FakeHandler extends HubRequestHandler {
  readonly calls: string[];
  game: GameSlotSummary;
  version: string;
}

/** A fake HubRequestHandler. */
export function fakeHandler(version = '0.3.0', overrides: Partial<HubRequestHandler> = {}): FakeHandler {
  const calls: string[] = [];
  const h: FakeHandler = {
    calls,
    game: { status: 'idle' },
    version,
    focus(req) {
      calls.push(`focus:${req.from}${req.session !== undefined ? `:${req.session}` : ''}`);
      return reply(h);
    },
    open(req) {
      calls.push(`open:${req.game}`);
      h.game = { status: 'running', gameId: req.game, runtime: 'engine' };
      return { ...reply(h), started: true };
    },
    pause() {
      calls.push('pause');
      if (h.game.status === 'running') h.game = { ...h.game, status: 'paused' };
      return { game: h.game };
    },
    status() {
      calls.push('status');
      const report: StatusReport = {
        v: 1,
        hub: { running: true, pid: process.pid, version: h.version, protocol: 1, startedAt: 1, game: h.game, terminal: 'ghostty' },
        sessions: { counts: countSessions([]), list: [] },
      };
      return report;
    },
    sessionsChanged() {
      calls.push('sessions-changed');
    },
    restart() {
      calls.push('restart');
      return { restarting: true, saved: false };
    },
    quit() {
      calls.push('quit');
      return { quitting: true };
    },
    ...overrides,
  };
  return h;
}

function reply(h: FakeHandler): FocusReply {
  return { hubVersion: h.version, precision: 'window', game: h.game };
}

/** argv that runs a TypeScript fixture in this directory's `../fixtures` with tsx. */
export function fixtureArgv(name: string): string[] {
  return [process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'hub', 'ipc', 'fixtures', name)];
}

/** A bare socket to the hub that speaks lines (for protocol and fuzz tests). */
export interface RawClient {
  readonly socket: Socket;
  /** Writes raw text (add the newline yourself). */
  send(text: string): void;
  /** The next complete line from the hub (JSON-parsed). */
  next(timeoutMs?: number): Promise<Record<string, unknown>>;
  /** Resolves when the hub closes the connection. */
  readonly closed: Promise<void>;
  readonly isClosed: () => boolean;
}

/** Connects a RawClient to a socket path. */
export function rawConnect(path: string): Promise<RawClient> {
  return new Promise((resolveConnect, reject) => {
    const socket = connect({ path });
    const lines: string[] = [];
    const waiters: ((line: string) => void)[] = [];
    let buf = '';
    let closedFlag = false;
    const closed = new Promise<void>((r) => socket.once('close', () => {
      closedFlag = true;
      r();
    }));
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        const w = waiters.shift();
        if (w !== undefined) w(line);
        else lines.push(line);
        nl = buf.indexOf('\n');
      }
    });
    socket.on('error', () => undefined);
    socket.once('connect', () =>
      resolveConnect({
        socket,
        send: (text) => {
          socket.write(text);
        },
        next: (timeoutMs = 3_000) =>
          new Promise((res, rej) => {
            const take = (line: string): void => res(JSON.parse(line) as Record<string, unknown>);
            const queued = lines.shift();
            if (queued !== undefined) return take(queued);
            const timer = setTimeout(() => rej(new Error('no line from the hub')), timeoutMs);
            waiters.push((line) => {
              clearTimeout(timer);
              take(line);
            });
          }),
        closed,
        isClosed: () => closedFlag,
      }),
    );
    socket.once('error', reject);
  });
}

/** Reads the token a started hub wrote (tests only: real code never handles it outside client.ts). */
export async function tokenOf(paths: Pick<SudocadePaths, 'hubInfo'>): Promise<string> {
  return (JSON.parse(await readFile(paths.hubInfo, 'utf8')) as { token: string }).token;
}

/** Polls `check` every `everyMs` until it returns a value or `timeoutMs` passes. */
export async function waitFor<T>(check: () => Promise<T | undefined> | T | undefined, timeoutMs = 5_000, everyMs = 20): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`waitFor: timed out after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
