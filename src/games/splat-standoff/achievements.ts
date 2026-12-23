/**
 * Splat Standoff's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The game counts `splats` for the person only; the result has both ducks' numbers, the person's end in 0.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-coat', title: 'First Coat', description: 'Land your first splat.', medal: 'bronze', rule: { kind: 'total', stat: 'splats', goal: 1 } },
  { id: 'standoffish', title: 'Standoffish', description: 'Win a match.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'thunk-thunk', title: 'Thunk Thunk', description: 'Block two shots in one set.', medal: 'bronze' },
  { id: 'ghost', title: 'Ghost', description: 'Win a set after staying hidden three rounds in a row.', medal: 'silver' },
  { id: 'mind-reader', title: 'Mind Reader', description: 'Land three splats in a row.', medal: 'silver' },
  { id: 'last-feather', title: 'Last Feather', description: 'Win a set in Last Feather.', medal: 'silver' },
  { id: 'not-a-drop', title: 'Not a Drop', description: 'Win a match without being splatted once.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'splats1', max: 0 }] } },
  { id: 'paint-bucket', title: 'Paint Bucket', description: 'Land 100 splats in all.', medal: 'gold', rule: { kind: 'total', stat: 'splats', goal: 100 } },
]);
