// Rivals: true states from 60x20 to 200x60, every control by keys and by mouse, and what the pages
// write into settings.
import { describe, expect, it } from 'vitest';

import type { OpponentProvider } from '../../../engine/contracts/index.js';
import { BUILTIN_THEMES, GLYPH_CONTRAST } from '../../../tui/index.js';
import { faintWords } from '../testing/contrast.js';
import { closeScreensAfterEach, fits, screen, SIZES, tick } from '../testing/rival-screens.js';

closeScreensAfterEach();

describe('Rivals', () => {
  it.each(SIZES)('is a deck to move through with ←→, one line only when it matters, at %ix%i', async (w, hgt) => {
    const s = await screen('providers', [w, hgt], { tier: 0 });
    fits(s, [w, hgt]);
    expect(s.text()).toMatch(/\bBot\b/);
    expect(s.text()).toContain('Your default rival');
    s.keys('right');
    s.pass(500);
    // Claude can play and is not the default: nothing to add.
    expect(s.text()).toContain('Claude');
    expect(s.text()).not.toMatch(/Your default rival|Not signed in/);
    s.keys('right');
    s.pass(500);
    expect(s.text()).toContain('Not signed in');
    fits(s, [w, hgt]);
    // The last card is the last.
    s.keys('right');
    expect(s.text()).toContain('Not signed in');
  });

  it('asks the rivals for their state when it opens (their own commands, no model), once', async () => {
    const s = await screen('providers');
    expect([s.claude.probes, s.codex.probes]).toEqual([1, 1]);
    s.keys('right', 'right', 'enter');
    await tick();
    expect([s.claude.probes, s.codex.probes]).toEqual([1, 1]);
  });

  it('Enter opens the lit rival, Esc comes back to the same card', async () => {
    const s = await screen('providers', [160, 48], { tier: 0 });
    s.keys('right', 'enter');
    s.pass(400);
    expect(s.text()).toContain('Make default');
    s.keys('escape');
    s.pass(400);
    expect(s.ui.root.focused()).toBe('rivals.deck');
    s.keys('enter');
    s.pass(400);
    expect(s.text()).toMatch(/Model . Haiku/);
  });

  it('a click on a neighbour brings it to the middle, a second one opens it', async () => {
    const s = await screen('providers', [120, 36], { tier: 0 });
    s.click('Claude');
    s.pass(500);
    expect(s.text()).not.toContain('Make default');
    // The card, not the title over it.
    const card = s.text().split('\n').map((line, y) => ({ x: line.indexOf('Claude'), y })).filter((p) => p.x >= 0).at(-1)!;
    s.ui.click(card.x, card.y);
    s.pass(400);
    expect(s.text()).toContain('Make default');
  });

  it.each(SIZES)("the bot's page sets its strength at %ix%i", async (w, hgt) => {
    const s = await screen('providers/local', [w, hgt]);
    fits(s, [w, hgt]);
    expect(s.text()).toContain('Strength · Normal');
    // It is free, always there, and has no model to pick.
    expect(s.text()).not.toMatch(/tokens|Model|Offered|Check again/);
    s.keys('right');
    expect(s.opponents().level).toBe('hard');
    expect(s.text()).toContain('Strength · Hard');
    s.keys('left', 'left');
    expect(s.opponents().level).toBe('easy');
  });

  it.each(SIZES)("a rival's page makes it the default, picks its model and says what a match costs, at %ix%i", async (w, hgt) => {
    const s = await screen('providers/claude', [w, hgt]);
    fits(s, [w, hgt]);
    expect(s.flat()).toContain('Every move spends tokens. After 250 000 in a match, the bot takes over.');
    s.keys('enter');
    expect(s.opponents().default).toBe('claude');
    expect(s.text()).toContain('Your default rival');
    s.click('Model · Haiku');
    s.keys('right');
    expect(s.opponents().providers.claude).toEqual({ model: expect.any(String) });
    expect(s.text()).toMatch(/Model · (Sonnet|Opus)/);
    // The default can be given back.
    s.click('Use the bot by default');
    expect(s.opponents().default).toBe('local');
    fits(s, [w, hgt]);
  });

  it('steps through the models with ←→ and shows them by their short name', async () => {
    const s = await screen('providers/claude');
    expect(s.ui.root.focus('rival.model')).toBe(true);
    s.keys('right');
    expect(s.opponents().providers.claude).toEqual({ model: 'sonnet' });
    s.keys('right');
    expect(s.opponents().providers.claude).toEqual({ model: 'opus' });
    expect(s.text()).toContain('Model · Opus');
    expect(s.providers.list()[1]).toMatchObject({ model: 'opus' });
    s.keys('left', 'left');
    expect(s.opponents().providers.claude).toEqual({ model: 'haiku' });
  });

  it('takes a rival out of the games (never asked, never started) and back; off takes the default away', async () => {
    const s = await screen('providers/claude', [160, 48], { opponents: { default: 'claude' } });
    s.click('Offered in games');
    expect(s.opponents()).toMatchObject({ default: 'local', providers: { claude: { off: true } } });
    expect(s.text()).toContain('Turned off');
    // It cannot be made the default, nor asked, while it is off.
    expect(s.text()).not.toMatch(/Make default|Check again/);
    const probes = s.claude.probes;
    s.providers.check(true);
    await tick();
    expect(s.claude.probes).toBe(probes);
    s.click('Offered in games');
    await tick();
    expect(s.opponents().providers.claude).toEqual({});
    expect(s.text()).toContain('Make default');
  });

  it.each(SIZES)('a rival with a problem says what to do about it, cannot be the default, and is asked again, at %ix%i', async (w, hgt) => {
    const s = await screen('providers/codex', [w, hgt]);
    fits(s, [w, hgt]);
    expect(s.text()).toContain('Not signed in');
    expect(s.flat()).toContain('Run "codex login" in a terminal, then Check again.');
    expect(s.text()).not.toContain('Make default');
    expect(s.ui.root.focused()).toBe('rival.check');
    const before = s.codex.probes;
    s.codex.detail = { ok: true, state: 'ready', version: '0.179.0', models: [] };
    s.keys('enter');
    await tick();
    await tick();
    expect(s.codex.probes).toBe(before + 1);
    expect(s.text()).toContain('Make default');
  });

  it('shows what a rival used, as it is counted', async () => {
    const s = await screen('providers/claude');
    expect(s.text()).not.toContain('So far');
    s.usage.add('claude', { matches: 1 });
    s.usage.add('claude', { moves: 4, tokens: 2484, costUsd: 0.0048 });
    await tick();
    expect(s.flat()).toContain('So far 2 484 tokens in 1 match · $0.0048');
  });

  it('has a card and a page for a rival a plugin registered', async () => {
    const plain: OpponentProvider = { id: 'acme.toy', name: 'Acme Toy', probe: async () => ({ ok: true, models: [] }), startMatch: async () => Promise.reject(new Error('no')) };
    const s = await screen('providers', [160, 48], { extra: [plain], tier: 0 });
    s.keys('right', 'right', 'right', 'enter');
    s.pass(400);
    expect(s.text()).toContain('Acme Toy');
    expect(s.flat()).toContain('Every move spends tokens');
    // It lists no models: nothing to pick.
    expect(s.text()).not.toContain('Model');
  });
});

describe.each(BUILTIN_THEMES.map((t) => [t.id, t] as const))('in %s', (_, theme) => {
  it('every word reads on the pond (3:1)', async () => {
    for (const at of ['providers', 'providers/local', 'providers/claude', 'providers/codex']) {
      for (const [w, hgt] of SIZES) {
        const s = await screen(at, [w, hgt], { tier: 3, opponents: { default: 'claude' } });
        s.ui.setTheme(theme.tokens);
        s.pass(700);
        expect(faintWords(s.ui, w, hgt, GLYPH_CONTRAST), `${at} ${w}`).toEqual([]);
      }
    }
  }, 20_000);

  it('a sideways swipe goes the way the fingers go', async () => {
    const s = await screen('providers', [160, 48], { tier: 0 });
    s.ui.wheel(80, 20, 'right');
    s.pass(400);
    expect(s.text()).not.toContain('Your default rival');
    s.ui.wheel(80, 20, 'left');
    s.pass(400);
    expect(s.text()).toContain('Your default rival');
  });
});
