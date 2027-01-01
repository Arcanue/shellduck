import { describe, expect, it } from 'vitest';

import type { AnyGameModule, GameCatalogEntry } from '../engine/contracts/index.js';
import { walker } from '../engine/game/testing/toy-games.js';
import { testCaps } from '../engine/render/present-fixture.js';
import { createRegistry } from '../engine/util/index.js';
import { HUB_GAMES, findHubGame } from '../games/catalog.js';
import { classicHubEntry } from './contracts/catalog.js';
import { createHubCatalog, unavailableReason } from './catalog.js';

describe('the hub catalog', () => {
  it('lists the built-ins and a plugin game registered later', () => {
    const games = createRegistry<GameCatalogEntry>('game', (g) => g.meta.id);
    const catalog = createHubCatalog({ builtins: HUB_GAMES, games, caps: () => testCaps(), classicAvailable: true });
    expect(catalog.entries.map((e) => e.info.id)).toEqual(HUB_GAMES.map((e) => e.info.id));
    games.register({ meta: walker.meta, load: async () => walker as unknown as AnyGameModule });
    expect(catalog.get('walker')?.runtime.kind).toBe('engine');
    expect(catalog.entries).toHaveLength(HUB_GAMES.length + 1);
  });

  it('lists every game as an engine game', () => {
    for (const id of ['cloud-hopper', 'snake', 'tic-tac-toe', 'block-drop', 'byte-runner', 'token-muncher', 'chess', 'four-in-a-row', 'sudoku', 'merge-up', 'bug-sweeper', 'rps', 'hangman']) expect(findHubGame(id)?.runtime.kind, id).toBe('engine');
  });

  it('says why a game cannot run here', () => {
    const snake = findHubGame('snake')!;
    // Every built-in is an engine game now; a classic entry is built here to keep the classic path covered.
    const chess = findHubGame('chess')!;
    const oldGame = classicHubEntry({ ...chess.info, id: 'old-game' });
    expect(unavailableReason(snake, testCaps(), true)).toBeUndefined();
    expect(unavailableReason(chess, testCaps(), false)).toBeUndefined();
    expect(unavailableReason(oldGame, testCaps(), true)).toBeUndefined();
    expect(unavailableReason(oldGame, testCaps(), false)).toContain('not installed next to this sudocade');
    const weak = { ...testCaps(), tier: 'D' as const };
    expect(unavailableReason(findHubGame('cloud-hopper')!, weak, true)).toMatch(/needs a tier C terminal/);
    const catalog = createHubCatalog({ builtins: [...HUB_GAMES, oldGame], caps: () => testCaps(), classicAvailable: false });
    expect(catalog.unavailable('nope')).toBe('There is no game "nope".');
    expect(catalog.unavailable('old-game')).toContain('classic');
  });
});
