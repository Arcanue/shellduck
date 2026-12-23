import { describe, expect, it } from 'vitest';

import { memoryDuckPort, type DuckPort } from '../duck.js';
import { closePagesAfterEach, openPage, type Page } from '../testing/pages.js';

closePagesAfterEach();

function duckPage(at = 'profile', seed: Partial<Parameters<typeof memoryDuckPort>[0]> = {}, size: { width?: number; height?: number } = {}): Page & { readonly progress: DuckPort } {
  const progress = memoryDuckPort({ name: 'Mochi', level: 7, stage: 'Fledgling', xp: 640, xpToNext: 860, ...seed });
  return Object.assign(openPage(at, { tier: 0, ...size, props: { progress } }), { progress });
}

describe('My Duck', () => {
  it('shows the duck, its level and a page for everything else', () => {
    const s = duckPage();
    for (const word of ['Mochi', 'Fledgling', 'Level 7', '220 XP to go', 'Pet', 'Name', 'Breed', 'Numbers']) expect(s.text()).toContain(word);
  });

  it('says what a session just did, and says in one line at every width why it is not saved', () => {
    const line = 'web-app finished. Take a bow, then a look.';
    expect(duckPage('profile', { reaction: { kind: 'done', key: 'k', project: 'web-app', line } }).text()).toContain(line);
    const notice = 'duck.json was written by a newer Shellduck (v99): changes made here are not saved to it';
    expect(duckPage('profile', { notice }, { width: 120, height: 40 }).text()).toContain(notice);
    for (const [width, height] of [[80, 24], [60, 20]] as const) expect(duckPage('profile', { notice }, { width, height }).text()).toContain('From a newer Shellduck: changes are not saved.');
    expect(duckPage('profile', { notice: 'duck.json is outside the Shellduck home: nothing is read from it or saved to it' }, { width: 60, height: 20 }).text()).toContain('Changes to your duck are not saved.');
  });

  it('petting it can be repeated for ever', () => {
    const s = duckPage();
    for (let i = 0; i < 12; i++) {
      s.keys('enter');
      s.pass(66);
    }
    expect(s.text()).toContain('Mochi');
  });

  it('renames it; a name of blanks is refused with the reason', () => {
    const s = duckPage('profile/name');
    for (let i = 0; i < 5; i++) s.keys('backspace');
    s.ui.type('  ');
    s.keys('enter');
    expect(s.text()).toContain('A name needs a letter.');
    s.ui.type('Toast');
    s.keys('enter');
    expect(s.progress.view().name).toBe('Toast');
  });

  it('tries a breed on at once, both ways round, and says what is special about it', () => {
    const s = duckPage('profile/breed');
    const { breeds, breed } = s.progress.view();
    for (let i = 1; i <= breeds.length; i++) {
      s.keys('right');
      const now = breeds[(breeds.findIndex((b) => b.id === breed) + i) % breeds.length]!;
      expect(s.progress.view().breed).toBe(now.id);
      expect(s.text()).toContain(now.label);
      expect(s.text()).toContain(now.note);
    }
    s.keys('left');
    expect(s.progress.view().breed).toBe(breeds.at(breeds.findIndex((b) => b.id === breed) - 1)!.id);
  });

  it('Zen turns the numbers off and on', () => {
    const s = duckPage();
    s.press('Zen: off');
    expect(s.progress.view().zen).toBe(true);
    s.press('Zen: on');
    expect(s.progress.view().zen).toBe(false);
  });

  it('Numbers counts the runs played to their end, not the XP they earned', () => {
    const game = { wins: 0, losses: 0, draws: 0, finishes: 0, bests: 0, xp: 0, playsToday: 0, halved: false };
    const tally = { games: 40, returns: 0, promptReturns: 0, imported: 0 };
    const one = duckPage('profile/numbers', { tally, games: { snake: { ...game, finishes: 1, bests: 1, xp: 40 } } });
    one.pass(1000);
    expect(one.text()).toContain('game played');
    expect(one.text()).not.toContain('games played');
    const more = duckPage('profile/numbers', { tally, games: { snake: { ...game, finishes: 1 }, 'tic-tac-toe': { ...game, wins: 1, losses: 1, draws: 1 } } });
    more.pass(1000);
    expect(more.text()).toContain('games played');
  });

  it('an egg waits to be hatched: the button starts the first run', () => {
    const s = duckPage('profile', { hatched: false, stageId: 'egg', stage: 'Egg', level: 1 });
    expect(s.text()).toContain('Hatch');
    s.keys('enter');
    expect(s.text()).toContain('An egg');
    expect(s.text()).toContain('Tap');
  });

  it('fits every page in the smallest window', () => {
    for (const at of ['profile', 'profile/name', 'profile/breed', 'profile/numbers']) {
      const s = duckPage(at, {}, { width: 60, height: 20 });
      expect(s.lines().at(-1), at).toContain('Esc');
      s.keys('escape');
      expect(s.text(), at).not.toBe('');
    }
  });

  // Tab went to the next tab and took the half-typed name with it.
  it('Tab in the name goes to Save and stays on the page', () => {
    const s = duckPage('profile/name');
    s.ui.type('zy');
    s.keys('tab');
    expect(s.text()).toContain('My name');
    expect(s.text()).toContain('Mochizy');
    s.keys('enter');
    expect(s.text()).not.toContain('My name');
    expect(s.progress.view().name).toBe('Mochizy');
  });
});
