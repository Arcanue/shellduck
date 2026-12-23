/**
 * Snake's static metadata, in a module that imports nothing but contracts so the catalog and the
 * picker can list the game (cards, tiers, modes, size) without loading its code (contracts/game.ts
 * `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const SNAKE_ID = 'snake';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: the
 * rules in logic.ts, the world size, the speed curve, the per-run seeding, the order inputs apply in,
 * or anything the juice draws from the cosmetic stream.
 */
export const SNAKE_SIM_ABI = 'snake/1';

export const SNAKE_META: GameMeta = Object.freeze({
  id: SNAKE_ID,
  title: 'Snake',
  tagline: 'Eat, grow, and never bite your own tail.',
  description:
    'Steer a growing snake around a walled garden. It speeds up as it grows, stones sprout at every level, and golden apples pay big but wilt fast.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // The world is a fixed 28×18 garden seeded per run, so a same-seed race is possible later; there
  // is no LAN mode yet, so it declares none.
  net: 'local' as const,
  // Moves happen every 62–145 ms; a 60 Hz step lands them within 17 ms of the ideal beat.
  simHz: 60,
  // Turns are taps (no holds), so it plays the same without release events or a mouse; the ASCII
  // glyph renderer covers 16-colour and monochrome terminals.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // The whole garden at one half-block per cell, with the HUD in the border.
  minCols: 30,
  minRows: 11,
  simAbi: SNAKE_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#59C46A'),
  icon: Object.freeze({ g0: 'S', g1: '§' }),
});
