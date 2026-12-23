/**
 * Four in a Row's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The strength of the bot comes from the hub's seat, so a rule may ask for it.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'ducks-in-a-row', title: 'Ducks in a Row', description: 'Win a round.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win' } },
  { id: 'drop-in', title: 'Drop In', description: 'Finish 10 rounds.', medal: 'bronze', rule: { kind: 'ends', goal: 10 } },
  { id: 'full-board', title: 'Full House', description: 'Fill the whole board without anyone lining up four.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'draw' } },
  { id: 'quick-drop', title: 'Quick Drop', description: 'Win a round before the 15th disc drops.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'moves', max: 14 }] } },
  { id: 'winning-column', title: 'Winning Column', description: 'Win 3 rounds in a row.', medal: 'silver', rule: { kind: 'streak', goal: 3 } },
  { id: 'column-inches', title: 'Column Inches', description: 'Win 10 rounds.', medal: 'silver', rule: { kind: 'ends', goal: 10, outcome: 'win' } },
  { id: 'gravity-assist', title: 'Gravity Assist', description: 'Win a round against the Hard bot.', medal: 'gold', rule: { kind: 'ends', goal: 1, outcome: 'win', level: 'hard' } },
  { id: 'heavy-dropper', title: 'Heavy Dropper', description: 'Win 50 rounds.', medal: 'gold', rule: { kind: 'ends', goal: 50, outcome: 'win' } },
]);
