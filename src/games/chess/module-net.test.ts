import { describe, expect, it } from 'vitest';

import { turnMatch } from '../../net/games/testkit.js';
import chess from './engine.js';
import { parseSq } from './logic.js';
import { CHESS_NET } from './module-net.js';
import { BUTTONS, type ChessInput } from './module-state.js';

type Match = ReturnType<typeof open>;
const open = (options = {}) => turnMatch(chess, CHESS_NET, options);
const played = (t: Match): number[] => t.screens.map((s) => s.state.moves.length);
/** `side` types a move as on the keyboard ("e4", "Qh5"). */
function type(t: Match, side: number, move: string): void {
  const before = t.screens[side]!.state.moves.length;
  for (const c of move) t.screens[side]!.input({ kind: 'type', text: c });
  t.run(2);
  t.screens[side]!.input({ kind: 'confirm' });
  expect(t.runUntil(() => t.screens.every((s) => s.state.moves.length === before + 1 && s.waitingFor.length > 0 || s.over), 600), move).toBe(true);
}
const pointer = (press: 'down' | 'drag' | 'up', square: string): ChessInput => ({ kind: 'pointer', press, cell: parseSq(square), opt: -1, btn: -1 });

describe('Chess with a friend', () => {
  it('starts on the board: no setup, no clock, the host is white; the colours change for the rematch', () => {
    const t = open();
    for (const s of t.screens) expect(s.state).toMatchObject({ phase: 'play', whiteSeat: 0 });
    expect(t.screens[0]!.state.setup.clock).toBe(0);
    expect(open({ round: 1 }).screens.map((s) => [s.state.whiteSeat, s.waitingFor])).toEqual([[1, [1]], [1, [1]]]);
  });

  it('a piece is dragged or typed; what is in the hand or half typed stays on this screen', () => {
    const t = open();
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    a.input(pointer('down', 'e2'));
    a.input(pointer('drag', 'e4'));
    t.run(10);
    expect(a.state.selected[0]).toBe(parseSq('e2'));
    expect(b.state.selected[0]).toBe(-1);
    expect(played(t)).toEqual([0, 0]);
    a.input(pointer('up', 'e4'));
    expect(t.runUntil(() => played(t).every((n) => n === 1), 600)).toBe(true);
    type(t, 1, 'e5');
    expect(played(t)).toEqual([2, 2]);
  });

  it('a press and its release between two steps are one move', () => {
    const t = open();
    t.screens[0]!.input(pointer('down', 'g1'));
    t.screens[0]!.input(pointer('up', 'f3'));
    expect(t.runUntil(() => played(t).every((n) => n === 1), 600)).toBe(true);
    expect(t.screens.map((s) => s.stats)).toEqual([{ played: 1, corrected: 0 }, { played: 1, corrected: 0 }]);
  });

  it("the scholar's mate, and the card can say why it ended", () => {
    const t = open();
    for (const [i, move] of ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7'].entries()) type(t, i % 2, move);
    expect(t.runUntil(() => t.links.every((l) => l.ended !== undefined), 600)).toBe(true);
    expect(t.links[1]!.ended).toMatchObject({ reason: 'finished', winner: 0 });
    expect(t.screens.map((s) => s.ending?.())).toEqual(['Checkmate.', 'Checkmate.']);
  });

  it('resigning takes two presses, by key or button; there is no taking back', () => {
    const t = open();
    type(t, 0, 'e4');
    t.screens[0]!.input({ kind: 'undo' });
    t.screens[1]!.input({ kind: 'undo' });
    t.run(30);
    expect(played(t)).toEqual([1, 1]);
    t.screens[1]!.input({ kind: 'resign' });
    t.run(2);
    expect(t.links[1]!.ended).toBeUndefined();
    t.screens[1]!.input({ kind: 'pointer', press: 'down', cell: -1, opt: -1, btn: BUTTONS.indexOf('resign') });
    t.run(10);
    expect(t.links[0]!.ended).toMatchObject({ reason: 'forfeit', winner: 0 });
  });
});
