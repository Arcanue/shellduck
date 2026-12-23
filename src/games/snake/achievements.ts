/**
 * Snake's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `run` rules repeat what the game says itself (length 25, three golden apples, level 5), for the progress.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'appetizer', title: 'Appetizer', description: 'Eat 5 apples in one run.', medal: 'bronze', rule: { kind: 'run', stat: 'apples', goal: 5 } },
  { id: 'deep-garden', title: 'Deep Garden', description: 'Reach level 5.', medal: 'bronze', rule: { kind: 'run', stat: 'level', goal: 5 } },
  { id: 'gold-digger', title: 'Gold Digger', description: 'Eat 3 golden apples in one run.', medal: 'silver', rule: { kind: 'run', stat: 'golden', goal: 3 } },
  { id: 'long-tail', title: 'Long Tail', description: 'Grow to length 25 in one run.', medal: 'silver', rule: { kind: 'run', stat: 'length', goal: 25 } },
  { id: 'apple-crate', title: 'Apple Crate', description: 'Eat 250 apples in all.', medal: 'silver', rule: { kind: 'total', stat: 'apples', goal: 250 } },
  { id: 'golden-beak', title: 'Golden Beak', description: 'Eat 25 golden apples in all.', medal: 'silver', rule: { kind: 'total', stat: 'golden', goal: 25 } },
  { id: 'fruit-machine', title: 'Fruit Machine', description: 'Score 5,000 points in one run.', medal: 'gold', rule: { kind: 'score', goal: 5000 } },
  { id: 'full-garden', title: 'Wall to Wall', description: 'Fill the whole garden with snake.', medal: 'gold', hidden: true, tease: 'How long can a snake get? There is an end to it.' },
]);
