/**
 * Block Drop's static metadata, in a module that imports nothing but contracts so the catalog and
 * the picker can list the game (cards, tiers, modes, size) without loading its code (contracts/game.ts
 * `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const BLOCK_DROP_ID = 'block-drop';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: the
 * rules in rules.ts (pond size, shapes, nudges, randomiser, speed table, scoring), the per-run
 * seeding, the order inputs apply in, or anything the juice draws from the cosmetic stream.
 */
export const BLOCK_DROP_SIM_ABI = 'block-drop/1';

export const BLOCK_DROP_META: GameMeta = Object.freeze({
  id: BLOCK_DROP_ID,
  title: 'Block Drop',
  tagline: 'Stack falling pebbles, clear the rows, keep the pond from filling up.',
  description:
    'Turn and steer falling four-cell pebbles into a pond 12 wide and 18 deep. Full rows evaporate; the pond gets deeper and faster every 8 lines. Chains and clear water pay extra.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // A same-seed race (or Versus) is possible later; there is no LAN mode yet, so it declares none.
  net: 'local' as const,
  simHz: 60,
  // Every control is a tap (moves repeat on the key's own auto-repeat), so it plays the same without
  // release events; the ASCII renderer covers 16-colour and monochrome terminals.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // The whole pond at one half-block per cell, the frame, and a narrow side panel.
  minCols: 30,
  minRows: 11,
  simAbi: BLOCK_DROP_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#3FB8A8'),
  icon: Object.freeze({ g0: '#', g1: '▚' }),
});
