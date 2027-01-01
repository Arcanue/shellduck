/**
 * Bug Sweeper as an engine GameModule: the deduction puzzle, mouse-first, solo, 30 Hz turn-based.
 *
 * Files next to this one (the legacy Ink game in index.tsx keeps working from logic.ts, the rules
 * both share):
 * - meta.ts            catalog metadata
 * - difficulty.ts      the board sizes and the scoring
 * - module-state.ts    state, step, events, the layout seeding
 * - module-keymap.ts   keys, clicks, wheel, help lines
 * - module-save.ts     Continue-shelf saves
 * - bot.ts, demo.ts    the autopilot and the attract preview
 * - surface-*.ts       layout and renderer
 *
 * The catalog loads this file lazily: `import('./bug-sweeper/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { sweepBot } from './bot.js';
import { SWEEP_DEMO } from './demo.js';
import { SWEEP_META } from './meta.js';
import { ACTION_REVEAL, ACTION_UP, SWEEP_KEYMAP, sweepInput } from './module-keymap.js';
import { deserializeSweep, serializeSweep } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainSweep, initSweep, stepSweep, sweepIdle, sweepViewport, sweepXp, type SweepGame, type SweepInput } from './module-state.js';
import { drawSweepTitleCard, renderSweep } from './surface-render.js';

/** The keys of the list of boards, for the key bar of `sudocade bug-sweeper`. */
const MENU_KEYS: readonly ScreenKey[] = [
  { action: ACTION_REVEAL, label: 'Start' },
  { action: ACTION_UP, label: 'Choose' },
];

export const bugSweeper: GameModule<SweepGame, SweepInput> = defineGame<SweepGame, SweepInput>({
  meta: SWEEP_META,
  keymap: SWEEP_KEYMAP,
  init: (seed, opts) => initSweep(seed, opts),
  step: (state, inputs) => stepSweep(state, inputs),
  render: (state, view, ctx) => renderSweep(state, view, ctx),
  input: sweepInput,
  idle: sweepIdle,
  screenKeys: (state) => (state.phase === 'menu' ? MENU_KEYS : undefined),
  onViewport: sweepViewport,
  bot: sweepBot,
  serialize: serializeSweep,
  deserialize: deserializeSweep,
  demo: SWEEP_DEMO,
  titleCard: drawSweepTitleCard,
  events: Object.freeze({
    drain: drainSweep,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: sweepXp,
  }),
});

export default bugSweeper;
