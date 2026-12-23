/**
 * Hangman as an engine GameModule: a word game for two seats, you against a bot (easy, normal or
 * hard), round after round, 30 Hz, turn-based. One seat picks a secret word, the other guesses it
 * letter by letter before seven balloons are gone. Agent seats (Claude, Codex) get `candidates` and
 * `publicState` in both roles: words to choose from, or letters to guess.
 *
 * The picture is this game's own: a duckling in a basket under seven balloons, over a pond
 * (surface-scene.ts). There is no gallows and no figure.
 *
 * Files next to this one (the classic Ink game in index.tsx keeps working from logic.ts, robot.ts
 * and words.ts; this module reuses the word lists and the letter counting through lexicon.ts):
 * - meta.ts            catalog metadata
 * - lexicon.ts         the secret words, the guessing dictionary, letter odds, word toughness
 * - module-state.ts    state, step, events, the redacted view of a seat
 * - module-keymap.ts   letters, digits, clicks, pointer
 * - module-agent.ts    candidates and publicState for agent seats
 * - module-save.ts     Continue-shelf saves (versioned)
 * - bot.ts, demo.ts    the bot (guesses by letter frequency, picks words) and the attract preview
 * - palette.ts, surface-*.ts   colours, layout, pixel alphabet, picture and renderer
 * - golden.ts          pinned replays
 *
 * The catalog loads this file lazily: `import('./hangman/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { hmBot } from './bot.js';
import { HM_DEMO } from './demo.js';
import { HM_META } from './meta.js';
import { hmCandidates, hmPublicState } from './module-agent.js';
import { HM_KEYMAP, hmInput } from './module-keymap.js';
import { deserializeHm, serializeHm } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainHm, hmIdle, hmXp, initHm, stepHm, type HmGame, type HmInput } from './module-state.js';
import { drawHmTitleCard, renderHm } from './surface-render.js';
import { hmTalk } from './talk.js';

export const hangman: GameModule<HmGame, HmInput> = defineGame<HmGame, HmInput>({
  meta: HM_META,
  keymap: HM_KEYMAP,
  init: (seed, opts) => initHm(seed, opts),
  step: (state, inputs) => stepHm(state, inputs),
  render: (state, view, ctx) => renderHm(state, view, ctx),
  input: hmInput,
  idle: hmIdle,
  bot: hmBot,
  candidates: hmCandidates,
  publicState: hmPublicState,
  talk: hmTalk,
  serialize: serializeHm,
  deserialize: deserializeHm,
  demo: HM_DEMO,
  titleCard: drawHmTitleCard,
  events: Object.freeze({
    drain: drainHm,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: hmXp,
  }),
});

export default hangman;
