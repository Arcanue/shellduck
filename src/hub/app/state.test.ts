import { describe, expect, it } from 'vitest';

import type { GameSlot } from '../contracts/index.js';
import { MAX_TOASTS } from '../contracts/index.js';
import { HOME_ROUTE, initialShellState, screenKey, shellReducer, slotOnScreen, topOverlay, type ShellState } from './state.js';

const engineSlot = (status: 'running' | 'paused' = 'running', gameId = 'cloud-hopper'): GameSlot => ({ status, gameId, runtime: 'engine', startedAt: 0 });
const start = (slot: GameSlot = { status: 'idle' }): ShellState => initialShellState({ sidebar: 'strip', slot });

describe('shellReducer', () => {
  it('starts on Home, or on the play screen when an engine game is in the slot', () => {
    expect(start().view).toBe('hub');
    expect(start().router).toEqual({ route: HOME_ROUTE, back: [] });
    expect(start(engineSlot()).view).toBe('play');
    expect(start({ status: 'running', gameId: 'snake', runtime: 'classic', startedAt: 0 }).view).toBe('hub');
    expect(initialShellState({ section: 'sessions', sidebar: 'panel', slot: { status: 'idle' } }).router.route.section).toBe('sessions');
  });

  it('goes into pages and back out the same way; a section starts over with Home under it', () => {
    let s = shellReducer(start(), { type: 'go', route: { section: 'games', path: ['shelf', 'arcade'] } });
    s = shellReducer(s, { type: 'go', route: { section: 'games', path: ['game', 'snake'] } });
    expect(screenKey(s)).toBe('games/game/snake');
    s = shellReducer(s, { type: 'back' });
    expect(screenKey(s)).toBe('games/shelf/arcade');
    s = shellReducer(s, { type: 'section', section: 'settings' });
    expect(screenKey(s)).toBe('settings');
    s = shellReducer(s, { type: 'back' });
    expect(s.router).toEqual({ route: HOME_ROUTE, back: [] });
    expect(shellReducer(s, { type: 'back' })).toBe(s);
  });

  it('opens on a page of a section with Home under it', () => {
    const s = initialShellState({ section: 'profile', path: ['trophies', 'chess'], sidebar: 'strip', slot: { status: 'idle' } });
    expect(screenKey(s)).toBe('profile/trophies/chess');
    expect(shellReducer(s, { type: 'back' }).router.route).toEqual(HOME_ROUTE);
  });

  it('a page opened over a paused game leads back to it, and leaving the game shows where the player was', () => {
    const page = (s: ShellState): ShellState => shellReducer(shellReducer(s, { type: 'go', route: { section: 'games', path: ['game', 'snake'] } }), { type: 'slot', slot: engineSlot('running', 'snake') });
    const back = (s: ShellState): ShellState => shellReducer(s, { type: 'back' });
    const settings = shellReducer(page(start()), { type: 'section', section: 'settings', fromGame: true });
    expect([settings.view, screenKey(settings)]).toEqual(['hub', 'settings']);
    // Esc, or the key that shows the game: the game's own page is under it again.
    for (const s of [back(settings), shellReducer(settings, { type: 'view', view: 'play' })]) {
      expect(s.view).toBe('play');
      const left = shellReducer(s, { type: 'slot', slot: { status: 'idle', last: 'snake' } });
      expect([left.view, screenKey(left)]).toEqual(['hub', 'games/game/snake']);
      expect(screenKey(back(left))).toBe('games');
    }
    // Another game's Opponent page, opened from the pause menu, is such a page too.
    const rival = shellReducer(page(start()), { type: 'go', route: { section: 'games', path: ['game', 'chess', 'opponent'] }, fromGame: true });
    expect(screenKey(rival)).toBe('games/game/chess/opponent');
    expect(back(rival).view).toBe('play');
    // Playing from there forgets the game that was left.
    const chess = shellReducer(rival, { type: 'slot', slot: engineSlot('running', 'chess') });
    expect(chess.overGame).toBeUndefined();
  });

  it('steps tabs with wrap-around, Trophies between My Duck and Rivals', () => {
    expect(shellReducer(start(), { type: 'step-tab', step: -1 }).router.route.section).toBe('settings');
    expect(shellReducer(start(), { type: 'step-tab', step: 1 }).router.route.section).toBe('sessions');
    const duck = shellReducer(start(), { type: 'section', section: 'profile' });
    const trophies = shellReducer(duck, { type: 'step-tab', step: 1 });
    expect(trophies.router.route).toEqual({ section: 'profile', path: ['trophies'] });
    expect(shellReducer(trophies, { type: 'back' }).router.route).toEqual(HOME_ROUTE);
    expect(shellReducer(trophies, { type: 'step-tab', step: 1 }).router.route.section).toBe('providers');
  });

  it('a section from the play screen shows the hub with the game behind it', () => {
    const s = shellReducer(start(engineSlot('paused')), { type: 'section', section: 'settings' });
    expect(s.view).toBe('hub');
    expect(shellReducer(s, { type: 'view', view: 'play' }).view).toBe('play');
    expect(shellReducer(start(), { type: 'view', view: 'play' }).view).toBe('hub');
  });

  it('follows the game slot: a new engine game goes on screen; ending it returns to the hub', () => {
    let s = shellReducer(start(), { type: 'slot', slot: engineSlot() });
    expect(s.view).toBe('play');
    s = shellReducer(s, { type: 'section', section: 'games' });
    s = shellReducer(s, { type: 'slot', slot: engineSlot('paused') });
    expect(s.view).toBe('hub');
    s = shellReducer(s, { type: 'slot', slot: engineSlot('running', 'snake') });
    expect(s.view).toBe('play');
    s = shellReducer(s, { type: 'slot', slot: { status: 'idle', last: 'snake' } });
    expect(s.view).toBe('hub');
    expect(slotOnScreen(s.slot)).toBe(false);
  });

  it('an empty panel is only the strip, settled when a game comes on screen and never while it runs', () => {
    const at = (alone: boolean): ShellState => shellReducer(initialShellState({ sidebar: 'panel', slot: { status: 'idle' } }), { type: 'slot', slot: engineSlot(), alone });
    expect(at(false).sidebar).toBe('panel');
    let s = at(true);
    expect(s.sidebar).toBe('strip');
    // A session starts: the running game keeps its room, also through a pause in place.
    s = shellReducer(s, { type: 'slot', slot: engineSlot('paused'), alone: false });
    s = shellReducer(s, { type: 'slot', slot: engineSlot(), alone: false });
    expect(s.sidebar).toBe('strip');
    // Out to the hub and back in.
    s = shellReducer(shellReducer(s, { type: 'section', section: 'sessions' }), { type: 'view', view: 'play', alone: false });
    expect(s.sidebar).toBe('panel');
    // F2 goes on from what shows, and what it says holds.
    s = shellReducer(at(true), { type: 'sidebar' });
    expect(s.sidebar).toBe('panel');
    s = shellReducer(shellReducer(s, { type: 'sidebar' }), { type: 'slot', slot: engineSlot('running', 'chess'), alone: false });
    expect(s.sidebar).toBe('hidden');
  });

  it('stacks overlays (one per kind), closes the top or a kind', () => {
    let s = shellReducer(start(), { type: 'open', overlay: { kind: 'help' } });
    s = shellReducer(s, { type: 'open', overlay: { kind: 'palette', query: '' } });
    s = shellReducer(s, { type: 'open', overlay: { kind: 'help' } });
    expect(s.overlays.map((o) => o.kind)).toEqual(['palette', 'help']);
    expect(topOverlay(s)?.kind).toBe('help');
    s = shellReducer(s, { type: 'close' });
    expect(topOverlay(s)?.kind).toBe('palette');
    expect(shellReducer(s, { type: 'close', kind: 'confirm' })).toBe(s);
    expect(shellReducer(s, { type: 'close', kind: 'palette' }).overlays).toEqual([]);
  });

  it('keeps at most three toasts and expires them (needs-you stays while asked)', () => {
    let s = start();
    for (let i = 0; i < 5; i++) s = shellReducer(s, { type: 'toast', toast: { id: `t${i}`, level: i === 4 ? 'needs-you' : 'info', text: `${i}`, createdAt: 0, ttlMs: 1000 } });
    expect(s.toasts.map((t) => t.id)).toEqual(['t2', 't3', 't4']);
    expect(s.toasts.length).toBe(MAX_TOASTS);
    expect(shellReducer(s, { type: 'expire', now: 2000, keepNeedsYou: true }).toasts.map((t) => t.id)).toEqual(['t4']);
    expect(shellReducer(s, { type: 'expire', now: 2000, keepNeedsYou: false }).toasts).toEqual([]);
    expect(shellReducer(s, { type: 'expire', now: 10, keepNeedsYou: false })).toBe(s);
    expect(shellReducer(s, { type: 'dismiss', id: 't3' }).toasts.map((t) => t.id)).toEqual(['t2', 't4']);
  });

  it('cycles the sidebar strip → panel → hidden → strip, or sets it', () => {
    let s = start();
    s = shellReducer(s, { type: 'sidebar' });
    expect(s.sidebar).toBe('panel');
    s = shellReducer(s, { type: 'sidebar' });
    expect(s.sidebar).toBe('hidden');
    s = shellReducer(s, { type: 'sidebar' });
    expect(s.sidebar).toBe('strip');
    expect(shellReducer(s, { type: 'sidebar', pref: 'strip' })).toBe(s);
  });

  it('tracks jumps in flight and their results', () => {
    let s = shellReducer(start(), { type: 'jump-start', key: 'a' });
    expect(shellReducer(s, { type: 'jump-start', key: 'a' })).toBe(s);
    s = shellReducer(s, { type: 'jump-result', key: 'a', result: { ok: true, precision: 'tab', attempts: [] } });
    expect(s.jumping).toEqual([]);
    expect(s.jumps['a']?.precision).toBe('tab');
  });

  it('closing drops every overlay; focus toggles', () => {
    let s = shellReducer(start(), { type: 'open', overlay: { kind: 'help' } });
    s = shellReducer(s, { type: 'closing', reason: 'restart' });
    expect(s.closing).toBe('restart');
    expect(s.overlays).toEqual([]);
    expect(shellReducer(s, { type: 'focus', focused: true })).toBe(s);
    expect(shellReducer(s, { type: 'focus', focused: false }).focused).toBe(false);
  });

  // New game on the page of the game that waits: the old run was gone and the new one never came on screen.
  it('a fresh run of the game that waits comes on screen; its pause and resume do not', () => {
    const run = { status: 'running' as const, gameId: 'snake', runtime: 'engine' as const, startedAt: 1 };
    let s = shellReducer(start(), { type: 'slot', slot: run });
    s = shellReducer(s, { type: 'slot', slot: { ...run, status: 'paused' } });
    s = shellReducer(s, { type: 'view', view: 'hub' });
    expect(shellReducer(s, { type: 'slot', slot: run }).view).toBe('hub');
    expect(shellReducer(s, { type: 'slot', slot: { ...run, startedAt: 9 } }).view).toBe('play');
  });
});
