import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFakeRunner } from '../contracts/testing.js';
import {
  compareStart,
  lstartZoneShift,
  createProcessProbe,
  createProcProbe,
  createPsProbe,
  createWindowsProbe,
  checkAgentPid,
  encodePowerShell,
  findAgentProcess,
  isWrapperProcess,
  lookupAgentProcess,
  looksLikeAgent,
  startEpochMs,
  startVerdictFor,
  parseProcStat,
  parsePsOutput,
  parseWindowsProbeOutput,
  ttyFromNr,
  WINDOWS_PROBE_SCRIPT, WINDOWS_FACTS_MS,
} from './liveness.js';
import { fakeProbe } from './testkit.js';

const PS_FIXTURE = readFileSync(join(import.meta.dirname, 'fixtures', 'ps-darwin.txt'), 'utf8');

describe('parsePsOutput', () => {
  it('reads pid, ppid, tty, start and the executable name (the C-locale lstart has spaces)', () => {
    const t = parsePsOutput(PS_FIXTURE);
    expect(t.get(41001)).toEqual({ pid: 41001, ppid: 40990, start: 'Thu Dec 17 09:12:03 2026', tty: '/dev/ttys004', comm: 'claude' });
    // Single-digit days are padded with a space; the start is normalised.
    expect(t.get(41002)?.start).toBe('Fri Dec 4 08:01:59 2026');
    expect(t.get(41500)?.comm).toBe('codex');
    // No controlling tty.
    expect(t.get(41501)?.tty).toBeUndefined();
    // Paths with spaces.
    expect(t.get(42000)?.comm).toBe('Some App');
  });

  it('skips lines it does not understand', () => {
    expect(parsePsOutput('garbage\n\n 12 x y\n').size).toBe(0);
  });

  // SE-13: one validated tty reading for every ps parser; a tty column that is no safe device path
  // never becomes a target the window chain would hand to AppleScript or tmux.
  it('keeps only safe tty paths', () => {
    const line = (tty: string): string => `  501   500 ${tty} Thu Dec 17 09:12:03 2026     /usr/local/bin/claude\n`;
    expect(parsePsOutput(line('ttys004')).get(501)?.tty).toBe('/dev/ttys004');
    expect(parsePsOutput(line('pts/3')).get(501)?.tty).toBe('/dev/pts/3');
    expect(parsePsOutput(line('??')).get(501)?.tty).toBeUndefined();
    expect(parsePsOutput(line('../../etc/passwd')).get(501)?.tty).toBeUndefined();
    expect(parsePsOutput(line('console')).get(501)?.tty).toBeUndefined();
  });
});

describe('createPsProbe', () => {
  it('runs one ps for all pids, in the C locale with a clean environment', async () => {
    const runner = createFakeRunner([{ match: ['ps', '…'], result: { stdout: PS_FIXTURE } }]);
    const probe = createPsProbe(runner, 'darwin');
    const t = await probe.inspect([41001, 41002, 41001]);
    expect(t?.get(41001)?.comm).toBe('claude');
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]!.argv).toEqual(['ps', '-o', 'pid=,ppid=,tty=,lstart=,comm=', '-p', '41001,41002']);
    // TZ pinned to UTC: lstart is wall-clock text (regression: a time-zone change marked every session gone).
    expect(runner.calls[0]!.options).toMatchObject({ cleanEnv: true, env: { LC_ALL: 'C', TZ: 'UTC0' } });
  });

  it('treats exit 1 without stderr as "none alive", and failures as unknown', async () => {
    const none = createPsProbe(createFakeRunner([{ match: ['ps', '…'], result: { code: 1 } }]), 'darwin');
    expect((await none.inspect([123]))?.size).toBe(0);
    const bad = createPsProbe(createFakeRunner([{ match: ['ps', '…'], result: { code: 1, stderr: 'ps: illegal option' } }]), 'darwin');
    expect(await bad.inspect([123])).toBeUndefined();
    const timeout = createPsProbe(createFakeRunner([{ match: ['ps', '…'], result: { code: null, timedOut: true } }]), 'darwin');
    expect(await timeout.inspect([123])).toBeUndefined();
    expect(await createPsProbe(createFakeRunner([]), 'darwin').inspect([123])).toBeUndefined();
  });

  it('never asks about impossible pids (one bad pid would fail the whole call)', async () => {
    const runner = createFakeRunner([{ match: ['ps', '…'], result: { stdout: '' } }]);
    const t = await createPsProbe(runner, 'darwin').inspect([999_999, -1, 0, 1.5]);
    expect(t?.size).toBe(0);
    expect(runner.calls).toHaveLength(0);
  });
});

describe('/proc probe', () => {
  const stat = (pid: number, comm: string, ppid: number, ttyNr: number, start: number): string =>
    `${pid} (${comm}) S ${ppid} ${pid} ${pid} ${ttyNr} -1 4194560 100 0 0 0 1 2 0 0 20 0 5 0 ${start} 123456 789 18446744073709551615`;

  it('parses ppid, tty and start ticks, even with spaces and parentheses in comm', () => {
    const info = parseProcStat(300, stat(300, 'my (weird) name', 299, 34819, 987654));
    expect(info).toEqual({ pid: 300, ppid: 299, start: '987654', comm: 'my (weird) name', tty: '/dev/pts/3' });
    expect(parseProcStat(1, 'nonsense')).toBeUndefined();
  });

  it('maps tty numbers to device paths', () => {
    expect(ttyFromNr(34816)).toBe('/dev/pts/0');
    expect(ttyFromNr(34816 + 12)).toBe('/dev/pts/12');
    expect(ttyFromNr((4 << 8) | 2)).toBe('/dev/tty2');
    expect(ttyFromNr(0)).toBeUndefined();
  });

  it('answers alive, dead and "exists but not ours"', async () => {
    const files: Record<string, string | 'missing' | 'denied'> = { '/proc/10/stat': stat(10, 'codex', 9, 34817, 555), '/proc/11/stat': 'denied' };
    const probe = createProcProbe(async (p) => files[p] ?? 'missing');
    const t = await probe.inspect([10, 11, 12]);
    expect(t?.get(10)).toMatchObject({ comm: 'codex', start: '555', tty: '/dev/pts/1' });
    expect(t?.get(11)).toEqual({ pid: 11 });
    expect(t?.has(12)).toBe(false);
  });
});

describe('Windows probe', () => {
  it('runs a constant encoded script and passes the pids in the environment', async () => {
    const runner = createFakeRunner([{ match: ['powershell.exe', '…'], result: { stdout: '501\t4\t2026-12-19T06:07:49.0000000Z\tcodex.exe\r\n' } }], { platform: 'win32' });
    const t = await createWindowsProbe(runner).inspect([501, 502]);
    expect(t?.get(501)).toEqual({ pid: 501, ppid: 4, start: '2026-12-19T06:07:49.0000000Z', comm: 'codex.exe' });
    const call = runner.calls[0]!;
    expect(call.argv).toContain('-EncodedCommand');
    expect(call.argv.at(-1)).toBe(encodePowerShell(WINDOWS_PROBE_SCRIPT));
    expect(call.options).toMatchObject({ cleanEnv: true, env: { SUDOCADE_ARG_PIDS: '501,502' } });
    // The script never splices a value into itself.
    expect(WINDOWS_PROBE_SCRIPT).toContain('$env:SUDOCADE_ARG_PIDS');
  });

  it('asks PowerShell again only for a new pid or after a while, and sees an exit at once', async () => {
    const line = (pid: number) => `${pid}\t4\t2026-12-19T06:07:49.0000000Z\tcodex.exe\r\n`;
    const runner = createFakeRunner([{ match: ['powershell.exe', '…'], result: { stdout: line(501) + line(502) + line(503) } }], { platform: 'win32' });
    const dead = new Set<number>();
    let now = 0;
    const probe = createWindowsProbe(runner, 4_000, (pid) => !dead.has(pid), () => now);
    const pids = async (...ask: number[]) => [...(await probe.inspect(ask))!.keys()].filter((p) => ask.includes(p));
    expect(await pids(501, 502)).toEqual([501, 502]);
    now = 3_000;
    dead.add(502);
    expect(await pids(501, 502)).toEqual([501]);
    expect(runner.calls).toHaveLength(1);
    await pids(501, 503);
    expect(runner.calls).toHaveLength(2);
    now = 3_000 + WINDOWS_FACTS_MS;
    await pids(501);
    expect(runner.calls).toHaveLength(3);
  });

  it('parses defensively', () => {
    expect(parseWindowsProbeOutput('x\ty\n\n7\t\t\t\n').get(7)).toEqual({ pid: 7 });
  });
});

describe('createProcessProbe', () => {
  it('picks the platform probe', () => {
    const runner = createFakeRunner();
    expect(createProcessProbe('linux', runner).kind).toBe('proc');
    expect(createProcessProbe('darwin', runner).kind).toBe('ps');
    expect(createProcessProbe('freebsd', runner).kind).toBe('ps');
    expect(createProcessProbe('win32', runner).kind).toBe('windows');
    expect(createProcessProbe('haiku', runner).kind).toBe('none');
  });
});

describe('compareStart', () => {
  it('compares only like with like', () => {
    expect(compareStart('Thu Dec 17 09:12:03 2026', 'Thu Dec 17  09:12:03 2026')).toBe('same');
    expect(compareStart('Thu Dec 17 09:12:03 2026', 'Fri Dec 18 10:00:00 2026')).toBe('different');
    expect(compareStart('12345', '12346')).toBe('different');
    expect(compareStart('12345', 'Thu Dec 17 09:12:03 2026')).toBe('unknown');
    expect(compareStart('yesterday', 'today')).toBe('unknown');
  });

  // Regression: lstart text from before the UTC pin (or from a ps in another zone) must not read as a reused pid.
  it('treats lstart texts a whole number of quarter hours apart as one instant in two time zones', () => {
    // One process: Asia/Kolkata, Asia/Tokyo and UTC renderings.
    const kolkata = 'Sat Dec 19 23:13:56 2026';
    const tokyo = 'Sun Dec 20 02:43:56 2026';
    const utc = 'Sat Dec 19 17:43:56 2026';
    expect(compareStart(kolkata, utc)).toBe('unknown');
    expect(compareStart(tokyo, utc)).toBe('unknown');
    expect(compareStart(kolkata, tokyo)).toBe('unknown');
    expect(lstartZoneShift(kolkata, utc)).toBe(true);
    // UTC−12 to UTC+14 is the widest gap.
    expect(lstartZoneShift('Sat Dec 19 00:00:00 2026', 'Sun Dec 20 02:00:00 2026')).toBe(true);
    expect(lstartZoneShift('Sat Dec 19 00:00:00 2026', 'Sun Dec 20 02:15:00 2026')).toBe(false);
    // Anything else is a different process.
    expect(compareStart(utc, 'Sat Dec 19 17:43:57 2026')).toBe('different');
    expect(compareStart(utc, 'Sat Dec 19 18:00:00 2026')).toBe('different');
    expect(compareStart(utc, 'Mon Dec 21 17:43:56 2026')).toBe('different');
    expect(lstartZoneShift(utc, utc)).toBe(false);
    expect(lstartZoneShift(utc, '12345')).toBe(false);
  });
});

describe('findAgentProcess', () => {
  const table = [
    { pid: 500, ppid: 400, comm: 'sh' },
    { pid: 400, ppid: 300, comm: '/opt/codex/bin/codex', start: 'Sat Dec 19 06:07:49 2026' },
    { pid: 300, ppid: 1, comm: 'zsh' },
    { pid: 600, ppid: 300, comm: 'node' },
    { pid: 700, ppid: 300, comm: 'bash' },
  ];

  it('walks up from the hook to the agent', async () => {
    expect((await findAgentProcess(fakeProbe(table), 'codex', 500))?.pid).toBe(400);
    expect((await findAgentProcess(fakeProbe(table), 'codex', 400))?.pid).toBe(400);
  });

  it('accepts a JS runtime only as the starting process, never a shell', async () => {
    expect((await findAgentProcess(fakeProbe(table), 'claude', 600))?.pid).toBe(600);
    expect(await findAgentProcess(fakeProbe(table), 'claude', 700)).toBeUndefined();
  });

  it('gives up on a dead start or a failing probe', async () => {
    expect(await findAgentProcess(fakeProbe(table), 'codex', 999)).toBeUndefined();
    const broken = fakeProbe(table);
    broken.broken = true;
    expect(await findAgentProcess(broken, 'codex', 500)).toBeUndefined();
  });
});

// SE-01 (DEC-6): Codex on Windows runs hooks through cmd.exe, so the hook's parent is a short-lived
// wrapper whose pid is soon reused. The hub never adopts a shell or console host, never a process that
// started after the hook ran, and on Windows never a runtime found under the hook's parent pid.
describe('agent lookup on Windows-style process trees', () => {
  // 2026-12-19T06:00:00Z is when the session's events ran.
  const EVENT_AT = Date.UTC(2026, 11, 19, 6, 0, 0);
  const win = [
    { pid: 7000, ppid: 6000, comm: 'cmd.exe', start: '2026-12-19T05:59:59.0000000Z' },
    { pid: 6000, ppid: 5000, comm: 'codex.exe', start: '2026-12-19T05:30:00.0000000Z' },
    { pid: 5000, ppid: 4, comm: 'node.exe', start: '2026-12-19T05:29:59.0000000Z' },
    { pid: 8000, ppid: 4, comm: 'node.exe', start: '2026-12-19T07:00:00.0000000Z' },
    { pid: 8100, ppid: 4, comm: 'powershell.exe', start: '2026-12-19T05:00:00.0000000Z' },
    { pid: 8200, ppid: 4, comm: 'notepad.exe', start: '2026-12-19T05:00:00.0000000Z' },
  ];

  it('walks up from a live cmd.exe to codex.exe, never adopting the wrapper', async () => {
    const r = await lookupAgentProcess(fakeProbe(win), 'codex', 7000, { seenAt: EVENT_AT, runtimeFallback: false });
    expect(r).toMatchObject({ kind: 'found', info: { pid: 6000 } });
    expect(isWrapperProcess('cmd.exe')).toBe(true);
    expect(isWrapperProcess('C:\\Windows\\System32\\conhost.exe')).toBe(true);
    for (const shell of ['sh', 'bash', 'zsh', 'fish', 'pwsh.exe', 'powershell.exe']) expect(looksLikeAgent('codex', shell), shell).toBe(false);
  });

  it('adopts nothing when the cmd.exe parent is gone', async () => {
    const probe = fakeProbe(win.filter((p) => p.pid !== 7000));
    expect(await lookupAgentProcess(probe, 'codex', 7000, { seenAt: EVENT_AT, runtimeFallback: false })).toMatchObject({ kind: 'none' });
    expect(probe.calls).toEqual([[7000]]);
  });

  it('does not adopt a reused pid: a process that started after the hook ran, or a runtime where the parent was cmd.exe', async () => {
    // pid 8000 now runs an unrelated node.exe that started an hour after the event.
    expect(await lookupAgentProcess(fakeProbe(win), 'codex', 8000, { seenAt: EVENT_AT })).toMatchObject({ kind: 'none', why: expect.stringContaining('reused') });
    // A node.exe that was alive at the time is still no agent under a Windows hook parent.
    expect(await lookupAgentProcess(fakeProbe(win), 'codex', 5000, { seenAt: EVENT_AT, runtimeFallback: false })).toMatchObject({ kind: 'none' });
    // On POSIX the hook's direct parent may be the npm-installed agent itself.
    expect(await lookupAgentProcess(fakeProbe(win), 'codex', 5000, { seenAt: EVENT_AT })).toMatchObject({ kind: 'found', info: { pid: 5000 } });
  });

  it('checks a writer-named agent pid by name and start time', async () => {
    const probe = fakeProbe(win);
    expect(await checkAgentPid(probe, 'codex', 6000, EVENT_AT)).toMatchObject({ kind: 'found', info: { pid: 6000 } });
    expect(await checkAgentPid(probe, 'codex', 5000, EVENT_AT)).toMatchObject({ kind: 'found', info: { pid: 5000 } });
    expect(await checkAgentPid(probe, 'codex', 7000, EVENT_AT)).toMatchObject({ kind: 'none' });
    expect(await checkAgentPid(probe, 'codex', 8100, EVENT_AT)).toMatchObject({ kind: 'none' });
    expect(await checkAgentPid(probe, 'codex', 8200, EVENT_AT)).toMatchObject({ kind: 'none' });
    expect(await checkAgentPid(probe, 'codex', 8000, EVENT_AT)).toMatchObject({ kind: 'none', why: expect.stringContaining('reused') });
    expect(await checkAgentPid(probe, 'codex', 9999, EVENT_AT)).toMatchObject({ kind: 'none' });
    probe.broken = true;
    expect(await checkAgentPid(probe, 'codex', 6000, EVENT_AT)).toEqual({ kind: 'unknown' });
  });

  it('tells an unanswered probe from a conclusive miss', async () => {
    const broken = fakeProbe(win);
    broken.broken = true;
    expect(await lookupAgentProcess(broken, 'codex', 7000)).toEqual({ kind: 'unknown' });
  });

  it('reads start times as epoch ms where the format says when', () => {
    expect(startEpochMs('Sat Dec 19 06:07:49 2026')).toBe(Date.UTC(2026, 11, 19, 6, 7, 49));
    expect(startEpochMs('2026-12-19T05:30:00.0000000Z')).toBe(Date.UTC(2026, 11, 19, 5, 30, 0));
    expect(startEpochMs('123456')).toBeUndefined();
    expect(startEpochMs(undefined)).toBeUndefined();
  });
});

// SE-12: two lstart texts a whole number of quarter hours apart may be one instant in two time zones,
// or a reused pid whose new process started exactly that much later: the name decides then.
describe('startVerdictFor', () => {
  const recorded = 'Sat Dec 19 06:07:49 2026';
  const quarterLater = 'Sat Dec 19 06:22:49 2026';
  it('treats a zone-shifted start as the same agent only while the process is still named like it', () => {
    expect(startVerdictFor('codex', [recorded], { start: quarterLater, comm: 'codex' })).toBe('unknown');
    expect(startVerdictFor('codex', [recorded], { start: quarterLater, comm: '/usr/bin/node' })).toBe('unknown');
    expect(startVerdictFor('codex', [recorded], { start: quarterLater, comm: 'zsh' })).toBe('different');
    expect(startVerdictFor('codex', [recorded], { start: quarterLater, comm: 'Safari' })).toBe('different');
    // No name to go by: cannot tell.
    expect(startVerdictFor('codex', [recorded], { start: quarterLater })).toBe('unknown');
    expect(startVerdictFor('codex', [recorded], { start: recorded, comm: 'zsh' })).toBe('same');
    expect(startVerdictFor('codex', [recorded], { start: 'Sat Dec 19 06:07:50 2026', comm: 'codex' })).toBe('different');
    expect(startVerdictFor('codex', [undefined], { start: recorded, comm: 'codex' })).toBe('unknown');
  });
});
