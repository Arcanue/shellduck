// Text lies on a moving picture, so it is measured where it lands: every word of every screen, in
// every built-in theme, by day and by night (the sky's brightest and darkest hour) and at dusk.
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, GLYPH_CONTRAST, TEXT_CONTRAST } from '../../tui/index.js';
import { wordsOn } from './testing/contrast.js';
import { FAKE_NOW, fakeClock } from './testing/fakes.js';
import { closePagesAfterEach, openPage, type Page } from './testing/pages.js';
import { fakeProviders } from './testing/story.js';

closePagesAfterEach();

const PAGES = ['', 'games/shelf/arcade', 'games/game/chess', 'games/game/chess/help', 'profile', 'profile/breed', 'profile/shop', 'profile/trophies', 'profile/trophies/snake', 'settings', 'settings/look', 'settings/friends', 'sessions', 'providers', 'providers/claude', 'multiplayer'];
const SIZES = [
  { width: 160, height: 48 },
  { width: 80, height: 24 },
] as const;

const pageAt = (at: string, hour: number, size: (typeof SIZES)[number], theme: (typeof BUILTIN_THEMES)[number]): Page => {
  const when = new Date(FAKE_NOW);
  when.setHours(hour, 0, 0, 0);
  const s = openPage(at, { ...size, props: { providers: fakeProviders() }, services: { clock: fakeClock(when.getTime()) } });
  s.ui.setTheme(theme.tokens);
  s.ui.paint();
  s.pass(700);
  s.ui.paint();
  return s;
};

describe.each(BUILTIN_THEMES.map((t) => [t.id, t] as const))('%s', (_, theme) => {
  const cases = ([['at night', 2], ['by day', 13], ['at dusk', 19]] as const).flatMap(([when, hour]) => SIZES.map((size) => [when, size.width, hour, size] as const));
  it.each(cases)('every word reads on the pond %s in %i columns (3:1)', (_when, _width, hour, size) => {
    const faint: string[] = [];
    let seen = 0;
    for (const at of PAGES) {
      const s = pageAt(at, hour, size, theme);
      const all = wordsOn(s.ui, size.width, size.height);
      seen += all.length;
      for (const w of all) if (w.ratio < GLYPH_CONTRAST) faint.push(`${at || 'home'}: "${w.text}" ${w.ratio.toFixed(2)} at ${w.x},${w.y}`);
      s.done();
    }
    expect(seen).toBeGreaterThan(100);
    expect(faint).toEqual([]);
  }, 20_000);

  it('what is lit reads best (4.5:1)', () => {
    const lit = (at: string, needle: string): number => {
      const s = pageAt(at, 13, SIZES[0], theme);
      const all = wordsOn(s.ui, 160, 48).filter((w) => w.text === needle);
      s.done();
      expect(all.length, `${at}: ${needle}`).toBeGreaterThan(0);
      // The key hints may say the same word, quietly.
      return Math.max(...all.map((w) => w.ratio));
    };
    for (const [at, needle] of [['games/shelf/arcade', 'Cloud'], ['games/game/chess/help', 'Play'], ['settings', 'Look'], ['profile/trophies', 'Shellduck']] as const) expect(lit(at, needle), `${at}: ${needle}`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  });
});
