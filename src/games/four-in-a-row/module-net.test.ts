import { describe, expect, it } from 'vitest';

import { turnMatch } from '../../net/games/testkit.js';
import fourInARow from './engine.js';
import { FIAR_NET } from './module-net.js';

const discs = (s: { board: readonly number[] }): number => s.board.filter((c) => c !== 0).length;

describe('Four in a Row with a friend', () => {
  it('Enter drops at the cursor, which only its owner sees; the disc falls on both screens', () => {
    const t = turnMatch(fourInARow, FIAR_NET);
    const [a, b] = t.screens as [(typeof t.screens)[0], (typeof t.screens)[0]];
    a.input({ kind: 'move', dir: 'right' });
    a.input({ kind: 'move', dir: 'right' });
    t.run(2);
    expect(a.state.cursor[0]).toBe(5);
    expect(b.state.cursor[0]).toBe(3);
    a.input({ kind: 'confirm' });
    expect(t.runUntil(() => [a, b].every((s) => discs(s.state) === 1))).toBe(true);
    expect(b.state.board[5 * 7 + 5]).toBe(1);
    expect(b.waitingFor).toEqual([1]);
  });

  it('a full column takes nothing, and a move out of turn is dropped', () => {
    const t = turnMatch(fourInARow, FIAR_NET);
    for (let i = 0; i < 6; i++) {
      // The one who waits tries too.
      t.screens[1 - (i % 2)]!.input({ kind: 'drop', col: 1 });
      t.screens[i % 2]!.input({ kind: 'drop', col: 0 });
      expect(t.runUntil(() => t.screens.every((s) => discs(s.state) === i + 1 && s.waitingFor.length > 0)), `disc ${i}`).toBe(true);
    }
    t.screens[0]!.input({ kind: 'drop', col: 0 });
    t.run(60);
    expect(t.screens.map((s) => discs(s.state))).toEqual([6, 6]);
    expect(t.links.every((l) => l.ended === undefined)).toBe(true);
  });

  it('the friend opens the rematch', () => {
    const t = turnMatch(fourInARow, FIAR_NET, { round: 1 });
    expect(t.screens.map((s) => s.waitingFor)).toEqual([[1], [1]]);
  });
});
