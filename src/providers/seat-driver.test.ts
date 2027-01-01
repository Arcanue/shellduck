// The provider seat driver: full Tic-Tac-Toe rounds against the fake Claude and the fake Codex, every
// way a move can fail falling back to the Normal bot, a plugin's toy provider through the registry,
// and the proof that only the public state reaches a provider. No real CLI, no model.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { seatsFor } from '../engine/app/seats.js';
import type { GameMeta, GameModule, GameOpts, MatchSession, MatchSpec, MoveRequest, OpponentProvider, SeatInfo, SeatInput } from '../engine/contracts/index.js';
import { createMatch, type Match } from '../engine/game/index.js';
import { createRegistry } from '../engine/util/index.js';
import { ticTacToe } from '../games/tic-tac-toe/engine.js';
import type { TttGame, TttInput } from '../games/tic-tac-toe/module-state.js';
import { NEXT_DELAY } from '../games/tic-tac-toe/module-state.js';
import { installFakeAi, type FakeAi } from '../../tests/providers/fakes.js';
import { createClaudeProvider } from './claude.js';
import { createCodexProvider } from './codex.js';
import { liveProviderPids } from './process.js';
import { createSeatDriver, MATCH_TOKEN_BUDGET, type SeatDriver, type SeatDriverEvent } from './seat-driver.js';
import { ProviderError } from './types.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const OPTS = (seats: readonly SeatInfo[]): GameOpts => ({ mode: 'vs-ai', seats, viewport: { width: 80, height: 24 }, options: {}, perks: [] });
const VS = (provider: string, name = 'Toy'): readonly SeatInfo[] => seatsFor(ticTacToe.meta, { provider, name }).seats;

let cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

/** A provider made of one function (what a plugin registers). */
interface Toy extends OpponentProvider {
  readonly specs: MatchSpec[];
  readonly requests: MoveRequest[];
  readonly open: number;
  readonly closed: number;
}
function toy(decide: (request: MoveRequest, signal: AbortSignal, n: number) => Promise<{ choiceId: string; tokens?: number; quip?: string }> | { choiceId: string; tokens?: number; quip?: string }, start?: () => void): Toy {
  const specs: MatchSpec[] = [];
  const requests: MoveRequest[] = [];
  let open = 0;
  let closed = 0;
  return {
    id: 'acme.toy',
    name: 'Toy',
    specs,
    requests,
    get open() {
      return open;
    },
    get closed() {
      return closed;
    },
    probe: async () => ({ ok: true, models: [] }),
    async startMatch(spec): Promise<MatchSession> {
      start?.();
      specs.push(spec);
      open++;
      let done = false;
      return {
        decide: async (request, signal) => {
          requests.push(request);
          return decide(request, signal, requests.length);
        },
        close: async () => {
          if (!done) closed++;
          done = true;
        },
      };
    },
  };
}

interface Table<S, I> {
  readonly driver: SeatDriver<S, I>;
  readonly match: Match<S, I>;
  readonly events: SeatDriverEvent[];
}
function table<S, I>(game: GameModule<S, I>, seats: readonly SeatInfo[], provider: OpponentProvider | undefined, extra: { timeoutMs?: number; maxFailures?: number; tokenBudget?: number; model?: string; talk?: () => boolean; onSay?: (player: number, text: string) => void } = {}): Table<S, I> {
  const events: SeatDriverEvent[] = [];
  const registry = createRegistry<OpponentProvider>('provider', (p) => p.id);
  if (provider !== undefined) registry.register(provider);
  const driver = createSeatDriver({
    game,
    seats,
    provider: (id) => registry.get(id),
    onEvent: (e) => events.push(e),
    ...(extra.model !== undefined ? { model: () => extra.model } : {}),
    ...(extra.timeoutMs !== undefined ? { timeoutMs: extra.timeoutMs } : {}),
    ...(extra.maxFailures !== undefined ? { maxFailures: extra.maxFailures } : {}),
    ...(extra.tokenBudget !== undefined ? { tokenBudget: extra.tokenBudget } : {}),
    ...(extra.talk !== undefined ? { talk: extra.talk } : {}),
    ...(extra.onSay !== undefined ? { onSay: extra.onSay } : {}),
  });
  cleanup.push(() => driver.close());
  return { driver, match: createMatch({ game: driver.game, seed: 7, opts: OPTS(seats) }), events };
}

/** Steps a Tic-Tac-Toe match with a person in seat 0 who takes the first free cell, until `done`. */
async function playTtt(t: Table<TttGame, TttInput>, done: (state: TttGame) => boolean, options: { rounds?: boolean; maxSteps?: number } = {}): Promise<void> {
  for (let i = 0; i < (options.maxSteps ?? 4000) && !done(t.match.state); i++) {
    const s = t.match.state;
    const scripted: SeatInput<TttInput>[] = [];
    if (s.phase === 'play' && s.turn === 0 && s.turnFrames >= 2) scripted.push({ player: 0, input: { kind: 'place', cell: s.board.findIndex((v) => v < 0) } });
    else if (s.phase === 'over' && options.rounds === true && s.overFrames >= NEXT_DELAY + 1) scripted.push({ player: 0, input: { kind: 'next' } });
    t.match.step({ scripted });
    // A waiting request gets real time to answer; the match itself is stepped as fast as it goes.
    if (t.driver.asking > 0) await sleep(2);
  }
  expect(done(t.match.state), 'the match got where the test wanted').toBe(true);
}

const marks = (s: TttGame, seat: number): number => s.board.filter((v) => v === seat).length;

describe('a provider seat (toy provider from the registry)', () => {
  it('plays a registered plugin provider: its choice is the move, and it sees one warm session', async () => {
    // The provider prefers the last candidate, so the moves are plainly its own and not the bot's.
    const p = toy((request) => ({ choiceId: request.candidates.at(-1)!.id, tokens: 10 }));
    const t = table(ticTacToe, VS('acme.toy'), p, { model: 'tiny' });
    await playTtt(t, (s) => s.phase === 'over');
    expect(p.specs).toEqual([{ game: 'tic-tac-toe', simAbi: ticTacToe.meta.simAbi, player: 1, rules: `${ticTacToe.meta.title}. ${ticTacToe.meta.tagline}`, model: 'tiny' }]);
    const moves = t.events.filter((e) => e.type === 'move');
    expect(moves.length).toBeGreaterThanOrEqual(2);
    expect(t.events.filter((e) => e.type === 'fallback')).toEqual([]);
    for (const [i, request] of p.requests.entries()) {
      expect(Object.keys(request).sort()).toEqual(['candidates', 'game', 'publicState']);
      for (const c of request.candidates) expect(Object.keys(c).sort()).toEqual(['id', 'label', 'score']);
      expect(request.candidates.map((c) => c.id)).toContain((moves[i] as { choiceId: string }).choiceId);
      expect(request.publicState).toContain('You play O.');
    }
    expect(p.open).toBe(1);
    await t.driver.close();
    expect(p.closed).toBe(1);
    expect(t.events.at(-1)).toEqual({ type: 'match-end', player: 1, provider: 'acme.toy' });
  });

  it('asks nothing for a forced move: the last free cell is the bot\'s', async () => {
    const p = toy((request) => ({ choiceId: request.candidates[0]!.id }));
    const t = table(ticTacToe, VS('acme.toy'), p);
    // Round 2 starts with O (the provider), so O gets the fifth and last O-turn with one cell left
    // only when the round goes the distance; play rounds until some request-free O move happened.
    await playTtt(t, (s) => s.round >= 3, { rounds: true });
    for (const request of p.requests) expect(request.candidates.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the loop awake while the provider thinks, and lets the game idle again after its move', async () => {
    let release: (() => void) | undefined;
    const p = toy((request) => new Promise((resolve) => (release = () => resolve({ choiceId: request.candidates[0]!.id }))));
    const t = table(ticTacToe, VS('acme.toy'), p);
    const idle = (): boolean => t.driver.game.idle!(t.match.state);
    t.match.step();
    t.match.step({ scripted: [{ player: 0, input: { kind: 'place', cell: 0 } }] });
    t.match.step();
    expect(t.driver.asking).toBe(1);
    await sleep(1);
    // Long after Tic-Tac-Toe itself would have gone to sleep, the wrapped game is still awake.
    for (let i = 0; i < 80; i++) t.match.step();
    expect(ticTacToe.idle!(t.match.state)).toBe(true);
    expect(idle()).toBe(false);
    expect(marks(t.match.state, 1)).toBe(0);
    release!();
    await sleep(5);
    t.match.step();
    t.match.step();
    expect(marks(t.match.state, 1)).toBe(1);
    for (let i = 0; i < 80; i++) t.match.step();
    expect(idle()).toBe(true);
  });

  it('hands on what the provider says, with the move it is about, cleaned and never in an event', async () => {
    const said: string[] = [];
    const p = toy((request, _signal, n) => ({ choiceId: request.candidates[0]!.id, quip: n === 1 ? '"The centre is mine. \u{1f986}"' : n === 2 ? 'And another thing that I have been meaning to tell you. It is about corners, and how I adore them.' : '' }));
    const t: Table<TttGame, TttInput> = table(ticTacToe, VS('acme.toy'), p, {
      talk: () => true,
      onSay: (player, text) => {
        said.push(`${player}: ${text}`);
        // It arrives with the move: not a step before the seat plays it.
        expect(t.driver.asking).toBe(0);
        throw new Error('a bubble that breaks');
      },
    });
    await playTtt(t, (s) => s.phase === 'over');
    expect(p.specs[0]!.talk).toEqual({ maxChars: 80 });
    expect(p.requests.every((r) => r.talk === true)).toBe(true);
    expect(said).toEqual(['1: The centre is mine.', '1: And another thing that I have been meaning to tell you.']);
    expect(JSON.stringify(t.events)).not.toMatch(/centre is mine|another thing/);
    expect(t.events.filter((e) => e.type === 'fallback')).toEqual([]);
  });

  it('does not ask for a line in a game that has no bubble to put it in', async () => {
    const p = toy((request) => ({ choiceId: request.candidates[0]!.id }));
    const { talk: _talk, ...mute } = ticTacToe;
    await playTtt(table(mute as typeof ticTacToe, VS('acme.toy'), p, { talk: () => true, onSay: () => undefined }), (s) => s.phase === 'over');
    expect(p.specs[0]).not.toHaveProperty('talk');
    for (const r of p.requests) expect(r).not.toHaveProperty('talk');
  });

  it('does not ask for a line when talk is off, and stops asking the moment it is turned off', async () => {
    const said: string[] = [];
    let on = false;
    const quiet = toy((request) => ({ choiceId: request.candidates[0]!.id, quip: 'Uninvited.' }));
    await playTtt(table(ticTacToe, VS('acme.toy'), quiet, { talk: () => on, onSay: (_p, text) => said.push(text) }), (s) => s.phase === 'over');
    expect(quiet.specs[0]).not.toHaveProperty('talk');
    for (const r of quiet.requests) expect(r).not.toHaveProperty('talk');
    expect(said).toEqual([]);
    on = true;
    const p = toy((request) => {
      on = false;
      return { choiceId: request.candidates[0]!.id, quip: 'Hello.' };
    });
    await playTtt(table(ticTacToe, VS('acme.toy'), p, { talk: () => on, onSay: (_p, text) => said.push(text) }), (s) => s.phase === 'over');
    expect(p.requests.map((r) => r.talk)).toEqual([true, ...p.requests.slice(1).map(() => undefined)]);
    expect(said).toEqual(['Hello.']);
  });

  it('puts the line in the bubble of a game that has its own, as an input after the move', async () => {
    const said: string[] = [];
    const inputs: unknown[] = [];
    const base = { ...ticTacToe, quip: { maxChars: 30, input: (text: string) => ({ kind: 'say', text }) as never } };
    const game = { ...base, step: (state: TttGame, given: readonly SeatInput<TttInput>[], frame: number) => (inputs.push(...given.filter((i) => i.player === 1).map((i) => i.input)), base.step(state, given.filter((i) => (i.input as { kind: string }).kind !== 'say'), frame)) };
    const p = toy((request, _s, n) => ({ choiceId: request.candidates[0]!.id, quip: n === 1 ? 'Quack. And then some more words.' : '' }));
    const t = table(game, VS('acme.toy'), p, { talk: () => true, onSay: (_p, text) => said.push(text) });
    await playTtt(t, (s) => s.phase === 'over');
    expect(p.specs[0]!.talk).toEqual({ maxChars: 30 });
    expect(said).toEqual([]);
    expect((inputs[0] as { kind: string }).kind).toBe('place');
    expect(inputs[1]).toEqual({ kind: 'say', text: 'Quack. And then some more…' });
    expect(inputs.filter((i) => (i as { kind: string }).kind === 'say')).toHaveLength(1);
  });

  const FAILURES: readonly (readonly [string, Parameters<typeof toy>[0], string])[] = [
    ['a slow answer (past the time limit)', () => new Promise(() => undefined), 'timeout'],
    ['a crash', () => Promise.reject(new ProviderError('crashed', 'gone')), 'crashed'],
    ['garbage', () => Promise.reject(new ProviderError('garbage', 'not json')), 'garbage'],
    ['an illegal move', () => ({ choiceId: 'cell-99' }), 'illegal'],
    ['a plain thrown error', () => Promise.reject(new Error('boom')), 'failed'],
  ];
  it.each(FAILURES)('%s: the Normal bot moves instead, the host is told, and the match goes on', async (_name, decide, kind) => {
    let n = 0;
    // Only the first request fails; the provider answers the rest.
    const p = toy((request, signal, count) => (++n === 1 ? decide(request, signal, count) : { choiceId: request.candidates[0]!.id }));
    const t = table(ticTacToe, VS('acme.toy'), p, { timeoutMs: 40 });
    await playTtt(t, (s) => s.phase === 'over');
    const fallbacks = t.events.filter((e) => e.type === 'fallback');
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]).toMatchObject({ type: 'fallback', player: 1, provider: 'acme.toy', kind });
    expect(fallbacks[0]).not.toHaveProperty('rest');
    // The failed turn was still played (by the bot), and the provider played the ones after it.
    expect(marks(t.match.state, 1)).toBeGreaterThanOrEqual(2);
    expect(t.events.filter((e) => e.type === 'move').length).toBeGreaterThanOrEqual(1);
    expect(p.open).toBe(1);
  });

  it('gives the seat to the bot for the rest of the match after three failures in a row', async () => {
    const p = toy(() => Promise.reject(new ProviderError('garbage', 'not json')));
    const t = table(ticTacToe, VS('acme.toy'), p);
    await playTtt(t, (s) => s.round >= 2, { rounds: true });
    const fallbacks = t.events.filter((e) => e.type === 'fallback');
    expect(fallbacks).toHaveLength(3);
    expect(fallbacks.map((e) => (e as { rest?: string }).rest)).toEqual([undefined, undefined, 'failures']);
    expect(p.requests).toHaveLength(3);
    // Every O turn was still played.
    expect(t.match.state.tally[0]! + t.match.state.tally[1]! + t.match.state.tally[2]!).toBeGreaterThanOrEqual(2);
  });

  it('a provider that cannot start, or says nobody is signed in, costs one toast, not one per move', async () => {
    for (const make of [
      () => toy(() => ({ choiceId: 'x' }), () => {
          throw new ProviderError('not-installed', 'no cli');
        }),
      () => toy(() => Promise.reject(new ProviderError('not-signed-in', 'sign in'))),
    ]) {
      const p = make();
      const t = table(ticTacToe, VS('acme.toy'), p);
      await playTtt(t, (s) => s.phase === 'over');
      const fallbacks = t.events.filter((e) => e.type === 'fallback');
      expect(fallbacks).toHaveLength(1);
      expect(fallbacks[0]).toMatchObject({ rest: 'cannot-start' });
      expect(p.requests.length).toBeLessThanOrEqual(1);
      expect(marks(t.match.state, 1)).toBeGreaterThanOrEqual(2);
    }
  });

  it('stops asking once the match token budget is used up, and says so', async () => {
    const p = toy((request) => ({ choiceId: request.candidates[0]!.id, tokens: 600 }));
    const t = table(ticTacToe, VS('acme.toy'), p, { tokenBudget: 1000 });
    await playTtt(t, (s) => s.round >= 2, { rounds: true });
    expect(p.requests).toHaveLength(2);
    expect(t.events.filter((e) => e.type === 'off')).toEqual([{ type: 'off', player: 1, provider: 'acme.toy', reason: 'budget' }]);
    expect(MATCH_TOKEN_BUDGET).toBeGreaterThan(10_000);
  });

  it('a restart ends the session and starts a fresh one; an answer to the old match is dropped', async () => {
    const answers: ((id: string) => void)[] = [];
    const p = toy(() => new Promise((resolve) => answers.push((choiceId) => resolve({ choiceId }))));
    const t = table(ticTacToe, VS('acme.toy'), p);
    t.match.step();
    t.match.step({ scripted: [{ player: 0, input: { kind: 'place', cell: 4 } }] });
    t.match.step();
    expect(t.driver.asking).toBe(1);
    await sleep(1);
    // What the session does on Restart: a new match of the same (wrapped) game.
    const again = createMatch({ game: t.driver.game, seed: 8, opts: OPTS(VS('acme.toy')) });
    expect(t.driver.asking).toBe(0);
    expect(p.open).toBe(2);
    await sleep(1);
    expect(p.closed).toBe(1);
    answers[0]!('cell-1');
    await sleep(5);
    for (let i = 0; i < 5; i++) again.step();
    expect(marks(again.state, 1)).toBe(0);
    expect(t.events.filter((e) => e.type === 'match-start')).toHaveLength(2);
  });

  it('never asks a provider in a match with a remote seat, whatever the peer does', async () => {
    const p = toy((request) => ({ choiceId: request.candidates[0]!.id }));
    // Seat 0 is a LAN peer here: its moves arrive from the network.
    const seats: SeatInfo[] = [{ kind: 'remote', name: 'Mallory' }, { kind: 'provider', name: 'Toy', provider: 'acme.toy', level: 'normal' }];
    const t = table(ticTacToe, seats, p);
    await playTtt(t, (s) => s.phase === 'over');
    expect(p.open).toBe(0);
    expect(p.requests).toEqual([]);
    expect(t.events).toEqual([{ type: 'off', player: 1, provider: 'acme.toy', reason: 'lan' }]);
    expect(marks(t.match.state, 1)).toBeGreaterThanOrEqual(2);
  });

  it('a provider that is not registered (a plugin that went away) leaves the seat to the bot, with an event', async () => {
    const t = table(ticTacToe, VS('acme.gone'), undefined);
    await playTtt(t, (s) => s.phase === 'over');
    expect(t.events).toEqual([{ type: 'off', player: 1, provider: 'acme.gone', reason: 'unavailable' }]);
    expect(marks(t.match.state, 1)).toBeGreaterThanOrEqual(2);
  });
});

// ─── Hidden state ────────────────────────────────────────────────────────────────────────────────

interface Vault {
  /** Hidden from seat 1: must never reach a provider. */
  secret: string;
  hand: string[];
  turn: number;
  total: number;
}
type VaultInput = { readonly take: number };
const VAULT_META: GameMeta = { ...ticTacToe.meta, id: 'vault', title: 'Vault', tagline: 'Count to ten.', simAbi: 'vault/1' };
const vault: GameModule<Vault, VaultInput> = {
  meta: VAULT_META,
  init: () => ({ secret: 'HIDDEN-CODE-XYZZY-42', hand: ['HIDDEN-ACE', 'HIDDEN-KING'], turn: 1, total: 0 }),
  step(state, inputs) {
    for (const si of inputs) {
      if (si.player !== state.turn || state.total >= 10) continue;
      state.total += si.input.take;
      state.turn = 1 - state.turn;
    }
  },
  render: () => undefined,
  input: () => null,
  idle: () => true,
  demo: { kind: 'static' },
  bot: (state, player) => (state.turn === player && state.total < 10 ? { take: 1 } : null),
  candidates: (state, player) =>
    state.turn === player && state.total < 10
      ? [
          { id: 'take-2', label: 'Take two', score: 0.5, input: { take: 2 } },
          { id: 'take-1', label: 'Take one', score: 0, input: { take: 1 } },
        ]
      : [],
  publicState: (state, player) => `Vault. You are seat ${player}. The total is ${state.total}.`,
};

describe.skipIf(process.platform === 'win32')('what reaches a provider', () => {
  function fakeRig(): { root: string; ai: string; fake: FakeAi; env: Record<string, string> } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sudocade-seat-')));
    const ai = join(root, 'd', 'ai');
    mkdirSync(ai, { recursive: true });
    const fake = installFakeAi(root);
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    return { root, ai, fake, env: { ...fake.env, HOME: root } };
  }

  it('only the public state: no hidden field of the game state, no seat name, in any prompt or process argument', async () => {
    const r = fakeRig();
    // The local seat's name stands in for text a peer could choose.
    const seats: SeatInfo[] = [{ kind: 'local', name: 'PEER-CHOSEN-NAME' }, { kind: 'provider', name: 'Claude', provider: 'claude', level: 'normal' }];
    for (const provider of [createClaudeProvider({ env: r.env, cwd: r.ai }), createCodexProvider({ env: r.env, cwd: r.ai })]) {
      const t = table(vault, seats.map((s) => (s.kind === 'provider' ? { ...s, provider: provider.id } : s)), provider);
      for (let i = 0; i < 4000 && t.match.state.total < 10; i++) {
        t.match.step(t.match.state.turn === 0 ? { scripted: [{ player: 0, input: { take: 1 } }] } : undefined);
        if (t.driver.asking > 0) await sleep(2);
      }
      expect(t.match.state.total).toBeGreaterThanOrEqual(10);
      expect(t.events.filter((e) => e.type === 'fallback')).toEqual([]);
      await t.driver.close();
    }
    const log = r.fake.log();
    const asks = log.filter((e) => e.event === 'ask');
    expect(asks.length).toBeGreaterThanOrEqual(6);
    const everything = JSON.stringify(log);
    expect(everything).toContain('The total is');
    expect(everything).not.toMatch(/HIDDEN|XYZZY|PEER-CHOSEN-NAME/);
    // The model's choice (take two, the best score) was what the game applied: 2 per provider turn.
    expect(asks.every((e) => e.ids?.[0] === 'take-2')).toBe(true);
  });

  it.each([
    ['claude', (r: { env: Record<string, string>; ai: string }) => createClaudeProvider({ env: r.env, cwd: r.ai })],
    ['codex', (r: { env: Record<string, string>; ai: string }) => createCodexProvider({ env: r.env, cwd: r.ai })],
  ] as const)('a whole Tic-Tac-Toe match against the fake %s: its answers are candidate ids, one warm process, none left', async (name, make) => {
    const r = fakeRig();
    const t = table(ticTacToe, VS(name, name === 'claude' ? 'Claude' : 'Codex'), make(r));
    await playTtt(t, (s) => s.round >= 2, { rounds: true });
    const moves = t.events.filter((e) => e.type === 'move') as Extract<SeatDriverEvent, { type: 'move' }>[];
    expect(t.events.filter((e) => e.type === 'fallback')).toEqual([]);
    expect(moves.length).toBeGreaterThanOrEqual(4);
    const asks = r.fake.log().filter((e) => e.event === 'ask');
    expect(asks).toHaveLength(moves.length);
    for (const [i, m] of moves.entries()) {
      expect(asks[i]!.ids).toContain(m.choiceId);
      expect(m.choiceId).toMatch(/^cell-[1-9]$/);
      expect(m.spent.tokens).toBe(321);
    }
    expect(r.fake.started(name)).toHaveLength(1);
    expect(r.fake.alive(name)).toHaveLength(1);
    await t.driver.close();
    for (let i = 0; i < 100 && r.fake.alive().length > 0; i++) await sleep(20);
    expect(r.fake.alive()).toEqual([]);
    expect(liveProviderPids()).toEqual([]);
  });

  it.each(['illegal', 'garbage', 'crash', 'slow', 'signin'] as const)('the fake Claude answering "%s": the Normal bot moves, the match goes on', async (mode) => {
    const r = fakeRig();
    r.fake.script({ claude: { modes: [mode], mode: 'good' } });
    const t = table(ticTacToe, VS('claude', 'Claude'), createClaudeProvider({ env: r.env, cwd: r.ai }), { timeoutMs: 1500 });
    await playTtt(t, (s) => s.phase === 'over');
    const fallbacks = t.events.filter((e) => e.type === 'fallback') as Extract<SeatDriverEvent, { type: 'fallback' }>[];
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]!.kind).toBe({ illegal: 'illegal', garbage: 'garbage', crash: 'crashed', slow: 'timeout', signin: 'not-signed-in' }[mode]);
    expect(marks(t.match.state, 1)).toBeGreaterThanOrEqual(2);
    await t.driver.close();
    for (let i = 0; i < 100 && r.fake.alive().length > 0; i++) await sleep(20);
    expect(r.fake.alive()).toEqual([]);
  });
});
