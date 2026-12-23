import { describe, expect, it } from 'vitest';

import { HUB_GAMES } from '../../../games/catalog.js';
import { closePagesAfterEach, openPage } from '../testing/pages.js';
import { caseLayout } from '../ui/trophy-case.js';

closePagesAfterEach();

describe('Trophies', () => {
  it('lists the hub and every game with how many are won, the total on top', () => {
    const s = openPage('profile/trophies', { tier: 0 });
    const { unlocked, total } = s.services.achievements!.totals();
    expect(s.text()).toContain(`${unlocked} of ${total}`);
    expect(s.text()).toContain('Shellduck');
    let seen = s.text();
    for (let i = 0; i < HUB_GAMES.length; i++) {
      s.keys('down');
      seen += s.text();
    }
    for (const g of HUB_GAMES) expect(seen).toContain(g.info.title);
  });

  it('opens the case of a game: its medals, and what the lit one was for', () => {
    const s = openPage('profile/trophies', { tier: 0 });
    s.keys('down', 'enter');
    expect(s.text()).toContain('First splash');
    expect(s.text()).toContain('Do the thing number 1');
    s.keys('right');
    expect(s.text()).toContain('Do the thing number 2');
    s.keys('down');
    expect(s.text()).toContain('Do the thing number 6');
    s.keys('escape');
    expect(s.text()).toContain('Shellduck');
  });

  it('keeps a secret one secret until it is won', () => {
    const s = openPage('profile/trophies/snake', { tier: 0 });
    s.keys('down', 'right', 'right', 'right');
    expect(s.text()).toContain('???');
    expect(s.text()).not.toContain('Do the thing number 8');
  });

  it('is one page with the Trophies button of the game', () => {
    const a = openPage('profile/trophies/snake', { tier: 0 }).lines().slice(1, -1);
    const b = openPage('games/game/snake/trophies', { tier: 0 }).lines().slice(1, -1);
    expect(b).toEqual(a);
  });

  it('fits eight medals in every window from 60×20 up', () => {
    for (let width = 60; width <= 240; width += 10)
      for (let height = 20; height <= 80; height += 3) {
        // What the page leaves: the bar, the title, the hints and the margins are gone.
        const l = caseLayout(8, width - 6, height - 8);
        const at = `${width}×${height}`;
        expect(l.width, at).toBeLessThanOrEqual(width - 6);
        expect(l.height, at).toBeLessThanOrEqual(height - 8);
        expect(l.rows, at).toBeGreaterThanOrEqual(1);
        expect(l.r * 2.9, at).toBeLessThanOrEqual(l.cell.height * 2);
      }
  });
});
