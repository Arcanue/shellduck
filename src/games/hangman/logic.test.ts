import { describe, expect, it } from 'vitest';
import {
  chooseGuess,
  filterCandidates,
  guessLetter,
  guessWord,
  livesLeft,
  matchesPattern,
  newRound,
  patternOf,
  pickWord,
  rankLetters,
  revealHint,
  status,
  validateAiWord,
  validateSecret,
  viewOf,
  type RoundState,
} from './logic.js';
import { CATEGORIZED, DICTIONARY } from './words.js';

const play = (s: RoundState, letters: string) => [...letters].reduce((st, l) => guessLetter(st, l).state, s);

describe('word lists', () => {
  it('are big and clean', () => {
    expect(CATEGORIZED.length).toBeGreaterThanOrEqual(300);
    expect(DICTIONARY.length).toBeGreaterThanOrEqual(1500);
    expect(DICTIONARY.every((w) => /^[a-z]{3,12}$/.test(w))).toBe(true);
    expect(new Set(DICTIONARY).size).toBe(DICTIONARY.length);
  });
  it('picks words by level length', () => {
    for (let i = 0; i < 30; i++) {
      expect(pickWord('easy', []).word.length).toBeLessThanOrEqual(6);
      expect(pickWord('hard', []).word.length).toBeGreaterThanOrEqual(8);
    }
  });
});

describe('round state', () => {
  it('reveals matches and counts', () => {
    const r = guessLetter(newRound('apple'), 'p');
    expect(r.hit).toBe(true);
    expect(r.count).toBe(2);
    expect(patternOf(r.state)).toBe('_pp__');
  });
  it('ignores repeats and costs a life per miss', () => {
    let s = guessLetter(newRound('apple'), 'z').state;
    expect(livesLeft(s)).toBe(6);
    const again = guessLetter(s, 'z');
    expect(again.repeat).toBe(true);
    expect(livesLeft(again.state)).toBe(6);
    s = again.state;
  });
  it('detects win and loss', () => {
    expect(status(play(newRound('cat'), 'cat'))).toBe('won');
    expect(status(play(newRound('cat'), 'zxqjvkw'))).toBe('lost');
    expect(status(play(newRound('cat'), 'zxqjvk'))).toBe('playing');
  });
  it('stops accepting guesses once over', () => {
    const lost = play(newRound('cat'), 'zxqjvkw');
    expect(guessLetter(lost, 'c').state).toBe(lost);
  });
  it('word guesses', () => {
    const ok = guessWord(newRound('cat'), 'cat');
    expect(ok.correct).toBe(true);
    expect(status(ok.state)).toBe('won');
    const bad = guessWord(newRound('cat'), 'dog');
    expect(bad.correct).toBe(false);
    expect(livesLeft(bad.state)).toBe(6);
  });
  it('hints reveal one letter, once, and may cost a life', () => {
    const h = revealHint(newRound('planet'), () => 0, 1)!;
    expect(h.state.guessed).toHaveLength(1);
    expect(livesLeft(h.state)).toBe(6);
    expect(revealHint(h.state, () => 0, 1)).toBeNull();
    const free = revealHint(newRound('planet'), () => 0.5, 0)!;
    expect(livesLeft(free.state)).toBe(7);
  });
});

describe('validation', () => {
  it('accepts a-z 3-12 letters', () => {
    expect(validateSecret(' Banana ')).toEqual({ ok: true, word: 'banana' });
    expect(validateSecret('ab').ok).toBe(false);
    expect(validateSecret('abcdefghijklm').ok).toBe(false);
    expect(validateSecret('ab1').ok).toBe(false);
    expect(validateSecret('two words').ok).toBe(false);
  });
  it('validates words from the real model', () => {
    expect(validateAiWord({ word: 'Planet', category: 'Space', hint: 'Mars is one' })?.word).toBe('planet');
    expect(validateAiWord({ word: 'cat' })).toBeNull();
    expect(validateAiWord({ word: 'ice-cream' })).toBeNull();
    expect(validateAiWord({ word: 'abcdefghijklm' })).toBeNull();
    expect(validateAiWord(null)).toBeNull();
  });
});

describe('pattern matching', () => {
  it('matches revealed letters in place', () => {
    expect(matchesPattern('apple', '_pp__')).toBe(true);
    expect(matchesPattern('apply', '_pp__')).toBe(true);
    expect(matchesPattern('abbey', '_pp__')).toBe(false);
    expect(matchesPattern('app', '_pp__')).toBe(false);
  });
  it('a revealed letter cannot hide in a blank', () => {
    expect(matchesPattern('pappy', '_pp__')).toBe(false);
    expect(matchesPattern('apple', 'a____')).toBe(true);
    expect(matchesPattern('abate', 'a____')).toBe(false);
  });
  it('excludes wrong letters', () => {
    expect(matchesPattern('apple', '_pp__', ['e'])).toBe(false);
    expect(matchesPattern('apply', '_pp__', ['e'])).toBe(true);
  });
});

describe("Claude's guesser", () => {
  const dict = ['cat', 'car', 'cab', 'dog', 'cap'];
  it('filters candidates from the view only', () => {
    const s = play(newRound('cat'), 'cz');
    expect(filterCandidates(dict, viewOf(s))).toEqual(['cat', 'car', 'cab', 'cap'].filter((w) => w[0] === 'c'));
  });
  it('ranks by coverage with frequency tie-break', () => {
    expect(rankLetters(['cat', 'car', 'cab'], [])[0]).toBe('a');
    expect(rankLetters(['cat', 'car', 'cab'], ['a', 'c'])[0]).toBe('t'); // tie t/r/b -> most frequent
  });
  it('narrows: each guess strictly shrinks the candidate set', () => {
    let s = newRound('planet');
    let prev = filterCandidates(DICTIONARY, viewOf(s)).length;
    for (let i = 0; i < 4 && status(s) === 'playing'; i++) {
      const g = chooseGuess(viewOf(s), 'hard', DICTIONARY, () => 0.5);
      if (g.kind === 'word') break;
      s = guessLetter(s, g.value).state;
      const now = filterCandidates(DICTIONARY, viewOf(s)).length;
      expect(now).toBeLessThan(prev);
      prev = now;
    }
  });
  it('guesses the word once one candidate remains', () => {
    const s = play(newRound('dog'), 'd');
    expect(chooseGuess(viewOf(s), 'hard', dict, () => 0.5)).toEqual({ kind: 'word', value: 'dog' });
  });
  it('a wrong word guess is not repeated', () => {
    const w = guessWord(newRound('cap'), 'cat').state;
    expect(filterCandidates(dict, viewOf(w))).not.toContain('cat');
  });
  it('falls back to English frequency for unknown words', () => {
    const g = chooseGuess(viewOf(newRound('qzxqz')), 'hard', ['cat'], () => 0.5);
    expect(g).toEqual({ kind: 'letter', value: 'e' });
  });
  it('hard Claude solves most dictionary words within 7 misses', () => {
    let wins = 0;
    const sample = DICTIONARY.filter((_, i) => i % 40 === 0);
    for (const word of sample) {
      let s = newRound(word);
      let guard = 0;
      while (status(s) === 'playing' && guard++ < 40) {
        const g = chooseGuess(viewOf(s), 'hard', DICTIONARY, () => 0.5);
        s = g.kind === 'letter' ? guessLetter(s, g.value).state : guessWord(s, g.value).state;
      }
      if (status(s) === 'won') wins++;
    }
    expect(wins / sample.length).toBeGreaterThan(0.85);
  });
});
