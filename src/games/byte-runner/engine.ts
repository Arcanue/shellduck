/**
 * Byte Runner as an engine GameModule: a side-scrolling platformer over four hand-made levels, solo,
 * 30 Hz.
 *
 * The pieces live in small files next to this one (the legacy Ink game in index.tsx keeps working
 * from the same rules):
 * - logic.ts, levels.ts, trig.ts   the rules and the levels (shared with the legacy game)
 * - meta.ts                        catalog metadata (importable without loading the game)
 * - module-keymap.ts               actions, default keys, the mouse, the input type and its codec
 * - module-state.ts, module-fx.ts  the state, the pure `step` around logic.ts, juice and game events
 * - module-save.ts                 Continue-shelf saves
 * - bot.ts, demo.ts                the autopilot and the attract preview
 * - surface-*.ts, palette.ts, font.ts   the renderer
 *
 * The catalog loads this file lazily: `import('./byte-runner/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { runnerBot } from './bot.js';
import { BYTE_RUNNER_DEMO } from './demo.js';
import { BYTE_RUNNER_META } from './meta.js';
import { ACTION_GO, BYTE_RUNNER_KEYMAP, RUNNER_CODEC, runnerInput, runnerSample, type RunnerInput } from './module-keymap.js';
import { deserializeRunner, serializeRunner } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainRunner, initRunner, runnerIdle, runnerXp, stepRunner, type RunnerGame } from './module-state.js';
import { drawRunnerTitleCard, renderRunner } from './surface-render.js';

/** The key of the first card and of the last, for the key bar of `sudocade byte-runner`. */
const START_KEYS: readonly ScreenKey[] = [{ action: ACTION_GO, label: 'Start' }];
const AGAIN_KEYS: readonly ScreenKey[] = [{ action: ACTION_GO, label: 'Play again' }];

export const byteRunner: GameModule<RunnerGame, RunnerInput> = defineGame<RunnerGame, RunnerInput>({
  meta: BYTE_RUNNER_META,
  keymap: BYTE_RUNNER_KEYMAP,
  init: (seed, opts) => initRunner(seed, opts),
  step: (state, inputs) => stepRunner(state, inputs),
  render: (state, view, ctx) => renderRunner(state, view, ctx),
  input: runnerInput,
  sample: runnerSample,
  idle: runnerIdle,
  screenKeys: ({ phase }) => (phase === 'ready' ? START_KEYS : phase === 'over' ? AGAIN_KEYS : undefined),
  bot: runnerBot,
  codec: RUNNER_CODEC,
  serialize: serializeRunner,
  deserialize: deserializeRunner,
  demo: BYTE_RUNNER_DEMO,
  titleCard: drawRunnerTitleCard,
  events: Object.freeze({
    drain: drainRunner,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: runnerXp,
  }),
});

export default byteRunner;
