/**
 * The hook writers (POSIX sh and Node) that the Codex plugin and the Claude fallback hooks run, and
 * `sudocade report`, which follows the same rules. Each test runs the real script against a temp
 * SUDOCADE_HOME (and a temp HOME), never the owner's. POSIX-only cases (file modes, /bin/sh, exec bits)
 * are skipped on Windows, where the Node writer and the .cmd wrapper are tested instead.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sortInboxFiles } from '../../src/hub/sessions/fold.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runReport } from '../../src/commands/report.js';
import { SUDOCADE_HOME_SH } from '../../src/hub/contracts/home.js';
import { HOOK_EVENTS, hookEventState, INBOX_LIMITS, INBOX_PAYLOAD_LIMITS, parseInboxEvent, parseInboxFileName, type HookEvent, type InboxEvent } from '../../src/hub/contracts/inbox.js';
import { TERMINAL_ENV_KEYS } from '../../src/hub/contracts/sessions.js';
import { TIME_SLACK } from '../../src/engine/testing/slack.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SH = join(ROOT, 'plugin', 'libexec', 'sudocade-report');
const MJS = join(ROOT, 'plugin', 'libexec', 'sudocade-report.mjs');
const CMD = join(ROOT, 'plugin-codex', 'bin', 'sudocade-report.cmd');
const WIN = process.platform === 'win32';
const POSIX = !WIN;
const SHELLS = POSIX ? ['/bin/sh', '/bin/dash', '/bin/bash'].filter((s) => existsSync(s)) : [];
/** Root ignores file modes, so the read-only cases mean nothing there. */
const ROOT_USER = typeof process.getuid === 'function' && process.getuid() === 0;
/** `date +%s.%N` gives nanoseconds here (GNU, busybox, recent macOS): the sh writer then writes ts=. */
const DATE_NS = POSIX && /^\d+\.\d{9}$/.test(spawnSync('date', ['+%s.%N'], { encoding: 'utf8' }).stdout?.trim() ?? '');

let dir: string;
let home: string;

beforeEach(async () => {
  dir = realpathSync(await mkdtemp(join(tmpdir(), 'sudocade-hook-writer-')));
  home = join(dir, 'sudocade');
});

afterEach(async () => {
  if (existsSync(home)) for (const sub of ['inbox', 'pending']) if (existsSync(join(home, sub))) chmodSync(join(home, sub), 0o700);
  await rm(dir, { recursive: true, force: true });
});

type Writer = { readonly name: string; readonly sh: boolean; readonly argv: (agent: string, event: string) => string[] };
const NODE_WRITER: Writer = { name: 'node writer', sh: false, argv: (a, e) => [process.execPath, MJS, a, e] };
const WRITERS: Writer[] = [...SHELLS.map((shell) => ({ name: `sh writer (${shell})`, sh: true, argv: (a: string, e: string) => [shell, SH, a, e] })), NODE_WRITER];

interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
  readonly ms: number;
}

/** What every writer run gets besides `extra`: a PATH, the temp homes, and on Windows SystemRoot. */
function baseEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: dir,
    SUDOCADE_HOME: home,
    // cmd.exe needs these to find node.exe and itself.
    ...(WIN ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD', ComSpec: process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', USERPROFILE: dir } : {}),
  };
}

function run(w: Writer, agent: string, event: string, input?: string | Buffer, extra: Record<string, string> = {}, cwd = dir): Ran {
  const [file, ...args] = w.argv(agent, event);
  const started = performance.now();
  const r = spawnSync(file!, args, { cwd, input: input ?? '', env: { ...baseEnv(), ...extra }, encoding: 'utf8', timeout: 10_000 });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status, ms: performance.now() - started };
}

async function events(): Promise<{ name: string; event: InboxEvent; text: string }[]> {
  const inbox = join(home, 'inbox');
  if (!existsSync(inbox)) return [];
  const out = [];
  // In the hub's order (fold.ts sortInboxFiles): names hold a pid, and Windows pids do not go up.
  const files = (await readdir(inbox)).filter((name) => !name.startsWith('.')).map((name) => ({ name, mtimeMs: statSync(join(inbox, name)).mtimeMs }));
  for (const { name } of sortInboxFiles(files)) {
    const text = await readFile(join(inbox, name), 'utf8');
    const check = parseInboxEvent(text);
    if (!check.ok) throw new Error(`${name}: ${check.problem}`);
    out.push({ name, event: check.event, text });
  }
  return out;
}

/** A header line of an event file (`agentpid` is not part of InboxEvent yet). */
function header(text: string, key: string): string | undefined {
  for (const line of text.split('\n')) {
    if (line === '--') break;
    if (line.startsWith(`${key}=`)) return line.slice(key.length + 1);
  }
  return undefined;
}

const marker = (agent: string, id: string) => existsSync(join(home, 'pending', `${agent}-${id}`));
const payload = (fields: Record<string, unknown>) => JSON.stringify({ session_id: 'sess-1', cwd: '/work/p', ...fields });

describe.each(WRITERS)('$name', (w) => {
  it('writes one parseable event file, private, and prints {}', async () => {
    const r = run(w, 'codex', 'prompt', payload({ hook_event_name: 'UserPromptSubmit', prompt: 'hi PROMPT-TEXT' }), { TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '42', SECRET_TOKEN: 'nope' });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('{}\n');
    expect(r.stderr).toBe('');
    const [only, ...rest] = await events();
    expect(rest).toEqual([]);
    expect(parseInboxFileName(only!.name)).toMatchObject({ agent: 'codex', event: 'prompt' });
    expect(only!.event).toMatchObject({ agent: 'codex', event: 'prompt', session: 'sess-1', cwd: '/work/p', env: { TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '42' } });
    // Only what the hub reads is kept: never the prompt.
    expect(only!.event.payload).toEqual({ session_id: 'sess-1', cwd: '/work/p' });
    expect(only!.text).not.toContain('PROMPT-TEXT');
    expect(only!.text).not.toContain('SECRET_TOKEN');
    if (POSIX) {
      expect(statSync(join(home, 'inbox')).mode & 0o777).toBe(0o700);
      expect(statSync(join(home, 'inbox', only!.name)).mode & 0o777).toBe(0o600);
    }
    expect((await readdir(join(home, 'inbox'))).filter((n) => n.startsWith('.'))).toEqual([]);
    // ts= (epoch ms) wherever the writer has a millisecond clock.
    if (!w.sh || DATE_NS) expect(only!.event.ts).toBeGreaterThan(1_700_000_000_000);
  });

  it('prints nothing for permission (never decides) and keeps a pending marker until the tool runs', async () => {
    const perm = run(w, 'codex', 'permission', payload({ tool_name: 'Bash' }));
    expect(perm.stdout).toBe('');
    expect(marker('codex', 'sess-1')).toBe(true);
    run(w, 'codex', 'tool', payload({ tool_name: 'Bash' }));
    expect(marker('codex', 'sess-1')).toBe(false);
    // Without a marker a tool event writes nothing: it would only repeat "working".
    run(w, 'codex', 'tool', payload({ tool_name: 'Bash' }));
    expect((await events()).map((e) => e.event.event)).toEqual(['permission', 'tool']);
  });

  it('clears the marker on start, prompt, stop, error, interrupt and end; a notification leaves it', async () => {
    for (const ev of ['start', 'prompt', 'stop', 'error', 'interrupt', 'end']) {
      run(w, 'codex', 'permission', payload({}));
      run(w, 'codex', 'notify', payload({ notification_type: 'permission_prompt', message: 'needs you' }));
      expect(marker('codex', 'sess-1'), ev).toBe(true);
      run(w, 'codex', ev, payload({}));
      expect(marker('codex', 'sess-1'), ev).toBe(false);
    }
    // A notification never sets one.
    run(w, 'claude', 'notify', payload({ notification_type: 'permission_prompt' }));
    expect(marker('claude', 'sess-1')).toBe(false);
  });

  it('survives malformed, empty, binary and huge payloads, and writes only what it can key', async () => {
    const huge = payload({ prompt: 'x'.repeat(1_000_000) });
    const cases: (string | Buffer)[] = ['', 'not json', '{"session_id":', Buffer.from([0, 255, 254, 10, 13, 27]), '{"session_id":"../../etc"}', '{"session_id":"a\\nb"}', huge];
    for (const input of cases) {
      const r = run(w, 'codex', 'start', input);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('{}\n');
      expect(r.stderr).toBe('');
    }
    // Only the huge one has a file-safe session id; the hub could not key the others.
    const all = await events();
    expect(all.map((e) => e.event.session)).toEqual(['sess-1']);
    // Every body written is the small, valid JSON object of the fields kept; the huge one too.
    expect(all[0]!.event.truncated).toBeUndefined();
    expect(all[0]!.event.payload).toEqual({ session_id: 'sess-1', cwd: '/work/p' });
    expect(Buffer.byteLength(all[0]!.text)).toBeLessThan(2048);
  });

  it('takes the session id from the agent environment when the payload has none', async () => {
    run(w, 'codex', 'start', '{}', { CODEX_THREAD_ID: 'th-env' });
    run(w, 'claude', 'stop', 'not json', { CLAUDE_CODE_SESSION_ID: 'cl-env' });
    // The payload's own id wins; an unsafe or another agent's variable is not used.
    run(w, 'codex', 'prompt', payload({}), { CODEX_THREAD_ID: 'th-other' });
    run(w, 'codex', 'stop', '{}', { CODEX_THREAD_ID: '../x' });
    run(w, 'codex', 'stop', '{}', { CLAUDE_CODE_SESSION_ID: 'not-codex' });
    expect((await events()).map((e) => [e.event.agent, e.event.event, e.event.session, e.event.payload?.session_id]).sort()).toEqual([
      ['claude', 'stop', 'cl-env', 'cl-env'],
      ['codex', 'prompt', 'sess-1', 'sess-1'],
      ['codex', 'start', 'th-env', 'th-env'],
    ]);
  });

  it('reads top-level keys only: a tool_input cwd or session_id is never the session', async () => {
    const nested = JSON.stringify({ session_id: 'real', tool_name: 'Bash', tool_input: { cwd: '/evil', session_id: 'evil', command: 'ls' }, cwd: '/w/p' });
    run(w, 'codex', 'permission', nested);
    const idLater = JSON.stringify({ tool_input: { session_id: 'evil' }, session_id: 'real2' });
    run(w, 'codex', 'start', idLater, { CODEX_THREAD_ID: 'env-2' });
    const all = await events();
    for (const e of all) expect(e.text).not.toContain('evil');
    const perm = all.find((e) => e.event.event === 'permission')!.event;
    expect(perm.session).toBe('real');
    expect(hookEventState('permission', perm.payload)).toEqual({ state: 'needs-permission', waitingFor: 'permission to use Bash' });
    // The Node writer parses JSON and keeps the real cwd; the sh writer, which cannot, leaves out a
    // field a nested object comes before, and the cwd= header (the hook's own folder) stands in.
    expect(perm.cwd).toBe(w.sh ? dir : '/w/p');
    const start = all.find((e) => e.event.event === 'start')!.event;
    expect(start.session).toBe(w.sh ? 'env-2' : 'real2');
  });

  it('keeps only the fields the hub reads: never prompts, tool input or output, or the last message', async () => {
    const secret = 'sk-live-PRIVATE-1';
    run(w, 'codex', 'prompt', payload({ hook_event_name: 'UserPromptSubmit', prompt: `use API_KEY=${secret}` }));
    run(w, 'codex', 'permission', payload({ transcript_path: '/t/x.jsonl', tool_name: 'Write', tool_input: { file_path: '/w/.env', content: `DB_PASSWORD=${secret}` } }));
    run(w, 'codex', 'stop', payload({ last_assistant_message: `the key is ${secret}`, transcript_path: '/t/x.jsonl' }));
    run(w, 'claude', 'notify', payload({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash', transcript_path: '/t/x.jsonl' }));
    const all = await events();
    expect(all.map((e) => e.event.event).sort()).toEqual(['notify', 'permission', 'prompt', 'stop']);
    for (const e of all) {
      expect(e.text).not.toContain(secret);
      expect(e.text).not.toContain('transcript');
    }
    const by = (ev: string) => all.find((e) => e.event.event === ev)!.event;
    expect(by('prompt').payload).toEqual({ session_id: 'sess-1', cwd: '/work/p' });
    expect(by('permission').payload).toEqual({ session_id: 'sess-1', cwd: '/work/p', tool_name: 'Write' });
    expect(hookEventState('permission', by('permission').payload)).toEqual({ state: 'needs-permission', waitingFor: 'permission to use Write' });
    expect(by('stop').payload).toEqual({ session_id: 'sess-1', cwd: '/work/p' });
    expect(by('notify').payload).toEqual({ session_id: 'sess-1', cwd: '/work/p', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  });

  it('leaves out a field it cannot copy exactly (an escape in a cwd), and keeps a message up to its escape', async () => {
    run(w, 'codex', 'start', JSON.stringify({ session_id: 'sess-1', cwd: '/work/"quoted"' }));
    run(w, 'claude', 'notify', JSON.stringify({ session_id: 'sess-1', notification_type: 'idle_prompt', message: 'Waiting for "you"' }));
    const all = await events();
    const start = all.find((e) => e.event.event === 'start')!;
    const notify = all.find((e) => e.event.event === 'notify')!;
    if (w.sh) {
      // The cwd= header ($PWD) stands in.
      expect(start.event.cwd).toContain('sudocade-hook-writer-');
      expect(start.event.payload).toEqual({ session_id: 'sess-1' });
      expect(notify.event.payload).toEqual({ session_id: 'sess-1', notification_type: 'idle_prompt', message: 'Waiting for ' });
    } else {
      expect(start.event.payload).toEqual({ session_id: 'sess-1', cwd: '/work/"quoted"' });
      expect(notify.event.payload).toEqual({ session_id: 'sess-1', notification_type: 'idle_prompt', message: 'Waiting for "you"' });
    }
  });

  it(`writes nothing more while over ${INBOX_LIMITS.writerMaxFiles} events wait (no hub is emptying the inbox)`, async () => {
    const inbox = join(home, 'inbox');
    await mkdir(inbox, { recursive: true, mode: 0o700 });
    for (let i = 0; i <= INBOX_LIMITS.writerMaxFiles; i++) await writeFile(join(inbox, `1700000000-${i}-codex-start.evt`), 'agent=codex\nevent=start\n--\n{}\n');
    const r = run(w, 'codex', 'prompt', payload({}));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('{}\n');
    expect((await readdir(inbox)).length).toBe(INBOX_LIMITS.writerMaxFiles + 1);
  });

  it('never writes outside the home for an unsafe session id', async () => {
    run(w, 'codex', 'permission', '{"session_id":"../../escape"}');
    run(w, 'codex', 'permission', '{"session_id":"x/y"}');
    expect(existsSync(join(home, 'escape'))).toBe(false);
    expect(existsSync(join(dir, 'escape'))).toBe(false);
    expect(existsSync(join(home, 'pending'))).toBe(false);
  });

  it('skips Sudocade-internal sessions, unknown agents and events, and Claude sessions its mod reports', async () => {
    const silent: [string, string, Record<string, string>][] = [
      ['codex', 'prompt', { SUDOCADE_INTERNAL: '1' }],
      // The legacy classic games' Claude opponent (an older build sets only this).
      ['claude', 'start', { CLAUDE_GAME_INTERNAL: '1' }],
      ['gemini', 'prompt', {}],
      ['codex', 'reboot', {}],
      ['', '', {}],
      ['claude', 'prompt', { SUDOCADE_CLAUDE_MOD: '777', CLAUDE_PID: '777' }],
    ];
    for (const [agent, event, extra] of silent) {
      const r = run(w, agent, event, payload({}), extra);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('{}\n');
      expect(r.stderr).toBe('');
    }
    expect(await events()).toEqual([]);
    // SUDOCADE_INTERNAL=0 is "not internal"; another process's mod marker does not count.
    run(w, 'codex', 'prompt', payload({}), { SUDOCADE_INTERNAL: '0' });
    run(w, 'claude', 'prompt', payload({}), { SUDOCADE_CLAUDE_MOD: '777', CLAUDE_PID: '778' });
    expect((await events()).map((e) => e.event.agent).sort()).toEqual(['claude', 'codex']);
  });

  it("records CLAUDE_PID as a Claude session's process, and the parent otherwise", async () => {
    run(w, 'claude', 'stop', payload({}), { CLAUDE_PID: '4242' });
    run(w, 'codex', 'stop', payload({}), { CLAUDE_PID: '4242' });
    run(w, 'claude', 'prompt', payload({}), { CLAUDE_PID: 'x1' });
    const by = Object.fromEntries((await events()).map((e) => [`${e.event.agent}-${e.event.event}`, e.event.ppid]));
    expect(by).toEqual({ 'claude-stop': 4242, 'codex-stop': process.pid, 'claude-prompt': process.pid });
  });

  it('looks up no agent pid outside Windows', async () => {
    run(w, 'codex', 'start', payload({}));
    const [e] = await events();
    if (!WIN) expect(header(e!.text, 'agentpid')).toBeUndefined();
  });

  it.skipIf(WIN)('drops a cwd or terminal variable that holds a newline', async () => {
    const odd = join(dir, 'a\nb');
    await mkdir(odd);
    // (bash sets TERM=dumb when it is unset, so the test sets it.)
    run(w, 'codex', 'start', '{"session_id":"nl"}', { TERM: 'xterm-256color', TERM_PROGRAM: 'x\ncwd=/evil' }, odd);
    const [e] = await events();
    expect(e!.event.cwd).toBeUndefined();
    expect(e!.event.env).toEqual({ TERM: 'xterm-256color' });
  });

  it.skipIf(WIN || ROOT_USER)('exits 0 with nothing on stderr when pending/ and inbox/ are read-only', async () => {
    await mkdir(join(home, 'pending'), { recursive: true });
    await mkdir(join(home, 'inbox'), { recursive: true });
    chmodSync(join(home, 'pending'), 0o500);
    chmodSync(join(home, 'inbox'), 0o500);
    for (const ev of ['permission', 'tool', 'notify', 'stop', 'prompt', 'start', 'end']) {
      const r = run(w, 'codex', ev, payload({ tool_name: 'Bash' }));
      expect([ev, r.status, r.stderr]).toEqual([ev, 0, '']);
      expect(r.stdout).toBe(ev === 'permission' ? '' : '{}\n');
    }
    // A home that cannot be created at all is the same.
    chmodSync(join(home, 'inbox'), 0o700);
    chmodSync(join(home, 'pending'), 0o700);
    await rm(home, { recursive: true });
    await mkdir(home, { mode: 0o500 });
    for (const ev of ['permission', 'stop']) {
      const r = run(w, 'codex', ev, payload({}));
      expect([ev, r.status, r.stderr]).toEqual([ev, 0, '']);
    }
    chmodSync(home, 0o700);
  });

  it('runs fast', () => {
    const times: number[] = [];
    for (let i = 0; i < 7; i++) times.push(run(w, 'codex', 'stop', payload({})).ms);
    times.sort((a, b) => a - b);
    const median = times[3]!;
    // About 7-15 ms for sh and 25 ms for Node on a laptop; the bounds leave room for a busy CI machine.
    expect(median).toBeLessThan((w.sh ? 150 : 600) * TIME_SLACK);
  });
});

describe('the same input gives the same record from every writer', () => {
  /** One hook call: who, which event, its stdin, and the variables it adds. */
  type Step = readonly [agent: string, event: HookEvent, input: string, extra?: Record<string, string>];
  /** What the hub would take from a run: each event's record fields, then each pending marker. */
  type Seen = { readonly events: unknown[]; readonly markers: string[] };

  const sudocade: Writer = { name: '`sudocade report`', sh: false, argv: () => [] };
  const writers: Writer[] = [...(SHELLS.length > 0 ? [{ name: 'sh writer', sh: true, argv: (a: string, e: string) => [SHELLS[0]!, SH, a, e] }] : []), NODE_WRITER, sudocade];

  async function runSudocade(agent: string, event: string, input: string, extra: Record<string, string>): Promise<void> {
    const stdin = new PassThrough();
    stdin.end(input);
    const ctx = { env: { ...baseEnv(), ...extra }, platform: process.platform, cwd: dir, self: [], version: '0.0.0-test', io: { out: () => undefined, err: () => undefined } };
    await runReport({ agent, event, args: [] }, ctx, { stdin, pid: process.pid + 1, ppid: process.pid, homedir: dir });
  }

  async function play(w: Writer, steps: readonly Step[]): Promise<Seen> {
    await rm(home, { recursive: true, force: true });
    const seen: Seen = { events: [], markers: [] };
    const done = new Set<string>();
    for (const [agent, event, input, extra = {}] of steps) {
      const env = { TERM: 'xterm-256color', TERM_PROGRAM: 'ghostty', ...extra };
      if (w === sudocade) await runSudocade(agent, event, input, env);
      else run(w, agent, event, input, env);
      // What this step wrote (or '-' for nothing), in step order.
      const fresh = (await events()).filter((e) => !done.has(e.name));
      for (const { name, event: e } of fresh) {
        done.add(name);
        seen.events.push({ agent: e.agent, event: e.event, session: e.session, cwd: e.cwd, ppid: e.ppid, env: e.env, state: hookEventState(e.event, e.payload) });
      }
      if (fresh.length === 0) seen.events.push('-');
      const pending = join(home, 'pending');
      seen.markers.push(existsSync(pending) ? (await readdir(pending)).sort().join(',') : '');
    }
    return seen;
  }

  const p = (fields: Record<string, unknown>) => JSON.stringify({ session_id: 's1', cwd: dir, ...fields });
  const table: [string, () => Step[]][] = [
    ['a plain prompt and stop', () => [['codex', 'prompt', p({ prompt: 'hello' })], ['codex', 'stop', p({ last_assistant_message: 'done' })]]],
    ['a permission, its notification, the tool, then a stop', () => [
      ['claude', 'permission', p({ tool_name: 'Bash', tool_input: { command: 'ls' } })],
      ['claude', 'notify', p({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })],
      ['claude', 'tool', p({ tool_name: 'Bash' })],
      ['claude', 'tool', p({ tool_name: 'Bash' })],
      ['claude', 'stop', p({})],
    ]],
    ['a permission cleared by a new session start', () => [['codex', 'permission', p({ tool_name: 'apply_patch' })], ['codex', 'start', p({ source: 'resume' })]]],
    ['a tool_input with its own cwd before the real one', () => [['codex', 'permission', JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_input: { cwd: '/evil' }, cwd: dir })]]],
    ['no id in the payload: the environment names the session', () => [['codex', 'start', '{}', { CODEX_THREAD_ID: 'th-env' }], ['claude', 'prompt', 'cut {"prompt":"aaa', { CLAUDE_CODE_SESSION_ID: 'cl-env' }]]],
    ["Claude's own pid", () => [['claude', 'stop', p({}), { CLAUDE_PID: '4242' }]]],
    ['nothing to key, internal, or reported by the mod', () => [
      ['codex', 'stop', '{}'],
      ['codex', 'prompt', p({}), { SUDOCADE_INTERNAL: '1' }],
      ['claude', 'prompt', p({}), { SUDOCADE_CLAUDE_MOD: '9', CLAUDE_PID: '9' }],
    ]],
  ];

  it.each(table)('%s', async (_name, steps) => {
    const results: [string, Seen][] = [];
    for (const w of writers) results.push([w.name, await play(w, steps())]);
    const [first, ...rest] = results;
    for (const [name, seen] of rest) expect({ writer: name, ...seen }).toEqual({ writer: name, ...first![1] });
    for (const [, seen] of results) expect(JSON.stringify(seen)).not.toContain('evil');
  });
});

describe('the Windows agent pid lookup (Node writer)', () => {
  type Row = { pid: number; ppid: number; name: string };
  interface WriterModule {
    resolveAgentPid(startPid: number, lookup: (pid: number) => Row[]): number | undefined;
    parseProcessLines(text: string): Row[];
    AGENT_PID_SCRIPT: string;
    AGENT_PID_TIMEOUT_MS: number;
  }
  const load = async (): Promise<WriterModule> => (await import(pathToFileURL(MJS).href)) as WriterModule;
  const chain = (...rows: [number, number, string][]) => () => rows.map(([pid, ppid, name]) => ({ pid, ppid, name }));

  it('finds the first codex, claude or node process above cmd.exe and the console host', async () => {
    const { resolveAgentPid } = await load();
    // codex.exe -> cmd.exe (running sudocade-report.cmd) -> node.exe (the writer, whose parent is 100)
    expect(resolveAgentPid(100, chain([100, 90, 'cmd.exe'], [90, 80, 'codex.exe'], [80, 1, 'node.exe']))).toBe(90);
    // An npm-installed Claude through Git Bash: node.exe -> bash.exe -> sh.exe
    expect(resolveAgentPid(100, chain([100, 95, 'sh.exe'], [95, 90, 'bash.exe'], [90, 1, 'node.exe']))).toBe(90);
    expect(resolveAgentPid(100, chain([100, 99, 'cmd.exe'], [99, 98, 'conhost.exe'], [98, 97, 'pwsh.exe'], [97, 1, 'claude.exe']))).toBe(97);
    expect(resolveAgentPid(100, chain([100, 1, 'C:\\Program Files\\Codex\\codex.exe']))).toBe(100);
  });

  it('never takes a shell, a console host or an unrelated process, and gives up on a broken chain', async () => {
    const { resolveAgentPid } = await load();
    expect(resolveAgentPid(100, chain([100, 90, 'cmd.exe'], [90, 1, 'explorer.exe']))).toBeUndefined();
    expect(resolveAgentPid(100, chain([100, 90, 'cmd.exe']))).toBeUndefined();
    expect(resolveAgentPid(100, chain([100, 0, 'cmd.exe']))).toBeUndefined();
    expect(resolveAgentPid(100, chain([100, 90, 'cmd.exe'], [90, 100, 'conhost.exe']))).toBeUndefined();
    expect(resolveAgentPid(100, chain(...Array.from({ length: 12 }, (_, i): [number, number, string] => [100 - i, 99 - i, 'cmd.exe']), [88, 1, 'codex.exe']))).toBeUndefined();
    expect(resolveAgentPid(100, () => [])).toBeUndefined();
    expect(resolveAgentPid(0, chain([0, 0, 'codex.exe']))).toBeUndefined();
    expect(
      resolveAgentPid(100, () => {
        throw new Error('powershell missing');
      }),
    ).toBeUndefined();
  });

  it('reads the lookup output and keeps the pid out of the script', async () => {
    const { parseProcessLines, AGENT_PID_SCRIPT, AGENT_PID_TIMEOUT_MS } = await load();
    expect(parseProcessLines('100\t90\tcmd.exe\r\n90\t80\tcodex.exe\r\n\r\nnoise\n')).toEqual([
      { pid: 100, ppid: 90, name: 'cmd.exe' },
      { pid: 90, ppid: 80, name: 'codex.exe' },
    ]);
    // A constant script: the pid travels in an environment variable, checked as an integer.
    expect(AGENT_PID_SCRIPT).toContain('$env:SUDOCADE_ARG_PID');
    expect(AGENT_PID_SCRIPT).not.toMatch(/\$\{/);
    expect(AGENT_PID_TIMEOUT_MS).toBeLessThanOrEqual(1500);
    // Only the start event of a session pays for it, and only on Windows.
    expect(readFileSync(MJS, 'utf8')).toMatch(/platform === 'win32' && event === 'start'/);
  });

  it.runIf(WIN)('writes agentpid= on start from the real lookup, never a wrong pid', async () => {
    const r = run(NODE_WRITER, 'codex', 'start', payload({}));
    expect(r.status).toBe(0);
    const [e] = await events();
    // The writer's parent is this test's node.exe: the lookup finds it, or (timed out) nothing.
    expect([undefined, String(process.pid)]).toContain(header(e!.text, 'agentpid'));
    run(NODE_WRITER, 'codex', 'stop', payload({}));
    const stop = (await events()).find((x) => x.event.event === 'stop')!;
    expect(header(stop.text, 'agentpid')).toBeUndefined();
  });
});

describe.skipIf(WIN)('the hook commands as the agents run them', () => {
  it('Codex: `$SHELL -lc` with PLUGIN_ROOT set', async () => {
    const file = JSON.parse(readFileSync(join(ROOT, 'plugin-codex', 'hooks', 'codex-hooks.json'), 'utf8')) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    const command = file.hooks.UserPromptSubmit![0]!.hooks[0]!.command;
    const r = spawnSync('/bin/sh', ['-c', command], { input: payload({}), env: { PATH: '/usr/bin:/bin', HOME: dir, SUDOCADE_HOME: home, PLUGIN_ROOT: join(ROOT, 'plugin-codex') }, encoding: 'utf8' });
    expect(r.stdout).toBe('{}\n');
    expect((await events()).map((e) => [e.event.agent, e.event.event])).toEqual([['codex', 'prompt']]);
  });

  it('Claude: ${CLAUDE_PLUGIN_ROOT} substituted, then run by the shell', async () => {
    const file = JSON.parse(readFileSync(join(ROOT, 'plugin', 'hooks', 'hooks.json'), 'utf8')) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    const command = file.hooks.Stop![0]!.hooks[0]!.command.replaceAll('${CLAUDE_PLUGIN_ROOT}', join(ROOT, 'plugin'));
    const r = spawnSync('/bin/sh', ['-c', command], { input: payload({}), env: { PATH: '/usr/bin:/bin', HOME: dir, SUDOCADE_HOME: home }, encoding: 'utf8' });
    expect(r.stdout).toBe('{}\n');
    expect((await events()).map((e) => [e.event.agent, e.event.event])).toEqual([['claude', 'stop']]);
  });
});

describe.skipIf(WIN)('sh writer on Windows (Git Bash)', () => {
  it('hands over to the Node writer', async () => {
    const r = spawnSync('/bin/sh', [SH, 'codex', 'prompt'], { input: payload({}), env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, SUDOCADE_HOME: home, OS: 'Windows_NT' }, encoding: 'utf8' });
    expect(r.stdout).toBe('{}\n');
    const [e] = await events();
    // The Node writer is the one that ran (the sh writer writes ppid= of its own shell parent).
    expect(e!.event).toMatchObject({ agent: 'codex', event: 'prompt', session: 'sess-1' });
    expect(e!.event.ts).toBeTypeOf('number');
  });
});

describe.runIf(WIN)('Windows: the .cmd wrapper as Codex runs it', () => {
  it('runs the Node writer through cmd.exe and writes the inbox event', async () => {
    const file = JSON.parse(readFileSync(join(ROOT, 'plugin-codex', 'hooks', 'codex-hooks.json'), 'utf8')) as { hooks: Record<string, { hooks: { commandWindows: string }[] }[]> };
    const command = file.hooks.Stop![0]!.hooks[0]!.commandWindows;
    const comspec = process.env.ComSpec ?? 'cmd.exe';
    const r = spawnSync(comspec, ['/d', '/s', '/c', `"${command}"`], {
      input: payload({}),
      env: { ...baseEnv(), PLUGIN_ROOT: join(ROOT, 'plugin-codex') },
      encoding: 'utf8',
      windowsVerbatimArguments: true,
      timeout: 20_000,
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('{}');
    expect((await events()).map((e) => [e.event.agent, e.event.event, e.event.session])).toEqual([['codex', 'stop', 'sess-1']]);
    expect(existsSync(CMD)).toBe(true);
  });

  it('prints nothing for permission, through cmd.exe too', async () => {
    const r = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${CMD}" codex permission"`], { input: payload({ tool_name: 'Bash' }), env: baseEnv(), encoding: 'utf8', windowsVerbatimArguments: true, timeout: 20_000 });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(marker('codex', 'sess-1')).toBe(true);
  });
});

describe('writer sources', () => {
  const sh = readFileSync(SH, 'utf8');
  const mjs = readFileSync(MJS, 'utf8');

  it('ship identical copies in both plugins', () => {
    for (const name of ['sudocade-report', 'sudocade-report.mjs', 'sudocade-report.cmd']) {
      expect(readFileSync(join(ROOT, 'plugin-codex', 'bin', name), 'utf8')).toBe(readFileSync(join(ROOT, 'plugin', 'libexec', name), 'utf8'));
    }
  });

  it.skipIf(WIN)('ship the sh writer executable', () => {
    for (const path of [SH, join(ROOT, 'plugin-codex', 'bin', 'sudocade-report')]) expect(statSync(path).mode & 0o111).toBe(0o111);
  });

  it('use the canonical home resolution, payload limits and terminal whitelist', () => {
    expect(sh).toContain(SUDOCADE_HOME_SH);
    const shLimits: Record<string, number> = {};
    for (const m of sh.matchAll(/^\s+([a-z |]+)\) limit=(\d+) ;;$/gm)) for (const ev of m[1]!.split('|')) shLimits[ev.trim()] = Number(m[2]);
    expect(shLimits).toEqual({ ...INBOX_PAYLOAD_LIMITS });
    const mjsLimits = JSON.parse(/const LIMITS = (\{[^}]+\})/.exec(mjs)![1]!.replace(/(\w+):/g, '"$1":')) as Record<string, number>;
    expect(mjsLimits).toEqual({ ...INBOX_PAYLOAD_LIMITS });
    expect(Object.keys(INBOX_PAYLOAD_LIMITS).sort()).toEqual([...HOOK_EVENTS].sort());
    const shKeys = /for k in ([^;]+); do/.exec(sh)![1]!.replace(/\\\n/g, ' ').trim().split(/\s+/);
    expect(shKeys).toEqual([...TERMINAL_ENV_KEYS]);
    const mjsKeys = [.../const TERMINAL_ENV_KEYS = \[([^\]]+)\]/.exec(mjs)![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(mjsKeys).toEqual([...TERMINAL_ENV_KEYS]);
    expect(sh).toContain(`[ "$#" -le ${INBOX_LIMITS.writerMaxFiles} ] || exit 0`);
    expect(mjs).toContain(`const MAX_WAITING_EVENTS = ${INBOX_LIMITS.writerMaxFiles};`);
  });

  it('keep stderr closed in the sh writer and never redirect a special built-in', () => {
    expect(sh).toMatch(/^exec 2>\/dev\/null$/m);
    expect(sh).not.toMatch(/^\s*: *>/m);
  });

  it('the Windows wrapper is CRLF, quiet and always exits 0', () => {
    const cmd = readFileSync(join(ROOT, 'plugin', 'libexec', 'sudocade-report.cmd'), 'utf8');
    expect(cmd.split('\n').slice(0, -1).every((line) => line.endsWith('\r'))).toBe(true);
    expect(cmd).toContain('node "%~dp0sudocade-report.mjs" %*');
    expect(cmd.trimEnd().endsWith('exit /b 0')).toBe(true);
  });
});
