/**
 * Beamcatcher as an engine GameModule: a ship shooter where the enemy's beams are your ammunition.
 * Solo, 60 steps a second.
 *
 * - meta.ts             catalog metadata (importable without loading the game)
 * - types.ts, tuning.ts the state and every number
 * - waves.ts, upgrades.ts   who comes, and the cards between the waves
 * - logic.ts, bosses.ts the rules of a wave
 * - module-state.ts     the phases around them, inputs, events, results
 * - module-keymap.ts    keys, control schemes, mouse
 * - module-save.ts      Continue-shelf saves
 * - bot.ts, demo.ts, golden.ts   the pilot, the preview, the pinned replays
 * - surface-render*.ts  the picture, the words, and the same in plain characters
 */

import type { GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { beamBot } from './bot.js';
import { BEAMCATCHER_DEMO } from './demo.js';
import { BEAMCATCHER_META } from './meta.js';
import { CUES, CUE_KIT_FALLBACK } from './module-cues.js';
import { BEAMCATCHER_CONTROLS, BEAMCATCHER_KEYMAP, beamInput, beamSample, beamScreenKeys } from './module-keymap.js';
import { deserializeBeam, serializeBeam } from './module-save.js';
import { beamIdle, beamXp, drainBeam, initBeam, stepBeam } from './module-state.js';
import { drawBeamTitleCard, renderBeam } from './surface-render.js';
import type { BeamInput, BeamState } from './types.js';

export const beamcatcher: GameModule<BeamState, BeamInput> = defineGame<BeamState, BeamInput>({
  meta: BEAMCATCHER_META,
  keymap: BEAMCATCHER_KEYMAP,
  controls: BEAMCATCHER_CONTROLS,
  screenKeys: beamScreenKeys,
  init: (seed, opts) => initBeam(seed, opts),
  step: (state, inputs) => stepBeam(state, inputs),
  render: (state, view, ctx) => renderBeam(state, view, ctx),
  input: beamInput,
  sample: beamSample,
  idle: beamIdle,
  bot: beamBot,
  serialize: serializeBeam,
  deserialize: deserializeBeam,
  demo: BEAMCATCHER_DEMO,
  titleCard: drawBeamTitleCard,
  events: Object.freeze({
    drain: drainBeam,
    achievements: ACHIEVEMENTS,
    cues: CUES,
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: beamXp,
  }),
});

export default beamcatcher;
