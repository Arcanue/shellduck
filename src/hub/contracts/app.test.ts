import { describe, expect, it } from 'vitest';
import {
  atTabRoot,
  engineSidebarSetting,
  expireToasts,
  goBack,
  HUB_TABS,
  initialRouter,
  MAX_BACK_STACK,
  MAX_TOASTS,
  navigate,
  nextSidebarPreference,
  pushToast,
  reduceGameSlot,
  replaceRoute,
  stepTab,
  tabOf,
  TOAST_TTL_MS,
  type GameSlot,
  type Toast,
} from './app.js';
import { createHubBus } from './bus.js';

describe('sections and router', () => {
  it('has seven tabs, and every screen is in one of them', () => {
    expect(HUB_TABS.map((t) => t.id)).toEqual(['games', 'sessions', 'friends', 'duck', 'trophies', 'rivals', 'settings']);
    for (const t of HUB_TABS) {
      expect(tabOf(t.route)).toBe(t);
      expect(atTabRoot(t.route)).toBe(true);
    }
    const inside = { section: 'profile', path: ['trophies', 'chess'] } as const;
    expect(tabOf(inside).id).toBe('trophies');
    expect(atTabRoot(inside)).toBe(false);
    expect(tabOf({ section: 'games', path: ['game', 'chess'] }).id).toBe('games');
    expect(stepTab({ section: 'settings', path: [] }, 1).id).toBe('games');
    expect(stepTab({ section: 'games', path: ['shelf', 'arcade'] }, -1).id).toBe('settings');
  });

  it('navigates and goes back', () => {
    let r = initialRouter();
    expect(r.route).toEqual({ section: 'games', path: [], shelf: 'all' });
    r = navigate(r, { section: 'settings', path: ['display'] });
    expect(navigate(r, { section: 'settings', path: ['display'] })).toBe(r);
    r = replaceRoute(r, { path: ['keys'] });
    expect(r.back).toHaveLength(1);
    const back = goBack(r);
    expect(back?.route.section).toBe('games');
    expect(back && goBack(back)).toBeUndefined();
  });

  it('bounds the back stack', () => {
    let r = initialRouter('sessions');
    for (let i = 0; i < MAX_BACK_STACK + 10; i++) r = navigate(r, { section: 'settings', path: [String(i)] });
    expect(r.back).toHaveLength(MAX_BACK_STACK);
  });
});

describe('toasts', () => {
  const t = (id: string, createdAt: number, level: Toast['level'] = 'info'): Toast => ({ id, level, text: id, createdAt, ttlMs: TOAST_TTL_MS });

  it('keeps the newest few and replaces by id', () => {
    let list: Toast[] = [];
    for (let i = 0; i < 5; i++) list = pushToast(list, t(`t${i}`, i));
    expect(list.map((x) => x.id)).toEqual(['t2', 't3', 't4'].slice(-MAX_TOASTS));
    list = pushToast(list, { ...t('t3', 10), text: 'again' });
    expect(list.map((x) => x.id)).toEqual(['t2', 't4', 't3']);
  });

  // SH-04: a result or an info toast must never push a still-valid needs-you toast out.
  it('drops the lowest level first and never a needs-you toast to make room', () => {
    let list: Toast[] = [t('n1', 0, 'needs-you'), t('n2', 1, 'needs-you'), t('e', 2, 'error')];
    list = pushToast(list, t('result', 3, 'success'));
    expect(list.map((x) => x.id)).toEqual(['n1', 'n2', 'e']);
    list = pushToast(list, t('n3', 4, 'needs-you'));
    expect(list.map((x) => x.id)).toEqual(['n1', 'n2', 'n3']);
    list = pushToast(list, t('info', 5, 'info'));
    expect(list.map((x) => x.id)).toEqual(['n1', 'n2', 'n3']);
    // Among equals the oldest goes.
    list = pushToast([t('a', 0, 'warning'), t('b', 1, 'info'), t('c', 2, 'info')], t('d', 3, 'info'));
    expect(list.map((x) => x.id)).toEqual(['a', 'c', 'd']);
  });

  it('expires by age, optionally keeping needs-you', () => {
    const list = [t('a', 0), t('b', 0, 'needs-you'), t('c', 3_000)];
    expect(expireToasts(list, 4_000).map((x) => x.id)).toEqual(['c']);
    expect(expireToasts(list, 4_000, true).map((x) => x.id)).toEqual(['b', 'c']);
  });
});

describe('game slot', () => {
  const idle: GameSlot = { status: 'idle' };

  it('runs one game at a time and reports the displaced one', () => {
    const a = reduceGameSlot(idle, { type: 'launch', gameId: 'snake', runtime: 'classic', now: 1 });
    expect(a).toEqual({ slot: { status: 'running', gameId: 'snake', runtime: 'classic', startedAt: 1 } });
    const b = reduceGameSlot(a.slot, { type: 'launch', gameId: 'cloud-hopper', runtime: 'engine', now: 2 });
    expect(b.displaced).toBe('snake');
    expect(b.slot).toMatchObject({ gameId: 'cloud-hopper', status: 'running' });
  });

  it('pauses, resumes and ends', () => {
    let s = reduceGameSlot(idle, { type: 'launch', gameId: 'snake', runtime: 'engine', now: 1 }).slot;
    s = reduceGameSlot(s, { type: 'viewport', rect: { x: 0, y: 1, width: 60, height: 20 } }).slot;
    s = reduceGameSlot(s, { type: 'pause', reason: 'session-jump' }).slot;
    expect(s).toMatchObject({ status: 'paused', pausedBy: 'session-jump', menuOpen: false });
    const relaunch = reduceGameSlot(s, { type: 'launch', gameId: 'snake', runtime: 'engine', now: 9 });
    expect(relaunch.displaced).toBeUndefined();
    expect(relaunch.slot).toEqual({ status: 'running', gameId: 'snake', runtime: 'engine', startedAt: 1, viewport: { x: 0, y: 1, width: 60, height: 20 } });
    s = reduceGameSlot(s, { type: 'resume' }).slot;
    expect(s).toEqual(relaunch.slot);
    expect(reduceGameSlot(s, { type: 'ended' }).slot).toEqual({ status: 'idle', last: 'snake' });
    expect(reduceGameSlot(idle, { type: 'pause', reason: 'focus' }).slot).toBe(idle);
  });
});

describe('the sidebar', () => {
  it('cycles strip, panel, hidden with F2', () => {
    expect(nextSidebarPreference('strip')).toBe('panel');
    expect(nextSidebarPreference('panel')).toBe('hidden');
    expect(nextSidebarPreference('hidden')).toBe('strip');
    expect(engineSidebarSetting('strip')).toBe('collapsed');
    expect(engineSidebarSetting('hidden')).toBeUndefined();
  });
});

describe('createHubBus', () => {
  it('delivers in order, survives throwing handlers and queues reentrant sends', () => {
    const errors: unknown[] = [];
    const bus = createHubBus({ onError: (e) => errors.push(e) });
    const seen: string[] = [];
    bus.onCommand(() => {
      throw new Error('boom');
    });
    const off = bus.onCommand((c) => {
      seen.push(`cmd:${c.type}`);
      if (c.type === 'game.pause') bus.notify({ type: 'focus', focused: false });
      if (c.type === 'game.pause') seen.push('after-notify');
    });
    bus.onNotice((n) => seen.push(`notice:${n.type}`));
    bus.command({ type: 'game.pause' });
    off();
    bus.command({ type: 'game.resume' });
    expect(seen).toEqual(['cmd:game.pause', 'after-notify', 'notice:focus']);
    expect(errors).toHaveLength(2);
  });
});
