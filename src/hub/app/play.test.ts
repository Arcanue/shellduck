import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS, HUB_ACTIONS, SLOT_GAME } from '../contracts/index.js';
import { MULTI_CLICK_MS } from '../../engine/contracts/index.js';
import { playViewLayout } from './layout.js';
import { SIDEBAR_HOLD_MS, heldOrder } from './sessions/sidebar.js';
import { renderShell, type RenderedShell } from './testing/render-shell.js';

let open: RenderedShell[] = [];
function shell(...args: Parameters<typeof renderShell>): RenderedShell {
  const s = renderShell(...args);
  open.push(s);
  return s;
}
afterEach(() => {
  for (const s of open) s.done();
  open = [];
});

describe('the play screen (O4)', () => {
  // The hub's ripple closes over the screen before the launch; from then on the game has it at once.
  it('a launch shows the viewport beside the sessions at once, with nothing over it', () => {
    const s = shell('games', { width: 120, height: 36 });
    s.services.bus.command({ type: 'game.launch', gameId: 'cloud-hopper' });
    expect(s.ui.paint().slots.get(SLOT_GAME)).toEqual(playViewLayout({ width: 120, height: 36 }, 'panel', { width: 32, height: 11 }).viewport);
    expect(s.text()).toContain('Loading Cloud Hopper…');
    expect(s.text()).toContain('web-app');
    expect(s.text()).not.toContain('Next tab');
  });

  it('a classic game keeps the hub on screen (it takes the whole TTY from the host)', () => {
    const s = shell('games');
    s.services.bus.command({ type: 'game.launch', gameId: 'block-drop' });
    expect(s.text()).toContain('Next tab');
  });

  it('puts the game slot exactly where playLayout puts the viewport, for every sidebar mode', () => {
    for (const [story, pref] of [['play', 'strip'], ['play-panel', 'panel'], ['play-hidden', 'hidden']] as const) {
      for (const [w, hh] of [[80, 24], [120, 36], [160, 48]] as const) {
        const s = shell(story, { width: w, height: hh });
        const slot = s.ui.paint().slots.get(SLOT_GAME);
        const expected = playViewLayout({ width: w, height: hh }, pref, { width: 40, height: 16 });
        expect(slot, `${story} ${w}×${hh}`).toEqual(expected.viewport);
        s.done();
      }
    }
  });

  // Regression: the first click marked the done session seen, it sank to the bottom, and the second
  // press of the double click jumped to whichever session slid under the pointer.
  it('a double click on a sidebar session jumps once, and the rows stay put under the pointer for a moment', () => {
    const projects = (lines: readonly string[]): string[] =>
      lines.flatMap((l) => ['web-app', 'api-server', 'infra', 'duck-camera', 'notes'].filter((p) => new RegExp(`[▲●◆○✕] ${p}`).test(l)));
    for (const story of ['play-panel', 'play'] as const) {
      const s = shell(story, { width: 120, height: 36 });
      const before = s.lines();
      const at = story === 'play-panel' ? s.find('duck-camera')! : (() => {
        // The strip: the done session's icon row (◆).
        const y = before.findIndex((l, i) => i > 0 && l.trimEnd().endsWith('◆'));
        return { x: before[y]!.trimEnd().length - 1, y };
      })();
      expect(at, story).toBeDefined();
      s.ui.click(at.x, at.y);
      // The jump marks it seen: done turns idle, which sorts last in the registry's list.
      s.services.registry.setState('claude-s-sudocade', 'idle');
      s.services.clock.advance(150);
      s.ui.click(at.x, at.y);
      expect(s.sent('session.jump'), story).toEqual([{ type: 'session.jump', key: 'claude-s-sudocade' }]);
      if (story === 'play-panel') {
        // The list keeps the order that was clicked on for a moment...
        expect(projects(s.lines())).toEqual(projects(before));
        expect(s.text()).toContain('○ duck-camera');
        // ...then sorts as usual again.
        s.services.clock.advance(SIDEBAR_HOLD_MS);
        s.services.registry.setState('claude-s-infra', 'working');
        expect(projects(s.lines()).indexOf('duck-camera')).toBeGreaterThan(projects(before).indexOf('duck-camera'));
      }
      // A deliberate click later jumps again.
      s.services.clock.advance(MULTI_CLICK_MS);
      s.ui.click(at.x, at.y);
      expect(s.sent('session.jump'), story).toHaveLength(2);
      s.done();
    }
  });

  it('F1 opens the keys over the game (which pauses behind them), and so does the pause menu row', async () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    s.ui.key('f1');
    expect(s.text()).toContain('Everywhere');
    expect(s.sent('game.pause')).toEqual([{ type: 'game.pause', reason: 'overlay' }]);
    s.ui.key('esc');
    expect(s.text()).not.toContain('Everywhere');
    const p = shell('pause', { width: 120, height: 36 });
    p.services.bus.command({ type: 'hub.help' });
    expect(p.text()).toContain('Everywhere');
  });

  // Regression (SH-13): the sheet listed hub keys that do nothing while playing and none of the game's.
  it('the keys over a game are the game’s own, then the three of the hub that work while it runs', async () => {
    for (const [width, height] of [[120, 36], [80, 24], [60, 20]] as const) {
      const s = shell('play-panel', { width, height });
      s.ui.key('f1');
      // The game's keymap comes from its module, loaded on demand.
      await vi.waitFor(() => expect(s.text()).toContain('Flap'));
      expect(s.text()).toContain('Cloud Hopper');
      expect(s.text()).toMatch(/Space ↑ +Flap/);
      // What does not fit scrolls.
      s.ui.key('end');
      s.ui.paint();
      s.services.clock.advance(300);
      const text = s.text();
      expect(text, `${width}`).toMatch(/F3 +Jump to who needs you most/);
      expect(text).toMatch(/F2 +Sessions/);
      expect(text).not.toMatch(/1–6|Switch the screen/);
      s.done();
    }
  });

  it('heldOrder keeps the clicked order for SIDEBAR_HOLD_MS, new sessions last', () => {
    const v = (key: string) => ({ key }) as never;
    const views = [v('a'), v('b'), v('c'), v('d')];
    const hold = { at: 1_000, order: ['c', 'a', 'b'] };
    expect(heldOrder(views, hold, 1_000).map((x: { key: string }) => x.key)).toEqual(['c', 'a', 'b', 'd']);
    expect(heldOrder(views, hold, 1_000 + SIDEBAR_HOLD_MS - 1).map((x: { key: string }) => x.key)).toEqual(['c', 'a', 'b', 'd']);
    expect(heldOrder(views, hold, 1_000 + SIDEBAR_HOLD_MS)).toBe(views);
    expect(heldOrder(views, undefined, 1_000)).toBe(views);
    // A clock that went back ends the hold.
    expect(heldOrder(views, hold, 999)).toBe(views);
  });

  // SH-08: F3 jumps from the game; it shows only while someone waits, and F1 is the first to go.
  it('the key row offers F3 with the project that waits, only while one does; F1 only when there is room', () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    const row = (r: RenderedShell): string => r.lines()[35]!;
    expect(row(s)).toMatch(/^ Esc Pause +F2 Sessions +F1 Keys +F3 Jump to web-app +Cloud Hopper/);
    const f3 = s.find('F3 Jump')!;
    s.ui.click(f3.x + 1, f3.y);
    expect(s.sent('session.jump')).toEqual([{ type: 'session.jump', key: 'codex-s-web' }]);
    // F3 from the keyboard (the host fires it while the game has the keys).
    s.ui.root.fire(HUB_ACTIONS.jumpAnywhere);
    expect(s.sent('session.jump')).toHaveLength(2);
    const quiet = shell('play-panel', { width: 120, height: 36, services: { sessions: [] } });
    expect(row(quiet)).not.toContain('F3');
    quiet.ui.root.fire(HUB_ACTIONS.jumpAnywhere);
    expect(quiet.sent('session.jump')).toEqual([]);
    expect(quiet.text()).toContain('No session needs you');
    // Narrow: F1 goes first, then the project's name; the title and the other keys stay.
    const narrow = shell('play-hidden', { width: 60, height: 24 });
    expect(narrow.lines()[23]).toMatch(/^ Esc Pause +F2 Sessions +F3 Jump +Cloud Hopper$/);
  });

  it('the row never cuts a key, at any width and with any title', () => {
    for (const width of [60, 64, 70, 80, 100, 120, 200]) {
      for (const story of ['play', 'play-panel', 'play-hidden', 'jumped', 'pause']) {
        const s = shell(story, { width, height: 24 });
        const l = playViewLayout({ width, height: 24 }, story === 'play' ? 'strip' : story === 'play-hidden' ? 'hidden' : 'panel', { width: 40, height: 16 });
        const row = [...s.lines()[l.hints!.y]!].slice(l.hints!.x, l.hints!.x + l.hints!.width).join('');
        const want = story === 'pause' ? /^ Esc Back {3}↑↓ Choose {3}Enter Select/ : story === 'jumped' ? /^ G Resume {3}F2 Sessions/ : /^ Esc Pause {3}F2 Sessions {3}/;
        expect(row, `${story} ${width}`).toMatch(want);
        if (story !== 'pause') expect(row, `${story} ${width}`).toMatch(/F3 Jump/);
        // The project's name gives way to the game's.
        if (l.hints!.width >= 52) expect(row, `${story} ${width}`).toContain('Cloud Hopper');
        s.done();
      }
    }
  });

  it('shows state icons only in the strip', () => {
    const s = shell('play', { width: 120, height: 36 });
    const strip = s.lines().map((l) => [...l].slice(117).join(''));
    expect(strip.join('')).toContain('▲');
    expect(strip.join('')).toContain('◆');
    // No name but the one in the key row.
    for (const project of ['duck-camera', 'infra', 'api-server', 'notes']) expect(s.text()).not.toContain(project);
  });

  it('F2 (a hub-global action the host fires) cycles strip → panel → hidden → strip', () => {
    const s = shell('play', { width: 120, height: 36 });
    expect(s.text()).not.toContain('api-server');
    s.ui.root.fire(HUB_ACTIONS.sidebar);
    expect(s.text()).toContain('api-server');
    s.ui.root.fire(HUB_ACTIONS.sidebar);
    expect(s.text()).not.toContain('api-server');
    expect(s.ui.paint().slots.get(SLOT_GAME)!.width).toBe(120);
    s.ui.root.fire(HUB_ACTIONS.sidebar);
    expect(s.ui.paint().slots.get(SLOT_GAME)!.width).toBe(117);
    expect(s.sent('sidebar.cycle').length).toBe(3);
  });

  it('a click on a session in the panel jumps there; the host pauses the game, the row says so', () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    const at = s.find('infra')!;
    s.ui.click(at.x, at.y);
    expect(s.sent('session.jump')).toEqual([{ type: 'session.jump', key: 'claude-s-infra' }]);
    expect(s.services.gameSlot()).toMatchObject({ status: 'paused', pausedBy: 'session-jump' });
    expect(s.lines()[35]).toMatch(/^ G Resume .*Cloud Hopper paused/);
    s.ui.key('G');
    expect(s.sent('game.resume').length).toBe(1);
    expect(s.lines()[35]).toMatch(/^ Esc Pause .*Cloud Hopper$/);
  });

  it('a click on a strip icon jumps too', () => {
    const s = shell('play', { width: 120, height: 36 });
    const row = s.lines().findIndex((l) => [...l].slice(117).join('').includes('▲'));
    s.ui.click(118, row);
    expect(s.sent('session.jump')).toEqual([{ type: 'session.jump', key: 'codex-s-web' }]);
  });

  // Regression: the strip's icons had no names anywhere, so a user could not tell sessions apart.
  it('hovering a strip icon names its session in the key row, and leaving it brings the title back', () => {
    const s = shell('play', { width: 120, height: 36 });
    const hintRow = (): string => s.lines()[35]!.replace(/F3 Jump to \S+/, '');
    expect(hintRow()).toMatch(/Cloud Hopper$/);
    const row = s.lines().findIndex((l) => [...l].slice(117).join('').includes('◆'));
    s.ui.move(118, row);
    expect(hintRow()).toMatch(/◆ duck-camera done$/);
    // The keys stay where they are.
    expect(hintRow()).toMatch(/^ Esc Pause {3}F2 Sessions/);
    s.ui.move(40, 10);
    expect(hintRow()).not.toContain('duck-camera');
    expect(hintRow()).toMatch(/Cloud Hopper$/);
  });

  it('the sidebar starts as the panel by default, and narrows to the strip only when the game needs the room', () => {
    expect(DEFAULT_SETTINGS.sidebar.default).toBe('panel');
    expect(playViewLayout({ width: 120, height: 36 }, DEFAULT_SETTINGS.sidebar.default).sidebarMode).toBe('panel');
    expect(playViewLayout({ width: 52, height: 24 }, DEFAULT_SETTINGS.sidebar.default).sidebarMode).toBe('strip');
  });

  it('the key row pauses, opens the keys and cycles the sidebar with the mouse', () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    const f1 = s.find('F1 Keys')!;
    s.ui.click(f1.x, f1.y);
    expect(s.overlayOpen).toBe(true);
    s.done();
    const p = shell('play-panel', { width: 120, height: 36 });
    const f2 = p.find('F2 Sessions')!;
    p.ui.click(f2.x + 1, 35);
    expect(p.sent('sidebar.cycle').length).toBe(1);
    const esc = p.find('Esc')!;
    p.ui.click(esc.x, esc.y);
    expect(p.sent('game.pause')).toEqual([{ type: 'game.pause', reason: 'menu' }]);
  });

  it('a section shown from the pause menu keeps the game paused behind the hub, and G returns to it', () => {
    const s = shell('pause', { width: 120, height: 36 });
    s.services.bus.command({ type: 'hub.show', section: 'sessions' });
    expect(s.text()).toContain('Allow `npm test`?');
    expect(s.ui.paint().slots.get(SLOT_GAME)).toBeUndefined();
    s.ui.key('G');
    expect(s.text()).not.toContain('Allow `npm test`?');
    expect(s.ui.paint().slots.get(SLOT_GAME)).toBeDefined();
    expect(s.sent('game.resume').length).toBe(1);
  });

  it('/play from any session (an IPC focus) returns to the same paused game', () => {
    const s = shell('paused-hub', { width: 120, height: 36 });
    expect(s.text()).toContain('Next tab');
    s.services.bus.notify({ type: 'ipc.focus', from: 'claude', session: 's-api' });
    expect(s.text()).not.toContain('Next tab');
    expect(s.text()).toContain('Cloud Hopper paused');
    // Still paused: nothing resumed it.
    expect(s.sent('game.resume')).toEqual([]);
  });

  // Regression (SH-02): closing the sheet resumed a real-time game at once (the bird crashed).
  it('an overlay over a running game pauses it, and closing it leaves the game paused with its pause menu open', () => {
    for (const open of ['palette', 'help'] as const) {
      const s = shell('play-panel', { width: 120, height: 36 });
      s.ui.root.fire(open === 'palette' ? HUB_ACTIONS.palette : HUB_ACTIONS.helpAnywhere);
      s.ui.paint();
      expect(s.sent('game.pause'), open).toEqual([{ type: 'game.pause', reason: 'overlay' }]);
      expect(s.overlayOpen).toBe(true);
      s.ui.key('escape');
      s.ui.paint();
      expect(s.overlayOpen).toBe(false);
      expect(s.sent('game.resume'), open).toEqual([]);
      expect(s.sent('game.pause').at(-1), open).toEqual({ type: 'game.pause', reason: 'menu' });
      expect(s.services.gameSlot(), open).toMatchObject({ status: 'paused', menuOpen: true });
      // The hint row shows the menu's Resume again.
      expect(s.lines()[35], open).toMatch(/Esc +Back/);
      s.done();
    }
    // Opened over the pause menu: closing it leaves the menu as it was (no second pause).
    const p = shell('pause', { width: 120, height: 36 });
    p.ui.root.fire(HUB_ACTIONS.helpAnywhere);
    p.ui.key('escape');
    expect(p.sent('game.pause')).toEqual([]);
    expect(p.sent('game.resume')).toEqual([]);
  });

  // SH-12: under an overlay the play hint row shows the overlay's keys, Esc first.
  it('the play hint row shows the open overlay’s keys', () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    s.ui.root.fire(HUB_ACTIONS.helpAnywhere);
    expect(s.lines()[35]).toMatch(/^ Esc Close {3}Enter Close/);
    expect(s.lines()[35]).not.toContain('Pause');
  });

  // SH-04 / SH-09: over a running game the needs-you alerts fold into one compact row, placed from
  // the resolved play layout: over the sidebar column when the panel shows.
  it('keeps a needs-you toast over the game while playing, as one compact row over the sidebar panel', () => {
    const s = shell('toasts-play', { width: 120, height: 36 });
    const l = playViewLayout({ width: 120, height: 36 }, 'panel', { width: 40, height: 16 });
    const at = s.find('web-app needs you')!;
    expect(at.y).toBe(l.sidebar!.y);
    expect(at.x).toBeGreaterThanOrEqual(l.sidebar!.x);
    // On the free row over the list: every session stays readable.
    expect(s.lines()[l.sidebar!.y + 1]).toMatch(/▲ web-app$/);
    s.services.clock.advance(10_000);
    expect(s.text()).toContain('web-app needs you');
    // More alerts: still one row, with a count.
    s.services.registry.setState('claude-s-infra', 'needs-input');
    s.services.registry.setState('claude-s-api', 'needs-permission');
    const rows = s.lines().filter((x) => x.includes('↗'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/3 sessions need you/);
    // No border box over the viewport: the viewport rows under it are the game's.
    const v = l.viewport;
    for (let y = v.y; y < v.y + v.height; y++) expect([...s.lines()[y]!].slice(v.x, v.x + v.width).join('')).not.toMatch(/[╭╮╰╯]/);
  });

  // At 80×24 the panel is 19 columns: '3 sessions need you' was cut to '3 sessions ne…'.
  it('says the count shorter instead of cutting it when the sidebar panel is narrow (80×24)', () => {
    const s = shell('toasts-play', { width: 80, height: 24 });
    const l = playViewLayout({ width: 80, height: 24 }, 'panel', { width: 32, height: 11 });
    expect(l.sidebarMode).toBe('panel');
    s.services.registry.setState('claude-s-infra', 'needs-input');
    s.services.registry.setState('claude-s-api', 'needs-permission');
    const row = s.lines()[l.sidebar!.y]!;
    expect(row).toContain('3 need you ↗');
    expect(row).not.toContain('…');
    // One row over the sidebar column: no cell of the game viewport is covered.
    expect(s.find('3 need you')!.x).toBeGreaterThanOrEqual(l.sidebar!.x);
    expect(s.lines().filter((x) => x.includes('need you'))).toHaveLength(1);
    // A wide panel keeps the full wording.
    const wide = shell('toasts-play', { width: 120, height: 36 });
    wide.services.registry.setState('claude-s-infra', 'needs-input');
    expect(wide.text()).toContain('2 sessions need you');
  });

  it('places the toast in the viewport corner when the sidebar is the strip or hidden', () => {
    for (const story of ['play', 'play-hidden'] as const) {
      const s = shell(story, { width: 80, height: 24 });
      s.services.registry.setState('claude-s-infra', 'needs-input');
      const l = playViewLayout({ width: 80, height: 24 }, story === 'play' ? 'strip' : 'hidden', { width: 32, height: 11 });
      const at = s.find('infra needs you')!;
      expect(at.y, story).toBe(l.viewport.y);
      expect(at.x + 'infra needs you'.length, story).toBeLessThanOrEqual(l.viewport.x + l.viewport.width);
      s.done();
    }
  });

  it('a click on the compact toast jumps to the most urgent session, a right click dismisses it', () => {
    const s = shell('toasts-play', { width: 120, height: 36 });
    s.services.registry.setState('claude-s-infra', 'needs-input');
    const at = s.find('2 sessions need you')!;
    s.ui.click(at.x, at.y);
    expect(s.sent('session.jump')).toHaveLength(1);
    const r = shell('toasts-play', { width: 120, height: 36 });
    const t = r.find('web-app needs you')!;
    r.ui.click(t.x, t.y, 'right');
    expect(r.text()).not.toContain('web-app needs you');
    expect(r.sent('session.jump')).toEqual([]);
  });

  it('a toast over a running game offers its click, not J (J is the game’s key then)', () => {
    const s = shell('toasts-play', { width: 120, height: 36 });
    const row = s.lines().find((l) => l.includes('web-app needs you'))!;
    expect(row).toContain('↗');
    expect(row).not.toMatch(/ J │/);
    s.services.bus.command({ type: 'game.pause', reason: 'menu' });
    s.ui.paint();
    expect(s.lines().find((l) => l.includes('web-app needs you'))).toMatch(/ J(\s|$)/);
  });

  // Regression (SH-03): with whilePlaying off the held toast was never shown afterwards.
  it('stays quiet while playing when alerts are off for play, and shows the toast once the game pauses', () => {
    const settings = { ...DEFAULT_SETTINGS, sidebar: { default: 'panel' as const }, notifications: { ...DEFAULT_SETTINGS.notifications, whilePlaying: false } };
    const s = shell('toasts-play', { width: 120, height: 36, services: { settings } });
    expect(s.text()).not.toContain('web-app needs you');
    s.services.bus.command({ type: 'game.pause', reason: 'menu' });
    expect(s.text()).toContain('web-app needs you');
  });

  it('leaving the game (quit) goes back to the hub', () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    s.services.bus.command({ type: 'game.quit', save: true });
    expect(s.text()).toContain('Next tab');
  });

  it('while the pause menu is open the hint row offers Esc Back and the menu keys', () => {
    const s = shell('pause', { width: 120, height: 36 });
    expect(s.lines()[35]).toMatch(/^ Esc Back {3}↑↓ Choose {3}Enter Select/);
    const esc = s.find('Esc')!;
    s.ui.click(esc.x, esc.y);
    // The same as the key: from Options it goes back to the menu, not into the game.
    expect(s.sent('game.menu-back').length).toBe(1);
    expect(s.sent('game.resume')).toEqual([]);
  });
});
