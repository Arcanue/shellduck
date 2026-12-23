import { describe, expect, it } from 'vitest';

import { HUB_GAMES } from '../../../games/catalog.js';
import type { GameSlot, LanSnapshot } from '../../contracts/index.js';
import { fakeFriend, fakeLan, fakeTable, lanOn } from '../../net/testing/fake-lan.js';
import { FAKE_NOW, fakeLibrary } from '../testing/fakes.js';
import { closePagesAfterEach, openPage } from '../testing/pages.js';
import { demoSlot, gameSideWidth, gameStage, shelfListWidth, shelfStage, stagePicture } from '../ui/sizes.js';
import { keyLegend } from './game.js';

closePagesAfterEach();

const WINDOWS = [
  [160, 48],
  [100, 30],
  [80, 24],
  [60, 20],
] as const;

describe('a section of games', () => {
  it('lists its games beside the demo of the chosen one, with one line about it', () => {
    const s = openPage('games/shelf/arcade', { tier: 0 });
    const arcade = HUB_GAMES.filter((g) => g.info.shelf === 'arcade').map((g) => g.info);
    for (const g of arcade) expect(s.text()).toContain(g.title);
    expect(s.text()).not.toContain('Chess');
    const first = s.sent('preview.set').at(-1)!;
    expect(arcade.map((g) => g.id)).toContain(first.gameId);
    s.keys('down');
    const second = s.sent('preview.set').at(-1)!;
    expect(second.gameId).not.toBe(first.gameId);
    expect(s.text()).toContain(arcade.find((g) => g.id === second.gameId)!.tagline);
    expect(second.rect).toMatchObject(stagePicture(shelfStage({ width: 160, height: 48 })));
  });

  it('writes the whole line about a game in an 80-column window, longer than the demo is wide', () => {
    for (const shelf of new Set(HUB_GAMES.map((g) => g.info.shelf))) {
      const s = openPage(`games/shelf/${shelf}`, { tier: 0, width: 80, height: 24 });
      for (const g of HUB_GAMES.filter((e) => e.info.shelf === shelf)) {
        const chosen = s.sent('preview.set').at(-1)!.gameId;
        expect(s.text(), g.info.id).toContain(HUB_GAMES.find((e) => e.info.id === chosen)!.info.tagline.replace('’', "'"));
        s.keys('down');
      }
    }
  });

  it('Enter opens the page of the game, Esc returns to the same row', () => {
    const s = openPage('games/shelf/board', { tier: 0 });
    s.keys('down', 'enter');
    const id = s.sent('preview.set').at(-1)!.gameId!;
    expect(s.text()).toContain('How to play');
    expect(s.sent('game.launch')).toHaveLength(0);
    s.keys('escape');
    expect(s.sent('preview.set').at(-1)!.gameId).toBe(id);
  });

  it('Space plays the lit game at once', () => {
    const s = openPage('games/shelf/board', { tier: 0 });
    expect(s.text()).toMatch(/Space +Play/);
    s.keys('down');
    const id = s.sent('preview.set').at(-1)!.gameId!;
    s.keys('space');
    expect(s.sent('game.launch').map((c) => c.gameId)).toEqual([id]);
  });

  it('Home, End and the page keys work in the list', () => {
    const s = openPage('games/shelf/arcade', { tier: 0 });
    const chosen = (key: string): string => {
      s.keys(key);
      return s.sent('preview.set').at(-1)!.gameId!;
    };
    // Rows from top to bottom, as they stand on the page.
    const rows = HUB_GAMES.map((g) => g.info).filter((g) => g.shelf === 'arcade').sort((a, b) => s.find(a.title)!.y - s.find(b.title)!.y).map((g) => g.id);
    expect(chosen('end')).toBe(rows.at(-1));
    expect(chosen('home')).toBe(rows[0]);
    expect(chosen('pgdn')).not.toBe(rows[0]);
    expect(chosen('pgup')).toBe(rows[0]);
  });

  it('/ searches from here too', () => {
    const s = openPage('games/shelf/board', { tier: 0 });
    s.keys('/');
    expect(s.overlayOpen).toBe(true);
  });

  it('f adds the game to Favorites and takes it off again', () => {
    const s = openPage('games/shelf/board', { services: { library: fakeLibrary() } });
    s.keys('f');
    const id = s.sent('preview.set').at(-1)!.gameId!;
    expect(s.services.lib.shelfContext().favorites.has(id)).toBe(true);
    s.keys('f');
    expect(s.services.lib.shelfContext().favorites.has(id)).toBe(false);
  });
});

describe('the page of a game', () => {
  it('has one thing to do first: Play', () => {
    const s = openPage('games/game/snake', { tier: 0 });
    const text = s.text();
    for (const word of ['Snake', 'Play', 'Trophies', 'How to play']) expect(text).toContain(word);
    expect(text).not.toContain('Opponent');
    s.keys('enter');
    expect(s.sent('game.launch').at(-1)?.gameId).toBe('snake');
  });

  it('offers an opponent only where Claude or Codex can sit down', () => {
    expect(openPage('games/game/chess', { tier: 0 }).text()).toContain('Opponent');
    expect(openPage('games/game/sudoku', { tier: 0 }).text()).not.toContain('Opponent');
  });

  it('offers a friend where the game can and there is one, and opens the table with that game', () => {
    const on = (patch: Partial<LanSnapshot> = {}) => fakeLan(lanOn({ friends: [fakeFriend('Bo', { online: true })], playable: ['chess'], ...patch }));
    const page = (lan: ReturnType<typeof on>, id = 'chess', more: object = {}) => openPage(`games/game/${id}`, { width: 60, height: 20, tier: 0, services: { lan, library: fakeLibrary({ continue: [] }), ...more } });
    const lan = on();
    const s = page(lan);
    for (const word of ['Play', 'Opponent', 'Play a friend', 'Trophies', 'How to play']) expect(s.text()).toContain(word);
    s.press('Play a friend');
    expect(lan.calls).toEqual(['hostTable', 'chooseGame chess']);
    expect(s.sent('game.launch')).toHaveLength(0);
    for (const other of [page(on(), 'snake'), page(on({ friends: [] })), page(on({ state: 'off' })), page(on({ table: fakeTable('host') })), page(on(), 'chess', { library: fakeLibrary({ continue: ['chess'] }) })]) expect(other.text()).not.toContain('Play a friend');
  });

  // In a small window a long title pushed the last buttons off the page, where the arrows still went.
  it.each([...WINDOWS, [120, 36]] as const)('shows every button of every game at %ix%i, also with the most there is to do', (width, height) => {
    for (const g of HUB_GAMES) {
      const { id } = g.info;
      for (const most of [false, true]) {
        const lan = fakeLan(lanOn({ friends: [fakeFriend('Bo', { online: true })], playable: [id] }));
        const library = fakeLibrary({ continue: most ? [id] : [], stats: most ? { [id]: { plays: 3, best: 12_345 } } : {} });
        const s = openPage(`games/game/${id}`, { width, height, tier: 2, services: { lan, library } });
        // A tally of rounds against somebody is no best to beat.
        const solo = g.info.players.min < 2;
        const words = [...(most ? ['Continue', 'New game', ...(solo ? ['12,345'] : [])] : ['Play', 'Play a friend']), ...(g.info.vsProviders ? ['Opponent'] : []), 'Trophies', 'How to play'];
        for (const word of words) expect(s.text(), `${id} ${word}`).toContain(word);
        // The words under the title are whole too.
        expect(s.text().replace(/[^\p{L}]+/gu, ' '), id).toContain(g.info.tagline.split(' ').at(-1)!.replace(/[^\p{L}]/gu, ''));
      }
    }
  });

  it('says Continue while the game waits, and New game starts over', () => {
    const slot: GameSlot = { status: 'paused', gameId: 'snake', runtime: 'engine', startedAt: FAKE_NOW - 60_000, pausedBy: 'menu', menuOpen: false };
    const s = openPage('games/game/snake', { tier: 0, services: { slot }, props: { view: 'hub' } });
    expect(s.text()).toContain('Continue');
    expect(s.text()).toContain('New game');
    s.keys('enter');
    expect(s.sent('game.launch')).toHaveLength(0);
    const saved = openPage('games/game/sudoku', { tier: 0, services: { library: fakeLibrary({ continue: ['sudoku'] }) } });
    expect(saved.text()).toContain('Continue');
  });

  it('leads only back to a match with a friend: nothing here gives it up', () => {
    const slot: GameSlot = { status: 'paused', gameId: 'chess', runtime: 'engine', startedAt: FAKE_NOW - 60_000, pausedBy: 'menu', menuOpen: false, match: true };
    const s = openPage('games/game/chess', { tier: 0, services: { slot }, props: { view: 'hub' } });
    for (const word of ['New game', 'Opponent', 'Play a friend']) expect(s.text()).not.toContain(word);
    s.press('Back to the match');
    // The opponent page can still be reached from elsewhere.
    const o = openPage('games/game/chess/opponent', { tier: 0, services: { slot }, props: { view: 'hub' } });
    o.keys('enter');
    for (const x of [s, o]) for (const type of ['game.quit', 'game.launch'] as const) expect(x.sent(type)).toHaveLength(0);
  });

  it('opens its trophies and its how-to, and comes back to the button', () => {
    const s = openPage('games/game/snake', { tier: 0 });
    s.press('Trophies');
    expect(s.text()).toContain('First splash');
    s.keys('escape');
    expect(s.text()).toMatch(/>Trophies/);
    s.press('How to play');
    expect(s.text()).toContain('Steer');
    s.keys('escape');
    expect(s.text()).toMatch(/>How to play/);
    s.keys('enter');
    s.keys('enter');
    expect(s.sent('game.launch').at(-1)?.gameId).toBe('snake');
  });

  it('says why a game cannot run here, and does not start it', () => {
    const s = openPage('games/game/snake', { tier: 0, services: { unavailable: { snake: 'Needs a wider window.' } } });
    expect(s.text()).toContain('Needs a wider window.');
    s.press('Play');
    expect(s.sent('game.launch')).toHaveLength(0);
  });

  it('fits in every window, with room for the demo', () => {
    for (const [width, height] of WINDOWS)
      for (const g of HUB_GAMES) {
        const s = openPage(`games/game/${g.info.id}`, { width, height, tier: 0 });
        const at = `${g.info.id} ${width}×${height}`;
        expect(s.text(), at).toContain('How to play');
        expect(s.lines().at(-1), at).toContain('Esc');
        s.done();
      }
  });
});

describe('how to play', () => {
  it('names the goal and the keys of every game in the smallest window', () => {
    for (const g of HUB_GAMES) {
      const s = openPage(`games/game/${g.info.id}/help`, { width: 60, height: 20, tier: 1 });
      const text = s.text();
      expect(text, g.info.id).toContain(g.info.howTo!.goal);
      for (const [key, does] of g.info.howTo!.keys) {
        expect(text, g.info.id).toContain(does);
        expect(text, g.info.id).toContain(keyLegend(key, 1));
      }
      expect(text, g.info.id).toMatch(/›Play|Play/);
      s.done();
    }
  });

  it('writes arrows as words where there are none', () => {
    expect(keyLegend('←↑↓→', 0)).toBe('Arrows');
    expect(keyLegend('1–9', 0)).toBe('1-9');
    const s = openPage('games/game/snake/help', { tier: 0 });
    expect(s.text()).toContain('Arrows');
    expect(s.text()).not.toMatch(/[^\x20-\x7e\n]/);
  });
});

describe('the sizes the screens share', () => {
  it('keep the list, the demo and the margins inside every window', () => {
    for (let width = 60; width <= 260; width += 5)
      for (let height = 20; height <= 90; height += 5) {
        const size = { width, height };
        const at = `${width}×${height}`;
        for (const [side, stage] of [
          [shelfListWidth(size), shelfStage(size)],
          [gameSideWidth(size), gameStage(size)],
        ] as const) {
          expect(side + stage.width, at).toBeLessThanOrEqual(width - 6);
          expect(stage.height, at).toBeLessThanOrEqual(height - 4);
          expect(stagePicture(stage).width, at).toBeGreaterThanOrEqual(18);
          expect(stagePicture(stage).height, at).toBeGreaterThanOrEqual(8);
        }
      }
    expect(demoSlot({ width: 160, height: 48 })).toEqual({ width: 96, height: 38 });
    // A huge window does not make the demo cost more and more.
    expect(demoSlot({ width: 400, height: 120 })).toEqual(demoSlot({ width: 200, height: 60 }));
  });
});
