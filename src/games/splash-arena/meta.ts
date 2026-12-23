/**
 * Splash Arena's static metadata, in a module that imports nothing but contracts so the catalog and
 * the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const SPLASH_ID = 'splash-arena';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay or a LAN peer on the old version
 * would play out differently: any rule or constant in rules.ts, the arena generator, the bot, the
 * order things happen in within a tick, the input byte, or the snapshot layout.
 */
export const SPLASH_SIM_ABI = 'splash-arena/1';

export const SPLASH_META: GameMeta = Object.freeze({
  id: SPLASH_ID,
  title: 'Splash Arena',
  tagline: 'Drop Splash Seeds, burst the reeds, stay dry.',
  description:
    'Two to four ducks in a reed pond. A Splash Seed bursts into a plus of water after 2.5 seconds, and one burst sets off the next. Burst reeds for power-ups, and be the last dry duck. After two minutes the tide comes in.',
  kind: 'party' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 2, max: 4 }),
  // LAN play is not offered until the net stream's lockstep session drives the game: the simulation
  // is ready for it (`net`, the one-byte codec, sample, snapshot, restore and hash below).
  modes: Object.freeze(['vs-ai'] as const),
  net: 'lockstep' as const,
  // Twelve logic ticks a second; the renderer slides ducks and seeds between cells.
  simHz: 12,
  // Plays with taps alone (a latched scheme where keys send no release), in ASCII and without colour.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // The 13×11 pond at two columns a cell, with one row of score above it.
  minCols: 30,
  minRows: 13,
  simAbi: SPLASH_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#35C4D8'),
  icon: Object.freeze({ g0: '+', g1: '✚' }),
});
