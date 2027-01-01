/**
 * Snake as an engine GameModule: steer a growing snake around a fixed 28×18 garden, solo, 60 Hz.
 *
 * The pieces live in small files next to this one (the legacy Ink game in index.tsx keeps
 * working from the same rules):
 * - logic.ts               the rules (shared with the legacy game)
 * - meta.ts                catalog metadata (importable without loading the game)
 * - module-keymap.ts       actions, default keys, clicks, and the input type
 * - module-state.ts        the state and the pure `step` around logic.ts, juice and game events
 * - module-save.ts         Continue-shelf saves
 * - bot.ts                 the bot (easy, normal, hard)
 * - demo.ts                the attract preview
 * - surface-*.ts, palette.ts, font.ts   the renderer
 *
 * The catalog loads this file lazily: `import('./snake/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { snakeBot } from './bot.js';
import { SNAKE_DEMO } from './demo.js';
import { SNAKE_META } from './meta.js';
import { ACTION_GO, SNAKE_KEYMAP, snakeInput, type SnakeInput } from './module-keymap.js';
import { deserializeSnake, serializeSnake } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainSnake, initSnake, snakeIdle, snakeXp, stepSnake, type SnakeGame } from './module-state.js';
import { drawSnakeTitleCard, renderSnake } from './surface-render.js';

/** The key of the first card and of the last, for the key bar of `sudocade snake`. */
const START_KEYS: readonly ScreenKey[] = [{ action: ACTION_GO, label: 'Start' }];
const AGAIN_KEYS: readonly ScreenKey[] = [{ action: ACTION_GO, label: 'Play again' }];

export const snake: GameModule<SnakeGame, SnakeInput> = defineGame<SnakeGame, SnakeInput>({
  meta: SNAKE_META,
  keymap: SNAKE_KEYMAP,
  init: (seed, opts) => initSnake(seed, opts),
  step: (state, inputs) => stepSnake(state, inputs),
  render: (state, view, ctx) => renderSnake(state, view, ctx),
  input: snakeInput,
  idle: snakeIdle,
  screenKeys: ({ phase }) => (phase === 'ready' ? START_KEYS : phase === 'over' ? AGAIN_KEYS : undefined),
  bot: snakeBot,
  serialize: serializeSnake,
  deserialize: deserializeSnake,
  demo: SNAKE_DEMO,
  titleCard: drawSnakeTitleCard,
  events: Object.freeze({
    drain: drainSnake,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: snakeXp,
  }),
});

export default snake;
