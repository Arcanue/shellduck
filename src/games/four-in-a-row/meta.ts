/**
 * Four in a Row's static metadata, in a module that imports nothing but contracts, so the catalog
 * and the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the classic Ink game used the same id). */
export const FIAR_ID = 'four-in-a-row';

/** Version tag of the simulation: bump it when a recorded match would play out differently. */
export const FIAR_SIM_ABI = 'four-in-a-row/1';

/** Version of the Continue-shelf save format (module-save.ts writes it into every save too). */
export const FIAR_SAVE_VERSION = 1;

export const FIAR_META: GameMeta = Object.freeze({
  id: FIAR_ID,
  title: 'Four in a Row',
  tagline: 'Drop discs, line up four. Rounds alternate who starts.',
  description:
    'Seven columns, six rows, gravity does the rest: line up four of your discs across, down or on a slant before the bot does. Rounds alternate who opens; the tally keeps going until you leave.',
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
  minCols: 30,
  minRows: 12,
  simAbi: FIAR_SIM_ABI,
  saveVersion: FIAR_SAVE_VERSION,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#8FBF6A'),
  icon: Object.freeze({ g0: 'o', g1: '●' }),
});
