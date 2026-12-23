/**
 * The engine game's word data: the secret words (the categorised list in words.ts), the guessing
 * dictionary indexed by length, and the pure measures built on them. Everything is local and fixed:
 * no network, no clock, no randomness (the caller's seeded RNG picks). The lists and their order are
 * part of the simulation ABI (meta.ts `HM_SIM_ABI`): offers index into `SECRETS`.
 *
 * Only the word lists are shared with the classic game (words.ts, plain data).
 */

import { CATEGORIZED, DICTIONARY } from './words.js';

/** a to z. */
export const ALPHABET: readonly string[] = Object.freeze('abcdefghijklmnopqrstuvwxyz'.split(''));
/** The letters from the most to the least common in English text. */
export const FREQ_ORDER: readonly string[] = Object.freeze('etaoinsrhldcumfpgwybvkxjqz'.split(''));

/** A word a setter may choose, with its category. */
export interface Secret {
  readonly word: string;
  readonly category: string;
}

/** Every secret word, in list order (4 to 12 letters, a–z, unique). */
export const SECRETS: readonly Secret[] = Object.freeze(CATEGORIZED.map((c) => Object.freeze({ word: c.word, category: c.category })));

const SECRET_INDEX: ReadonlyMap<string, number> = new Map(SECRETS.map((s, i) => [s.word, i]));

/** The index of `word` in `SECRETS`, or -1. */
export function secretIndex(word: string): number {
  return SECRET_INDEX.get(word) ?? -1;
}

/** The category of a secret word, or '' when it is not one. */
export function categoryOf(word: string): string {
  const i = SECRET_INDEX.get(word);
  return i === undefined ? '' : SECRETS[i]!.category;
}

/** Longest and shortest secret, for layouts and save checks. */
export const MAX_WORD = 12;
export const MIN_WORD = 4;

/** The guessing dictionary, by word length (index = length), in list order. */
const BY_LENGTH: readonly (readonly string[])[] = (() => {
  const out: string[][] = Array.from({ length: MAX_WORD + 1 }, () => []);
  for (const w of DICTIONARY) if (w.length <= MAX_WORD) out[w.length]!.push(w);
  return Object.freeze(out.map((list) => Object.freeze(list)));
})();

const A = 97;
/** Rank of each letter (a = 0) in English frequency order: 0 for the most common. */
const FREQ_RANK: readonly number[] = Object.freeze(ALPHABET.map((l) => FREQ_ORDER.indexOf(l)));
const bit = (letter: string): number => 1 << (letter.charCodeAt(0) - A);

/** The letters of `text` as a 26-bit set (anything but a–z is ignored). */
export function letterMask(text: string): number {
  let m = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) - A;
    if (c >= 0 && c < 26) m |= 1 << c;
  }
  return m;
}

/**
 * The dictionary words that fit what a guesser can see: `pattern` ('_' for a hidden letter) and the
 * letters known to be wrong. A hidden position cannot hold a revealed letter (it would show) or a
 * wrong one. Works from the public view alone: it never needs the secret.
 */
export function fittingWords(pattern: string, wrong: string): string[] {
  const list = BY_LENGTH[pattern.length];
  if (list === undefined) return [];
  const banned = letterMask(pattern) | letterMask(wrong);
  const out: string[] = [];
  outer: for (const word of list) {
    for (let i = 0; i < word.length; i++) {
      const p = pattern[i]!;
      if (p === '_') {
        if ((banned & bit(word[i]!)) !== 0) continue outer;
      } else if (p !== word[i]) continue outer;
    }
    out.push(word);
  }
  return out;
}

/** One letter a guesser may try, with how many fitting words contain it. */
export interface LetterOdds {
  readonly letter: string;
  /** Fitting words that contain the letter. */
  readonly count: number;
  /** `count` as a share of the fitting words (0 when none fit). */
  readonly share: number;
}

/**
 * The untried letters, best first: by how many fitting words contain each (letter frequency among
 * the words still possible), ties by plain English frequency. With no fitting word the order is
 * English frequency alone.
 */
export function letterOdds(pattern: string, guessed: string, wrong: string): LetterOdds[] {
  const fits = fittingWords(pattern, wrong);
  const tried = letterMask(guessed);
  // For each untried letter, the fitting words that contain it (a word counts once per letter).
  const counts = new Array<number>(26).fill(0);
  for (const word of fits) {
    let m = letterMask(word) & ~tried;
    while (m !== 0) {
      const low = m & -m;
      const i = 31 - Math.clz32(low);
      counts[i] = counts[i]! + 1;
      m ^= low;
    }
  }
  const order: number[] = [];
  for (let i = 0; i < 26; i++) if ((tried & (1 << i)) === 0) order.push(i);
  order.sort((a, b) => counts[b]! - counts[a]! || FREQ_RANK[a]! - FREQ_RANK[b]!);
  return order.map((i) => ({ letter: String.fromCharCode(A + i), count: counts[i]!, share: fits.length === 0 ? 0 : counts[i]! / fits.length }));
}

/**
 * How hard a word is to guess: the misses a guesser makes who tries letters in plain English
 * frequency order until the word is complete. Short words with rare letters score high.
 */
export function toughness(word: string): number {
  let left = letterMask(word);
  let misses = 0;
  for (const l of FREQ_ORDER) {
    if (left === 0) break;
    const b = bit(l);
    if ((left & b) !== 0) left &= ~b;
    else misses++;
  }
  return misses;
}

/** `toughness` scaled to 0..1 (14 or more misses count as 1). */
export function toughnessScore(word: string): number {
  return Math.min(1, toughness(word) / 14);
}

/**
 * `toughness` as a rank from 1 (gentle) to 5 (fiendish), for the setter's word list. The steps sit
 * at roughly even shares of the secret words: up to 6 misses, 7–9, 10–12, 13–15, 16 or more.
 */
export function toughnessRank(word: string): 1 | 2 | 3 | 4 | 5 {
  const t = toughness(word);
  return t <= 6 ? 1 : t <= 9 ? 2 : t <= 12 ? 3 : t <= 15 ? 4 : 5;
}
