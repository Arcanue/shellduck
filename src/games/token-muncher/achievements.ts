/**
 * Token Muncher's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `run` rules repeat what the game says itself (level 5), for the progress.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-fix', title: 'First Fix', description: 'Squash your first bug.', medal: 'bronze', rule: { kind: 'total', stat: 'bugs', goal: 1 } },
  { id: 'green-build', title: 'Green Build', description: 'Clear a maze.', medal: 'bronze', rule: { kind: 'total', stat: 'boards', goal: 1 } },
  { id: 'flawless', title: 'Zero Regressions', description: 'Clear a maze without losing a life.', medal: 'silver' },
  { id: 'clean-build', title: 'Clean Build', description: 'Squash all four bugs with one Debugger.', medal: 'silver' },
  { id: 'bug-bounty', title: 'Bug Bounty', description: 'Squash 100 bugs in all.', medal: 'silver', rule: { kind: 'total', stat: 'bugs', goal: 100 } },
  { id: 'deep-stack', title: 'Deep Stack', description: 'Reach level 5.', medal: 'gold', rule: { kind: 'run', stat: 'level', goal: 5 } },
  { id: 'context-window', title: 'Context Window', description: 'Score 15,000 points in one run.', medal: 'gold', rule: { kind: 'score', goal: 15000 } },
  { id: 'long-streak', title: 'Hot Path', description: 'Munch 40 tokens in a row without an empty tile.', medal: 'silver', hidden: true, tease: 'Never take a step without a snack.' },
]);
