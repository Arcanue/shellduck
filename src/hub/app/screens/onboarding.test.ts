import { describe, expect, it, vi } from 'vitest';

import { HUB_ACTIONS } from '../../contracts/index.js';
import { memoryDuckPort, type DuckPort } from '../duck.js';
import { closePagesAfterEach, openPage, type Page } from '../testing/pages.js';
import { HATCH_MS, NAME_MAX, TAPS_TO_HATCH } from './onboarding.js';

closePagesAfterEach();

/** A hub opened for the first time: no duck yet. */
function firstRun(options: Parameters<typeof openPage>[1] = {}): Page & { readonly progress: DuckPort } {
  const progress = memoryDuckPort({ name: 'Pip', level: 1, stage: 'Egg', xp: 0, xpToNext: 60, hatched: false, stageId: 'egg' });
  const s = openPage('', { tier: 0, ...options, props: { intro: true, progress, ...options.props } });
  // Presses of a person, one after another: closer together they would be one key held down.
  const keys = (...all: string[]): void => {
    for (const k of all) {
      s.pass(150);
      s.keys(k);
    }
  };
  const press = (text: string): void => {
    s.pass(150);
    s.press(text);
  };
  return Object.assign(Object.create(s) as Page, { progress, keys, press });
}

/** Past the splash and the hatching, to the name. */
function hatched(options: Parameters<typeof openPage>[1] = {}): ReturnType<typeof firstRun> {
  const s = firstRun(options);
  s.keys('enter');
  for (let i = 0; i < TAPS_TO_HATCH; i++) s.keys('enter');
  s.pass(HATCH_MS + 100);
  s.keys('enter');
  return s;
}

describe('the first run', () => {
  it('opens with the splash, then one question per screen, then Home', () => {
    const s = firstRun();
    expect(s.text()).not.toContain('Tap');
    s.keys('enter');
    expect(s.text()).toContain('Something is tapping from the inside.');
    s.keys('enter');
    expect(s.text()).toContain('It heard you. Again!');
    s.keys('enter');
    expect(s.text()).toContain('One more');
    s.keys('enter');
    // Enter does nothing while it hatches.
    s.keys('enter', 'enter');
    expect(s.text()).not.toContain('Name me!');
    s.pass(HATCH_MS + 100);
    expect(s.text()).toContain('Hello!');
    s.keys('enter');
    expect(s.text()).toContain('Name me!');
    expect(s.progress.view().hatched).toBe(false);
    s.ui.type('Mochi');
    s.keys('enter');
    s.keys('right', 'enter');
    expect(s.progress.view()).toMatchObject({ hatched: true, name: 'Mochi', breed: s.progress.view().breeds[1]!.id });
    // Look, agents, ready: Enter each time.
    s.keys('enter', 'enter');
    expect(s.text()).toContain('Ready, Mochi!');
    s.press('Look around');
    expect(s.text()).toContain('Sessions');
    expect(s.text()).toContain('My Duck');
  });

  it('looks for running sessions from the page before the one that counts them', () => {
    const s = hatched();
    s.keys('enter');
    expect(s.text()).toContain('All grown up');
    expect(s.services.registry.visible).toBe(false);
    s.keys('enter');
    expect(s.text()).toContain('Pick a look');
    expect(s.services.registry.visible).toBe(true);
    s.keys('enter');
    expect(s.text()).toContain('open right now');
    expect(s.services.registry.visible).toBe(true);
    s.keys('enter');
    expect(s.text()).toContain('Ready');
    expect(s.services.registry.visible).toBe(false);
  });

  it('ends in a first game, if the player likes', () => {
    const s = hatched();
    s.keys('enter', 'enter', 'enter', 'enter');
    expect(s.text()).toContain('Play Cloud Hopper');
    s.keys('enter');
    expect(s.sent('game.launch').at(-1)?.gameId).toBe('cloud-hopper');
  });

  it('the key that skips the splash does nothing else', () => {
    const egg = firstRun();
    egg.keys('enter');
    expect(egg.text()).toContain('An egg');
    const home = openPage('', { tier: 0, props: { intro: true, progress: memoryDuckPort({ name: 'Pip', level: 3, stage: 'Duckling', xp: 0, xpToNext: 60 }) } });
    home.keys('escape');
    expect(home.text()).toContain('My Duck');
    expect(home.overlayOpen).toBe(false);
  });

  it('shows nothing of the hub until it is over', () => {
    const s = firstRun();
    for (const key of ['', 'enter', 'enter', '1', '2', 'j']) {
      if (key !== '') s.keys(key);
      expect(s.text()).not.toMatch(/My Duck|Rivals|needs you/);
    }
  });

  it('Esc on the egg puts it off: Home comes, the egg waits on My Duck', () => {
    const s = firstRun();
    s.keys('enter', 'escape');
    expect(s.text()).toContain('My Duck');
    expect(s.progress.view().hatched).toBe(false);
    s.press('My Duck');
    expect(s.text()).toContain('Hatch');
  });

  it('Esc goes a question back, and stops at the name', () => {
    const s = hatched();
    s.keys('enter');
    expect(s.text()).not.toContain('Name me!');
    s.keys('escape');
    expect(s.text()).toContain('Name me!');
    s.keys('escape');
    expect(s.text()).toContain('Name me!');
  });

  // The hint said Tab, and nothing listened: only the mouse reached Random.
  it('Tab goes from the name to Random, which Enter presses', () => {
    const s = hatched();
    const before = s.text();
    expect(before).toMatch(/Tab +Random name/);
    s.keys('tab', 'enter');
    expect(s.text()).toContain('Name me!');
    expect(s.text()).not.toBe(before);
  });

  it('an empty name keeps the suggested one; a long one is cut', () => {
    const a = hatched();
    a.keys('enter', 'enter');
    expect(a.progress.view().name).toBe(a.progress.view().suggestedName);
    const b = hatched();
    b.ui.type('a'.repeat(NAME_MAX + 9));
    b.keys('enter', 'enter');
    expect(b.progress.view().name.length).toBeLessThanOrEqual(NAME_MAX);
  });

  it('comes once: a hatched duck, a hub opened on a section or a game on screen skip it', () => {
    const port = memoryDuckPort({ name: 'Pip', level: 3, stage: 'Duckling', xp: 0, xpToNext: 60 });
    const again = openPage('', { tier: 0, props: { intro: true, progress: port } });
    again.keys('enter');
    expect(again.text()).toContain('My Duck');
    const egg = (): DuckPort => memoryDuckPort({ name: 'Pip', level: 1, stage: 'Egg', xp: 0, xpToNext: 60, hatched: false, stageId: 'egg' });
    expect(openPage('settings', { tier: 0, props: { intro: true, progress: egg() } }).text()).toContain('Look');
  });

  it('fits every step in the smallest window', () => {
    const s = firstRun({ width: 60, height: 20 });
    s.keys('enter');
    expect(s.lines().at(-1)).toMatch(/Enter.*Tap the egg.*Esc.*Later/);
    for (let i = 0; i < TAPS_TO_HATCH; i++) s.keys('enter');
    s.pass(HATCH_MS + 100);
    s.keys('enter');
    for (let i = 0; i < 4; i++) {
      expect(s.lines().at(-1), `step ${i}`).toContain('Enter');
      s.keys('enter');
    }
  });

  it('a name and a breed changed after going back are the duck’s', () => {
    const s = hatched();
    s.ui.type('Mochi');
    s.keys('enter', 'enter');
    expect(s.progress.view()).toMatchObject({ hatched: true, name: 'Mochi' });
    s.keys('escape', 'right', 'escape');
    for (let i = 0; i < 5; i++) s.keys('backspace');
    s.ui.type('Toast');
    s.keys('enter', 'enter', 'enter', 'enter');
    expect(s.text()).toContain('Ready, Toast!');
    expect(s.progress.view()).toMatchObject({ name: 'Toast', breed: s.progress.view().breeds[1]!.id });
  });

  it('a held Enter does not run through it, in a terminal that sends it as many presses', () => {
    const s = firstRun();
    for (let i = 0; i < 300; i++) {
      s.ui.key('enter');
      s.pass(33);
    }
    expect(s.sent('game.launch')).toEqual([]);
    expect(s.progress.view().hatched).toBe(false);
    // The hold ended the splash and tapped once.
    expect(s.text()).toContain('It heard you. Again!');
    s.keys('enter');
    expect(s.text()).toContain('One more');
  });

  it('keeps the hub’s keys away, and asks before it quits', () => {
    const s = firstRun();
    s.keys('enter', '/', '?');
    expect(s.overlayOpen).toBe(false);
    s.ui.root.fire(HUB_ACTIONS.palette);
    s.ui.paint();
    expect(s.overlayOpen).toBe(false);
    s.keys('q');
    expect(s.sent('hub.quit')).toEqual([]);
    expect(s.text()).toContain('Quit Ducky Games?');
    s.keys('escape');
    expect(s.text()).toContain('Something is tapping from the inside.');
  });

  // "Your earlier progress came along" is said once, moments after the first frame of the first run.
  it('what was said meanwhile waits for Home', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const s = hatched();
      s.services.bus.notify({ type: 'toast', toast: { id: 'x', level: 'success', text: 'Your earlier progress came along', createdAt: s.services.now(), ttlMs: 8_000 } });
      s.pass(30_000);
      vi.advanceTimersByTime(30_000);
      s.keys('enter', 'enter', 'enter', 'enter');
      expect(s.text()).not.toContain('Your earlier progress');
      s.press('Look around');
      s.pass(1_000);
      vi.advanceTimersByTime(1_000);
      expect(s.text()).toContain('Your earlier progress came along');
      s.pass(9_000);
      vi.advanceTimersByTime(9_000);
      s.pass(100);
      expect(s.text()).not.toContain('Your earlier progress');
    } finally {
      vi.useRealTimers();
    }
  });
});
