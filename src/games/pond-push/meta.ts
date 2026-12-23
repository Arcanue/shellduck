/**
 * Pond Push's static metadata, in a module that imports nothing but contracts, so the catalog and the
 * picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 *
 * Pond Push is an original simultaneous knockout game (catalog report 04 §5.4, working title):
 * rubber ducks on a shrinking ice floe, every player plans every duck's slide in secret, then all of
 * them slide at once.
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key. */
export const POND_PUSH_ID = 'pond-push';

/** Version tag of the simulation: bump it when the same plans would resolve differently. */
export const POND_PUSH_SIM_ABI = 'pond-push/2'; // 2: house players, the setup card, the chosen bot level and the person's seat are in the state

export const POND_PUSH_META: GameMeta = Object.freeze({
  id: POND_PUSH_ID,
  title: 'Pond Push',
  tagline: 'Plan every slide in secret. Then everyone lets go at once.',
  description:
    'Rubber ducks on an ice floe that cracks smaller every round. Give each duck a direction and a push, lock in, and watch every duck slide at once. Bump rivals into the pond; the last player with a duck on the ice wins. Two players, or three and four with bots.',
  kind: 'party' as const,
  // Blind commit: planning ends on a timer (planSeconds), and an agent seat answers with a plan before it.
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 4 }),
  modes: Object.freeze(['vs-ai'] as const),
  // Class B: plans travel as commitments, then reveals; both peers resolve them with fixed-point physics.
  net: 'commit-reveal' as const,
  simHz: 30,
  minTier: 'C' as const,
  needsReleaseEvents: false,
  minCols: 56,
  minRows: 18,
  simAbi: POND_PUSH_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#8FD3E8'),
  icon: Object.freeze({ g0: 'o>', g1: '●▸' }),
});
