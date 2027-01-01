/**
 * Quack Bluff as an engine GameModule: liar's dice for 2 to 6 ducks against bots (easy, normal,
 * hard; six playing styles), 30 Hz, turn-based. Agent seats get `candidates` and `publicState`.
 *
 * Files next to this one:
 * - meta.ts            catalog metadata
 * - rules.ts           raises, counting, calls, turns (pure; the rules are written down there)
 * - odds.ts            exact binomial odds
 * - characters.ts      the six ducks: names, looks, styles, table talk
 * - state.ts           state, inputs, init, `seatView` (what a seat may know)
 * - step.ts            the step, house ducks, events, idle, XP
 * - bot.ts             the local bot
 * - module-agent.ts    candidates and publicState for agent seats
 * - module-keymap.ts   keys, the mouse bid wheel and buttons
 * - module-save.ts     Continue-shelf saves
 * - talk.ts            who sits at the table, for the quick chat
 * - layout.ts, render.ts   the table, from 60×20 to any size, plus a compact form for previews
 * - demo.ts            the attract preview
 * - golden.ts, dev-play.ts  pinned replays and the development entry
 *
 * The catalog loads this file lazily: `import('./quack-bluff/engine.js').then((m) => m.default)`.
 *
 * Originality (DECISIONS O12): Genre mechanics only (bluffing dice, a traditional tavern game, not a
 * product). Ours: the name, the six duck characters and their bidding styles and table talk, cups
 * drawn as hats, the bid wheel, the exact call named Spot On, the wild-ones wording, the pond as the
 * table. Working title (DECISIONS D7).
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { qbBot } from './bot.js';
import { QB_DEMO } from './demo.js';
import { QB_META } from './meta.js';
import { qbCandidates, qbPublicState, quipInput } from './module-agent.js';
import { ACTION_BID, ACTION_FACE_UP, ACTION_MORE, QB_KEYMAP, qbInput } from './module-keymap.js';
import { deserializeQb, serializeQb } from './module-save.js';
import { drawQbTitleCard, renderQb } from './render.js';
import { MAX_QUIP, type QbGame, type QbInput } from './state.js';
import { qbTalk } from './talk.js';
import { CUES, CUE_KIT_FALLBACK, drainQb, newQb, qbIdle, qbXp, stepQb } from './step.js';

/** The keys of the setup card, for the key bar of `sudocade quack-bluff`. */
const SETUP_KEYS: readonly ScreenKey[] = [
  { action: ACTION_BID, label: 'Start' },
  { action: ACTION_MORE, label: 'Row' },
  { action: ACTION_FACE_UP, label: 'Change' },
];

export const quackBluff: GameModule<QbGame, QbInput> = defineGame<QbGame, QbInput>({
  meta: QB_META,
  keymap: QB_KEYMAP,
  init: (seed, opts) => newQb(seed, opts),
  step: (state, inputs) => stepQb(state, inputs),
  render: (state, view, ctx) => renderQb(state, view, ctx),
  input: qbInput,
  idle: qbIdle,
  screenKeys: (state) => (state.setup !== null ? SETUP_KEYS : undefined),
  bot: qbBot,
  candidates: qbCandidates,
  publicState: qbPublicState,
  // The ducks have bubbles of their own, so a provider's words go there; `talk` is for the quick chat.
  quip: Object.freeze({ maxChars: MAX_QUIP, input: quipInput }),
  talk: qbTalk,
  serialize: serializeQb,
  deserialize: deserializeQb,
  demo: QB_DEMO,
  titleCard: drawQbTitleCard,
  events: Object.freeze({
    drain: drainQb,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: qbXp,
  }),
});

export default quackBluff;
