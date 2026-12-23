/**
 * Bug Sweeper's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `difficulty` is the index in difficulty.ts DIFFICULTIES: 0 Beginner, 1 Intermediate, 2 Expert, 3 Monorepo.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'works-on-my-board', title: 'Works on My Board', description: 'Clear a board.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'chord-progression', title: 'Chord Progression', description: 'Clear a board using 10 chords or more.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'chords', min: 10 }] } },
  { id: 'no-flags', title: 'No Flags Needed', description: 'Clear a board without placing a single flag.', medal: 'silver' },
  { id: 'speed-sweep', title: 'Hotfix', description: 'Clear a Beginner board in under 15 seconds.', medal: 'silver' },
  { id: 'code-review', title: 'Code Review', description: 'Clear an Intermediate board or a bigger one.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'difficulty', min: 1 }] } },
  { id: 'zero-known-issues', title: 'Zero Known Issues', description: 'Clear 25 boards.', medal: 'silver', rule: { kind: 'ends', goal: 25, outcome: 'win' } },
  { id: 'expert-clear', title: 'Legacy Tamer', description: 'Clear an Expert board.', medal: 'gold' },
  { id: 'monorepo-clear', title: 'Monorepo Janitor', description: 'Clear a Monorepo board.', medal: 'gold', hidden: true, tease: 'Some boards hold everything, and all of its bugs.' },
]);
