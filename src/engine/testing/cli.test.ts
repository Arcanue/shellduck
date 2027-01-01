import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { TEARDOWN_SEQUENCE } from '../contracts/terminal.js';
import { RUN_USAGE, runMain, staleDistWarning, screenMain, shotMain, type CliOut } from './cli.js';

const dir = mkdtempSync(join(tmpdir(), 'sudocade-cli-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** Captures what a CLI entry point prints. */
function capture(): CliOut & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (t) => stdout.push(t), err: (t) => stderr.push(t) };
}

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
const RECORDING = join(dir, 'game.ndjson');
writeFileSync(
  RECORDING,
  [
    { type: 'start', v: 1, t: 0, argv: ['node', 'game.js'], profile: 'ghostty', cols: 12, rows: 3, wpx: 120, hpx: 60, fg: 'ffffff', bg: '282c34' },
    { type: 'out', t: 5, b64: b64('\x1b[?1049h\x1b[?25l\x1b[?2026h\x1b[2;2HSCORE 7\x1b[?2026l') },
    { type: 'mark', t: 6, label: 'final' },
    { type: 'out', t: 9, b64: b64(TEARDOWN_SEQUENCE) },
    { type: 'exit', t: 10, code: 0, signal: null, cpu: { user: 0.004, sys: 0.001 }, maxrss: 40_000_000 },
  ]
    .map((e) => JSON.stringify(e))
    .join('\n'),
);

describe('screen.mjs', () => {
  it('prints the screen at a point, framed, with stats and the restore check', async () => {
    const io = capture();
    expect(await screenMain([RECORDING, '--at', 'mark:final', '--box', '--stats', '--restore', '--frames'], io)).toBe(0);
    const text = io.stdout.join('\n');
    expect(text).toContain('│ SCORE 7');
    expect(text).toMatch(/frames\s+1/);
    expect(text).toContain('1 frames (sync)');
    expect(text).toContain('restore: ok');
  });

  it('prints JSON and writes HTML', async () => {
    const io = capture();
    const html = join(dir, 'screen.html');
    expect(await screenMain([RECORDING, '--at', 'frame:-1', '--json', '--html', html], io)).toBe(0);
    const json = JSON.parse(io.stdout[0]!) as { at: string; lines: string[]; buffer: string; cursorVisible: boolean };
    expect(json).toMatchObject({ at: 'frame:-1', buffer: 'alternate', cursorVisible: false });
    expect(json.lines[1]).toBe(' SCORE 7');
    expect(readFileSync(html, 'utf8')).toContain('node game.js · ghostty · frame:-1');
  });

  it('fails cleanly on bad input', async () => {
    const io = capture();
    expect(await screenMain([], io)).toBe(2);
    expect(await screenMain([join(dir, 'missing.ndjson')], io)).toBe(1);
    expect(await screenMain([RECORDING, '--at', 'soon'], io)).toBe(1);
    expect(io.stderr.join('\n')).toMatch(/bad replay point/);
  });
});

describe.skipIf(process.platform === 'win32')('shot.mjs', () => {
  it('keeps the HTML and exits 0 without Chrome', async () => {
    vi.stubEnv('CHROME', join(dir, 'no-such-chrome'));
    const io = capture();
    expect(await shotMain([RECORDING], io)).toBe(0);
    expect(io.stdout).toEqual([join(dir, 'game.html')]);
    expect(io.stderr[0]).toMatch(/no PNG \(no Chrome/);
    expect(readFileSync(join(dir, 'game.html'), 'utf8')).toContain('mark:final');
  });

  it('renders through Chrome when there is one', async () => {
    const chrome = join(dir, 'chrome');
    writeFileSync(chrome, '#!/bin/sh\nfor a in "$@"; do case "$a" in --screenshot=*) printf PNG > "${a#--screenshot=}";; esac; done\n');
    chmodSync(chrome, 0o755);
    vi.stubEnv('CHROME', chrome);
    const io = capture();
    const out = join(dir, 'out.png');
    expect(await shotMain([RECORDING, '-o', out, '--at', 'end'], io)).toBe(0);
    expect(io.stdout).toEqual([out]);
    expect(readFileSync(out, 'utf8')).toBe('PNG');
  });

  it('refuses HTML without a size hint', async () => {
    const page = join(dir, 'plain.html');
    writeFileSync(page, '<p>hi</p>');
    const io = capture();
    expect(await shotMain([page], io)).toBe(1);
    expect(io.stderr[0]).toMatch(/no harness-size hint/);
  });
});

describe('run.sh argument handling', () => {
  it('prints usage', async () => {
    const io = capture();
    expect(await runMain(['--help'], io)).toBe(0);
    expect(io.stdout[0]).toBe(RUN_USAGE);
  });

  it('rejects a missing command, unknown options and profiles', async () => {
    const io = capture();
    expect(await runMain([], io)).toBe(2);
    expect(io.stderr[0]).toMatch(/no command/);
    expect(await runMain(['--bogus'], io)).toBe(2);
    expect(await runMain(['--profile', 'vt52', '--', 'true'], io)).toBe(1);
    expect(io.stderr.at(-1)).toMatch(/unknown profile "vt52"/);
    expect(await runMain(['--end', 'later', '--', 'true'], io)).toBe(1);
    expect(existsSync(join(dir, 'true.ndjson'))).toBe(false);
  });
});

describe('staleDistWarning', () => {
  it('warns when dist is older than a source file, and only then', async () => {
    const { mkdirSync, utimesSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'stale-dist-'));
    try {
      mkdirSync(join(root, 'dist'));
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'dist', 'main.js'), '');
      writeFileSync(join(root, 'src', 'a.ts'), '');
      utimesSync(join(root, 'dist', 'main.js'), 1000, 1000);
      utimesSync(join(root, 'src', 'a.ts'), 2000, 2000);
      expect(staleDistWarning(join(root, 'dist'), join(root, 'src'))).toMatch(/older than .*a\.ts.*npm run build/);
      utimesSync(join(root, 'dist', 'main.js'), 3000, 3000);
      expect(staleDistWarning(join(root, 'dist'), join(root, 'src'))).toBeUndefined();
      expect(staleDistWarning(join(root, 'nodist'), join(root, 'src'))).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
