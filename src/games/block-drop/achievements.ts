/**
 * Block Drop's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `run` rules repeat what the game says itself (depth 6, a chain of 5), for the progress.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-ripple', title: 'First Ripple', description: 'Clear your first row.', medal: 'bronze', rule: { kind: 'total', stat: 'lines', goal: 1 } },
  { id: 'stacking-up', title: 'Stacking Up', description: 'Clear 25 rows in one run.', medal: 'bronze', rule: { kind: 'run', stat: 'lines', goal: 25 } },
  { id: 'tidal-wave', title: 'Tidal Wave', description: 'Clear four rows with one piece.', medal: 'silver' },
  { id: 'deep-dive', title: 'Deep Dive', description: 'Reach depth 6.', medal: 'silver', rule: { kind: 'run', stat: 'level', goal: 6 } },
  { id: 'long-chain', title: 'Chain Reaction', description: 'Clear rows with 5 pieces in a row.', medal: 'silver', rule: { kind: 'run', stat: 'chain', goal: 5 } },
  { id: 'load-bearing-duck', title: 'Load-Bearing Duck', description: 'Clear 1,000 rows in all.', medal: 'gold', rule: { kind: 'total', stat: 'lines', goal: 1000 } },
  { id: 'full-stack', title: 'Full Stack', description: 'Clear 100 rows in one run.', medal: 'gold', rule: { kind: 'run', stat: 'lines', goal: 100 } },
  { id: 'clear-water', title: 'Clear Water', description: 'Empty the whole pond with a clear.', medal: 'gold', hidden: true, tease: 'Leave the pond as empty as you found it.' },
]);
