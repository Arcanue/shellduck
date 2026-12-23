/**
 * Featherstorm as an engine GameModule: a first-person crumb blaster in a flooded waterworks,
 * drawn by a grid ray caster in half blocks. Solo, 60 Hz, one level in this slice.
 *
 * You are a duck. Pests have moved into the old waterworks: fuzzy Gnatlings, wind-up Snapjaws and
 * tin Heron Sentries. Find the valve wheel, turn the sluice gate and leave by the outflow hatch.
 * Nothing is hurt: pests pop into confetti, and a duck that loses its fluff is merely soaked.
 *
 * The pieces live in small files next to this one:
 * - meta.ts                catalog metadata (importable without loading the game)
 * - level.ts               the level format, its checks and the waterworks map
 * - sim-tuning.ts          every number the rules use: the weapon and enemy tables
 * - sim-types.ts           the state and the input type
 * - sim-grid.ts            fixed-point grid maths: sight lines, movement, path finding
 * - sim-weapons.ts, sim-enemies.ts   the two blasters and the three state machines
 * - module-state.ts        init and the pure fixed step, events and XP
 * - module-keymap.ts       the keymap, the two control schemes (hold, latch) and the mouse
 * - module-save.ts         Continue-shelf saves
 * - module-cues.ts         sounds
 * - bot.ts, demo.ts        the autopilot and the attract preview
 * - raycast.ts, textures.ts, sprites.ts, palette.ts, detail.ts, surface-*.ts   the renderer
 *
 * The catalog loads this file lazily: `import('./featherstorm/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { featherstormBot } from './bot.js';
import { FEATHERSTORM_DEMO } from './demo.js';
import { FEATHERSTORM_META } from './meta.js';
import { CUES, CUE_KIT_FALLBACK } from './module-cues.js';
import { ACTION, FEATHERSTORM_CONTROLS, FEATHERSTORM_KEYMAP, featherstormInput, featherstormSample } from './module-keymap.js';
import { deserializeFeatherstorm, serializeFeatherstorm } from './module-save.js';
import { drainFeatherstorm, featherstormIdle, featherstormXp, initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { mouseLooks, type FsInput, type FsState } from './sim-types.js';
import { drawFeatherstormTitleCard, renderFeatherstorm } from './surface-render.js';

/** The key of the first card and of the last, for the host's key bar: a click where the mouse looks. */
const cardKeys = (label: string): readonly (readonly ScreenKey[])[] => [[{ action: ACTION.fire, label }], [{ action: ACTION.point, label }]];
const START_KEYS = cardKeys('Start');
const AGAIN_KEYS = cardKeys('Play again');

export const featherstorm: GameModule<FsState, FsInput> = defineGame<FsState, FsInput>({
  meta: FEATHERSTORM_META,
  keymap: FEATHERSTORM_KEYMAP,
  controls: FEATHERSTORM_CONTROLS,
  init: (seed, opts) => initFeatherstorm(seed, opts),
  step: (state, inputs) => stepFeatherstorm(state, inputs),
  render: (state, view, ctx) => renderFeatherstorm(state, view, ctx),
  input: featherstormInput,
  sample: featherstormSample,
  idle: featherstormIdle,
  screenKeys: (state) => (state.phase === 'play' ? undefined : (state.phase === 'ready' ? START_KEYS : AGAIN_KEYS)[mouseLooks(state.scheme) ? 1 : 0]),
  bot: featherstormBot,
  serialize: serializeFeatherstorm,
  deserialize: deserializeFeatherstorm,
  demo: FEATHERSTORM_DEMO,
  titleCard: drawFeatherstormTitleCard,
  events: Object.freeze({
    drain: drainFeatherstorm,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: featherstormXp,
  }),
});

export default featherstorm;
