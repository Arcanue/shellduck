// With animations off nothing on any page moves by itself, and a page is complete the moment it opens.
import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS } from '../contracts/index.js';
import { closePagesAfterEach, openPage, type Page } from './testing/pages.js';
import { fakeProviders } from './testing/story.js';

closePagesAfterEach();

const PAGES = ['', 'games/shelf/arcade', 'games/game/chess', 'games/game/chess/help', 'games/game/chess/trophies', 'profile', 'profile/name', 'profile/breed', 'profile/numbers', 'profile/trophies', 'profile/trophies/snake', 'settings', 'settings/look', 'settings/sound', 'sessions', 'providers', 'providers/claude', 'games/game/chess/opponent', 'multiplayer'];
const WIDTH = 160;
const HEIGHT = 48;

/** Every cell with its colours. */
function picture(s: Page): string[] {
  const rows: string[] = [];
  for (let y = 0; y < HEIGHT; y++) {
    let row = '';
    for (let x = 0; x < WIDTH; x++) {
      const c = s.ui.cell(x, y);
      row += `${c?.char ?? ' '}${String(c?.fg)}/${String(c?.bg)};`;
    }
    rows.push(row);
  }
  return rows;
}

describe('with animations off', () => {
  it.each(PAGES.map((p) => [p || 'home', p]))('%s stands still from its first frame', (_name, at) => {
    const s = openPage(at, { width: WIDTH, height: HEIGHT, reducedMotion: true, props: { providers: fakeProviders() }, services: { settings: { ...DEFAULT_SETTINGS, reduceMotion: true } } });
    const first = picture(s);
    const moved = new Set<number>();
    for (const ms of [40, 200, 700, 3000]) {
      s.pass(ms);
      picture(s).forEach((row, y) => row !== first[y] && moved.add(y));
    }
    expect([...moved]).toEqual([]);
  });
});
