/**
 * Chess's static metadata, in a module that imports nothing but contracts, so the catalog and the
 * picker can list the game without loading its code (contracts/game.ts `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the classic Ink game used the same id). */
export const CHESS_ID = 'chess';

/** Version tag of the simulation: bump it when a recorded match would play out differently. */
export const CHESS_SIM_ABI = 'chess/1';

/** Version of the Continue-shelf save format (module-save.ts writes it into every save too). */
export const CHESS_SAVE_VERSION = 1;

export const CHESS_META: GameMeta = Object.freeze({
  id: CHESS_ID,
  title: 'Chess',
  tagline: 'Full-rules chess: click, drag or type your moves.',
  description:
    'Every rule is in: castling, en passant, promotion to the piece you choose, and draws by repetition, fifty moves or bare kings. Click or drag a piece, steer a cursor, or type moves like Nf3. Pick your side, the strength of the built-in engine (easy, normal or hard) and an optional clock.',
  kind: 'board' as const,
  pacing: 'turn-based' as const,
  players: Object.freeze({ min: 2, max: 2 }),
  modes: Object.freeze(['vs-ai'] as const),
  // Strictly alternating moves, every one checked against the rules: ready for turn-relay LAN play.
  net: 'turn' as const,
  simHz: 30,
  // Keyboard only, nothing timed unless a clock is chosen: playable on any terminal, even without colour.
  minTier: 'D' as const,
  needsReleaseEvents: false,
  minCols: 36,
  minRows: 12,
  simAbi: CHESS_SIM_ABI,
  saveVersion: CHESS_SAVE_VERSION,
  pixelModes: Object.freeze(['half'] as const),
  accent: hex('#E9C46A'),
  icon: Object.freeze({ g0: 'N', g1: '♞' }),
});
