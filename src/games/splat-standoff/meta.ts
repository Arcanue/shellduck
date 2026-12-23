/**
 * Splat Standoff's static metadata, in a module that imports nothing but contracts, so the catalog
 * and the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const SPLAT_ID = 'splat-standoff';

/** Version tag of the simulation: bump it when a recorded match would play out differently. */
export const SPLAT_SIM_ABI = 'splat-standoff/1';

export const SPLAT_META: GameMeta = Object.freeze({
  id: SPLAT_ID,
  title: 'Splat Standoff',
  tagline: 'A blind paintball duel across the pond. Read the rival, then splat.',
  description:
    'Two ducks hide behind five covers each. Every round both secretly pick a move and an action (Shoot, Brace, Reload or Lob), lock in, and the reveal shows who got splatted. Shooting gives your spot away, cover wears down, pellets run out: reads beat luck. Best of three sets.',
  kind: 'party' as const,
  // Rounds wait for both plans; the planning timer and the reveal tick at simHz on the engine clock.
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 2 }),
  modes: Object.freeze(['vs-ai'] as const),
  // Simultaneous blind choices: each round is one commit and one reveal per seat (synthesis §3.10 B).
  net: 'commit-reveal' as const,
  simHz: 30,
  // Keys only, ASCII art without colour: playable on any terminal.
  minTier: 'D' as const,
  needsReleaseEvents: false,
  minCols: 40,
  minRows: 14,
  simAbi: SPLAT_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#FF7A59'),
  icon: Object.freeze({ g0: '*', g1: '✸' }),
});
