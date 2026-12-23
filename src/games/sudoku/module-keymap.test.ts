// The keymap: arrows, digits, E and the mouse do what they should, and every action is a press (no
// key-release events needed).
import { describe, expect, it } from 'vitest';
import type { ActionId, InputEvent } from '../../engine/contracts/index.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { ACTION_CLICK, ACTION_DOWN, ACTION_LEFT, ACTION_MISTAKES, ACTION_RCLICK, ACTION_RIGHT, ACTION_UP, DIGIT_ACTIONS, SUDOKU_KEYMAP } from './module-keymap.js';
import { drainSudoku, initSudoku, stepSudoku } from './module-state.js';
import { sudokuLayout } from './surface-layout.js';

const fire = (ev: InputEvent): readonly ActionId[] => fakeTracker([SUDOKU_KEYMAP]).feed(ev);

/** What a player does, and the action it must fire. */
const WORDS: Readonly<Record<string, readonly (readonly [InputEvent, ActionId])[]>> = {
  Arrows: [
    [key('up'), ACTION_UP],
    [key('down'), ACTION_DOWN],
    [key('left'), ACTION_LEFT],
    [key('right'), ACTION_RIGHT],
  ],
  Click: [[mouse('down', 1, 1), ACTION_CLICK]],
  '1-9': DIGIT_ACTIONS.map((a, i) => [key(String(i + 1) as never), a] as const),
  'Right click': [[mouse('down', 1, 1, { button: 'right' }), ACTION_RCLICK]],
  E: [[key('e'), ACTION_MISTAKES]],
};

describe('sudoku keymap', () => {
  it('binds every key and button to its action', () => {
    for (const [word, cases] of Object.entries(WORDS)) for (const [ev, action] of cases) expect(fire(ev), word).toContain(action);
  });

  it('a pad click fills, a right pad click marks', () => {
    const st = initSudoku(4, { mode: 'solo', options: { difficulty: 'easy' }, viewport: { width: 120, height: 40 } });
    const lay = sudokuLayout(120, 40);
    const cell = st.cursor;
    const d = st.solution[cell]!;
    const other = (d % 9) + 1;
    const k = (n: number) => lay.pad.find((p) => p.digit === n)!.rect;
    stepSudoku(st, [{ player: 0, input: { kind: 'click', x: k(other).x, y: k(other).y, vw: 120, vh: 40, button: 'right' } }]);
    expect(st.notes[cell]).toBe(1 << other);
    stepSudoku(st, [{ player: 0, input: { kind: 'click', x: k(d).x, y: k(d).y, vw: 120, vh: 40, button: 'left' } }]);
    expect(st.values[cell]).toBe(d);
    drainSudoku(st);
  });

  it('acts on presses only: no binding waits for a key release', () => {
    for (const b of SUDOKU_KEYMAP.bindings) {
      for (const c of b.chords) {
        if (c.kind === 'key' || c.kind === 'code') expect(c.on ?? 'press', b.action).toBe('press');
        if (c.kind === 'mouse') expect(c.action, b.action).toBe('down');
      }
    }
    for (const action of SUDOKU_KEYMAP.actions) {
      if (action.id.endsWith('.up') || action.id.endsWith('.down') || action.id.endsWith('.left') || action.id.endsWith('.right')) expect(action.repeat).toBe(true);
    }
  });

  it('binds every action it lists, and no key twice', () => {
    const bound = new Set(SUDOKU_KEYMAP.bindings.map((b) => b.action));
    for (const a of SUDOKU_KEYMAP.actions) expect(bound.has(a.id), a.id).toBe(true);
    const seen = new Map<string, ActionId>();
    for (const b of SUDOKU_KEYMAP.bindings) {
      for (const c of b.chords) {
        const k = JSON.stringify(c);
        expect(seen.get(k), `${k} bound to ${seen.get(k)} and ${b.action}`).toBeUndefined();
        seen.set(k, b.action);
      }
    }
  });
});
