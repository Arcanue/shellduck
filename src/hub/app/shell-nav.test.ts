// Moving through the hub: routes, the bar on top, the window's sizes, jumping, quitting, and where
// it opens. What the screens themselves do is in screens/*.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { KeyEvent } from '../../engine/contracts/index.js';
import { createDecoder } from '../../engine/input/index.js';
import { DEFAULT_SETTINGS, HUB_ACTIONS, HUB_TABS, type HubSettings } from '../contracts/index.js';
import { LAST_SECTION_SAVE_MS, NOBODY_WAITS } from './shell.js';
import { closePagesAfterEach, openPage, type Page } from './testing/pages.js';
import { renderShell } from './testing/render-shell.js';

closePagesAfterEach();
let open: ReturnType<typeof renderShell>[] = [];
afterEach(() => {
  for (const s of open) s.done();
  open = [];
});

/** The hub with a game waiting behind it. */
const pausedHub = (options: Parameters<typeof renderShell>[1] = {}): ReturnType<typeof renderShell> => {
  const s = renderShell('paused-hub', { width: 160, height: 48, tier: 0, ...options });
  open.push(s);
  s.ui.paint();
  return s;
};

/** Every size the hub must hold up in. */
const SIZES = [[60, 20], [70, 22], [80, 24], [100, 30], [120, 36], [160, 48], [200, 60]] as const;

const bar = (s: { lines(): string[] }): string => s.lines()[0]!;
const atHome = (s: { lines(): string[] }): boolean => /[[<]Games[\]>]/.test(bar(s));

/** Ctrl+C as kitty sends it with the "report all keys as escapes" flag (CSI 99;5u). */
function kittyCtrlC(): KeyEvent {
  const key = createDecoder().feed('\x1b[99;5u', 0).find((e): e is KeyEvent => e.type === 'key');
  if (key === undefined) throw new Error('the decoder gave no key for CSI 99;5u');
  return key;
}

describe('getting around', () => {
  it('1–7 open the tabs from anywhere, the bar says which one, and Esc always leads home', () => {
    const s = openPage('', { tier: 0 });
    for (const [i, tab] of HUB_TABS.entries()) {
      s.keys(String(i + 1));
      // Nothing to press on a page without rivals: the light stays on the tab.
      expect(bar(s), tab.id).toMatch(new RegExp(`[[<]${tab.label}[\\]>]`));
    }
    s.keys('1');
    expect(atHome(s)).toBe(true);
    s.keys('7');
    for (let i = 0; i < 3 && !atHome(s); i++) s.keys('escape');
    expect(atHome(s)).toBe(true);
    expect(s.sent('hub.quit')).toEqual([]);
  });

  it('Esc undoes one step at a time, back to the button it left', () => {
    const s = openPage('games/shelf/arcade', { tier: 0 });
    s.keys('down', 'enter', 'down', 'down');
    const page = s.lines();
    s.keys('enter');
    expect(s.lines()).not.toEqual(page);
    s.keys('escape');
    expect(s.lines()).toEqual(page);
    s.keys('escape', 'escape');
    expect(atHome(s)).toBe(true);
  });

  it('/ and Ctrl+K search, ? and F1 explain the keys, on every screen', () => {
    for (const at of ['', 'games/shelf/arcade', 'games/game/chess', 'settings', 'settings/look', 'profile', 'profile/trophies'])
      for (const [key, shown] of [['/', 'Find a game, a session'], ['ctrl+k', 'Find a game, a session'], ['?', 'Keys'], ['f1', 'Keys']] as const) {
        const s = openPage(at, { width: 120, height: 36, tier: 0 });
        s.keys(key);
        expect(s.overlayOpen, `${at || 'home'} ${key}`).toBe(true);
        expect(s.text(), `${at || 'home'} ${key}`).toContain(shown);
        s.keys('escape');
        expect(s.overlayOpen).toBe(false);
        s.done();
      }
  });

  it('Tab and Shift+Tab go round the tabs, from a page inside one too', () => {
    const s = openPage('', { tier: 0 });
    for (const tab of [...HUB_TABS.slice(1), HUB_TABS[0]!]) {
      s.keys('tab');
      expect(bar(s)).toMatch(new RegExp(`[[<]${tab.label}[\\]>]`));
    }
    s.keys('shift+tab');
    expect(bar(s)).toContain('[Settings]');
    s.keys('enter');
    expect(bar(s)).toContain('<Settings');
    s.keys('tab');
    expect(atHome(s)).toBe(true);
  });

  it('a click on a tab opens it; on the lit one it goes one step back', () => {
    const s = openPage('settings', { tier: 0 });
    s.keys('enter');
    expect(bar(s)).toContain('<Settings');
    s.press('<Settings');
    expect(bar(s)).toContain('[Settings]');
    s.press('Trophies');
    expect(bar(s)).toContain('[Trophies]');
    s.press('Games');
    expect(atHome(s)).toBe(true);
  });

  it('Up goes to the tabs, left and right switch there and stay, Down goes into the page', () => {
    for (const [width, height] of SIZES) {
      const at = `${width}×${height}`;
      const s = openPage('', { tier: 0, width, height });
      s.keys('up');
      expect(bar(s), at).toContain('<Games>');
      expect(s.lines().at(-1), at).toContain('Switch tab');
      for (const tab of [...HUB_TABS.slice(1), HUB_TABS[0]!]) {
        s.keys('right');
        expect(bar(s), `${at} ${tab.id}`).toContain(`<${width < 80 ? tab.short : tab.label}>`);
      }
      s.keys('left');
      expect(bar(s), at).toContain('<Settings>');
      s.keys('down');
      expect(bar(s), at).toContain('[Settings]');
      s.keys('enter');
      expect(bar(s), at).toContain('<Settings');
      s.done();
    }
  });

  // Right from a list at the left went up to the tabs, whose middle is to the right of it; the next one changed the tab.
  it('left and right in a page never reach the tabs', () => {
    const pages = ['', 'games/shelf/arcade', 'games/game/chess', 'games/game/cloud-hopper', 'multiplayer', 'sessions', 'profile', 'profile/shop', 'profile/trophies', 'providers', 'settings', 'settings/look'];
    for (const [width, height] of [[80, 24], [160, 48]] as const)
      for (const page of pages)
        for (const key of ['left', 'right'] as const) {
          const s = openPage(page, { tier: 0, width, height });
          // (A page with nothing to press has the light on the tabs from the start.)
          const onTabs = (): boolean => s.lines().at(-1)!.includes('Switch tab');
          if (!onTabs()) {
            const tab = bar(s).trim();
            for (let i = 0; i < 4; i++) s.keys(key);
            expect(onTabs(), `${width} ${page || 'home'} ${key}`).toBe(false);
            expect(bar(s).trim(), `${width} ${page || 'home'} ${key}`).toBe(tab);
          }
          s.done();
        }
  });

  it('Up reaches the tabs from the top of every tab and Down leads back to what was lit', () => {
    for (const tab of HUB_TABS) {
      const s = openPage([tab.route.section, ...tab.route.path].join('/'), { tier: 0 });
      const page = s.lines();
      for (let i = 0; i < 12 && !bar(s).includes(`<${tab.label}>`); i++) s.keys('up');
      expect(bar(s), tab.id).toContain(`<${tab.label}>`);
      s.keys('down');
      s.pass(400);
      expect(s.lines(), tab.id).toEqual(page);
      s.done();
    }
  });

  // The second click of a double click reached the shelf as its "play" chord, which opened the page again.
  it('a double click on Back goes back twice, on a lit game it opens the page and presses nothing there', () => {
    const s = openPage('games/shelf/arcade', { tier: 0 });
    s.keys('enter');
    const at = s.find('<Games')!;
    expect(at).toBeDefined();
    s.ui.doubleClick(at.x + 1, at.y);
    s.ui.paint();
    expect(atHome(s)).toBe(true);
    // On a game it opens the page: the first click lights the row, the second opens it.
    const shelf = openPage('games/shelf/arcade', { tier: 0 });
    const row = shelf.find('Snake')!;
    shelf.ui.doubleClick(row.x, row.y);
    shelf.ui.paint();
    expect(shelf.text()).toContain('How to play');
    // On the lit game the first click opens it; the second would have landed on the page's buttons.
    const lit = openPage('games/shelf/arcade', { tier: 0, width: 80, height: 24 });
    for (let y = 0; y < 24; y++) {
      const page = openPage('games/shelf/arcade', { tier: 0, width: 80, height: 24 });
      page.ui.doubleClick(lit.find('Block Drop')!.x, y);
      page.ui.paint();
      expect(page.sent('game.launch'), `row ${y}`).toHaveLength(0);
    }
  });

  it('asks the host for a demo only on screens that show one', () => {
    const s = openPage('games/shelf/arcade', { width: 120, height: 36 });
    expect(s.sent('preview.set').at(-1)).toMatchObject({ gameId: expect.any(String), rect: expect.anything() });
    s.keys('7');
    expect(s.sent('preview.set').at(-1)).toEqual({ type: 'preview.set', gameId: undefined });
    s.keys('escape');
    expect(s.sent('preview.set').at(-1)?.gameId).toBeUndefined();
  });

  it('says goodbye when the host closes', () => {
    const s = openPage('');
    s.services.bus.notify({ type: 'hub.closing', reason: 'quit' });
    s.ui.paint();
    expect(s.text()).toContain('Bye! Your sessions keep running.');
  });
});

describe('the bar', () => {
  it('names the session that needs you, or counts them, and nothing when all is quiet', () => {
    expect(bar(openPage('', { tier: 0 }))).toMatch(/Settings +! web-app needs you *$/);
    const two = [
      { agent: 'codex' as const, id: 'a', state: 'needs-permission' as const, ago: 12, cwd: '/w/web-app', waitingFor: 'Allow?' },
      { agent: 'claude' as const, id: 'b', state: 'needs-input' as const, ago: 20, cwd: '/w/infra' },
      { agent: 'claude' as const, id: 'c', state: 'working' as const, ago: 40, cwd: '/w/api' },
    ];
    expect(bar(openPage('', { tier: 0, services: { sessions: two } }))).toMatch(/! 2 sessions need you *$/);
    expect(bar(openPage('', { tier: 0, services: { sessions: two.slice(2) } }))).toMatch(/\* 1 working *$/);
    expect(bar(openPage('', { tier: 0, services: { sessions: [] } }))).toMatch(/Settings *$/);
  });

  // Regression (SH-01): a sound chip and an `m` key that muted nothing.
  it('has no word about sound, and no Mute in the search, in a hub without sound', () => {
    const s = openPage('', { tier: 0 });
    const before = bar(s);
    s.keys('m');
    expect(bar(s)).toBe(before);
    s.keys('/');
    s.ui.type('mute');
    expect(s.overlayOpen).toBe(true);
    expect(s.text()).not.toMatch(/Mute|Unmute/);
  });

  it('is never cut off, whatever is going on', () => {
    const sessions = Array.from({ length: 12 }, (_, i) => ({ agent: 'claude' as const, id: `s${i}`, state: 'needs-input' as const, ago: i, cwd: `/w/a-project-with-a-long-name-${i}` }));
    for (const count of [1, 12])
      for (const [width, height] of SIZES) {
        const s = pausedHub({ width, height, services: { sessions: sessions.slice(0, count) } });
        const line = bar(s);
        for (const tab of HUB_TABS) expect(line, `${width}`).toContain(width < 80 ? tab.short : tab.label);
        expect(line, `${width}`).toMatch(width >= 100 ? /! .*need/ : /Settings +!/);
        expect(line.trimEnd().length, `${width}`).toBeLessThanOrEqual(width - 1);
        if (width >= 100) expect(line, `${width}`).toMatch(/ {3}>/);
        s.done();
      }
  });

  // CR-19(d): a run that ended is not "paused".
  it('shows the game that waits, says when its run is over, and leads back to it', () => {
    expect(bar(pausedHub())).toContain('> Cloud Hopper paused');
    const slot = { status: 'paused' as const, gameId: 'cloud-hopper', runtime: 'engine' as const, startedAt: 0, pausedBy: 'host' as const, menuOpen: false, over: true };
    const over = pausedHub({ services: { slot } });
    expect(bar(over)).toContain('> Cloud Hopper ended');
    over.ui.key('G');
    expect(over.sent('game.resume')).toHaveLength(1);
    const clicked = pausedHub();
    const at = clicked.find('> Cloud Hopper')!;
    clicked.ui.click(at.x + 2, at.y);
    expect(clicked.sent('game.resume')).toHaveLength(1);
  });

  // Settings, opened from the pause menu, led Home and from there out of the hub: never back to the game.
  it('Esc on a page opened from the pause menu leads back to the menu; on any other page it leads Home', () => {
    const slot = { status: 'paused' as const, gameId: 'cloud-hopper', runtime: 'engine' as const, startedAt: 0, pausedBy: 'menu' as const, menuOpen: true };
    const s = openPage('', { tier: 0, services: { slot }, props: { view: 'play' } });
    s.services.bus.command({ type: 'hub.show', section: 'settings' });
    s.pass(400);
    s.keys('enter');
    expect(s.text()).toContain('Theme');
    s.keys('escape');
    expect(s.text()).toContain('About');
    s.keys('escape');
    s.pass(400);
    // The game's own row of keys, with the menu's.
    expect(s.text()).not.toContain('About');
    expect(s.text()).toMatch(/Esc Back/);
    expect(s.sent('game.resume')).toEqual([]);
    // Another tab in between: that one was not opened from the menu.
    s.services.bus.command({ type: 'hub.show', section: 'settings' });
    s.pass(400);
    s.keys('5', 'escape');
    s.pass(400);
    expect(s.text()).toContain('Next tab');
  });
});

describe('sizes', () => {
  it('asks for a bigger window below 60×20, and q still quits', () => {
    const s = openPage('', { width: 50, height: 16 });
    expect(s.text()).toContain('Too cozy in here');
    expect(s.text()).toContain('60×20');
    s.keys('q');
    expect(s.sent('hub.quit')).toEqual([{ type: 'hub.quit', confirmed: true }]);
  });

  it('a resized window shows what a fresh one of that size does', () => {
    for (const at of ['', 'games/shelf/arcade', 'games/game/chess', 'settings/look', 'profile/trophies']) {
      const s = openPage(at, { tier: 0 });
      s.ui.resize(40, 12);
      expect(s.text()).toContain('Too cozy');
      for (const [width, height] of [[80, 24], [120, 36], [60, 20]] as const) {
        s.ui.resize(width, height);
        s.pass(700);
        const fresh = openPage(at, { width, height, tier: 0 });
        fresh.pass(700);
        expect(s.lines(), `${at || 'home'} ${width}×${height}`).toEqual(fresh.lines());
        fresh.done();
      }
    }
  });

  // The card past the edge was pushed back in: over its neighbour, name and click area with it.
  it('a card past the edge of Home is cut there, and a click beside the middle turns by one', () => {
    for (const [width, height] of SIZES) {
      const s = openPage('', { width, height, tier: 0 });
      const names = s.lines().slice(8, height - 4).join('\n').match(/[A-Z][A-Za-z ]*[a-z]/g) ?? [];
      for (const name of names) expect(['Continue', 'Favorites', 'Party', 'Arcade', 'Action', 'Board', 'Puzzle'], `${width}×${height}`).toContain(name.trim());
      const beside = s.find('Arcade');
      if (beside !== undefined) {
        s.press('Arcade');
        s.pass(600);
        const middle = s.lines().slice(8, height - 4).find((l) => l.includes('Arcade'))!;
        expect(Math.abs(middle.indexOf('Arcade') + 3 - width / 2), `${width}×${height}`).toBeLessThanOrEqual(2);
      }
      s.done();
    }
  });
});

describe('jumping (DEC-2)', () => {
  const ANSWER = { ok: true, precision: 'app' as const, attempts: [] };

  it('J, F3 and a click on the bar go to the session that needs you most, from any screen', () => {
    for (const go of [(s: Page) => s.keys('J'), (s: Page) => s.keys('f3'), (s: Page) => s.press('! web-app')])
      for (const at of ['', 'settings/look']) {
        const s = openPage(at, { tier: 0 });
        s.services.registry.jumpResult = () => ({ ...ANSWER, directions: 'It is in Terminal, window "notes".' });
        go(s);
        s.ui.paint();
        expect(s.sent('session.jump')).toEqual([{ type: 'session.jump', key: 'codex-s-web' }]);
        expect(s.text()).toContain('It is in Terminal, window "notes".');
      }
  });

  it('says so when nobody waits', () => {
    const s = openPage('', { tier: 0, services: { sessions: [] } });
    s.keys('J');
    expect(s.text()).toContain(NOBODY_WAITS);
    s.ui.root.fire(HUB_ACTIONS.jumpAnywhere);
    expect(s.sent('session.jump')).toEqual([]);
  });

  // Regression (SH-20): a notified jump and a lower-layer success hid what happened.
  it('says what happened: a posted notification, a missing permission (once per app)', () => {
    const s = openPage('', { tier: 0 });
    s.services.registry.jumpResult = () => ({ ok: true, precision: 'tab', attempts: [], notified: true });
    s.keys('J');
    expect(s.text()).toContain('Codex posted a notification in its tab.');
    const permission = { app: 'Ghostty', message: 'Ghostty needs Automation permission.', fix: 'Allow it in System Settings.' };
    const failed = openPage('', { tier: 0 });
    failed.services.registry.jumpResult = () => ({ ok: false, precision: 'none', attempts: [], permission });
    failed.keys('J');
    expect(failed.text()).toContain('Ghostty needs Automation');
    const c = openPage('', { tier: 0 });
    c.services.registry.jumpResult = () => ({ ...ANSWER, permission });
    c.keys('J');
    expect(c.text()).toContain('Ghostty needs Automation');
    c.services.bus.command({ type: 'toast.dismiss', id: 'permission:Ghostty' });
    c.pass(2_000);
    c.keys('J');
    expect(c.text()).not.toContain('Ghostty needs Automation');
  });
});

describe('quitting', () => {
  it('q quits at once when no game is live', () => {
    const s = openPage('settings');
    s.keys('q');
    expect(s.sent('hub.quit')).toEqual([{ type: 'hub.quit', confirmed: true }]);
  });

  it('asks first while a game waits: Esc stays, Enter quits', () => {
    const s = pausedHub();
    s.ui.key('q');
    expect(s.text()).toContain('Quit Ducky Games?');
    expect(s.text()).toContain('Your place is kept');
    s.ui.key('escape');
    expect(s.text()).not.toContain('Quit Ducky Games?');
    expect(s.sent('hub.quit')).toEqual([]);
    s.ui.key('q');
    s.ui.key('enter');
    expect(s.sent('hub.quit')).toEqual([{ type: 'hub.quit', confirmed: true }]);
  });

  it('a game that could not be saved: Enter stays, and quitting all the same says so', () => {
    const s = openPage('settings');
    const told = (): void => {
      s.services.bus.notify({ type: 'hub.unsaved', titles: ['Snake'] });
      expect(s.text()).toContain('Snake could not be saved');
      expect(s.text()).toContain('Is the disk full? Quit now and it is lost.');
    };
    told();
    s.ui.key('enter');
    expect(s.text()).not.toContain('Snake could not be saved');
    expect(s.sent('hub.quit')).toEqual([]);
    told();
    s.ui.key('right');
    s.ui.key('enter');
    expect(s.sent('hub.quit')).toEqual([{ type: 'hub.quit', confirmed: true, lose: true }]);
    told();
    s.ui.key('ctrl+c');
    expect(s.sent('hub.quit')).toHaveLength(2);
    expect(s.sent('hub.quit')[1]).toMatchObject({ lose: true });
  });

  it('Ctrl+C asks and a second one quits, however the terminal sends it', () => {
    for (const press of [(s: Page) => void s.ui.key('ctrl+c'), (s: Page) => void s.ui.root.dispatch(kittyCtrlC())]) {
      const s = openPage('profile');
      press(s);
      expect(s.text()).toContain('Quit Ducky Games?');
      press(s);
      expect(s.sent('hub.quit')).toEqual([{ type: 'hub.quit', confirmed: true }]);
    }
  });
});

describe('where it opens (DEC-18)', () => {
  afterEach(() => void vi.useRealTimers());
  const hub = (patch: Partial<HubSettings['hub']>): HubSettings => ({ ...DEFAULT_SETTINGS, hub: { ...DEFAULT_SETTINGS.hub, ...patch } });
  const LAST = { startSection: 'last' as const };

  it('on Home, on Sessions, or on the place shown last', () => {
    expect(atHome(openPage('', { tier: 0 }))).toBe(true);
    const onSessions = (s: Page): boolean => s.lines().some((l) => /web-app +needs you/.test(l) && !l.includes('Settings')) && !atHome(s);
    expect(onSessions(openPage('', { tier: 0, services: { settings: hub({ startSection: 'sessions' }) } }))).toBe(true);
    expect(onSessions(openPage('', { tier: 0, services: { settings: hub({ ...LAST, lastSection: 'sessions' }) } }))).toBe(true);
    expect(atHome(openPage('', { tier: 0, services: { settings: hub(LAST) } }))).toBe(true);
  });

  it("saves the place shown, debounced, only while it opens on the last one", () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = openPage('', { services: { settings: hub(LAST) } });
    const saved = (): unknown[] => s.sent('settings.update').map((c) => c.patch.hub?.lastSection);
    vi.advanceTimersByTime(LAST_SECTION_SAVE_MS);
    expect(saved()).toEqual(['games']);
    s.keys('2', '7', '2');
    vi.advanceTimersByTime(LAST_SECTION_SAVE_MS - 1);
    expect(saved()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(saved().at(-1)).toBe('sessions');
    // Closing writes a pending change at once.
    s.keys('4');
    s.services.bus.notify({ type: 'hub.closing', reason: 'quit' });
    expect(saved().at(-1)).toBe('profile');
    const plain = openPage('');
    plain.keys('2');
    vi.advanceTimersByTime(LAST_SECTION_SAVE_MS * 2);
    expect(plain.sent('settings.update')).toEqual([]);
  });
});
