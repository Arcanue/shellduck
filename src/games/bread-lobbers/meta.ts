/**
 * Bread Lobbers' static metadata, in a module that imports nothing but contracts, so the catalog and
 * the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const LOB_ID = 'bread-lobbers';

/**
 * Version tag of the simulation. Bump it whenever a recorded match would play out differently: the
 * physics numbers in rules.ts, the weapon table, terrain generation, the turn rules, or the bots.
 */
export const LOB_SIM_ABI = 'bread-lobbers/2';

export const LOB_META: GameMeta = Object.freeze({
  id: LOB_ID,
  title: 'Bread Lobbers',
  tagline: 'Lob bread across the pond. Mind the wind.',
  description:
    'Two to four ducks trade lobbed bread across sandy pond banks that crumble under every hit. Set the angle and the power, read the wind, and pick from six kinds of bread. A duck that ends up in the pond is out.',
  kind: 'party' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 4 }),
  modes: Object.freeze(['vs-ai'] as const),
  // Strictly alternating turns, and a shot is fully determined by the state, the angle, the power
  // and the bread: one small message per turn replays it on a peer (LAN class A).
  net: 'turn' as const,
  // Turn-based, but the bread flies and the sand settles on the clock.
  simHz: 30,
  // Keys alone play it (the mouse slingshot is an extra), and the glyph renderer covers ASCII and
  // monochrome terminals. Not 'D': the turn timer needs a screen that repaints on its own.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // The whole 160×80 map at about three map pixels per half block, plus three rows of controls.
  minCols: 56,
  minRows: 17,
  simAbi: LOB_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#E8B04A'),
  icon: Object.freeze({ g0: 'B', g1: '◠' }),
});
