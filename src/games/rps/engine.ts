/**
 * Rock Paper Scissors as an engine GameModule: you against a pattern-reading bot (easy, normal or
 * hard), first to three round wins, match after match, 30 Hz, turn-based with simultaneous blind
 * throws. Agent seats get `candidates` and `publicState`.
 *
 * Files next to this one (the legacy Ink game in index.tsx keeps working from logic.ts and art.ts):
 * - meta.ts            catalog metadata
 * - logic.ts           the classic rules and the Markov predictor (shared with the legacy game)
 * - module-state.ts    state, step, events: choose, count, reveal, over
 * - module-keymap.ts   keys and clicks
 * - module-agent.ts    candidates and publicState for agent seats
 * - module-save.ts     Continue-shelf saves
 * - bot.ts, demo.ts    the bot and the attract preview
 * - hands.ts           the hand art (pixel and ASCII)
 * - surface-*.ts       layout and renderer
 *
 * The catalog loads this file lazily: `import('./rps/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { rpsBot } from './bot.js';
import { RPS_DEMO } from './demo.js';
import { RPS_META } from './meta.js';
import { rpsCandidates, rpsPublicState } from './module-agent.js';
import { RPS_KEYMAP, rpsInput } from './module-keymap.js';
import { deserializeRps, serializeRps } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainRps, initRps, rpsIdle, rpsXp, stepRps, type RpsGame, type RpsInput } from './module-state.js';
import { drawRpsTitleCard, renderRps } from './surface-render.js';
import { rpsTalk } from './talk.js';

export const rps: GameModule<RpsGame, RpsInput> = defineGame<RpsGame, RpsInput>({
  meta: RPS_META,
  keymap: RPS_KEYMAP,
  init: (seed, opts) => initRps(seed, opts),
  step: (state, inputs) => stepRps(state, inputs),
  render: (state, view, ctx) => renderRps(state, view, ctx),
  input: rpsInput,
  idle: rpsIdle,
  bot: rpsBot,
  candidates: rpsCandidates,
  publicState: rpsPublicState,
  talk: rpsTalk,
  serialize: serializeRps,
  deserialize: deserializeRps,
  demo: RPS_DEMO,
  titleCard: drawRpsTitleCard,
  events: Object.freeze({
    drain: drainRps,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: rpsXp,
  }),
});

export default rps;
