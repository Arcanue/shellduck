/**
 * What an agent seat (a provider such as Claude or Codex playing through the hub) sees and may do,
 * in both roles:
 * - setting the word: `candidates` lists the six offered words, toughest first; the model picks one.
 * - guessing: `candidates` lists the untried letters, most likely first; the model picks one.
 *
 * `publicState` describes the round in plain text. It is built from the public round facts only and
 * never contains the secret while the round is played, for either seat: not for the guesser, who
 * must not know it, and not for the setter either, so the text is safe to pass anywhere and a LAN
 * host can keep the word to itself. The setter's own offers are in its `candidates` (they are its
 * move), and a guesser's `candidates` are computed from the pattern, never from the secret. Once the
 * round is over the word is public (it is on both screens) and the text names it.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { FREQ_ORDER, SECRETS, fittingWords, letterOdds, toughnessScore } from './lexicon.js';
import { MAX_BALLOONS, NEXT_DELAY, balloonsLeft, setterOf, type HmGame, type HmInput } from './module-state.js';

/** `GameModule.candidates`: the moves `player` may make now, best first (empty when it has none). */
export function hmCandidates(state: HmGame, player: number): readonly Candidate<HmInput>[] {
  if (player !== 0 && player !== 1) return [];
  if (state.phase === 'over') {
    return state.overFrames >= NEXT_DELAY ? [{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }] : [];
  }
  if (state.phase === 'pick') {
    if (player !== setterOf(state)) return [];
    const out: Candidate<HmInput>[] = [];
    state.offers.forEach((index, i) => {
      const word = SECRETS[index];
      if (word === undefined) return;
      out.push({ id: word.word, label: `${word.word} (${word.category}, ${word.word.length} letters)`, score: toughnessScore(word.word), input: { kind: 'pick', index: i } });
    });
    return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  }
  if (player !== state.guesser) return [];
  const fits = fittingWords(state.pattern, state.wrong).length;
  return letterOdds(state.pattern, state.guessed, state.wrong).map(({ letter, count, share }) => ({
    id: letter,
    label: fits > 0 ? `${letter.toUpperCase()}: in ${count} of the ${fits} words that fit` : `${letter.toUpperCase()}: no listed word fits, going by how common the letter is`,
    // With no fitting word the order is plain English frequency: score it by rank so it still sorts.
    score: fits > 0 ? share : 1 - FREQ_ORDER.indexOf(letter) / 26,
    input: { kind: 'guess', letter },
  }));
}

const spaced = (text: string): string => [...text].join(' ');
const letters = (text: string): string => (text === '' ? 'none' : [...text].map((l) => l.toUpperCase()).join(', '));

/** `GameModule.publicState`: the round as text, from `player`'s side. Never the secret while it is played. */
export function hmPublicState(state: HmGame, player: number): string {
  const guessing = player === state.guesser;
  const lines: string[] = [`Hangman, round ${state.round + 1}. ${guessing ? 'You guess the word; the other seat set it.' : 'You set the word; the other seat guesses it.'}`];
  if (state.phase === 'pick') {
    lines.push(guessing ? 'The other seat is choosing the secret word.' : 'Choose the secret word from the offered words.');
  } else {
    const hits = [...state.guessed].filter((l) => !state.wrong.includes(l)).join('');
    lines.push(`Word: ${spaced(state.pattern)} (${state.pattern.length} letters, category: ${state.category}). "_" is a hidden letter.`);
    lines.push(`Letters found: ${letters(hits)}. Wrong letters: ${letters(state.wrong)}.${state.hinted === '' ? '' : ` The hint gave ${state.hinted.toUpperCase()}.`}`);
    lines.push(`Balloons left: ${balloonsLeft(state)} of ${MAX_BALLOONS}. Each wrong letter pops one; with none left the round is lost.`);
    if (state.phase === 'over') {
      const solved = state.winner === state.guesser;
      lines.push(`The round is over: the word was "${state.reveal}". ${solved ? (guessing ? 'You solved it.' : 'The guesser solved it.') : guessing ? 'You ran out of balloons.' : 'The guesser ran out of balloons.'}`);
    } else {
      lines.push(guessing ? 'It is your turn: guess one letter.' : 'The other seat is guessing.');
    }
  }
  const me = player === 0 || player === 1 ? player : 0;
  lines.push(`Points: you ${state.points[me]}, the other seat ${state.points[1 - me]}. Rounds won: you ${state.tally[me]}, the other seat ${state.tally[1 - me]}.`);
  return lines.join('\n');
}
