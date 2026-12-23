/**
 * Merge Up's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `run` rules repeat what the game says itself (a 512, a 2048), for the progress; `top` is the biggest tile left
 * on the board when the run ends.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'small-change', title: 'Small Change', description: 'Make 100 merges in one run.', medal: 'bronze', rule: { kind: 'run', stat: 'merges', goal: 100 } },
  { id: 'tile-512', title: 'Halfway Up', description: 'Make a 512 tile.', medal: 'bronze', rule: { kind: 'run', stat: 'top', goal: 512 } },
  { id: 'quad-merge', title: 'Four at Once', description: 'Merge 4 pairs in one move.', medal: 'silver', rule: { kind: 'run', stat: 'bestCombo', goal: 4 } },
  { id: 'compound-interest', title: 'Compound Interest', description: 'Score 10,000 points in one run.', medal: 'silver', rule: { kind: 'score', goal: 10000 } },
  { id: 'merge-queue', title: 'Merge Queue', description: 'Make 5,000 merges in all.', medal: 'silver', rule: { kind: 'total', stat: 'merges', goal: 5000 } },
  { id: 'tile-2048', title: 'Top of the Ladder', description: 'Make a 2048 tile.', medal: 'gold', rule: { kind: 'run', stat: 'top', goal: 2048 } },
  { id: 'no-undo-2048', title: 'No Take-Backs', description: 'Make a 2048 tile without using undo.', medal: 'gold' },
  { id: 'tile-4096', title: 'Off the Ladder', description: 'Make a 4096 tile.', medal: 'gold', hidden: true, tease: 'The ladder has a top. The numbers do not.' },
]);
