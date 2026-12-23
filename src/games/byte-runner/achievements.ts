/**
 * Byte Runner's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * `run` rules repeat what the game says itself (a chain of 4), for the progress.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-deploy', title: 'Hello, World', description: 'Clear a level.', medal: 'bronze', rule: { kind: 'total', stat: 'levels', goal: 1 } },
  { id: 'bit-bucket', title: 'Bit Bucket', description: 'Collect 250 bits in all.', medal: 'bronze', rule: { kind: 'total', stat: 'bits', goal: 250 } },
  { id: 'all-bits', title: 'Bit Collector', description: 'Collect every bit in a level.', medal: 'silver' },
  { id: 'stomp-chain', title: 'Bug Bounce', description: 'Stomp 4 bugs in a row without landing.', medal: 'silver', rule: { kind: 'run', stat: 'maxChain', goal: 4 } },
  { id: 'flawless', title: 'Zero Downtime', description: 'Clear a level without losing a life.', medal: 'silver' },
  { id: 'bug-basher', title: 'Bug Basher', description: 'Stomp 50 bugs in all.', medal: 'silver', rule: { kind: 'total', stat: 'stomps', goal: 50 } },
  { id: 'five-nines', title: 'Five Nines', description: 'Clear all four levels in one run without losing a life.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'deaths', max: 0 }] } },
  { id: 'shipped', title: 'Shipped It', description: 'Deploy all four levels in one run.', medal: 'gold', hidden: true, tease: 'Keep deploying until there is nothing left to deploy.' },
]);
