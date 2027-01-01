import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRaiseRequest, parseRaiseRequest, type AtomicWriter } from '../../contracts/index.js';
import { fakeContext, NOW, target } from '../testing/harness.js';
import { createDirectionsAdapter, sessionDirections, shortTty, switchTip } from './directions.js';
import { createSessionRaiseAdapter, pruneRaiseRequests } from './session.js';

function memoryWriter(fail = false): AtomicWriter & { files: Map<string, unknown> } {
  const files = new Map<string, unknown>();
  return {
    files,
    async writeFile(path, data) {
      if (fail) throw new Error('disk full');
      files.set(path, String(data));
    },
    async writeJson(path, value) {
      if (fail) throw new Error('disk full');
      files.set(path, value);
    },
  };
}

describe('claude-notify (session layer)', () => {
  it('writes a raise request and reports notified without precision', async () => {
    const writer = memoryWriter();
    const adapter = createSessionRaiseAdapter({ dir: '/home/u/.sudocade/run/raise', writer, nonce: () => 'n0nce' });
    const { ctx } = fakeContext();
    const r = await adapter.focusTarget!(target({}), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'none', notified: true, stop: false });
    const written = writer.files.get(join('/home/u/.sudocade/run/raise', 'claude-abc123.json'));
    expect(written).toEqual(makeRaiseRequest('claude', 'abc123', NOW, 'n0nce'));
    expect(parseRaiseRequest(written, NOW + 1000, { agent: 'claude', id: 'abc123' })).toBeDefined();
  });

  it('matches only Claude sessions written by the mod (or of unknown source) with safe ids', () => {
    const a = createSessionRaiseAdapter({ dir: '/d', writer: memoryWriter() });
    expect(a.matches!(target({}))).toBe(true);
    expect(a.matches!(target({}, { source: 'mod' }))).toBe(true);
    expect(a.matches!(target({}, { source: 'hook' }))).toBe(false);
    expect(a.matches!(target({}, { agent: 'codex' }))).toBe(false);
    expect(a.matches!(target({}, { id: '../../etc/passwd' }))).toBe(false);
  });

  it('reports a write failure', async () => {
    const a = createSessionRaiseAdapter({ dir: '/d', writer: memoryWriter(true) });
    expect((await a.focusTarget!(target({}), fakeContext().ctx)).detail).toContain('disk full');
  });
});

describe('pruneRaiseRequests', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sudocade-raise-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('removes expired, unreadable and stale temp files, keeps fresh ones', async () => {
    const now = Date.now();
    await writeFile(join(dir, 'claude-fresh.json'), JSON.stringify(makeRaiseRequest('claude', 'fresh', now - 1000, 'a')));
    await writeFile(join(dir, 'claude-old.json'), JSON.stringify(makeRaiseRequest('claude', 'old', now - 60_000, 'b')));
    await writeFile(join(dir, 'claude-bad.json'), '{not json');
    await writeFile(join(dir, '.claude-x.json.123.abc.tmp'), 'partial');
    await writeFile(join(dir, '.claude-y.json.124.abd.tmp'), 'in progress');
    const old = new Date(now - 120_000);
    await utimes(join(dir, '.claude-x.json.123.abc.tmp'), old, old);
    await writeFile(join(dir, 'README'), 'not ours');
    expect(await pruneRaiseRequests(dir, now)).toBe(3);
    expect((await readdir(dir)).sort()).toEqual(['.claude-y.json.124.abd.tmp', 'README', 'claude-fresh.json']);
  });

  it('ignores a missing directory', async () => {
    expect(await pruneRaiseRequests(join(dir, 'nope'), Date.now())).toBe(0);
  });
});

describe('directions', () => {
  it('names the session, agent, terminal, pane and tty', () => {
    const t = target({ TERM_PROGRAM: 'ghostty', TMUX_PANE: '%3', TMUX: '/tmp/tmux-1/default,1,0' }, { tty: '/dev/ttys004' });
    expect(sessionDirections(t, 'darwin')).toBe('"api-server" (Claude) is in Ghostty, tmux pane %3, tty s004. Switch with ⌘Tab, then ⌘` between its windows.');
  });

  it('falls back to the project name and cleans untrusted titles', () => {
    const t = target({}, { title: '\u001b]0;evil\u0007', cwd: '/home/u/code/web', agent: 'codex', tty: '/dev/pts/3' });
    const text = sessionDirections(t, 'linux');
    expect(text).not.toContain('\u001b');
    expect(text).toContain('(Codex) is in another terminal window, tty pts/3');
    expect(sessionDirections(target({}, { title: '', cwd: '' }), 'win32')).toBe('"The session" (Claude) is in another terminal window. Switch with Alt+Tab.');
  });

  it('gives platform tips and short ttys', () => {
    expect(switchTip('linux', { HYPRLAND_INSTANCE_SIGNATURE: 'x' })).toContain('Super+number');
    expect(shortTty('/dev/ttys012')).toBe('s012');
    expect(shortTty('/dev/pts/7')).toBe('pts/7');
    expect(createDirectionsAdapter('linux').directions!(target({}))).toContain('Alt+Tab');
  });
});
