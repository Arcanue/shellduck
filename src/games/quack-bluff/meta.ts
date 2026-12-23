/**
 * Quack Bluff's static metadata, in a module that imports nothing but contracts, so the catalog and
 * the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const QB_ID = 'quack-bluff';

/** Version tag of the simulation: bump it when a recorded match would play out differently. */
export const QB_SIM_ABI = 'quack-bluff/3'; // 3: the match-setup card, the chosen bot level and the person's seat are in the state

export const QB_META: GameMeta = Object.freeze({
  id: QB_ID,
  // Working title (DECISIONS.md D7).
  title: 'Quack Bluff',
  tagline: 'Liar’s dice at the pond table. Raise the bid or call Bluff!',
  description:
    'Two to six ducks each hide their dice under a cup. Bid how many of a face the whole table holds, raise each other, and call Bluff! when someone overreaches. Lose a call, lose a die; the last duck with dice wins. Wild ones and the exact call are on by default.',
  kind: 'party' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 6 }),
  modes: Object.freeze(['vs-ai'] as const),
  // Alternating turns (class A). Each player's dice come from that player's own stream, so the LAN
  // layer can add commit-and-reveal of the dice without a redesign.
  net: 'turn' as const,
  simHz: 30,
  // Turn-based and keyboard-complete, but the table needs box drawing and colour to read well.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  scenic: true,
  minCols: 56,
  minRows: 18,
  simAbi: QB_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  // Dusk-plum felt: its own colour in the picker (Bread Lobbers has the crust gold).
  accent: hex('#C38FD9'),
  icon: Object.freeze({ g0: ':.', g1: '⚄' }),
});
