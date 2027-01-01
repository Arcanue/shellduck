// `sudocade status` data: from a live hub, from the session files, and the text a person reads.
// The live hub listens on the endpoint of this platform (a Unix socket in the temp home; on Windows
// the named pipe derived from it).
//
// Skipped on Windows (`it.skipIf(!posix)`), because the thing under test does not exist there:
// directory modes and symbolic links ("tightens a loose socket directory of ours, and flags one that
// is a symbolic link").
import { chmod, mkdir, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SudocadePaths } from '../contracts/home.js';
import type { StatusReport } from '../contracts/ipc.js';
import { countSessions, type SessionState, type SessionView } from '../contracts/sessions.js';
import { ensureHome } from '../home/index.js';
import { startHubServer, type HubServer } from './server.js';
import { collectStatus, countsLine, formatAge, formatStatus, wantsUnicode, type StatusOutcome } from './status.js';
import { fakeHandler, makeTempHome, type TempHome } from './testing/helpers.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;
const servers: HubServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await home?.cleanup();
  home = undefined;
});

const NOW = 1_800_000_000_000;

function view(id: string, shown: SessionState, extra: { title?: string; waitingFor?: string; cwd?: string; agent?: string; since?: number } = {}): SessionView {
  return {
    key: `${extra.agent ?? 'claude'}:${id}`,
    shown,
    seen: false,
    hidden: false,
    record: {
      v: 1,
      agent: extra.agent ?? 'claude',
      id,
      seq: 1,
      state: shown,
      since: extra.since ?? NOW - 65_000,
      cwd: extra.cwd ?? '/home/d/api-server',
      env: {},
      source: 'hook',
      ...(extra.title !== undefined ? { title: extra.title } : {}),
      ...(extra.waitingFor !== undefined ? { waitingFor: extra.waitingFor } : {}),
    } as SessionView['record'],
  };
}

describe('collectStatus', () => {
  it('reports no hub and unknown sessions without a snapshot reader', async () => {
    const h = (home = await makeTempHome());
    const r = await collectStatus({ paths: h.paths, owner: h.owner, now: () => NOW });
    expect(r).toEqual({
      report: { v: 1, hub: { running: false }, sessions: { counts: countSessions([]), list: [] } },
      source: 'none',
      notes: ['Sessions cannot be read without the hub in this build.'],
      problem: false,
    });
  });

  it('reads the session files read-only when no hub runs', async () => {
    const h = (home = await makeTempHome());
    let asked: { paths: SudocadePaths; now: number; fold: boolean | undefined } | undefined;
    const r = await collectStatus({
      paths: h.paths,
      owner: h.owner,
      now: () => NOW,
      readSnapshot: async (paths, now, options) => {
        asked = { paths, now, fold: options?.foldInbox };
        return [view('a', 'needs-permission', { waitingFor: 'permission to run Bash' }), view('b', 'working'), view('c', 'gone')];
      },
    });
    expect(asked).toEqual({ paths: h.paths, now: NOW, fold: true });
    expect(r.source).toBe('files');
    expect(r.report.hub).toEqual({ running: false });
    expect(r.report.sessions.counts).toMatchObject({ needsYou: 1, working: 1, total: 2 });
    expect(r.report.sessions.list.map((s) => s.key)).toEqual(['claude:a', 'claude:b', 'claude:c']);
    expect(r.problem).toBe(false);
  });

  it('survives a snapshot reader that throws', async () => {
    const h = (home = await makeTempHome());
    const r = await collectStatus({ paths: h.paths, owner: h.owner, now: () => NOW, readSnapshot: async () => Promise.reject(new Error('EIO')) });
    expect(r).toMatchObject({ source: 'none', notes: ['The session files could not be read.'] });
  });

  it('asks a running hub', async () => {
    const h = (home = await makeTempHome());
    const s = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler() });
    if (s.kind !== 'started') throw new Error(s.kind);
    servers.push(s.server);
    const r = await collectStatus({ paths: h.paths, owner: h.owner, now: () => NOW, readSnapshot: async () => [] });
    expect(r.source).toBe('hub');
    expect(r.report.hub).toMatchObject({ running: true, version: '0.3.0', pid: process.pid });
    expect(JSON.stringify(r)).not.toMatch(/[0-9a-f]{64}/);
  });

  // RT-03: a loose run/ of our own is tightened and `sudocade status` works; a symlink is still flagged.
  it.skipIf(!posix)('tightens a loose socket directory of ours, and flags one that is a symbolic link', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    await chmod(h.paths.run, 0o777);
    const ok = await collectStatus({ paths: h.paths, owner: h.owner, now: () => NOW });
    expect(ok.problem).toBe(false);
    expect((await stat(h.paths.run)).mode & 0o777).toBe(0o700);
    const real = join(h.dir, 'elsewhere');
    await mkdir(real);
    await rm(h.paths.run, { recursive: true });
    await symlink(real, h.paths.run);
    const r = await collectStatus({ paths: h.paths, owner: h.owner, now: () => NOW });
    expect(r.problem).toBe(true);
    expect(r.notes[0]).toBe('The hub socket belongs to someone else (permission denied). Run `sudocade doctor`.');
  });
});

describe('formatStatus', () => {
  const hubRunning: StatusReport['hub'] = { running: true, pid: 4242, version: '0.3.0', protocol: 1, startedAt: NOW - 1000, game: { status: 'running', gameId: 'snake', runtime: 'engine' }, terminal: 'ghostty' };

  function outcome(views: SessionView[], hub: StatusReport['hub'] = hubRunning, notes: string[] = []): StatusOutcome {
    const list = views.map((v) => ({ key: v.key, agent: v.record.agent, id: v.record.id, state: v.shown, since: v.record.since, project: v.record.cwd.split('/').pop() ?? '', seen: v.seen, ...(v.record.title !== undefined ? { title: v.record.title } : {}), ...(v.record.waitingFor !== undefined ? { waitingFor: v.record.waitingFor } : {}) }));
    return { report: { v: 1, hub, sessions: { counts: countSessions(views), list } }, source: 'hub', notes, problem: false };
  }

  it('prints the hub line and one row per session', () => {
    const lines = formatStatus(
      outcome([view('a', 'needs-permission', { waitingFor: 'permission to run Bash: npm test' }), view('b', 'working', { title: 'Refactor auth', cwd: '/w/web', agent: 'codex' })]),
      { now: NOW, glyphs: 1 },
    );
    expect(lines).toEqual([
      'Hub       running · pid 4242 · 0.3.0 · ghostty · playing snake',
      'Sessions  2: 1 needs you · 1 working',
      '  ▲ needs permission api-server  claude   1m  permission to run Bash: npm test',
      '  ● working          web         codex    1m  Refactor auth',
    ]);
  });

  it('falls back to ASCII and says when nothing runs', () => {
    expect(formatStatus(outcome([view('a', 'idle')], { running: false }), { now: NOW, glyphs: 0 })).toEqual(['Hub       not running (`sudocade` opens it)', 'Sessions  1: 1 idle', '  o idle             api-server  claude   1m']);
    expect(formatStatus(outcome([], { running: false }, ['The hub is not answering.']), { now: NOW, glyphs: 0 })).toEqual(['Hub       not running (`sudocade` opens it)', 'Sessions  none', 'The hub is not answering.']);
  });

  it('never prints control characters from untrusted titles', () => {
    const lines = formatStatus(outcome([view('a', 'done', { title: 'evil\u001b[2J\u001b]0;pwned\u0007\nsecond line\u202e' })]), { now: NOW, glyphs: 1 });
    for (const l of lines) expect(l).not.toMatch(/[\u0000-\u001f\u007f\u202e]/);
    expect(lines).toHaveLength(3);
  });

  it('formats ages, counts and the locale check', () => {
    expect([formatAge(-5), formatAge(4_000), formatAge(125_000), formatAge(3 * 3_600_000), formatAge(50 * 3_600_000)]).toEqual(['0s', '4s', '2m', '3h', '2d']);
    expect(countsLine(countSessions([{ shown: 'needs-input' }, { shown: 'needs-permission' }, { shown: 'error' }, { shown: 'done' }]))).toBe('2 need you · 1 error · 1 done');
    expect(wantsUnicode({ LANG: 'en_US.UTF-8' }, 'darwin')).toBe(true);
    expect(wantsUnicode({ LC_ALL: 'C' }, 'linux')).toBe(false);
    expect(wantsUnicode({ WT_SESSION: 'x' }, 'win32')).toBe(true);
  });
});
