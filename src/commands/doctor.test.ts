import { describe, expect, it } from 'vitest';
import * as report from '../engine/app/doctor.js';
import type { AnyGameModule, BenchReport, CellFrameStats, SudocadeTerminalSession, PlayGameOptions, PlayHandle, PlayOutcome, TermIO } from '../engine/index.js';
import { BENCH_DURATION_MS, BENCH_FPS, createBenchMeter, headlessBenchCaps, processCpu } from '../engine/index.js';
import { NO_FACTS } from '../engine/term/index.js';
import { chmod, mkdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { ensureHome } from '../hub/home/index.js';
import { startHubServer, type HubServer } from '../hub/ipc/index.js';
import { fakeHandler, makeTempHome, type TempHome } from '../hub/ipc/testing/helpers.js';
import { BENCH_GAME_ID, collectHubDoctor, formatHubDoctor, liveBench, runDoctor, type DoctorDeps, type HubDoctorReport } from './doctor.js';

const caps = headlessBenchCaps('darwin');
const GAME = { meta: { id: 'cloud-hopper' } } as unknown as AnyGameModule;

const BENCH: BenchReport = {
  kind: 'headless',
  game: 'cloud-hopper',
  size: { width: 120, height: 40 },
  durationMs: 5000,
  warmupMs: 2000,
  targetFps: 30,
  frames: 150,
  skipped: 0,
  fps: 30,
  encodeMs: { mean: 0.3, p95: 0.6, max: 1 },
  bytesPerFrame: { mean: 20000, max: 90000 },
  bytesPerSecond: 600000,
  cpuPercent: 8,
  cpuUserMs: 380,
  cpuSystemMs: 20,
};

function harness(options: { tty: boolean; live?: BenchReport | { error: string } }) {
  const out: string[] = [];
  const err: string[] = [];
  const log: string[] = [];
  let restored = 0;
  const openOptions: unknown[] = [];
  const session = {
    caps: { ...caps, probe: { ...caps.probe, source: 'probe' as const, answered: true, durationMs: 12.5 } },
    profile: undefined,
    facts: NO_FACTS,
    size: { width: 120, height: 40 },
    repaint: 'diff' as const,
    restore: () => void (restored++, log.push('restore')),
    settle: async () => void log.push('settle'),
    closed: Promise.resolve(),
  } as unknown as SudocadeTerminalSession;
  const deps: DoctorDeps = {
    version: '9.9.9',
    termIO: () => ({ isTTY: options.tty }) as TermIO,
    openTerminal: async (_io, opts) => (openOptions.push(opts), log.push('probe'), session),
    capsFromEnvironment: () => (log.push('env'), caps),
    loadGame: async (id) => (log.push(`load ${id}`), GAME),
    play: async () => ({ exitCode: 0 }),
    headlessBench: async () => (log.push('headless'), BENCH),
    liveBench: async () => (log.push('live'), options.live ?? { ...BENCH, kind: 'live' }),
    report,
  };
  return { deps, out, err, log, openOptions, restored: () => restored, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

describe('runDoctor', () => {
  it('probes the terminal, restores it and prints the report', async () => {
    const h = harness({ tty: true });
    expect(await runDoctor({ json: false, bench: false }, h.io, '9.9.9', h.deps)).toBe(0);
    // A fresh probe (never the cache: doctor is how a stale entry gets fixed), and the replies in
    // flight are awaited before restoring, so none can leak into the shell.
    expect(h.openOptions).toEqual([{ useCache: false }]);
    expect(h.log).toEqual(['probe', 'settle', 'restore']);
    expect(h.restored()).toBe(1);
    const text = h.out.join('\n');
    expect(text).toContain('Sudocade 9.9.9 doctor');
    expect(text).toContain('12.5 ms');
    expect(text).toContain('120x40 cells');
  });

  it('prints JSON that parses, with the live bench', async () => {
    const h = harness({ tty: true });
    expect(await runDoctor({ json: true, bench: true }, h.io, '9.9.9', h.deps)).toBe(0);
    expect(h.log).toEqual(['probe', 'settle', 'restore', `load ${BENCH_GAME_ID}`, 'live']);
    const parsed = JSON.parse(h.out.join('\n'));
    expect(parsed.version).toBe(report.DOCTOR_REPORT_VERSION);
    expect(parsed.tier).toBe(caps.tier);
    expect(parsed.bench.kind).toBe('live');
    expect(parsed.bench.cpuPercent).toBe(8);
  });

  it('estimates from the environment and benches headless off a terminal', async () => {
    const h = harness({ tty: false });
    expect(await runDoctor({ json: true, bench: true }, h.io, '9.9.9', h.deps)).toBe(0);
    expect(h.log).toEqual(['env', `load ${BENCH_GAME_ID}`, 'headless']);
    expect(JSON.parse(h.out.join('\n')).bench.kind).toBe('headless');
  });

  it('reports an interrupted bench and exits 1', async () => {
    const h = harness({ tty: true, live: { error: 'interrupted by SIGINT' } });
    expect(await runDoctor({ json: false, bench: true }, h.io, '9.9.9', h.deps)).toBe(1);
    expect(h.err).toEqual(['Benchmark did not finish: interrupted by SIGINT']);
    const j = harness({ tty: true, live: { error: 'x' } });
    await runDoctor({ json: true, bench: true }, j.io, '9.9.9', j.deps);
    expect(JSON.parse(j.out.join('\n')).benchError).toBe('x');
  });

  it('rejects unknown topics with exit code 2', async () => {
    const h = harness({ tty: true });
    expect(await runDoctor({ json: false, bench: false, topic: 'video' }, h.io, '9.9.9', h.deps)).toBe(2);
    expect(h.log).toEqual([]);
    const j = harness({ tty: true });
    expect(await runDoctor({ json: true, bench: false, topic: 'video' }, j.io, '9.9.9', j.deps)).toBe(2);
    expect(JSON.parse(j.out[0]!).ok).toBe(false);
    expect(await runDoctor({ json: false, bench: false, topic: 'terminal' }, j.io, '9.9.9', j.deps)).toBe(0);
  });
});

describe('liveBench', () => {
  const engine = { createBenchMeter, processCpu, BENCH_DURATION_MS, BENCH_FPS, BENCH_WARMUP_MS: 0 };
  const stats = (bytes: number): CellFrameStats => ({ frameId: 1, bytes, cellsChanged: 1, encodeMs: 0.5, fullRepaint: false, skipped: false, fenced: true, overBudget: false, skipReason: undefined });

  it('plays in attract mode at the bench rate and measures the frames', async () => {
    let seen: PlayGameOptions | undefined;
    let t = 0;
    const play = async (o: PlayGameOptions): Promise<PlayOutcome> => {
      seen = o;
      const handle = {
        term: { size: { width: 80, height: 24 } },
        session: { loopStats: { skippedRenders: 2 } },
        presenter: { fenceStats: { meanMs: 3, maxMs: 7 } },
      } as unknown as PlayHandle;
      o.onStart?.(handle);
      for (let i = 0; i < 10; i++) o.onFrame?.(stats(1000 * (i + 1)));
      t = 1000;
      return { exitCode: 0, end: { reason: 'stopped', frame: 300 } };
    };
    const r = await liveBench(GAME, { isTTY: true } as TermIO, play, engine, () => t);
    expect(seen).toMatchObject({ attract: true, fps: BENCH_FPS, durationMs: BENCH_DURATION_MS });
    if ('error' in r) throw new Error(r.error);
    expect(r).toMatchObject({ kind: 'live', size: { width: 80, height: 24 }, frames: 10, skipped: 2, fenceLatencyMs: { mean: 3, max: 7 } });
    expect(r.bytesPerFrame.mean).toBe(5500);
  });

  it('turns a run that did not reach its deadline into an error', async () => {
    const quit = async (o: PlayGameOptions): Promise<PlayOutcome> => {
      o.onStart?.({ term: { size: { width: 1, height: 1 } }, session: { loopStats: { skippedRenders: 0 } }, presenter: {} } as unknown as PlayHandle);
      return { exitCode: 0, end: { reason: 'quit', frame: 1 } };
    };
    expect(await liveBench(GAME, { isTTY: true } as TermIO, quit, engine)).toEqual({ error: 'the benchmark was interrupted' });
    const refused = async (): Promise<PlayOutcome> => ({ exitCode: 1, refused: 'tier', message: 'needs tier C' });
    expect(await liveBench(GAME, { isTTY: true } as TermIO, refused, engine)).toEqual({ error: 'needs tier C' });
    const signalled = async (o: PlayGameOptions): Promise<PlayOutcome> => {
      o.onStart?.({ term: { size: { width: 1, height: 1 } }, session: { loopStats: { skippedRenders: 0 } }, presenter: {} } as unknown as PlayHandle);
      return { exitCode: 130, signal: 'SIGINT', end: { reason: 'stopped', frame: 1 } };
    };
    expect(await liveBench(GAME, { isTTY: true } as TermIO, signalled, engine)).toEqual({ error: 'interrupted by SIGINT' });
  });
});

// RT-03: every hub error says "run `sudocade doctor`", and doctor had nothing about the hub.
const posix = process.platform !== 'win32';
let tempHome: TempHome | undefined;
const hubs: HubServer[] = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((s) => s.close()));
  await tempHome?.cleanup();
  tempHome = undefined;
});

const hubDeps = (h: TempHome) => ({ env: { SUDOCADE_HOME: h.dir }, platform: process.platform, version: '0.3.0', homedir: h.dir, ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}), connectTimeoutMs: 300 });

describe('the Hub section', () => {
  it('reports a home with no hub', async () => {
    const h = (tempHome = await makeTempHome('sudocade-doctor-'));
    const r = await collectHubDoctor(hubDeps(h));
    expect(r).toMatchObject({ home: { path: h.dir, source: 'env' }, endpoint: h.paths.endpoint.path, state: 'absent', hubInfo: { present: false }, launcher: { path: h.paths.launcher, present: false }, log: { path: h.paths.hubLog, present: false, lastLines: [] } });
    const text = formatHubDoctor(r).join('\n');
    expect(text).toMatch(/State\s+no hub running/);
    expect(text).toMatch(/hub\.json\s+none/);
    expect(text).toContain('missing: `sudocade open` writes it');
  });

  it.skipIf(!posix)('reports a running hub (hello), hub.json with a live pid, and the last log lines redacted', async () => {
    const h = (tempHome = await makeTempHome('sudocade-doctor-'));
    await ensureHome(h.paths, h.owner);
    const started = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.1', handler: fakeHandler('0.3.1'), ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });
    if (started.kind !== 'started') throw new Error(started.kind);
    hubs.push(started.server);
    await mkdir(h.paths.log, { recursive: true });
    const lines = Array.from({ length: 12 }, (_, i) => `2026-12-20T00:00:0${i % 10}Z INFO line ${i}`);
    lines.push('2026-12-20T00:00:09Z WARN fetch https://u:hunter2@x/y?api_key=K1 failed token=abcdef');
    await writeFile(h.paths.hubLog, `${lines.join('\n')}\n`);
    const r = await collectHubDoctor(hubDeps(h));
    expect(r.state).toBe('answering');
    expect(r.hub).toMatchObject({ version: '0.3.1', pid: process.pid });
    expect(r.hubInfo).toMatchObject({ present: true, pid: process.pid, alive: true });
    expect(r.log.lastLines).toHaveLength(8);
    const last = r.log.lastLines[7]!;
    for (const secret of ['hunter2', 'K1', 'abcdef']) expect(last).not.toContain(secret);
    const json = JSON.stringify(r);
    expect(json).not.toMatch(/[0-9a-f]{64}/);
    expect(formatHubDoctor(r).join('\n')).toMatch(/State\s+answering: hub 0\.3\.1, pid \d+/);
  });

  it.skipIf(!posix)('names a loose or symlinked socket directory with its fix, and changes nothing', async () => {
    const h = (tempHome = await makeTempHome('sudocade-doctor-'));
    await ensureHome(h.paths, h.owner);
    await chmod(h.paths.run, 0o777);
    const loose = await collectHubDoctor(hubDeps(h));
    expect(loose.state).toBe('unchecked');
    const run = loose.dirs.find((d) => d.path === h.paths.run)!;
    expect(run.ok).toBe(false);
    expect(run.fix).toContain(`chmod 700 '${h.paths.run}'`);
    expect((await stat(h.paths.run)).mode & 0o777).toBe(0o777);
    expect(formatHubDoctor(loose).join('\n')).toMatch(/fix\s+chmod 700/);
    const real = join(h.dir, 'elsewhere');
    await mkdir(real);
    await rm(h.paths.run, { recursive: true });
    await symlink(real, h.paths.run);
    const linked = await collectHubDoctor(hubDeps(h));
    expect(linked.dirs.find((d) => d.path === h.paths.run)!.fix).toMatch(/replace the symbolic link/);
  });

  it('a hub.json whose pid is gone is reported as left over', () => {
    const r: HubDoctorReport = { home: { path: '/h', source: 'default' }, endpoint: '/h/run/hub.sock', state: 'absent', dirs: [], hubInfo: { present: true, pid: 99, version: '0.3.0', alive: false }, launcher: { path: '/h/bin/sudocade-hub', present: true }, log: { path: '/h/log/hub.log', present: true, lastLines: [] } };
    expect(formatHubDoctor(r).join('\n')).toMatch(/pid 99, version 0\.3\.0, not running \(left over/);
  });
});

describe('runDoctor with the Hub section and the VT-input line', () => {
  const HUB: HubDoctorReport = { home: { path: '/h', source: 'default' }, endpoint: '/h/run/hub.sock', state: 'absent', dirs: [], hubInfo: { present: false }, launcher: { path: '/h/bin/sudocade-hub', present: true }, log: { path: '/h/log/hub.log', present: false, lastLines: [] } };

  it('prints the Hub section after the terminal report, and under `hub` in JSON', async () => {
    const h = harness({ tty: true });
    const deps = { ...h.deps, hub: async () => HUB, platform: 'win32', env: {} };
    expect(await runDoctor({ json: false, bench: false }, h.io, '9.9.9', deps)).toBe(0);
    const text = h.out.join('\n');
    expect(text).toMatch(/\nHub\n\s+Home\s+\/h \(default\)/);
    expect(text).toMatch(/VT input\s+no \(classic console/);
    expect(text.indexOf('Hub\n')).toBeLessThan(text.indexOf('Tips'));
    const j = harness({ tty: false });
    await runDoctor({ json: true, bench: false }, j.io, '9.9.9', { ...j.deps, hub: async () => HUB, platform: 'linux', env: {} });
    const parsed = JSON.parse(j.out.join('\n'));
    expect(parsed.hub).toEqual(HUB);
    expect(parsed.vtInput).toEqual({ on: true, source: 'posix' });
  });

  it('starts with what this terminal can do, on macOS', async () => {
    const summary = await import('../hub/windows/doctor.js');
    const h = harness({ tty: true });
    expect(await runDoctor({ json: false, bench: false, topic: 'terminal' }, h.io, '9.9.9', { ...h.deps, summary, platform: 'darwin', env: { TERM_PROGRAM: 'ghostty' } })).toBe(0);
    expect(h.out.slice(0, 3)).toEqual(['Sudocade 9.9.9 doctor', '', 'This terminal: Ghostty']);
    expect(h.out).toContain('Details');
    const j = harness({ tty: true });
    await runDoctor({ json: true, bench: false }, j.io, '9.9.9', { ...j.deps, summary, platform: 'darwin', env: { TERM_PROGRAM: 'Hyper' } });
    expect(JSON.parse(j.out.join('\n')).summary).toMatchObject({ name: 'Hyper', hubWindow: 'elsewhere', jump: 'app' });
  });

  it('`sudocade doctor hub` reports the hub alone (no probe)', async () => {
    const h = harness({ tty: true });
    expect(await runDoctor({ json: false, bench: false, topic: 'hub' }, h.io, '9.9.9', { ...h.deps, hub: async () => HUB })).toBe(0);
    expect(h.log).toEqual([]);
    expect(h.out[0]).toBe('Sudocade 9.9.9 doctor');
    expect(h.out).toContain('Hub');
    const j = harness({ tty: true });
    await runDoctor({ json: true, bench: false, topic: 'hub' }, j.io, '9.9.9', { ...j.deps, hub: async () => HUB });
    expect(JSON.parse(j.out.join('\n')).hub).toEqual(HUB);
  });
});
