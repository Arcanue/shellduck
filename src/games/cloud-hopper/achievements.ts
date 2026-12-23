/**
 * Cloud Hopper's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The four feathers are the run's medals (logic.ts MEDALS): the game says so the moment one is won, and the
 * score rule means the same, so a best from before counts.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-spire', title: 'Hello, Sky', description: 'Fly through your first spire.', medal: 'bronze', rule: { kind: 'score', goal: 1 } },
  { id: 'copper-feather', title: 'Copper Feather', description: 'Fly through 10 spires in one run.', medal: 'bronze', rule: { kind: 'score', goal: 10 } },
  { id: 'retry-loop', title: 'Retry Loop', description: 'Finish 25 runs.', medal: 'bronze', rule: { kind: 'ends', goal: 25 } },
  { id: 'silver-wing', title: 'Silver Wing', description: 'Fly through 20 spires in one run.', medal: 'silver', rule: { kind: 'score', goal: 20 } },
  { id: 'frequent-flyer', title: 'Frequent Flyer', description: 'Fly through 250 spires in all.', medal: 'silver', rule: { kind: 'total', stat: 'spires', goal: 250 } },
  { id: 'golden-crest', title: 'Golden Crest', description: 'Fly through 30 spires in one run.', medal: 'silver', rule: { kind: 'score', goal: 30 } },
  { id: 'starfire', title: 'Starfire', description: 'Fly through 50 spires in one run.', medal: 'gold', rule: { kind: 'score', goal: 50 } },
  { id: 'cloud-native', title: 'Cloud Native', description: 'Fly through 1,000 spires in all.', medal: 'gold', rule: { kind: 'total', stat: 'spires', goal: 1000 } },
]);
