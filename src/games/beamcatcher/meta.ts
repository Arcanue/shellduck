/**
 * Beamcatcher's static metadata, in a module that imports nothing but contracts so the catalog and
 * the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const BEAMCATCHER_ID = 'beamcatcher';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: any
 * number in tuning.ts, the waves, the bosses, the cards, the order things happen in within a step,
 * or anything that draws from the state's two random streams.
 */
export const BEAMCATCHER_SIM_ABI = 'beamcatcher/1';

export const BEAMCATCHER_META: GameMeta = Object.freeze({
  id: BEAMCATCHER_ID,
  title: 'Beamcatcher',
  tagline: 'Catch their beams. Throw them back.',
  description:
    'Magpie airships have come to steal the moon, and one duck in a patched-up tin rocket is in the way. Your gun fires by itself. Raise the shield to catch their beams, then blast everything you caught back at once. Three chapters, three flagships, and a Long Night after that.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  net: 'local' as const,
  // Beams cross the screen in under two seconds and a perfect catch is a matter of ten steps.
  simHz: 60,
  // The gun fires by itself and the shield is a tap, so nothing needs two held keys; the glyph
  // renderer covers 16 colours, monochrome and ASCII.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  scenic: true,
  // Glyphs from here up; the picture starts at 56×18 (surface-layout.ts).
  minCols: 40,
  minRows: 16,
  simAbi: BEAMCATCHER_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#5CE1E6'),
  icon: Object.freeze({ g0: 'Y', g1: '⌖' }),
});
