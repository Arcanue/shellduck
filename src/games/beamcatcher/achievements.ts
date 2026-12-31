/**
 * Beamcatcher's achievements, as data the hub reads without loading the game (it imports contracts
 * only). Every one is a rule over the counters the game sends anyway (module-state.ts, logic.ts).
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'good-hands', title: 'Good Hands', description: 'Catch 25 beams in one run.', medal: 'bronze', rule: { kind: 'run', stat: 'catches', goal: 25 } },
  { id: 'lights-out', title: 'Lights Out', description: 'Bring down the first flagship.', medal: 'bronze', rule: { kind: 'run', stat: 'bosses', goal: 1 } },
  { id: 'return-to-sender', title: 'Return to Sender', description: 'Take down 6 ships with one blast.', medal: 'bronze', rule: { kind: 'run', stat: 'big-throws', goal: 1 } },
  { id: 'split-second', title: 'Split Second', description: 'Make 20 perfect catches in one run.', medal: 'silver', rule: { kind: 'run', stat: 'perfects', goal: 20 } },
  { id: 'not-a-scratch', title: 'Not a Scratch', description: 'Clear 5 waves unhurt in one run.', medal: 'silver', rule: { kind: 'run', stat: 'clean-waves', goal: 5 } },
  { id: 'loose-feathers', title: 'Loose Feathers', description: 'Take down 1,000 ships in all.', medal: 'silver', rule: { kind: 'total', stat: 'ships', goal: 1000 } },
  { id: 'the-moon-stays', title: 'The Moon Stays', description: 'Bring down all three flagships in one run.', medal: 'gold', rule: { kind: 'run', stat: 'bosses', goal: 3 } },
  { id: 'the-long-night', title: 'The Long Night', description: 'Clear 20 waves in one run.', medal: 'gold', rule: { kind: 'run', stat: 'waves', goal: 20 } },
]);
