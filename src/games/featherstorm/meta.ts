/**
 * Featherstorm's static metadata, in a module that imports nothing but contracts so the catalog and
 * the picker can list the game (cards, tiers, modes, size) without loading its code
 * (contracts/game.ts `GameCatalogEntry`).
 *
 * Featherstorm is a working title (DECISIONS.md D7).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const FEATHERSTORM_ID = 'featherstorm';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: the
 * level text, any number in sim-tuning.ts, the order inputs or enemies are processed in, the grid
 * walk in sim-grid.ts, or anything that draws from the state's RNG.
 */
export const FEATHERSTORM_SIM_ABI = 'featherstorm/1';

export const FEATHERSTORM_META: GameMeta = Object.freeze({
  id: FEATHERSTORM_ID,
  title: 'Featherstorm',
  tagline: 'A duck, a crumb blaster and a flooded waterworks.',
  description:
    'The mill wheel ran backwards and the waterworks filled with the Murk. Wade in as a duck in a rain slicker: find the valve wheel, turn the sluice gate, pop wind-up pests with crumbs and water, and reach the outflow hatch. A first-person vertical slice: one level, two blasters, three kinds of pest.',
  kind: 'action' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // The simulation is fixed point and seeded, so co-op can come later; the slice has no LAN mode.
  net: 'local' as const,
  // Input is sampled every step: at 60 Hz a key or a mouse flick waits at most 17 ms for the sim.
  simHz: 60,
  // Playable without key releases (the latch scheme), without a mouse, on 16 colours and without
  // colour (glyph shading), so Tier C terminals get it too. It is real time, so never Tier D.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // 40×14 leaves a 40×24 pixel view above the two HUD rows: walls, doors and pests still read.
  minCols: 40,
  minRows: 14,
  simAbi: FEATHERSTORM_SIM_ABI,
  saveVersion: 1,
  // The view is always blitted in half blocks (or drawn as shaded glyphs on 16 colours and
  // monochrome): finer root pixel modes would be ladder rungs that change nothing on screen.
  pixelModes: Object.freeze(['half'] as const),
  // The valve wheel's yellow against the waterworks' teal.
  accent: hex('#F2C230'),
  icon: Object.freeze({ g0: 'F', g1: '≈' }),
});
