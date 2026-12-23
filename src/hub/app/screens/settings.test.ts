import { describe, expect, it } from 'vitest';

import { HUB_GAMES } from '../../../games/catalog.js';
import { CONTROL_SCHEME_IDS } from '../../../engine/contracts/index.js';
import { DEFAULT_SETTINGS, type HubSettings } from '../../contracts/index.js';
import { fakeLan, lanOn } from '../../net/testing/fake-lan.js';
import { closePagesAfterEach, openPage, type Page } from '../testing/pages.js';
import { ATTRACT_CHOICES, offeredSchemes, portOf } from './settings.js';

closePagesAfterEach();

const saved = (s: Page): HubSettings => s.services.settings.get();

describe('Settings', () => {
  it('is a short list of topics; Enter opens one, Esc comes back to it', () => {
    const s = openPage('settings', { tier: 0 });
    for (const word of ['Look', 'Alerts', 'Playing', 'Friends', 'Window', 'About']) expect(s.text()).toContain(word);
    // Sound is listed only in a hub that has it.
    expect(s.text()).not.toContain('Sound');
    s.keys('down', 'enter');
    expect(s.text()).toContain('A session needs you');
    s.keys('escape', 'enter');
    expect(s.text()).toContain('A session needs you');
  });

  it('Look: the theme changes under your hands, in both directions, and is saved', () => {
    const s = openPage('settings/look', { tier: 0 });
    const first = saved(s).theme;
    s.keys('right');
    const second = saved(s).theme;
    expect(second).not.toBe(first);
    expect(s.text()).toContain(s.services.themes.list().find((t) => t.id === second)!.name);
    s.keys('left');
    expect(saved(s).theme).toBe(first);
    s.keys('left');
    expect(saved(s).theme).toBe(s.services.themes.list().at(-1)!.id);
  });

  it('Look: Animations off is the reduced motion setting', () => {
    const s = openPage('settings/look', { tier: 0 });
    s.keys('down', 'enter');
    expect(saved(s).reduceMotion).toBe(true);
    s.keys('right');
    expect(saved(s).reduceMotion).toBe(false);
    // Right on "On" changes nothing.
    const updates = s.sent('settings.update').length;
    s.keys('right');
    expect(s.sent('settings.update')).toHaveLength(updates);
  });

  it('Alerts: a level for each state, and what it does in one line', () => {
    const s = openPage('settings/alerts', { tier: 0 });
    const before = saved(s).notifications.needsYou;
    s.keys('right');
    expect(saved(s).notifications.needsYou).not.toBe(before);
    s.keys('down', 'down', 'down', 'enter');
    expect(saved(s).notifications.whilePlaying).toBe(!DEFAULT_SETTINGS.notifications.whilePlaying);
  });

  it('Playing: the sessions beside a game, the controls, the opponent, the mouse and the demo reel', () => {
    const s = openPage('settings/playing', { tier: 0 });
    expect(s.text()).toContain('F2 changes it in a game.');
    s.keys('right');
    expect(saved(s).sidebar.default).not.toBe(DEFAULT_SETTINGS.sidebar.default);
    s.keys('down', 'down');
    expect(s.text()).toContain('What it thinks of your moves, in a speech bubble.');
    expect(saved(s).opponents.talk).toBe(true);
    s.keys('enter');
    // Only this one: who you play and how well stays as it was.
    expect(saved(s).opponents).toEqual({ ...DEFAULT_SETTINGS.opponents, talk: false });
    s.keys('down', 'enter');
    expect(saved(s).mouse.enabled).toBe(!DEFAULT_SETTINGS.mouse.enabled);
    // Mouse look: Normal, then faster, then only a drag, then round to slow.
    s.keys('down', 'right');
    expect(saved(s).controls).toMatchObject({ mouseLook: true, lookSensitivity: 160 });
    s.keys('right');
    expect(saved(s).controls.mouseLook).toBe(false);
    s.keys('right');
    expect(saved(s).controls).toMatchObject({ mouseLook: true, lookSensitivity: 60 });
    s.keys('down');
    const seen = new Set<number>();
    for (let i = 0; i < ATTRACT_CHOICES.length; i++) {
      s.keys('right');
      seen.add(saved(s).preview.attractAfterMs);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(ATTRACT_CHOICES.map((c) => c.ms).sort((a, b) => a - b));
  });

  it('Playing: shows an idle time from the settings file that is not one of the choices', () => {
    const s = openPage('settings/playing', { tier: 0, services: { settings: { ...DEFAULT_SETTINGS, preview: { ...DEFAULT_SETTINGS.preview, attractAfterMs: 45_000 } } } });
    expect(s.text()).toContain('45 s');
  });

  it('offers only the control schemes some game offers, and a saved one no game has any more', () => {
    const offered = offeredSchemes(HUB_GAMES, 'auto');
    expect(offered).toEqual(expect.arrayContaining(HUB_GAMES.flatMap((g) => g.info.schemes ?? [])));
    const gone = CONTROL_SCHEME_IDS.find((id) => !offered.includes(id));
    expect(gone).toBeDefined();
    expect(offeredSchemes(HUB_GAMES, gone!)).toContain(gone);
  });

  it('Friends: off until it is turned on; the name and the port have a page each', () => {
    const s = openPage('settings/friends', { tier: 0, services: { lan: fakeLan({ ...lanOn(), state: 'off', explained: true }) } });
    expect(s.text()).toContain('Off: Ducky Games opens no connection at all.');
    s.keys('enter');
    expect(saved(s).lan.enabled).toBe(true);
    s.keys('down', 'enter');
    s.ui.type('Mallard');
    s.keys('enter');
    expect(saved(s).lan.name).toBe('Mallard');
    expect(s.text()).toContain('Mallard');
    s.keys('down', 'enter');
    expect(s.text()).toContain('0 lets the system choose.');
    for (let i = 0; i < 5; i++) s.keys('backspace');
    s.ui.type('80');
    s.keys('enter');
    expect(s.text()).toContain('A port is 0, or 1024 to 65535.');
    expect(saved(s).lan.port).toBe(DEFAULT_SETTINGS.lan.port);
    s.keys('backspace', 'backspace');
    s.ui.type('4567');
    s.keys('enter');
    expect(saved(s).lan.port).toBe(4567);
  });

  it('knows which ports it may use', () => {
    expect(['0', '1024', '65535'].map(portOf)).toEqual([0, 1024, 65535]);
    for (const bad of ['', '1', '80', '1023', '65536', '-1', 'x', '1e4']) expect(portOf(bad), bad).toBeUndefined();
  });

  it('Window: picks the terminal of new windows; one that is not installed cannot be picked', async () => {
    const s = openPage('settings/window', { tier: 0 });
    expect(s.text()).toContain('Automatic');
    s.keys('enter');
    for (let i = 0; i < 20; i++) await Promise.resolve();
    s.ui.paint();
    expect(s.text()).toMatch(/Automatic +in use/);
    expect(s.text()).toMatch(/iTerm2 +not installed/);
    s.keys('down', 'down', 'down', 'enter');
    expect(saved(s).hub.terminal).toEqual({ kind: 'auto' });
    s.keys('up', 'up', 'enter');
    const terminal = saved(s).hub.terminal;
    expect(terminal).toMatchObject({ kind: 'adapter' });
    // Back on Window, which names it.
    expect(s.text()).toContain('Start on');
    expect(s.text()).not.toContain('Automatic');
  });

  it('Window: a saved terminal this computer does not have stays in the list', async () => {
    const settings = { ...DEFAULT_SETTINGS, hub: { ...DEFAULT_SETTINGS.hub, terminal: { kind: 'adapter' as const, id: 'my-terminal' } } };
    const s = openPage('settings/window/terminal', { tier: 0, services: { settings } });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    s.ui.paint();
    expect(s.text()).toMatch(/my-terminal +in use/);
  });

  it('About: the version, the settings file and what is wrong with it', () => {
    const s = openPage('settings', { tier: 0 });
    Object.assign(s.services.settings, { file: '/tmp/pond/config.json', problems: () => ['hub.theme has a bad value; using the default'] });
    for (let i = 0; i < 6; i++) s.keys('down');
    s.keys('enter');
    expect(s.text()).toContain(s.services.version);
    expect(s.text()).toContain(String(s.services.catalog.entries.length));
    expect(s.text()).toContain('/tmp/pond/config.json');
    expect(s.text()).toContain('hub.theme has a bad value');
  });

  it('every topic fits the smallest window and can be walked through with the arrows', () => {
    for (const topic of ['look', 'alerts', 'playing', 'friends', 'window', 'about']) {
      const s = openPage(`settings/${topic}`, { tier: 0, width: 60, height: 20 });
      expect(s.lines().at(-1), topic).toMatch(/Esc.*Back/);
      for (let i = 0; i < 6; i++) s.keys('down');
      expect(s.lines()[0], topic).toContain('Settings');
      s.done();
    }
  });

  it('one click on a row changes it, wherever the light was', () => {
    const s = openPage('settings/look', { tier: 0 });
    s.press('Animations');
    expect(saved(s).reduceMotion).toBe(true);
    s.press('Animations');
    expect(saved(s).reduceMotion).toBe(false);
  });

  // The switch turned Wi-Fi play on at once, past the page that says what others see.
  it('Friends: the first time, turning it on goes by the page that explains it', () => {
    const s = openPage('settings/friends', { tier: 0, services: { lan: fakeLan({ ...lanOn(), state: 'off', explained: false }) } });
    s.keys('enter');
    expect(saved(s).lan.enabled).toBe(false);
    expect(s.text()).toContain('Turn on');
    expect(s.text()).toContain('Good to know');
    s.keys('escape');
    expect(s.text()).toContain('Play on the same Wi-Fi');
    const known = openPage('settings/friends', { tier: 0, services: { lan: fakeLan({ ...lanOn(), state: 'off', explained: true }) } });
    known.keys('enter');
    expect(saved(known).lan.enabled).toBe(true);
    expect(known.text()).toContain('On: friends on this Wi-Fi can find you by your name.');
  });
});
