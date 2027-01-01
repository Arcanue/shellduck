// What the `sudocade` binary prints, end to end from source (no pty: none of these draw a screen).
// One product name (CL-04): no "claude-game" or "Claude Game" in help, errors or the retired
// commands' messages; the version is package.json's; `<command> --help` exits 0 (CL-05); unknown
// --game ids fail with a pointer to `sudocade list` (CL-06); `sudocade list` prints the hub catalog (CL-03).
//
// Every run gets a temporary HOME / CLAUDE_GAME_HOME / SUDOCADE_HOME and a PATH whose only `claude` is
// a stand-in that prints an empty plugin list (the legacy `status` asks it), so nothing touches the
// real install and no model runs.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { REPO_ROOT } from '../engine/testing/paths.js';
import { HUB_GAMES } from '../games/catalog.js';
import { HELP_TOPICS } from './router.js';

const MAIN = join(REPO_ROOT, 'src', 'main.ts');
const CLI = join(REPO_ROOT, 'src', 'cli.tsx');
const VERSION = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;

const root = mkdtempSync(join(tmpdir(), 'sudocade-cli-output-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const bin = join(root, 'bin');
const ranMarker = join(root, 'claude-ran');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$*" >> '${ranMarker}'\necho '[]'\n`);
chmodSync(join(bin, 'claude'), 0o755);
const home = join(root, 'home');
mkdirSync(home, { recursive: true });

interface Run {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

function run(entry: string, ...args: string[]): Run {
  const r = spawnSync(process.execPath, ['--import', 'tsx', entry, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`,
      HOME: home,
      CLAUDE_GAME_HOME: join(home, '.claude-game'),
      SUDOCADE_HOME: join(home, '.sudocade'),
      SUDOCADE_NO_WINDOWS: '1',
      NO_COLOR: '1',
    },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const sudocade = (...args: string[]) => run(MAIN, ...args);

/** No old product name anywhere in what a command printed. */
function expectOneName(r: Run, what: string): void {
  expect(`${r.out}\n${r.err}`, what).not.toMatch(/claude-game|claude game/i);
}

describe('sudocade output (from source)', () => {
  it('prints the package version', () => {
    for (const r of [sudocade('--version'), run(CLI, '--version')]) {
      expect(r.code).toBe(0);
      expect(r.out.trim()).toBe(VERSION);
    }
  });

  it('prints one Sudocade help, from both entry points, with a short legacy section', () => {
    const top = sudocade('--help');
    expect(top.code).toBe(0);
    expectOneName(top, 'sudocade --help');
    expect(top.out).toContain(`Sudocade ${VERSION}`);
    expect(top.out).toContain('Legacy (the 0.2 install');
    expect(top.out).toContain('sudocade list');
    // One help, not the engine help followed by the legacy one.
    expect(top.out.match(/Sudocade \d/g)).toHaveLength(1);
    expect(top.out).not.toContain('F2: sessions sidebar');
    const legacy = run(CLI, 'help');
    expect(legacy.code).toBe(0);
    expect(legacy.out).toBe(top.out);
  });

  it('prints usage with exit 0 for `<command> --help` (CL-05)', () => {
    for (const topic of HELP_TOPICS) {
      for (const flag of ['--help', '-h']) {
        const r = sudocade(topic, flag);
        expect(r.code, `${topic} ${flag}: ${r.err}`).toBe(0);
        expect(r.out, `${topic} ${flag}`).toMatch(new RegExp(`^Usage: sudocade ${topic}\\b`));
        expectOneName(r, `${topic} ${flag}`);
      }
    }
  }, 120_000);

  // Regression (CR-20): `sudocade settings --help` answered 'Unknown option --help', `sudocade config
  // --help` 'Unknown key "--help"', `sudocade chess --help` printed the usage of `sudocade play`, and
  // `sudocade uninstall --help` ran the uninstall.
  it('answers --help for the classic games\' commands and for a game id, and runs none of them', () => {
    const settings = sudocade('settings', '--help');
    expect(settings.code, settings.err).toBe(0);
    expect(settings.out).toMatch(/^Usage: sudocade settings\n/);
    expect(settings.err).toBe('');

    const config = sudocade('config', '--help');
    expect(config.code, config.err).toBe(0);
    expect(config.out).toMatch(/^Usage: sudocade config \[key\] \[value\]\n/);
    expect(config.out).toContain('Keys: terminalCommand, bell, desktopNotify, realClaudeModel, fontSize');
    expect(config.err).toBe('');

    const chess = sudocade('chess', '--help');
    expect(chess.code, chess.err).toBe(0);
    expect(chess.out).toMatch(/^Usage: sudocade chess \[--seed N\]/);
    expect(chess.out).toContain('Plays Chess in this terminal');
    const snake = sudocade('snake', '-h');
    expect(snake.out).toMatch(/^Usage: sudocade snake \[--seed N\]/);

    const before = existsSync(ranMarker) ? readFileSync(ranMarker, 'utf8') : '';
    for (const args of [['uninstall', '--help'], ['uninstall', '-h'], ['plugin', 'remove', '--help'], ['desktop', 'remove', '-h'], ['launcher', '--help']]) {
      const r = sudocade(...args);
      expect(r.code, `${args.join(' ')}: ${r.err}`).toBe(0);
      expect(r.out, args.join(' ')).toMatch(/^Usage: sudocade (uninstall|desktop remove)\n/);
      expect(r.out, args.join(' ')).not.toContain('removed');
      expectOneName(r, args.join(' '));
    }
    // Nothing was uninstalled: the stand-in `claude` (which `plugin uninstall` would call) never ran.
    expect(existsSync(ranMarker) ? readFileSync(ranMarker, 'utf8') : '').toBe(before);
    for (const r of [settings, config, chess, snake]) expect(`${r.out}${r.err}`).not.toMatch(/\x1b/);
  }, 120_000);

  it('rejects an unknown --game for open and hub with exit 2 and a pointer to sudocade list (CL-06)', () => {
    for (const args of [['open', '--game', 'nosuchgame'], ['hub', '--game', 'nosuchgame'], ['open', 'nosuchgame']]) {
      const r = sudocade(...args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toContain('Unknown game "nosuchgame". Run `sudocade list`.');
    }
  });

  it('says where the old commands went, without the old name (CL-04)', () => {
    // Exit 2, like `sudocade open --game nosuchgame` (CL-06 nit: the bare form used to exit 1).
    const unknown = sudocade('nosuchgame');
    expect(unknown.code).toBe(2);
    expect(sudocade('play', 'nosuchgame').code).toBe(2);
    expect(unknown.err).toContain('Unknown game "nosuchgame". Run `sudocade list`.');
    expectOneName(unknown, 'unknown game');

    const setup = sudocade('setup');
    expect(setup.code).toBe(1);
    expect(setup.out).toContain('sudocade setup claude');
    expectOneName(setup, 'setup');
    expectOneName(sudocade('install'), 'install');
    expectOneName(sudocade('plugin'), 'plugin');

    for (const cmd of ['desktop', 'launcher']) {
      const r = sudocade(cmd);
      expect(r.code, cmd).toBe(1);
      expect(r.out).toContain('`sudocade open`');
      expect(r.out.trim().split('\n')).toHaveLength(1);
      expectOneName(r, cmd);
    }
    // Nothing was installed by asking.
    expect(existsSync(join(home, '.local', 'share', 'applications'))).toBe(false);

    const removed = sudocade('desktop', 'remove');
    expect(removed.code).toBe(0);
    expectOneName(removed, 'desktop remove');

    const status = run(CLI, 'status');
    expect(status.code).toBe(0);
    expectOneName(status, 'legacy status');
  });

  it('lists the hub catalog (CL-03)', () => {
    const r = sudocade('list');
    expect(r.code).toBe(0);
    for (const g of HUB_GAMES) {
      const row = r.out.split('\n').find((l) => l.includes(` ${g.info.id} `));
      expect(row, g.info.id).toBeDefined();
      expect(row!).toContain(g.info.tagline);
      expect(row!.trimStart().startsWith('◦')).toBe(g.runtime.kind === 'classic');
    }
    const json = sudocade('list', '--json');
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.out) as Array<{ id: string; kind: string }>;
    expect(parsed.map((g) => g.id)).toEqual(HUB_GAMES.map((g) => g.info.id));
    expect(run(CLI, 'list').out).toBe(r.out);
  });

  it('never ran a model', () => {
    const calls = existsSync(ranMarker) ? readFileSync(ranMarker, 'utf8') : '';
    expect(calls).not.toMatch(/(^|\s)-p(\s|$)/);
  });
});
