// The duck shop: it fits every window with pictures and without, the duck tries on what is lit, and
// Enter buys, puts on, takes off, or says how many coins are missing.
import { describe, expect, it } from 'vitest';

import type { ShellAudio } from '../../contracts/index.js';
import { SHOP } from '../../duck/shop.js';
import { BUILTIN_THEMES, GLYPH_CONTRAST } from '../../../tui/index.js';
import { memoryDuckPort, type DuckPort, type DuckView } from '../duck.js';
import { duckHeight, type DuckLook } from '../scene/ducks.js';
import { faintWords } from '../testing/contrast.js';
import { FAKE_NOW, fakeClock } from '../testing/fakes.js';
import { closePagesAfterEach, openPage, type Page } from '../testing/pages.js';
import type { RenderShellOptions } from '../testing/render-shell.js';
import { shelfOffset, shopLayout } from './shop.js';

closePagesAfterEach();

type Shop = Page & { readonly duck: DuckPort; readonly cues: () => string[] };

/** The shop page with everything the real one sells. */
function shop(seed: Partial<DuckView> = {}, options: Omit<RenderShellOptions, 'at'> = {}): Shop {
  const duck = memoryDuckPort({ name: 'Mochi', level: 7, stage: 'Grown', stageId: 'grown', xp: 640, xpToNext: 860, coins: 100, shop: SHOP, ...seed });
  const cues: string[] = [];
  const audio: ShellAudio = { cue: (id) => void cues.push(id), alert: () => undefined, status: () => STATUS, onStatus: () => () => undefined };
  const s = openPage('profile/shop', { ...options, props: { progress: duck, audio } });
  return Object.assign(s, { duck, cues: () => cues.splice(0) });
}
const STATUS = { available: true, backend: 'fake', mode: 'full' } as const;

const WINDOWS = [[160, 48], [120, 36], [100, 30], [100, 24], [80, 24], [60, 20]] as const;
const PLAIN = { colorDepth: 'mono', tier: 0 } as const;

describe('where the shop puts things', () => {
  it('the duck with the tallest hat, the shelves and the words never meet, from 60×20 up', () => {
    const wrong: string[] = [];
    const tallest = Math.max(...SHOP.filter((x) => x.slot === 'head').map((x) => duckHeight({ stage: 'grown', wear: { head: x.id } } satisfies DuckLook) + 2));
    for (let width = 60; width <= 240; width += 4)
      for (let height = 20; height <= 80; height++) {
        const l = shopLayout({ width, height });
        const at = `${width}×${height}`;
        const hat = l.duck.floor - tallest * l.duck.scale;
        const purse = l.title.top + l.title.rows + 1;
        if (l.shelf.top - (l.beside ? 1 : 0) < 1 || l.shelf.top + l.shelf.height > height - 1) wrong.push(`${at}: shelves ${l.shelf.top}+${l.shelf.height}`);
        if (l.shelf.left + l.shelf.width > width) wrong.push(`${at}: shelves too wide`);
        if (l.shelf.count < 1 || l.shelf.count * l.shelf.step - 1 > l.shelf.height) wrong.push(`${at}: ${l.shelf.count} shelves in ${l.shelf.height} rows`);
        if (hat < (l.beside ? purse : 1) * 2) wrong.push(`${at}: hat from ${hat}, words to ${purse * 2}`);
        if (l.beside ? l.about.top + 3 > height - 1 || l.duck.floor > l.about.top * 2 : l.about.top < purse + 2 || l.about.top + 4 > l.shelf.top) wrong.push(`${at}: words at ${l.about.top}`);
      }
    expect(wrong).toEqual([]);
  });

  it('a shelf keeps the lit thing in view and never ends inside the window', () => {
    for (const width of [22, 54, 58, 78, 94])
      for (let n = 1; n <= 12; n++)
        for (let i = 0; i < n; i++) {
          const off = shelfOffset(i, n, width);
          expect(off).toBeGreaterThanOrEqual(0);
          expect(i * 14 - off).toBeGreaterThanOrEqual(0);
          expect(i * 14 + 13 - off).toBeLessThanOrEqual(width);
        }
  });
});

describe.each([['with pictures', {}], ['without pictures', PLAIN]] as const)('the shop, %s', (_, how) => {
  it.each(WINDOWS)('at %ix%i says what is lit, what it costs and what is in the purse', (width, height) => {
    const s = shop({ owned: ['beanie'], wear: { head: 'beanie' } }, { ...how, width, height });
    s.pass(1_000);
    const text = s.text();
    for (const word of ['Party hat', '15 coins', '100 coins', 'It is always somebody', 'Buy', 'Category', 'Back', 'Head', 'wearing']) expect(text, word).toContain(word);
    for (const line of s.lines()) expect([...line].length).toBeLessThanOrEqual(width);
  });

  it('a click on the name of a category shows its shelf', () => {
    const s = shop({}, { ...how, width: 80, height: 24 });
    s.pass(1_000);
    s.press('Eyes');
    s.pass(1_000);
    expect(s.text()).toContain('glasses');
  });

  const right = how === PLAIN ? 'down' : 'right';
  const down = how === PLAIN ? 'right' : 'down';

  it('Enter buys and puts on, then takes off, then puts on again', () => {
    const s = shop({}, how);
    s.keys('enter');
    s.pass(1_200);
    expect(s.duck.view()).toMatchObject({ coins: 85, owned: ['party-hat'], wear: { head: 'party-hat' } });
    expect(s.text()).toContain('Wearing it');
    expect(s.text()).toContain('85 coins');
    expect(s.text()).toContain('Take off');
    expect(s.cues()).toContain('progress.unlock');
    s.keys('enter');
    s.pass(500);
    expect(s.duck.view().wear).toEqual({});
    expect(s.duck.view().coins).toBe(85);
    expect(s.text()).toContain('Put on');
    s.keys('enter');
    expect(s.duck.view().wear).toEqual({ head: 'party-hat' });
    expect(s.duck.view().coins).toBe(85);
  });

  it('says how many coins are missing, and takes none', () => {
    const s = shop({ coins: 12 }, how);
    s.keys(right);
    s.pass(400);
    expect(s.text()).toContain('30 coins, 18 more to go');
    expect(s.text()).not.toContain('Buy');
    s.cues();
    s.keys('enter');
    expect(s.duck.view()).toMatchObject({ coins: 12, owned: [], wear: {} });
    expect(s.cues()).toEqual(['duck.quack']);
  });

  it('every thing of every place is reached with the arrows, and each place remembers its own', () => {
    const s = shop({ coins: 0 }, how);
    for (const slot of ['head', 'eyes', 'neck', 'body'] as const) {
      const things = SHOP.filter((x) => x.slot === slot);
      for (const [i, thing] of things.entries()) {
        s.pass(300);
        // A terminal without the letter shows a plain apostrophe.
        expect(s.text().replaceAll("'", '’'), thing.id).toContain(thing.label);
        expect(s.text().replaceAll("'", '’'), thing.id).toContain(thing.line.slice(0, 12));
        if (i < things.length - 1) s.keys(right);
      }
      s.keys(down);
    }
    s.keys(how === PLAIN ? 'left' : 'up');
    s.pass(300);
    expect(s.text()).toContain(SHOP.filter((x) => x.slot === 'neck').at(-1)!.line.slice(0, 12));
  });

  it('Up from the top goes to the tabs', () => {
    const s = shop({}, how);
    s.keys('up', 'right');
    s.pass(300);
    expect(s.text()).not.toContain('Party hat');
  });

  it('opens from My Duck and from the search, and Esc goes back to My Duck', () => {
    const duck = (): DuckPort => memoryDuckPort({ name: 'Mochi', level: 7, stage: 'Grown', xp: 640, xpToNext: 860, coins: 7, shop: SHOP });
    const a = openPage('profile', { ...how, props: { progress: duck() } });
    a.keys('right', 'enter');
    a.pass(400);
    expect(a.text()).toContain('Party hat');
    a.keys('escape');
    a.pass(400);
    expect(a.text()).toContain('Numbers');
    const b = openPage('', { ...how, props: { progress: duck() } });
    b.keys('/');
    b.ui.type('duck shop');
    b.pass(100);
    b.keys('enter');
    b.pass(400);
    expect(b.text()).toContain('Party hat');
    b.keys('escape');
    b.pass(400);
    expect(b.text()).toContain('Numbers');
  });
});

describe.each(BUILTIN_THEMES.map((t) => [t.id, t] as const))('the shop in %s', (_, theme) => {
  it.each([['truecolor', 3], ['256', 3]] as const)('every word reads, whatever the thing is to the duck (%s)', (colorDepth, tier) => {
    const faint: string[] = [];
    for (const [width, height] of [[160, 48], [80, 24]] as const)
      for (const hour of [2, 13, 19]) {
        const when = new Date(FAKE_NOW);
        when.setHours(hour, 0, 0, 0);
        const s = shop({ coins: 80, owned: ['party-hat', 'straw-hat', 'red-scarf'], wear: { head: 'straw-hat', neck: 'red-scarf' } }, { width, height, colorDepth, tier, services: { clock: fakeClock(when.getTime()) } });
        s.ui.setTheme(theme.tokens);
        // Lit in turn: yours, for sale, worn, for sale; and one that is too dear.
        for (let i = 0; i < 6; i++) {
          s.pass(500);
          faint.push(...faintWords(s.ui, width, height, GLYPH_CONTRAST, colorDepth).map((w) => `${width}×${height} at ${hour}, thing ${i}: ${w}`));
          s.keys('right');
        }
        s.done();
      }
    expect(faint).toEqual([]);
  }, 20_000);
});

describe('the shop with the mouse', () => {
  it('a click lights a thing, a second one buys it', () => {
    const s = shop();
    s.pass(300);
    s.press('40');
    s.pass(400);
    expect(s.text()).toContain('Straw hat');
    expect(s.duck.view().coins).toBe(100);
    s.press('40');
    s.pass(1_200);
    expect(s.duck.view()).toMatchObject({ coins: 60, wear: { head: 'straw-hat' } });
  });
});

describe('My Duck shows the way to the shop', () => {
  it.each(WINDOWS)('at %ix%i: the purse, and a row of buttons that fits', (width, height) => {
    for (const how of [{}, PLAIN]) {
      const duck = memoryDuckPort({ name: 'Mochi', level: 98, stage: 'Legend', stageId: 'legend', xp: 640, xpToNext: 860, coins: 12_345 });
      const s = openPage('profile', { ...how, width, height, props: { progress: duck } });
      s.pass(900);
      const row = s.lines().find((l) => l.includes('Zen:'))!;
      for (const word of ['Pet', 'Shop', 'Name', 'Breed', 'Numbers', 'Zen: off']) expect(row, word).toContain(word);
      expect(s.text()).toMatch(/Level 98.*220 XP to go.*12345 coins/);
    }
  });

  it('in Zen the coins are there without the level', () => {
    const s = openPage('profile', { props: { progress: memoryDuckPort({ name: 'Mochi', level: 7, stage: 'Grown', xp: 1, xpToNext: 2, coins: 41, zen: true }) } });
    s.pass(900);
    expect(s.text()).toContain('41 coins');
    expect(s.text()).not.toContain('Level');
  });
});
