/**
 * Merge Up as an engine GameModule: slide a 4×4 board, merge equal tiles, climb to 2048, solo.
 *
 * The pieces live in small files next to this one (the legacy Ink game in index.tsx keeps working
 * from the same rules):
 * - logic.ts               the rules (shared with the legacy game)
 * - meta.ts                catalog metadata (importable without loading the game)
 * - module-keymap.ts       actions, default keys, clicks, and the input type
 * - module-state.ts        the state and the pure `step` around logic.ts, animation and game events
 * - module-save.ts         Continue-shelf saves
 * - bot.ts                 the bot (easy, normal, hard), the demo's autopilot
 * - demo.ts                the attract preview
 * - surface-*.ts, palette.ts   the renderer
 *
 * The catalog loads this file lazily: `import('./merge-up/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { mergeBot } from './bot.js';
import { MERGE_UP_DEMO } from './demo.js';
import { MERGE_UP_META } from './meta.js';
import { MERGE_UP_KEYMAP, mergeInput, type MergeInput } from './module-keymap.js';
import { deserializeMerge, serializeMerge } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainMerge, initMerge, mergeIdle, mergeXp, stepMerge, type MergeGame } from './module-state.js';
import { drawMergeTitleCard, renderMerge } from './surface-render.js';

export const mergeUp: GameModule<MergeGame, MergeInput> = defineGame<MergeGame, MergeInput>({
  meta: MERGE_UP_META,
  keymap: MERGE_UP_KEYMAP,
  init: (seed, opts) => initMerge(seed, opts),
  step: (state, inputs) => stepMerge(state, inputs),
  render: (state, view, ctx) => renderMerge(state, view, ctx),
  input: mergeInput,
  idle: mergeIdle,
  bot: mergeBot,
  serialize: serializeMerge,
  deserialize: deserializeMerge,
  demo: MERGE_UP_DEMO,
  titleCard: drawMergeTitleCard,
  events: Object.freeze({
    drain: drainMerge,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: mergeXp,
  }),
});

export default mergeUp;
