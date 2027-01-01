import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { runMain, type CliOut } from './cli.js';
import { ptySupported } from './paths.js';
import { formatRunSummary, runScenario, safeName } from './run.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/probe-app.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'sudocade-run-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const ENTER = JSON.stringify('\x1b[?1049h\x1b[?25l\x1b[?2026h\x1b[3;1HHELLO\x1b[?2026l');

describe('safeName', () => {
  it('keeps names file-system safe', () => {
    expect(safeName('play cloud-hopper --seed 1')).toBe('play-cloud-hopper---seed-1');
    expect(safeName('../../etc')).toBe('etc');
    expect(safeName('')).toBe('run');
  });
});

describe.skipIf(!ptySupported())('runScenario', () => {
  it('runs keys, keeps text, HTML and the recording, and checks restore', async () => {
    const log = join(dir, 'fixture.ndjson');
    const r = await runScenario({
      argv: [process.execPath, FIXTURE],
      cols: 30,
      rows: 5,
      keys: 'key a; wait 50ms',
      outDir: join(dir, 'out'),
      name: 'probe',
      env: { FIXTURE_OUT: log, FIXTURE_WRITE: ENTER },
      png: false,
      settle: 'idle 100ms max 2s',
    });
    expect(r.status).toBe(0);
    expect(r.at).toBe('mark:final');
    expect(r.screen.lines.slice(0, 3)).toEqual(['READY', 'chunks: 1  size: 30x5', 'HELLO']);
    expect(readFileSync(r.textPath, 'utf8')).toContain('chunks: 1');
    expect(readFileSync(r.htmlPath, 'utf8')).toContain('harness-size');
    expect(r.pngPath).toBeUndefined();
    expect(r.restore.ok).toBe(true);
    expect(r.stats.exit).toEqual({ code: 0, signal: null });
    expect(r.stats.cpu?.totalS).toBeGreaterThan(0);
    expect(r.stats.frames).toBe(1);
    // Isolation: a throwaway home (Sudocade and classic) that is gone afterwards, and no desktop windows.
    // CLAUDE_GAME_NO_LAUNCH is no longer set: nothing has read it since src/core/launcher.ts went.
    const env = (JSON.parse(readFileSync(log, 'utf8').split('\n')[0]!) as { env: Record<string, string | null> }).env;
    expect(env['SUDOCADE_NO_WINDOWS']).toBe('1');
    expect(env['CLAUDE_GAME_NO_LAUNCH']).toBeNull();
    expect(env['SUDOCADE_HOME']).toMatch(/sudocade-harness-home-/);
    expect(env['CLAUDE_GAME_HOME']).toBe(env['SUDOCADE_HOME']);
    expect(existsSync(env['SUDOCADE_HOME']!)).toBe(false);
    const summary = formatRunSummary(r);
    expect(summary).toContain('HELLO');
    expect(summary).toMatch(/restore +ok/);
  });

  it('makes a PNG through Chrome and reports a missing one', async () => {
    const chrome = join(dir, 'chrome');
    writeFileSync(chrome, '#!/bin/sh\nfor a in "$@"; do case "$a" in --screenshot=*) printf PNG > "${a#--screenshot=}";; esac; done\n');
    chmodSync(chrome, 0o755);
    vi.stubEnv('CHROME', chrome);
    const base = { argv: [process.execPath, FIXTURE], cols: 20, rows: 3, outDir: join(dir, 'png'), settle: 'idle 50ms max 1s' } as const;
    const ok = await runScenario({ ...base, name: 'with-chrome' });
    expect(ok.pngPath).toBe(join(dir, 'png', 'with-chrome.png'));
    vi.stubEnv('CHROME', join(dir, 'missing'));
    const missing = await runScenario({ ...base, name: 'without-chrome' });
    expect(missing.pngPath).toBeUndefined();
    expect(missing.pngError).toMatch(/no Chrome/);
  });

  it('fails a run that writes any escape byte to a dumb terminal (status 5), unless escapes are allowed', async () => {
    const base = { cols: 20, rows: 3, outDir: join(dir, 'dumb'), png: false, settle: 'idle 300ms max 3s', end: 'wait' } as const;
    // The fixture positions its text with CSI H: garbage on a Tier D terminal.
    const fancy = await runScenario({ ...base, argv: [process.execPath, FIXTURE], profile: 'dumb', name: 'fancy', end: 'term' });
    expect(fancy.status).toBe(5);
    expect(fancy.violations.map((v) => v.what)).toContain('escape');
    expect(fancy.hostErrors).toMatch(/ESC byte/);
    expect(formatRunSummary(fancy)).toMatch(/violation +ESCAPE/);
    const allowed = await runScenario({ ...base, argv: [process.execPath, FIXTURE], profile: 'dumb', name: 'allowed', end: 'term', escapes: 'allow' });
    expect(allowed.status).toBe(0);
    expect(allowed.violations.filter((v) => v.what === 'escape')).toEqual([]);
    // Plain lines are what a dumb terminal can show.
    const plain = await runScenario({ ...base, argv: ['/bin/sh', '-c', 'echo "plain line"'], profile: 'dumb', name: 'plain' });
    expect(plain.status).toBe(0);
    expect(plain.violations).toEqual([]);
    expect(plain.screen.contains('plain line')).toBe(true);
    // Any profile can forbid escapes.
    const forced = await runScenario({ ...base, argv: ['/bin/sh', '-c', 'printf "\\033[1mbold\\033[0m\\n"'], profile: 'ghostty', name: 'forced', escapes: 'forbid' });
    expect(forced.status).toBe(5);
  });

  it('reports a failed waitfor with status 3 and still captures the screen', async () => {
    const r = await runScenario({
      argv: [process.execPath, FIXTURE],
      cols: 20,
      rows: 3,
      keys: 'waitfor "GAME OVER" 200ms',
      outDir: join(dir, 'fail'),
      name: 'fail',
      png: false,
    });
    expect(r.status).toBe(3);
    expect(r.hostErrors).toMatch(/GAME OVER/);
    expect(r.screen.contains('READY')).toBe(true);
  });
});

describe.skipIf(!ptySupported())('run.sh', () => {
  it('prints JSON and fails --expect and --check-restore when they do not hold', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: CliOut = { out: (t) => stdout.push(t), err: (t) => stderr.push(t) };
    const status = await runMain(
      ['--cols', '20', '--rows', '3', '--out', join(dir, 'cli'), '--name', 'cli', '--no-png', '--json', '--end', 'kill', '--expect', 'READY', '--expect', 'NOPE', '--check-restore', '--env', `FIXTURE_WRITE=${ENTER}`, '--', process.execPath, FIXTURE],
      io,
    );
    expect(status).toBe(1);
    expect(stderr).toEqual(['expected the screen to show "NOPE"']);
    const json = JSON.parse(stdout[0]!) as { status: number; screen: string[]; restore: { ok: boolean; problems: string[] }; recording: string };
    expect(json.status).toBe(0);
    expect(json.screen[0]).toBe('READY');
    expect(json.restore.ok).toBe(false);
    expect(json.restore.problems[0]).toMatch(/alternate screen/);
    expect(existsSync(json.recording)).toBe(true);
  });

  it('passes the escape flags through and refuses both at once', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: CliOut = { out: (t) => stdout.push(t), err: (t) => stderr.push(t) };
    const common = ['--cols', '20', '--rows', '3', '--out', join(dir, 'cli-esc'), '--no-png', '--json'];
    expect(await runMain([...common, '--name', 'dumb', '--profile', 'dumb', '--', process.execPath, FIXTURE], io)).toBe(5);
    expect(await runMain([...common, '--name', 'dumb-ok', '--profile', 'dumb', '--allow-escapes', '--', process.execPath, FIXTURE], io)).toBe(0);
    expect(await runMain([...common, '--name', 'ghostty-no', '--expect-no-escapes', '--', process.execPath, FIXTURE], io)).toBe(5);
    expect(await runMain([...common, '--expect-no-escapes', '--allow-escapes', '--', process.execPath, FIXTURE], io)).toBe(2);
    expect(stderr.at(-1)).toMatch(/exclude each other/);
  });
});
