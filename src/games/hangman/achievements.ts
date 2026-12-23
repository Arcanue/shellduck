/**
 * Hangman's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The game says 'full-flight' and 'last-balloon' for whoever solves the word, the rival too, so the hub
 * takes them only from a round you won (`onWin`). `guesser` is the guessing seat: 0 is you.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'spell-check', title: 'Spell Check', description: 'Solve your first word.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'guesser', max: 0 }] } },
  { id: 'dictionary-duck', title: 'Dictionary Duck', description: 'Finish 10 rounds.', medal: 'bronze', rule: { kind: 'ends', goal: 10 } },
  { id: 'full-flight', title: 'Full Flight', description: 'Solve a word without losing a single balloon.', medal: 'silver', onWin: true },
  { id: 'last-balloon', title: 'By a Thread', description: 'Solve a word with one balloon left.', medal: 'silver', onWin: true },
  { id: 'hard-to-spell', title: 'Hard to Spell', description: 'Set a word your rival cannot solve.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'guesser', min: 1 }] } },
  { id: 'autocomplete', title: 'Autocomplete', description: 'Solve a word in 6 guesses or fewer.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'guesser', max: 0 }, { stat: 'guesses', max: 6 }] } },
  { id: 'word-perfect', title: 'Word Perfect', description: 'Win 5 rounds in a row.', medal: 'gold', rule: { kind: 'streak', goal: 5 } },
  { id: 'vocabulary-builder', title: 'Vocabulary Builder', description: 'Win 25 rounds.', medal: 'gold', rule: { kind: 'ends', goal: 25, outcome: 'win' } },
]);
