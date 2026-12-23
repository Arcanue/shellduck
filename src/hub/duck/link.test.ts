import { describe, expect, it } from 'vitest';

import type { JumpEvent, SessionChange, SessionState, SessionView } from '../contracts/index.js';
import { REACTION_MS, createDuckLink } from './link.js';
import { emptyDuckFile, hatch, memoryDuckStore } from './model.js';
import { createDuckProgress, type DuckEvent } from './progress.js';

const T0 = Date.UTC(2026, 11, 20, 10, 0, 0);

/** A registry double: sessions by key, with the change and jump listeners the link subscribes to. */
function fakeRegistry() {
  const views = new Map<string, SessionView>();
  const changeListeners = new Set<(c: SessionChange) => void>();
  const jumpListeners = new Set<(e: JumpEvent) => void>();
  const view = (key: string, state: SessionState, seen = false): SessionView =>
    ({ key, shown: state, seen, hidden: false, record: { v: 1, agent: 'claude', id: key, seq: 1, state, cwd: `/work/${key}`, updatedAt: T0, source: 'claude-files' } }) as unknown as SessionView;
  return {
    list: () => [...views.values()],
    subscribe(l: (c: SessionChange) => void) {
      changeListeners.add(l);
      return () => void changeListeners.delete(l);
    },
    onJump(l: (e: JumpEvent) => void) {
      jumpListeners.add(l);
      return () => void jumpListeners.delete(l);
    },
    /** Sets a session's state the way the registry reports it: needs-* and error entries are alerts. */
    set(key: string, state: SessionState, options: { quiet?: boolean; seen?: boolean } = {}) {
      const before = views.get(key)?.shown;
      views.set(key, view(key, state, options.seen === true));
      const entered = before !== state && (state === 'needs-permission' || state === 'needs-input' || state === 'error') && options.quiet !== true;
      for (const l of [...changeListeners]) l({ kind: before === undefined ? 'added' : 'updated', keys: [key], alerts: entered ? [key] : [] });
    },
    remove(key: string) {
      views.delete(key);
      for (const l of [...changeListeners]) l({ kind: 'removed', keys: [key], alerts: [] });
    },
    jumped(key: string, ok = true) {
      for (const l of [...jumpListeners]) l({ type: 'started', key });
      for (const l of [...jumpListeners]) l({ type: 'finished', key, result: { ok } as JumpEvent extends { result: infer R } ? R : never });
    },
    listeners: () => changeListeners.size + jumpListeners.size,
  };
}

function setup(zen = false) {
  let now = T0;
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const store = memoryDuckStore({ ...hatch(emptyDuckFile(), 'Pip', 'pekin', T0), zen });
  const progress = createDuckProgress({ store, now: () => now, day: () => '2026-12-20' });
  const events: DuckEvent[] = [];
  progress.onEvent((e) => events.push(e));
  const registry = fakeRegistry();
  const link = createDuckLink({
    registry,
    progress,
    now: () => now,
    later: (fn, ms) => {
      const t = { fn, at: now + ms, cancelled: false };
      timers.push(t);
      return () => void (t.cancelled = true);
    },
  });
  const advance = (ms: number): void => {
    now += ms;
    for (const t of timers.splice(0)) {
      if (t.cancelled) continue;
      if (t.at <= now) t.fn();
      else timers.push(t);
    }
  };
  return { registry, progress, link, events, store, advance, xp: () => store.get().xp };
}

describe('the duck reacts to session events', () => {
  it('a session that starts to need you: the duck says who, until the reaction runs out', () => {
    const { registry, progress, advance } = setup();
    registry.set('web-app', 'working');
    expect(progress.view().reaction).toBeUndefined();
    registry.set('web-app', 'needs-permission');
    expect(progress.view().reaction).toEqual({ kind: 'needs-you', key: 'web-app', project: 'web-app', line: 'web-app is waiting on you. J hops over.' });
    advance(REACTION_MS - 1);
    expect(progress.view().reaction).toBeDefined();
    advance(1);
    expect(progress.view().reaction).toBeUndefined();
  });

  it('a session that finishes: the duck cheers', () => {
    const { registry, progress } = setup();
    registry.set('infra', 'working');
    registry.set('infra', 'done');
    expect(progress.view().reaction).toEqual({ kind: 'done', key: 'infra', project: 'infra', line: 'infra finished. Take a bow, then a look.' });
  });

  it('needs input reacts like needs permission; an error makes the duck fret', () => {
    const { registry, progress } = setup();
    registry.set('api', 'working');
    registry.set('api', 'needs-input');
    expect(progress.view().reaction).toMatchObject({ kind: 'needs-you', project: 'api' });
    registry.set('broken', 'working');
    registry.set('broken', 'error');
    // A session that needs you outranks an error only within one change; the newest event shows.
    expect(progress.view().reaction).toMatchObject({ kind: 'error', project: 'broken', line: 'broken tripped. Sessions knows more.' });
  });

  it('does not react to a session discovered already done, or to one already seen', () => {
    const { registry, progress } = setup();
    registry.set('old', 'done');
    expect(progress.view().reaction).toBeUndefined();
    registry.set('seen', 'working');
    registry.set('seen', 'done', { seen: true });
    expect(progress.view().reaction).toBeUndefined();
  });

  it('drops the reaction when its session leaves that state', () => {
    const { registry, progress } = setup();
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    registry.set('web-app', 'working');
    expect(progress.view().reaction).toBeUndefined();
    registry.set('web-app', 'needs-permission');
    registry.remove('web-app');
    expect(progress.view().reaction).toBeUndefined();
  });

  it('a newer event replaces the reaction and restarts its time', () => {
    const { registry, progress, advance } = setup();
    registry.set('a', 'working');
    registry.set('b', 'working');
    registry.set('a', 'done');
    advance(REACTION_MS - 100);
    registry.set('b', 'needs-permission');
    advance(200);
    expect(progress.view().reaction).toMatchObject({ kind: 'needs-you', project: 'b' });
    advance(REACTION_MS);
    expect(progress.view().reaction).toBeUndefined();
  });
});

describe('Prompt Return through the link', () => {
  it('a jump within 60 s of the alert pays 5 XP, once per alert', () => {
    const { registry, link, events, advance, xp } = setup();
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    expect(link.alerts().get('web-app')).toBe(T0);
    advance(20_000);
    registry.jumped('web-app');
    expect(xp()).toBe(5);
    expect(events).toContainEqual({ type: 'toast', id: 'duck:prompt-return', level: 'success', text: 'Prompt Return to web-app · +5 XP' });
    // The same alert never pays twice, however often the player jumps.
    registry.jumped('web-app');
    registry.jumped('web-app');
    expect(xp()).toBe(5);
    expect(link.alerts().size).toBe(0);
  });

  it('a new alert of the same session pays again', () => {
    const { registry, advance, xp } = setup();
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    registry.jumped('web-app');
    registry.set('web-app', 'working');
    advance(5_000);
    registry.set('web-app', 'needs-input');
    advance(10_000);
    registry.jumped('web-app');
    expect(xp()).toBe(10);
  });

  it('pays nothing after the minute, and the late jump uses the alert up', () => {
    const { registry, advance, xp, link } = setup();
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    advance(60_001);
    registry.jumped('web-app');
    expect(xp()).toBe(0);
    expect(link.alerts().size).toBe(0);
  });

  it('pays nothing for a jump that failed, and the alert stays open for one that works', () => {
    const { registry, advance, xp } = setup();
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    registry.jumped('web-app', false);
    expect(xp()).toBe(0);
    advance(1_000);
    registry.jumped('web-app');
    expect(xp()).toBe(5);
  });

  it('pays nothing once the session stopped needing you, for a session that never alerted, or for a done one', () => {
    const { registry, xp } = setup();
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    registry.set('web-app', 'working');
    registry.jumped('web-app');
    registry.set('quiet', 'needs-permission', { quiet: true });
    registry.jumped('quiet');
    registry.set('infra', 'working');
    registry.set('infra', 'done');
    registry.jumped('infra');
    registry.set('broken', 'working');
    registry.set('broken', 'error');
    registry.jumped('broken');
    expect(xp()).toBe(0);
  });

  it('pays nothing in Zen mode', () => {
    const { registry, xp, events } = setup(true);
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    registry.jumped('web-app');
    expect(xp()).toBe(0);
    expect(events).toEqual([]);
  });

  it('two sessions alert on their own clocks', () => {
    const { registry, advance, xp } = setup();
    registry.set('a', 'working');
    registry.set('b', 'working');
    registry.set('a', 'needs-permission');
    advance(50_000);
    registry.set('b', 'needs-permission');
    advance(20_000);
    registry.jumped('a');
    expect(xp()).toBe(0);
    registry.jumped('b');
    expect(xp()).toBe(5);
  });

  it('dispose unsubscribes and stops the reaction timer', () => {
    const { registry, link, progress, advance } = setup();
    registry.set('web-app', 'working');
    registry.set('web-app', 'needs-permission');
    link.dispose();
    expect(registry.listeners()).toBe(0);
    advance(REACTION_MS * 2);
    // The timer was cancelled: the reaction is whatever it was (the hub is closing).
    expect(progress.view().reaction).toBeDefined();
  });
});
