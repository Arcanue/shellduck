/** The hub on a terminal with 256 colours (Terminal before macOS 26): the pond keeps its colours, and every word reads. */
import { describe, expect, it } from 'vitest';

import { xterm256Rgb, type Color } from '../../engine/contracts/index.js';
import { createQuantizer } from '../../engine/render/index.js';
import { BUILTIN_THEMES, GLYPH_CONTRAST } from '../../tui/index.js';
import { pondPalette, type DayPhase } from './scene/palette.js';
import { faintWords } from './testing/contrast.js';
import { fakeClock, FAKE_NOW } from './testing/fakes.js';
import { closePagesAfterEach, openPage } from './testing/pages.js';
import { fakeProviders } from './testing/story.js';

closePagesAfterEach();

const { quantize } = createQuantizer('256');
/** Whether the terminal shows `c` as one of its greys. */
const grey = (c: Color): boolean => {
  const v = xterm256Rgb(quantize(c) & 0xff);
  return ((v >> 16) & 255) === ((v >> 8) & 255) && ((v >> 8) & 255) === (v & 255);
};

describe('the pond in 256 colours', () => {
  // Nearest colours alone made a grey sky over grey water.
  it.each(['dusk', 'night', 'day', 'dawn'] as const satisfies readonly DayPhase[])('has a coloured sky and coloured water at %s', (phase) => {
    const plain = pondPalette(BUILTIN_THEMES[0]!.tokens, phase);
    expect(plain.water.some(grey)).toBe(true);
    const p = pondPalette(BUILTIN_THEMES[0]!.tokens, phase, '256');
    expect(p.sky.filter(grey)).toEqual([]);
    expect(p.water.filter(grey)).toEqual([]);
  });
});

const PAGES = ['', 'games/shelf/arcade', 'games/game/chess', 'games/game/chess/trophies', 'games/game/chess/help', 'games/game/chess/opponent', 'profile', 'profile/trophies', 'profile/numbers', 'profile/breed', 'profile/shop', 'profile/name', 'settings', 'settings/look', 'settings/sound', 'settings/about', 'sessions', 'providers', 'multiplayer'];
const HOURS = [2, 6, 13, 19];

describe.each(BUILTIN_THEMES.map((t, i) => [t.id, t, i] as const))('in %s, 256 colours', (_, theme, nth) => {
  it.each([
    [160, 48],
    [80, 24],
  ] as const)('every word reads on the pond at %ix%i (3:1)', (width, height) => {
    const faint: string[] = [];
    for (const [i, at] of PAGES.entries()) {
      const when = new Date(FAKE_NOW);
      when.setHours(HOURS[(i + nth) % HOURS.length]!, 0, 0, 0);
      const s = openPage(at, { services: { clock: fakeClock(when.getTime()) }, props: { providers: fakeProviders() }, width, height, tier: 3, colorDepth: '256' });
      s.ui.setTheme(theme.tokens);
      s.pass(900);
      // The mark before a game's name repeats what the name says.
      const words = faintWords(s.ui, width, height, GLYPH_CONTRAST, '256').filter((w) => /^"[^"]*[\p{L}\p{N}]/u.test(w));
      faint.push(...words.map((w) => `${at === '' ? 'home' : at}: ${w}`));
    }
    expect(faint).toEqual([]);
  }, 30_000);
});
