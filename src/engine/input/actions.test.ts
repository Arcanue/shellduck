import { describe, expect, it } from 'vitest';
import { Mod, type KeyEvent, type MouseInputEvent } from '../contracts/index.js';
import { createInputActionTracker } from './actions.js';
import { createHeldKeysTracker } from './held.js';
import { createKeymapSet, defineKeymap } from './keymaps.js';

const key = (code: string, action: KeyEvent['action'], time: number, over: Partial<KeyEvent> = {}): KeyEvent => ({ type: 'key', action, key: code, code, mods: 0, source: 'kitty', time, ...over });
const mouse = (over: Partial<MouseInputEvent>): MouseInputEvent => ({ type: 'mouse', action: 'down', button: 'left', x: 0, y: 0, dx: 0, dy: 0, mods: 0, time: 0, ...over });

/** A small game keymap over the defaults, the way a game declares its controls. */
const game = defineKeymap({
  context: 'game:test',
  parent: 'game',
  actions: [
    { id: 't.thrust', label: 'Thrust', group: 'primary', keys: ['code:w', 'up'] },
    { id: 't.boost', label: 'Boost', group: 'primary', keys: ['shift+code:w'] },
    { id: 't.fire', label: 'Fire', group: 'primary', keys: ['space'], chords: [{ kind: 'mouse', button: 'left', action: 'down' }] },
    { id: 't.charge', label: 'Charge', group: 'context', chords: [{ kind: 'code', code: 'f', on: 'release' }] },
    { id: 't.menu', label: 'Menu', group: 'context', repeat: true, keys: ['down'] },
  ],
});

function setup(inferred = false) {
  const set = createKeymapSet();
  set.registry.register(game);
  const held = createHeldKeysTracker(inferred);
  const tracker = createInputActionTracker(set.chain('game:test'), held, { view: { width: 80, height: 24 } });
  return { tracker, held };
}

describe('pressed / held / released', () => {
  it('latches presses until endStep and holds while the key is down', () => {
    const { tracker } = setup();
    expect(tracker.feed(key('w', 'press', 0))).toEqual(['t.thrust']);
    expect(tracker.pressed('t.thrust')).toBe(true);
    expect(tracker.isHeld('t.thrust')).toBe(true);
    tracker.endStep();
    expect(tracker.pressed('t.thrust')).toBe(false);
    expect(tracker.isHeld('t.thrust')).toBe(true);
    tracker.feed(key('w', 'release', 100));
    expect(tracker.isHeld('t.thrust')).toBe(false);
    expect(tracker.released('t.thrust')).toBe(true);
    tracker.endStep();
    expect(tracker.released('t.thrust')).toBe(false);
  });

  it('remembers a tap that pressed and released within one step', () => {
    const { tracker } = setup();
    tracker.feed(key('space', 'press', 0));
    tracker.feed(key('space', 'release', 5));
    expect(tracker.pressed('t.fire')).toBe(true);
    expect(tracker.released('t.fire')).toBe(true);
    expect(tracker.isHeld('t.fire')).toBe(false);
  });

  it('matches by physical key, whatever the layout', () => {
    const { tracker } = setup();
    // AZERTY: the key in the W position types 'z'.
    expect(tracker.feed(key('w', 'press', 0, { key: 'z' }))).toEqual(['t.thrust']);
  });

  it('holds an action while any of its keys is down', () => {
    const { tracker } = setup();
    tracker.feed(key('w', 'press', 0));
    tracker.feed(key('up', 'press', 10));
    tracker.feed(key('w', 'release', 20));
    expect(tracker.isHeld('t.thrust')).toBe(true);
    tracker.feed(key('up', 'release', 30));
    expect(tracker.isHeld('t.thrust')).toBe(false);
  });

  it('latches the hold at press time: pressing Shift mid-hold does not start Boost', () => {
    const { tracker } = setup();
    expect(tracker.feed(key('w', 'press', 0))).toEqual(['t.thrust']);
    tracker.feed(key('leftshift', 'press', 100, { mods: Mod.Shift }));
    tracker.feed(key('w', 'repeat', 600, { mods: Mod.Shift }));
    expect(tracker.isHeld('t.thrust')).toBe(true);
    expect(tracker.isHeld('t.boost')).toBe(false);
    tracker.feed(key('w', 'release', 700, { mods: Mod.Shift }));
    expect(tracker.isHeld('t.thrust')).toBe(false);
  });

  it('keeps Boost held after Shift is let go, until W is released', () => {
    const { tracker } = setup();
    tracker.feed(key('leftshift', 'press', 0, { mods: Mod.Shift }));
    // A code chord without modifiers matches whatever is held, so Thrust fires too.
    expect(tracker.feed(key('w', 'press', 10, { mods: Mod.Shift }))).toEqual(['t.thrust', 't.boost']);
    tracker.feed(key('leftshift', 'release', 20));
    tracker.feed(key('w', 'repeat', 600));
    expect(tracker.isHeld('t.boost')).toBe(true);
    tracker.feed(key('w', 'release', 700));
    expect(tracker.isHeld('t.boost')).toBe(false);
  });

  it('fires repeats only for repeat actions, and never re-presses a held action', () => {
    const { tracker } = setup();
    tracker.feed(key('down', 'press', 0));
    tracker.endStep();
    expect(tracker.feed(key('down', 'repeat', 500))).toEqual(['t.menu']);
    tracker.feed(key('w', 'press', 510));
    tracker.endStep();
    expect(tracker.feed(key('w', 'repeat', 1000))).toEqual([]);
    expect(tracker.pressed('t.thrust')).toBe(false);
  });

  it('fires release chords on the release', () => {
    const { tracker } = setup();
    expect(tracker.feed(key('f', 'press', 0))).toEqual([]);
    expect(tracker.feed(key('f', 'release', 400))).toEqual(['t.charge']);
    expect(tracker.released('t.charge')).toBe(true);
  });

  it('holds a key whose press happened before tracking began, without firing it', () => {
    const { tracker } = setup();
    expect(tracker.feed(key('w', 'repeat', 0))).toEqual([]);
    expect(tracker.isHeld('t.thrust')).toBe(true);
    expect(tracker.pressed('t.thrust')).toBe(false);
  });

  it('reaches inherited actions through the chain', () => {
    const { tracker } = setup();
    expect(tracker.feed(key('escape', 'press', 0))).toEqual(['game.pause']);
    expect(tracker.feed(key('c', 'press', 0, { mods: Mod.Ctrl }))).toEqual(['app.quit']);
  });
});

describe('focus and visibility', () => {
  it('releases every hold on focus loss, without firing release chords', () => {
    const { tracker } = setup();
    tracker.feed(key('w', 'press', 0));
    tracker.feed(key('f', 'press', 0));
    tracker.feed(mouse({ action: 'down', button: 'left' }));
    tracker.endStep();
    expect(tracker.feed({ type: 'focus', focused: false, time: 50 })).toEqual([]);
    expect(tracker.isHeld('t.thrust')).toBe(false);
    expect(tracker.isHeld('t.fire')).toBe(false);
    expect(tracker.released('t.thrust')).toBe(true);
    expect(tracker.released('t.charge')).toBe(false);
    expect(tracker.held.held()).toEqual([]);
    expect(tracker.pointer.buttons.size).toBe(0);
  });

  it('releases every hold when the window is hidden', () => {
    const { tracker } = setup();
    tracker.feed(key('w', 'press', 0));
    tracker.feed({ type: 'visibility', visible: false, time: 10 });
    expect(tracker.isHeld('t.thrust')).toBe(false);
  });

  it('keeps holds on focus gain', () => {
    const { tracker } = setup();
    tracker.feed(key('w', 'press', 0));
    tracker.feed({ type: 'focus', focused: true, time: 10 });
    expect(tracker.isHeld('t.thrust')).toBe(true);
  });
});

describe('Tier B (inferred holds)', () => {
  it('holds through auto-repeat and releases when the repeats stop', () => {
    const { tracker } = setup(true);
    const legacy = (t: number): KeyEvent => key('w', 'press', t, { source: 'legacy' });
    expect(tracker.feed(legacy(0))).toEqual(['t.thrust']);
    tracker.endStep();
    // The first repeat cannot be told from a rhythmic tap, so it fires once; the stream after it cannot.
    expect(tracker.feed(legacy(500))).toEqual(['t.thrust']);
    tracker.endStep();
    for (let t = 530; t <= 800; t += 30) expect(tracker.feed(legacy(t))).toEqual([]);
    expect(tracker.pressed('t.thrust')).toBe(false);
    expect(tracker.isHeld('t.thrust')).toBe(true);
    expect(tracker.tick(820)).toEqual([]);
    expect(tracker.isHeld('t.thrust')).toBe(true);
    tracker.tick(2000);
    expect(tracker.isHeld('t.thrust')).toBe(false);
    expect(tracker.released('t.thrust')).toBe(true);
  });

  it('fires release chords for inferred releases', () => {
    const { tracker } = setup(true);
    tracker.feed(key('f', 'press', 0, { source: 'legacy' }));
    expect(tracker.tick(5000)).toEqual(['t.charge']);
  });

  it('never eats a tap in a steady rhythm, whatever the gap (regression: 330–630 ms taps were repeats)', () => {
    for (let gap = 300; gap <= 700; gap += 25) {
      const { tracker } = setup(true);
      for (let i = 0; i < 6; i++) {
        expect(tracker.feed(key('space', 'press', i * gap, { source: 'legacy' })), `gap ${gap} ms, tap ${i}`).toEqual(['t.fire']);
        tracker.endStep();
        tracker.tick(i * gap + 1);
      }
    }
  });

  it('turns a second tap into a second press', () => {
    const { tracker } = setup(true);
    tracker.feed(key('space', 'press', 0, { source: 'legacy' }));
    tracker.endStep();
    expect(tracker.feed(key('space', 'press', 180, { source: 'legacy' }))).toEqual(['t.fire']);
  });
});

describe('mouse', () => {
  it('holds actions bound to a button from down to up', () => {
    const { tracker } = setup();
    expect(tracker.feed(mouse({ action: 'down', button: 'left', x: 3, y: 4 }))).toEqual(['t.fire']);
    expect(tracker.isHeld('t.fire')).toBe(true);
    expect([...tracker.pointer.buttons]).toEqual(['left']);
    tracker.feed(mouse({ action: 'drag', button: 'left', x: 5, y: 4, dx: 2 }));
    expect(tracker.isHeld('t.fire')).toBe(true);
    tracker.feed(mouse({ action: 'up', button: 'left', x: 5, y: 4 }));
    expect(tracker.isHeld('t.fire')).toBe(false);
    expect(tracker.released('t.fire')).toBe(true);
  });

  it('treats a buttonless move as every button up (a lost release)', () => {
    const { tracker } = setup();
    tracker.feed(mouse({ action: 'down', button: 'left' }));
    tracker.feed(mouse({ action: 'move', button: 'none', x: 1, dx: 1 }));
    expect(tracker.isHeld('t.fire')).toBe(false);
    expect(tracker.pointer.buttons.size).toBe(0);
  });

  it('sums motion and wheel notches per step (+y down, +x right)', () => {
    const { tracker } = setup();
    expect(tracker.pointer.known).toBe(false);
    tracker.feed(mouse({ action: 'move', button: 'none', x: 10, y: 5, dx: 3, dy: -1, px: 100, py: 100, dpx: 30, dpy: -16 }));
    tracker.feed(mouse({ action: 'move', button: 'none', x: 12, y: 5, dx: 2, dy: 0, px: 120, py: 100, dpx: 20, dpy: 0 }));
    tracker.feed(mouse({ action: 'wheel', button: 'none', wheel: 'up', notches: 3, x: 12, y: 5, px: 120, py: 100, dpx: 0, dpy: 0 }));
    tracker.feed(mouse({ action: 'wheel', button: 'none', wheel: 'right', x: 12, y: 5, px: 120, py: 100, dpx: 0, dpy: 0 }));
    expect(tracker.pointer).toMatchObject({ known: true, x: 12, y: 5, px: 120, py: 100, inside: true, moveX: 5, moveY: -1, movePx: 50, movePy: -16, wheelX: 1, wheelY: -3 });
    tracker.endStep();
    expect(tracker.pointer).toMatchObject({ x: 12, y: 5, moveX: 0, moveY: 0, movePx: 0, movePy: 0, wheelX: 0, wheelY: 0 });
    // A report without pixels (1016 switched off) drops the stale pixel position.
    tracker.feed(mouse({ action: 'move', button: 'none', x: 13, y: 5, dx: 1 }));
    expect(tracker.pointer.px).toBeUndefined();
  });

  it('knows whether the pointer is inside the view', () => {
    const { tracker } = setup();
    tracker.feed(mouse({ action: 'move', button: 'none', x: 85, y: 5 }));
    expect(tracker.pointer.inside).toBe(false);
    tracker.setView({ width: 100, height: 30 });
    expect(tracker.pointer.inside).toBe(true);
    tracker.feed(mouse({ action: 'move', button: 'none', x: -1, y: 5 }));
    expect(tracker.pointer.inside).toBe(false);
  });

  it('does not move the pointer on a synthesized click', () => {
    const { tracker } = setup();
    tracker.feed(mouse({ action: 'up', button: 'left', x: 4, y: 4 }));
    tracker.feed(mouse({ action: 'click', button: 'left', clicks: 1, x: 4, y: 4 }));
    expect(tracker.pointer.x).toBe(4);
  });

  it('holds mouse-chord actions only with the right modifiers, ignoring lock keys', () => {
    const { tracker } = setup();
    tracker.feed(mouse({ action: 'down', button: 'left', mods: Mod.NumLock }));
    expect(tracker.isHeld('t.fire')).toBe(true);
    tracker.feed(mouse({ action: 'up', button: 'left' }));
    tracker.feed(mouse({ action: 'down', button: 'left', mods: Mod.Ctrl }));
    expect(tracker.isHeld('t.fire')).toBe(false);
  });
});
