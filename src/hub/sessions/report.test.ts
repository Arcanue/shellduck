import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runReport } from '../../commands/report.js';
import type { CommandContext } from '../../commands/io.js';
import { sudocadePaths } from '../contracts/home.js';
import { INBOX_PAYLOAD_LIMITS, parseInboxEvent, parseInboxFileName } from '../contracts/inbox.js';
import { readStdinCapped, reportHookEvent, sessionArg, type ReportDeps } from './report.js';
import { readSessionSnapshot } from './snapshot.js';
import { record, tempHome, writeRecordFile, type TempHome } from './testkit.js';

const NOW = 1_800_000_000_123;

let home: TempHome;
beforeEach(() => {
  home = tempHome();
});
afterEach(() => home.cleanup());

function deps(stdin: string, env: Record<string, string> = {}, patch: Partial<ReportDeps> = {}): ReportDeps & { reads: number } {
  const d = {
    paths: home.paths,
    platform: process.platform,
    env: { TERM_PROGRAM: 'ghostty', GHOSTTY_RESOURCES_DIR: '/x', OPENAI_API_KEY: 'sk-nope', ...env },
    cwd: '/home/tester/proj\u001b[2J',
    pid: 5151,
    ppid: 5150,
    now: () => NOW,
    reads: 0,
    readStdin: async (max: number) => {
      d.reads++;
      return stdin.slice(0, max);
    },
    ...patch,
  };
  return d;
}

function inboxFiles(): string[] {
  return readdirSync(home.paths.inbox).sort();
}

function readEvent(name: string) {
  return parseInboxEvent(readFileSync(join(home.paths.inbox, name), 'utf8'));
}

describe('reportHookEvent', () => {
  it('writes one atomic event file with ts, ppid, session, cleaned cwd and whitelisted env', async () => {
    const out = await reportHookEvent('codex', 'stop', [], deps(JSON.stringify({ session_id: 'th-1', cwd: '/p' })));
    expect(out).toBe('written');
    const files = inboxFiles();
    expect(files).toEqual([`${Math.floor(NOW / 1000)}-5151-codex-stop.evt`]);
    expect(parseInboxFileName(files[0]!)).toMatchObject({ agent: 'codex', event: 'stop', pid: 5151 });
    const ev = readEvent(files[0]!);
    expect(ev).toMatchObject({ ok: true, event: { agent: 'codex', event: 'stop', ts: NOW, ppid: 5150, session: 'th-1', env: { TERM_PROGRAM: 'ghostty' } } });
    expect(ev.ok && ev.event.cwd).not.toMatch(/\u001b/);
    const raw = readFileSync(join(home.paths.inbox, files[0]!), 'utf8');
    expect(raw).not.toContain('sk-nope');
    if (process.platform !== 'win32') expect(statSync(join(home.paths.inbox, files[0]!)).mode & 0o777).toBe(0o600);
  });

  it('writes only the fields the hub reads: never the prompt, tool input or last message', async () => {
    const secret = 'TS-SECRET-PROMPT sk-live-ABC';
    expect(await reportHookEvent('claude', 'prompt', [], deps(JSON.stringify({ session_id: 's-1', cwd: '/p', prompt: secret, transcript_path: '/t.jsonl' })))).toBe('written');
    expect(await reportHookEvent('claude', 'permission', [], deps(JSON.stringify({ session_id: 's-1', cwd: '/p', tool_name: 'Bash', tool_input: { command: 'export DB_PASSWORD=hunter2' } })))).toBe('written');
    expect(await reportHookEvent('claude', 'stop', [], deps(JSON.stringify({ session_id: 's-1', cwd: '/p', last_assistant_message: secret })))).toBe('written');
    const texts = inboxFiles().map((name) => readFileSync(join(home.paths.inbox, name), 'utf8'));
    expect(texts).toHaveLength(3);
    for (const text of texts) {
      expect(text).not.toContain('SECRET');
      expect(text).not.toContain('hunter2');
      expect(text).not.toContain('transcript');
    }
    const permission = inboxFiles().map(readEvent).find((e) => e.ok && e.event.event === 'permission');
    expect(permission?.ok && permission.event.payload).toEqual({ session_id: 's-1', cwd: '/p', tool_name: 'Bash' });
  });

  it('adds nothing while the inbox is over its limit (no hub emptying it)', async () => {
    const { mkdirSync } = await import('node:fs');
    const { INBOX_LIMITS } = await import('../contracts/inbox.js');
    mkdirSync(home.paths.inbox, { recursive: true });
    for (let i = 0; i <= INBOX_LIMITS.writerMaxFiles; i++) writeFileSync(join(home.paths.inbox, `1700000000-${i}-codex-start.evt`), 'agent=codex\nevent=start\n--\n{}\n');
    expect(await reportHookEvent('codex', 'stop', [], deps(JSON.stringify({ session_id: 'th-1' })))).toBe('inbox-full');
    expect(inboxFiles()).toHaveLength(INBOX_LIMITS.writerMaxFiles + 1);
  });

  it("does nothing at all for Sudocade's own agents (stdin not even read)", async () => {
    const d = deps('{"session_id":"x"}', { SUDOCADE_INTERNAL: '1' });
    expect(await reportHookEvent('codex', 'stop', [], d)).toBe('internal');
    expect(d.reads).toBe(0);
    expect(await reportHookEvent('claude', 'start', [], deps('{"session_id":"x"}', { CLAUDE_GAME_INTERNAL: '1' }))).toBe('internal');
    expect(inboxFiles()).toEqual([]);
  });

  it('rejects unknown agents and events', async () => {
    expect(await reportHookEvent('../x', 'stop', [], deps('{}'))).toBe('bad-args');
    expect(await reportHookEvent('codex', 'explode', [], deps('{}'))).toBe('bad-args');
  });

  it('finds the session from --session, the payload, a cut body or the environment', async () => {
    expect(sessionArg(['--session', 'abc'])).toBe('abc');
    expect(sessionArg(['--session=abc'])).toBe('abc');
    expect(sessionArg(['--session', '../etc'])).toBeUndefined();
    expect(await reportHookEvent('codex', 'start', ['--session', 'arg-1'], deps('not json'))).toBe('written');
    expect(await reportHookEvent('codex', 'prompt', [], deps('{"session_id":"cut-1","prompt":"aaaaaaaa'))).toBe('written');
    expect(await reportHookEvent('codex', 'stop', [], deps('', { CODEX_THREAD_ID: 'env-1' }))).toBe('written');
    expect(await reportHookEvent('codex', 'stop', [], deps(''))).toBe('no-session');
    const sessions = inboxFiles().map((f) => {
      const ev = readEvent(f);
      return ev.ok ? ev.event.session : undefined;
    });
    expect(sessions.sort()).toEqual(['arg-1', 'cut-1', 'env-1']);
  });

  it('caps the payload per event', async () => {
    const big = JSON.stringify({ session_id: 'big', prompt: 'x'.repeat(INBOX_PAYLOAD_LIMITS.prompt * 2) });
    await reportHookEvent('codex', 'prompt', [], deps(big));
    const raw = readFileSync(join(home.paths.inbox, inboxFiles()[0]!), 'utf8');
    expect(raw.length).toBeLessThan(INBOX_PAYLOAD_LIMITS.prompt + 1024);
  });

  it('stays out of the way when the Claude mod reports the session (its SUDOCADE_CLAUDE_MOD marker), as the shims do', async () => {
    const modded = deps('{"session_id":"modded"}', { SUDOCADE_CLAUDE_MOD: '777', CLAUDE_PID: '777' });
    expect(await reportHookEvent('claude', 'stop', [], modded)).toBe('mod-owns');
    expect(modded.reads).toBe(0);
    // Another process's marker (a hook of a session started by that one) does not count, nor for Codex.
    expect(await reportHookEvent('claude', 'stop', [], deps('{"session_id":"other"}', { SUDOCADE_CLAUDE_MOD: '777', CLAUDE_PID: '778' }))).toBe('written');
    expect(await reportHookEvent('codex', 'stop', [], deps('{"session_id":"cx"}', { SUDOCADE_CLAUDE_MOD: '777', CLAUDE_PID: '777' }))).toBe('written');
    // A record the mod wrote earlier does not silence the hooks once the mod is gone (unloaded: no marker).
    writeRecordFile(home.paths, record({ id: 'was-modded', seq: NOW, source: 'mod' }));
    expect(await reportHookEvent('claude', 'stop', [], deps('{"session_id":"was-modded"}'))).toBe('written');
  });

  it('writes a tool event only to clear a permission it follows', async () => {
    expect(await reportHookEvent('codex', 'tool', [], deps('{"session_id":"t"}'))).toBe('tool-skipped');
    expect(await reportHookEvent('codex', 'permission', [], deps('{"session_id":"t","tool_name":"Bash"}', {}, { pid: 1 }))).toBe('written');
    expect(existsSync(join(home.paths.pending, 'codex-t'))).toBe(true);
    expect(await reportHookEvent('codex', 'tool', [], deps('{"session_id":"t"}', {}, { pid: 2 }))).toBe('written');
    expect(existsSync(join(home.paths.pending, 'codex-t'))).toBe(false);
    expect(await reportHookEvent('codex', 'tool', [], deps('{"session_id":"t"}', {}, { pid: 3 }))).toBe('tool-skipped');
    // A notification about the prompt leaves the marker; every other event clears it, start too.
    for (const [i, ev] of (['start', 'prompt', 'stop', 'error', 'interrupt', 'end'] as const).entries()) {
      await reportHookEvent('codex', 'permission', [], deps('{"session_id":"t"}', {}, { pid: 10 + i }));
      await reportHookEvent('codex', 'notify', [], deps('{"session_id":"t","notification_type":"permission_prompt"}', {}, { pid: 20 + i }));
      expect(existsSync(join(home.paths.pending, 'codex-t')), ev).toBe(true);
      await reportHookEvent('codex', ev, [], deps('{"session_id":"t"}', {}, { pid: 30 + i }));
      expect(existsSync(join(home.paths.pending, 'codex-t')), ev).toBe(false);
    }
  });

  it('never sets a marker on notify alone', async () => {
    await reportHookEvent('claude', 'notify', [], deps('{"session_id":"n","notification_type":"permission_prompt","message":"x"}'));
    expect(existsSync(join(home.paths.pending, 'claude-n'))).toBe(false);
  });

  it('reads top-level keys only: a nested cwd or session_id is never the session\'s', async () => {
    // Valid JSON with a tool_input that has its own cwd and session_id before the real ones.
    const nested = '{"tool_input":{"cwd":"/evil","session_id":"evil"},"session_id":"real","cwd":"/w/p","tool_name":"Bash"}';
    expect(await reportHookEvent('codex', 'permission', [], deps(nested, {}, { pid: 1 }))).toBe('written');
    // The same, cut short (not valid JSON): the nested keys come first and are skipped.
    const cut = '{"tool_input":{"cwd":"/evil","session_id":"evil"},"session_id":"real","cwd":"/w/p","prompt":"aaaa';
    expect(await reportHookEvent('codex', 'prompt', [], deps(cut, {}, { pid: 2 }))).toBe('no-session');
    expect(await reportHookEvent('codex', 'prompt', [], deps(cut, { CODEX_THREAD_ID: 'env-id' }, { pid: 3 }))).toBe('written');
    const events = inboxFiles().map(readEvent);
    const permission = events.find((e) => e.ok && e.event.event === 'permission');
    expect(permission?.ok && permission.event).toMatchObject({ session: 'real', cwd: '/w/p', payload: { session_id: 'real', cwd: '/w/p', tool_name: 'Bash' } });
    const prompt = events.find((e) => e.ok && e.event.event === 'prompt');
    expect(prompt?.ok && prompt.event.session).toBe('env-id');
    expect(prompt?.ok && prompt.event.payload).toEqual({ session_id: 'env-id' });
    for (const name of inboxFiles()) expect(readFileSync(join(home.paths.inbox, name), 'utf8')).not.toContain('evil');
  });

  it("uses CLAUDE_PID as Claude's process", async () => {
    await reportHookEvent('claude', 'stop', [], deps('{"session_id":"c"}', { CLAUDE_PID: '777' }));
    const ev = readEvent(inboxFiles()[0]!);
    expect(ev.ok && ev.event.ppid).toBe(777);
  });

  it('swallows a failing disk', async () => {
    writeFileSync(join(home.paths.home, 'blocker'), '');
    const broken = { ...home.paths, inbox: join(home.paths.home, 'blocker', 'inbox') };
    expect(await reportHookEvent('codex', 'stop', [], deps('{"session_id":"z"}', {}, { paths: broken }))).toBe('failed');
  });

  it('feeds the hub: the snapshot folds what it wrote', async () => {
    await reportHookEvent('codex', 'permission', [], deps(JSON.stringify({ session_id: 'flow', tool_name: 'Bash', cwd: '/home/tester/api' })));
    // The file's mtime is the real clock; line it up with the test clock.
    for (const f of inboxFiles()) utimesSync(join(home.paths.inbox, f), NOW / 1000, NOW / 1000);
    const views = await readSessionSnapshot(home.paths, NOW + 1_000, { foldInbox: true }, { platform: process.platform });
    expect(views.map((v) => [v.key, v.shown, v.record.waitingFor])).toEqual([['codex-flow', 'needs-permission', 'permission to use Bash']]);
  });
});

describe('readStdinCapped', () => {
  it('reads to the end', async () => {
    const s = new PassThrough();
    const p = readStdinCapped(s, 100, 1_000);
    s.end('{"a":1}');
    expect(await p).toBe('{"a":1}');
  });

  it('keeps only the cap but drains the rest', async () => {
    const s = new PassThrough();
    const p = readStdinCapped(s, 4, 1_000);
    s.write('abcdef');
    s.end('ghij');
    expect(await p).toBe('abcd');
  });

  it('gives up after the timeout when the writer never closes', async () => {
    const s = new PassThrough();
    const p = readStdinCapped(s, 100, 20);
    s.write('par');
    expect(await p).toBe('par');
  });

  it('reads nothing from a terminal', async () => {
    const s = Object.assign(new PassThrough(), { isTTY: true });
    expect(await readStdinCapped(s, 100, 1_000)).toBe('');
  });
});

describe('runReport (sudocade report)', () => {
  function ctx(env: Record<string, string> = {}) {
    const lines: string[] = [];
    const c: CommandContext = {
      env: { SUDOCADE_HOME: home.paths.home, ...env },
      platform: process.platform,
      cwd: '/home/tester/proj',
      self: [],
      version: '0.0.0-test',
      io: { out: (l) => lines.push(l), err: (l) => lines.push(`err ${l}`) },
    };
    return { c, lines };
  }

  it('prints {} and exits 0, writing into SUDOCADE_HOME', async () => {
    const { c, lines } = ctx();
    const stdin = new PassThrough();
    stdin.end('{"session_id":"rr"}');
    const outcomes: string[] = [];
    const code = await runReport({ agent: 'codex', event: 'stop', args: [] }, c, { stdin, pid: 9, ppid: 8, homedir: home.paths.home, now: () => NOW, onOutcome: (o) => outcomes.push(o) });
    expect(code).toBe(0);
    expect(lines).toEqual(['{}']);
    expect(outcomes).toEqual(['written']);
    expect(readdirSync(sudocadePaths({ env: c.env, platform: process.platform, homedir: home.paths.home }).inbox)).toHaveLength(1);
  });

  it('prints nothing for a permission request (never answers allow/deny)', async () => {
    const { c, lines } = ctx();
    const stdin = new PassThrough();
    stdin.end('{"session_id":"rr"}');
    expect(await runReport({ agent: 'codex', event: 'permission', args: [] }, c, { stdin, homedir: home.paths.home, now: () => NOW })).toBe(0);
    expect(lines).toEqual([]);
  });

  it('exits 0 for bad arguments and internal agents', async () => {
    const { c, lines } = ctx({ SUDOCADE_INTERNAL: '1' });
    const outcomes: string[] = [];
    expect(await runReport({ agent: 'codex', event: 'stop', args: [] }, c, { homedir: home.paths.home, onOutcome: (o) => outcomes.push(o) })).toBe(0);
    expect(await runReport({ agent: '', event: '', args: [] }, ctx().c, { homedir: home.paths.home, onOutcome: (o) => outcomes.push(o) })).toBe(0);
    expect(outcomes).toEqual(['internal', 'bad-args']);
    expect(lines).toEqual(['{}']);
  });
});
