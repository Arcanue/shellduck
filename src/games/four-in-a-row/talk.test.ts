/** What the opponent has to say about Four in a Row, from real rounds (seat 0 is the player, seat 1 talks). */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, DOOR_OPEN, I_BLOCK, I_FORK, I_THREATEN, LOST, ONE_OF_TWO, WON, YOU_BLOCK, YOU_FORK, YOU_THREATEN } from '../../engine/util/talk-lines.js';
import { NEXT_DELAY, initFiar, stepFiar, type FiarGame } from './module-state.js';
import { FIAR_LINES as L, fiarTalk } from './talk.js';

/** A round with discs dropped in turn into these columns (0–6). */
function round(cols: readonly number[]): FiarGame {
  const st = initFiar(1, {});
  for (const col of cols) stepFiar(st, [{ player: st.turn, input: { kind: 'drop', col } }]);
  return st;
}
const talk = (...cols: number[]): TalkCue => fiarTalk(round(cols), 1)!;

describe('four in a row talk', () => {
  it('greets, and looks at the first disc', () => {
    expect(talk()).toMatchObject({ mood: 'greet', big: true, lines: L.greet });
    expect(talk(3)).toMatchObject({ lines: L.middle, big: true });
    expect(talk(0)).toMatchObject({ lines: L.edge, big: true });
    expect(talk(3).thinking!.pace).toBeGreaterThan(0);
    expect(talk(3, 3).thinking).toBeUndefined();
  });

  it('knows three in a row, a block, a fork and an open door, on either side', () => {
    // Three in column 0: one place wins.
    expect(talk(0, 6, 0, 5, 0)).toMatchObject({ mood: 'threatened', lines: YOU_THREATEN });
    expect(talk(0, 6, 0, 5, 0, 0)).toMatchObject({ mood: 'took', big: true, lines: I_BLOCK });
    // Three on the floor with both ends free.
    expect(talk(2, 2, 3, 3, 4)).toMatchObject({ mood: 'threatened', big: true, lines: YOU_FORK });
    // The same for the one who talks.
    expect(talk(0, 6, 1, 6, 0, 6)).toMatchObject({ mood: 'threat', lines: I_THREATEN });
    expect(talk(0, 6, 1, 6, 0, 6, 6)).toMatchObject({ mood: 'lost', big: true, lines: YOU_BLOCK });
    expect(talk(0, 6, 1, 6, 0, 6, 1)).toMatchObject({ mood: 'blunder', big: true, lines: DOOR_OPEN });
    expect(talk(0, 2, 0, 3, 6, 4)).toMatchObject({ mood: 'threat', big: true, lines: I_FORK });
    // The player can stop one of the two: nobody says that a door was left open.
    expect(talk(0, 2, 0, 3, 6, 4, 1)).toMatchObject({ mood: 'threat', big: true, lines: ONE_OF_TWO });
  });

  it('sees who can force it from here', () => {
    // Nobody has three yet, but the search finds a win that cannot be stopped: the player's, then its own.
    expect(talk(1, 3, 3, 6, 1, 5, 0, 2, 4, 5, 3)).toMatchObject({ mood: 'threatened', big: true, lines: L.doomed });
    expect(talk(2, 3, 5, 2, 1, 0, 6, 2, 4, 3)).toMatchObject({ mood: 'threat', big: true, lines: L.mating });
    expect(talk(4, 6, 4, 0, 3)).toMatchObject({ mood: 'strong', lines: L.good });
    // The one who talks has two on the floor, free on both sides, and the player looks away.
    const slip = talk(0, 2, 0, 3, 6);
    expect(slip).toMatchObject({ mood: 'blunder', big: true, lines: L.slip });
  });

  it('says how it ended, with the rounds won, and greets the next round', () => {
    const lost = round([0, 6, 0, 6, 0, 6, 0]);
    expect(fiarTalk(lost, 1)).toMatchObject({ mood: 'loss', big: true, lines: LOST, words: { yours: '1' } });
    expect(talk(0, 6, 0, 6, 1, 6, 1, 6)).toMatchObject({ mood: 'win', lines: WON, words: { mine: '1' } });
    for (let i = 0; i <= NEXT_DELAY + 10; i++) stepFiar(lost, []);
    stepFiar(lost, [{ player: 0, input: { kind: 'next' } }]);
    expect(fiarTalk(lost, 1)).toMatchObject({ mood: 'greet', lines: AGAIN, words: { round: '2' } });
  });

  it('works a position out once', () => {
    const st = round([3, 3, 2]);
    expect(fiarTalk(st, 1)).toBe(fiarTalk(st, 1));
  });
});
