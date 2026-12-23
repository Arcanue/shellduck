/**
 * Hangman's static metadata, in a module that imports nothing but contracts, so the catalog and the
 * picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const HM_ID = 'hangman';

/**
 * Version tag of the simulation: bump it when a recorded match would play out differently (the
 * rules, the word list or its order, how offers and hints draw from the RNG, the bot's timing).
 */
export const HM_SIM_ABI = 'hangman/1';

/** Version of the Continue-shelf save format (module-save.ts). */
export const HM_SAVE_VERSION = 1;

export const HM_META: GameMeta = Object.freeze({
  id: HM_ID,
  title: 'Hangman',
  tagline: 'Guess the secret word before the last balloon pops.',
  description:
    'A duckling rides seven balloons over the pond. Guess the hidden word letter by letter: every miss pops a balloon. Swap roles to set a word and watch the opponent guess yours.',
  kind: 'word' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 2 }),
  modes: Object.freeze(['vs-ai'] as const),
  // One seat holds the secret: over LAN the host keeps it and sends the guesser only what
  // module-state.ts `redactHm` leaves. No LAN mode is offered yet.
  net: 'host-secret' as const,
  simHz: 30,
  // Keyboard only, nothing timed: playable on any terminal, even without colour.
  minTier: 'D' as const,
  needsReleaseEvents: false,
  scenic: true,
  minCols: 40,
  minRows: 14,
  simAbi: HM_SIM_ABI,
  saveVersion: HM_SAVE_VERSION,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#8CC084'),
  icon: Object.freeze({ g0: 'W', g1: 'Ω' }),
});
