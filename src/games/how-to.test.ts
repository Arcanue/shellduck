import { describe, expect, it } from 'vitest';

import { helpEntries } from '../engine/input/index.js';
import { HUB_GAMES } from './catalog.js';
import { HOW_TO } from './how-to.js';

/** The key legends (as the help sheet writes them) that a how-to key stands for; mouse words stand for none. */
function legends(key: string): readonly string[] {
  if (key === '←↑↓→') return ['←', '↑', '↓', '→'];
  if (key === '←→') return ['←', '→'];
  if (key === '↑↓') return ['↑', '↓'];
  const range = /^([1-9])–([1-9])$/.exec(key);
  if (range !== null) return Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => String(Number(range[1]) + i));
  if (key === 'A–Z' || /click|drag|mouse/i.test(key)) return [];
  return [key];
}

describe('how to play', () => {
  it('every game has one, and nothing else does', () => {
    expect(Object.keys(HOW_TO).sort()).toEqual(HUB_GAMES.map((g) => g.info.id).sort());
    for (const g of HUB_GAMES) expect(g.info.howTo, g.info.id).toBe(HOW_TO[g.info.id]);
  });

  it('is short: one goal, at most seven keys, a few words each', () => {
    for (const [id, how] of Object.entries(HOW_TO)) {
      expect([...how.goal].length, id).toBeLessThanOrEqual(52);
      expect(how.keys.length, id).toBeGreaterThanOrEqual(1);
      expect(how.keys.length, id).toBeLessThanOrEqual(7);
      for (const [key, does] of how.keys) {
        expect([...key].length, `${id} ${key}`).toBeLessThanOrEqual(11);
        expect([...does].length, `${id} ${does}`).toBeLessThanOrEqual(24);
      }
    }
  });

  it.each(HUB_GAMES.map((g) => [g.info.id, g] as const))('%s: every key it names is bound in the game', async (id, entry) => {
    if (entry.runtime.kind !== 'engine') return;
    const game = await entry.runtime.load();
    const bound = new Set(helpEntries(game.keymap !== undefined ? [game.keymap] : [], 1).flatMap((e) => e.keys.map((k) => k.toLowerCase())));
    for (const [key] of HOW_TO[id]!.keys) for (const legend of legends(key)) expect(bound.has(legend.toLowerCase()), `${id}: ${legend} (bound: ${[...bound].join(' ')})`).toBe(true);
  });
});
