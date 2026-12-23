/**
 * Tic-Tac-Toe as an engine GameModule: you against a bot (easy, normal or hard = perfect play),
 * round after round, 30 Hz, turn-based. Agent seats get `candidates` and `publicState`.
 *
 * Files next to this one (the legacy Ink game in index.tsx keeps working from logic.ts):
 * - meta.ts            catalog metadata
 * - solver.ts          perfect-play negamax with a memo
 * - module-state.ts    state, step, events
 * - module-keymap.ts   keys, digits, clicks
 * - module-agent.ts    candidates and publicState for agent seats
 * - module-save.ts     Continue-shelf saves
 * - bot.ts, demo.ts    the bot and the attract preview
 * - surface-*.ts       layout and renderer
 *
 * The catalog loads this file lazily: `import('./tic-tac-toe/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { tttBot } from './bot.js';
import { TTT_DEMO } from './demo.js';
import { TTT_META } from './meta.js';
import { tttCandidates, tttPublicState } from './module-agent.js';
import { TTT_KEYMAP, tttInput } from './module-keymap.js';
import { deserializeTtt, serializeTtt } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainTtt, initTtt, stepTtt, tttIdle, tttXp, type TttGame, type TttInput } from './module-state.js';
import { drawTttTitleCard, renderTtt } from './surface-render.js';
import { tttTalk } from './talk.js';

export const ticTacToe: GameModule<TttGame, TttInput> = defineGame<TttGame, TttInput>({
  meta: TTT_META,
  keymap: TTT_KEYMAP,
  init: (seed, opts) => initTtt(seed, opts),
  step: (state, inputs) => stepTtt(state, inputs),
  render: (state, view, ctx) => renderTtt(state, view, ctx),
  input: tttInput,
  idle: tttIdle,
  bot: tttBot,
  candidates: tttCandidates,
  publicState: tttPublicState,
  talk: tttTalk,
  serialize: serializeTtt,
  deserialize: deserializeTtt,
  demo: TTT_DEMO,
  titleCard: drawTttTitleCard,
  events: Object.freeze({
    drain: drainTtt,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: tttXp,
  }),
});

export default ticTacToe;
