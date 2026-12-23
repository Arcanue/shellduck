/**
 * Rock Paper Scissors' static metadata, in a module that imports nothing but contracts, so the
 * catalog and the picker can list the game without loading its code (contracts/game.ts
 * `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const RPS_ID = 'rps';

/** Version tag of the simulation: bump it when a recorded match would play out differently. */
export const RPS_SIM_ABI = 'rps/1';

export const RPS_META: GameMeta = Object.freeze({
  id: RPS_ID,
  title: 'Rock Paper Scissors',
  tagline: 'First to three throws wins; stay unpredictable.',
  description:
    'A race to three against a bot that learns your habits. Both sides lock in a blind throw, then the count reveals them together. Matches follow one another until you leave.',
  kind: 'quick' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 2 }),
  modes: Object.freeze(['vs-ai'] as const),
  // Simultaneous blind throws: ready for commit-reveal LAN play once the hub offers it (the state
  // keeps the lock, the hidden throw and the revealed throw apart; module-state.ts).
  net: 'commit-reveal' as const,
  simHz: 30,
  // Keys only, nothing timed on the player's side: playable on any terminal, even without colour.
  minTier: 'D' as const,
  needsReleaseEvents: false,
  minCols: 32,
  minRows: 12,
  simAbi: RPS_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#F28FB4'),
  icon: Object.freeze({ g0: '@', g1: '◐' }),
});
