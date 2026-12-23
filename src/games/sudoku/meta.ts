/**
 * Sudoku's static metadata, in a module that imports nothing but contracts, so the catalog and the
 * picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const SUDOKU_ID = 'sudoku';

/**
 * Version tag of the simulation. Bump it whenever a recorded run would play out differently: the
 * puzzle seeding or the generator's budget (generator.ts), the difficulty table, the hint and
 * scoring rules, or the order inputs apply in. A new tag drops everyone's saved puzzle, so moving a
 * button is not worth one: only old recordings of mouse clicks notice.
 */
export const SUDOKU_SIM_ABI = 'sudoku/1';

export const SUDOKU_META: GameMeta = Object.freeze({
  id: SUDOKU_ID,
  title: 'Sudoku',
  tagline: 'Fill the grid so every row, column and box holds 1 to 9.',
  description:
    'Seeded puzzles with a single solution in four difficulties. Pencil marks, mistakes shown or hidden as you like, a few hints per puzzle, undo, and a click-to-place number pad.',
  kind: 'puzzle' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // The puzzle is a pure function of (seed, board number, difficulty) (generator.ts `puzzleFor`), so
  // a same-seed race only needs the host to send those; there is no LAN mode yet.
  net: 'local' as const,
  // Nothing moves on its own except the clock and short flashes; 30 Hz is plenty.
  simHz: 30,
  // Keys and ASCII are enough to play (every action has a key); the clock counts steps.
  minTier: 'D' as const,
  needsReleaseEvents: false,
  // The smallest layout: 3-column cells with box lines (37×13), a HUD row, the pad row, the status row.
  minCols: 40,
  minRows: 16,
  simAbi: SUDOKU_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#5FC4C4'),
  icon: Object.freeze({ g0: '#' }),
});
