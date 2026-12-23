import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import type { NotificationProtocol } from '../../engine/contracts/index.js';
import type { SessionChange } from '../contracts/session-registry.js';
import type { SessionView } from '../contracts/sessions.js';
import { DEFAULT_SETTINGS, type HubSettings } from '../contracts/settings.js';
import { ALERT_MIN_INTERVAL_MS, createAlertDispatcher, encodeNotification, needsYouText, pickNotificationProtocol, planNeedsYouAlert, type PlayingKind } from './alerts.js';
import * as alertsModule from './alerts.js';
import { record } from './testkit.js';

const NOW = 1_800_000_000_000;

function view(id: string, state: SessionView['shown'], extra: Partial<SessionView> = {}): SessionView {
  return { key: `claude-${id}`, record: record({ id, state, seq: NOW, cwd: `/home/tester/${id}` }), shown: state, seen: false, hidden: false, ...extra };
}

describe('notification sequences', () => {
  it('walks the ladder OSC 99 → 777 → 9 → BEL', () => {
    expect(pickNotificationProtocol(['osc777', 'osc9', 'bel'])).toBe('osc777');
    expect(pickNotificationProtocol(['osc9', 'osc99', 'bel'])).toBe('osc99');
    expect(pickNotificationProtocol(['bel'])).toBe('bel');
    expect(pickNotificationProtocol(undefined)).toBe('bel');
    expect(pickNotificationProtocol([])).toBe('bel');
  });

  it('encodes each protocol with no way for text to break out', () => {
    const evil = 'x\x1b]0;pwned\x07;y\u202e\n2;z';
    for (const p of ['osc99', 'osc777', 'osc9', 'bel'] as NotificationProtocol[]) {
      const seq = encodeNotification(p, evil, evil);
      // Only our own escape introducers and string terminators survive.
      const stripped = seq.replace(/\x1b\](?:99|777|9);/g, '').replace(/\x1b\\/g, '');
      expect(stripped).not.toMatch(/[\x00-\x06\x08-\x1f\x7f\u202e]/);
      if (p !== 'bel') expect(seq.endsWith('\x1b\\')).toBe(true);
    }
    expect(encodeNotification('bel', 'a', 'b')).toBe('\x07');
  });

  it('sends kitty OSC 99 as base64 chunks shown only when unfocused', () => {
    const seq = encodeNotification('osc99', 'Shellduck', 'Claude in api needs input.');
    expect(seq).toContain('o=unfocused');
    const b64 = /p=body:e=1;([^\x1b]+)/.exec(seq)![1]!;
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe('Claude in api needs input.');
  });

  it('never starts OSC 9 with digits (that is a progress report)', () => {
    expect(encodeNotification('osc9', '4', '50')).toMatch(/^\x1b\]9;Shellduck 4: 50/);
    expect(encodeNotification('osc777', 'a;b', 'c;d')).toBe('\x1b]777;notify;a,b;c,d\x1b\\');
  });
});

describe('planNeedsYouAlert', () => {
  const base = { views: [view('api', 'needs-permission')], osNotify: true, focused: false, protocols: ['osc777', 'osc9', 'bel'] as NotificationProtocol[], now: NOW, limited: false };

  it('says who needs what', () => {
    expect(needsYouText([view('api', 'needs-permission')]).body).toBe('Claude in api needs permission.');
    expect(needsYouText([view('a', 'needs-input'), view('b', 'needs-input')]).body).toBe('2 sessions need you.');
  });

  it('follows the level (the toast itself is the shell\'s, never planned here)', () => {
    expect(planNeedsYouAlert({ ...base, level: 'off' })).toEqual({});
    expect(planNeedsYouAlert({ ...base, level: 'badge' })).toEqual({});
    expect(planNeedsYouAlert({ ...base, level: 'toast' })).toEqual({});
    // RT-08: the unused second toast policy is gone (catches a revert that brings plan.toast back).
    expect(planNeedsYouAlert({ ...base, level: 'loud' })).not.toHaveProperty('toast');
    expect(alertsModule).not.toHaveProperty('NEEDS_YOU_TOAST_ID');
  });

  // RT-08: a classic game hides the hub, so a BEL is the only signal (catches a revert to "hold while playing").
  it('classic game: BEL at toast and loud, nothing at off/badge; a desktop notice waits for the exit', () => {
    expect(planNeedsYouAlert({ ...base, level: 'toast', playing: 'classic' })).toEqual({ sequence: '\x07' });
    expect(planNeedsYouAlert({ ...base, level: 'loud', playing: 'classic' })).toEqual({ sequence: '\x07', hold: 'notice' });
    expect(planNeedsYouAlert({ ...base, level: 'loud', osNotify: false, playing: 'classic' })).toEqual({ sequence: '\x07' });
    expect(planNeedsYouAlert({ ...base, level: 'loud', limited: true, playing: 'classic' })).toEqual({ hold: 'notice' });
    expect(planNeedsYouAlert({ ...base, level: 'off', playing: 'classic' })).toEqual({});
    expect(planNeedsYouAlert({ ...base, level: 'badge', playing: 'classic' })).toEqual({});
    // whilePlaying off holds everything, engine or classic.
    expect(planNeedsYouAlert({ ...base, level: 'loud', playing: 'classic', whilePlaying: false })).toEqual({ hold: 'all' });
    expect(planNeedsYouAlert({ ...base, level: 'loud', playing: 'engine', whilePlaying: false })).toEqual({ hold: 'all' });
    // An engine game with whilePlaying on alerts as on the hub screen.
    expect(planNeedsYouAlert({ ...base, level: 'loud', playing: 'engine' }).sequence).toMatch(/^\x1b\]777;/);
  });

  it('loud: a desktop notification when unfocused and allowed, else BEL', () => {
    expect(planNeedsYouAlert({ ...base, level: 'loud' }).sequence).toMatch(/^\x1b\]777;notify;/);
    expect(planNeedsYouAlert({ ...base, level: 'loud', focused: true }).sequence).toBe('\x07');
    expect(planNeedsYouAlert({ ...base, level: 'loud', focused: undefined }).sequence).toBe('\x07');
    expect(planNeedsYouAlert({ ...base, level: 'loud', osNotify: false }).sequence).toBe('\x07');
    expect(planNeedsYouAlert({ ...base, level: 'loud', limited: true }).sequence).toBeUndefined();
  });
});

describe('a terminal without notifications (Windows Terminal)', () => {
  const plan = { views: [view('api', 'needs-permission')], osNotify: true, focused: false, protocols: ['bel'] as NotificationProtocol[], now: NOW, limited: false, level: 'loud' as const };

  it('names the notice the system should show, only when a notification is due', () => {
    expect(planNeedsYouAlert(plan)).toEqual({ sequence: '\x07', notice: { title: 'Shellduck', body: 'Claude in api needs permission.' } });
    expect(planNeedsYouAlert({ ...plan, focused: true })).toEqual({ sequence: '\x07' });
    expect(planNeedsYouAlert({ ...plan, osNotify: false })).toEqual({ sequence: '\x07' });
    expect(planNeedsYouAlert({ ...plan, protocols: ['osc9', 'bel'] })).not.toHaveProperty('notice');
  });

  it('shows it through the system instead of ringing the bell', () => {
    let listener: (c: SessionChange) => void = () => undefined;
    const v = view('api', 'needs-permission');
    const raw: string[] = [];
    const shown: string[] = [];
    const deps = { registry: { subscribe: (l: typeof listener) => ((listener = l), () => undefined), get: () => v }, settings: () => ({ ...DEFAULT_SETTINGS.notifications, needsYou: 'loud' as const, osNotify: true }), protocols: () => plan.protocols, focused: () => false, playing: () => undefined, writeRaw: (b: string) => void raw.push(b), now: () => NOW };
    createAlertDispatcher({ ...deps, desktop: (title, body) => void shown.push(`${title}: ${body}`) });
    listener({ alerts: [v.key] } as unknown as SessionChange);
    expect({ raw, shown }).toEqual({ raw: [], shown: ['Shellduck: Claude in api needs permission.'] });
  });
});

describe('createAlertDispatcher', () => {
  function harness(settings: Partial<HubSettings['notifications']> = {}) {
    const views = new Map<string, SessionView>();
    let listener: (c: SessionChange) => void = () => undefined;
    const raw: string[] = [];
    const bells: number[] = [];
    let playing: PlayingKind | undefined;
    let now = NOW;
    const dispatcher = createAlertDispatcher({
      registry: {
        subscribe: (l) => {
          listener = l;
          return () => undefined;
        },
        get: (k) => views.get(k),
      },
      settings: () => ({ ...DEFAULT_SETTINGS.notifications, needsYou: 'loud', osNotify: true, ...settings }),
      protocols: () => ['osc99', 'osc777', 'bel'],
      focused: () => false,
      playing: () => playing,
      writeRaw: (b) => raw.push(b),
      bell: () => bells.push(now),
      now: () => now,
    });
    return {
      views,
      raw,
      bells,
      dispatcher,
      change: (alerts: string[], kind: SessionChange['kind'] = 'updated') => listener({ kind, keys: alerts, alerts }),
      setPlaying: (p: PlayingKind | undefined) => (playing = p),
      advance: (ms: number) => (now += ms),
    };
  }

  it('alerts only for needs-* (not error), once per transition', () => {
    const h = harness();
    h.views.set('claude-a', view('a', 'needs-input'));
    h.views.set('claude-e', view('e', 'error'));
    h.change(['claude-a', 'claude-e']);
    expect(h.raw).toHaveLength(1);
    expect(h.raw[0]).toContain(']99;');
    h.advance(ALERT_MIN_INTERVAL_MS);
    h.change(['claude-a']);
    expect(h.raw).toHaveLength(1);
  });

  it('coalesces several sessions and rate-limits the terminal', () => {
    const h = harness();
    h.views.set('claude-a', view('a', 'needs-input'));
    h.views.set('claude-b', view('b', 'needs-permission'));
    h.change(['claude-a', 'claude-b']);
    expect(Buffer.from(h.raw[0]!.split(';').at(-1)!.replace(/\x1b\\$/, ''), 'base64').toString()).toBe('2 sessions need you.');
    h.views.set('claude-c', view('c', 'needs-input'));
    h.change(['claude-c']);
    expect(h.raw).toHaveLength(1);
  });

  it('skips hidden sessions', () => {
    const h = harness();
    h.views.set('claude-a', view('a', 'needs-input', { hidden: true }));
    h.change(['claude-a']);
    expect(h.raw).toEqual([]);
  });

  it('holds alerts while playing when whilePlaying is off, and releases them on pause', () => {
    const h = harness({ whilePlaying: false });
    h.setPlaying('engine');
    h.views.set('claude-a', view('a', 'needs-input'));
    h.change(['claude-a']);
    expect(h.raw).toEqual([]);
    h.setPlaying(undefined);
    h.dispatcher.onGamePaused();
    expect(h.raw).toHaveLength(1);
    h.dispatcher.dispose();
  });

  it('releases held alerts once when the game ends (the hub calls releaseHeld for any slot that is not running)', () => {
    const h = harness({ whilePlaying: false });
    h.setPlaying('engine');
    h.views.set('claude-a', view('a', 'needs-input'));
    h.change(['claude-a']);
    expect(h.raw).toEqual([]);
    h.setPlaying(undefined);
    h.dispatcher.releaseHeld();
    h.dispatcher.releaseHeld();
    expect(h.raw).toHaveLength(1);
    h.dispatcher.dispose();
  });

  // RT-08 (hub.md §9.4): catches a revert to "hold every alert while any game runs".
  it('classic game: one BEL per transition on the TTY (rate-limited), no OSC; the held notice goes out once on exit', () => {
    const h = harness();
    h.setPlaying('classic');
    h.views.set('claude-a', view('a', 'needs-input'));
    h.change(['claude-a']);
    expect(h.bells).toEqual([NOW]);
    expect(h.raw).toEqual([]);
    // The same transition again: nothing. A new one inside the rate limit: no second bell.
    h.change(['claude-a']);
    h.views.set('claude-b', view('b', 'needs-permission'));
    h.change(['claude-b']);
    expect(h.bells).toHaveLength(1);
    h.advance(ALERT_MIN_INTERVAL_MS);
    h.views.set('claude-c', view('c', 'needs-input'));
    h.change(['claude-c']);
    expect(h.bells).toHaveLength(2);
    expect(h.raw).toEqual([]);
    // The child exits: the held desktop notification goes out once, for every session still waiting.
    h.setPlaying(undefined);
    h.dispatcher.releaseHeld();
    h.dispatcher.releaseHeld();
    expect(h.raw).toHaveLength(1);
    expect(h.raw[0]).toContain(']99;');
    expect(h.bells).toHaveLength(2);
  });

  it('classic game at toast level: BEL only, nothing held; off: nothing at all', () => {
    const toast = harness({ needsYou: 'toast' });
    toast.setPlaying('classic');
    toast.views.set('claude-a', view('a', 'needs-input'));
    toast.change(['claude-a']);
    toast.setPlaying(undefined);
    toast.dispatcher.releaseHeld();
    expect(toast.bells).toHaveLength(1);
    expect(toast.raw).toEqual([]);
    const off = harness({ needsYou: 'off' });
    off.setPlaying('classic');
    off.views.set('claude-a', view('a', 'needs-input'));
    off.change(['claude-a']);
    off.setPlaying(undefined);
    off.dispatcher.releaseHeld();
    expect(off.bells).toEqual([]);
    expect(off.raw).toEqual([]);
  });

  it('a held classic notice is dropped when the session no longer needs the player', () => {
    const h = harness();
    h.setPlaying('classic');
    h.views.set('claude-a', view('a', 'needs-input'));
    h.change(['claude-a']);
    h.views.set('claude-a', view('a', 'working'));
    h.setPlaying(undefined);
    h.dispatcher.releaseHeld();
    expect(h.raw).toEqual([]);
  });
});
