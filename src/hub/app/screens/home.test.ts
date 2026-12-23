import { describe, expect, it } from 'vitest';

import { fakeLibrary } from '../testing/fakes.js';
import { closePagesAfterEach, openPage } from '../testing/pages.js';
import { duckRound, homeLayout } from './home.js';

closePagesAfterEach();

describe('Home', () => {
  it('shows one section, its neighbours, the tabs and who needs you: no lists, no details', () => {
    const s = openPage('', { tier: 0 });
    const text = s.text();
    for (const word of ['Continue', 'Arcade', 'Favorites', 'Sessions', 'Friends', 'My Duck', 'Trophies', 'Rivals', 'Settings', 'web-app needs you', 'Next tab']) expect(text).toContain(word);
    for (const word of ['Snake', 'Chess', 'Best', 'XP', 'Lv']) expect(text).not.toContain(word);
  });

  it('turns with the arrows, both ways round, and opens the section in the middle', () => {
    const s = openPage('', { tier: 0 });
    s.keys('right');
    s.pass(400);
    s.keys('enter');
    expect(s.text()).toContain('Snake');
    s.keys('escape');
    // Home comes back as it was left.
    s.keys('enter');
    expect(s.text()).toContain('Snake');
    s.keys('escape', 'left', 'left');
    s.pass(400);
    s.keys('enter');
    expect(s.text()).toContain('Snake');
    expect(s.text()).not.toContain('Block Drop');
  });

  it('Continue starts the only saved game, and lists several', () => {
    const one = openPage('', { services: { library: fakeLibrary({ continue: ['sudoku'] }) } });
    one.keys('enter');
    expect(one.sent('game.launch').at(-1)?.gameId).toBe('sudoku');
    const two = openPage('', { tier: 0, services: { library: fakeLibrary({ continue: ['sudoku', 'chess'] }) } });
    two.keys('enter');
    expect(two.sent('game.launch')).toHaveLength(0);
    expect(two.text()).toContain('Sudoku');
    expect(two.text()).toContain('Chess');
  });

  it('starts on Arcade when nothing is saved, played or liked', () => {
    const s = openPage('', { tier: 0, services: { library: fakeLibrary(), sessions: [] } });
    expect(s.text()).toContain('Arcade');
    expect(s.text()).not.toMatch(/Continue|Favorites|Recent|needs you/);
  });

  it('Esc asks before it quits', () => {
    const s = openPage('');
    s.keys('escape');
    expect(s.overlayOpen).toBe(true);
    expect(s.sent('hub.quit')).toHaveLength(0);
    s.keys('escape');
    expect(s.overlayOpen).toBe(false);
  });

  it('a click on the card in the middle opens it, one beside it turns the deck', () => {
    const s = openPage('', { tier: 0 });
    s.press('Arcade');
    s.pass(400);
    expect(s.text()).toContain('Rivals');
    s.press('Arcade');
    s.pass(400);
    s.keys('enter');
    expect(s.text()).toContain('Snake');
  });

  it('lays out without overlap in every window from 60×20 up', () => {
    for (let width = 60; width <= 240; width += 12)
      for (let height = 20; height <= 80; height += 1) {
        const l = homeLayout(width, height, height % 3);
        const at = `${width}×${height}, a hat of ${height % 3} rows`;
        expect(l.titleTop, at).toBeGreaterThanOrEqual(1);
        expect(l.noteTop, at).toBe(l.titleTop + l.titleRows);
        expect(l.deckTop, at).toBeGreaterThan(l.noteTop);
        expect(l.deckTop + l.big.h, at).toBeLessThanOrEqual(l.floor);
        expect(l.floor, at).toBeLessThan(height - 1);
        expect(l.big.w, at).toBeLessThanOrEqual(width);
      }
  });

  it('a hat gets its rows from the card in the middle, where the duck is', () => {
    for (const [width, height] of [[160, 48], [120, 36]] as const) {
      expect(homeLayout(width, height, 2).water).toBe(homeLayout(width, height).water + 2);
      expect(homeLayout(width, height, 2).deckTop).toBe(homeLayout(width, height).deckTop);
    }
    expect(homeLayout(80, 24, 2)).toEqual(homeLayout(80, 24));
  });

  it('the duck swims there and back without a jump', () => {
    let last = duckRound(0);
    for (let t = 50; t <= 34_000 * 2; t += 50) {
      const now = duckRound(t);
      expect(Math.abs(now.at - last.at), `at ${t}`).toBeLessThan(0.03);
      if (now.swims && now.at !== last.at) expect(now.left, `at ${t}`).toBe(now.at < last.at);
      last = now;
    }
  });
});
