/**
 * Merge Up's static metadata, in a module that imports nothing but contracts so the catalog and the
 * picker can list the game (cards, tiers, modes, size) without loading its code (contracts/game.ts
 * `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const MERGE_UP_ID = 'merge-up';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: the
 * slide and merge rules in logic.ts, the spawn draws (which cell, 2 or 4), the per-run seeding, the
 * undo rules, or the order inputs apply in.
 */
export const MERGE_UP_SIM_ABI = 'merge-up/1';

export const MERGE_UP_META: GameMeta = Object.freeze({
  id: MERGE_UP_ID,
  title: 'Merge Up',
  tagline: 'Slide the board and merge matching tiles into bigger ones.',
  description:
    'Every move slides all tiles at once; equal neighbours merge into their sum and a new 2 or 4 drops in. Climb the ladder to the golden tile, then keep going for a higher score. One undo per move.',
  kind: 'puzzle' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // Spawns depend on the seed and the moves only, so a same-seed race is possible later; there is no
  // LAN mode yet, so it declares none.
  net: 'local' as const,
  // Nothing is timed: the 30 Hz step only animates slides, merges and callouts, and the game idles
  // between moves.
  simHz: 30,
  // Keys and ASCII are enough to play (the mono renderer draws boxed numbers).
  minTier: 'D' as const,
  needsReleaseEvents: false,
  // The board at its smallest (one-row tiles) with a score line above and the button row below.
  minCols: 30,
  minRows: 13,
  simAbi: MERGE_UP_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#4FC3B5'),
  icon: Object.freeze({ g0: '+', g1: '◆' }),
});
