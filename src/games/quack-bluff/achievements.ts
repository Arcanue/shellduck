/**
 * Quack Bluff's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `callsWon` in the result is the winner's, `players` the size of the table.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'straight-beak', title: 'Straight Beak', description: 'Win a match.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'house-regular', title: 'House Regular', description: 'Finish 5 matches.', medal: 'bronze', rule: { kind: 'ends', goal: 5 } },
  { id: 'last-cup', title: 'Last Cup Standing', description: 'Win a match at a table of four or more ducks.', medal: 'silver' },
  { id: 'lie-detector', title: 'Lie Detector', description: 'Win a match with 5 calls won.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'callsWon', min: 5 }] } },
  { id: 'on-a-roll', title: 'On a Roll', description: 'Win 3 matches in a row.', medal: 'silver', rule: { kind: 'streak', goal: 3 } },
  { id: 'table-for-six', title: 'Table for Six', description: 'Win a match at a table of six.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'players', min: 6 }] } },
  { id: 'dice-whisperer', title: 'Dice Whisperer', description: 'Win 15 matches.', medal: 'gold', rule: { kind: 'ends', goal: 15, outcome: 'win' } },
  { id: 'poker-bill', title: 'Poker Bill', description: 'Have a bid called and stand with not one matching die of your own.', medal: 'silver', hidden: true, tease: 'The best bluff has nothing under the cup.' },
]);
