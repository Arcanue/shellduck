/**
 * Chess as an engine GameModule: you against the built-in engine (easy, normal or hard), with the
 * full rules, an optional clock, and three ways to move (mouse, cursor, typed notation). 30 Hz,
 * turn-based. Agent seats (Claude, Codex) get a scored shortlist through `candidates` and the game
 * in words through `publicState`.
 *
 * Files next to this one (the classic Ink game in index.tsx keeps working from logic.ts, board.ts
 * and classic-ai.ts; this module reuses the rules in logic.ts and nothing else of it):
 * - meta.ts            catalog metadata
 * - search.ts          node-budgeted, resumable alpha-beta (no clock, no random source)
 * - module-state.ts    state, step, events, clocks
 * - module-keymap.ts   keys, typed moves, mouse
 * - module-agent.ts    candidates and publicState for agent seats
 * - talk.ts            what the opponent has to say about the game
 * - module-save.ts     Continue-shelf saves (versioned)
 * - bot.ts, demo.ts    the bot (search sliced over its think steps) and the attract preview
 * - palette.ts, pieces.ts, surface-*.ts   colours, sprites, layout and renderer
 * - golden.ts          pinned replays
 *
 * The catalog loads this file lazily: `import('./chess/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { chessBot, warmRestoredSearches } from './bot.js';
import { CHESS_DEMO } from './demo.js';
import { CHESS_META } from './meta.js';
import { chessCandidates, chessPublicState } from './module-agent.js';
import { ACTION_LEFT, ACTION_SELECT, CHESS_KEYMAP, chessInput } from './module-keymap.js';
import { deserializeChess, serializeChess } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, chessIdle, chessXp, drainChess, initChess, stepChess, type ChessGame, type ChessInput } from './module-state.js';
import { drawChessTitleCard, renderChess } from './surface-render.js';
import { chessTalk } from './talk.js';

/** The keys of the setup card, for the key bar of `sudocade chess`. */
const SETUP_KEYS: readonly ScreenKey[] = [
  { action: ACTION_SELECT, label: 'Start' },
  { action: ACTION_LEFT, label: 'Choose' },
];

export const chess: GameModule<ChessGame, ChessInput> = defineGame<ChessGame, ChessInput>({
  meta: CHESS_META,
  keymap: CHESS_KEYMAP,
  init: (seed, opts) => initChess(seed, opts),
  step: (state, inputs) => stepChess(state, inputs),
  render: (state, view, ctx) => renderChess(state, view, ctx),
  input: chessInput,
  idle: chessIdle,
  screenKeys: (state) => (state.phase === 'setup' ? SETUP_KEYS : undefined),
  bot: chessBot,
  candidates: chessCandidates,
  publicState: chessPublicState,
  talk: chessTalk,
  serialize: serializeChess,
  deserialize: (data) => {
    const state = deserializeChess(data);
    warmRestoredSearches(state);
    return state;
  },
  demo: CHESS_DEMO,
  titleCard: drawChessTitleCard,
  events: Object.freeze({
    drain: drainChess,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: chessXp,
  }),
});

export default chess;
