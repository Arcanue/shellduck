/** Pure Hangman rules and the local "Claude guesses" engine. No React, no I/O. */
import { CATEGORIZED, DICTIONARY } from './words.js';

export type Level = 'easy' | 'normal' | 'hard';
export type Rng = () => number;

export const MAX_LIVES = 7;
export const ALPHABET = 'abcdefghijklmnopqrstuvwxyz'.split('');
/** English letters, most common first. */
export const FREQ_ORDER = 'etaoinsrhldcumfpgwybvkxjqz'.split('');

export interface RoundState {
  word: string;
  /** Letters tried so far, in order. */
  guessed: string[];
  /** Wrong whole-word guesses (Claude's mode). */
  wrongWords: string[];
  /** Extra lives lost to hints or wrong word guesses. */
  penalty: number;
  maxLives: number;
  hintUsed: boolean;
}

export type Status = 'playing' | 'won' | 'lost';

export function newRound(word: string, maxLives = MAX_LIVES): RoundState {
  return { word, guessed: [], wrongWords: [], penalty: 0, maxLives, hintUsed: false };
}

export const hitLetters = (s: RoundState): string[] => s.guessed.filter((l) => s.word.includes(l));
export const missLetters = (s: RoundState): string[] => s.guessed.filter((l) => !s.word.includes(l));
export const livesLeft = (s: RoundState): number => Math.max(0, s.maxLives - missLetters(s).length - s.penalty);

export function isSolved(s: RoundState): boolean {
  return [...s.word].every((c) => s.guessed.includes(c));
}

export function status(s: RoundState): Status {
  if (isSolved(s)) return 'won';
  return livesLeft(s) <= 0 ? 'lost' : 'playing';
}

/** The word with unguessed letters as "_". */
export function patternOf(s: RoundState): string {
  return [...s.word].map((c) => (s.guessed.includes(c) ? c : '_')).join('');
}

export interface GuessResult {
  state: RoundState;
  hit: boolean;
  /** How many times the letter occurs in the word. */
  count: number;
  /** The letter was already tried (state unchanged). */
  repeat: boolean;
}

export function guessLetter(s: RoundState, raw: string): GuessResult {
  const letter = raw.toLowerCase();
  if (!/^[a-z]$/.test(letter) || s.guessed.includes(letter) || status(s) !== 'playing') {
    return { state: s, hit: false, count: 0, repeat: s.guessed.includes(letter) };
  }
  const count = [...s.word].filter((c) => c === letter).length;
  return { state: { ...s, guessed: [...s.guessed, letter] }, hit: count > 0, count, repeat: false };
}

/** Guess the whole word. Right: everything is revealed. Wrong: costs one life. */
export function guessWord(s: RoundState, raw: string): { state: RoundState; correct: boolean } {
  const w = raw.toLowerCase();
  if (w === s.word) {
    const guessed = [...s.guessed];
    for (const c of s.word) if (!guessed.includes(c)) guessed.push(c);
    return { state: { ...s, guessed }, correct: true };
  }
  return { state: { ...s, penalty: s.penalty + 1, wrongWords: [...s.wrongWords, w] }, correct: false };
}

/** Reveal one random unrevealed letter. `cost` lives are lost (hard mode). Null if nothing to reveal or not affordable. */
export function revealHint(s: RoundState, rng: Rng, cost: number): { state: RoundState; letter: string } | null {
  if (s.hintUsed || status(s) !== 'playing') return null;
  if (cost > 0 && livesLeft(s) <= cost) return null;
  const hidden = [...new Set([...s.word].filter((c) => !s.guessed.includes(c)))];
  if (hidden.length <= 1) return null; // never hand over the win
  const letter = hidden[Math.floor(rng() * hidden.length)]!;
  return { state: { ...s, guessed: [...s.guessed, letter], hintUsed: true, penalty: s.penalty + cost }, letter };
}

// ---------- input validation ----------

export type Validation = { ok: true; word: string } | { ok: false; error: string };

/** Validate the secret word the human types for Claude to guess (a-z, 3-12 letters). */
export function validateSecret(raw: string): Validation {
  const word = raw.trim().toLowerCase();
  if (word.length < 3) return { ok: false, error: 'Too short: use at least 3 letters.' };
  if (word.length > 12) return { ok: false, error: 'Too long: 12 letters at most.' };
  if (!/^[a-z]+$/.test(word)) return { ok: false, error: 'Letters a-z only, no spaces or digits.' };
  return { ok: true, word };
}

export interface AiWord {
  word: string;
  category: string;
  hint: string;
}

/** Validate a word proposed by the real model (a-z, 4-12 letters). Null if unusable. */
export function validateAiWord(obj: unknown): AiWord | null {
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  if (typeof o.word !== 'string') return null;
  const word = o.word.trim().toLowerCase();
  if (!/^[a-z]{4,12}$/.test(word)) return null;
  const category = typeof o.category === 'string' && o.category.trim() ? o.category.trim().slice(0, 24) : 'Mystery';
  const hint = typeof o.hint === 'string' ? o.hint.trim().slice(0, 90) : '';
  return { word, category, hint };
}

// ---------- local word picker (you guess) ----------

const LEN_RANGE: Record<Level, [number, number]> = { easy: [4, 6], normal: [5, 8], hard: [8, 12] };

export function pickWord(level: Level, used: string[], rng: Rng = Math.random): AiWord {
  const [lo, hi] = LEN_RANGE[level];
  let pool = CATEGORIZED.filter((c) => c.word.length >= lo && c.word.length <= hi && !used.includes(c.word));
  if (pool.length === 0) pool = CATEGORIZED.filter((c) => c.word.length >= lo && c.word.length <= hi);
  const pick = pool[Math.floor(rng() * pool.length)]!;
  return { word: pick.word, category: pick.category, hint: localHint(pick.word, pick.category) };
}

export function localHint(word: string, category: string): string {
  return `${category}, ${word.length} letters, starts with "${word[0]!.toUpperCase()}"`;
}

// ---------- Claude guesses (local engine) ----------

/** Does `word` fit a pattern like "_a__e" given the letters known to be wrong? */
export function matchesPattern(word: string, pattern: string, wrong: string[] = []): boolean {
  if (word.length !== pattern.length) return false;
  const known = new Set([...pattern].filter((c) => c !== '_'));
  for (let i = 0; i < word.length; i++) {
    const w = word[i]!;
    const p = pattern[i]!;
    if (p !== '_') {
      if (w !== p) return false;
    } else if (known.has(w) || wrong.includes(w)) {
      return false; // a revealed letter would have shown here; a wrong letter can't be here
    }
  }
  return true;
}

export interface GuessView {
  pattern: string;
  guessed: string[];
  wrongWords: string[];
  lives: number;
}

export function viewOf(s: RoundState): GuessView {
  return { pattern: patternOf(s), guessed: s.guessed, wrongWords: s.wrongWords, lives: livesLeft(s) };
}

export function filterCandidates(dict: string[], view: GuessView): string[] {
  const wrong = view.guessed.filter((l) => !view.pattern.includes(l));
  return dict.filter((w) => !view.wrongWords.includes(w) && matchesPattern(w, view.pattern, wrong));
}

/** For each unguessed letter: how many candidate words contain it. */
export function letterScores(cands: string[], guessed: string[]): Map<string, number> {
  const scores = new Map<string, number>();
  for (const l of ALPHABET) if (!guessed.includes(l)) scores.set(l, 0);
  for (const w of cands) for (const l of new Set(w)) if (scores.has(l)) scores.set(l, scores.get(l)! + 1);
  return scores;
}

export type Guess = { kind: 'letter'; value: string } | { kind: 'word'; value: string };

/** Letters ranked best-first: by candidate coverage, ties broken by English frequency. */
export function rankLetters(cands: string[], guessed: string[]): string[] {
  const scores = letterScores(cands, guessed);
  return [...scores.keys()].sort(
    (a, b) => scores.get(b)! - scores.get(a)! || FREQ_ORDER.indexOf(a) - FREQ_ORDER.indexOf(b),
  );
}

/** Claude's local move. It never sees the secret word, only what the human has revealed. */
export function chooseGuess(view: GuessView, level: Level, dict: string[] = DICTIONARY, rng: Rng = Math.random): Guess {
  const cands = filterCandidates(dict, view);
  if (cands.length === 1) return { kind: 'word', value: cands[0]! };
  const ranked = rankLetters(cands, view.guessed);
  const unguessed = ALPHABET.filter((l) => !view.guessed.includes(l));
  if (cands.length === 0) {
    // Word not in the dictionary: fall back to plain English letter frequency.
    return { kind: 'letter', value: FREQ_ORDER.find((l) => unguessed.includes(l)) ?? unguessed[0]! };
  }
  if (level === 'easy') {
    const r = rng();
    if (r < 0.3) return { kind: 'letter', value: unguessed[Math.floor(rng() * unguessed.length)]! };
    if (r < 0.55) return { kind: 'letter', value: FREQ_ORDER.find((l) => unguessed.includes(l))! };
  } else if (level === 'normal' && rng() < 0.15) {
    const top = ranked.slice(0, 3);
    return { kind: 'letter', value: top[Math.floor(rng() * top.length)]! };
  }
  // Hard (and the default path): optimal over the filtered words. A letter that appears in no candidate is a wasted guess.
  return { kind: 'letter', value: ranked[0]! };
}
