/**
 * The toast policy (alerts.ts, state.ts): toasts nobody could see are held and shown once the
 * player is back (SH-03), results follow their outcome and wait for the game's own card (SH-07),
 * and the toast layer folds needs-you alerts (SH-04).
 */

import { describe, expect, it } from 'vitest';

import type { GameSlot, SessionView, Toast } from '../contracts/index.js';
import { DEFAULT_SETTINGS, MAX_TOASTS } from '../contracts/index.js';
import { alertToasts, holdToasts, needsYouCountText, releasable, resultLevel, resultOutcome, shownStates, toastItems } from './alerts.js';
import { initialShellState, shellReducer, type ShellState } from './state.js';

const view = (key: string, shown: SessionView['shown'], seen = false): SessionView =>
  ({ key, shown, seen, hidden: false, record: { v: 1, agent: 'claude', id: key, seq: 1, state: shown, since: 0, cwd: `/w/${key}`, env: {}, source: 'hook' } }) as SessionView;
const classic: GameSlot = { status: 'running', gameId: 'block-drop', runtime: 'classic', startedAt: 0 } as GameSlot;
const engine: GameSlot = { status: 'running', gameId: 'snake', runtime: 'engine', startedAt: 0 } as GameSlot;
const pausedEngine: GameSlot = { status: 'paused', gameId: 'snake', runtime: 'engine', startedAt: 0, pausedBy: 'menu', menuOpen: true } as GameSlot;
const toast = (id: string, level: Toast['level'], createdAt = 0, sessionKey?: string, text = id): Toast => ({ id, level, text, createdAt, ttlMs: 4_000, ...(sessionKey !== undefined ? { sessionKey } : {}) });

describe('holdToasts', () => {
  it('holds while a classic game owns the terminal, whatever whilePlaying says', () => {
    for (const whilePlaying of [true, false]) {
      expect(holdToasts({ slot: classic, view: 'hub', whilePlaying })).toBe(true);
      expect(holdToasts({ slot: classic, view: 'play', whilePlaying })).toBe(true);
    }
  });

  it('holds while an engine game runs on screen only when whilePlaying is off', () => {
    expect(holdToasts({ slot: engine, view: 'play', whilePlaying: true })).toBe(false);
    expect(holdToasts({ slot: engine, view: 'play', whilePlaying: false })).toBe(true);
    // Paused, or behind the hub: the player can see the toast.
    expect(holdToasts({ slot: pausedEngine, view: 'play', whilePlaying: false })).toBe(false);
    expect(holdToasts({ slot: engine, view: 'hub', whilePlaying: false })).toBe(false);
    expect(holdToasts({ slot: { status: 'idle' }, view: 'hub', whilePlaying: false })).toBe(false);
  });
});

describe('releasable', () => {
  it('releases a held alert only while its session is still in that state, with a fresh createdAt', () => {
    const held = [toast('alert:a', 'needs-you', 1, 'a'), toast('alert:b', 'needs-you', 1, 'b'), toast('alert:c', 'error', 1, 'c'), toast('alert:d', 'success', 1, 'd'), toast('note', 'info', 1)];
    const views = [view('a', 'needs-input'), view('b', 'working'), view('c', 'error'), view('d', 'done', true)];
    const out = releasable(held, views, 99_000);
    expect(out.map((t) => t.id)).toEqual(['alert:a', 'alert:c', 'note']);
    expect(out.every((t) => t.createdAt === 99_000)).toBe(true);
    // A session that went away: its alert goes too.
    expect(releasable([toast('alert:z', 'needs-you', 1, 'z')], [], 5)).toEqual([]);
  });
});

describe('the shell reducer holds and releases', () => {
  const start = (slot: GameSlot): ShellState => initialShellState({ section: 'games', sidebar: 'panel', slot });

  // Regression (SH-03): during a classic game the toast was shown into a terminal nobody saw.
  it('holds a raised toast during a classic game, one per id, and pushes it on release', () => {
    let s = start(classic);
    s = shellReducer(s, { type: 'raise', toast: toast('alert:a', 'needs-you', 1, 'a'), whilePlaying: true });
    s = shellReducer(s, { type: 'raise', toast: toast('alert:a', 'needs-you', 2, 'a'), whilePlaying: true });
    expect(s.toasts).toEqual([]);
    expect(s.held.map((t) => [t.id, t.createdAt])).toEqual([['alert:a', 2]]);
    s = shellReducer(s, { type: 'slot', slot: { status: 'idle' } });
    s = shellReducer(s, { type: 'release', toasts: releasable(s.held, [view('a', 'needs-permission')], 50_000) });
    expect(s.held).toEqual([]);
    expect(s.toasts.map((t) => [t.id, t.createdAt])).toEqual([['alert:a', 50_000]]);
  });

  // Regression (SH-03): with whilePlaying off the alert was dropped for good.
  it('holds while an engine game runs with whilePlaying off, and shows it in the hub', () => {
    let s = shellReducer(start(engine), { type: 'view', view: 'play' });
    s = shellReducer(s, { type: 'raise', toast: toast('alert:a', 'needs-you', 1, 'a'), whilePlaying: false });
    expect(s.toasts).toEqual([]);
    expect(s.held).toHaveLength(1);
    s = shellReducer(s, { type: 'raise', toast: toast('alert:b', 'needs-you', 1, 'b'), whilePlaying: true });
    expect(s.toasts.map((t) => t.id)).toEqual(['alert:b']);
  });

  it('a dismissed (stale) alert leaves the held queue too', () => {
    let s = start(classic);
    s = shellReducer(s, { type: 'raise', toast: toast('alert:a', 'needs-you', 1, 'a'), whilePlaying: true });
    s = shellReducer(s, { type: 'dismiss', id: 'alert:a' });
    expect(s.held).toEqual([]);
  });

  // Regression (SH-07): the result toast covered the game's own result card.
  it('keeps a result back while that engine game is on screen, and releases it with a fresh time', () => {
    let s = shellReducer(start(engine), { type: 'view', view: 'play' });
    s = shellReducer(s, { type: 'result', toast: toast('result:snake', 'info', 1), gameId: 'snake', whilePlaying: true });
    expect(s.toasts).toEqual([]);
    expect(s.results).toHaveLength(1);
    // Another game's result (a classic one that just ended) shows at once.
    s = shellReducer(s, { type: 'result', toast: toast('result:chess', 'neutral', 1), gameId: 'chess', whilePlaying: true });
    expect(s.toasts.map((t) => t.id)).toEqual(['result:chess']);
    s = shellReducer(s, { type: 'slot', slot: { status: 'idle' } });
    s = shellReducer(s, { type: 'release-results', now: 77 });
    expect(s.results).toEqual([]);
    expect(s.toasts.find((t) => t.id === 'result:snake')?.createdAt).toBe(77);
  });

  // Only the last round of a visit was told: what the others earned was never seen.
  it('tells several rounds of one visit as one result, with what they paid together', () => {
    let s = shellReducer(start(engine), { type: 'view', view: 'play' });
    const round = (xp: number, coins: number): void => void (s = shellReducer(s, { type: 'result', toast: { ...toast('result:snake', 'info', 1), text: `Snake: 9 · +${xp} XP` }, gameId: 'snake', whilePlaying: true, earned: { title: 'Snake', xp, coins } }));
    const told = (): string | undefined => shellReducer(shellReducer(s, { type: 'slot', slot: { status: 'idle' } }), { type: 'release-results', now: 77 }).toasts.find((t) => t.id === 'result:snake')?.text;
    round(40, 13);
    expect(told()).toBe('Snake: 9 · +40 XP');
    round(0, 0);
    round(12, 4);
    expect(told()).toBe('Snake: 3 rounds · +52 XP · +17 coins');
  });
});

describe('alertToasts', () => {
  it('raises needs-you alerts even with whilePlaying off (the shell decides whether to hold)', () => {
    const views = [view('a', 'needs-permission')];
    const settings = { ...DEFAULT_SETTINGS, notifications: { ...DEFAULT_SETTINGS.notifications, whilePlaying: false } };
    expect(alertToasts({ alerts: ['a'], views, previous: shownStates([]), settings, now: 3 }).map((t) => t.id)).toEqual(['alert:a']);
  });
});

describe('result outcomes (DEC-23)', () => {
  it('reads the outcome from the notice, else from the host’s summary', () => {
    expect(resultOutcome({ summary: 'x', outcome: 'win' })).toBe('win');
    expect(resultOutcome({ summary: 'Tic-Tac-Toe: you won · 1' })).toBe('win');
    expect(resultOutcome({ summary: 'Tic-Tac-Toe: you lost' })).toBe('loss');
    expect(resultOutcome({ summary: 'Four in a Row: a draw' })).toBe('draw');
    expect(resultOutcome({ summary: 'Snake: 12' })).toBe('complete');
    expect(resultOutcome({ summary: 'Chess: abandoned' })).toBe('abandoned');
  });

  it('✓ (success) only for a win; a loss is neutral; a draw, a run over or abandoned is info', () => {
    expect(resultLevel('win')).toBe('success');
    expect(resultLevel('loss')).toBe('neutral');
    expect(resultLevel('draw')).toBe('info');
    expect(resultLevel('complete')).toBe('info');
    expect(resultLevel('abandoned')).toBe('info');
  });
});

describe('toastItems', () => {
  // SH-04: over a game every needs-you alert is one compact row with a count.
  it('folds every needs-you toast into one compact item over a game, first, with all their sessions', () => {
    const toasts = [toast('alert:a', 'needs-you', 1, 'a', 'a needs you: Allow?'), toast('result:x', 'info', 5), toast('alert:b', 'needs-you', 3, 'b'), toast('alert:c', 'needs-you', 4, 'c')];
    const items = toastItems(toasts, true);
    expect(items[0]).toMatchObject({ level: 'needs-you', compact: true, text: needsYouCountText(3), ids: ['alert:a', 'alert:b', 'alert:c'], sessionKeys: ['a', 'b', 'c'] });
    expect(items.map((i) => i.key)).toEqual(['needs-you', 'result:x']);
    // The count has a shorter wording for a row too narrow for it (the 19-column sidebar at 80×24).
    expect(items[0]!.short).toBe('3 need you');
    expect(needsYouCountText(3, true)).toBe('3 need you');
    // One alert alone: its text without the detail, still compact.
    expect(toastItems([toasts[0]!], true)[0]).toMatchObject({ compact: true, text: 'a needs you' });
  });

  it('in the hub, coalesces needs-you toasts raised together (one flush) and keeps the others apart', () => {
    const toasts = [toast('alert:a', 'needs-you', 7, 'a'), toast('alert:b', 'needs-you', 7, 'b'), toast('alert:c', 'needs-you', 9, 'c', 'c needs you: Allow?')];
    const items = toastItems(toasts, false);
    expect(items.map((i) => [i.text, i.compact])).toEqual([
      ['c needs you: Allow?', false],
      [needsYouCountText(2), false],
    ]);
  });

  it('never lets results or notes push a needs-you item out', () => {
    const toasts = [toast('alert:a', 'needs-you', 1, 'a'), toast('r1', 'info', 10), toast('r2', 'success', 11), toast('r3', 'neutral', 12)];
    const items = toastItems(toasts, false);
    expect(items).toHaveLength(MAX_TOASTS);
    expect(items[0]!.ids).toEqual(['alert:a']);
    expect(items.map((i) => i.key)).toEqual(['needs-you@1', 'r3', 'r2']);
  });
});
