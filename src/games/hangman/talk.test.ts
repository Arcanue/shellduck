/** What the opponent has to say about Hangman, in both roles (seat 0 is the player, seat 1 talks). */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { initHm, stepHm, type HmGame } from './module-state.js';
import { HM_LINES as L, hmTalk } from './talk.js';

const talk = (st: HmGame): TalkCue => hmTalk(st, 1)!;
const guess = (st: HmGame, letters: string): void => {
  for (const letter of letters) stepHm(st, [{ player: st.guesser, input: { kind: 'guess', letter } }]);
};
/** A round in which the talker set the word (or, with `role: 'set'`, the player did). */
function round(options: { role?: 'set' } = {}): HmGame {
  const st = initHm(3, { options });
  stepHm(st, [{ player: 1 - st.guesser, input: { kind: 'pick', index: 0 } }]);
  return st;
}
const right = (st: HmGame): string[] => [...new Set(st.secret)];
const wrong = (st: HmGame): string[] => [...'zqxjvkwbfg'].filter((c) => !st.secret.includes(c));

describe('hangman talk, as the one who set the word', () => {
  it('chooses a word and says that it has one', () => {
    const st = initHm(3, {});
    expect(talk(st)).toMatchObject({ mood: 'greet', lines: L.choosing });
    expect(talk(st).thinking).toBeDefined();
    const set = talk(round());
    expect(set).toMatchObject({ lines: L.set, big: true });
    expect(set.thinking).toBeUndefined();
  });

  it('knows a hit, a miss, the last balloon and the last letter', () => {
    const st = round();
    guess(st, wrong(st)[0]!);
    expect(talk(st)).toMatchObject({ mood: 'took', lines: L.miss, words: { L: wrong(st)[0]!.toUpperCase() } });
    guess(st, right(st)[0]!);
    expect(talk(st).mood).toBe('lost');
    guess(st, wrong(st).slice(1, 6).join(''));
    expect(talk(st)).toMatchObject({ mood: 'threat', big: true, lines: L.low });
  });

  it('never has the word in what it says before the round is over', () => {
    const st = round();
    for (const c of [...wrong(st).slice(0, 2), ...right(st)]) {
      const cue = talk(st);
      expect(JSON.stringify(cue)).not.toContain(st.secret);
      if (st.phase === 'guess') guess(st, c);
    }
    expect(st.phase).toBe('over');
    expect(talk(st)).toMatchObject({ mood: 'loss', big: true, lines: L.solved, words: { word: st.secret } });
    const sunk = round();
    guess(sunk, wrong(sunk).slice(0, 7).join(''));
    expect(talk(sunk)).toMatchObject({ mood: 'win', lines: L.sunk });
  });
});

describe('hangman talk, as the one who guesses', () => {
  it('waits for the word, thinks before every letter, and takes it well or badly', () => {
    const st = initHm(3, { options: { role: 'set' } });
    expect(talk(st)).toMatchObject({ lines: L.waiting });
    expect(talk(st).thinking).toBeUndefined();
    const set = round({ role: 'set' });
    expect(talk(set)).toMatchObject({ lines: L.start });
    expect(talk(set).thinking).toBeDefined();
    guess(set, right(set)[0]!);
    expect(talk(set)).toMatchObject({ mood: 'took', lines: L.gotOne });
    guess(set, wrong(set)[0]!);
    expect(talk(set)).toMatchObject({ mood: 'lost', lines: L.lostOne });
    guess(set, right(set).join(''));
    expect(talk(set)).toMatchObject({ mood: 'win', lines: L.guessed });
  });
});
