/**
 * Splat Standoff as an engine GameModule: a blind-commit paintball duel across a pond, you against
 * a bot (easy, normal or hard), best of three sets, 30 Hz, turn-based. Both ducks plan in secret and
 * the plans resolve at once; planning (commit) and reveal are separate steps with separate state, so
 * the LAN commit-reveal protocol can carry it (meta.net). Agent seats get `candidates` and
 * `publicState`, built from what their seat may know.
 *
 * Files next to this one:
 * - meta.ts            catalog metadata
 * - rules.ts           the rules as pure functions: plans, the exchange, what each duck knows
 * - module-state.ts    the match state, the step (commit, reveal, sets, the drill), events
 * - view.ts            what one seat may see: bots, agent seats and the renderer read only this
 * - bot.ts             easy, normal and hard
 * - module-agent.ts    candidates and publicState for agent seats
 * - module-keymap.ts   keys, clicks, input validation, the two relay bytes
 * - module-save.ts     Continue-shelf saves
 * - demo.ts            the attract preview
 * - text.ts            the round in words, the rules card
 * - talk.ts            what the opponent says, from what is public
 * - surface-*.ts       layout, the picture and the renderer
 *
 * The catalog loads this file lazily: `import('./splat-standoff/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { splatBot } from './bot.js';
import { SPLAT_DEMO } from './demo.js';
import { SPLAT_META } from './meta.js';
import { splatCandidates, splatPublicState } from './module-agent.js';
import { ACTION_LOCK, ACTION_SKIP, SPLAT_KEYMAP, splatInput } from './module-keymap.js';
import { deserializeSplat, serializeSplat } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainSplat, initSplat, splatIdle, splatXp, stepSplat, type SplatGame, type SplatInput } from './module-state.js';
import { renderSplat, splatTitleCard } from './surface-render.js';
import { splatTalk } from './talk.js';

/** The keys of the first card and of the cards after a set, for the key bar of `sudocade splat-standoff`. */
const CARD_KEYS: Readonly<Record<'howto' | 'reveal' | 'set-over' | 'match-over', readonly ScreenKey[]>> = {
  howto: [
    { action: ACTION_LOCK, label: 'Drill' },
    { action: ACTION_SKIP, label: 'Skip it' },
  ],
  reveal: [{ action: ACTION_LOCK, label: 'Next' }],
  'set-over': [{ action: ACTION_LOCK, label: 'Next set' }],
  'match-over': [{ action: ACTION_LOCK, label: 'Play again' }],
};

export const splatStandoff: GameModule<SplatGame, SplatInput> = defineGame<SplatGame, SplatInput>({
  meta: SPLAT_META,
  keymap: SPLAT_KEYMAP,
  init: (seed, opts) => initSplat(seed, opts),
  step: (state, inputs) => stepSplat(state, inputs),
  render: (state, view, ctx) => renderSplat(state, view, ctx),
  input: splatInput,
  idle: splatIdle,
  screenKeys: ({ phase }) => (phase === 'howto' || phase === 'reveal' || phase === 'set-over' || phase === 'match-over' ? CARD_KEYS[phase] : undefined),
  bot: splatBot,
  candidates: splatCandidates,
  publicState: splatPublicState,
  talk: splatTalk,
  serialize: serializeSplat,
  deserialize: deserializeSplat,
  demo: SPLAT_DEMO,
  titleCard: splatTitleCard,
  events: Object.freeze({
    drain: drainSplat,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: splatXp,
  }),
});

export default splatStandoff;
