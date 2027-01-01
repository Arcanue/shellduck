import { game as snake } from './snake/index.js';
import { game as tokenMuncher } from './token-muncher/index.js';
import { game as byteRunner } from './byte-runner/index.js';
import { game as blockDrop } from './block-drop/index.js';
import { game as cloudHopper } from './cloud-hopper/index.js';
import { game as chess } from './chess/index.js';
import { game as fourInARow } from './four-in-a-row/index.js';
import { game as ticTacToe } from './tic-tac-toe/index.js';
import { game as sudoku } from './sudoku/index.js';
import { game as mergeUp } from './merge-up/index.js';
import { game as bugSweeper } from './bug-sweeper/index.js';
import { game as rps } from './rps/index.js';
import { game as hangman } from './hangman/index.js';
import { ENGINE_GAMES } from './catalog.js';
import type { GameDef } from './types.js';

/**
 * Every classic (legacy Ink) game, in menu order (grouped by category). `sudocade classic <id>` and the
 * legacy CLI still accept all of them; the ones with an engine port (Snake, Tic-Tac-Toe, Cloud
 * Hopper) run on the new engine everywhere else (`sudocade snake` = `sudocade play snake`, DEC-16).
 */
export const GAMES: GameDef[] = [
  snake,
  tokenMuncher,
  byteRunner,
  blockDrop,
  cloudHopper,
  chess,
  fourInARow,
  ticTacToe,
  sudoku,
  mergeUp,
  bugSweeper,
  rps,
  hangman,
];

/** Ids of the games that run on the new engine (src/games/catalog.ts ENGINE_GAMES). */
export const PORTED_IDS: ReadonlySet<string> = new Set(ENGINE_GAMES.map((g) => g.meta.id));

/**
 * The classic menu (`sudocade play`, the screen after a classic game in the direct legacy CLI): the
 * classic games that have no engine port, so the old Ink versions of ported games are not offered
 * next to their ports (DEC-16).
 */
export const MENU_GAMES: GameDef[] = GAMES.filter((g) => !PORTED_IDS.has(g.id));
