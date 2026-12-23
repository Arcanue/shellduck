/**
 * Hangman's bot, for both roles. Randomness comes only from the host's per-seat RNG, and only at
 * the moment the bot moves, so replays are deterministic and a waiting bot draws nothing.
 *
 * Guessing, by letter frequency. The bot knows what any guesser knows: the pattern, the letters
 * tried and the misses (never the secret). It keeps the dictionary words that still fit and counts,
 * for each untried letter, how many of them contain it (lexicon.ts `letterOdds`): the frequency of
 * each letter among the words still possible.
 * - hard: always the most frequent letter among the fitting words. Seven balloons are enough for
 *   that to solve every word of the list, so a hard bot is never sunk.
 * - normal: that letter three times in five; otherwise the next letter of plain English frequency
 *   (E, T, A, O, …), a guess that ignores the pattern. Solves about nine words in ten.
 * - easy: the fitting-words letter about one time in three. Solves about six words in ten.
 *
 * Setting: the bot picks one of the six offered words by how hard they are for a plain-frequency
 * guesser (lexicon.ts `toughness`): easy takes one of the two gentlest, hard one of the two
 * toughest, normal any of them.
 *
 * Moves wait for a short "thinking" pause with a per-position jitter from the seed, so the round
 * reads like a game and not a flash.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { FREQ_ORDER, SECRETS, letterOdds, toughness } from './lexicon.js';
import { MAX_THINK, NEXT_DELAY, setterOf, type HmGame, type HmInput } from './module-state.js';

/** What a guesser can see of a round. */
export type GuessView = Pick<HmGame, 'pattern' | 'guessed' | 'wrong'>;

/** Base think time per level, in 30 Hz steps (plus up to 10 steps of jitter; MAX_THINK caps it). */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 24, normal: 20, hard: 16 });
/** How often a level guesses by plain English frequency instead of by the words that fit. */
export const SLIP: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 0.65, normal: 0.4, hard: 0 });
/** Steps an attract match lingers on a finished round before the next. */
export const ATTRACT_NEXT = 75;

/** Steps the bot waits before moving in this position. */
export function thinkFrames(state: Pick<HmGame, 'seed' | 'round' | 'phase' | 'guessed'>, level: BotLevel): number {
  const jitter = hash32(`hm/think/${state.seed}/${state.round}/${state.phase}/${state.guessed}`) % 11;
  return Math.min(MAX_THINK, THINK[level] + jitter);
}

/** The letter the bot tries next, or undefined when every letter has been tried. */
export function chooseLetter(view: GuessView, level: BotLevel, rng: Rng): string | undefined {
  const odds = letterOdds(view.pattern, view.guessed, view.wrong);
  const best = odds[0]?.letter;
  if (best === undefined) return undefined;
  const slip = SLIP[level];
  if (slip > 0 && rng.chance(slip)) return FREQ_ORDER.find((l) => !view.guessed.includes(l)) ?? best;
  return best;
}

/** The offer (its position, 0–5) the bot picks as its secret. */
export function chooseOffer(offers: readonly number[], level: BotLevel, rng: Rng): number {
  const ranked = offers.map((word, i) => ({ i, tough: toughness(SECRETS[word]?.word ?? '') })).sort((a, b) => a.tough - b.tough || a.i - b.i);
  if (level === 'easy') return rng.pick(ranked.slice(0, 2)).i;
  if (level === 'hard') return rng.pick(ranked.slice(-2)).i;
  return rng.pick(ranked).i;
}

/**
 * `GameModule.bot`: picks a word when it sets, guesses a letter when it guesses, each after its
 * think time; in attract matches it also starts the next round.
 */
export function hmBot(state: HmGame, player: number, level: BotLevel, rng: Rng): HmInput | null {
  if (state.phase === 'over') {
    // Only attract matches advance on their own; against a person, the person starts the next round.
    return state.attract && player === 0 && state.overFrames >= Math.max(ATTRACT_NEXT, NEXT_DELAY) ? { kind: 'next' } : null;
  }
  if (state.phase === 'pick') {
    if (player !== setterOf(state) || state.offers.length === 0 || state.turnFrames < thinkFrames(state, level)) return null;
    return { kind: 'pick', index: chooseOffer(state.offers, level, rng) };
  }
  if (player !== state.guesser || state.turnFrames < thinkFrames(state, level)) return null;
  const letter = chooseLetter(state, level, rng);
  return letter === undefined ? null : { kind: 'guess', letter };
}
