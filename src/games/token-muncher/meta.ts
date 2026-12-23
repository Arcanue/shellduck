/**
 * Token Muncher's static metadata, in a module that imports nothing but contracts so the catalog
 * and the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const TOKEN_MUNCHER_ID = 'token-muncher';

/**
 * Version tag of the simulation. Bump it whenever a recorded replay would play out differently: the
 * boards, speeds, bug behaviours, scoring, timers, the RNG draws or the order inputs apply in.
 */
export const TOKEN_MUNCHER_SIM_ABI = 'token-muncher/2';

export const TOKEN_MUNCHER_META: GameMeta = Object.freeze({
  id: TOKEN_MUNCHER_ID,
  title: 'Token Muncher',
  tagline: 'Gobble tokens, dodge the bugs.',
  description:
    'You are a spark racing through a maze, munching tokens while four bugs hunt you. Grab a Debugger to turn the tables and squash them.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  net: 'local' as const,
  // The classic rules (logic.ts) tick in whole milliseconds: 17, 17, 16 per step (50 ms every 3 steps).
  simHz: 60,
  // A latched direction (taken at the next opening) needs no holds and no release events; the
  // glyph renderer covers ASCII and monochrome terminals.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // The whole 33×17 maze at one cell per tile, with the score row above and the status row below.
  minCols: 35,
  minRows: 19,
  simAbi: TOKEN_MUNCHER_SIM_ABI,
  // 2: the classic rules and mazes (saves of the redesigned port, version 1, are refused).
  saveVersion: 2,
  pixelModes: Object.freeze(['cell'] as const),
  accent: hex('#F2D45C'),
  icon: Object.freeze({ g0: 'O', g1: '◉' }),
});
