/**
 * Wake Riders's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The game counts `rounds-won` and `cuts` for the one person of a local match only.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-foam', title: 'First Foam', description: 'Win a round.', medal: 'bronze', rule: { kind: 'total', stat: 'rounds-won', goal: 1 } },
  { id: 'space-hog', title: 'Space Hog', description: 'Ride 240 cells in a single round.', medal: 'bronze' },
  { id: 'double-cut', title: 'Double Cut', description: 'Throw two rivals with your wake in one round.', medal: 'silver' },
  { id: 'reed-dancer', title: 'Reed Dancer', description: 'Take a round after 3 rings of reeds have closed.', medal: 'silver' },
  { id: 'clean-sweep', title: 'Dry Feathers', description: 'Win a match without a rival taking a round.', medal: 'silver' },
  { id: 'cut-and-paste', title: 'Cut and Paste', description: 'Throw 10 rivals with your wake.', medal: 'silver', rule: { kind: 'total', stat: 'cuts', goal: 10 } },
  { id: 'fours-a-crowd', title: 'Four\'s a Crowd', description: 'Win a match with four riders on the pond.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'riders', min: 4 }] } },
  { id: 'wake-up-call', title: 'Wake-Up Call', description: 'Win 15 matches.', medal: 'gold', rule: { kind: 'ends', goal: 15, outcome: 'win' } },
]);
