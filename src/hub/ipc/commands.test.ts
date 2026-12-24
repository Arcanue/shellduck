// `ducky open` and `ducky status` as commands (src/commands/open.ts, status.ts): real wiring, fake
// window service, temporary home, captured output. Runs against the endpoint of this platform (a
// Unix socket in the temp home; on Windows the named pipe derived from it). Nothing is skipped on
// Windows; the command that starts the hub is the platform's (`hubArgv`: the launcher script on
// POSIX, `cmd.exe /d /c <launcher.cmd>` on Windows).
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { invokingPids, printableOpenResult, runOpen, type OpenCommandDeps } from '../../commands/open.js';
import { runStatus } from '../../commands/status.js';
import type { CommandContext } from '../../commands/io.js';
import { OPEN_NO_TERMINAL_MESSAGE, type OpenArgs, type OpenResult } from '../contracts/open.js';
import type { HubTerminalSetting, OpenWindowSpec } from '../contracts/windows.js';
import { ensureHome, launcherArgv } from '../home/index.js';
import { startHubServer, type HubServer } from './server.js';
import { fakeHandler, makeTempHome, type TempHome } from './testing/helpers.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;
const servers: HubServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await home?.cleanup();
  home = undefined;
});

interface Captured {
  readonly ctx: CommandContext;
  readonly out: string[];
  readonly err: string[];
}

function context(h: TempHome, env: Record<string, string> = {}): Captured {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    ctx: {
      env: { ...h.env, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', ...env },
      platform: process.platform,
      cwd: h.dir,
      self: ['/opt/node', '/opt/ducky/main.js'],
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      version: '0.3.0',
    },
  };
}

const args = (over: Partial<OpenArgs> = {}): OpenArgs => ({ from: 'shell', here: false, json: false, ...over });

/**
 * The command `ducky open` starts the hub with on this platform (launch.ts `hubCommand`). POSIX: the
 * launcher itself for a window, through sh when it runs inline. Windows: cmd.exe on the launcher, or
 * ducky itself when the temp home's path is not safe on a cmd.exe line.
 */
function hubArgv(h: TempHome, c: Captured, hubArgs: readonly string[], inline: boolean): string[] {
  if (posix) return inline ? ['/bin/sh', h.paths.launcher, ...hubArgs] : [h.paths.launcher, ...hubArgs];
  return launcherArgv(h.paths, 'win32', hubArgs, c.ctx.env) ?? [...c.ctx.self, ...hubArgs];
}

async function hub(h: TempHome, version = '0.3.0'): Promise<HubServer> {
  const r = await startHubServer({ paths: h.paths, platform: process.platform, version, handler: fakeHandler(version) });
  if (r.kind !== 'started') throw new Error(r.kind);
  servers.push(r.server);
  return r.server;
}

// `windows: undefined` = no adapters: these tests must never reach the real window chain.
const base = (h: TempHome): OpenCommandDeps => ({ interactive: false, homedir: h.dir, tokenWaitMs: 500, windows: async () => undefined });

describe('runOpen', () => {
  it('focuses a running hub and prints one line', async () => {
    const h = (home = await makeTempHome());
    await hub(h);
    const c = context(h);
    expect(await runOpen(args(), c.ctx, base(h))).toBe(0);
    expect(c.out).toEqual(['Shellduck is open in another window.']);
    expect(c.err).toEqual([]);
  });

  it('prints the OpenResult as JSON', async () => {
    const h = (home = await makeTempHome());
    await hub(h);
    const c = context(h);
    expect(await runOpen(args({ json: true }), c.ctx, base(h))).toBe(0);
    expect(c.out).toHaveLength(1);
    expect(JSON.parse(c.out[0]!)).toMatchObject({ outcome: 'focused', exitCode: 0, hubVersion: '0.3.0' });
  });

  it('says what to do when no window can open and there is no terminal', async () => {
    const h = (home = await makeTempHome());
    const c = context(h);
    expect(await runOpen(args({ from: 'claude' }), c.ctx, base(h))).toBe(1);
    expect(c.err).toEqual([OPEN_NO_TERMINAL_MESSAGE]);
    expect(c.out).toEqual([]);
  });

  it('opens a hub window through the window service with the spec and the hub.terminal setting', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    await writeFile(h.paths.config, JSON.stringify({ v: 1, hub: { terminal: { kind: 'adapter', id: 'kitty' } } }));
    const seen: { spec: OpenWindowSpec; setting: HubTerminalSetting }[] = [];
    const c = context(h, { TERM_PROGRAM: 'ghostty', CLAUDECODE: '1' });
    const code = await runOpen(args({ from: 'claude', session: 'sess-1', game: 'snake', json: true }), c.ctx, {
      ...base(h),
      windows: async () => ({
        openWindow: async (spec, setting) => {
          seen.push({ spec, setting });
          setTimeout(() => void hub(h), 100);
          return { ok: true, adapter: 'kitty' };
        },
      }),
    });
    expect(code).toBe(0);
    expect(JSON.parse(c.out[0]!)).toMatchObject({ outcome: 'launched', message: 'Shellduck: snake is starting in the hub window.' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.setting).toEqual({ kind: 'adapter', id: 'kitty' });
    expect(seen[0]!.spec.argv).toEqual(hubArgv(h, c, ['hub', '--window', '--from', 'claude', '--session', 'sess-1'], false));
    expect(seen[0]!.spec.env).toMatchObject({ DUCKY_HUB: '1', DUCKY_HOME: h.dir });
    expect(seen[0]!.spec.env).not.toHaveProperty('CLAUDECODE');
    expect(seen[0]!.spec.invoking).toMatchObject({ TERM_PROGRAM: 'ghostty' });
  });

  it('runs the hub here in a terminal when no window opens', async () => {
    const h = (home = await makeTempHome());
    const c = context(h);
    let ran: { argv: readonly string[]; env: Readonly<Record<string, string | undefined>> } | undefined;
    const code = await runOpen(args({ game: 'snake' }), c.ctx, {
      ...base(h),
      interactive: true,
      runInline: async (argv, env) => {
        ran = { argv, env };
        return 0;
      },
    });
    expect(code).toBe(0);
    expect(c.out).toEqual(['Shellduck closed.']);
    expect(ran?.argv).toEqual(hubArgv(h, c, ['hub', '--from', 'shell', '--game', 'snake'], true));
    expect(ran?.env).toMatchObject({ DUCKY_HOME: h.dir });
  });

  it('never gives agent callers the hub’s directions in JSON', () => {
    const r: OpenResult = { outcome: 'focused', exitCode: 0, message: 'Shellduck is open in another window.', directions: 'It is in window "x"', steps: [] };
    expect(printableOpenResult(r, args({ from: 'claude', json: true }))).not.toHaveProperty('directions');
    expect(printableOpenResult(r, args({ from: 'codex', json: true }))).not.toHaveProperty('directions');
    expect(printableOpenResult(r, args({ json: true }))).toHaveProperty('directions');
  });
});

describe('invokingPids', () => {
  it('looks above this process first, then above the Claude Code session that /play detached it from', () => {
    expect(invokingPids({}, 900)).toEqual([900]);
    expect(invokingPids({ CLAUDE_PID: '41' }, 900)).toEqual([900, 41]);
    for (const bad of ['', '1', '0', '-4', '4 1', '99999999999']) expect(invokingPids({ CLAUDE_PID: bad }, 900)).toEqual([900]);
  });
});

describe('runStatus', () => {
  it('prints that no hub runs, and exits 0', async () => {
    const h = (home = await makeTempHome());
    const c = context(h);
    expect(await runStatus({ json: false }, c.ctx, { homedir: h.dir })).toBe(0);
    expect(c.out[0]).toBe('Hub       not running (`ducky` opens it)');
  });

  it('prints the StatusReport as JSON with notes on stderr, never the token', async () => {
    const h = (home = await makeTempHome());
    await hub(h);
    const c = context(h);
    expect(await runStatus({ json: true }, c.ctx, { homedir: h.dir })).toBe(0);
    expect(c.out).toHaveLength(1);
    const report = JSON.parse(c.out[0]!) as Record<string, unknown>;
    expect(report).toMatchObject({ v: 1, hub: { running: true, version: '0.3.0' } });
    expect(c.out[0]).not.toMatch(/[0-9a-f]{64}/);
  });

  it('uses the sessions module’s reader when no hub runs', async () => {
    const h = (home = await makeTempHome());
    const c = context(h);
    const code = await runStatus({ json: true }, c.ctx, { homedir: h.dir, loadSnapshot: async () => async () => [] });
    expect(code).toBe(0);
    expect(JSON.parse(c.out[0]!)).toMatchObject({ hub: { running: false }, sessions: { list: [] } });
    expect(c.err).toEqual([]);
  });
});

// RT-16: a relative or empty DUCKY_HOME was ignored without a word, so a script that meant another
// home quietly used the real one. `ducky open` and `ducky status` say so, once, on stderr. (The
// default home these tests fall back to is inside the temp directory: `homedir` is injected.)
describe('a DUCKY_HOME that is ignored', () => {
  const RELATIVE = 'ducky-rt16-relative/home';
  const WARNING = `Shellduck: DUCKY_HOME must be an absolute path; ignoring "${RELATIVE}"`;

  it('ducky status says so once on stderr and reads the default home', async () => {
    const h = (home = await makeTempHome());
    const c = context(h, { DUCKY_HOME: RELATIVE });
    expect(await runStatus({ json: true }, c.ctx, { homedir: h.dir, loadSnapshot: async () => async () => [] })).toBe(0);
    expect(c.err).toEqual([WARNING]);
    expect(JSON.parse(c.out[0]!)).toMatchObject({ hub: { running: false } });
    // The text form too, and an empty value has its own line.
    const text = context(h, { DUCKY_HOME: RELATIVE });
    expect(await runStatus({ json: false }, text.ctx, { homedir: h.dir, loadSnapshot: async () => async () => [] })).toBe(0);
    expect(text.err).toEqual([WARNING]);
    const empty = context(h, { DUCKY_HOME: '' });
    expect(await runStatus({ json: true }, empty.ctx, { homedir: h.dir, loadSnapshot: async () => async () => [] })).toBe(0);
    expect(empty.err).toEqual(['Shellduck: DUCKY_HOME is set but empty; using the default home']);
    // An absolute one is used as given: nothing to say.
    const fine = context(h);
    expect(await runStatus({ json: true }, fine.ctx, { homedir: h.dir, loadSnapshot: async () => async () => [] })).toBe(0);
    expect(fine.err).toEqual([]);
    expect(existsSync(join(process.cwd(), 'ducky-rt16-relative'))).toBe(false);
  });

  it('ducky open says so once on stderr, before its own message, and creates nothing under the relative path', async () => {
    const h = (home = await makeTempHome());
    const c = context(h, { DUCKY_HOME: RELATIVE });
    expect(await runOpen(args({ from: 'claude' }), c.ctx, base(h))).toBe(1);
    expect(c.err).toEqual([WARNING, OPEN_NO_TERMINAL_MESSAGE]);
    expect(c.out).toEqual([]);
    expect(existsSync(join(process.cwd(), 'ducky-rt16-relative'))).toBe(false);
    expect(existsSync(join(h.dir, 'ducky-rt16-relative'))).toBe(false);
  });
});
