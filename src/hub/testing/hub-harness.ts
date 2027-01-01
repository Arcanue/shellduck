/**
 * Helpers for the whole-hub pty scenarios (src/hub/*.harness.test.ts): a temporary Sudocade home (and
 * HOME) per run, the hub from source in the harness pty with the fake window runner (nothing ever
 * opens, focuses or queries a real window: every window command lands in `runs.ndjson`), seeded
 * session records, Codex hook events written by the real hook writer, and the checks every run
 * ends with (terminal restored, no protocol violations, no echoed replies after the last ?1049l).
 * How a run gets from screen to screen is in hub-nav.ts.
 */

import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'vitest';

import { htmlSizeHint, htmlToPng } from '../../engine/testing/chrome.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { screenToHtml } from '../../engine/testing/html.js';
import { REPO_ROOT } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import type { FakeRunnerEntry } from '../fake-runner.js';

// Finding the way through the hub: shared with the gates, which run without vitest.
export * from './hub-nav.js';

/** `sudocade` from source: node + tsx + src/main.ts. */
export const SUDOCADE_FROM_SOURCE: readonly string[] = Object.freeze([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'main.ts')]);

/** A temporary home for one run. */
export interface HubHome {
  readonly dir: string;
  /** SUDOCADE_HOME. */
  readonly sudocade: string;
  /** The fake runner's log. */
  readonly runs: string;
  readonly env: Readonly<Record<string, string>>;
  cleanup(): void;
}

/** A fresh home: SUDOCADE_HOME, HOME and CLAUDE_GAME_HOME inside one temp dir, windows faked. */
export function makeHubHome(): HubHome {
  const dir = mkdtempSync(join(tmpdir(), 'sudocade-hub-'));
  const sudocade = join(dir, 'd');
  mkdirSync(sudocade, { recursive: true, mode: 0o700 });
  const runs = join(dir, 'runs.ndjson');
  writeFileSync(runs, '');
  const env = { HOME: dir, SUDOCADE_HOME: sudocade, CLAUDE_GAME_HOME: join(dir, 'cg'), SUDOCADE_NO_WINDOWS: '1', SUDOCADE_FAKE_RUNNER: runs,
    // Every built-in game runs on the engine; these homes keep Block Drop as a classic (child process) entry so the hub's hand-over stays tested.
    SUDOCADE_CLASSIC_IDS: 'block-drop',
    // No splash and no egg: the hub opens on Home. scripts/gate/first-run.mts drives the first run.
    SUDOCADE_INTRO: '0' };
  return { dir, sudocade, runs, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Starts `sudocade <args>` from source in the harness pty. */
export function startSudocade(home: HubHome, args: readonly string[], opts: PtyOptions = {}): Promise<PtySession> {
  return spawnPty([...SUDOCADE_FROM_SOURCE, ...args], { cols: 120, rows: 40, profile: 'ghostty', cwd: REPO_ROOT, timeoutMs: 90_000, ...opts, env: { ...home.env, ...opts.env } });
}

/** A Claude session record in `sessions/` (what the Claude mod writes). */
export function seedClaudeSession(home: HubHome, id: string, fields: { readonly state: string; readonly cwd: string; readonly title?: string; readonly waitingFor?: string; readonly sinceAgoMs?: number }): void {
  const now = Date.now();
  const dir = join(home.sudocade, 'sessions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record = {
    v: 1,
    agent: 'claude',
    id,
    seq: now,
    state: fields.state,
    since: now - (fields.sinceAgoMs ?? 0),
    cwd: fields.cwd,
    ...(fields.title !== undefined ? { title: fields.title } : {}),
    ...(fields.waitingFor !== undefined ? { waitingFor: fields.waitingFor } : {}),
    env: { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' },
    source: 'mod',
  };
  writeFileSync(join(dir, `claude-${id}.json`), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

/** Runs the real Codex hook writer (plugin-codex/bin/sudocade-report) for one event, as Codex would. */
export function codexHookEvent(home: HubHome, event: 'start' | 'prompt' | 'permission' | 'stop', payload: Readonly<Record<string, unknown>>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile('sh', [join(REPO_ROOT, 'plugin-codex', 'bin', 'sudocade-report'), 'codex', event], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home.dir, SUDOCADE_HOME: home.sudocade }, timeout: 5000 }, (error) => (error ? reject(error) : resolve()));
    child.stdin?.end(JSON.stringify(payload));
  });
}

/**
 * The words on screen as one line: what is drawn in pixels left out, wrapped lines joined. Text over
 * the pond has the picture between its words, so look for a sentence with this, not in the raw text.
 */
export function words(s: ScreenSnapshot): string {
  return s.lines
    .map((l) => l.replace(/[\u2580-\u259f]/gu, ' '))
    .join(' ')
    .replace(/\s+/g, ' ');
}

/** Whether every one of `texts` is among the words on screen. */
export const says =
  (...texts: string[]) =>
  (s: ScreenSnapshot): boolean => {
    const all = words(s);
    return texts.every((t) => all.includes(t));
  };

/** What the fake runner recorded (commands the hub would have run against real windows). */
export function fakeRuns(home: HubHome): FakeRunnerEntry[] {
  return readFileSync(home.runs, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as FakeRunnerEntry);
}

/** The output after the last alt-screen exit: what the shell prompt would show under it. */
export function outputAfterAltScreen(app: PtySession): string {
  const text = Buffer.from(app.output()).toString('latin1');
  const at = text.lastIndexOf('\x1b[?1049l');
  return at < 0 ? text : text.slice(at + '\x1b[?1049l'.length);
}

/**
 * The checks every run ends with: exit code, terminal restored, no protocol violations, and no
 * terminal reply echoed by the cooked tty after the hub left the alternate screen.
 */
export function expectCleanExit(app: PtySession, code: number | readonly number[] = 0): void {
  const exit = app.exit;
  expect(exit, 'the hub exited').toBeDefined();
  expect(Array.isArray(code) ? code : [code]).toContain(exit!.code);
  expectRestored(app.recording);
  expectNoViolations(app.recording);
  const tail = outputAfterAltScreen(app);
  // Echoed replies show up in caret notation (^[[0n, ^[[?62c) or as raw reply bytes (a DA1 reply
  // `ESC[?62;…c`, a DSR `ESC[0n`, a cursor report `ESC[r;cR`, an OSC colour). Queries the restore
  // itself sends (`ESC[c`, the drain sentinel) are not replies.
  expect(tail, 'no echoed terminal replies after the last ?1049l').not.toMatch(/\^\[|\x1b\[\?[\d;]+c|\x1b\[0n|\x1b\[\d+;\d+R|\x1b\][\d;]*rgb:/);
}

/**
 * Saves the current screen as `<name>.png` (and `.html`) in `$SUDOCADE_SHOTS` when that is set, for a
 * person to look at; does nothing otherwise (CI, plain `npm test`). The PNG comes from headless
 * Chrome (skipped quietly when there is none).
 */
export async function shot(app: PtySession, name: string): Promise<void> {
  const dir = process.env.SUDOCADE_SHOTS;
  if (dir === undefined || dir === '') return;
  mkdirSync(dir, { recursive: true });
  const html = screenToHtml(await app.snapshot(), { title: name });
  const htmlPath = join(dir, `${name}.html`);
  writeFileSync(htmlPath, html);
  await htmlToPng(htmlPath, join(dir, `${name}.png`), htmlSizeHint(html) ?? { width: 1200, height: 800 });
}
