/**
 * Bug Sweeper's static metadata, in a module that imports nothing but contracts, so the catalog and
 * the picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const SWEEP_ID = 'bug-sweeper';

/**
 * Version tag of the simulation. Bump it whenever a recorded run would play out differently: the
 * layout seeding (`layoutSeed`), bug placement in logic.ts, the difficulty table, the scoring, the
 * order inputs apply in, or the camera rules clicks are resolved with.
 */
export const SWEEP_SIM_ABI = 'bug-sweeper/1';

export const SWEEP_META: GameMeta = Object.freeze({
  id: SWEEP_ID,
  title: 'Bug Sweeper',
  tagline: 'Find every bug without touching one.',
  description:
    'Each number says how many bugs hide next to that tile. Flag them, open the rest, and clear the codebase. The first reveal is always safe; boards run from a tidy script to a scrolling monorepo.',
  kind: 'puzzle' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // The layout is a pure function of the seed, the board number and the first reveal
  // (module-state.ts `bugLayout`), so a same-seed race only needs the host to send them; there is
  // no LAN mode yet, so the game declares none.
  net: 'local' as const,
  // Nothing moves on its own except the clock and short animations; 30 Hz is plenty.
  simHz: 30,
  // Keys and ASCII are enough to play (mouse-first, not mouse-only); the timer counts steps.
  minTier: 'D' as const,
  needsReleaseEvents: false,
  // Big boards scroll, so any board plays in a small view.
  minCols: 24,
  minRows: 10,
  simAbi: SWEEP_SIM_ABI,
  saveVersion: 1,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#E5707A'),
  icon: Object.freeze({ g0: '*', g1: '✱' }),
});
