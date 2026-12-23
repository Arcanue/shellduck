/**
 * Splash Arena's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The game counts `soaks`, `reeds` and `pickups` for ducks a person swims only, never for a bot.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-splash', title: 'First Splash', description: 'Soak a rival.', medal: 'bronze', rule: { kind: 'total', stat: 'soaks', goal: 1 } },
  { id: 'reed-between-the-lines', title: 'Reed Between the Lines', description: 'Burst 100 reeds in all.', medal: 'bronze', rule: { kind: 'total', stat: 'reeds', goal: 100 } },
  { id: 'pocket-pond', title: 'Pocket Pond', description: 'Pick up 50 power-ups in all.', medal: 'silver', rule: { kind: 'total', stat: 'pickups', goal: 50 } },
  { id: 'chain-reaction', title: 'Chain Reaction', description: 'Start a chain of 5 or more bursts.', medal: 'silver' },
  { id: 'clean-sweep', title: 'Clean Sweep', description: 'Win a match without losing a round.', medal: 'silver' },
  { id: 'tide-rider', title: 'Tide Rider', description: 'Win a round after the tide has come in.', medal: 'silver' },
  { id: 'big-pond', title: 'Big Fish, Big Pond', description: 'Win a match against three rivals.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'ducks', min: 4 }] } },
  { id: 'monsoon', title: 'Monsoon', description: 'Soak 100 rivals in all.', medal: 'gold', rule: { kind: 'total', stat: 'soaks', goal: 100 } },
]);
