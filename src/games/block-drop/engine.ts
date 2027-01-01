/**
 * Block Drop as an engine GameModule: steer and turn falling four-cell pebbles into a 12×18 pond,
 * solo, 60 Hz. The engine port has its own rules and look (synthesis §6.1, risk R9, DECISIONS D6);
 * the legacy Ink game in index.tsx keeps logic.ts and still runs from the legacy CLI.
 *
 * The pieces live in small files next to this one:
 * - rules.ts               the rules (pond, shapes, nudges, randomiser, speed table, scoring)
 * - meta.ts                catalog metadata (importable without loading the game)
 * - module-keymap.ts       actions, default keys, clicks, and the input type
 * - module-state.ts        the state and the pure `step` around rules.ts, juice and game events
 * - module-save.ts         Continue-shelf saves
 * - bot.ts                 the placement bot (easy, normal, hard)
 * - demo.ts                the attract preview
 * - surface-*.ts, palette.ts   the renderer
 *
 * The catalog loads this file lazily: `import('./block-drop/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { blockDropBot } from './bot.js';
import { BLOCK_DROP_DEMO } from './demo.js';
import { BLOCK_DROP_META } from './meta.js';
import { ACTION_GO, BLOCK_DROP_KEYMAP, blockDropInput, type BlockDropInput } from './module-keymap.js';
import { deserializeBlockDrop, serializeBlockDrop } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, blockDropIdle, blockDropXp, drainBlockDrop, initBlockDrop, stepBlockDrop, type BlockDropGame } from './module-state.js';
import { drawBlockDropTitleCard, renderBlockDrop } from './surface-render.js';

/** The key of the first card and of the last, for the key bar of `sudocade block-drop`. */
const START_KEYS: readonly ScreenKey[] = [{ action: ACTION_GO, label: 'Start' }];
const AGAIN_KEYS: readonly ScreenKey[] = [{ action: ACTION_GO, label: 'Play again' }];

export const blockDrop: GameModule<BlockDropGame, BlockDropInput> = defineGame<BlockDropGame, BlockDropInput>({
  meta: BLOCK_DROP_META,
  keymap: BLOCK_DROP_KEYMAP,
  init: (seed, opts) => initBlockDrop(seed, opts),
  step: (state, inputs) => stepBlockDrop(state, inputs),
  render: (state, view, ctx) => renderBlockDrop(state, view, ctx),
  input: blockDropInput,
  idle: blockDropIdle,
  screenKeys: ({ phase }) => (phase === 'ready' ? START_KEYS : phase === 'over' ? AGAIN_KEYS : undefined),
  bot: blockDropBot,
  serialize: serializeBlockDrop,
  deserialize: deserializeBlockDrop,
  demo: BLOCK_DROP_DEMO,
  titleCard: drawBlockDropTitleCard,
  events: Object.freeze({
    drain: drainBlockDrop,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: blockDropXp,
  }),
});

export default blockDrop;
