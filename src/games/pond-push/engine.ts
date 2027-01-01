/**
 * Pond Push as an engine GameModule: an original simultaneous knockout game (catalog report 04
 * §5.4). Two to four seats, each with rubber ducks on an ice floe that cracks smaller every round;
 * every seat plans every duck's slide in secret, then all of them slide at once. 30 Hz, turn-based
 * pacing (planning waits on choices), LAN class B (commit-reveal). Agent seats get `candidates` and
 * `publicState`.
 *
 * Files next to this one:
 * - meta.ts             catalog metadata
 * - physics.ts          the fixed-point slide physics (circles, friction, the edge)
 * - module-state.ts     state, phases, step, events
 * - module-cues.ts      cue loudness and pan (the only floats a step produces)
 * - module-keymap.ts    keys and mouse drags
 * - setup.ts, house.ts  the match-setup card and the house players it can add
 * - module-agent.ts     candidates and publicState for agent seats
 * - module-save.ts      Continue-shelf saves
 * - module-sync.ts      the desync hash (only what every LAN peer shares; no drafts)
 * - bot.ts, demo.ts     the bots (and the public view they plan from), the attract preview
 * - talk.ts            what the opponent says, from what is public
 * - surface-*.ts        layout and renderer
 * - plan-codec.ts       canonical plan bytes for the LAN commit-reveal seam
 *
 * The catalog loads this file lazily: `import('./pond-push/engine.js').then((m) => m.default)`.
 *
 * Originality (DECISIONS O12): Genre mechanics only (plan in secret, then everyone moves at once).
 * Ours: the name, rubber ducks on a floe that cracks smaller each round, sixteen directions and five
 * push levels, the fixed-point physics, scoring and look. Working title (research 04 section 5.4).
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { pondBot } from './bot.js';
import { POND_DEMO } from './demo.js';
import { POND_PUSH_META } from './meta.js';
import { pondCandidates, pondPublicState } from './module-agent.js';
import { ACTION_LEFT, ACTION_LOCK, ACTION_UP, POND_KEYMAP, pondInput } from './module-keymap.js';
import { deserializePond, serializePond } from './module-save.js';
import { pondSyncHash } from './module-sync.js';
import { stepMatch } from './house.js';
import { CUES, CUE_KIT_FALLBACK, drainPond, initPondMatch, pondIdle, pondXp, type PondInput, type PondState } from './module-state.js';
import { drawPondTitleCard, renderPond } from './surface-render.js';
import { pondTalk } from './talk.js';

/** The keys of the setup card, for the key bar of `sudocade pond-push`. */
const SETUP_KEYS: readonly ScreenKey[] = [
  { action: ACTION_LOCK, label: 'Start' },
  { action: ACTION_UP, label: 'Row' },
  { action: ACTION_LEFT, label: 'Change' },
];

export const pondPush: GameModule<PondState, PondInput> = defineGame<PondState, PondInput>({
  meta: POND_PUSH_META,
  keymap: POND_KEYMAP,
  init: (seed, opts) => initPondMatch(seed, opts),
  step: (state, inputs) => stepMatch(state, inputs),
  render: (state, view, ctx) => renderPond(state, view, ctx),
  input: pondInput,
  idle: pondIdle,
  screenKeys: (state) => (state.setup !== null ? SETUP_KEYS : undefined),
  bot: pondBot,
  candidates: pondCandidates,
  publicState: pondPublicState,
  talk: pondTalk,
  serialize: serializePond,
  deserialize: deserializePond,
  hash: pondSyncHash,
  demo: POND_DEMO,
  titleCard: drawPondTitleCard,
  events: Object.freeze({
    drain: drainPond,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: pondXp,
  }),
});

export default pondPush;
