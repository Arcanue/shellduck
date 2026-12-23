/**
 * Rock Paper Scissors's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * A result is one match, first to three rounds. The strength of the bot comes from the hub's seat.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'opening-throw', title: 'Opening Throw', description: 'Win a match.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'photo-finish', title: 'Photo Finish', description: 'Win a match 3 to 2.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: '@against', min: 2 }] } },
  { id: 'paper-trail', title: 'Paper Trail', description: 'Finish 10 matches.', medal: 'bronze', rule: { kind: 'ends', goal: 10 } },
  { id: 'mirror-minds', title: 'Mirror minds', description: 'Throw the same as your opponent 3 rounds in a row.', medal: 'silver' },
  { id: 'clean-throw', title: 'Clean Throw', description: 'Win a match without losing a round.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: '@against', max: 0 }] } },
  { id: 'pattern-breaker', title: 'Pattern Breaker', description: 'Win a match against the Hard bot.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', level: 'hard' } },
  { id: 'unreadable', title: 'Unreadable', description: 'Win 3 matches in a row.', medal: 'gold', rule: { kind: 'streak', goal: 3 } },
  { id: 'rock-steady', title: 'Rock Steady', description: 'Win 25 matches.', medal: 'gold', rule: { kind: 'ends', goal: 25, outcome: 'win' } },
]);
