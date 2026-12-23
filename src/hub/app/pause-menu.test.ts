import { describe, expect, it } from 'vitest';

import type { Color, GameMeta, InputEvent, KeyEvent, MouseInputEvent, ThemeTokens } from '../../engine/contracts/index.js';
import { Mod } from '../../engine/contracts/index.js';
import { createGlyphMeasure, createSurface } from '../../engine/render/index.js';
import { findHubGame } from '../../games/catalog.js';
import { createHubBus, HUB_TABS, type HubCommand } from '../contracts/index.js';
import { BUILTIN_THEMES, contrastRatio, DUCK, TEXT_CONTRAST } from '../../tui/index.js';
import { createHubPauseOverlay, PAUSE_ROWS, pauseLayout, pauseRows, type PauseMenuSession, type PauseMenuStatus } from './pause-menu.js';
import { POP_MS } from './ui/card.js';

const entry = findHubGame('cloud-hopper')!;
const meta: GameMeta = entry.runtime.kind === 'engine' ? entry.runtime.meta : (undefined as never);

interface Setup {
  readonly tier?: 0 | 1;
  readonly theme?: ThemeTokens;
  readonly reducedMotion?: boolean;
}

function setup(status: PauseMenuStatus = {}, size = { width: 80, height: 24 }, options: Setup = {}) {
  const bus = createHubBus();
  const sent: HubCommand[] = [];
  const hubActions: string[] = [];
  bus.onCommand((c) => sent.push(c));
  const overlay = createHubPauseOverlay(bus, { status: () => status, onHubAction: (a) => hubActions.push(a) });
  const surface = createSurface({ size, caps: { glyphTier: options.tier ?? 1, pixelModes: ['cell'], colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
  let timeMs = 0;
  /** Draws a frame `ms` after the last one; pictures read as blanks. */
  const draw = (ms = 0): string[] => {
    timeMs += ms;
    surface.fill({ x: 0, y: 0, ...size }, { fg: 0x01808080 as Color, bg: 0x01202020 as Color }, 'x');
    overlay.draw(surface, { timeMs, theme: options.theme ?? DUCK, reducedMotion: options.reducedMotion ?? false, meta });
    return surface.toText().replace(/[▀▄█]/g, ' ').split('\n');
  };
  /** The colour under each cell of a row of the menu, for finding the lit one. */
  const under = (x: number, y: number): number => surface.cellAt(x, y)!.bg;
  return { overlay, sent, draw, surface, hubActions, under };
}

const key = (k: string, mods = 0, action: KeyEvent['action'] = 'press'): KeyEvent => ({ type: 'key', action, key: k, code: k, mods, source: 'legacy', time: 0 });
const mouse = (action: MouseInputEvent['action'], x: number, y: number, extra: Partial<MouseInputEvent> = {}): InputEvent => ({ type: 'mouse', action, button: 'left', x, y, dx: 0, dy: 0, mods: 0, time: 0, ...extra });

const session = (project: string, state: PauseMenuSession['state']): PauseMenuSession => ({ key: `claude-${project}`, project, state });
const BUSY: PauseMenuStatus = { sessions: [session('web-app', 'needs-permission'), session('api', 'working'), session('docs', 'idle')], lastGame: 'Snake', playedMs: 102_000, muted: false };
const ids = (s: ReturnType<typeof setup>): string[] => s.overlay.rows.map((r) => r.id);
const text = (s: ReturnType<typeof setup>): string => s.draw().join('\n');

describe('the hub pause menu', () => {
  // The old menu held too many things, and its exit was not in sight (DECISIONS.md UI-11).
  it('is five rows, the last of them the way out', () => {
    const s = setup(BUSY);
    expect(ids(s)).toEqual(['resume', 'restart', 'sessions', 'options', 'exit']);
    const all = text(s);
    expect(all).toMatch(/PAUSED · Cloud Hopper +1:42/);
    expect(all).toMatch(/Resume +Esc/);
    expect(all).toMatch(/Restart +R/);
    // Whoever needs you, by name, without opening anything.
    expect(all).toMatch(/Sessions +▲ web-app needs you +›/);
    expect(all).toMatch(/Options +›/);
    expect(all).toMatch(/Exit game +Q/);
    expect(all).not.toMatch(/Snake|Keys|Settings|docs/);
    expect(text(setup({ ...BUSY, muted: true }))).toMatch(/muted · 1:42/);
  });

  it('says how the sessions stand in a few words, or nothing', () => {
    const note = (...states: PauseMenuSession['state'][]): string | undefined => pauseRows('menu', { sessions: states.map((st, i) => session(`p${i}`, st)) }).find((r) => r.label === 'Sessions')!.note;
    expect(note('needs-input', 'needs-permission', 'working')).toBe('2 need you');
    expect(note('working', 'working', 'idle')).toBe('2 working');
    expect(note('idle')).toBeUndefined();
    expect(note()).toBeUndefined();
  });

  it('Sessions lists who is there: Enter jumps, the last row shows them all', () => {
    const s = setup(BUSY);
    s.overlay.input(key('down'));
    s.overlay.input(key('down'));
    expect(s.overlay.input(key('enter'))).toBeUndefined();
    expect(s.sent).toEqual([]);
    const page = text(s);
    expect(page).toMatch(/‹ Sessions/);
    expect(page).toMatch(/▲ web-app +needs you +J/);
    expect(page).toMatch(/api +working/);
    expect(page).toMatch(/All sessions +›/);
    s.overlay.input(key('down'));
    s.overlay.input(key('enter'));
    expect(s.sent).toEqual([{ type: 'session.jump', key: 'claude-api' }]);
    s.overlay.input(key('up'));
    s.overlay.input(key('up'));
    s.overlay.input(key('enter'));
    expect(s.sent.at(-1)).toEqual({ type: 'hub.show', section: 'sessions' });
  });

  // Whoever needs you goes first, so the rows change places while the page is open.
  it('Enter, → and a click go to the session that was lit, wherever its row is by now', () => {
    const live = { sessions: [session('api', 'working'), session('docs', 'idle')] };
    const open = (): ReturnType<typeof setup> => {
      live.sessions = [session('api', 'working'), session('docs', 'idle')];
      const s = setup(live);
      for (const k of ['down', 'down', 'enter']) s.overlay.input(key(k));
      s.draw(500);
      return s;
    };
    const swap = (): void => void (live.sessions = [session('docs', 'needs-permission'), session('api', 'working')]);

    const a = open();
    swap();
    a.overlay.input(key('enter'));
    expect(a.sent).toEqual([{ type: 'session.jump', key: 'claude-api' }]);
    // Drawn again, the light is on it still; Up is the one that came before it.
    expect(a.overlay.rows[a.overlay.selected]!.id).toBe('session:claude-api');
    a.overlay.input(key('up'));
    a.overlay.input(key('enter'));
    expect(a.sent.at(-1)).toEqual({ type: 'session.jump', key: 'claude-docs' });

    // A click goes to what is under the pointer on the screen, not to what would be there now.
    const b = open();
    const y = b.draw().findIndex((l) => l.includes('docs'));
    swap();
    b.overlay.input(mouse('click', 40, y));
    expect(b.sent).toEqual([{ type: 'session.jump', key: 'claude-docs' }]);

    // It has left: nobody else is jumped to in its place.
    const c = open();
    live.sessions = [session('docs', 'idle')];
    c.overlay.input(key('enter'));
    expect(c.sent).toEqual([]);
  });

  it('a long list ends in All sessions with their number; with nobody there Sessions leads to the tab', () => {
    const many = Array.from({ length: 12 }, (_, i) => session(`p${i}`, 'working'));
    const rows = pauseRows('sessions', { sessions: many });
    expect(rows).toHaveLength(PAUSE_ROWS);
    expect(rows.at(-1)).toMatchObject({ id: 'all-sessions', note: '12' });
    const none = setup({});
    expect(none.overlay.rows[2]).toMatchObject({ label: 'Sessions', command: { type: 'hub.show', section: 'sessions' } });
    expect(none.overlay.rows[2]!.key).toBeUndefined();
  });

  it('a session that ends while the list is open leaves it, and the light stays on a row', () => {
    const status = { sessions: [session('a', 'working'), session('b', 'working')] };
    const bus = createHubBus();
    const overlay = createHubPauseOverlay(bus, { status: () => status });
    const surface = createSurface({ size: { width: 80, height: 24 }, caps: { glyphTier: 1, pixelModes: ['cell'], colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
    for (const k of ['down', 'down', 'enter', 'down', 'down']) overlay.input(key(k));
    expect(overlay.selected).toBe(2);
    status.sessions = [];
    overlay.draw(surface, { timeMs: 0, theme: DUCK, reducedMotion: true, meta });
    expect(overlay.selected).toBe(0);
    expect(surface.toText()).toContain('All sessions');
  });

  it('Options has the sound, the keys, the settings and the last game', () => {
    const s = setup(BUSY);
    for (const k of ['down', 'down', 'down', 'right']) s.overlay.input(key(k));
    const page = text(s);
    expect(page).toMatch(/‹ Options/);
    expect(page).toMatch(/Sound +on +M/);
    expect(page).toMatch(/Keys +\?/);
    expect(page).toMatch(/Settings +,/);
    expect(page).toMatch(/Play Snake +Tab/);
    // The sound changes in place.
    s.overlay.input(key('enter'));
    expect(s.hubActions).toEqual(['hub.mute']);
    expect(s.overlay.page).toBe('options');
    expect(pauseRows('options', {}).map((r) => r.id)).toEqual(['help', 'settings']);
  });

  it('Esc, left, Backspace and a click on the title go back to the row that led there; on the first page back does nothing', () => {
    const s = setup(BUSY);
    expect(s.overlay.back()).toBe(false);
    const ways: (() => void)[] = [() => void s.overlay.back(), () => void s.overlay.input(key('left')), () => void s.overlay.input(key('backspace')), () => {
      const lines = s.draw();
      const y = lines.findIndex((l) => l.includes('‹ Options'));
      s.overlay.input(mouse('click', lines[y]!.indexOf('Options'), y));
    }];
    for (const way of ways) {
      s.overlay.onOpen?.();
      for (const k of ['down', 'down', 'down', 'enter', 'down']) s.overlay.input(key(k));
      expect(s.overlay.page).toBe('options');
      way();
      expect(s.overlay.page).toBe('menu');
      expect(s.overlay.rows[s.overlay.selected]!.id).toBe('options');
    }
    // It opens on Resume again, on the first page.
    for (const k of ['enter']) s.overlay.input(key(k));
    s.overlay.onOpen?.();
    expect([s.overlay.page, s.overlay.selected]).toEqual(['menu', 0]);
    expect(s.sent).toEqual([]);
  });

  it('Exit game keeps the place, by Enter and by Q', () => {
    const s = setup(BUSY);
    s.overlay.input(key('up'));
    expect(s.overlay.rows[s.overlay.selected]!.id).toBe('exit');
    expect(s.overlay.input(key('enter'))).toBeUndefined();
    expect(s.overlay.input(key('q'))).toBeUndefined();
    expect(s.sent).toEqual([{ type: 'game.quit', save: true }, { type: 'game.quit', save: true }]);
  });

  it('in a match with a friend: no restart and no other game, how long the friend waits, and giving up asks once', () => {
    const s = setup({ ...BUSY, match: { leftMs: 84_000 } });
    expect(ids(s)).toEqual(['resume', 'sessions', 'options', 'give-up']);
    const all = text(s);
    expect(all).toMatch(/PAUSED · Cloud Hopper +1:24/);
    expect(all).toMatch(/Give up +Q/);
    for (const k of ['r', 'tab']) s.overlay.input(key(k));
    expect(s.sent).toEqual([]);
    expect(s.overlay.input(key('q'))).toBeUndefined();
    expect(s.sent).toEqual([]);
    expect(text(s)).toMatch(/Give up this match\?/);
    // Enter there keeps playing; Q again is the answer.
    expect(s.overlay.input(key('enter'))).toBe('resume');
    expect(s.overlay.input(key('q'))).toBeUndefined();
    expect(s.sent).toEqual([{ type: 'game.resume' }, { type: 'game.quit', save: false }]);
  });

  it('the letters work on every page', () => {
    for (const steps of [[], ['down', 'down', 'enter'], ['down', 'down', 'down', 'enter']]) {
      const s = setup(BUSY);
      for (const k of steps) s.overlay.input(key(k));
      expect(s.overlay.input(key('j', Mod.Shift))).toBeUndefined();
      expect(s.overlay.input(key('tab'))).toBeUndefined();
      expect(s.overlay.input(key('r'))).toBe('restart');
      expect(s.overlay.input(key('q'))).toBeUndefined();
      expect(s.overlay.input(key(','))).toBeUndefined();
      expect(s.overlay.input({ ...key('/', Mod.Shift), text: '?', shifted: '?' } as KeyEvent)).toBeUndefined();
      expect(s.overlay.input(key('f1'))).toBeUndefined();
      expect(s.sent).toEqual([
        { type: 'session.jump-urgent' },
        { type: 'game.switch-last' },
        { type: 'game.restart' },
        { type: 'game.quit', save: true },
        { type: 'hub.show', section: 'settings' },
        { type: 'hub.help' },
        { type: 'hub.help' },
      ]);
    }
    // Nobody needs you, no last game: their keys do nothing.
    const quiet = setup({});
    quiet.overlay.input(key('j', Mod.Shift));
    quiet.overlay.input(key('tab'));
    expect(quiet.sent).toEqual([]);
  });

  it('ignores key repeats for picks, Ctrl/Super chords and releases', () => {
    const { overlay, sent } = setup(BUSY);
    expect(overlay.input(key('q', 0, 'repeat'))).toBeUndefined();
    expect(overlay.input(key('q', Mod.Ctrl))).toBeUndefined();
    expect(overlay.input(key('q', 0, 'release'))).toBeUndefined();
    expect(sent).toEqual([]);
    // j and k still move (without Shift).
    overlay.input(key('j'));
    expect(overlay.selected).toBe(1);
    overlay.input(key('k'));
    expect(overlay.selected).toBe(0);
  });

  it('hover selects, a click picks, the wheel moves', () => {
    const { overlay, sent, draw } = setup(BUSY);
    const lines = draw();
    const row = lines.findIndex((l) => l.includes('Restart'));
    const x = lines[row]!.indexOf('Restart');
    overlay.input(mouse('move', x, row));
    expect(overlay.rows[overlay.selected]!.id).toBe('restart');
    expect(overlay.input(mouse('click', x, row))).toBe('restart');
    expect(sent).toEqual([{ type: 'game.restart' }]);
    overlay.input(mouse('wheel', x, row, { wheel: 'down' }));
    expect(overlay.rows[overlay.selected]!.id).toBe('sessions');
    // A click outside the rows does nothing.
    expect(overlay.input(mouse('click', 0, 0))).toBeUndefined();
    expect(overlay.page).toBe('menu');
  });

  it('Resume answers the engine and tells the host', () => {
    const { overlay, sent } = setup();
    expect(overlay.input(key('enter'))).toBe('resume');
    expect(sent).toEqual([{ type: 'game.resume' }]);
  });

  it('ends a name that does not fit with an ellipsis, and keeps every key', () => {
    const long: PauseMenuStatus = { sessions: [session('a-very-long-project-name-that-goes-on-and-on-for-ever', 'needs-permission')], lastGame: 'A Game With A Title Longer Than Anybody Would Give It', playedMs: 3_600_000 };
    const s = setup(long);
    // The news itself is never cut: without the name when that does not fit.
    expect(text(s)).toMatch(/Sessions +▲ needs you +›/u);
    expect(text(s)).toContain('60:00');
    for (const k of ['down', 'down', 'enter']) s.overlay.input(key(k));
    expect(text(s)).toMatch(/▲ a-very-long[^\n]*… +needs you +J/u);
    s.overlay.back();
    for (const k of ['down', 'enter']) s.overlay.input(key(k));
    expect(text(s)).toMatch(/Play A Game With[^\n]*… +Tab/u);
  });

  // Regression (PK-09): only 2 worked; 1 Games and the rest did nothing in the pause menu.
  it('the digits show the tabs and keep the game paused', () => {
    const { overlay, sent } = setup(BUSY);
    for (const [i, tab] of HUB_TABS.entries()) {
      expect(overlay.input(key(String(i + 1))), tab.id).toBeUndefined();
      expect(sent.at(-1)).toEqual({ type: 'hub.show', section: tab.route.section, ...(tab.id === 'trophies' ? { path: ['trophies'] } : {}) });
    }
    // Never on a repeat, and nothing past the last tab.
    overlay.input(key('1', 0, 'repeat'));
    overlay.input(key('8'));
    expect(sent).toHaveLength(HUB_TABS.length);
  });

  // Regression (PK-09): Ctrl+K did nothing while the menu was open.
  it('Ctrl+K asks the host for the command palette', () => {
    const { overlay, sent, hubActions } = setup(BUSY);
    expect(overlay.input(key('k', Mod.Ctrl))).toBeUndefined();
    expect(hubActions).toEqual(['hub.palette']);
    expect(sent).toEqual([]);
    // Plain k still moves.
    overlay.input(key('k'));
    expect(hubActions).toHaveLength(1);
  });

  it('packs its rows in a low view, and falls back to one line in a tiny one', () => {
    const rowOf = (lines: readonly string[], what: string): number => lines.findIndex((l) => l.includes(what));
    const airy = setup(BUSY).draw();
    expect(rowOf(airy, 'Options') - rowOf(airy, 'Sessions')).toBe(2);
    const low = setup(BUSY, { width: 60, height: 12 }).draw();
    expect(rowOf(low, 'Options') - rowOf(low, 'Sessions')).toBe(1);
    for (const row of pauseRows('menu', BUSY)) expect(low.join('\n')).toContain(row.label);
    const tiny = setup(BUSY, { width: 40, height: 6 });
    expect(text(tiny)).toContain('Paused · Esc resume · Q exit');
    // Every key still works there.
    tiny.overlay.input(key('q'));
    expect(tiny.sent).toEqual([{ type: 'game.quit', save: true }]);
  });

  it('the card stands still from page to page', () => {
    for (const status of [BUSY, { ...BUSY, match: {} }]) {
      const s = setup(status);
      s.draw();
      const first = s.overlay.boxRect?.();
      const steps = s.overlay.rows.flatMap((r, i) => (r.opens !== undefined ? [i] : []));
      expect(steps.length).toBeGreaterThan(1);
      for (const i of steps) {
        s.overlay.onOpen?.();
        for (let n = 0; n < i; n++) s.overlay.input(key('down'));
        s.overlay.input(key('enter'));
        expect(s.overlay.page).not.toBe('menu');
        s.draw();
        expect(s.overlay.boxRect?.()).toEqual(first);
      }
    }
  });

  it('stays inside its view, whatever its size', () => {
    for (let w = 1; w <= 200; w += 7) {
      for (let hh = 1; hh <= 60; hh += 3) {
        const l = pauseLayout(w, hh, PAUSE_ROWS);
        if (l === undefined) continue;
        expect(l.box.x >= 0 && l.box.y >= 0 && l.box.x + l.box.width <= w && l.box.y + l.box.height <= hh, `${w}×${hh}`).toBe(true);
        expect(l.top + (PAUSE_ROWS - 1) * l.pitch, `${w}×${hh}`).toBeLessThan(l.box.y + l.box.height - 1);
      }
    }
    for (const [w, hh] of [[1, 1], [16, 3], [24, 8], [24, 9], [40, 12], [47, 13]] as const)
      for (const steps of [[], ['down', 'down', 'enter'], ['down', 'down', 'down', 'enter']]) {
        const s = setup(BUSY, { width: w, height: hh });
        for (const k of steps) s.overlay.input(key(k));
        expect(() => s.draw()).not.toThrow();
      }
  });

  // Motion: the card pops in and the lit row glides, and neither ever holds back a key.
  it('pops in within 160 ms, asks for frames only while something moves, and takes keys from the first one', () => {
    expect(POP_MS).toBeLessThanOrEqual(160);
    const { overlay, sent, draw } = setup(BUSY);
    overlay.onOpen?.();
    draw();
    expect(overlay.animating?.()).toBe(true);
    // The words are in place from the first frame.
    expect(draw().join('\n')).toMatch(/Resume +Esc/);
    overlay.input(key('down'));
    expect(overlay.input(key('enter'))).toBe('restart');
    expect(sent).toEqual([{ type: 'game.restart' }]);
    draw(POP_MS + 200);
    draw(POP_MS + 200);
    expect(overlay.animating?.()).toBe(false);
    overlay.input(key('down'));
    draw(16);
    expect(overlay.animating?.()).toBe(true);
    draw(300);
    expect(overlay.animating?.()).toBe(false);
  });

  it('the lit row glides to the chosen one; under reduced motion it is there at once', () => {
    const lit = (s: ReturnType<typeof setup>, lines: readonly string[]): string => lines.filter((l, y) => / (Esc|R|›|Q) *x*$/.test(l) && s.under(l.search(/[^x ]/), y) === DUCK.accent.primary).join();
    const a = setup(BUSY);
    a.overlay.onOpen?.();
    a.draw();
    expect(lit(a, a.draw(400))).toContain('Resume');
    a.overlay.input(key('down'));
    expect(lit(a, a.draw(10))).toContain('Resume');
    expect(lit(a, a.draw(300))).toContain('Restart');
    const r = setup(BUSY, undefined, { reducedMotion: true });
    r.overlay.onOpen?.();
    r.draw();
    expect(r.overlay.animating?.()).toBe(false);
    r.overlay.input(key('down'));
    expect(lit(r, r.draw(1))).toContain('Restart');
    expect(r.overlay.animating?.()).toBe(false);
  });

  it('reads in every theme, lit or not (4.5:1)', () => {
    for (const theme of BUILTIN_THEMES)
      for (const steps of [[], ['down'], ['up'], ['down', 'down', 'enter'], ['down', 'down', 'down', 'enter']]) {
        const s = setup(BUSY, undefined, { theme: theme.tokens, reducedMotion: true });
        for (const k of steps) s.overlay.input(key(k));
        s.draw().forEach((l, y) => {
          [...l].forEach((ch, x) => {
            if (ch === 'x' || ch === ' ' || !/[\p{L}\p{N}]/u.test(ch) || x < 17 || x > 62) return;
            const c = s.surface.cellAt(x, y)!;
            expect(contrastRatio(c.fg as Color, c.bg as Color) ?? 0, `${theme.id} ${steps.join(' ')}: "${ch}" at ${x},${y}`).toBeGreaterThanOrEqual(TEXT_CONTRAST - 1);
          });
        });
      }
  });

  it('without pictures the chosen row has a mark, and everything is ASCII', () => {
    const s = setup(BUSY, undefined, { tier: 0 });
    expect(text(s)).toMatch(/> Resume/);
    for (const k of ['down', 'down', 'enter']) s.overlay.input(key(k));
    const lines = s.draw();
    expect(lines.join('\n')).toMatch(/< Sessions/);
    expect(lines.join('\n')).toMatch(/> \S web-app +needs you/);
    for (const l of lines) expect(l).toMatch(/^[\x20-\x7e]*$/);
  });
});
