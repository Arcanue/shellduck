import { describe, expect, it } from 'vitest';

import type { GameCatalogEntry } from '../../engine/contracts/index.js';
import { ENGINE_GAMES, findEngineGame } from '../../games/catalog.js';
import { createLanGameRegistry, lanGameCount, lanGamesFromCatalog, netChoiceSpecProblems, netSecretSpecProblems, netTurnSpecProblems, type LanGameAdapter } from './games.js';
import { TICTACTOE } from './tictactoe.js';

const ttt = findEngineGame('tic-tac-toe')!;

describe('LAN games come from where the games are, not from a list in the LAN code', () => {
  it('a catalog entry that says how it is played with a friend and brings the part for it is one of them', async () => {
    const games = await lanGamesFromCatalog(ENGINE_GAMES);
    expect(games.map((g) => g.id).sort()).toEqual(['bread-lobbers', 'chess', 'four-in-a-row', 'hangman', 'pond-push', 'quack-bluff', 'rps', 'splat-standoff', 'tic-tac-toe']);
    const game = games.find((g) => g.id === 'tic-tac-toe');
    expect({ id: game!.id, title: game!.title, simAbi: game!.simAbi, seats: game!.seats }).toEqual({ id: TICTACTOE.id, title: TICTACTOE.title, simAbi: TICTACTOE.simAbi, seats: TICTACTOE.seats });
    // Counted for the doctor without loading anything.
    expect(lanGameCount(ENGINE_GAMES)).toBe(games.length);
  });

  it('a game whose spec is broken, or whose module is another game, is left out with the reason; the others still play', async () => {
    const broken: GameCatalogEntry = { meta: { ...ttt.meta, id: 'broken-net' }, load: ttt.load, loadNet: async () => ({ netAbi: '', maxMoveBytes: 0 }) };
    const wrongId: GameCatalogEntry = { meta: { ...ttt.meta, id: 'other-id' }, load: ttt.load, loadNet: ttt.loadNet! };
    const failing: GameCatalogEntry = { meta: { ...ttt.meta, id: 'no-load' }, load: () => Promise.reject(new Error('chunk missing')), loadNet: ttt.loadNet! };
    const local: GameCatalogEntry = { meta: { ...ttt.meta, id: 'local-only', net: 'local' }, load: ttt.load, loadNet: ttt.loadNet! };
    const skipped: [string, string][] = [];
    const games = await lanGamesFromCatalog([broken, wrongId, failing, local, ttt], (id, why) => skipped.push([id, why]));
    expect(games.map((g) => g.id)).toEqual(['tic-tac-toe']);
    expect(skipped.map(([id]) => id)).toEqual(['broken-net', 'other-id', 'no-load']);
    expect(skipped[0]![1]).toMatch(/netAbi is not a string; maxMoveBytes is not 1\.\.1024; start\(\) is missing/);
    expect(skipped[1]![1]).toMatch(/the module's id is "tic-tac-toe"/);
    expect(skipped[2]![1]).toBe('chunk missing');
    expect(netTurnSpecProblems(await ttt.loadNet!())).toEqual([]);
    expect(netTurnSpecProblems(null)).toEqual(['the LAN spec is not an object']);
    // The part of a game of simultaneous choices is another one.
    const rps = await findEngineGame('rps')!.loadNet!();
    expect(netChoiceSpecProblems(rps)).toEqual([]);
    expect(netTurnSpecProblems(rps)).not.toEqual([]);
    expect(netSecretSpecProblems(await findEngineGame('hangman')!.loadNet!())).toEqual([]);
    expect(netSecretSpecProblems(rps)).not.toEqual([]);
  });

  it('LAN games are a registry like the others: a plugin registers its own, an id is taken once', () => {
    const registry = createLanGameRegistry();
    expect(registry.list().map((g) => g.id)).toEqual([]);
    const plugin: LanGameAdapter = { ...TICTACTOE, id: 'plugin-game', title: 'Plugin Game' };
    const remove = registry.register(plugin);
    expect(registry.has('plugin-game')).toBe(true);
    expect(() => registry.register(plugin)).toThrow(/already registered/);
    remove();
    expect(registry.has('plugin-game')).toBe(false);
  });
});
