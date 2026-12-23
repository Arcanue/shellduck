/**
 * Puddleton Caper's static metadata, in a module that imports nothing but contracts so the catalog
 * and the picker can list the game (cards, tiers, modes, size) without loading its code
 * (contracts/game.ts `GameCatalogEntry`).
 *
 * Puddleton Caper is a working title (DECISIONS.md D7).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const CAPER_ID = 'puddleton-caper';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: the
 * city generator, any number in sim-tuning.ts, the missions, the order things are stepped in, or
 * anything that draws from the state's RNG.
 */
export const CAPER_SIM_ABI = 'puddleton-caper/2';

export const CAPER_META: GameMeta = Object.freeze({
  id: CAPER_ID,
  title: 'Puddleton Caper',
  tagline: 'A canal city, a borrowed van and one enormous loaf.',
  description:
    'You are a small-time bread courier in Puddleton, a city of ducks and canals. Drift round corners, borrow whatever is parked, outwit the Goose Patrol, trade buns between districts and help an odd crew lift the biggest loaf in town. Nobody gets hurt; the geese only honk.',
  kind: 'action' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  net: 'local' as const,
  // Steering is read every step: at 60 Hz a key waits at most 17 ms for the simulation.
  simHz: 60,
  // Playable without key releases (the cruise scheme), without a mouse, on 16 colours and without
  // colour (glyph shading), so Tier C terminals get it too. It is real time, so never Tier D.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // 60×18 shows 12×7 city tiles above the HUD: a road, both kerbs and the next corner.
  minCols: 60,
  minRows: 18,
  simAbi: CAPER_SIM_ABI,
  saveVersion: 1,
  // The city is always blitted in half blocks (or drawn as glyphs on 16 colours and monochrome).
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#F2B43C'),
  icon: Object.freeze({ g0: 'P', g1: '◈' }),
});
