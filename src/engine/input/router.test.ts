import { describe, expect, it } from 'vitest';
import type { ActionId, DecodedEvent, HitTarget, InputEvent, MouseInputEvent, TermReply } from '../contracts/index.js';
import { createInputActionTracker } from './actions.js';
import { createStdinDecoder } from './decoder.js';
import { createHeldKeysTracker } from './held.js';
import { createHitRegistryImpl } from './hits.js';
import { createKeymapSet } from './keymaps.js';
import { createInputRouter, type InputReceiver, type SystemEvent } from './router.js';

/** A receiver recording what it sees, with a real tracker over the given context. */
function receiver(context: string, viewport = { x: 0, y: 0, width: 80, height: 24 }, inferred = false) {
  const seen: { ev: InputEvent; actions: readonly ActionId[] }[] = [];
  const tracker = createInputActionTracker(createKeymapSet().chain(context), createHeldKeysTracker(inferred));
  const r: InputReceiver = { viewport, tracker, onInput: (ev, actions) => seen.push({ ev, actions }) };
  return { r, seen, tracker };
}

/** Decodes bytes and dispatches them, the way the host wires stdin. */
function feed(router: ReturnType<typeof createInputRouter>, bytes: string, now = 0): DecodedEvent[] {
  const d = createStdinDecoder();
  const events = [...d.feed(bytes, now), ...d.flush(now + 1000)];
  router.dispatch(events);
  return events;
}

describe('input router', () => {
  it('sends replies to the reply sink and never to the receiver', () => {
    const replies: TermReply[] = [];
    const router = createInputRouter({ onReply: (r) => replies.push(r) });
    const { r, seen } = receiver('nav');
    router.setReceiver(r, 0);
    feed(router, '\x1b[?62;22c\x1b]11;rgb:0/0/0\x07j');
    expect(replies.map((x) => x.kind)).toEqual(['da1', 'osc']);
    expect(seen.map((s) => s.ev.type)).toEqual(['key']);
    expect(seen[0]!.actions).toEqual(['nav.down']);
  });

  it('sends system events to the system sink and the receiver', () => {
    const system: SystemEvent[] = [];
    const router = createInputRouter({ onSystem: (e) => system.push(e) });
    const { r, seen } = receiver('nav');
    router.setReceiver(r, 0);
    feed(router, '\x1b[O\x1b[48;30;100;600;1000t');
    expect(system.map((e) => e.type)).toEqual(['focus', 'resize']);
    expect(seen.map((s) => s.ev.type)).toEqual(['focus', 'resize']);
  });

  it('makes mouse positions relative to the receiver viewport, pixels included', () => {
    const router = createInputRouter({ cellPx: { width: 10, height: 20 } });
    const { r, seen } = receiver('nav', { x: 5, y: 2, width: 40, height: 10 });
    router.setReceiver(r, 0);
    const ev: MouseInputEvent = { type: 'mouse', action: 'move', button: 'none', x: 7, y: 3, px: 75, py: 65, dx: 0, dy: 0, mods: 0, time: 0 };
    router.dispatch([ev]);
    expect(seen[0]!.ev).toMatchObject({ x: 2, y: 1, px: 25, py: 25 });
    router.setCellPx(undefined);
    router.dispatch([ev]);
    expect(seen[1]!.ev).toMatchObject({ x: 2, y: 1, px: 75 });
  });

  it('delivers a synthesized click right after the up, with double-click counts', () => {
    const router = createInputRouter();
    const { r, seen } = receiver('picker');
    router.setReceiver(r, 0);
    feed(router, '\x1b[<0;3;3M\x1b[<0;3;3m', 0);
    feed(router, '\x1b[<0;3;3M\x1b[<0;3;3m', 200);
    const kinds = seen.map((s) => (s.ev.type === 'mouse' ? `${s.ev.action}${s.ev.clicks ?? ''}` : s.ev.type));
    expect(kinds).toEqual(['down', 'up', 'click1', 'down', 'up', 'click2']);
    expect(seen[5]!.actions).toEqual(['picker.play']);
  });

  it('lets a hit target consume a click before the receiver sees it', () => {
    const hits = createHitRegistryImpl();
    hits.add({ rect: { x: 0, y: 23, width: 8, height: 1 }, action: 'app.help' });
    const clicked: HitTarget[] = [];
    const router = createInputRouter({ hits, onHit: (t) => (clicked.push(t), true) });
    const { r, seen } = receiver('nav');
    router.setReceiver(r, 0);
    feed(router, '\x1b[<0;2;24M\x1b[<0;6;24m');
    expect(clicked.map((t) => t.action)).toEqual(['app.help']);
    expect(seen.map((s) => (s.ev.type === 'mouse' ? s.ev.action : ''))).toEqual(['down', 'up']);
  });

  it('passes a click on to the receiver when the hit handler does not consume it', () => {
    const hits = createHitRegistryImpl();
    hits.add({ rect: { x: 0, y: 0, width: 80, height: 24 }, id: 'list' });
    const router = createInputRouter({ hits, onHit: () => false });
    const { r, seen } = receiver('nav');
    router.setReceiver(r, 0);
    feed(router, '\x1b[<0;2;2M\x1b[<0;2;2m');
    expect(seen.at(-1)!.ev).toMatchObject({ action: 'click' });
  });

  it('releases the old receiver’s holds when the receiver changes', () => {
    const router = createInputRouter();
    const a = receiver('nav');
    const b = receiver('nav');
    router.setReceiver(a.r, 0);
    router.dispatch([{ type: 'key', action: 'press', key: 'j', code: 'j', mods: 0, source: 'kitty', time: 0 }]);
    expect(a.tracker.isHeld('nav.down')).toBe(true);
    router.setReceiver(b.r, 10);
    expect(a.tracker.isHeld('nav.down')).toBe(false);
    expect(router.receiver).toBe(b.r);
    // The release reaches nobody: b never saw the press.
    router.dispatch([{ type: 'key', action: 'release', key: 'j', code: 'j', mods: 0, source: 'kitty', time: 20 }]);
    expect(b.tracker.isHeld('nav.down')).toBe(false);
  });

  it('cancels a pending click on focus loss', () => {
    const router = createInputRouter();
    const { r, seen } = receiver('nav');
    router.setReceiver(r, 0);
    feed(router, '\x1b[<0;3;3M\x1b[O\x1b[I\x1b[<0;3;3m');
    expect(seen.some((s) => s.ev.type === 'mouse' && s.ev.action === 'click')).toBe(false);
  });

  it('drives Tier B release inference through tick()', () => {
    const router = createInputRouter();
    const { r, tracker } = receiver('nav', undefined, true);
    router.setReceiver(r, 0);
    feed(router, 'j', 0);
    expect(tracker.isHeld('nav.down')).toBe(true);
    expect(router.tick(100)).toEqual([]);
    router.tick(5000);
    expect(tracker.isHeld('nav.down')).toBe(false);
  });

  it('drops input while nobody receives it, but still routes replies', () => {
    const replies: TermReply[] = [];
    const router = createInputRouter({ onReply: (x) => replies.push(x) });
    expect(() => feed(router, 'abc\x1b[<0;1;1M\x1b[<0;1;1m\x1b[0n')).not.toThrow();
    expect(replies).toHaveLength(1);
    expect(router.tick(0)).toEqual([]);
  });
});
