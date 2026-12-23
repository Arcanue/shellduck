/**
 * Chess's achievements, as data the hub reads without loading the game (it imports contracts only).
 * engine.ts hands the same array to `events.achievements`. An entry without a rule unlocks when the game
 * emits its event.
 *
 * The strength of the bot is picked inside the game and is not in the result, so no rule asks for it.
 * `reason` is module-state.ts REASON_CODE (1 checkmate, 4 repetition); `moves` counts both sides.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-mate', title: 'First Mate', description: 'Checkmate your opponent.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'reason', min: 1, max: 1 }] } },
  { id: 'here-we-go-again', title: 'Here We Go Again', description: 'Draw a game by repeating the position.', medal: 'bronze', rule: { kind: 'ends', goal: 1, outcome: 'draw', where: [{ stat: 'reason', min: 4, max: 4 }] } },
  { id: 'correspondence-duck', title: 'Correspondence Duck', description: 'Finish a game on 5 different days.', medal: 'silver', rule: { kind: 'days', goal: 5 } },
  { id: 'stalemate', title: 'Nowhere to Go', description: 'Finish a game in stalemate.', medal: 'silver' },
  { id: 'marathon', title: 'Long Evening', description: 'Finish a game that lasted sixty moves a side.', medal: 'silver' },
  { id: 'early-merge', title: 'Early Merge', description: 'Checkmate your opponent within 25 moves.', medal: 'silver', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'reason', min: 1, max: 1 }, { stat: 'moves', max: 50 }] } },
  { id: 'opening-theory', title: 'Opening Theory', description: 'Win 3 games in a row.', medal: 'gold', rule: { kind: 'streak', goal: 3 } },
  { id: 'grand-duckmaster', title: 'Grand Duckmaster', description: 'Win 10 games.', medal: 'gold', rule: { kind: 'ends', goal: 10, outcome: 'win' } },
]);
