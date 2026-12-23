/**
 * Pond Push's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The counters `matches` and `knockoffs` move for every player, so the rules read the result instead;
 * `ducksLeft` in it is the winner's.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'icebreaker', title: 'Icebreaker', description: 'Win a match.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'everybody-swims', title: 'Everybody Swims', description: 'End a match in a draw.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'draw' } },
  { id: 'last-duck-floating', title: 'Last Duck Floating', description: 'Win a match with a single duck left on the ice.', medal: 'silver' },
  { id: 'cold-open', title: 'Cold Open', description: 'Win a match within 3 rounds.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'rounds', max: 3 }] } },
  { id: 'thin-ice', title: 'Thin Ice', description: 'Win a match that lasts 8 rounds or more.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'rounds', min: 8 }] } },
  { id: 'floe-state', title: 'Floe State', description: 'Win 10 matches.', medal: 'silver', rule: { kind: 'ends', goal: 10, outcome: 'win' } },
  { id: 'full-flock', title: 'Full Flock', description: 'Win a match with four ducks still on the ice.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'ducksLeft', min: 4 }] } },
  { id: 'ice-in-the-veins', title: 'Ice in the Veins', description: 'Win 3 matches in a row.', medal: 'gold', rule: { kind: 'streak', goal: 3 } },
]);
