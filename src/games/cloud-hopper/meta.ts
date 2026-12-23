/**
 * Cloud Hopper's static metadata, kept in a module that imports nothing but contracts so the
 * catalog and picker can list the game (cards, tiers, modes, size) without loading its code
 * (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const CLOUD_HOPPER_ID = 'cloud-hopper';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently:
 * physics constants in logic.ts, the world width, the per-run spire seeding, the ready-phase hover
 * table, the order inputs are applied in, or anything the juice draws from the cosmetic RNG.
 */
export const CLOUD_HOPPER_SIM_ABI = 'cloud-hopper/2';

export const CLOUD_HOPPER_META: GameMeta = Object.freeze({
  id: CLOUD_HOPPER_ID,
  title: 'Cloud Hopper',
  tagline: 'One button. Endless sky. Flap!',
  description:
    'Guide Cinder, a tiny ember spark-bird, through the gaps between floating crystal spires. The sky turns from day to sunset to starry night as your score climbs, with medals to win along the way.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // The simulation is already same-seed ready (a fixed world width and per-run spire seeds that do
  // not depend on how the player flies), but there is no LAN mode yet, so it declares none.
  net: 'local' as const,
  // logic.ts integrates at 60 Hz; its flap arc and gravity were tuned for exactly that step.
  simHz: 60,
  // One button and no holds: playable without release events, without a mouse and in 'cell' pixel
  // mode with ASCII glyphs, so 256/16-colour terminals (Tier C) can still fly.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // 32×11 still fits the whole 100-unit sky (9 sky rows) and a readable score.
  scenic: true,
  minCols: 32,
  minRows: 11,
  simAbi: CLOUD_HOPPER_SIM_ABI,
  saveVersion: 1,
  // The world is always blitted in 'half' blocks (surface-render.ts): finer root pixel modes would
  // be ladder rungs that change nothing on screen.
  pixelModes: Object.freeze(['half'] as const),
  // Cinder's ember orange: the accent the legacy game framed itself with.
  accent: hex('#FF9A4D'),
  icon: Object.freeze({ g0: '*', g1: '✦' }),
});
