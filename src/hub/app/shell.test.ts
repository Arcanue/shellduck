import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS, HUB_ACTIONS, SLOT_PREVIEW, type HubSettings } from '../contracts/index.js';
import { ATTRACT_CYCLE_MS } from './attract.js';
import { playViewLayout } from './layout.js';
import { ACHIEVEMENT_MS, ACHIEVEMENT_QUEUED_MS } from './ui/achievement-banner.js';
import { NOBODY_WAITS, jumpToastText, toastPlacement } from './shell.js';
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

const withSettings = (patch: (d: HubSettings) => HubSettings): HubSettings => patch(DEFAULT_SETTINGS);

describe('HubShell: results', () => {
  it('shows a game result as a toast', () => {
    const s = shell('games', { reducedMotion: true });
    s.services.bus.notify({ type: 'game.result', gameId: 'cloud-hopper', summary: 'Cloud Hopper: 14 spires, a new best' });
    expect(s.text()).toContain('14 spires, a new best');
  });

  // Regression (SH-07): every result was a ✓ success toast, a loss included, and it covered the HUD.
  it('a result toast follows the outcome (✓ only for a win) and waits until the game is off screen', () => {
    const cases = [
      { outcome: 'win', summary: 'Tic-Tac-Toe: you won', glyph: '✓' },
      { outcome: 'loss', summary: 'Tic-Tac-Toe: you lost', glyph: '•' },
      { outcome: 'draw', summary: 'Tic-Tac-Toe: a draw', glyph: 'i' },
      { outcome: 'complete', summary: 'Snake: 12', glyph: 'i' },
      { outcome: undefined, summary: 'Chess: you lost', glyph: '•' },
    ] as const;
    for (const c of cases) {
      const s = shell('games', { width: 120, height: 36, reducedMotion: true });
      s.services.bus.notify({ type: 'game.result', gameId: 'tic-tac-toe', summary: c.summary, ...(c.outcome !== undefined ? { outcome: c.outcome } : {}) });
      const row = s.lines().find((l) => l.includes(c.summary))!;
      expect(row, c.summary).toBeDefined();
      expect(row.slice(0, row.indexOf(c.summary)).trimEnd().endsWith(c.glyph), `${c.summary}: ${row}`).toBe(true);
      if (c.glyph !== '✓') expect(row).not.toContain('✓');
      s.done();
    }
    // While the game that drew its own result card is on screen: no toast. Back in the hub: once.
    const p = shell('play', { width: 120, height: 36, reducedMotion: true });
    p.services.bus.notify({ type: 'game.result', gameId: 'cloud-hopper', summary: 'Cloud Hopper: 3', outcome: 'complete' });
    expect(p.text()).not.toContain('Cloud Hopper: 3');
    p.services.bus.command({ type: 'game.quit', save: false });
    expect(p.text()).toContain('Next tab');
    expect(p.text()).toContain('Cloud Hopper: 3');
  });
});

describe('HubShell: overlays', () => {
  it('? opens the keys of the screen it was opened on, and any closing key closes them', () => {
    const s = shell('games');
    s.ui.key('2');
    s.ui.key('?');
    expect(s.text()).toMatch(/Enter +Jump to its window/);
    expect(s.text()).toContain('Everywhere');
    expect(s.overlayOpen).toBe(true);
    for (const close of ['escape', 'enter', '?']) {
      if (!s.overlayOpen) s.ui.key('?');
      s.ui.key(close);
      expect(s.overlayOpen, close).toBe(false);
    }
    // The key that closed it did nothing else.
    expect(s.sent('session.jump')).toEqual([]);
  });

  it('the sheet lists the keys of its own screen only', () => {
    const s = shell('games');
    s.ui.key('?');
    expect(s.text()).not.toContain('Jump to its window');
    s.ui.key('escape');
    s.ui.key('2');
    s.ui.key('?');
    expect(s.text()).toContain('Hide it until something changes');
    // Keys in the case typed (SH-13): `J` is Shift+J, `x` is lower case.
    expect(s.text()).toMatch(/\bJ +Jump to who needs you most/);
    expect(s.text()).not.toContain('Shift+J');
  });

  it('Ctrl+K and / open the palette; typing filters it and Enter runs the first result', () => {
    for (const open of ['ctrl+k', '/']) {
      const s = shell('games');
      s.ui.key(open);
      expect(s.text(), open).toContain('Find a game, a session, a screen');
      s.ui.type('play snake');
      s.ui.key('enter');
      expect(s.sent('game.launch')).toEqual([{ type: 'game.launch', gameId: 'snake' }]);
      expect(s.overlayOpen).toBe(false);
      s.done();
    }
  });

  it('the palette switches themes and screens', () => {
    const s = shell('games');
    s.ui.root.fire(HUB_ACTIONS.palette);
    s.ui.type('theme game boy');
    s.ui.key('enter');
    expect(s.sent('settings.update')).toEqual([{ type: 'settings.update', patch: { theme: 'gameboy' } }]);
    s.ui.key('ctrl+k');
    s.ui.type('sessions');
    s.ui.key('enter');
    expect(s.text()).toContain('Allow `npm test`?');
  });

  it('puts toasts in the top-right corner below the header, and a click on a session toast jumps', () => {
    const s = shell('toasts', { width: 120, height: 36, reducedMotion: true });
    const toast = s.lines().findIndex((l, y) => y > 0 && l.includes('web-app needs you'));
    expect(toast).toBeGreaterThan(0);
    const x = s.lines()[toast]!.indexOf('web-app needs you');
    expect(x).toBeGreaterThan(60);
    s.ui.click(x, toast);
    expect(s.sent('session.jump')).toEqual([{ type: 'session.jump', key: 'codex-s-web' }]);
  });

  // Regression (pverify pkg-shell-1): a toast that came while a dialog was open painted over it.
  it('a toast never paints over a dialog; one that came after it waits and then has its full time', async () => {
    const s = shell('games', { width: 80, height: 24, reducedMotion: true });
    s.ui.key('2');
    s.ui.key('f1');
    const sheet = s.lines();
    const top = sheet.findIndex((l) => l.includes('Keys '));
    const at = s.find('Hide it')!;
    s.services.bus.notify({ type: 'toast', toast: { id: 't1', level: 'info', text: 'Saved to Continue', createdAt: s.services.now(), ttlMs: 4000 } });
    // Every word of the sheet is still there.
    const words = (lines: readonly string[]): string[] => lines.slice(top).map((l) => l.replace(/[▀▄]/g, ' ').trimEnd());
    expect(words(s.lines())).toEqual(words(sheet));
    expect(s.find('Hide it')).toEqual(at);
    // It waits under the sheet: long after its own 4 s it is still there when the sheet closes.
    s.services.clock.advance(10_000);
    await new Promise((r) => setTimeout(r, 300));
    s.ui.key('esc');
    expect(s.text()).toContain('Saved to Continue');
    s.services.clock.advance(4100);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.text()).not.toContain('Saved to Continue');
  });

  it('paints a dialog opened later over a toast that was up first', () => {
    const s = shell('games', { width: 80, height: 24, reducedMotion: true, services: { sessions: [] } });
    s.ui.key('f3');
    expect(s.text()).toContain(NOBODY_WAITS);
    s.ui.key('ctrl+k');
    const field = s.find('Find a game, a session, a screen')!;
    expect(field).toBeDefined();
    s.ui.key('esc');
    expect(s.text()).toContain(NOBODY_WAITS);
  });

  it('expires toasts after 4 s', async () => {
    const s = shell('games', { reducedMotion: true });
    s.services.bus.notify({ type: 'toast', toast: { id: 't1', level: 'info', text: 'Saved to Continue', createdAt: s.services.now(), ttlMs: 4000 } });
    expect(s.text()).toContain('Saved to Continue');
    s.services.clock.advance(4100);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.text()).not.toContain('Saved to Continue');
  });

  it('achievements show one after the other, in the hub and over a game, and never take a key', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      for (const story of ['games', 'play'] as const) {
        const s = shell(story, { width: 120, height: 36, reducedMotion: true });
        const won = (id: string): void => s.services.bus.notify({ type: 'achievement.unlocked', gameTitle: 'Snake', achievement: { key: `snake/${id}`, id, gameId: 'snake', title: `Won ${id}`, description: 'Do it', medal: 'gold', hidden: false, unlockedAt: 0 } });
        won('one');
        won('two');
        // The same one twice is one.
        won('two');
        expect(s.text(), story).toContain('Won one');
        expect(s.text()).not.toContain('Won two');
        vi.advanceTimersByTime(ACHIEVEMENT_QUEUED_MS + 20);
        expect(s.text()).toContain('Won two');
        expect(s.text()).not.toContain('Won one');
        vi.advanceTimersByTime(ACHIEVEMENT_MS + 20);
        expect(s.text()).not.toContain('Won two');
        expect(s.overlayOpen).toBe(false);
        s.done();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('an achievement over a game stays in the corner of its viewport, and off the middle', () => {
    for (const [width, height] of [[60, 20], [80, 24], [120, 36], [160, 48], [200, 60]] as const) {
      for (const story of ['play', 'play-panel', 'play-hidden'] as const) {
        const s = shell(story, { width, height });
        const before = s.lines();
        s.services.bus.notify({ type: 'achievement.unlocked', gameTitle: 'Cloud Hopper', achievement: { key: 'a/b', id: 'b', gameId: 'a', title: 'A rather long name for an achievement', description: 'Do it', medal: 'silver', hidden: false, unlockedAt: 0 } });
        const after = s.lines();
        const pref = story === 'play' ? 'strip' : story === 'play-panel' ? 'panel' : 'hidden';
        const { viewport: v } = playViewLayout({ width, height }, pref, { width: 32, height: 11 });
        const changed = after.flatMap((row, y) => [...row.padEnd(width)].flatMap((c, x) => (c !== ([...before[y]!][x] ?? ' ') ? [{ x, y }] : [])));
        expect(changed.length, `${story} ${width}`).toBeGreaterThan(10);
        for (const { x, y } of changed) {
          const middle = x >= v.x + v.width * 0.3 && x < v.x + v.width * 0.5 && y >= v.y + v.height * 0.3;
          expect(middle || y > v.y + v.height * 0.3, `${story} ${width}×${height} at ${x},${y}`).toBe(false);
        }
        s.done();
      }
    }
  });

  it('with alerts off while playing, an achievement waits for the end of the game', () => {
    const settings = withSettings((d) => ({ ...d, notifications: { ...d.notifications, whilePlaying: false } }));
    const s = shell('play', { width: 120, height: 36, reducedMotion: true, services: { settings } });
    s.services.bus.notify({ type: 'achievement.unlocked', gameTitle: 'Snake', achievement: { key: 'a/b', id: 'b', gameId: 'a', title: 'Won one', description: 'Do it', medal: 'gold', hidden: false, unlockedAt: 0 } });
    expect(s.text()).not.toContain('Won one');
    s.services.bus.command({ type: 'game.quit', save: true });
    expect(s.text()).toContain('Won one');
  });
});


describe('HubShell: hints and legends', () => {
  // Regression (SH-13 leftover): the help said Esc goes back at a section root, where it asks to quit.
  it('the sheet offers Esc Back only where there is somewhere to go back to', () => {
    const s = shell('games', { width: 120, height: 36, reducedMotion: true });
    s.ui.key('f1');
    expect(s.text()).not.toMatch(/Esc +Back/);
    expect(s.text()).toMatch(/q +Quit Ducky Games/);
    s.ui.key('esc');
    s.ui.key('6');
    s.ui.key('f1');
    expect(s.text()).toMatch(/Esc +Back/);
  });

  // Regression (SH-12): under an overlay the play row still showed the screen's keys.
  it('over a game the key row shows the open dialog’s keys, Esc first', () => {
    for (const [width, height] of [[80, 24], [120, 36]] as const) {
      const row = (r: RenderedShell): string => r.lines()[height - 1]!;
      const help = shell('play-panel', { width, height });
      help.ui.key('f1');
      expect(row(help), `help ${width}`).toMatch(/^ Esc Close +(↑↓ Scroll +)?Enter Close/);
      const palette = shell('play-panel', { width, height });
      palette.ui.root.fire(HUB_ACTIONS.palette);
      expect(row(palette), `palette ${width}`).toMatch(/^ Esc Close +Enter Run +↑↓ Choose/);
      const quit = shell('jumped', { width, height });
      quit.ui.key('ctrl+c');
      expect(row(quit), `quit ${width}`).toMatch(/^ Esc Stay +Enter \w+ +Tab Other button/);
      for (const r of [help, palette, quit]) r.done();
    }
  });

  it('a click on the Esc of an open sheet closes it', () => {
    const s = shell('games', { width: 120, height: 36 });
    s.ui.key('2');
    s.ui.key('?');
    s.services.clock.advance(300);
    // The first one is the sheet's own; nothing may stand after it on its row.
    const y = s.lines().findIndex((l) => /[▀▄ ]Esc([▀▄ ]|$)/.test(l));
    const x = s.lines()[y]!.indexOf('Esc');
    s.ui.click(x, y);
    expect(s.overlayOpen).toBe(false);
  });
});

describe('HubShell: toasts (SH-03, SH-04, SH-09)', () => {
  // Regression (SH-03): a needs-you toast raised while a classic game owned the terminal expired unseen.
  it('holds alerts while a classic game owns the terminal and shows them once it exits, if they still apply', () => {
    const s = shell('games', { width: 120, height: 36, reducedMotion: true, services: { sessions: [{ agent: 'codex', id: 's-x', state: 'working', ago: 5, cwd: '/w/web-app' }] } });
    s.services.bus.command({ type: 'game.launch', gameId: 'block-drop' });
    expect(s.services.gameSlot()).toMatchObject({ status: 'running', runtime: 'classic' });
    s.services.registry.setState('codex-s-x', 'needs-permission', { waitingFor: 'Allow?' });
    expect(s.text()).not.toContain('needs you: Allow?');
    // Long after the toast's own life: still shown once the game is over.
    s.services.clock.advance(60_000);
    s.services.bus.command({ type: 'game.quit', save: false });
    expect(s.text()).toContain('web-app needs you: Allow?');
  });

  it('drops a held alert the session no longer applies to', () => {
    const s = shell('games', { width: 120, height: 36 });
    s.services.bus.command({ type: 'game.launch', gameId: 'block-drop' });
    s.services.registry.setState('claude-s-infra', 'needs-input');
    s.services.registry.setState('claude-s-infra', 'working');
    s.services.bus.command({ type: 'game.quit', save: false });
    expect(s.text()).not.toContain('infra needs you');
  });

  it('coalesces needs-you alerts that arrive together in the hub into one toast with a count', () => {
    const s = shell('games', { width: 120, height: 36, reducedMotion: true });
    s.services.registry.setStates([
      ['claude-s-infra', 'needs-input'],
      ['claude-s-api', 'needs-permission'],
    ]);
    expect(s.text()).toContain('2 sessions need you');
  });

  it('places toasts over a game from the resolved layout, not from the preference', () => {
    // A game that needs most of an 80-column window: the panel preference resolves to the strip.
    const min = { width: 70, height: 16 };
    const l = playViewLayout({ width: 80, height: 24 }, 'panel', min);
    expect(l.sidebarMode).toBe('strip');
    const at = toastPlacement({ sidebar: 'panel' }, { width: 80, height: 24 }, 2, true, min);
    expect(at.top).toBe(l.viewport.y);
    expect(at.right).toBe(80 - (l.viewport.x + l.viewport.width) + 1);
    expect(at.width).toBeLessThanOrEqual(l.viewport.width - 4);
    // The panel: in the sidebar column. The one-row toast on its heading row; boxes grow up from the
    // row above its footer (the list is at the top).
    const p = playViewLayout({ width: 120, height: 36 }, 'panel');
    expect(toastPlacement({ sidebar: 'panel' }, { width: 120, height: 36 }, 3, true)).toEqual({ top: p.sidebar!.y, bottom: 36 - (p.sidebar!.y + p.sidebar!.height) + 1, right: 120 - (p.sidebar!.x + p.sidebar!.width), width: p.sidebar!.width });
    expect(toastPlacement({ sidebar: 'panel' }, { width: 120, height: 36 }, 3, false)).toEqual({ top: 4, right: 0 });
    // The Sessions section lists the most urgent sessions first: the column stays off its first rows.
    expect(toastPlacement({ sidebar: 'panel', section: 'sessions' }, { width: 120, height: 36 }, 3, false, undefined, 3)).toEqual({ bottom: 3, right: 0 });
  });

  // CR-17: after a jump from the play sidebar the ten-second directions toast lay over the whole
  // session list (7 rows at 120×40, 12 at 80×24), so the next session that needed the player was
  // hidden; and it was still there once the player had resumed.
  const DIRECTIONS = '"Fix login" (Claude) is in Ghostty. Switch with ⌘Tab, then ⌘` between its windows.';
  for (const size of [{ width: 120, height: 40 }, { width: 80, height: 24 }] as const) {
    it(`a jump from the play sidebar leaves the session list in view (${size.width}×${size.height})`, () => {
      const s = shell('pause', size);
      const l = playViewLayout(size, 'panel');
      expect(l.sidebarMode).toBe('panel');
      const column = (lines: readonly string[]): string[] => lines.map((line) => [...line].slice(l.sidebar!.x, l.sidebar!.x + l.sidebar!.width).join(''));
      const before = column(s.lines());
      // The rows that name sessions (two per session: its name and what it waits for).
      const listRows = before.map((row, y) => (/infra|web-app|api|notes/.test(row) ? y : -1)).filter((y) => y >= 0);
      expect(listRows.length).toBeGreaterThanOrEqual(2);
      s.services.registry.jumpResult = () => ({ ok: true, precision: 'app', attempts: [], directions: DIRECTIONS, notified: true });
      s.services.bus.command({ type: 'session.jump', key: 'codex-s-web' });
      const after = column(s.lines());
      const toastRows = after.map((row, y) => (row !== before[y] ? y : -1)).filter((y) => y >= 0);
      // The toast is up, in the sidebar column, and says where the session is.
      expect(toastRows.length).toBeGreaterThan(0);
      expect(after.join('\n')).toContain('Ghostty');
      expect(before.join('\n')).not.toContain('Ghostty');
      // Every row of the session list is as it was; the toast sits below the list, above the footer.
      for (const y of listRows.slice(0, 4)) expect(after[y], `sidebar row ${y}`).toBe(before[y]);
      expect(Math.min(...toastRows)).toBeGreaterThan(Math.max(...listRows.slice(0, 4)));
      expect(Math.max(...toastRows)).toBeLessThan(l.sidebar!.y + l.sidebar!.height - 1);
      // In the narrow panel of a small window the text is the short one: a handful of rows, not a
      // dozen; a wider panel has the room for how to switch windows by hand.
      if (size.width === 80) {
        expect(toastRows.length).toBeLessThanOrEqual(8);
        expect(after.join('\n')).not.toContain('Switch');
      } else expect(after.join('\n')).toContain('Switch');
    });
  }

  it('words a jump for the column it shows in: whole in a wide one, the first sentence in a narrow one', () => {
    expect(jumpToastText(DIRECTIONS, 'Claude', undefined)).toBe(`${DIRECTIONS} Claude posted a notification in its tab.`);
    expect(jumpToastText(DIRECTIONS, 'Claude', 46)).toBe(`${DIRECTIONS} Claude posted a notification in its tab.`);
    expect(jumpToastText(DIRECTIONS, 'Claude', 22)).toBe('"Fix login" (Claude) is in Ghostty. Notified in its tab.');
    expect(jumpToastText(DIRECTIONS, undefined, 22)).toBe('"Fix login" (Claude) is in Ghostty.');
    expect(jumpToastText(undefined, 'Codex', 22)).toBe('Notified in its tab.');
    expect(jumpToastText(undefined, undefined, 22)).toBe('');
    // Directions without a full stop stay whole.
    expect(jumpToastText('It is in Terminal', undefined, 22)).toBe('It is in Terminal');
  });

  it('the jump toast runs out under the open pause menu, and goes at once when the player resumes', async () => {
    // Its ten seconds pass with the pause menu open: nothing holds the timer.
    const s = shell('pause', { width: 120, height: 40 });
    s.services.registry.jumpResult = () => ({ ok: true, precision: 'app', attempts: [], directions: DIRECTIONS });
    s.services.bus.command({ type: 'session.jump', key: 'codex-s-web' });
    expect(s.text()).toContain('Ghostty');
    expect(s.services.gameSlot()).toMatchObject({ status: 'paused', menuOpen: true });
    s.services.clock.advance(10_100);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.services.gameSlot()).toMatchObject({ status: 'paused', menuOpen: true });
    expect(s.text()).not.toContain('Ghostty');

    // Back in the game after two seconds: the directions are done with.
    const r = shell('pause', { width: 120, height: 40 });
    r.services.registry.jumpResult = () => ({ ok: true, precision: 'app', attempts: [], directions: DIRECTIONS });
    r.services.bus.command({ type: 'session.jump', key: 'codex-s-web' });
    expect(r.text()).toContain('Ghostty');
    r.services.clock.advance(2_000);
    r.services.bus.command({ type: 'game.resume' });
    r.ui.paint();
    expect(r.services.gameSlot()).toMatchObject({ status: 'running' });
    expect(r.text()).not.toContain('Ghostty');
    // An error toast about a jump is not dropped by a resume: it says something still to fix.
    const e = shell('pause', { width: 120, height: 40 });
    e.services.registry.jumpResult = () => ({ ok: false, precision: 'none', attempts: [], directions: 'Unreachable.' });
    e.services.bus.command({ type: 'session.jump', key: 'codex-s-web' });
    e.services.bus.command({ type: 'game.resume' });
    e.ui.paint();
    expect(e.text()).toContain('Unreachable.');
  });

  it('on the Sessions section a jump’s directions stay off the first rows of the list (80×24)', () => {
    const s = shell('sessions', { width: 80, height: 24, reducedMotion: true });
    const before = s.lines();
    s.services.registry.jumpResult = () => ({ ok: true, precision: 'app', attempts: [], directions: DIRECTIONS, notified: true });
    s.services.bus.command({ type: 'session.jump', key: 'codex-s-web' });
    const after = s.lines();
    expect(s.text()).toContain('is in Ghostty');
    // The window is wide enough for the whole text here.
    expect(s.text()).toContain('Switch with');
    const changed = after.map((row, y) => (row !== before[y] ? y : -1)).filter((y) => y >= 0);
    expect(changed.length).toBeGreaterThan(0);
    // The bar, the title and the first sessions read as before; the toast is at the bottom.
    const firstSession = before.findIndex((row, y) => y > 0 && /web-app/.test(row));
    expect(firstSession).toBeGreaterThan(0);
    expect(Math.min(...changed)).toBeGreaterThan(firstSession + 3);
    // The hint bar under it is free.
    expect(after[23]).toBe(before[23]);
  });
});

describe('HubShell: the attract reel (SH-05, DEC-19)', () => {
  afterEach(() => void vi.useRealTimers());
  const after = 5_000;
  /** Advances the timers, then lets React commit what they changed (the real scheduler does at once). */
  const tick = (ms: number): void => {
    vi.advanceTimersByTime(ms);
    for (const s of open) s.ui.paint();
  };
  const reel = (extra: Partial<HubSettings> = {}): RenderedShell => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const settings = withSettings((d) => ({ ...d, preview: { ...d.preview, attractAfterMs: after }, ...extra }));
    return shell('games', { width: 120, height: 36, services: { settings } });
  };

  it('ends when a session needs the player, and says so', () => {
    const s = reel();
    tick(after);
    expect(s.text()).toContain('Press Enter to play');
    s.services.bus.notify({ type: 'toast', toast: { id: 'alert:claude-s-infra', level: 'needs-you', text: 'infra needs you: Allow rm?', sessionKey: 'claude-s-infra', createdAt: s.services.now(), ttlMs: 8_000 } });
    tick(0);
    expect(s.text()).not.toContain('Press Enter to play');
    expect(s.text()).toMatch(/needs you/);
  });

  // A launch held back from outside (`/play chess`) opened its page under the demo, where Enter plays the demo's game.
  it('ends when the hub has a page to show', () => {
    for (const show of [(s: RenderedShell) => s.services.bus.notify({ type: 'game.opponent', gameId: 'chess' }), (s: RenderedShell) => s.services.bus.command({ type: 'hub.show', section: 'games' })]) {
      const s = reel();
      tick(after);
      expect(s.text()).toContain('Press Enter to play');
      show(s);
      tick(0);
      expect(s.text()).not.toContain('Press Enter to play');
    }
  });

  it('starts after attractAfterMs without input on Games, full window, with its one line and nothing else', () => {
    const s = reel();
    tick(after - 1);
    expect(s.text()).not.toContain('Press Enter to play');
    // Input restarts the wait.
    s.ui.key('down');
    tick(after - 1);
    expect(s.text()).not.toContain('Press Enter to play');
    tick(1);
    const text = s.text();
    expect(text).toContain('Press Enter to play');
    // The title is drawn: beside the demo the line is the only text.
    const slot = s.ui.paint().slots.get(SLOT_PREVIEW)!;
    const outside = s.lines().map((l, y) => [...l].map((c, x) => (/[▀▄█▌▐]/.test(c) || (y >= slot.y && y < slot.y + slot.height && x >= slot.x && x < slot.x + slot.width) ? ' ' : c)).join('').trim());
    expect(outside.filter((l) => l !== '')).toEqual(['Press Enter to play']);
    // The demo is large, whole and in the middle.
    expect(slot.width * slot.height).toBeGreaterThan((120 * 36) / 4);
    expect(Math.abs(slot.x - (120 - slot.x - slot.width))).toBeLessThanOrEqual(1);
    expect(s.sent('preview.set').at(-1)).toMatchObject({ rect: slot });
  });

  it('cycles demos every ATTRACT_CYCLE_MS; ← and → step; Enter plays the one on screen', () => {
    const s = reel();
    tick(after);
    const first = s.sent('preview.set').at(-1)!.gameId;
    tick(ATTRACT_CYCLE_MS);
    const second = s.sent('preview.set').filter((c) => c.gameId !== undefined).at(-1)!.gameId;
    expect(second).not.toBe(first);
    s.ui.key('left');
    expect(s.sent('preview.set').filter((c) => c.gameId !== undefined).at(-1)!.gameId).toBe(first);
    s.ui.key('enter');
    expect(s.sent('game.launch')).toEqual([{ type: 'game.launch', gameId: first }]);
  });

  it('f goes to the page of the game on screen', () => {
    const s = reel();
    tick(after);
    tick(ATTRACT_CYCLE_MS);
    const id = s.sent('preview.set').filter((c) => c.gameId !== undefined).at(-1)!.gameId!;
    s.ui.key('f');
    expect(s.text()).not.toContain('Press Enter to play');
    // Its page: Enter plays it.
    expect(s.sent('preview.set').at(-1)!.gameId).toBe(id);
    s.ui.key('enter');
    s.services.clock.advance(1_000);
    s.ui.paint();
    s.services.clock.advance(1_000);
    s.ui.paint();
    expect(s.sent('game.launch')).toEqual([{ type: 'game.launch', gameId: id }]);
  });

  it('any other key or a click exits without acting (the key is swallowed)', () => {
    const s = reel();
    tick(after);
    s.ui.key('2');
    expect(s.text()).not.toContain('Press Enter to play');
    expect(s.text()).toContain('Next tab');
    expect(s.text()).not.toContain('Allow `npm test`?');
    tick(after);
    expect(s.text()).toContain('Press Enter to play');
    s.ui.click(10, 10);
    expect(s.text()).not.toContain('Press Enter to play');
    expect(s.sent('game.launch')).toEqual([]);
    tick(after);
    s.ui.root.fire(HUB_ACTIONS.palette);
    expect(s.text()).not.toContain('Press Enter to play');
    expect(s.overlayOpen).toBe(false);
  });

  it('never starts with 0, an overlay open, the window unfocused, reduce motion, a game, or on another section', () => {
    const zero = reel({ preview: { ...DEFAULT_SETTINGS.preview, attractAfterMs: 0 } });
    tick(3_600_000);
    expect(zero.text()).not.toContain('Press Enter to play');
    const overlay = reel();
    overlay.ui.key('?');
    tick(after * 3);
    expect(overlay.text()).not.toContain('Press Enter to play');
    const blurred = reel();
    blurred.services.bus.notify({ type: 'focus', focused: false });
    blurred.ui.paint();
    tick(after * 3);
    expect(blurred.text()).not.toContain('Press Enter to play');
    const other = reel();
    other.ui.key('2');
    tick(after * 3);
    expect(other.text()).not.toContain('Press Enter to play');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const settings = withSettings((d) => ({ ...d, preview: { ...d.preview, attractAfterMs: after } }));
    const still = shell('games', { width: 120, height: 36, reducedMotion: true, services: { settings } });
    tick(after * 3);
    expect(still.text()).not.toContain('Press Enter to play');
    const paused = shell('paused-hub', { width: 120, height: 36, services: { settings } });
    tick(after * 3);
    expect(paused.text()).not.toContain('Press Enter to play');
  });
});

describe('HubShell: glyph tier 0 is ASCII only (SH-19)', () => {
  // Regression: '·', '—' and '…' reached a tier-0 terminal from chrome, details and session rows.
  it('paints only printable ASCII on every screen at tier 0', () => {
    const screens: [string, (s: RenderedShell) => void][] = [
      ['games', () => undefined],
      ['sessions', (s) => s.ui.key('2')],
      ['settings', (s) => s.ui.key('7')],
      ['profile', (s) => s.ui.key('4')],
      ['multiplayer', (s) => s.ui.key('3')],
      ['providers', (s) => s.ui.key('6')],
      ['help', (s) => s.ui.key('?')],
      ['palette', (s) => s.ui.key('ctrl+k')],
    ];
    for (const [w, hh] of [[80, 24], [120, 36], [160, 48]] as const) {
      for (const [name, go] of screens) {
        const s = shell('games', { width: w, height: hh, tier: 0 });
        go(s);
        const lines = s.lines();
        for (let y = 0; y < lines.length; y++) {
          const bad = [...lines[y]!].filter((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) > 0x7e);
          expect(bad, `${name} ${w}×${hh} row ${y}: ${lines[y]}`).toEqual([]);
        }
        s.done();
      }
      for (const story of ['play', 'play-panel', 'play-hidden', 'pause', 'jumped', 'toasts', 'toasts-play', 'paused-hub', 'confirm', 'level-up', 'achievement', 'achievement-play'] as const) {
        const s = shell(story, { width: w, height: hh, tier: 0, reducedMotion: true });
        for (const line of s.lines()) expect([...line].filter((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) > 0x7e), `${story} ${w}×${hh}: ${line}`).toEqual([]);
        s.done();
      }
    }
  });
});
