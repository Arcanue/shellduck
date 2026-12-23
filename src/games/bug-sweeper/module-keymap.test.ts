// The keymap: every key and button does what it should, and every action is a press (no key-release
// events needed).
import { describe, expect, it } from 'vitest';
import type { ActionId, InputEvent } from '../../engine/contracts/index.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import {
  ACTION_CLICK,
  ACTION_DOWN,
  ACTION_FLAG,
  ACTION_LEFT,
  ACTION_MENU,
  ACTION_NEW,
  ACTION_PAUSE,
  ACTION_RCLICK,
  ACTION_REVEAL,
  ACTION_RIGHT,
  ACTION_UP,
  ACTION_WHEEL_DOWN,
  ACTION_WHEEL_UP,
  SWEEP_KEYMAP,
} from './module-keymap.js';
import { initSweep, stepSweep } from './module-state.js';

const fire = (ev: InputEvent): readonly ActionId[] => fakeTracker([SWEEP_KEYMAP]).feed(ev);

/** What a player does, and the action it must fire. */
const WORDS: Readonly<Record<string, readonly (readonly [InputEvent, ActionId])[]>> = {
  Click: [[mouse('down', 1, 1), ACTION_CLICK]],
  Space: [[key('space'), ACTION_REVEAL]],
  Right: [[mouse('down', 1, 1, { button: 'right' }), ACTION_RCLICK]],
  F: [[key('f'), ACTION_FLAG]],
  Wheel: [
    [{ ...mouse('wheel', 1, 1), button: 'none', wheel: 'up' }, ACTION_WHEEL_UP],
    [{ ...mouse('wheel', 1, 1), button: 'none', wheel: 'down' }, ACTION_WHEEL_DOWN],
  ],
  Arrows: [
    [key('up'), ACTION_UP],
    [key('down'), ACTION_DOWN],
    [key('left'), ACTION_LEFT],
    [key('right'), ACTION_RIGHT],
  ],
  P: [[key('p'), ACTION_PAUSE]],
  N: [[key('n'), ACTION_NEW]],
  M: [[key('m'), ACTION_MENU]],
};

describe('bug-sweeper keymap', () => {
  it('binds every key and button to its action', () => {
    for (const [word, cases] of Object.entries(WORDS)) for (const [ev, action] of cases) expect(fire(ev), word).toContain(action);
  });

  it('chords on a number with the reveal action', () => {
    const st = initSweep(4, { mode: 'solo', options: { difficulty: 'beginner' } });
    stepSweep(st, [{ player: 0, input: { kind: 'reveal' } }]);
    const num = st.board.state.findIndex((s, i) => s === 1 && st.board.adj[i] === 1);
    const bug = [num - 10, num - 9, num - 8, num - 1, num + 1, num + 8, num + 9, num + 10].find((n) => n >= 0 && n < 81 && Math.abs((n % 9) - (num % 9)) <= 1 && st.board.bug[n])!;
    stepSweep(st, [{ player: 0, input: { kind: 'cell', op: 'flag', cell: bug } }]);
    stepSweep(st, [{ player: 0, input: { kind: 'cell', op: 'reveal', cell: num } }]);
    expect(st.chords).toBe(1);
  });

  it('acts on presses only: no binding waits for a key release', () => {
    for (const b of SWEEP_KEYMAP.bindings) {
      for (const c of b.chords) {
        if (c.kind === 'key' || c.kind === 'code') expect(c.on ?? 'press', b.action).toBe('press');
        if (c.kind === 'mouse') expect(c.action, b.action).toBe('down');
      }
    }
    for (const action of SWEEP_KEYMAP.actions) {
      if (action.id.endsWith('.up') || action.id.endsWith('.down') || action.id.endsWith('.left') || action.id.endsWith('.right')) expect(action.repeat).toBe(true);
    }
  });
});
