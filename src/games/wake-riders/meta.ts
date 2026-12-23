/**
 * Wake Riders' static metadata, in a module that imports nothing but contracts so the catalog and
 * the picker can list the game (cards, tiers, modes, size) without loading its code
 * (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const WAKE_ID = 'wake-riders';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay or a peer on the old version
 * would play out differently: the rules and numbers in module-state.ts, the arenas and spawns in
 * arena.ts, the bots in bot.ts (computer riders are part of the simulation), the input encoding in
 * module-keymap.ts, or the snapshot layout in module-save.ts.
 */
export const WAKE_SIM_ABI = 'wake-riders/1';

export const WAKE_META: GameMeta = Object.freeze({
  id: WAKE_ID,
  title: 'Wake Riders',
  tagline: 'Carve the pond. Never cross a wake.',
  description:
    'Ducks on jet-skis leave foam wakes across the pond: hit a wake, a bank or the reeds and you are out, and the last rider afloat takes the round. Wakes fade, a boost tank refills, and the reeds close in on riders who stall.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  // Two to four riders. Seats the host does not fill are computer riders inside the simulation.
  players: Object.freeze({ min: 2, max: 4 }),
  // LAN play runs on the rollback core and is tested over the simulated link; the mode is listed
  // once the hub can start such a match (the LAN transport lands with the net stream).
  modes: Object.freeze(['vs-ai'] as const),
  net: 'rollback' as const,
  // Riders cross a cell every 3 to 5 steps; 60 Hz keeps turns within 17 ms of the key press and is
  // the rate the rollback core is tuned for (8 frames of prediction cover a 90 ms Wi-Fi stall).
  simHz: 60,
  // Steering is taps, never holds, so it plays the same without key releases or a mouse; a glyph
  // renderer covers ASCII and monochrome terminals.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // The whole 56×32 pond at one half-block per cell, with a row for the HUD on top (and one below for glyphs).
  minCols: 56,
  minRows: 18,
  simAbi: WAKE_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#3FA7D6'),
  icon: Object.freeze({ g0: 'W', g1: '≈' }),
});
