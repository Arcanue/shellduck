/**
 * Puddleton Caper as an engine GameModule: an open city of canals and bakeries seen from above. Drive
 * anything with wheels, run bread for Nana, trade crumbs, and stay ahead of the Goose Patrol.
 *
 * The pieces live in small files next to this one:
 * - meta.ts                    catalog metadata (importable without loading the game)
 * - city.ts, city-graph.ts, city-types.ts   the city from a seed, its streets and the way between places
 * - cars.ts, missions.ts       vehicles, the story, the side jobs, everything anybody says
 * - sim-*.ts                   the rules: driving, traffic, townsfolk, the patrol, jobs, trade
 * - module-state.ts            a new run, one step, events
 * - module-keymap.ts           keys, the Hold and Cruise schemes, the pad behind `input` and `sample`
 * - module-save.ts             Continue-shelf saves
 * - bot.ts, demo.ts, golden.ts the autopilot, the preview, pinned replays
 * - palette.ts, ground.ts, sprites.ts, roofs.ts, surface-*.ts   the renderer
 *
 * The catalog loads this file lazily: `import('./puddleton-caper/engine.js').then((m) => m.default)`.
 */

import type { GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { caperBot } from './bot.js';
import { CAPER_DEMO } from './demo.js';
import { CAPER_META } from './meta.js';
import { CUES, CUE_KIT_FALLBACK } from './module-cues.js';
import { CAPER_CONTROLS, CAPER_KEYMAP, createCaperPad } from './module-keymap.js';
import { deserializeCaper, serializeCaper } from './module-save.js';
import { caperIdle, caperXp, drainCaper, initCaper, stepCaper } from './module-state.js';
import { ACHIEVEMENTS } from './achievements.js';
import type { CaperInput, CaperState } from './sim-types.js';
import { drawCaperTitleCard, renderCaper } from './surface-render.js';

/** The local keyboard and mouse: one per process, like the keyboard itself. */
const PAD = createCaperPad();

export const puddletonCaper: GameModule<CaperState, CaperInput> = defineGame<CaperState, CaperInput>({
  meta: CAPER_META,
  keymap: CAPER_KEYMAP,
  controls: CAPER_CONTROLS,
  init: (seed, opts) => initCaper(seed, opts),
  step: (state, inputs) => stepCaper(state, inputs),
  render: (state, view, ctx) => renderCaper(state, view, ctx),
  input: (ev, ctx) => PAD.input(ev, ctx),
  sample: (ctx) => PAD.sample(ctx),
  // A press still waiting for its step is input on its way: the host must not sleep on it.
  idle: (state) => PAD.waiting === 0 && caperIdle(state),
  bot: caperBot,
  serialize: serializeCaper,
  deserialize: deserializeCaper,
  demo: CAPER_DEMO,
  titleCard: drawCaperTitleCard,
  events: Object.freeze({
    drain: drainCaper,
    achievements: ACHIEVEMENTS,
    cues: CUES,
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: caperXp,
  }),
});

export default puddletonCaper;
