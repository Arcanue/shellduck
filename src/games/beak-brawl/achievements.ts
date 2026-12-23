/**
 * Beak Brawl's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The numbers in the result are the player's own (hits, throws, counters, Perfect Braces).
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-crumbs', title: 'First Crumbs', description: 'Win a match against the computer.', medal: 'bronze' },
  { id: 'bread-slinger', title: 'Bread Slinger', description: 'Land 5 throws in one match.', medal: 'bronze', rule: { kind: 'run', stat: 'throws', goal: 5 } },
  { id: 'return-policy', title: 'Return Policy', description: 'Land 10 counter hits in one match.', medal: 'silver', rule: { kind: 'run', stat: 'counters', goal: 10 } },
  { id: 'clean-sweep', title: 'Clean Sweep', description: 'Win a match against the computer without losing a round.', medal: 'silver' },
  { id: 'pecking-order', title: 'Pecking Order', description: 'Win 3 matches in a row.', medal: 'silver', rule: { kind: 'streak', goal: 3 } },
  { id: 'stone-wall', title: 'Stone Wall', description: 'Land five Perfect Braces in one match.', medal: 'silver', rule: { kind: 'run', stat: 'perfects', goal: 5 } },
  { id: 'hard-boiled', title: 'Hard Boiled', description: 'Beat the computer on Hard.', medal: 'gold' },
  { id: 'beak-performance', title: 'Beak Performance', description: 'Win 25 matches.', medal: 'gold', rule: { kind: 'ends', goal: 25, outcome: 'win' } },
]);
