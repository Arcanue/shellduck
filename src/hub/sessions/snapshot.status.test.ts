// `sudocade status` without a hub, end to end: the real CLI from source (node --import tsx src/main.ts)
// reads a temporary home through readSessionSnapshot. What it must show (DEC-1, SE-05, SE-07):
// a session that ended less than 10 minutes ago is listed last with state gone and counted nowhere
// but under `gone`; one that ended earlier is not listed; Sudocade's own AI opponents are never sessions,
// neither the hub's (<home>/ai) nor the legacy classic games' ($CLAUDE_GAME_HOME/ai, ~/.claude-game/ai).
// Nothing here starts a hub, an agent or a window, and the session files are only read.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { SESSION_TIMING, type SessionRecord } from '../contracts/sessions.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MAIN = join(REPO_ROOT, 'src', 'main.ts');

interface StatusJson {
  readonly hub: { readonly running: boolean };
  readonly sessions: {
    readonly counts: Readonly<Record<string, number>>;
    readonly list: readonly { readonly id: string; readonly state: string; readonly project?: string; readonly precision?: string }[];
  };
}

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temporary HOME with a Sudocade home in it; `env` is what the CLI runs with. */
function tempRoot(classicHome: boolean): { readonly home: string; readonly sudocade: string; readonly sessions: string; readonly env: Record<string, string> } {
  const home = mkdtempSync(join(tmpdir(), 'sudocade-status-'));
  roots.push(home);
  const sudocade = join(home, 'd');
  const sessions = join(sudocade, 'sessions');
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const env: Record<string, string> = { PATH: '/usr/bin:/bin', HOME: home, USERPROFILE: home, SUDOCADE_HOME: sudocade, SUDOCADE_NO_WINDOWS: '1', NO_COLOR: '1' };
  if (classicHome) env.CLAUDE_GAME_HOME = join(home, 'cg');
  return { home, sudocade, sessions, env };
}

function seed(sessions: string, id: string, state: SessionRecord['state'], cwd: string, agoMs: number, env: SessionRecord['env'] = {}): void {
  const at = Date.now() - agoMs;
  const record: SessionRecord = { v: 1, agent: 'claude', id, seq: at, state, since: at, cwd, env, source: 'mod' };
  writeFileSync(join(sessions, `claude-${id}.json`), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

function status(env: Record<string, string>, ...args: string[]): { readonly code: number | null; readonly out: string; readonly err: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN, 'status', ...args], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000, env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('sudocade status without a hub (from source)', () => {
  it('lists a gone session last as gone, drops an old one, and never lists an AI opponent', { timeout: 60_000 }, () => {
    const t = tempRoot(true);
    seed(t.sessions, 'live', 'working', '/w/live-proj', 10_000, { TMUX_PANE: '%1' });
    seed(t.sessions, 'ended', 'gone', '/w/ended-proj', 60_000, { TMUX_PANE: '%2' });
    seed(t.sessions, 'longgone', 'gone', '/w/long-gone-proj', SESSION_TIMING.goneHideMs + 60_000);
    seed(t.sessions, 'opp', 'working', join(t.sudocade, 'ai', 'm1'), 5_000);
    seed(t.sessions, 'legacy', 'working', join(t.home, 'cg', 'ai', 'tic-tac-toe'), 5_000);
    // Beside the legacy AI directory, not inside it: a real session.
    seed(t.sessions, 'near', 'idle', join(t.home, 'cg', 'aiproject'), 30_000);
    const before = readdirSync(t.sessions).sort();

    const json = status(t.env, '--json');
    expect(json.code, json.err).toBe(0);
    const report = JSON.parse(json.out) as StatusJson;
    expect(report.hub.running).toBe(false);
    expect(report.sessions.list.map((s) => [s.id, s.state])).toEqual([
      ['live', 'working'],
      ['near', 'idle'],
      ['ended', 'gone'],
    ]);
    expect(report.sessions.counts).toMatchObject({ total: 2, working: 1, idle: 1, gone: 1, needsYou: 0 });
    // A live session says what a jump would reach; an ended one promises nothing.
    expect(report.sessions.list.map((s) => s.precision)).toEqual(['exact', undefined, undefined]);

    const text = status(t.env);
    expect(text.code, text.err).toBe(0);
    const rows = text.out.split('\n');
    expect(rows.find((l) => l.includes('ended-proj'))).toMatch(/\bgone\b/);
    expect(rows.findIndex((l) => l.includes('ended-proj'))).toBeGreaterThan(rows.findIndex((l) => l.includes('live-proj')));
    expect(text.out).not.toMatch(/long-gone-proj|tic-tac-toe|\bm1\b/);
    expect(text.out).toMatch(/Sessions\s+2:/);

    // Read-only: no file was deleted or written (the hub does the deleting).
    expect(readdirSync(t.sessions).sort()).toEqual(before);
  });

  it('treats ~/.claude-game/ai as the legacy AI directory when CLAUDE_GAME_HOME is not set', { timeout: 60_000 }, () => {
    const t = tempRoot(false);
    seed(t.sessions, 'live', 'working', '/w/live-proj', 10_000);
    seed(t.sessions, 'legacy', 'working', join(t.home, '.claude-game', 'ai', 'chess'), 5_000);
    const json = status(t.env, '--json');
    expect(json.code, json.err).toBe(0);
    const report = JSON.parse(json.out) as StatusJson;
    expect(report.sessions.list.map((s) => s.id)).toEqual(['live']);
    expect(report.sessions.counts).toMatchObject({ total: 1, working: 1 });
  });
});
