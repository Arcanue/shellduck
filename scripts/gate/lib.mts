/**
 * Shared helpers for the Phase 1 gate measurements (scripts/gate/README.md). Every run goes through
 * the pty harness with a throwaway home: HOME, SUDOCADE_HOME and CLAUDE_GAME_HOME inside one temp dir,
 * SUDOCADE_NO_WINDOWS=1 and SUDOCADE_FAKE_RUNNER=<file> (no window is ever opened, focused or queried;
 * only `ps` runs for real), SUDOCADE_INTRO=0 (no splash, no egg). Nothing here starts an agent or
 * spends model tokens.
 *
 * Environment:
 *   SUDOCADE_GATE_OUT     where results and screenshots go (default $TMPDIR/sudocade-gate)
 *   SUDOCADE_GATE_DIST    the build to measure (default <repo>/dist; `npm run build` first)
 *   SUDOCADE_GATE_SOURCE  =1: run `sudocade` from source (node --import tsx src/main.ts) instead of dist
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { htmlSizeHint, htmlToPng } from '../../src/engine/testing/chrome.ts';
import { screenToHtml } from '../../src/engine/testing/html.ts';
import { frameText, spawnPty, type PtySession } from '../../src/engine/testing/pty.ts';
import type { ScreenSnapshot } from '../../src/engine/testing/screen.ts';

export { checkRestore } from '../../src/engine/testing/restore.ts';
// The way through the hub (open it, find a game, play it, leave it): the same module the harness tests
// use, so a change of the hub's screens is made in one place.
export * from '../../src/hub/testing/hub-nav.ts';
export { frameText, spawnPty, type PtySession, type ScreenSnapshot };

/** The repository root (two levels above scripts/gate). */
export const REPO = fileURLToPath(new URL('../../', import.meta.url));
/** This directory (the other gate files are resolved from it). */
export const GATE_DIR = fileURLToPath(new URL('./', import.meta.url));
/** The build under test. */
export const DIST = resolve(process.env.SUDOCADE_GATE_DIST ?? join(REPO, 'dist'));
export const OUT = resolve(process.env.SUDOCADE_GATE_OUT ?? join(tmpdir(), 'sudocade-gate'));
mkdirSync(OUT, { recursive: true });

export const USE_SOURCE = process.env.SUDOCADE_GATE_SOURCE === '1';
/** argv of `sudocade`. */
export const SUDOCADE: readonly string[] = USE_SOURCE ? [process.execPath, '--import', 'tsx', join(REPO, 'src', 'main.ts')] : [process.execPath, join(DIST, 'main.js')];
/** The gate settings, for gate entries started as children (open-entry.mts, hub-scripted.mts). */
export const GATE_ENV: Readonly<Record<string, string>> = { SUDOCADE_GATE_DIST: DIST, SUDOCADE_GATE_OUT: OUT, ...(USE_SOURCE ? { SUDOCADE_GATE_SOURCE: '1' } : {}) };
if (!USE_SOURCE && !existsSync(join(DIST, 'main.js'))) {
  console.error(`gate: ${join(DIST, 'main.js')} is missing: run \`npm run build\` (or set SUDOCADE_GATE_SOURCE=1)`);
  process.exit(2);
}

/** A throwaway home for one run. */
export interface Home {
  readonly dir: string;
  /** SUDOCADE_HOME. */
  readonly sudocade: string;
  /** The fake runner's log (one JSON line per window command the hub would have run). */
  readonly runs: string;
  readonly env: Record<string, string>;
}

export function makeHome(tag: string): Home {
  const dir = mkdtempSync(join(tmpdir(), `sudocade-gate-${tag}-`));
  const sudocade = join(dir, 'd');
  mkdirSync(sudocade, { recursive: true, mode: 0o700 });
  const runs = join(dir, 'runs.ndjson');
  writeFileSync(runs, '');
  const env = { HOME: dir, SUDOCADE_HOME: sudocade, CLAUDE_GAME_HOME: join(dir, 'cg'), SUDOCADE_NO_WINDOWS: '1', SUDOCADE_FAKE_RUNNER: runs,
    // No splash and no egg: the hub opens on Home. first-run.mts is the gate that leaves this out.
    SUDOCADE_INTRO: '0' };
  return { dir, sudocade, runs, env };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function log(...a: unknown[]): void {
  const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  console.log(`[${new Date().toISOString().slice(11, 23)}] ${line}`);
}

/** Writes the screen as `<name>.txt` (and `.html` + `.png` with png) into OUT. */
export async function dump(app: PtySession, name: string, png = false): Promise<ScreenSnapshot> {
  const s = await app.snapshot();
  writeFileSync(join(OUT, `${name}.txt`), frameText(s));
  if (png) {
    const html = screenToHtml(s, { title: name });
    const p = join(OUT, `${name}.html`);
    writeFileSync(p, html);
    try {
      await htmlToPng(p, join(OUT, `${name}.png`), htmlSizeHint(html) ?? { width: 1200, height: 800 });
    } catch (e) {
      log('png failed', String(e));
    }
  }
  return s;
}

/** Writes a result file into OUT and says where. */
export function writeResult(name: string, data: unknown): void {
  const p = join(OUT, name);
  writeFileSync(p, JSON.stringify(data, null, 1));
  log('wrote', p);
}

export interface RunEntry {
  readonly kind: string;
  readonly argv: readonly string[];
  readonly at?: number;
  readonly passthrough?: boolean;
}

/** What the fake runner recorded. */
export function fakeRuns(h: Home): RunEntry[] {
  return readFileSync(h.runs, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as RunEntry);
}

export function hubLog(h: Home): string {
  const p = join(h.sudocade, 'log', 'hub.log');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

export function inboxFiles(h: Home): string[] {
  const p = join(h.sudocade, 'inbox');
  return existsSync(p) ? readdirSync(p) : [];
}

/** `sudocade open …` as a non-interactive child (what /play and !sudocade run). */
export function sudocadeOpen(h: Home, args: readonly string[], extraEnv: Record<string, string> = {}): Promise<{ code: number; out: string; err: string; ms: number }> {
  const t0 = Date.now();
  return new Promise((resolveRun) => {
    const child = execFile(SUDOCADE[0]!, [...SUDOCADE.slice(1), 'open', ...args], { cwd: REPO, env: { PATH: process.env.PATH ?? '', ...h.env, ...extraEnv }, timeout: 30_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 1;
      resolveRun({ code, out: stdout, err: stderr, ms: Date.now() - t0 });
    });
    child.stdin?.end();
  });
}

/** The output after the last alt-screen exit: what the shell prompt would show under it. */
export function outputAfterAltScreen(app: PtySession): string {
  const text = Buffer.from(app.output()).toString('latin1');
  const at = text.lastIndexOf('\x1b[?1049l');
  return at < 0 ? text : text.slice(at + '\x1b[?1049l'.length);
}

/** An echoed terminal reply after the hub left the alternate screen, or undefined. */
export function echoCheck(app: PtySession): string | undefined {
  const tail = outputAfterAltScreen(app);
  const m = tail.match(/\^\[|\x1b\[\?[\d;]+c|\x1b\[0n|\x1b\[\d+;\d+R|\x1b\][\d;]*rgb:/);
  return m === null ? undefined : JSON.stringify(tail.slice(Math.max(0, m.index! - 40), m.index! + 60));
}

export function restoreCheck(app: PtySession): { ok: boolean; problems: readonly string[] } {
  const r = app.restore();
  return { ok: r.ok, problems: r.problems };
}

export function violations(app: PtySession): unknown[] {
  return app.events.filter((e) => e.type === 'violation');
}

/** CPU seconds (user + sys) of one pid, from `ps -o time=`. */
export function cpuSeconds(pid: number): Promise<number | undefined> {
  return new Promise((resolveCpu) => {
    execFile('ps', ['-o', 'time=', '-p', String(pid)], (error, stdout) => {
      if (error) return resolveCpu(undefined);
      // [[dd-]hh:]mm:ss.cc
      const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(stdout.trim());
      if (!m) return resolveCpu(undefined);
      const [, d, hh, mi, s] = m;
      resolveCpu(Number(d ?? 0) * 86400 + Number(hh ?? 0) * 3600 + Number(mi) * 60 + Number(s));
    });
  });
}

/** The hub's pid from <home>/run/hub.json. */
export function hubPid(h: Home): number | undefined {
  const p = join(h.sudocade, 'run', 'hub.json');
  if (!existsSync(p)) return undefined;
  try {
    return (JSON.parse(readFileSync(p, 'utf8')) as { pid: number }).pid;
  } catch {
    return undefined;
  }
}

/** CPU % of one core used by `pid` over `ms`. */
export async function cpuOver(pid: number, ms: number): Promise<number | undefined> {
  const a = await cpuSeconds(pid);
  const t0 = performance.now();
  await sleep(ms);
  const b = await cpuSeconds(pid);
  const dt = (performance.now() - t0) / 1000;
  if (a === undefined || b === undefined) return undefined;
  return ((b - a) / dt) * 100;
}

export function alive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes a run's temporary home. First, the hub's log is kept when it tells of an exit that did not
 * go the usual way: no `hub stopped` line (the hub was still leaving, or was killed), or an
 * `exit waited` line (a step after the terminal restore was slow: src/hub/exit-drain.ts). It goes to
 * OUT as `hub-<tag>-unfinished.log` or `hub-<tag>-slow-exit.log` (the latest of each per tool), so a
 * slow exit can be read afterwards: the one seen in the first gate pass could not (§11 O9).
 */
export function cleanup(h: Home): void {
  try {
    const path = join(h.sudocade, 'log', 'hub.log');
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8');
      const tag = /sudocade-gate-(.+)-[A-Za-z0-9]{6}$/.exec(h.dir)?.[1] ?? 'run';
      const kind = /exit waited/.test(text) ? 'slow-exit' : /hub started/.test(text) && !/hub stopped/.test(text) ? 'unfinished' : undefined;
      if (kind !== undefined) {
        const kept = join(OUT, `hub-${tag}-${kind}.log`);
        writeFileSync(kept, text);
        if (kind === 'slow-exit') log('note: a hub was slow to leave; its log is kept at', kept);
      }
    }
  } catch {
    // Keeping a log must never fail a run.
  }
  rmSync(h.dir, { recursive: true, force: true });
}
