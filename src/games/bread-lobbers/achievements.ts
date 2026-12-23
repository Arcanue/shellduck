/**
 * Bread Lobbers's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The counters `throws`, `soaked` and `knockouts` move for every duck, so the rules read the result instead: its
 * scores are the damage each duck dealt, seat 0 is you.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'upper-crust', title: 'Upper Crust', description: 'Win a round.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'special-delivery', title: 'Special Delivery', description: 'Land bread straight on another duck.', medal: 'bronze' },
  { id: 'skip-shot', title: 'Skip Shot', description: 'Hit a duck with an acorn that skipped off the pond.', medal: 'silver' },
  { id: 'bakers-hundred', title: 'Baker\'s Hundred', description: 'Deal 100 damage in one round.', medal: 'silver', rule: { kind: 'ends', goal: 1, where: [{ stat: '@score', min: 100 }] } },
  { id: 'quick-lunch', title: 'Quick Lunch', description: 'Win a round within 5 turns.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'turns', max: 5 }] } },
  { id: 'feeding-frenzy', title: 'Feeding Frenzy', description: 'Win a round with four ducks on the banks.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'ducks', min: 4 }] } },
  { id: 'dry-feathers', title: 'Dry Feathers', description: 'Win a round without losing any health.', medal: 'gold' },
  { id: 'breadwinner', title: 'Breadwinner', description: 'Win 25 rounds.', medal: 'gold', rule: { kind: 'ends', goal: 25, outcome: 'win' } },
]);
