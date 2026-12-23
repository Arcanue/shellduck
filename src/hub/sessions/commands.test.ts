import { describe, expect, it } from 'vitest';
import type { HubCommand, HubNotice } from '../contracts/app.js';
import { createHubBus } from '../contracts/bus.js';
import type { SessionChange, SessionRegistry } from '../contracts/session-registry.js';
import { countSessions, type SessionView } from '../contracts/sessions.js';
import type { JumpResult } from '../contracts/windows.js';
import { attachSessionCommands } from './commands.js';
import { record } from './testkit.js';

function fakeRegistry(urgent?: SessionView, views: readonly SessionView[] = []) {
  const calls: string[] = [];
  let listener: (c: SessionChange) => void = () => undefined;
  let release: (r: JumpResult) => void = () => undefined;
  const registry: SessionRegistry = {
    list: () => [],
    get: (k) => views.find((v) => v.key === k),
    counts: () => countSessions([{ shown: 'needs-input' }]),
    mostUrgent: () => urgent,
    subscribe: (l) => {
      listener = l;
      return () => undefined;
    },
    markSeen: (k) => calls.push(`seen ${k}`),
    hide: (k) => calls.push(`hide ${k}`),
    unhide: (k) => calls.push(`unhide ${k}`),
    setVisible: () => undefined,
    refresh: async () => undefined,
    jump: (k) => {
      calls.push(`jump ${k}`);
      return new Promise((r) => (release = r));
    },
    stop: async () => undefined,
  };
  return { registry, calls, change: (c: SessionChange) => listener(c), finish: (r: JumpResult) => release(r) };
}

describe('attachSessionCommands', () => {
  // SE-05 (DEC-1): a session that has ended has no window: say so, and leave the game running.
  it('does not pause the game for a gone session; the result says it has ended', async () => {
    const bus = createHubBus();
    const events: string[] = [];
    const gone: SessionView = { key: 'claude-old', record: record({ id: 'old', state: 'gone', cwd: '/w/old' }), shown: 'gone', seen: true, hidden: false };
    const reg = fakeRegistry(undefined, [gone]);
    bus.onCommand((c: HubCommand) => events.push(`cmd ${c.type}`));
    bus.onNotice((n: HubNotice) => events.push(`notice ${n.type}`));
    attachSessionCommands({ bus, registry: reg.registry, now: () => 1 });
    bus.command({ type: 'session.jump', key: 'claude-old' });
    expect(events).toEqual(['cmd session.jump', 'notice jump.started']);
    expect(reg.calls).toEqual(['jump claude-old']);
    reg.finish({ ok: false, precision: 'none', attempts: [], directions: 'Claude in old has ended; there is no window to switch to.' });
    await new Promise((r) => setTimeout(r, 0));
    expect(events).not.toContain('cmd game.pause');
    expect(events.at(-1)).toBe('notice jump.result');
  });

  it('pauses the game, announces the jump, jumps, then reports the result', async () => {
    const bus = createHubBus();
    const events: string[] = [];
    const reg = fakeRegistry();
    bus.onCommand((c: HubCommand) => events.push(`cmd ${c.type}${c.type === 'game.pause' ? ` ${c.reason}` : ''}`));
    bus.onNotice((n: HubNotice) => events.push(`notice ${n.type}`));
    const detach = attachSessionCommands({ bus, registry: reg.registry, now: () => 1 });
    bus.command({ type: 'session.jump', key: 'codex-x' });
    expect(events).toEqual(['cmd session.jump', 'cmd game.pause session-jump', 'notice jump.started']);
    expect(reg.calls).toEqual(['jump codex-x']);
    reg.finish({ ok: true, precision: 'exact', attempts: [] });
    await new Promise((r) => setTimeout(r, 0));
    expect(events.at(-1)).toBe('notice jump.result');
    detach();
  });

  it('uses the host pause when given', () => {
    const bus = createHubBus();
    const order: string[] = [];
    const reg = fakeRegistry();
    attachSessionCommands({ bus, registry: reg.registry, now: () => 1, pauseForJump: () => order.push('pause') });
    bus.onNotice((n) => order.push(n.type));
    bus.command({ type: 'session.jump', key: 'k' });
    expect(order).toEqual(['pause', 'jump.started']);
  });

  it('jumps to the most urgent session, or says nobody is waiting', () => {
    const bus = createHubBus();
    const notices: HubNotice[] = [];
    bus.onNotice((n) => notices.push(n));
    const none = fakeRegistry();
    const detach = attachSessionCommands({ bus, registry: none.registry, now: () => 5 });
    bus.command({ type: 'session.jump-urgent' });
    expect(none.calls).toEqual([]);
    expect(notices[0]).toMatchObject({ type: 'toast', toast: { level: 'info', text: 'No session needs you right now.' } });
    detach();
    const urgent = fakeRegistry({ key: 'claude-u', record: record({ id: 'u', state: 'needs-input' }), shown: 'needs-input', seen: false, hidden: false });
    attachSessionCommands({ bus, registry: urgent.registry, now: () => 5 });
    bus.command({ type: 'session.jump-urgent' });
    expect(urgent.calls).toEqual(['jump claude-u']);
  });

  it('passes seen, hide and unhide through, and turns changes into sessions.changed', () => {
    const bus = createHubBus();
    const notices: HubNotice[] = [];
    bus.onNotice((n) => notices.push(n));
    const reg = fakeRegistry();
    attachSessionCommands({ bus, registry: reg.registry, now: () => 1 });
    bus.command({ type: 'session.seen', key: 'a' });
    bus.command({ type: 'session.hide', key: 'b' });
    bus.command({ type: 'session.unhide', key: 'b' });
    expect(reg.calls).toEqual(['seen a', 'hide b', 'unhide b']);
    reg.change({ kind: 'updated', keys: ['x'], alerts: ['x'] });
    expect(notices).toEqual([{ type: 'sessions.changed', counts: countSessions([{ shown: 'needs-input' }]), alerts: ['x'] }]);
  });
});
