/**
 * Tic-Tac-Toe's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The Hard bot never loses (bot.ts), so against it a draw is the prize.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-line', title: 'Three in a Pond', description: 'Win a round.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'stalemate', title: 'Stalemate', description: 'Play a round to a draw.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'draw' } },
  { id: 'noughty-days', title: 'Squares for Days', description: 'Finish a round on 3 different days.', medal: 'bronze', rule: { kind: 'days', goal: 3 } },
  { id: 'no-wasted-ink', title: 'No Wasted Ink', description: 'Win a round with only three marks of your own.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'moves', max: 6 }] } },
  { id: 'immovable-duck', title: 'Immovable Duck', description: 'Draw a round against the Hard bot.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'draw', level: 'hard' } },
  { id: 'hat-trick', title: 'Hat Trick', description: 'Win 3 rounds in a row.', medal: 'silver', rule: { kind: 'streak', goal: 3 } },
  { id: 'perfect-information', title: 'Perfect Information', description: 'Draw 10 rounds against the Hard bot.', medal: 'gold', rule: { kind: 'ends', goal: 10, outcome: 'draw', level: 'hard' } },
  { id: 'crossed-out', title: 'Crossed Out', description: 'Win 25 rounds.', medal: 'gold', rule: { kind: 'ends', goal: 25, outcome: 'win' } },
]);
