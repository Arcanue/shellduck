/**
 * Featherstorm's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The first four ids carry the game's prefix because that is what its events say; the hub drops it.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'down-the-drain', title: 'Down the Drain', description: 'Reach the outflow hatch.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'featherstorm/quick-drain', title: 'Quick Drain', description: 'Reach the outflow hatch under par.', medal: 'bronze' },
  { id: 'featherstorm/clean-sweep', title: 'Clean Sweep', description: 'Pop every pest in the waterworks in one run.', medal: 'silver' },
  { id: 'featherstorm/dry-feathers', title: 'Dry Feathers', description: 'Reach the outflow hatch with 75 fluff or more.', medal: 'silver' },
  { id: 'pest-control', title: 'Pest Control', description: 'Pop 100 pests in all.', medal: 'silver', rule: { kind: 'total', stat: 'pops', goal: 100 } },
  { id: 'spotless', title: 'Not a Feather Ruffled', description: 'Reach the outflow hatch with all 100 fluff.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'hp', min: 100 }] } },
  { id: 'fast-runoff', title: 'Fast Runoff', description: 'Reach the outflow hatch in 75 seconds or less.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'seconds', max: 75 }] } },
  { id: 'featherstorm/behind-the-reeds', title: 'Behind the Reeds', description: 'Find the Reed Cache.', medal: 'silver', hidden: true, tease: 'Not every wall of reeds is a wall.' },
]);
