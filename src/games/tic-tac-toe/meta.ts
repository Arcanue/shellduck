/**
 * Tic-Tac-Toe's static metadata, in a module that imports nothing but contracts, so the catalog and
 * the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const TTT_ID = 'tic-tac-toe';

/** Version tag of the simulation: bump it when a recorded match would play out differently. */
export const TTT_SIM_ABI = 'tic-tac-toe/1';

export const TTT_META: GameMeta = Object.freeze({
  id: TTT_ID,
  title: 'Tic-Tac-Toe',
  tagline: 'Three in a row. Best of as many rounds as you like.',
  description:
    'The classic grid game against the built-in bot. Rounds alternate who starts; the tally keeps going until you leave.',
  kind: 'board' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 2 }),
  modes: Object.freeze(['vs-ai'] as const),
  // Strictly alternating moves: ready for turn-relay LAN play once the hub offers it.
  net: 'turn' as const,
  simHz: 30,
  // Keyboard only, nothing timed: playable on any terminal, even without colour.
  minTier: 'D' as const,
  needsReleaseEvents: false,
  minCols: 24,
  minRows: 10,
  simAbi: TTT_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#6FB3E8'),
  icon: Object.freeze({ g0: 'X', g1: '✕' }),
});
