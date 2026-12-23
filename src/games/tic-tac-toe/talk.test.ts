/** What the opponent has to say about Tic-Tac-Toe, from real rounds (seat 0 is the player, seat 1 talks). */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, DOOR_OPEN, I_BLOCK, I_FORK, I_THREATEN, LOST, ONE_OF_TWO, WON, YOU_BLOCK, YOU_FORK, YOU_THREATEN } from '../../engine/util/talk-lines.js';
import { NEXT_DELAY, initTtt, stepTtt, type TttGame } from './module-state.js';
import { TTT_LINES as L, tttTalk } from './talk.js';

/** A round with these cells taken in turn (0 top left … 8 bottom right). */
function round(...cells: number[]): TttGame {
  const st = initTtt(1, {});
  for (const cell of cells) stepTtt(st, [{ player: st.turn, input: { kind: 'place', cell } }]);
  return st;
}
const talk = (...cells: number[]): TalkCue => tttTalk(round(...cells), 1)!;

describe('tic-tac-toe talk', () => {
  it('greets, and looks at the first mark', () => {
    expect(talk()).toMatchObject({ mood: 'greet', big: true, lines: L.greet });
    expect(talk().thinking).toBeUndefined();
    expect(talk(4)).toMatchObject({ lines: L.middle });
    expect(talk(0)).toMatchObject({ lines: L.corner });
    expect(talk(1)).toMatchObject({ lines: L.edge });
    expect(talk(4).thinking!.pace).toBeGreaterThan(0);
  });

  it('knows two in a row, a block, a fork and an open door, on either side', () => {
    expect(talk(4, 0, 2)).toMatchObject({ mood: 'threatened', lines: YOU_THREATEN });
    expect(talk(4, 0, 2, 6)).toMatchObject({ mood: 'took', big: true, lines: I_BLOCK });
    // 6 blocked, and now 0 and 6 want 3: the player takes it.
    expect(talk(4, 0, 2, 6, 3)).toMatchObject({ mood: 'lost', big: true, lines: YOU_BLOCK });
    expect(talk(4, 0, 2, 6, 8)).toMatchObject({ mood: 'blunder', big: true, lines: DOOR_OPEN });
    // The middle and two corners: 3 and 2 both win.
    expect(talk(4, 1, 0, 8, 6)).toMatchObject({ mood: 'threatened', big: true, lines: YOU_FORK });
    expect(talk(4, 0, 7, 1)).toMatchObject({ mood: 'took', lines: I_BLOCK });
    expect(talk(5, 0, 7, 1)).toMatchObject({ mood: 'threat', lines: I_THREATEN });
    expect(talk(1, 0, 5, 8, 4, 3, 7)).toMatchObject({ mood: 'loss' });
    expect(talk(1, 4, 3, 8, 0, 6)).toMatchObject({ mood: 'took', lines: I_BLOCK });
    expect(talk(1, 0, 3, 8, 7, 4)).toMatchObject({ mood: 'win' });
    // It takes one of the player's two places: still a block, though it cannot help.
    expect(talk(4, 1, 0, 8, 6, 3)).toMatchObject({ mood: 'took', lines: I_BLOCK });
    expect(talk(1, 8, 3, 6, 5, 4)).toMatchObject({ mood: 'threat', big: true, lines: I_FORK });
    // The player had no way to stop both, so nobody says that a door was left open.
    expect(talk(1, 8, 3, 6, 5, 4, 7)).toMatchObject({ mood: 'threat', big: true, lines: ONE_OF_TWO });
  });

  it('knows a move that gave the round away before anybody threatens', () => {
    // An edge, then the far corner: the other side can force a win from here.
    const slips = [0, 1, 2, 3, 4, 5, 6, 7, 8].flatMap((a) => [0, 1, 2, 3, 4, 5, 6, 7, 8].flatMap((b) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map((c) => [a, b, c]))).filter(([a, b, c]) => a !== b && b !== c && a !== c);
    const said = slips.map((s) => talk(...s)).filter((c) => c.lines === L.slip);
    expect(said.length).toBeGreaterThan(0);
    for (const c of said) expect(c).toMatchObject({ mood: 'blunder', big: true });
  });

  it('says how it ended, with the rounds won, and greets the next round', () => {
    const lost = round(0, 3, 1, 4, 2);
    expect(tttTalk(lost, 1)).toMatchObject({ mood: 'loss', big: true, lines: LOST, words: { yours: '1', mine: '0' } });
    expect(talk(0, 3, 1, 4, 8, 5)).toMatchObject({ mood: 'win', lines: WON, words: { mine: '1' } });
    expect(talk(0, 4, 8, 1, 7, 6, 2, 5, 3)).toMatchObject({ mood: 'draw', lines: L.draw });
    for (let i = 0; i <= NEXT_DELAY; i++) stepTtt(lost, []);
    stepTtt(lost, [{ player: 0, input: { kind: 'next' } }]);
    expect(tttTalk(lost, 1)).toMatchObject({ id: '1:0', mood: 'greet', lines: AGAIN, words: { round: '2' } });
  });
});
