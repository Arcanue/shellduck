/**
 * Every game's achievements by game id, as data: the hub lists them, counts them and unlocks them
 * without loading a game. Each set lives beside its game (`./<id>/achievements.ts`, contracts only),
 * and that game's engine.ts hands the same array to `events.achievements`.
 *
 * Adding a game: write its `achievements.ts` and add its import and its row here (achievements.test.ts
 * fails until every catalog game has a set). A game that is not listed here, such as a plugin's,
 * brings its set along when it is played.
 */

import type { AchievementSpec } from '../engine/contracts/index.js';
import { ACHIEVEMENTS as BEAK_BRAWL } from './beak-brawl/achievements.js';
import { ACHIEVEMENTS as BEAMCATCHER } from './beamcatcher/achievements.js';
import { ACHIEVEMENTS as BLOCK_DROP } from './block-drop/achievements.js';
import { ACHIEVEMENTS as BREAD_LOBBERS } from './bread-lobbers/achievements.js';
import { ACHIEVEMENTS as BUG_SWEEPER } from './bug-sweeper/achievements.js';
import { ACHIEVEMENTS as BYTE_RUNNER } from './byte-runner/achievements.js';
import { ACHIEVEMENTS as CHESS } from './chess/achievements.js';
import { ACHIEVEMENTS as CLOUD_HOPPER } from './cloud-hopper/achievements.js';
import { ACHIEVEMENTS as FEATHERSTORM } from './featherstorm/achievements.js';
import { ACHIEVEMENTS as FOUR_IN_A_ROW } from './four-in-a-row/achievements.js';
import { ACHIEVEMENTS as HANGMAN } from './hangman/achievements.js';
import { ACHIEVEMENTS as MERGE_UP } from './merge-up/achievements.js';
import { ACHIEVEMENTS as POND_PUSH } from './pond-push/achievements.js';
import { ACHIEVEMENTS as PUDDLETON_CAPER } from './puddleton-caper/achievements.js';
import { ACHIEVEMENTS as QUACK_BLUFF } from './quack-bluff/achievements.js';
import { ACHIEVEMENTS as RPS } from './rps/achievements.js';
import { ACHIEVEMENTS as SNAKE } from './snake/achievements.js';
import { ACHIEVEMENTS as SPLASH_ARENA } from './splash-arena/achievements.js';
import { ACHIEVEMENTS as SPLAT_STANDOFF } from './splat-standoff/achievements.js';
import { ACHIEVEMENTS as SUDOKU } from './sudoku/achievements.js';
import { ACHIEVEMENTS as TIC_TAC_TOE } from './tic-tac-toe/achievements.js';
import { ACHIEVEMENTS as TOKEN_MUNCHER } from './token-muncher/achievements.js';
import { ACHIEVEMENTS as WAKE_RIDERS } from './wake-riders/achievements.js';

/** The sets, by game id. */
export const GAME_ACHIEVEMENTS: Readonly<Record<string, readonly AchievementSpec[]>> = Object.freeze({
  'beak-brawl': BEAK_BRAWL,
  beamcatcher: BEAMCATCHER,
  'block-drop': BLOCK_DROP,
  'bread-lobbers': BREAD_LOBBERS,
  'bug-sweeper': BUG_SWEEPER,
  'byte-runner': BYTE_RUNNER,
  chess: CHESS,
  'cloud-hopper': CLOUD_HOPPER,
  featherstorm: FEATHERSTORM,
  'four-in-a-row': FOUR_IN_A_ROW,
  hangman: HANGMAN,
  'merge-up': MERGE_UP,
  'pond-push': POND_PUSH,
  'puddleton-caper': PUDDLETON_CAPER,
  'quack-bluff': QUACK_BLUFF,
  rps: RPS,
  snake: SNAKE,
  'splash-arena': SPLASH_ARENA,
  'splat-standoff': SPLAT_STANDOFF,
  sudoku: SUDOKU,
  'tic-tac-toe': TIC_TAC_TOE,
  'token-muncher': TOKEN_MUNCHER,
  'wake-riders': WAKE_RIDERS,
});
