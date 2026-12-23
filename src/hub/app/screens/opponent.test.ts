// A game's Opponent page: who can be chosen, what is said about the cost, and that no match spends
// tokens before the page has said so.
import { describe, expect, it } from 'vitest';

import { ticTacToe } from '../../../games/tic-tac-toe/engine.js';
import { BUILTIN_THEMES, GLYPH_CONTRAST } from '../../../tui/index.js';
import type { GameSlot } from '../../contracts/index.js';
import { LAUNCH_DEDUPE_MS } from '../shell.js';
import { faintWords } from '../testing/contrast.js';
import { closeScreensAfterEach, fits, LAUNCH, launches, screen, SIZES, tick } from '../testing/rival-screens.js';

closeScreensAfterEach();

const PAGE = 'games/game/tic-tac-toe/opponent';
/** Play against Claude, with what it costs on screen. */
const AGREED = { ...LAUNCH, agreed: 'claude' };
const LIVE: GameSlot = { status: 'paused', gameId: 'tic-tac-toe', runtime: 'engine', startedAt: 0, reasons: ['menu'] } as never;
const COST = 'Every move Claude makes is one small model request through your Claude sign-in. It counts against your plan or API credit.';

describe("a game's Opponent page", () => {
  it.each(SIZES)('offers the bot at three strengths and every rival, with the cost of the choice, at %ix%i', async (w, hgt) => {
    const s = await screen(PAGE, [w, hgt]);
    fits(s, [w, hgt]);
    expect(s.text()).toMatch(/Built-in bot · Normal +free/);
    expect(s.text()).toContain('Play against Built-in bot · Normal');
    expect(s.text()).not.toContain('spends tokens');
    s.keys('up');
    expect(s.text()).toMatch(/Built-in bot · Easy +free/);
    s.keys('down', 'down');
    expect(s.opponents().games).toEqual({ 'tic-tac-toe': { provider: 'local', level: 'hard' } });
    // Claude: what the match costs stands there before the button is pressed.
    s.keys('down');
    s.pass(400);
    expect(s.opponents().games).toEqual({ 'tic-tac-toe': { provider: 'claude' } });
    expect(s.text()).toMatch(/Claude +Haiku · uses tokens/);
    expect(s.flat()).toContain('This match spends tokens.');
    expect(s.flat()).toContain(COST);
    expect(s.text()).toContain('Play against Claude');
    fits(s, [w, hgt]);
    // Codex cannot play: the choice stays with Claude and the page says why.
    s.keys('down');
    s.pass(400);
    expect(s.opponents().games).toEqual({ 'tic-tac-toe': { provider: 'claude' } });
    expect(s.text()).toMatch(/Codex +not signed in/);
    expect(s.flat()).toContain('Run "codex login" in a terminal, then Check again.');
    s.keys('enter');
    expect(launches(s)).toEqual([]);
    // Back on Claude, Enter plays.
    s.keys('up');
    s.pass(LAUNCH_DEDUPE_MS + 80);
    s.keys('enter');
    expect(launches(s)).toEqual([AGREED]);
  });

  it.each(SIZES)('works with the mouse at %ix%i', async (w, hgt) => {
    const s = await screen(PAGE, [w, hgt], { opponents: { games: { 'tic-tac-toe': { provider: 'local', level: 'hard' } } } });
    s.click('Claude');
    expect(s.opponents().games).toEqual({ 'tic-tac-toe': { provider: 'claude' } });
    expect(launches(s)).toEqual([]);
    expect(s.flat()).toContain(COST);
    s.click('Codex');
    expect(s.opponents().games).toEqual({ 'tic-tac-toe': { provider: 'claude' } });
    s.click('Claude');
    s.click('Play against Claude');
    expect(launches(s)).toEqual([AGREED]);
  });

  it('opens on the saved choice, and says so when that rival cannot play any more', async () => {
    const s = await screen(PAGE, [80, 24], { opponents: { games: { 'tic-tac-toe': { provider: 'codex' } } } });
    expect(s.flat()).toContain('Codex is not signed in, so the bot plays.');
    expect(s.text()).toContain('Play against Built-in bot · Normal');
  });

  it('follows the default rival when the game has no choice of its own', async () => {
    const s = await screen(PAGE, [80, 24], { opponents: { default: 'claude', providers: { claude: { model: 'sonnet' } } } });
    expect(s.text()).toMatch(/Claude +Sonnet · uses tokens/);
    expect(s.text()).toContain('Play against Claude');
  });

  it('is the page of the game where nobody can be chosen', async () => {
    const s = await screen('games/game/cloud-hopper/opponent');
    expect(s.text()).not.toMatch(/Built-in bot|Play against/);
  });

  it('starts nothing on the way out: Esc keeps the choice', async () => {
    const s = await screen(PAGE);
    s.keys('down', 'escape');
    s.pass(400);
    expect(launches(s)).toEqual([]);
    expect(s.text()).not.toContain('Play against');
    expect(s.opponents().games).toEqual({ 'tic-tac-toe': { provider: 'local', level: 'hard' } });
  });

  it('a live match keeps its opponent: the page says so, and another one starts a new match on a second Enter', async () => {
    const s = await screen(PAGE, [80, 24], { slot: LIVE });
    // The service seated the live match against the bot at Normal.
    const seating = s.providers.seat('tic-tac-toe', ticTacToe);
    s.keys('down', 'up');
    expect(s.text()).toContain('Resume against Built-in bot · Normal');
    s.keys('down', 'down');
    s.pass(400);
    expect(s.text()).toContain('New match against Claude');
    expect(s.flat()).toContain('This ends your match against Built-in bot · Normal.');
    expect(s.flat()).toContain(COST);
    // Enter goes to the button that says so; a held or doubled one stops there.
    s.keys('enter', 'enter');
    s.services.clock.advance(400);
    s.keys('enter');
    expect(launches(s)).toEqual([]);
    s.services.clock.advance(600);
    s.keys('enter');
    expect(launches(s)).toEqual([{ type: 'game.quit' }, { ...AGREED, fresh: true }]);
    seating.end();
  });
});

// Enter on a game whose opponent is paid must not start it: the page that states the cost comes first.
describe('a match that spends tokens starts only from the Opponent page', () => {
  const GAME = 'games/game/tic-tac-toe';

  it.each(SIZES)('Play on a game whose default rival is paid opens the page with the cost at %ix%i; Enter there plays, but not a doubled or held one', async (w, hgt) => {
    const s = await screen(GAME, [w, hgt], { opponents: { default: 'claude' } });
    s.keys('enter');
    await tick();
    expect(launches(s)).toEqual([]);
    s.pass(80);
    expect(s.text()).toContain('Play against Claude');
    expect(s.flat()).toContain('This match spends tokens.');
    expect(s.flat()).toContain(COST);
    fits(s, [w, hgt]);
    // A key held down: every press counts from the one before it, however long it is held.
    for (let i = 0; i < 40; i++) {
      s.services.clock.advance(LAUNCH_DEDUPE_MS - 100);
      s.keys('enter');
    }
    expect(launches(s)).toEqual([]);
    s.services.clock.advance(LAUNCH_DEDUPE_MS + 1);
    s.keys('enter');
    expect(launches(s)).toEqual([AGREED]);
  });

  it('the Opponent button of the game leads there too, and a held Enter does not run through it', async () => {
    const s = await screen(GAME, [160, 48], { opponents: { default: 'claude' } });
    s.click('Opponent');
    await tick();
    s.keys('enter');
    expect(launches(s)).toEqual([]);
    expect(s.text()).toContain('Play against Claude');
  });

  it('the command palette cannot start one either', async () => {
    const s = await screen('games', [120, 40], { opponents: { default: 'claude' } });
    s.ui.key('ctrl+k');
    s.ui.type('play tic-tac-toe');
    s.ui.key('enter');
    await tick();
    s.pass(80);
    expect(launches(s)).toEqual([]);
    expect(s.flat()).toContain(COST);
  });

  it('a free opponent, and a game that seats nobody, start at once', async () => {
    const bot = await screen(GAME);
    bot.keys('enter');
    expect(launches(bot)).toEqual([LAUNCH]);
    // Claude is the default rival, but Cloud Hopper has no opponent at all.
    const solo = await screen('games/game/cloud-hopper', [160, 48], { opponents: { default: 'claude' } });
    solo.keys('enter');
    expect(launches(solo)).toEqual([{ type: 'game.launch', gameId: 'cloud-hopper' }]);
    // A rival that is known not to be able to play is not a paid opponent: the bot plays, and the match says why.
    const out = await screen(GAME, [160, 48], { opponents: { default: 'codex' } });
    out.providers.check();
    await tick();
    await tick();
    out.keys('enter');
    expect(launches(out)).toEqual([LAUNCH]);
  });

  it('a paused match of that game is resumed without asking again: its cost was stated when it started', async () => {
    const slot: GameSlot = { status: 'paused', gameId: 'tic-tac-toe', runtime: 'engine', startedAt: 0, reasons: ['menu'] } as never;
    const s = await screen(GAME, [160, 48], { slot, opponents: { default: 'claude' } });
    s.keys('enter');
    expect(launches(s)).toEqual([]);
    expect(s.commands.filter((c) => c.type === 'game.resume')).toEqual([{ type: 'game.resume' }]);
  });

  it('once the match is on, the page is gone: leaving the game leads to what was there before it', async () => {
    const s = await screen(GAME, [160, 48], { opponents: { default: 'claude' } });
    s.keys('enter');
    s.pass(LAUNCH_DEDUPE_MS + 80);
    s.keys('enter');
    expect(launches(s)).toEqual([AGREED]);
    s.services.bus.command({ type: 'game.quit' });
    s.pass(400);
    expect(s.text()).not.toContain('Play against');
    expect(s.text()).toContain('Opponent');
    s.keys('escape');
    s.pass(400);
    expect(s.text()).not.toContain('Opponent');
  });
});

// The page started whatever was saved, under a button that named the opponent chosen now: a saved
// match against Claude went on spending behind "Play against Built-in bot".
describe('a saved match goes on against the opponent it began with', () => {
  const GAME = 'games/game/tic-tac-toe';
  const BOT = { 'tic-tac-toe': { provider: 'local', level: 'hard' } } as const;
  const CLAUDE = { 'tic-tac-toe': { provider: 'claude', level: 'normal' } } as const;

  it('against the bot it continues at once, though the default rival spends tokens now', async () => {
    const s = await screen(GAME, [80, 24], { opponents: { default: 'claude' }, saved: BOT });
    expect(s.text()).toContain('Continue');
    s.keys('enter');
    expect(launches(s)).toEqual([LAUNCH]);
  });

  it.each(SIZES)('against Claude it asks first, on a page that names Claude and the cost, though the bot is set now, at %ix%i', async (w, hgt) => {
    const s = await screen(GAME, [w, hgt], { saved: CLAUDE });
    s.keys('enter');
    await tick();
    expect(launches(s)).toEqual([]);
    s.pass(LAUNCH_DEDUPE_MS + 80);
    expect(s.text()).toContain('Continue against Claude');
    expect(s.flat()).toContain('This match spends tokens.');
    expect(s.flat()).not.toContain('This ends your match');
    fits(s, [w, hgt]);
    // Looking changed no setting.
    expect(s.opponents().games).toEqual({});
    s.keys('enter');
    expect(launches(s)).toEqual([AGREED]);
  });

  it('another opponent is a new match, and the page says which one ends', async () => {
    const s = await screen(PAGE, [80, 24], { saved: BOT });
    expect(s.text()).toContain('Continue against Built-in bot · Hard');
    s.keys('down');
    s.pass(400);
    expect(s.text()).toContain('New match against Claude');
    expect(s.flat()).toContain('This ends your match against Built-in bot · Hard.');
    s.keys('enter');
    s.pass(700);
    expect(launches(s)).toEqual([]);
    s.keys('enter');
    // Nothing else is in the slot, so nothing is quit.
    expect(launches(s)).toEqual([{ ...AGREED, fresh: true }]);
  });

  it('back on its own opponent it is continued, not started over', async () => {
    const s = await screen(PAGE, [80, 24], { saved: BOT });
    s.keys('down', 'up');
    s.pass(400);
    expect(s.text()).toContain('Continue against Built-in bot · Hard');
    s.pass(LAUNCH_DEDUPE_MS);
    s.keys('enter');
    expect(launches(s)).toEqual([LAUNCH]);
  });

  it('New game against a rival that spends tokens is a new game after the page, never the saved one', async () => {
    const s = await screen(GAME, [80, 24], { opponents: { default: 'claude' }, saved: CLAUDE });
    s.click('New game');
    await tick();
    expect(launches(s)).toEqual([]);
    s.pass(LAUNCH_DEDUPE_MS + 80);
    expect(s.text()).toContain('New match against Claude');
    expect(s.flat()).toContain('This ends your match against Claude.');
    s.keys('enter');
    expect(launches(s)).toEqual([{ ...AGREED, fresh: true }]);
  });

  it('an older save names nobody and follows the settings', async () => {
    const s = await screen(PAGE, [80, 24], { saved: { 'tic-tac-toe': null } });
    expect(s.text()).toContain('Continue against Built-in bot · Normal');
    s.keys('down');
    expect(s.text()).toContain('Continue against Built-in bot · Hard');
  });

  it('a launch the host held back opens the page', async () => {
    const s = await screen('games', [120, 40], { opponents: { default: 'claude' } });
    s.services.bus.notify({ type: 'game.opponent', gameId: 'tic-tac-toe' });
    await tick();
    s.pass(400);
    expect(s.text()).toContain('Play against Claude');
    expect(s.flat()).toContain(COST);
  });
});

describe.each(BUILTIN_THEMES.map((t) => [t.id, t] as const))('in %s', (_, theme) => {
  it('every word reads on the pond (3:1), the cost first of all', async () => {
    for (const [w, hgt] of SIZES) {
      for (const chosen of ['claude', 'codex', 'local', 'claude over a live match'] as const) {
        const live = chosen === 'claude over a live match';
        const s = await screen(PAGE, [w, hgt], { tier: 3, opponents: { default: live ? 'local' : chosen }, ...(live ? { slot: LIVE } : {}) });
        // A live match against the bot, and Claude chosen now: the page has the most to say.
        const seating = live ? s.providers.seat('tic-tac-toe', ticTacToe) : undefined;
        if (live) {
          s.keys('down', 'down');
          expect(s.flat()).toContain('This ends your match');
        }
        s.ui.setTheme(theme.tokens);
        s.pass(700);
        expect(faintWords(s.ui, w, hgt, GLYPH_CONTRAST), `${chosen} ${w}`).toEqual([]);
        seating?.end();
      }
    }
  }, 20_000);
});
