// The hub's provider service: true states from probes (asked only when a screen asks, never for a
// provider that is off), the seats of a new match, the toasts a provider match raises, and usage.
// Providers here are toys registered the way a plugin registers one: no CLI, no model.
import { afterEach, describe, expect, it } from 'vitest';

import type { GameOpts, MatchSession, MoveRequest, OpponentProvider, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { createMatch, type Match } from '../../engine/game/index.js';
import { createRegistry } from '../../engine/util/index.js';
import { cloudHopper } from '../../games/cloud-hopper/engine.js';
import { ticTacToe } from '../../games/tic-tac-toe/engine.js';
import type { TttGame, TttInput } from '../../games/tic-tac-toe/module-state.js';
import { createLocalProvider, ProviderError, type DescribedProvider, type ProviderProbeDetail } from '../../providers/index.js';
import { fakeSettings } from '../app/testing/fakes.js';
import { DEFAULT_SETTINGS, createHubBus, type HubSettings, type Toast } from '../contracts/index.js';
import { createHubProviders, fallbackText, offText, type HubProviders, type Seating } from './service.js';
import { memoryUsageStore } from './usage.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tick = (): Promise<void> => sleep(0);

interface Toy extends DescribedProvider {
  probes: number;
  open: number;
  closed: number;
  readonly requests: MoveRequest[];
  detail: ProviderProbeDetail;
  decide: (request: MoveRequest, signal: AbortSignal) => Promise<{ choiceId: string; tokens?: number; costUsd?: number; quip?: string }>;
}
const READY: ProviderProbeDetail = { ok: true, state: 'ready', version: '1.2.3', models: [{ id: 'small', label: 'Small · fast', default: true }, { id: 'big', label: 'Big' }] };
function toy(id: string, name: string, detail: ProviderProbeDetail = READY): Toy {
  const p: Toy = {
    id,
    name,
    cost: { kind: 'tokens', note: `Every move ${name} makes is one model request.` },
    probes: 0,
    open: 0,
    closed: 0,
    requests: [],
    detail,
    decide: async (request) => ({ choiceId: request.candidates.at(-1)!.id, tokens: 100, costUsd: 0.001 }),
    probe: async () => {
      p.probes++;
      return p.detail;
    },
    async startMatch(): Promise<MatchSession> {
      p.open++;
      let done = false;
      return {
        decide: (request, signal) => {
          p.requests.push(request);
          return p.decide(request, signal);
        },
        close: async () => {
          if (!done) p.closed++;
          done = true;
        },
      };
    },
  };
  return p;
}

interface World {
  readonly service: HubProviders;
  readonly settings: ReturnType<typeof fakeSettings>;
  readonly registry: ReturnType<typeof createRegistry<OpponentProvider>>;
  readonly usage: ReturnType<typeof memoryUsageStore>;
  readonly toasts: Toast[];
  readonly log: string[];
  now: number;
}
let worlds: World[] = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.service.dispose();
});
function world(providers: readonly OpponentProvider[], opponents: Partial<HubSettings['opponents']> = {}, extra: { probeTtlMs?: number; moveTimeoutMs?: number } = {}): World {
  const registry = createRegistry<OpponentProvider>('provider', (p) => p.id);
  registry.register(createLocalProvider());
  for (const p of providers) registry.register(p);
  const settings = fakeSettings({ ...DEFAULT_SETTINGS, opponents: { ...DEFAULT_SETTINGS.opponents, ...opponents } });
  const bus = createHubBus();
  const toasts: Toast[] = [];
  bus.onNotice((n) => {
    if (n.type === 'toast') toasts.push(n.toast);
  });
  const log: string[] = [];
  const usage = memoryUsageStore(() => 42);
  const w: World = { registry, settings, usage, toasts, log, now: 1_000_000, service: undefined as never };
  (w as { service: HubProviders }).service = createHubProviders({ registry, settings, bus, usage, now: () => w.now, log: (m) => log.push(m), ...extra });
  worlds.push(w);
  return w;
}

const OPTS = (seats: readonly SeatInfo[]): GameOpts => ({ mode: 'vs-ai', seats, viewport: { width: 80, height: 24 }, options: {}, perks: [] });
/** Plays the seated Tic-Tac-Toe match (a person in seat 0 who takes the first free cell) until `done`. */
async function play(seating: Seating, done: (s: TttGame) => boolean, maxSteps = 3000): Promise<Match<TttGame, TttInput>> {
  const match = createMatch<TttGame, TttInput>({ game: seating.module as never, seed: 7, opts: OPTS(seating.seats) });
  for (let i = 0; i < maxSteps && !done(match.state); i++) {
    const s = match.state;
    const scripted: SeatInput<TttInput>[] = [];
    if (s.phase === 'play' && s.turn === 0 && s.turnFrames >= 2) scripted.push({ player: 0, input: { kind: 'place', cell: s.board.findIndex((v) => v < 0) } });
    match.step({ scripted });
    if (i % 3 === 0) await sleep(1);
  }
  expect(done(match.state), 'the match got where the test wanted').toBe(true);
  return match;
}

describe('the list of providers', () => {
  it('lists the built-in bot first and ready, and asks the others only when a screen asks', async () => {
    const claude = toy('claude', 'Claude');
    const codex = toy('codex', 'Codex', { ok: false, state: 'not-signed-in', version: '0.9', reason: 'Codex is installed but not signed in.', fix: 'Run "codex login".', models: [] });
    const w = world([codex, claude]);
    await tick();
    expect(w.service.list().map((v) => [v.id, v.state])).toEqual([
      ['local', 'ready'],
      ['codex', 'checking'],
      ['claude', 'checking'],
    ]);
    expect([claude.probes, codex.probes]).toEqual([0, 0]);
    let changes = 0;
    w.service.subscribe(() => changes++);
    w.service.check();
    await tick();
    expect(changes).toBeGreaterThanOrEqual(2);
    const [local, cx, cl] = w.service.list();
    expect(local).toMatchObject({ id: 'local', name: 'Built-in bot', state: 'ready', free: true, model: 'easy' });
    expect(local!.models.map((m) => m.id)).toEqual(['easy', 'normal', 'hard']);
    expect(cl).toMatchObject({ id: 'claude', state: 'ready', version: '1.2.3', free: false, costNote: 'Every move Claude makes is one model request.', model: 'small' });
    expect(cx).toMatchObject({ id: 'codex', state: 'not-signed-in', version: '0.9', reason: 'Codex is installed but not signed in.', fix: 'Run "codex login".' });
    expect(cx).not.toHaveProperty('model');
    // The same array until something changes (the shell reads it on every render).
    expect(w.service.list()).toBe(w.service.list());
  });

  it('remembers an answer for a while, asks again when told to, and asks once at a time', async () => {
    const claude = toy('claude', 'Claude');
    const w = world([claude], {}, { probeTtlMs: 1000 });
    w.service.check();
    w.service.check();
    await tick();
    expect(claude.probes).toBe(1);
    w.service.check();
    await tick();
    expect(claude.probes).toBe(1);
    w.now += 1500;
    w.service.check();
    await tick();
    expect(claude.probes).toBe(2);
    claude.detail = { ok: false, state: 'not-installed', reason: 'Claude Code is not installed.', models: [] };
    w.service.check(true);
    await tick();
    expect(claude.probes).toBe(3);
    expect(w.service.list()[1]).toMatchObject({ state: 'not-installed', reason: 'Claude Code is not installed.' });
  });

  it('never asks a provider that is turned off, and shows it as off', async () => {
    const claude = toy('claude', 'Claude');
    const w = world([claude], { providers: { claude: { off: true } } });
    w.service.check(true);
    await tick();
    expect(claude.probes).toBe(0);
    expect(w.service.list()[1]).toMatchObject({ id: 'claude', state: 'off' });
    w.settings.update({ opponents: { providers: {} } });
    expect(w.service.list()[1]).toMatchObject({ state: 'checking' });
    w.service.check();
    await tick();
    expect(w.service.list()[1]).toMatchObject({ state: 'ready' });
  });

  it('shows a provider whose check throws as a problem, and one without a cost note as paid', async () => {
    const broken: OpponentProvider = { id: 'acme.broken', name: 'Broken', probe: async () => Promise.reject(new Error('boom')), startMatch: async () => Promise.reject(new Error('no')) };
    const plain: OpponentProvider = { id: 'acme.plain', name: 'Plain', probe: async () => ({ ok: true, models: [] }), startMatch: async () => Promise.reject(new Error('no')) };
    const w = world([broken, plain]);
    w.service.check();
    await tick();
    await tick();
    expect(w.service.list()[1]).toMatchObject({ id: 'acme.broken', state: 'error', reason: 'Broken could not be checked.' });
    expect(w.service.list()[2]).toMatchObject({ id: 'acme.plain', state: 'ready', free: false });
    expect(w.service.list()[2]!.costNote).toContain('Assume every move is a paid model request');
    expect(w.log.join('\n')).toContain('provider acme.broken: the check failed: boom');
  });

  it('uses the saved model while the provider lists it, else its default; follows the registry', async () => {
    const claude = toy('claude', 'Claude');
    const w = world([claude], { providers: { claude: { model: 'big' } } });
    w.service.check();
    await tick();
    expect(w.service.list()[1]).toMatchObject({ model: 'big' });
    w.settings.update({ opponents: { providers: { claude: { model: 'retired-model' } } } });
    expect(w.service.list()[1]).toMatchObject({ model: 'small' });
    // The bot's "model" is the default strength.
    w.settings.update({ opponents: { level: 'hard' } });
    expect(w.service.list()[0]).toMatchObject({ model: 'hard' });
    const off = w.registry.register(toy('acme.toy', 'Toy'));
    expect(w.service.list().map((v) => v.id)).toEqual(['local', 'claude', 'acme.toy']);
    off();
    expect(w.service.list().map((v) => v.id)).toEqual(['local', 'claude']);
  });
});

describe('the seats of a new match', () => {
  it('seats the built-in bot at the chosen strength, with the game module untouched', () => {
    const w = world([toy('claude', 'Claude')], { level: 'hard' });
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    expect(seating.module).toBe(ticTacToe);
    expect(seating.mode).toBe('vs-ai');
    expect(seating.seats[1]).toMatchObject({ kind: 'bot', level: 'hard' });
    expect(w.service.playing()).toEqual({ gameId: 'tic-tac-toe', pick: { provider: 'local', level: 'hard', label: 'Built-in bot · Hard', free: true } });
    expect(w.toasts).toEqual([]);
    seating.end();
    expect(w.service.playing()).toBeUndefined();
  });

  it('leaves a game that cannot seat a provider exactly as it was, whatever the default says', () => {
    const w = world([toy('claude', 'Claude')], { default: 'claude' });
    const seating = w.service.seat('cloud-hopper', cloudHopper);
    expect(seating.module).toBe(cloudHopper);
    // Its own bots play at the strength that is set (Easy on a new install).
    const bots = (level?: 'hard'): unknown => world([], level !== undefined ? { level } : {}).service.seat('wake-riders', { ...cloudHopper, meta: { ...cloudHopper.meta, players: { min: 2, max: 2 }, modes: ['vs-ai'] } } as typeof cloudHopper).seats[1];
    expect(bots()).toMatchObject({ kind: 'bot', level: 'easy' });
    expect(bots('hard')).toMatchObject({ kind: 'bot', level: 'hard' });
    expect(seating.seats.every((s) => s.kind !== 'provider')).toBe(true);
    expect(w.toasts).toEqual([]);
    expect(w.service.playing()).toBeUndefined();
  });

  it('seats a ready provider: says it spends tokens before the first request, plays, counts, closes', async () => {
    const claude = toy('claude', 'Claude');
    const w = world([claude], { default: 'claude' });
    w.service.check();
    await tick();
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    expect(seating.module).not.toBe(ticTacToe);
    expect(seating.seats[1]).toMatchObject({ kind: 'provider', provider: 'claude', name: 'Claude' });
    expect(w.service.playing()).toMatchObject({ gameId: 'tic-tac-toe', pick: { provider: 'claude', model: 'small', free: false } });
    expect(claude.requests).toEqual([]);
    expect(seating.rival?.()).toEqual({ id: 'claude', moves: 0, benched: false });
    const match = await play(seating, (s) => s.phase === 'over');
    expect(seating.rival?.()).toEqual({ id: 'claude', moves: claude.requests.length, benched: false });
    // The first toast is the cost statement, raised when the match began (before any request).
    expect(w.toasts[0]).toMatchObject({ level: 'info', text: 'Tic-Tac-Toe against Claude (Small): every move it makes spends tokens.' });
    expect(w.toasts[0]!.id).toMatch(/^provider:start:/);
    expect(w.toasts.filter((t) => t.level !== 'info')).toEqual([]);
    const moves = claude.requests.length;
    expect(moves).toBeGreaterThanOrEqual(2);
    expect(match.state.board.filter((v) => v === 1).length).toBeGreaterThanOrEqual(moves);
    expect(w.usage.get('claude')).toMatchObject({ matches: 1, moves, fallbacks: 0, tokens: moves * 100 });
    expect(w.usage.get('claude').costUsd).toBeCloseTo(moves * 0.001, 6);
    expect(w.service.list()[1]!.usage.moves).toBe(moves);
    expect([claude.open, claude.closed]).toEqual([1, 0]);
    seating.end();
    await tick();
    expect([claude.open, claude.closed]).toEqual([1, 1]);
    expect(w.service.playing()).toBeUndefined();
  });

  it.each<[string, () => Promise<never> | Promise<{ choiceId: string }>, string]>([
    ['an illegal answer', async () => ({ choiceId: 'cell-99' }), 'Claude picked a move that is not legal. The built-in bot (Normal) moved instead.'],
    ['garbage', async () => Promise.reject(new ProviderError('garbage', 'not json')), "Claude's answer could not be read. The built-in bot (Normal) moved instead."],
    ['a crash', async () => Promise.reject(new ProviderError('crashed', 'exit 1')), 'Claude stopped unexpectedly. The built-in bot (Normal) moved instead.'],
    ['an error', async () => Promise.reject(new Error('503')), 'Claude reported an error. The built-in bot (Normal) moved instead.'],
  ])('tells the player when the bot moves after %s, and the match goes on', async (_name, answer, text) => {
    const claude = toy('claude', 'Claude');
    let n = 0;
    const good = claude.decide;
    claude.decide = (request, signal) => (++n === 1 ? (answer() as never) : good(request, signal));
    const w = world([claude], { default: 'claude' });
    w.service.check();
    await tick();
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    await play(seating, (s) => s.phase === 'over');
    const warnings = w.toasts.filter((t) => t.level === 'warning');
    expect(warnings.map((t) => t.text)).toEqual([text]);
    expect(warnings[0]!.id).toMatch(/^provider:fallback:/);
    expect(w.usage.get('claude')).toMatchObject({ matches: 1, fallbacks: 1 });
    expect(w.usage.get('claude').moves).toBeGreaterThanOrEqual(1);
    seating.end();
  });

  it('tells the player when a move takes too long', async () => {
    const claude = toy('claude', 'Claude');
    let n = 0;
    const good = claude.decide;
    claude.decide = (request, signal) => (++n === 1 ? new Promise(() => undefined) : good(request, signal));
    const w = world([claude], { default: 'claude' }, { moveTimeoutMs: 30 });
    w.service.check();
    await tick();
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    await play(seating, (s) => s.phase === 'over', 6000);
    expect(w.toasts.filter((t) => t.level === 'warning').map((t) => t.text)).toEqual(['Claude took longer than 0 s. The built-in bot (Normal) moved instead.']);
    seating.end();
  });

  it('gives the seat to the bot, and says why, when the chosen provider is known not to be usable', async () => {
    const codex = toy('codex', 'Codex', { ok: false, state: 'not-signed-in', reason: 'Not signed in.', models: [] });
    const w = world([codex], { default: 'codex' });
    w.service.check();
    await tick();
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    expect(seating.module).toBe(ticTacToe);
    expect(seating.seats[1]).toMatchObject({ kind: 'bot', level: 'easy' });
    expect(w.toasts.map((t) => [t.level, t.text])).toEqual([['warning', 'Tic-Tac-Toe: Codex is not signed in, so the built-in bot (Easy) plays.']]);
    expect(w.toasts[0]!.id).toMatch(/^provider:instead:/);
    expect(codex.open).toBe(0);
    seating.end();
    // Turned off: the same, and it is never started.
    w.settings.update({ opponents: { providers: { codex: { off: true } } } });
    w.toasts.length = 0;
    w.service.seat('tic-tac-toe', ticTacToe).end();
    expect(w.toasts.map((t) => t.text)).toEqual(['Tic-Tac-Toe: Codex is turned off in Rivals, so the built-in bot (Easy) plays.']);
    expect(codex.open).toBe(0);
  });

  // CR-13: a continued match was seated from the settings of the moment, so the opponent could change mid-match.
  it('seats a continued match with the opponent it was saved with, whatever the settings say now', async () => {
    const claude = toy('claude', 'Claude');
    const codex = toy('codex', 'Codex', { ok: false, state: 'not-signed-in', reason: 'Not signed in.', models: [] });
    // The settings now say: Hard bot by default.
    const w = world([claude, codex], { default: 'local', level: 'hard' });
    w.service.check();
    await tick();
    // What a new match records for its save: the opponent that really sits.
    const fresh = w.service.seat('tic-tac-toe', ticTacToe);
    expect(fresh.opponent).toEqual({ provider: 'local', level: 'hard' });
    fresh.end();
    // A run saved against Claude (the big model) continues against Claude and that model.
    const continued = w.service.seat('tic-tac-toe', ticTacToe, { provider: 'claude', level: 'normal', model: 'big' });
    expect(continued.seats[1]).toMatchObject({ kind: 'provider', provider: 'claude' });
    expect(w.service.playing()).toMatchObject({ pick: { provider: 'claude', model: 'big' } });
    expect(continued.opponent).toEqual({ provider: 'claude', level: 'normal', model: 'big' });
    continued.end();
    await tick();
    // A run saved against the Easy bot stays easy.
    const easy = w.service.seat('tic-tac-toe', ticTacToe, { provider: 'local', level: 'easy' });
    expect(easy.seats[1]).toMatchObject({ kind: 'bot', level: 'easy' });
    easy.end();
    // A run saved against a provider that cannot play now: the bot, and the player is told why.
    w.toasts.length = 0;
    const gone = w.service.seat('tic-tac-toe', ticTacToe, { provider: 'codex', level: 'normal' });
    expect(gone.seats[1]).toMatchObject({ kind: 'bot', level: 'normal' });
    expect(w.toasts.map((t) => t.text)).toEqual(['Tic-Tac-Toe: Codex is not signed in, so the built-in bot (Normal) plays.']);
    expect(gone.opponent).toEqual({ provider: 'local', level: 'normal' });
    gone.end();
    // The settings were not touched by any of it.
    expect(w.settings.get().opponents.games).toEqual({});
  });

  it('tries a provider that was never checked, and hands the match to the bot visibly when it cannot start', async () => {
    const claude = toy('claude', 'Claude');
    claude.startMatch = async () => Promise.reject(new ProviderError('not-signed-in', 'Claude is not signed in.'));
    claude.detail = { ok: false, state: 'not-signed-in', reason: 'Claude Code is installed but not signed in.', models: [] };
    const w = world([claude], { default: 'claude' });
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    expect(seating.seats[1]).toMatchObject({ kind: 'provider', provider: 'claude' });
    const match = await play(seating, (s) => s.phase === 'over');
    expect(match.state.board.filter((v) => v === 1).length).toBeGreaterThanOrEqual(2);
    // The bot played: a win here is not one over Claude.
    expect(seating.rival?.()).toEqual({ id: 'claude', moves: 0, benched: true });
    expect(w.toasts.filter((t) => t.level === 'warning').map((t) => t.text)).toEqual(['Claude is not signed in. The built-in bot (Normal) plays the rest of this match.']);
    // The match asked the provider how it is, so Providers shows what the match found.
    expect(claude.probes).toBeGreaterThanOrEqual(1);
    expect(w.service.list()[1]).toMatchObject({ state: 'not-signed-in' });
    // It took no part in the match: the bot's moves are counted as stepping in, a match is not.
    expect(w.usage.get('claude')).toMatchObject({ matches: 0, moves: 0, fallbacks: 1, tokens: 0 });
    seating.end();
  });

  // A match used to be counted when its seat was set up, so a CLI that could never be started
  // showed "3 matches · 0 moves" after three tries.
  it('counts a match once the provider took part in it, and a restarted match as a new one', async () => {
    const claude = toy('claude', 'Claude');
    const w = world([claude], { default: 'claude' });
    w.service.check();
    await tick();
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    // Seated, the cost said, nothing asked yet: no match in the usage.
    expect(w.toasts.map((t) => t.id.replace(/\d+$/, ''))).toEqual([]);
    const until = async (match: Match<TttGame, TttInput>, done: (s: TttGame) => boolean): Promise<void> => {
      for (let i = 0; i < 3000 && !done(match.state); i++) {
        const s = match.state;
        match.step({ scripted: s.phase === 'play' && s.turn === 0 && s.turnFrames >= 2 ? [{ player: 0, input: { kind: 'place', cell: s.board.findIndex((v) => v < 0) } }] : [] });
        if (i % 3 === 0) await sleep(1);
      }
      expect(done(match.state)).toBe(true);
    };
    const first = createMatch<TttGame, TttInput>({ game: seating.module as never, seed: 7, opts: OPTS(seating.seats) });
    expect(w.toasts.map((t) => t.id.replace(/\d+$/, ''))).toEqual(['provider:start:']);
    expect(w.usage.get('claude')).toMatchObject({ matches: 0, moves: 0 });
    await until(first, (s) => s.board.filter((v) => v === 1).length >= 2);
    expect(w.usage.get('claude')).toMatchObject({ matches: 1, moves: 2 });
    // Restarted (the host starts the seated module again): a new match, counted when the provider moves in it.
    const again = createMatch<TttGame, TttInput>({ game: seating.module as never, seed: 8, opts: OPTS(seating.seats) });
    expect(w.toasts.map((t) => t.id.replace(/\d+$/, ''))).toEqual(['provider:start:', 'provider:start:']);
    expect(w.usage.get('claude')).toMatchObject({ matches: 1 });
    await until(again, (s) => s.board.filter((v) => v === 1).length >= 1);
    expect(w.usage.get('claude')).toMatchObject({ matches: 2 });
    // A request that failed is taking part too: the provider was reached.
    const broken = toy('codex', 'Codex');
    broken.decide = async () => Promise.reject(new ProviderError('garbage', 'not json'));
    const w2 = world([broken], { default: 'codex' });
    w2.service.check();
    await tick();
    const second = w2.service.seat('tic-tac-toe', ticTacToe);
    await play(second, (s) => s.board.filter((v) => v === 1).length >= 1);
    expect(w2.usage.get('codex')).toMatchObject({ matches: 1, moves: 0, fallbacks: 1 });
    seating.end();
    second.end();
  });

  it('ends every running match when the hub shuts down', async () => {
    const claude = toy('claude', 'Claude');
    const w = world([claude], { default: 'claude' });
    w.service.check();
    await tick();
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    await play(seating, (s) => s.board.filter((v) => v === 1).length >= 1);
    expect([claude.open, claude.closed]).toEqual([1, 0]);
    w.service.dispose();
    await tick();
    expect([claude.open, claude.closed]).toEqual([1, 1]);
  });
});

describe('the wording of a fallback', () => {
  it('names the provider, what went wrong and who moved', () => {
    expect(fallbackText('Claude', 'timeout', 15_000, undefined)).toBe('Claude took longer than 15 s. The built-in bot (Normal) moved instead.');
    expect(fallbackText('Codex', 'illegal', 15_000, 'failures')).toBe('Codex picked a move that is not legal. That is three times in a row, so the built-in bot (Normal) plays the rest of this match.');
    expect(fallbackText('Codex', 'not-installed', 15_000, 'cannot-start')).toBe('Codex is not installed. The built-in bot (Normal) plays the rest of this match.');
    expect(offText('Claude', 'budget')).toBe("Claude has used this match's limit of 250 000 tokens. The built-in bot (Normal) plays the rest.");
    expect(offText('Claude', 'lan')).toBe('Claude does not play in matches with friends. The built-in bot (Normal) plays.');
  });
});

describe('what a provider says', () => {
  it('goes to the listener of its match, cleaned, while the player wants it', async () => {
    const claude = toy('claude', 'Claude');
    claude.decide = async (request) => ({ choiceId: request.candidates[0]!.id, quip: '"\u001b[1mCorner?\u202e How brave."' });
    const w = world([claude], { default: 'claude' });
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    const said: string[] = [];
    seating.onSay!((text) => said.push(text));
    await play(seating, (s) => s.phase === 'over');
    expect(claude.requests.every((r) => r.talk === true)).toBe(true);
    expect(said.length).toBe(claude.requests.length);
    expect(new Set(said)).toEqual(new Set(['[1mCorner? How brave.']));
    expect(JSON.stringify([w.toasts, w.log])).not.toContain('How brave');
    seating.end();
  });

  it('is not asked for when Opponent talks is off', async () => {
    const claude = toy('claude', 'Claude');
    claude.decide = async (request) => ({ choiceId: request.candidates[0]!.id, quip: 'Hi.' });
    const w = world([claude], { default: 'claude', talk: false });
    const seating = w.service.seat('tic-tac-toe', ticTacToe);
    const said: string[] = [];
    seating.onSay!((text) => said.push(text));
    await play(seating, (s) => s.phase === 'over');
    for (const r of claude.requests) expect(r).not.toHaveProperty('talk');
    expect(said).toEqual([]);
    seating.end();
  });

  it('does not exist for the built-in bot', () => {
    const w = world([]);
    expect(w.service.seat('tic-tac-toe', ticTacToe).onSay).toBeUndefined();
  });
});
