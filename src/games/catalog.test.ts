import { describe, expect, it } from 'vitest';
import { canSeatProvider } from '../engine/app/seats.js';
import { validateControls } from '../engine/input/index.js';
import { validateHubCatalog } from '../hub/contracts/catalog.js';
import { AI_SEATS_LIVE, ENGINE_GAMES, findHubGame, HUB_GAMES, hubBuiltins, VERSUS_AI_CAPABLE } from './catalog.js';
import { GAMES } from './index.js';

describe('HUB_GAMES', () => {
  it('lists every legacy game once, plus every engine game', () => {
    const ids = HUB_GAMES.map((g) => g.info.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const legacy of GAMES) expect(ids, legacy.id).toContain(legacy.id);
    for (const engine of ENGINE_GAMES) expect(findHubGame(engine.meta.id)?.runtime.kind).toBe('engine');
    // Nothing else: one entry per legacy or engine id (worked out, so a new game needs no edit here).
    expect(HUB_GAMES).toHaveLength(new Set([...GAMES.map((g) => g.id), ...ENGINE_GAMES.map((g) => g.meta.id)]).size);
  });

  it('has an engine entry for every game, and no classic ones', () => {
    expect(HUB_GAMES.filter((g) => g.runtime.kind === 'engine')).toHaveLength(HUB_GAMES.length);
    expect(HUB_GAMES.filter((g) => g.runtime.kind === 'classic')).toEqual([]);
    expect(ENGINE_GAMES.map((g) => g.meta.id).sort()).toEqual(HUB_GAMES.map((g) => g.info.id).sort());
  });

  it('lists the old Ink version of a game when SUDOCADE_CLASSIC_IDS names it', () => {
    expect(hubBuiltins({})).toBe(HUB_GAMES);
    const list = hubBuiltins({ SUDOCADE_CLASSIC_IDS: 'block-drop, nope' });
    expect(list.map((g) => g.info.id)).toEqual(HUB_GAMES.map((g) => g.info.id));
    expect(list.filter((g) => g.runtime.kind === 'classic').map((g) => g.info.id)).toEqual(['block-drop']);
    expect(validateHubCatalog(list, new Set(GAMES.map((g) => g.id)))).toEqual([]);
  });

  it('is a valid catalog whose classic entries point at legacy games', () => {
    expect(validateHubCatalog(HUB_GAMES, new Set(GAMES.map((g) => g.id)))).toEqual([]);
  });

  it('knows the games that can seat an AI, and advertises it for the engine games that are ported', () => {
    // Every legacy Claude-capable game, plus the engine-only party games that bring an agent seat.
    for (const g of GAMES.filter((x) => x.vsClaude)) expect(VERSUS_AI_CAPABLE, g.id).toContain(g.id);
    for (const id of ['bread-lobbers', 'pond-push', 'quack-bluff']) expect(VERSUS_AI_CAPABLE, id).toContain(id);
    for (const id of VERSUS_AI_CAPABLE) expect(findHubGame(id), id).toBeDefined();
    expect(AI_SEATS_LIVE).toBe(true);
    // Only a ported (engine) game can seat a provider; a classic entry never advertises one.
    const advertised = HUB_GAMES.filter((g) => g.info.vsProviders);
    for (const g of advertised) expect(g.runtime.kind, g.info.id).toBe('engine');
    for (const g of advertised) expect(VERSUS_AI_CAPABLE, g.info.id).toContain(g.info.id);
    expect(advertised.map((g) => g.info.id)).toContain('tic-tac-toe');
    for (const id of VERSUS_AI_CAPABLE) expect(findHubGame(id)?.info.modes, id).toContain('vs-ai');
  });

  // The provider service seats a rival wherever the module can take one. A game that could and did not
  // say so here (Splat Standoff) had no Opponent page, and started against a paid default rival unasked.
  it('every game a provider can be seated in says so, and no other', async () => {
    for (const g of HUB_GAMES) {
      if (g.runtime.kind !== 'engine') continue;
      expect(g.info.vsProviders, g.info.id).toBe(canSeatProvider(await g.runtime.load()) && AI_SEATS_LIVE);
    }
  });

  // GM-13: the copy promised what Phase 1 does not do (AI providers, difficulty picks) or left keys out.
  it('only promises what the games do today', () => {
    for (const g of HUB_GAMES) expect(`${g.info.tagline} ${g.info.description}`, g.info.id).not.toMatch(/\bAI\b|provider/i);
    expect(findHubGame('chess')?.info.description).toContain('the built-in engine');
    expect(findHubGame('tic-tac-toe')?.info.description).not.toMatch(/easy|normal|hard/);
    expect(findHubGame('cloud-hopper')?.info.controls).toBe('Space, Up, W or Enter flap · P pause · R restart · click flaps');
  });

  it('uses the hub wording, not the legacy Claude-only taglines', () => {
    for (const g of HUB_GAMES) expect(`${g.info.tagline} ${g.info.description}`, g.info.id).not.toMatch(/\bClaude\b/);
  });

  // The party games of this stream: all engine games with a live preview, bots only until AI seats
  // are live, and no LAN mode before the net stream drives them.
  it('lists the four party games truthfully', () => {
    for (const id of ['bread-lobbers', 'quack-bluff', 'pond-push', 'splash-arena']) {
      const g = findHubGame(id)!;
      expect(g.runtime.kind, id).toBe('engine');
      expect(g.preview, id).toBe('live');
      expect(g.info.modes, id).toEqual(['vs-ai']);
      expect(g.info.players.min, id).toBe(2);
      // Splash Arena is real-time, so it never seats an agent; the three turn games do once seats are live.
      expect(g.info.vsProviders, id).toBe(id !== 'splash-arena' && AI_SEATS_LIVE);
    }
    expect(VERSUS_AI_CAPABLE).not.toContain('splash-arena');
  });
});

describe('ENGINE_GAMES controls', () => {
  it('every game that declares control schemes declares them validly against its keymap', async () => {
    let declared = 0;
    for (const entry of ENGINE_GAMES) {
      const game = await entry.load();
      if (game.controls === undefined) continue;
      declared++;
      expect(validateControls(game.controls, game.keymap), entry.meta.id).toEqual([]);
    }
    expect(declared).toBeGreaterThanOrEqual(1);
  });

  // CR-02 (finish): Settings lists the schemes from the catalog, so the catalog must say what each game offers.
  it('every hub entry lists exactly the schemes its module offers (none for a game without controls)', async () => {
    for (const entry of ENGINE_GAMES) {
      const game = await entry.load();
      expect(findHubGame(entry.meta.id)?.info.schemes, entry.meta.id).toEqual(game.controls?.schemes);
    }
  });
});
