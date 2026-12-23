/** What the opponent has to say about Rock Paper Scissors (seat 0 is the player, seat 1 talks). */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { LOST, WON } from '../../engine/util/talk-lines.js';
import { initRps, stepRps, type RpsGame } from './module-state.js';
import { RPS_LINES as L, rpsTalk } from './talk.js';

const [ROCK, PAPER, SCISSORS] = [0, 1, 2] as const;
const talk = (st: RpsGame): TalkCue => rpsTalk(st, 1)!;

/** Both throw, and the count runs until the hands are out. */
function throwBoth(st: RpsGame, you: number, it: number): void {
  for (let i = 0; i < 400 && st.phase !== 'choose'; i++) stepRps(st, []);
  stepRps(st, [{ player: 0, input: { kind: 'throw', move: you } }, { player: 1, input: { kind: 'throw', move: it } }]);
  for (let i = 0; i < 400 && (st.phase === 'choose' || st.phase === 'count'); i++) stepRps(st, []);
}
const untilChoose = (st: RpsGame): void => {
  for (let i = 0; i < 400 && st.phase !== 'choose'; i++) stepRps(st, []);
};

describe('rock paper scissors talk', () => {
  it('greets while it chooses, and never says what it chose', () => {
    const st = initRps(1, {});
    expect(talk(st)).toMatchObject({ mood: 'greet', lines: L.greet });
    expect(talk(st).thinking).toBeDefined();
    // The same words whatever it holds: a cue made from the secret would differ.
    const cues = [ROCK, PAPER, SCISSORS].map((move) => {
      const s = initRps(1, {});
      throwBoth(s, ROCK, PAPER);
      untilChoose(s);
      stepRps(s, [{ player: 1, input: { kind: 'throw', move } }]);
      return talk(s);
    });
    expect(cues[0]!.lines).toBe(L.chosen);
    expect(cues[0]!.thinking).toBeUndefined();
    expect(cues[1]).toEqual(cues[0]);
    expect(cues[2]).toEqual(cues[0]);
  });

  it('knows who won the round and with what', () => {
    const st = initRps(1, {});
    throwBoth(st, ROCK, PAPER);
    expect(talk(st)).toMatchObject({ mood: 'took', big: true, lines: expect.arrayContaining([...L.iWinPaper]) });
    throwBoth(st, ROCK, SCISSORS);
    expect(talk(st)).toMatchObject({ mood: 'lost', big: true, lines: L.youWin });
    throwBoth(st, ROCK, ROCK);
    expect(talk(st)).toMatchObject({ lines: L.tie });
    throwBoth(st, PAPER, PAPER);
    throwBoth(st, PAPER, PAPER);
    expect(talk(st)).toMatchObject({ lines: L.ties, words: { ties: '3' } });
  });

  it('notices habits, from throws everybody saw', () => {
    const st = initRps(1, {});
    for (const it of [PAPER, SCISSORS, ROCK]) throwBoth(st, ROCK, it);
    untilChoose(st);
    stepRps(st, [{ player: 1, input: { kind: 'throw', move: PAPER } }]);
    expect(talk(st)).toMatchObject({ lines: L.streak, words: { throw: 'Rock' } });
  });

  it('feels match point, and the end', () => {
    const st = initRps(1, {});
    throwBoth(st, ROCK, PAPER);
    throwBoth(st, ROCK, PAPER);
    untilChoose(st);
    expect(talk(st)).toMatchObject({ mood: 'threat', lines: L.myPoint });
    throwBoth(st, ROCK, PAPER);
    expect(st.phase).toBe('over');
    expect(talk(st)).toMatchObject({ mood: 'win', lines: WON, words: { mine: '1' } });
    const other = initRps(1, {});
    for (let i = 0; i < 3; i++) throwBoth(other, PAPER, ROCK);
    expect(talk(other)).toMatchObject({ mood: 'loss', lines: LOST, words: { yours: '1' } });
  });
});
