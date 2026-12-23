/**
 * The shell's pure helpers: alerts, the command palette ids, keymaps
 * (never Alt on macOS).
 */

import { describe, expect, it } from 'vitest';

import type { Keymap } from '../../engine/contracts/index.js';
import { Mod } from '../../engine/contracts/index.js';
import { DEFAULT_SETTINGS, HUB_GLOBAL_KEYMAP, HUB_TABS, type HubSettings, type SessionView } from '../contracts/index.js';
import { HUB_GAMES } from '../../games/catalog.js';
import { DUCK_THEME } from '../../tui/index.js';
import { alertToasts, LOUD_TTL_MS, shownStates, staleAlerts } from './alerts.js';
import { chainFor, GAME_KEYMAP, PICKER_KEYMAP, PLAY_KEYMAP, SESSIONS_KEYMAP, SETTINGS_KEYMAP, SHELL_KEYMAP, SHELL_KEYMAP_PAUSED } from './keymaps.js';
import { paletteCommands, paletteLayout, parsePaletteId, searchPalette } from './palette.js';
import { SHELL_KEYMAPS } from './shell.js';
import { fakeRegistry } from './testing/fakes.js';

const DEMO_SESSIONS = fakeRegistry({ now: () => 1_000_000 }).list();

const view = (key: string, shown: SessionView['shown'], extra: Partial<SessionView['record']> = {}, seen = false): SessionView =>
  ({ key, shown, seen, hidden: false, record: { v: 1, agent: key.startsWith('codex') ? 'codex' : 'claude', id: key, seq: 1, state: shown, since: 0, cwd: `/w/${key}`, env: {}, source: 'hook', ...extra } }) as SessionView;

const withN = (n: Partial<HubSettings['notifications']>): HubSettings => ({ ...DEFAULT_SETTINGS, notifications: { ...DEFAULT_SETTINGS.notifications, ...n } });

describe('alertToasts', () => {
  const views = [view('a', 'needs-permission', { waitingFor: 'Allow Bash?' }), view('b', 'error'), view('c', 'done', { title: 'Ship it' })];
  const previous = new Map<string, SessionView['shown']>([['c', 'working']]);

  it('toasts needs-you, error and newly done sessions by level, one id per session', () => {
    const out = alertToasts({ alerts: ['a', 'b'], views, previous, settings: withN({ needsYou: 'toast', error: 'loud', done: 'toast' }), now: 5 });
    expect(out.map((t) => [t.id, t.level, t.text])).toEqual([
      ['alert:a', 'needs-you', 'a needs you: Allow Bash?'],
      ['alert:b', 'error', 'b stopped with an error'],
      ['alert:c', 'success', 'c is done: Ship it'],
    ]);
    expect(out[1]!.ttlMs).toBe(LOUD_TTL_MS);
    expect(out[0]!.sessionKey).toBe('a');
  });

  // Regression (SH-03): whilePlaying=false used to drop the toast for good; now it is raised and
  // held (alerts.test.ts covers holdToasts / releasable).
  it('stays quiet for off and badge; whilePlaying does not drop alerts (the shell holds them)', () => {
    expect(alertToasts({ alerts: ['a', 'b'], views, previous, settings: withN({ needsYou: 'badge', error: 'off', done: 'badge' }), now: 0 })).toEqual([]);
    expect(alertToasts({ alerts: ['a'], views, previous, settings: withN({ whilePlaying: false }), now: 0 }).length).toBe(1);
  });

  it('does not toast a done session already done before, or seen', () => {
    const settings = withN({ done: 'toast' });
    expect(alertToasts({ alerts: [], views, previous: shownStates(views), settings, now: 0 })).toEqual([]);
    expect(alertToasts({ alerts: [], views: [view('c', 'done', {}, true)], previous, settings, now: 0 })).toEqual([]);
  });

  it('drops alert toasts whose session was answered elsewhere', () => {
    const toasts = alertToasts({ alerts: ['a', 'b'], views, previous, settings: withN({ needsYou: 'toast', error: 'toast' }), now: 0 });
    expect(staleAlerts(toasts, views)).toEqual([]);
    expect(staleAlerts(toasts, [view('a', 'working'), view('b', 'error')])).toEqual(['alert:a']);
    expect(staleAlerts(toasts, [])).toEqual(['alert:a', 'alert:b']);
  });
});

describe('the command palette', () => {
  it('offers games, sections, sessions, themes and the hub; game commands only with a game', () => {
    const cmds = paletteCommands({ games: HUB_GAMES, sessions: DEMO_SESSIONS, themes: [DUCK_THEME], slot: { status: 'idle' } });
    const ids = cmds.map((c) => c.id);
    expect(ids).toContain('play:snake');
    expect(ids).toContain('section:rivals');
    expect(ids).toContain('session:urgent');
    expect(ids).toContain('session:codex-s-web');
    expect(ids).toContain('theme:duck');
    expect(ids.filter((i) => i.startsWith('game:'))).toEqual([]);
    const playing = paletteCommands({ games: [], sessions: [], themes: [], slot: { status: 'paused', gameId: 'cloud-hopper', runtime: 'engine', startedAt: 0, pausedBy: 'menu' }, gameTitle: 'Cloud Hopper' });
    expect(playing.slice(0, 3).map((c) => c.label)).toEqual(['Resume Cloud Hopper', 'Exit Cloud Hopper', 'Exit Cloud Hopper without saving']);
    expect(playing.map((c) => c.id)).not.toContain('session:urgent');
  });

  it('offers Mute or Unmute only where the hub has sound', () => {
    const base = { games: [], sessions: [], themes: [], slot: { status: 'idle' } as const };
    expect(paletteCommands(base).map((c) => c.id)).not.toContain('shell:mute');
    expect(paletteCommands({ ...base, sound: 'on' }).find((c) => c.id === 'shell:mute')?.label).toBe('Mute sound');
    expect(paletteCommands({ ...base, sound: 'muted' }).find((c) => c.id === 'shell:mute')?.label).toBe('Unmute sound');
    expect(parsePaletteId('shell:mute')).toEqual({ kind: 'shell', what: 'mute' });
  });

  it('shows who waits first, then the games; every result has an icon, a name and a kind', () => {
    const cmds = paletteCommands({ games: HUB_GAMES, sessions: DEMO_SESSIONS, themes: [DUCK_THEME], slot: { status: 'idle' }, sound: 'on' });
    expect(cmds[0]).toMatchObject({ label: 'web-app', kind: 'Session' });
    expect(cmds[1]!.kind).toBe('Game');
    for (const c of cmds) {
      expect(['Game', 'Session', 'Screen', 'Theme', 'Hub']).toContain(c.kind);
      expect(c.label.trim(), c.id).not.toBe('');
      expect(c.icon.g0, c.id).toMatch(/^[\x20-\x7e]+$/);
    }
    // The screens are called what the tabs call them; the shop, a page of My Duck, can be asked for too.
    expect(cmds.filter((c) => c.kind === 'Screen').map((c) => c.label)).toEqual([...HUB_TABS.map((t) => t.label), 'Duck shop']);
    expect(parsePaletteId('page:shop')).toEqual({ kind: 'shop' });
    expect(parsePaletteId('page:nowhere')).toBeUndefined();
  });

  it('finds by the letters of a name first, then by hidden words, and nothing by chance', () => {
    const cmds = paletteCommands({ games: HUB_GAMES, sessions: DEMO_SESSIONS, themes: [DUCK_THEME], slot: { status: 'idle' }, sound: 'on' });
    const found = (q: string): string[] => searchPalette(cmds, q).map((h) => h.item.id);
    expect(found('')).toHaveLength(cmds.length);
    expect(found('snake')[0]).toBe('play:snake');
    expect(found('play snake')[0]).toBe('play:snake');
    expect(found('trophies')[0]).toBe('section:trophies');
    expect(found('achievements')).toContain('section:trophies');
    expect(found('codex')).toContain('session:codex-s-web');
    expect(found('mute')[0]).toBe('shell:mute');
    expect(found('zzzz')).toEqual([]);
    // The letters that matched are marked in the name.
    expect(searchPalette(cmds, 'snake')[0]!.match.positions).toEqual([0, 1, 2, 3, 4]);
  });

  it('fits every window, and its top stays while the results shrink', () => {
    for (const size of [{ width: 60, height: 20 }, { width: 80, height: 24 }, { width: 120, height: 36 }, { width: 200, height: 60 }]) {
      for (const pictures of [true, false]) {
        const full = paletteLayout(size, pictures, 60);
        expect(full.width).toBeLessThanOrEqual(size.width - 2);
        expect(full.top + full.height).toBeLessThan(size.height);
        for (const hits of [0, 1, 3]) {
          const l = paletteLayout(size, pictures, hits);
          expect(l.top).toBe(full.top);
          expect(l.rows).toBeLessThanOrEqual(full.rows);
          expect(l.rows).toBeGreaterThan(0);
        }
      }
    }
  });

  it('parses every id it makes, and rejects unknown ones', () => {
    const cmds = paletteCommands({ games: HUB_GAMES, sessions: DEMO_SESSIONS, themes: [DUCK_THEME], slot: { status: 'paused', gameId: 'x', runtime: 'engine', startedAt: 0, pausedBy: 'menu' } });
    for (const c of cmds) expect(parsePaletteId(c.id), c.id).toBeDefined();
    expect(parsePaletteId('session:urgent')).toEqual({ kind: 'urgent' });
    expect(parsePaletteId('section:trophies')).toEqual({ kind: 'section', tab: 'trophies' });
    expect(parsePaletteId('section:nope')).toBeUndefined();
    expect(parsePaletteId('game:explode')).toBeUndefined();
    expect(parsePaletteId('nonsense')).toBeUndefined();
    expect(parsePaletteId('what:ever')).toBeUndefined();
  });
});

describe('keymaps', () => {
  const ALL: readonly Keymap[] = [SHELL_KEYMAP, SHELL_KEYMAP_PAUSED, PICKER_KEYMAP, GAME_KEYMAP, SESSIONS_KEYMAP, PLAY_KEYMAP, SETTINGS_KEYMAP, HUB_GLOBAL_KEYMAP, ...SHELL_KEYMAPS];
  it('never binds Alt (Option types characters on macOS)', () => {
    for (const map of ALL) {
      for (const b of map.bindings) {
        for (const c of b.chords) {
          if ('mods' in c && c.mods !== undefined) expect(c.mods & Mod.Alt, `${map.context} ${b.action}`).toBe(0);
        }
      }
    }
  });

  it('binds every declared action and declares every bound action', () => {
    for (const map of ALL) {
      const declared = new Set(map.actions.map((a) => a.id));
      for (const b of map.bindings) expect(declared.has(b.action), `${map.context}: ${b.action}`).toBe(true);
    }
  });

  it('builds the help chain innermost first, through the parents, down to global', () => {
    const chain = chainFor(PICKER_KEYMAP).map((m) => m.context);
    expect(chain[0]).toBe(PICKER_KEYMAP.context);
    expect(chain).toContain('shell');
    expect(chain).toContain('global');
    expect(new Set(chain).size).toBe(chain.length);
    expect(chainFor(undefined, true).find((m) => m.context === 'shell')).toBe(SHELL_KEYMAP_PAUSED);
  });
});
