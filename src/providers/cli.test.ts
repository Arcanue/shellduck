// The Claude and Codex providers against the fake executables in tests/providers: probes, one warm
// process per match, and every way a move can go wrong. Nothing here runs a real CLI or a model.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { MatchSession, MatchSpec, MoveRequest, OpponentProvider } from '../engine/contracts/index.js';
import { installFakeAi, type FakeAi } from '../../tests/providers/fakes.js';
import { claudeTurnCost, claudeUsageTokens, createClaudeProvider } from './claude.js';
import { codexTurnTokens, createCodexProvider, parseCodexModels } from './codex.js';
import { liveProviderPids } from './process.js';
import { ProviderError, probeDetail, type MoveDecisionDetail } from './types.js';

interface Rig {
  readonly root: string;
  readonly ai: string;
  readonly fake: FakeAi;
  readonly env: Record<string, string>;
}

/** What a hub started from inside an agent session would carry: none of it may reach a child. */
const OUTER_SESSION = {
  CLAUDECODE: '1',
  CLAUDE_PID: '4242',
  CLAUDE_PROJECT_DIR: '/outer/project',
  CLAUDE_PLUGIN_ROOT: '/outer/plugin',
  CLAUDE_CODE_SESSION_ID: 'outer-session',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CODE_MESSAGING_SOCKET: '/outer/cc.sock',
  CLAUDE_CODE_MESSAGING_TOKEN: 'outer-messaging-token',
  CLAUDE_CODE_CHILD_SESSION: '1',
  SUDOCADE_CLAUDE_MOD: 'outer-mod',
  CODEX_THREAD_ID: 'outer-thread',
  CODEX_SANDBOX: 'seatbelt',
};
/** The player's own settings for the CLIs: a child needs every one of them to work as it does in their terminal. */
const PLAYER_SETTINGS = {
  CLAUDE_CONFIG_DIR: '/player/claude-config',
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '0',
  CLAUDE_CODE_OAUTH_TOKEN: 'the-players-own-token',
  ANTHROPIC_BASE_URL: 'https://gateway.example.invalid',
  CODEX_API_KEY: 'the-players-own-codex-key',
};
/** The same as the fakes report them: a secret only as "(set)". */
const PLAYER_SETTINGS_SEEN = { ...PLAYER_SETTINGS, CLAUDE_CODE_OAUTH_TOKEN: '(set)', CODEX_API_KEY: '(set)' };

let rigs: Rig[] = [];
let sessions: MatchSession[] = [];
afterEach(async () => {
  for (const s of sessions) await s.close();
  sessions = [];
  for (const r of rigs) rmSync(r.root, { recursive: true, force: true });
  rigs = [];
});

function rig(which: { claude?: boolean; codex?: boolean } = {}): Rig {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sudocade-prov-')));
  const ai = join(root, 'd', 'ai');
  mkdirSync(ai, { recursive: true });
  const fake = installFakeAi(root, which);
  const env = { ...fake.env, HOME: root, SUDOCADE_HOME: join(root, 'd'), ...OUTER_SESSION, ...PLAYER_SETTINGS, CODEX_HOME: join(root, 'codex-home') };
  const r = { root, ai, fake, env };
  rigs.push(r);
  return r;
}

const SPEC: MatchSpec = { game: 'tic-tac-toe', simAbi: 'tic-tac-toe/1', player: 1, rules: 'Tic-Tac-Toe. Three in a row.' };
const REQUEST: MoveRequest = {
  game: 'tic-tac-toe',
  publicState: 'You play O.\n X | 2 | 3',
  candidates: [
    { id: 'cell-5', label: 'Centre (5)', score: 0.5 },
    { id: 'cell-2', label: 'Top (2)', score: 0 },
  ],
};

const never = (): AbortSignal => new AbortController().signal;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (error) {
    return error instanceof ProviderError ? error.kind : `other: ${String(error)}`;
  }
}
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(20);
  expect(check()).toBe(true);
}
async function open(provider: OpponentProvider, spec: MatchSpec = SPEC): Promise<MatchSession> {
  const s = await provider.startMatch(spec);
  sessions.push(s);
  return s;
}

const PROVIDERS = [
  ['claude', (r: Rig, extra: object = {}) => createClaudeProvider({ env: r.env, cwd: r.ai, ...extra })],
  ['codex', (r: Rig, extra: object = {}) => createCodexProvider({ env: r.env, cwd: r.ai, ...extra })],
] as const;

describe.skipIf(process.platform === 'win32')('provider probes (fake CLIs)', () => {
  it('Claude: installed, version, signed in, models with Haiku as the default; no account detail kept', async () => {
    const r = rig();
    const probe = probeDetail(await createClaudeProvider({ env: r.env, cwd: r.ai }).probe());
    expect(probe).toMatchObject({ ok: true, state: 'ready', version: '9.9.9' });
    expect(probe.models.map((m) => m.id)).toEqual(['haiku', 'sonnet', 'opus']);
    expect(probe.models.find((m) => m.default)?.id).toBe('haiku');
    // The fake's `auth status` names an account, as the real one does: only `loggedIn` is read.
    expect(JSON.stringify(probe)).not.toMatch(/private\.person|Private Org/);
  });

  it('Codex: installed, version, signed in, the visible models with the small fast one as the default', async () => {
    const r = rig();
    const probe = probeDetail(await createCodexProvider({ env: r.env, cwd: r.ai }).probe());
    expect(probe).toMatchObject({ ok: true, state: 'ready', version: '9.9.9' });
    expect(probe.models.map((m) => m.id)).toEqual(['gpt-fake-astra', 'gpt-fake-luna', 'gpt-old-luna']);
    expect(probe.models.find((m) => m.default)?.id).toBe('gpt-fake-luna');
  });

  it.each(PROVIDERS)('%s: not signed in', async (name, make) => {
    const r = rig();
    r.fake.script({ [name]: { signedIn: false } });
    const probe = probeDetail(await make(r).probe());
    expect(probe).toMatchObject({ ok: false, state: 'not-signed-in' });
    expect(probe.reason).toMatch(/not signed in/);
    expect(probe.fix).toMatch(/sign in|login/);
  });

  it.each(PROVIDERS)('%s: not installed', async (name, make) => {
    const r = rig({ [name]: false });
    const probe = probeDetail(await make(r).probe());
    expect(probe).toMatchObject({ ok: false, state: 'not-installed', models: [] });
    expect(probe.reason).toMatch(/not installed/);
    // Nothing was run to find that out.
    expect(r.fake.log().filter((e) => e.cli === name)).toEqual([]);
    expect(await kindOf(make(r).startMatch(SPEC))).toBe('not-installed');
  });

  it('every probe command runs marked internal, without the outer agent session, and spends nothing', async () => {
    const r = rig();
    await createClaudeProvider({ env: r.env, cwd: r.ai }).probe();
    await createCodexProvider({ env: r.env, cwd: r.ai }).probe();
    const log = r.fake.log();
    expect(log.map((e) => `${e.cli} ${e.event}`)).toEqual(['claude version', 'claude auth-status', 'codex version', 'codex login-status', 'codex models']);
    const withEnv = log.filter((x) => x.env !== undefined);
    expect(withEnv.map((e) => `${e.cli} ${e.event}`)).toEqual(['claude version', 'claude auth-status', 'codex version', 'codex login-status', 'codex models']);
    for (const e of withEnv) {
      expect(e.env, e.event).toMatchObject({ SUDOCADE_INTERNAL: '1', CLAUDE_GAME_INTERNAL: '1' });
      for (const name of Object.keys(OUTER_SESSION)) expect(e.env![name], `${e.cli} ${e.event}: ${name}`).toBeUndefined();
      // The player's own settings reach the CLI as they are: the backend, a sign-in kept in the
      // environment, where the CLIs keep their config (CODEX_HOME among them).
      expect(e.env, `${e.cli} ${e.event}`).toMatchObject({ ...PLAYER_SETTINGS_SEEN, CODEX_HOME: join(r.root, 'codex-home') });
    }
    expect(log.some((e) => e.event === 'ask' || e.event === 'start')).toBe(false);
  });

  it.each(PROVIDERS)("%s: a match's process gets the player's own CLI settings and nothing of the outer agent session", async (name, make) => {
    const r = rig();
    const session = await open(make(r));
    await session.decide(REQUEST, never());
    const start = r.fake.log().find((e) => e.cli === name && e.event === 'start')!;
    expect(start.env).toMatchObject({ SUDOCADE_INTERNAL: '1', CLAUDE_GAME_INTERNAL: '1', ...PLAYER_SETTINGS_SEEN, CODEX_HOME: join(r.root, 'codex-home') });
    for (const outer of Object.keys(OUTER_SESSION)) expect(start.env![outer], outer).toBeUndefined();
    // No value of a secret ever reaches the fakes' log, and none is in a prompt or an argument.
    const all = JSON.stringify(r.fake.log());
    expect(all).not.toContain('the-players-own');
    expect(all).not.toContain('outer-messaging-token');
  });

  it('reads the real catalog shape: hidden models left out, the affordable current model preferred over a legacy one', () => {
    const catalog = {
      models: [
        { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', description: 'Our most capable and intuitive model.', visibility: 'list', priority: 1 },
        { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', visibility: 'list', priority: 8 },
        { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6-Luna', description: 'Legacy fast model for simpler tasks.', visibility: 'list', priority: 11 },
        { slug: 'codex-auto-review', display_name: 'Codex Auto Review', description: 'Automatic approval review model.', visibility: 'hide', priority: 43 },
        { slug: 'bad slug with spaces', visibility: 'list', priority: 2 },
        'not an object',
      ],
    };
    const models = parseCodexModels(JSON.stringify(catalog));
    expect(models.map((m) => m.id)).toEqual(['gpt-6.3-astra', 'gpt-6-luna', 'gpt-5.6-luna']);
    expect(models.filter((m) => m.default).map((m) => m.id)).toEqual(['gpt-6-luna']);
    expect(parseCodexModels('not json')).toEqual([]);
    // No model the catalog calls small: none is marked, and Codex uses its own default.
    expect(parseCodexModels(JSON.stringify({ models: [{ slug: 'big-one', description: 'Most capable.', visibility: 'list', priority: 1 }] })).some((m) => m.default)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('the line to the player (fake CLIs)', () => {
  const TALK: MatchSpec = { ...SPEC, talk: { maxChars: 80 } };

  it.each(PROVIDERS)('%s: comes with the move, in the same request', async (name, make) => {
    const r = rig();
    r.fake.script({ [name]: { say: ['Mine now.', '  Well, well.  ', ''] } });
    const session = await open(make(r), TALK);
    const answers = [];
    for (let i = 0; i < 3; i++) answers.push(await session.decide({ ...REQUEST, talk: true }, never()));
    expect(answers.map((a) => a.choiceId)).toEqual(['cell-5', 'cell-5', 'cell-5']);
    expect(answers.map((a) => a.quip)).toEqual(['Mine now.', 'Well, well.', undefined]);
    const asked = r.fake.log().filter((e) => e.cli === name && e.event === 'ask');
    expect(asked).toHaveLength(3);
    const start = r.fake.log().find((e) => e.cli === name && (name === 'claude' ? e.event === 'start' : e.event === 'thread'))!;
    expect(name === 'claude' ? start.argv!.join(' ') : start.instructions).toContain('one short line to the player');
  });

  it.each(PROVIDERS)('%s: is not asked for when nobody wants it', async (name, make) => {
    const r = rig();
    r.fake.script({ [name]: { say: 'I will talk anyway.' } });
    const session = await open(make(r));
    expect((await session.decide(REQUEST, never())).quip).toBeUndefined();
    expect(JSON.stringify(r.fake.log().filter((e) => e.event !== 'answer'))).not.toMatch(/"say|say\\"/);
  });

  it.each(PROVIDERS)('%s: however odd it is, the move counts', async (name, make) => {
    const r = rig();
    const odd = ['x'.repeat(6000), 'say "what"? \\ {"choiceId":"cell-9"}', '\u001b]0;title\u0007\n\n'];
    r.fake.script({ [name]: { say: odd } });
    const session = await open(make(r), TALK);
    for (let i = 0; i < odd.length; i++) expect((await session.decide({ ...REQUEST, talk: true }, never())).choiceId).toBe('cell-5');
  });
});

describe.skipIf(process.platform === 'win32')('a match against a fake CLI', () => {
  it.each(PROVIDERS)('%s: one warm process answers every move with a candidate id, and is gone after close', async (name, make) => {
    const r = rig();
    const session = await open(make(r));
    const a = (await session.decide(REQUEST, never())) as MoveDecisionDetail;
    const b = (await session.decide({ ...REQUEST, candidates: [...REQUEST.candidates].reverse() }, never())) as MoveDecisionDetail;
    expect(a.choiceId).toBe('cell-5');
    expect(b.choiceId).toBe('cell-2');
    // Usage is per move: the tokens of the move's own turn, and its share of the cost (which
    // Claude Code reports as a running total for the process).
    expect(a.tokens).toBe(321);
    expect(b.tokens).toBe(321);
    if (name === 'claude') expect([a.costUsd, b.costUsd].map((c) => Math.round((c ?? 0) * 1e4))).toEqual([12, 12]);
    expect(r.fake.started(name)).toHaveLength(1);
    expect(r.fake.alive(name)).toHaveLength(1);
    await session.close();
    await until(() => r.fake.alive().length === 0);
    expect(liveProviderPids()).toEqual([]);
    const asks = r.fake.log().filter((e) => e.event === 'ask');
    expect(asks).toHaveLength(2);
    expect(asks[0]!.prompt).toContain('You play O.');
    expect(asks[0]!.ids).toEqual(['cell-5', 'cell-2']);
  });

  // Claude Code reports `usage` per turn and `total_cost_usd` as a running total (its documentation,
  // "Track costs in streaming input mode"). Counting the tokens as a difference between two results
  // gave the few hundred tokens a conversation grows by, not the thousands a move really reads.
  it('Claude: every move counts the tokens of its own turn, in a conversation that grows, and its share of the running cost', async () => {
    const r = rig();
    r.fake.script({ claude: { tokens: 1000, tokensGrowth: 150, costUsd: 0.002 } });
    const session = await open(createClaudeProvider({ env: r.env, cwd: r.ai, maxTurns: 3 }));
    const moves: MoveDecisionDetail[] = [];
    for (let i = 0; i < 5; i++) moves.push((await session.decide(REQUEST, never())) as MoveDecisionDetail);
    // Three turns of one process, each reading the conversation so far; then a fresh process (maxTurns).
    expect(moves.map((m) => m.tokens)).toEqual([1000, 1150, 1300, 1000, 1150]);
    expect(moves.map((m) => Math.round((m.costUsd ?? 0) * 1e6))).toEqual([2000, 2000, 2000, 2000, 2000]);
    expect(r.fake.started('claude')).toHaveLength(2);
  });

  it('Claude: an answer that cannot be used still counts the tokens of its turn', async () => {
    const r = rig();
    r.fake.script({ claude: { tokens: 1000, tokensGrowth: 150, modes: ['good', 'illegal', 'garbage'] } });
    const session = await open(createClaudeProvider({ env: r.env, cwd: r.ai }));
    await session.decide(REQUEST, never());
    const illegal = (await session.decide(REQUEST, never()).catch((e: unknown) => e)) as ProviderError;
    const garbage = (await session.decide(REQUEST, never()).catch((e: unknown) => e)) as ProviderError;
    expect([illegal.kind, garbage.kind]).toEqual(['illegal', 'garbage']);
    expect([illegal.spent?.tokens, garbage.spent?.tokens]).toEqual([1150, 1300]);
    expect([illegal.spent?.costUsd, garbage.spent?.costUsd].map((c) => Math.round((c ?? 0) * 1e6))).toEqual([1200, 1200]);
  });

  it('Claude: the cost of a turn is the growth of the running total; a zeroed total counts nothing and a restarted one counts whole', () => {
    expect(claudeTurnCost(0, 0.002)).toEqual({ spent: 0.002, seen: 0.002 });
    expect(claudeTurnCost(0.002, 0.005).spent).toBeCloseTo(0.003, 9);
    expect(claudeTurnCost(0.002, 0.005).seen).toBe(0.005);
    // A result after a crash may carry its cost zeroed: nothing is counted, and nothing twice later.
    expect(claudeTurnCost(0.005, 0)).toEqual({ spent: 0, seen: 0.005 });
    expect(claudeTurnCost(0.005, 0.006).spent).toBeCloseTo(0.001, 9);
    // The count began again (the CLI reset it): what it says now was spent since.
    expect(claudeTurnCost(0.005, 0.001)).toEqual({ spent: 0.001, seen: 0.001 });
    // The tokens of a turn: all four counts of its `usage`, whatever is missing or not a number.
    expect(claudeUsageTokens({ input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 })).toBe(1115);
    expect(claudeUsageTokens({ input_tokens: 10, output_tokens: 'many', cache_read_input_tokens: -3 })).toBe(10);
    expect(claudeUsageTokens(undefined)).toBe(0);
  });

  // A Codex turn is usually one model response. When the model first runs a command (the thread is
  // read-only, not tool-less) it is two or more, and only the thread's running total covers them all.
  it('Codex: a move counts every model response of its turn, not only the last one', async () => {
    const r = rig();
    r.fake.script({ codex: { tokens: 1000, tokensGrowth: 150, requestsPerMove: 2 } });
    const session = await open(createCodexProvider({ env: r.env, cwd: r.ai }));
    const moves: MoveDecisionDetail[] = [];
    for (let i = 0; i < 3; i++) moves.push((await session.decide(REQUEST, never())) as MoveDecisionDetail);
    expect(moves.map((m) => m.tokens)).toEqual([2000, 2300, 2600]);
    // The pure rule: the growth of the total, never less than the last response, nothing when nothing was reported.
    expect(codexTurnTokens(0, 2000, 1000)).toBe(2000);
    expect(codexTurnTokens(2000, 4300, 1150)).toBe(2300);
    expect(codexTurnTokens(0, undefined, 321)).toBe(321);
    expect(codexTurnTokens(5000, 5000, 321)).toBe(321);
    expect(codexTurnTokens(5000, 400, 321)).toBe(321);
    expect(codexTurnTokens(0, 700, undefined)).toBe(700);
    expect(codexTurnTokens(0, undefined, undefined)).toBeUndefined();
  });

  it('Claude: the process is started the documented way (no tools, schema, nothing persisted, never --bare)', async () => {
    const r = rig();
    await open(createClaudeProvider({ env: r.env, cwd: r.ai }), { ...SPEC, model: 'sonnet' });
    await until(() => r.fake.log().some((e) => e.event === 'start'));
    const start = r.fake.log().find((e) => e.event === 'start')!;
    const argv = start.argv!;
    const after = (flag: string): string | undefined => argv[argv.indexOf(flag) + 1];
    expect(argv).toEqual(expect.arrayContaining(['-p', '--verbose', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']));
    expect(after('--input-format')).toBe('stream-json');
    expect(after('--output-format')).toBe('stream-json');
    expect(after('--tools')).toBe('');
    expect(after('--model')).toBe('sonnet');
    expect(after('--effort')).toBe('low');
    expect(after('--setting-sources')).toBe('project');
    expect(JSON.parse(after('--json-schema')!)).toMatchObject({ required: ['choiceId'] });
    expect(after('--system-prompt')).toContain('Tic-Tac-Toe. Three in a row.');
    expect(argv).not.toContain('--bare');
    expect(argv.join(' ')).not.toMatch(/dangerously/);
    expect(start.cwd).toBe(r.ai);
    expect(start.env).toMatchObject({ SUDOCADE_INTERNAL: '1' });
    expect(start.env!.CLAUDECODE).toBeUndefined();
    // Starting the process asked nothing.
    expect(r.fake.log().some((e) => e.event === 'ask')).toBe(false);
  });

  it('Codex: an ephemeral read-only thread that never asks, a schema with the legal ids, low effort', async () => {
    const r = rig();
    const session = await open(createCodexProvider({ env: r.env, cwd: r.ai, version: '1.2.3' }), { ...SPEC, model: 'gpt-fake-luna' });
    await session.decide(REQUEST, never());
    const log = r.fake.log();
    expect(log.find((e) => e.event === 'start')!.argv).toEqual(['app-server']);
    expect(log.find((e) => e.event === 'start')!.env).toMatchObject({ SUDOCADE_INTERNAL: '1' });
    expect(log.find((e) => e.event === 'start')!.env!.CODEX_THREAD_ID).toBeUndefined();
    const thread = log.find((e) => e.event === 'thread')!;
    expect(thread.params).toMatchObject({ model: 'gpt-fake-luna', cwd: r.ai, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true });
    expect(thread.instructions).toContain('Tic-Tac-Toe. Three in a row.');
    const ask = log.find((e) => e.event === 'ask')!;
    expect(ask).toMatchObject({ schema: true, effort: 'low', ids: ['cell-5', 'cell-2'] });
  });

  it('Codex: anything the server asks the client for is refused, and the move still arrives', async () => {
    const r = rig();
    r.fake.script({ codex: { mode: 'approval' } });
    const session = await open(createCodexProvider({ env: r.env, cwd: r.ai }));
    expect((await session.decide(REQUEST, never())).choiceId).toBe('cell-5');
    await until(() => r.fake.log().some((e) => e.event === 'client-response'));
    expect(r.fake.log().find((e) => e.event === 'client-response')).toMatchObject({ refused: true });
  });

  it.each(PROVIDERS)('%s: an illegal answer, garbage, a crash and a sign-in error each reject with their kind', async (name, make) => {
    const r = rig();
    r.fake.script({ [name]: { modes: ['illegal', 'garbage', 'signin', 'crash', 'good'] } });
    const session = await open(make(r));
    const illegal = await session.decide(REQUEST, never()).catch((e: unknown) => e);
    expect(illegal).toBeInstanceOf(ProviderError);
    expect((illegal as ProviderError).kind).toBe('illegal');
    // The request was answered, so it was paid for: the error says how much.
    expect((illegal as ProviderError).spent?.tokens).toBe(321);
    expect(await kindOf(session.decide(REQUEST, never()))).toBe('garbage');
    expect(await kindOf(session.decide(REQUEST, never()))).toBe('not-signed-in');
    expect(await kindOf(session.decide(REQUEST, never()))).toBe('crashed');
    // Those three answers left the process usable; the crash did not: the next move starts a fresh one.
    expect(r.fake.started(name)).toHaveLength(1);
    await until(() => r.fake.alive(name).length === 0);
    expect((await session.decide(REQUEST, never())).choiceId).toBe('cell-5');
    expect(r.fake.started(name)).toHaveLength(2);
    expect(r.fake.alive(name)).toHaveLength(1);
  });

  it.each(PROVIDERS)('%s: a slow answer is called off at once by the signal, and the stuck process is replaced', async (name, make) => {
    const r = rig();
    r.fake.script({ [name]: { modes: ['slow'], mode: 'good' } });
    const session = await open(make(r));
    const abort = new AbortController();
    const started = Date.now();
    const pending = kindOf(session.decide(REQUEST, abort.signal));
    await until(() => r.fake.log().some((e) => e.event === 'ask'));
    abort.abort();
    expect(await pending).toBe('aborted');
    expect(Date.now() - started).toBeLessThan(5000);
    await until(() => r.fake.alive(name).length === 0);
    expect((await session.decide(REQUEST, never())).choiceId).toBe('cell-5');
    expect(r.fake.started(name)).toHaveLength(2);
    // A signal that is already aborted asks nothing.
    const done = new AbortController();
    done.abort();
    expect(await kindOf(session.decide(REQUEST, done.signal))).toBe('aborted');
    expect(r.fake.log().filter((e) => e.event === 'ask')).toHaveLength(2);
  });

  it.each(PROVIDERS)('%s: after maxTurns moves a fresh process takes over, one at a time', async (name, make) => {
    const r = rig();
    const session = await open(make(r, { maxTurns: 2 }));
    for (let i = 0; i < 3; i++) expect((await session.decide(REQUEST, never())).choiceId).toBe('cell-5');
    expect(r.fake.started(name)).toHaveLength(2);
    await until(() => r.fake.alive(name).length === 1);
    await session.close();
    await until(() => r.fake.alive(name).length === 0);
    expect(await kindOf(session.decide(REQUEST, never()))).toBe('failed');
    expect(r.fake.started(name)).toHaveLength(2);
  });
});
