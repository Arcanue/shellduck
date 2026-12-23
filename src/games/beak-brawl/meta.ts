/**
 * Beak Brawl's static metadata, in a module that imports nothing but contracts so the catalog and
 * the picker can list the game without loading its code.
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const BEAK_BRAWL_ID = 'beak-brawl';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: a
 * frame data number, a rule in sim.ts, the bot, the menus' step rules or the input packing.
 */
export const BEAK_BRAWL_SIM_ABI = 'beak-brawl/3';

export const BEAK_BRAWL_META: GameMeta = Object.freeze({
  id: BEAK_BRAWL_ID,
  title: 'Beak Brawl',
  tagline: 'Four ducks, one dock: a one-on-one fighter.',
  description:
    'A friendly one-on-one fighter. Light, Heavy and Special with a direction, a Brace that turns a hit away when timed, throws that beat it, and a Bread Meter for the big moves. Best of three rounds against three bot levels, plus Tactics (turn-based, secret picks), an Arcade ladder and a training room.',
  kind: 'action' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 2, max: 2 }),
  modes: Object.freeze(['vs-ai'] as const),
  // One byte of buttons per player per frame, integer state, save/load/hash: built for rollback.
  net: 'rollback' as const,
  simHz: 60,
  // Sixteen colours and no mouse are enough; without colour the fighters are told apart by shape.
  minTier: 'C' as const,
  // Without key-release events the taps scheme takes over (controls.ts).
  needsReleaseEvents: false,
  // The play view of a 60×20 window. From 76 columns both fighters stand at their true distance; below
  // that the camera draws them closer together when they are far apart (surface-scene.ts, `pinch`).
  scenic: true,
  minCols: 56,
  minRows: 18,
  simAbi: BEAK_BRAWL_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#F2B63D'),
  icon: Object.freeze({ g0: '><', g1: '≷≶' }),
});
