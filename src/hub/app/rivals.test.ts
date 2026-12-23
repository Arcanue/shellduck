// Who the opponent of a game is, what its Opponent page offers, the settings patches, and the words
// for cost and usage. (The screens are tested against the real service in
// src/hub/providers/section.test.ts.)
import { describe, expect, it } from 'vitest';

import { HUB_GAMES, findHubGame } from '../../games/catalog.js';
import { DEFAULT_SETTINGS, applySettingsPatch, type HubSettings } from '../contracts/index.js';
import {
  NO_USAGE,
  costLine,
  costStatement,
  opponentOptions,
  optionKeyOf,
  paidOpponent,
  patchDefaultOpponent,
  patchGameOpponent,
  patchProviderModel,
  patchProviderOff,
  perMoveText,
  providerStateText,
  resolveOpponent,
  seatsProviders,
  shortModel,
  statusLine,
  unavailableText,
  usageText,
  type ProviderView,
  type ProviderViewState,
} from './rivals.js';

const LOCAL: ProviderView = { id: 'local', name: 'Built-in bot', state: 'ready', free: true, costNote: 'Free. Runs on your computer.', models: [], usage: NO_USAGE };
const claude = (state: ProviderViewState = 'ready', extra: Partial<ProviderView> = {}): ProviderView => ({
  id: 'claude',
  name: 'Claude',
  state,
  free: false,
  costNote: 'Every move is one small model request.',
  models: [
    { id: 'haiku', label: 'Haiku · smallest and fastest', default: true },
    { id: 'sonnet', label: 'Sonnet · balanced' },
  ],
  model: 'haiku',
  usage: NO_USAGE,
  ...extra,
});
const withOpponents = (patch: Partial<HubSettings['opponents']>): HubSettings['opponents'] => ({ ...DEFAULT_SETTINGS.opponents, ...patch });
const apply = (settings: HubSettings, patch: Parameters<typeof applySettingsPatch>[1]): HubSettings => {
  const r = applySettingsPatch(settings, patch);
  expect(r.problems).toEqual([]);
  return r.settings;
};

describe('who a match is played against', () => {
  it('is the built-in bot at Easy on a fresh install: a first match is there to be won', () => {
    expect(resolveOpponent(DEFAULT_SETTINGS.opponents, 'tic-tac-toe', [LOCAL, claude()])).toEqual({ provider: 'local', level: 'easy', label: 'Built-in bot · Easy', free: true });
  });

  it('follows the default opponent and its strength, and a game can have its own', () => {
    const views = [LOCAL, claude()];
    expect(resolveOpponent(withOpponents({ level: 'hard' }), 'tic-tac-toe', views)).toMatchObject({ provider: 'local', level: 'hard', label: 'Built-in bot · Hard' });
    expect(resolveOpponent(withOpponents({ default: 'claude' }), 'tic-tac-toe', views)).toEqual({ provider: 'claude', level: 'normal', label: 'Claude', free: false, model: 'haiku' });
    const own = withOpponents({ default: 'claude', games: { 'tic-tac-toe': { provider: 'local', level: 'easy' } } });
    expect(resolveOpponent(own, 'tic-tac-toe', views)).toMatchObject({ provider: 'local', level: 'easy' });
    expect(resolveOpponent(own, 'chess', views)).toMatchObject({ provider: 'claude' });
    // A game id that is also the name of something on Object.prototype is not a saved choice.
    expect(resolveOpponent(withOpponents({}), 'constructor', views)).toMatchObject({ provider: 'local', level: 'easy' });
  });

  it.each<[ProviderViewState, string]>([
    ['not-installed', 'Claude is not installed'],
    ['not-signed-in', 'Claude is not signed in'],
    ['off', 'Claude is turned off in Rivals'],
    ['error', 'Claude has a problem (see Rivals)'],
  ])('gives the bot at the strength that is set, and says why, when the chosen provider is %s', (state, why) => {
    const pick = resolveOpponent(withOpponents({ default: 'claude', level: 'hard' }), 'tic-tac-toe', [LOCAL, claude(state)]);
    expect(pick).toEqual({ provider: 'local', level: 'hard', label: 'Built-in bot · Hard', free: true, instead: why });
    expect(unavailableText(claude(state))).toBe(why);
  });

  it('gives the bot when the chosen provider is gone (a plugin was removed)', () => {
    expect(resolveOpponent(withOpponents({ default: 'acme.toy' }), 'tic-tac-toe', [LOCAL])).toMatchObject({ provider: 'local', level: 'easy', instead: '"acme.toy" is not installed any more' });
  });

  it('tries a provider whose state was not asked yet (the match itself falls back, visibly)', () => {
    expect(resolveOpponent(withOpponents({ default: 'claude' }), 'tic-tac-toe', [LOCAL, claude('checking')])).toMatchObject({ provider: 'claude', free: false });
  });
});

describe('the rows of the Opponent page', () => {
  it('lists the bot at each strength, then every provider with what it costs or why it cannot play', () => {
    const codex: ProviderView = { id: 'codex', name: 'Codex', state: 'not-signed-in', free: false, costNote: 'x', models: [], usage: NO_USAGE };
    const rows = opponentOptions([LOCAL, claude(), codex]);
    expect(rows.map((r) => [r.key, r.label, r.note, r.available])).toEqual([
      ['local:easy', 'Built-in bot · Easy', 'free', true],
      ['local:normal', 'Built-in bot · Normal', 'free', true],
      ['local:hard', 'Built-in bot · Hard', 'free', true],
      ['claude', 'Claude', 'Haiku · uses tokens', true],
      ['codex', 'Codex', 'not signed in', false],
    ]);
    expect(optionKeyOf({ provider: 'local', level: 'hard' })).toBe('local:hard');
    expect(optionKeyOf({ provider: 'claude', level: 'normal' })).toBe('claude');
    // A provider still being checked cannot be picked yet.
    expect(opponentOptions([LOCAL, claude('checking')]).at(-1)).toMatchObject({ note: 'checking', available: false });
  });

  it('only offers a provider for engine games that say so (a classic entry never seats one)', () => {
    expect(seatsProviders(findHubGame('tic-tac-toe')!)).toBe(true);
    expect(HUB_GAMES.filter(seatsProviders).map((g) => g.info.id).sort()).toEqual(['bread-lobbers', 'chess', 'four-in-a-row', 'hangman', 'pond-push', 'quack-bluff', 'rps', 'splat-standoff', 'tic-tac-toe']);
    for (const g of HUB_GAMES.filter((e) => e.runtime.kind === 'classic')) expect(seatsProviders(g), g.info.id).toBe(false);
  });

  // What the shell asks before it starts a match from anywhere but the chooser.
  it('names the opponent a new match would spend tokens on, and none when the match is free', () => {
    const ttt = findHubGame('tic-tac-toe')!;
    const views = [LOCAL, claude()];
    // The built-in bot: free, whatever its strength.
    expect(paidOpponent(ttt, withOpponents({}), views)).toBeUndefined();
    expect(paidOpponent(ttt, withOpponents({ level: 'hard' }), views)).toBeUndefined();
    // A provider as the default opponent, or as this game's own.
    expect(paidOpponent(ttt, withOpponents({ default: 'claude' }), views)).toMatchObject({ provider: 'claude', model: 'haiku', free: false });
    expect(paidOpponent(ttt, withOpponents({ games: { 'tic-tac-toe': { provider: 'claude' } } }), views)).toMatchObject({ provider: 'claude', free: false });
    // The game's own choice wins over the default, both ways.
    expect(paidOpponent(ttt, withOpponents({ default: 'claude', games: { 'tic-tac-toe': { provider: 'local', level: 'easy' } } }), views)).toBeUndefined();
    // Not asked yet: it will be tried, so it counts as paid. Known not to be usable: the bot plays, free.
    expect(paidOpponent(ttt, withOpponents({ default: 'claude' }), [LOCAL, claude('checking')])).toMatchObject({ provider: 'claude' });
    for (const state of ['off', 'not-installed', 'not-signed-in', 'error'] as const) expect(paidOpponent(ttt, withOpponents({ default: 'claude' }), [LOCAL, claude(state)]), state).toBeUndefined();
    // A provider that says it is free is not a paid opponent.
    expect(paidOpponent(ttt, withOpponents({ default: 'claude' }), [LOCAL, claude('ready', { free: true })])).toBeUndefined();
    // A game that seats no provider (solo, or a classic one) never has one, whatever the default is.
    for (const g of HUB_GAMES.filter((e) => !seatsProviders(e))) expect(paidOpponent(g, withOpponents({ default: 'claude' }), views), g.info.id).toBeUndefined();
    expect(paidOpponent(undefined, withOpponents({ default: 'claude' }), views)).toBeUndefined();
  });
});

describe('cost and usage in words', () => {
  it('states that a match against a rival spends tokens, with the measured average; a free one has nothing to state', () => {
    expect(costStatement(LOCAL)).toBeUndefined();
    expect(costStatement(claude())).toEqual({ headline: 'This match spends tokens.', note: 'Every move is one small model request.', detail: 'Every move is one small model request.' });
    expect(costStatement(claude('ready', { usage: { matches: 2, moves: 10, fallbacks: 0, tokens: 6210, costUsd: 0 } }))?.detail).toBe('Every move is one small model request. About 621 tokens a move so far.');
    expect(costLine({ moveTimeoutMs: 15_000, matchTokens: 250_000 })).toBe('Every move spends tokens. After 250 000 in a match, the bot takes over.');
    expect(shortModel('Haiku · smallest and fastest')).toBe('Haiku');
    expect(shortModel('gpt-small')).toBe('gpt-small');
  });

  it('words the usage so far as one line, and says nothing before the first match', () => {
    expect(usageText(NO_USAGE)).toBeUndefined();
    expect(perMoveText(NO_USAGE)).toBeUndefined();
    expect(usageText({ matches: 1, moves: 1, fallbacks: 0, tokens: 0, costUsd: 0 })).toBe('1 move in 1 match');
    expect(usageText({ matches: 3, moves: 14, fallbacks: 1, tokens: 8694, costUsd: 0.0168 })).toBe('8 694 tokens in 3 matches · $0.02');
    expect(usageText({ matches: 3, moves: 14, fallbacks: 4, tokens: 1200, costUsd: 0.0031 })).toBe('1 200 tokens in 3 matches · $0.0031');
    // A match where only the bot moved (the rival never answered) is still usage.
    expect(usageText({ matches: 1, moves: 0, fallbacks: 2, tokens: 0, costUsd: 0 })).toBe('0 moves in 1 match');
  });

  it('gives a rival one line only when there is something to say', () => {
    expect(statusLine({ state: 'ready' }, false)).toBeUndefined();
    expect(statusLine({ state: 'ready' }, true)).toBe('Your default rival');
    // A default that cannot play says why, not that it is the default.
    expect((['not-installed', 'not-signed-in', 'error', 'off', 'checking'] as const).map((state) => statusLine({ state }, true))).toEqual(['Not installed', 'Not signed in', 'Has a problem', 'Turned off', 'Checking…']);
  });

  it('names every state', () => {
    expect((['ready', 'not-installed', 'not-signed-in', 'error', 'off', 'checking'] as const).map(providerStateText)).toEqual(['ready', 'not installed', 'not signed in', 'problem', 'off', 'checking']);
  });
});

describe('the settings patches', () => {
  it('sets the default opponent, a model, and a game\'s own opponent, keeping the rest', () => {
    let s = apply(DEFAULT_SETTINGS, patchDefaultOpponent('claude'));
    expect(s.opponents).toEqual({ default: 'claude', level: 'easy', talk: true, providers: {}, games: {} });
    s = apply(s, patchProviderModel(s.opponents, 'claude', 'sonnet'));
    s = apply(s, patchProviderModel(s.opponents, 'codex', 'gpt-small'));
    expect(s.opponents.providers).toEqual({ claude: { model: 'sonnet' }, codex: { model: 'gpt-small' } });
    s = apply(s, patchGameOpponent(s.opponents, 'tic-tac-toe', { provider: 'local', level: 'hard' }));
    s = apply(s, patchGameOpponent(s.opponents, 'chess', { provider: 'claude' }));
    expect(s.opponents.games).toEqual({ 'tic-tac-toe': { provider: 'local', level: 'hard' }, chess: { provider: 'claude' } });
    expect(s.opponents.default).toBe('claude');
  });

  it('turning the default opponent off gives the default back to the built-in bot', () => {
    let s = apply(DEFAULT_SETTINGS, patchDefaultOpponent('claude'));
    s = apply(s, patchProviderModel(s.opponents, 'claude', 'sonnet'));
    s = apply(s, patchProviderOff(s.opponents, 'claude', true));
    expect(s.opponents).toMatchObject({ default: 'local', providers: { claude: { model: 'sonnet', off: true } } });
    // Back on: the model is kept, the default stays with the bot until the player says otherwise.
    s = apply(s, patchProviderOff(s.opponents, 'claude', false));
    expect(s.opponents).toMatchObject({ default: 'local', providers: { claude: { model: 'sonnet' } } });
    expect(s.opponents.providers.claude).not.toHaveProperty('off');
    // Turning off a provider that is not the default leaves the default alone.
    s = apply(apply(s, patchDefaultOpponent('claude')), patchProviderOff(s.opponents, 'codex', true));
    expect(s.opponents.default).toBe('claude');
  });
});
