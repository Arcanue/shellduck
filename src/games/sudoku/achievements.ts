/**
 * Sudoku's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `difficulty` is the index in logic.ts DIFFICULTIES: 0 Easy, 1 Medium, 2 Hard, 3 Expert.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'ink-test', title: 'Ink Test', description: 'Solve a puzzle.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'clean-board', title: 'No Peeking', description: 'Solve a puzzle without a hint.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'hints', max: 0 }] } },
  { id: 'flawless', title: 'Clean Ink', description: 'Solve a puzzle without a hint or a single wrong digit.', medal: 'silver' },
  { id: 'quick-solve', title: 'Quick Quill', description: 'Solve an Easy puzzle in under 4 minutes.', medal: 'silver' },
  { id: 'pencil-pusher', title: 'Pencil Pusher', description: 'Solve a Medium puzzle or a harder one.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'difficulty', min: 1 }] } },
  { id: 'nine-to-five', title: 'Nine to Five', description: 'Solve a Hard puzzle or an Expert one.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'difficulty', min: 2 }] } },
  { id: 'grid-lock', title: 'Grid Lock', description: 'Solve 25 puzzles.', medal: 'gold', rule: { kind: 'ends', goal: 25, outcome: 'win' } },
  { id: 'expert-solve', title: 'Deep Water', description: 'Solve an Expert puzzle.', medal: 'gold', hidden: true, tease: 'The last difficulty has few clues and no mercy.' },
]);
