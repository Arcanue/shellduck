/**
 * Sudoku as an engine GameModule: the number puzzle, solo, 30 Hz turn-based, keys and mouse.
 *
 * Files next to this one (the legacy Ink game in index.tsx keeps working from logic.ts, the rules
 * both share):
 * - meta.ts            catalog metadata
 * - generator.ts       seeded puzzles under a solver-node budget (no clock)
 * - module-state.ts    state, step, events
 * - module-keymap.ts   keys, clicks, help lines
 * - module-save.ts     Continue-shelf saves
 * - bot.ts, demo.ts    the autopilot and the attract preview
 * - surface-*.ts       layout and renderer
 *
 * The catalog loads this file lazily: `import('./sudoku/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { sudokuBot } from './bot.js';
import { SUDOKU_DEMO } from './demo.js';
import { SUDOKU_META } from './meta.js';
import { ACTION_CONFIRM, ACTION_UP, SUDOKU_KEYMAP, sudokuInput } from './module-keymap.js';
import { deserializeSudoku, serializeSudoku } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainSudoku, initSudoku, stepSudoku, sudokuIdle, sudokuViewport, sudokuXp, type SudokuGame, type SudokuInput } from './module-state.js';
import { drawSudokuTitleCard, renderSudoku } from './surface-render.js';

/** The keys of the list of levels, for the key bar of `sudocade sudoku`. */
const MENU_KEYS: readonly ScreenKey[] = [
  { action: ACTION_CONFIRM, label: 'Start' },
  { action: ACTION_UP, label: 'Choose' },
];

export const sudoku: GameModule<SudokuGame, SudokuInput> = defineGame<SudokuGame, SudokuInput>({
  meta: SUDOKU_META,
  keymap: SUDOKU_KEYMAP,
  init: (seed, opts) => initSudoku(seed, opts),
  step: (state, inputs) => stepSudoku(state, inputs),
  render: (state, view, ctx) => renderSudoku(state, view, ctx),
  input: sudokuInput,
  idle: sudokuIdle,
  screenKeys: (state) => (state.phase === 'menu' ? MENU_KEYS : undefined),
  onViewport: sudokuViewport,
  bot: sudokuBot,
  serialize: serializeSudoku,
  deserialize: deserializeSudoku,
  demo: SUDOKU_DEMO,
  titleCard: drawSudokuTitleCard,
  events: Object.freeze({
    drain: drainSudoku,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: sudokuXp,
  }),
});

export default sudoku;
