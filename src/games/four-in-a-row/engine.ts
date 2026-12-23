/**
 * Four in a Row as an engine GameModule: you against a bot (easy, normal or hard), round after
 * round, 30 Hz, turn-based. Agent seats (Claude, Codex) get `candidates` and `publicState`.
 *
 * Files next to this one (the classic Ink game in index.tsx keeps working from logic.ts and
 * render.ts, whose rules this module reuses):
 * - meta.ts            catalog metadata
 * - solver.ts          node-budgeted, resumable negamax (no clocks)
 * - module-state.ts    state, step, events
 * - module-keymap.ts   keys, digits, clicks, wheel
 * - module-agent.ts    candidates and publicState for agent seats
 * - module-save.ts     Continue-shelf saves (versioned)
 * - bot.ts, demo.ts    the bot (search sliced over its think steps) and the attract preview
 * - palette.ts, surface-*.ts   colours, layout and renderer
 * - golden.ts          pinned replays
 *
 * The catalog loads this file lazily: `import('./four-in-a-row/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { fiarBot, warmRestoredSearches } from './bot.js';
import { FIAR_DEMO } from './demo.js';
import { FIAR_META } from './meta.js';
import { fiarCandidates, fiarPublicState } from './module-agent.js';
import { FIAR_KEYMAP, fiarInput } from './module-keymap.js';
import { deserializeFiar, serializeFiar } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainFiar, fiarIdle, fiarXp, initFiar, stepFiar, type FiarGame, type FiarInput } from './module-state.js';
import { drawFiarTitleCard, renderFiar } from './surface-render.js';
import { fiarTalk } from './talk.js';

export const fourInARow: GameModule<FiarGame, FiarInput> = defineGame<FiarGame, FiarInput>({
  meta: FIAR_META,
  keymap: FIAR_KEYMAP,
  init: (seed, opts) => initFiar(seed, opts),
  step: (state, inputs) => stepFiar(state, inputs),
  render: (state, view, ctx) => renderFiar(state, view, ctx),
  input: fiarInput,
  idle: fiarIdle,
  bot: fiarBot,
  candidates: fiarCandidates,
  publicState: fiarPublicState,
  talk: fiarTalk,
  serialize: serializeFiar,
  deserialize: (data) => {
    const state = deserializeFiar(data);
    warmRestoredSearches(state);
    return state;
  },
  demo: FIAR_DEMO,
  titleCard: drawFiarTitleCard,
  events: Object.freeze({
    drain: drainFiar,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: fiarXp,
  }),
});

export default fourInARow;
