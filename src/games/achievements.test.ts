// Every game's achievements as data (./achievements.ts): each catalog game has its set, the game
// declares that same array, the sets are well formed, and each rule asks for something the hub knows.
// That the rules can fire is each game's own test (./<id>/achievements.test.ts).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canSeatProvider } from '../engine/app/seats.js';
import { validateAchievements } from '../engine/contracts/index.js';
import { HUB_ACHIEVEMENTS, HUB_TITLE, localId } from '../hub/achievements/index.js';
import { GAME_ACHIEVEMENTS } from './achievements.js';
import { ENGINE_GAMES } from './catalog.js';

const GAMES = ENGINE_GAMES.map((g) => [g.meta.id, g] as const);
const setOf = (id: string) => GAME_ACHIEVEMENTS[id] ?? [];

describe('every game has its achievements', () => {
  it('has a set for every catalog game and none for anything else', () => {
    expect(Object.keys(GAME_ACHIEVEMENTS).sort()).toEqual(GAMES.map(([id]) => id).sort());
  });

  it.each(GAMES)('%s: eight, well formed, at most two hidden, all three medals', (id) => {
    const specs = setOf(id);
    expect(specs).toHaveLength(8);
    expect(validateAchievements(specs)).toEqual([]);
    expect(new Set(specs.map((s) => localId(id, s.id))).size).toBe(8);
    expect(new Set(specs.map((s) => s.title.toLowerCase())).size).toBe(8);
    expect(specs.filter((s) => s.hidden === true).length).toBeLessThanOrEqual(2);
    for (const s of specs) {
      expect(s.title.length, s.id).toBeLessThanOrEqual(28);
      expect(s.description, s.id).toMatch(/^\S.{8,88}\.$/);
      if (s.tease !== undefined) expect(s.hidden, `${s.id}: only a hidden one has a tease`).toBe(true);
      expect(s.tease?.toLowerCase() ?? '', s.id).not.toContain(s.title.toLowerCase());
    }
    expect(new Set(specs.map((s) => s.medal))).toEqual(new Set(['bronze', 'silver', 'gold']));
  });

  it.each(GAMES)('%s: the game declares the same array', async (id, game) => {
    const module = await game.load();
    expect(module.events?.achievements).toBe(setOf(id));
  });

  it.each(GAMES)('%s: a rule on the bot level only where the hub chooses that level', async (id, game) => {
    // The hub's opponent picker sets the level of these games only (src/hub/providers/service.ts
    // `seat`); chess is among them but asks for its bot's level itself, so the hub's is not the one played.
    const chosen = id !== 'chess' && canSeatProvider(await game.load());
    for (const s of setOf(id)) if (s.rule?.kind === 'ends' && s.rule.level !== undefined) expect(chosen, s.id).toBe(true);
  });

  it('loads no game code: the sets import the engine contracts only', () => {
    const dir = import.meta.dirname;
    for (const id of readdirSync(dir)) {
      const file = join(dir, id, 'achievements.ts');
      if (!existsSync(file)) continue;
      const from = [...readFileSync(file, 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      expect(from, id).toEqual(['../../engine/contracts/index.js']);
    }
  });
});

describe('the hub-wide set', () => {
  it('is 12 to 16, with unique ids, plain descriptions and all three medals', () => {
    expect(HUB_ACHIEVEMENTS.length).toBeGreaterThanOrEqual(12);
    expect(HUB_ACHIEVEMENTS.length).toBeLessThanOrEqual(16);
    expect(new Set(HUB_ACHIEVEMENTS.map((s) => s.id)).size).toBe(HUB_ACHIEVEMENTS.length);
    for (const s of HUB_ACHIEVEMENTS) {
      expect(s.id).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
      expect(s.description, s.id).toMatch(/^[A-Z].{8,78}\.$/);
    }
    expect(new Set(HUB_ACHIEVEMENTS.map((s) => s.medal))).toEqual(new Set(['bronze', 'silver', 'gold']));
    expect(HUB_TITLE).toBe('Ducky Games');
  });
});
