/**
 * Cloud Hopper as an engine GameModule: one-button flight through crystal spires, solo, 60 Hz.
 *
 * The pieces live in small files next to this one:
 * - meta.ts            catalog metadata (importable without loading the game)
 * - module-keymap.ts   actions, default keys and the input mapping
 * - module-state.ts    the state and the pure `step` around the legacy physics in logic.ts
 * - module-fx.ts       deterministic juice (particles, popups, callouts)
 * - module-save.ts     Continue-shelf saves
 * - demo.ts            the bot and the attract-mode spec
 * - surface-render*.ts the renderer
 *
 * The catalog loads this file lazily: `import('./cloud-hopper/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { CLOUD_HOPPER_DEMO, hopperBot } from './demo.js';
import { CLOUD_HOPPER_KEYMAP, hopInput, type HopInput } from './module-keymap.js';
import { CLOUD_HOPPER_META } from './meta.js';
import { deserializeHopper, serializeHopper } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainHopper, hopperIdle, hopperXp, initHopper, stepHopper, type HopperState } from './module-state.js';
import { drawHopperTitleCard, renderHopper } from './surface-render.js';

export const cloudHopper: GameModule<HopperState, HopInput> = defineGame<HopperState, HopInput>({
  meta: CLOUD_HOPPER_META,
  keymap: CLOUD_HOPPER_KEYMAP,
  init: (seed, opts) => initHopper(seed, opts),
  step: (state, inputs) => stepHopper(state, inputs),
  render: (state, view, ctx) => renderHopper(state, view, ctx),
  input: hopInput,
  idle: hopperIdle,
  bot: hopperBot,
  serialize: serializeHopper,
  deserialize: deserializeHopper,
  demo: CLOUD_HOPPER_DEMO,
  titleCard: drawHopperTitleCard,
  events: Object.freeze({
    drain: drainHopper,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: hopperXp,
  }),
});

export default cloudHopper;
