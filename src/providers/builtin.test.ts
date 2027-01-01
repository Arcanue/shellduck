// The default wiring (`registerBuiltinProviders`): a run that fakes the machine (the pty harness, CI,
// anything under a test runner) never starts the `claude` or `codex` it finds on PATH, unless the
// run brought its own. Found by a hub harness test that opened the Providers section and ran the
// machine's real CLIs' version and sign-in commands.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { MatchSpec, OpponentProvider } from '../engine/contracts/index.js';
import { createRegistry } from '../engine/util/index.js';
import { installFakeAi, type FakeAi } from '../../tests/providers/fakes.js';
import { FAKE_AI_ENV, ProviderError, createClaudeProvider, createCodexProvider, liveProviderPids, mayStartClis, probeDetail, registerBuiltinProviders } from './index.js';

const SPEC: MatchSpec = { game: 'tic-tac-toe', simAbi: 'tic-tac-toe/1', player: 1, rules: 'Tic-Tac-Toe. Three in a row.' };

let roots: string[] = [];
afterEach(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  roots = [];
});

/** Fake CLIs on PATH, the way a machine has the real ones. */
function machine(): { readonly fake: FakeAi; readonly cwd: string; readonly env: Record<string, string> } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sudocade-builtin-')));
  roots.push(root);
  const cwd = join(root, 'd', 'ai');
  mkdirSync(cwd, { recursive: true });
  const fake = installFakeAi(root);
  return { fake, cwd, env: { PATH: fake.path, HOME: root, SUDOCADE_HOME: join(root, 'd') } };
}

describe('mayStartClis', () => {
  const NO_RUNNER = {};

  it('is true for a hub a player started', () => {
    expect(mayStartClis({ PATH: '/usr/bin' }, NO_RUNNER)).toBe(true);
    // Only "1" turns windows off, and an empty recording file is none (the hub's own rule for windows).
    expect(mayStartClis({ SUDOCADE_NO_WINDOWS: '0', SUDOCADE_FAKE_RUNNER: '' }, NO_RUNNER)).toBe(true);
  });

  it.each([
    ['the pty harness and CI (SUDOCADE_NO_WINDOWS=1)', { SUDOCADE_NO_WINDOWS: '1' }, NO_RUNNER],
    ['a recorded run (SUDOCADE_FAKE_RUNNER)', { SUDOCADE_FAKE_RUNNER: '/tmp/run.ndjson' }, NO_RUNNER],
    ['a child of a test runner (VITEST in its environment)', { VITEST: 'true' }, NO_RUNNER],
    ['a hub composed inside a test runner (VITEST in this process)', {}, { VITEST: 'true' }],
  ])('is false in %s', (_what, env, processEnv) => {
    expect(mayStartClis(env, processEnv)).toBe(false);
    // The run brought its own CLIs: they are started like the real ones.
    expect(mayStartClis({ ...env, [FAKE_AI_ENV]: '/tmp/fake-ai' }, processEnv)).toBe(true);
    expect(mayStartClis({ ...env, [FAKE_AI_ENV]: '' }, processEnv)).toBe(false);
  });
});

describe('the built-in providers in a run that fakes the machine', () => {
  it('never start the CLIs on PATH: both say they are not started, and a match cannot start', async () => {
    const m = machine();
    const registry = createRegistry<OpponentProvider>('provider', (p) => p.id);
    // What the hub passes in the harness: its environment, without the fakes' own variable.
    const off = registerBuiltinProviders(registry, { env: { ...m.env, SUDOCADE_NO_WINDOWS: '1' }, cwd: m.cwd });
    try {
      expect(registry.list().map((p) => p.id)).toEqual(['local', 'claude', 'codex']);
      for (const [id, name] of [['claude', 'Claude Code'], ['codex', 'Codex']] as const) {
        const provider = registry.get(id)!;
        const state = probeDetail(await provider.probe());
        expect(state, id).toMatchObject({ ok: false, state: 'error', reason: `${name} is not started in a test run.`, models: [] });
        const failure = await provider.startMatch(SPEC).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(failure, id).toBeInstanceOf(ProviderError);
        expect((failure as ProviderError).kind, id).toBe('failed');
      }
      // Nothing ran: not a version, not a sign-in check, not a match process.
      expect(m.fake.log()).toEqual([]);
      expect(liveProviderPids()).toEqual([]);
      // The built-in bot is not a CLI and plays as always.
      expect(probeDetail(await registry.get('local')!.probe()).ok).toBe(true);
    } finally {
      off();
    }
  });

  it('start them when the run brought its own (SUDOCADE_FAKE_AI_DIR)', async () => {
    const m = machine();
    const registry = createRegistry<OpponentProvider>('provider', (p) => p.id);
    // `fake.env` is what a test adds to the hub it starts: the fakes' PATH and SUDOCADE_FAKE_AI_DIR.
    const off = registerBuiltinProviders(registry, { env: { ...m.env, ...m.fake.env, SUDOCADE_NO_WINDOWS: '1' }, cwd: m.cwd });
    try {
      expect(probeDetail(await registry.get('claude')!.probe())).toMatchObject({ ok: true, state: 'ready' });
      expect(probeDetail(await registry.get('codex')!.probe())).toMatchObject({ ok: true, state: 'ready' });
      expect(new Set(m.fake.log().map((e) => e.cli))).toEqual(new Set(['claude', 'codex']));
    } finally {
      off();
    }
  });

  it('follow what the caller says when it says it (allowCli)', async () => {
    const m = machine();
    const registry = createRegistry<OpponentProvider>('provider', (p) => p.id);
    // This test runs under a test runner, so the default here is "do not start"; a caller can still decide.
    const off = registerBuiltinProviders(registry, { env: { ...m.env, [FAKE_AI_ENV]: m.fake.dir }, cwd: m.cwd, allowCli: false });
    try {
      expect(probeDetail(await registry.get('claude')!.probe())).toMatchObject({ ok: false, state: 'error' });
      expect(m.fake.log()).toEqual([]);
    } finally {
      off();
    }
  });

  it('a provider made directly starts its CLI unless told not to', async () => {
    const m = machine();
    const options = { env: { ...m.env, ...m.fake.env }, cwd: m.cwd };
    expect(probeDetail(await createClaudeProvider(options).probe()).ok).toBe(true);
    const before = m.fake.log().length;
    expect(before).toBeGreaterThan(0);
    expect(probeDetail(await createClaudeProvider({ ...options, allowCli: false }).probe())).toMatchObject({ ok: false, state: 'error' });
    expect(probeDetail(await createCodexProvider({ ...options, allowCli: false }).probe())).toMatchObject({ ok: false, state: 'error' });
    expect(m.fake.log().length).toBe(before);
  });
});
