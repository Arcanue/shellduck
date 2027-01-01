/**
 * Wake Riders as an engine GameModule: two to four ducks on jet-skis leave foam wakes across a pond;
 * ride into a wake, a rock, the bank or the reeds and you are out; the last rider afloat takes the
 * round. Real time, 60 Hz, integers only, built for the rollback core (meta.net 'rollback').
 *
 * The pieces live in small files next to this one:
 * - meta.ts                catalog metadata (importable without loading the game)
 * - arena.ts               the ponds: grid, rocks, starting places
 * - module-input.ts        the input (one small integer per seat per step) and its codec
 * - module-keymap.ts       actions, default keys, control schemes, and the pad behind `input` and `sample`
 * - module-state.ts        the state, the rules in numbers, events, starting a match and a round
 * - module-step.ts         `step`: the setup card, countdown, race, round and match results
 * - bot.ts                 the computer riders (easy, normal, hard)
 * - module-save.ts         snapshot, restore, hash and Continue-shelf saves
 * - menu.ts                the clickable cards' layouts
 * - demo.ts                the attract preview
 * - surface-*.ts, palette.ts   the renderer
 *
 * The catalog loads this file lazily: `import('./wake-riders/engine.js').then((m) => m.default)`.
 */

import type { GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { wakeBot } from './bot.js';
import { WAKE_DEMO } from './demo.js';
import { WAKE_META } from './meta.js';
import { WAKE_CODEC, type WakeInput } from './module-input.js';
import { ACTION_BOOST, ACTION_UP, WAKE_CONTROLS, WAKE_KEYMAP, createWakePad } from './module-keymap.js';
import { deserializeWake, hashWake, restoreWake, serializeWake, snapshotWake } from './module-save.js';
import { CUE_KIT_FALLBACK, CUE_LIST, PHASE_MATCH_END, PHASE_SETUP, drainWake, initWake, wakeIdle, wakeXp, type WakeState } from './module-state.js';
import { stepWake } from './module-step.js';
import { drawWakeTitleCard, renderWake } from './surface-render.js';
import { wakeTalk } from './talk.js';

/** The local keyboard and mouse: one per process, like the keyboard itself. */
const PAD = createWakePad();

/** The keys of the setup and match-end cards, for the key bar of `sudocade wake-riders`. */
const SETUP_KEYS: readonly ScreenKey[] = [
  { action: ACTION_BOOST, label: 'Start' },
  { action: ACTION_UP, label: 'Choose' },
];
const END_KEYS: readonly ScreenKey[] = [
  { action: ACTION_BOOST, label: 'Select' },
  { action: ACTION_UP, label: 'Choose' },
];

export const wakeRiders: GameModule<WakeState, WakeInput> = defineGame<WakeState, WakeInput>({
  meta: WAKE_META,
  keymap: WAKE_KEYMAP,
  controls: WAKE_CONTROLS,
  init: (seed, opts) => initWake(seed, opts),
  step: (state, inputs) => stepWake(state, inputs),
  render: (state, view, ctx) => renderWake(state, view, ctx),
  // Every input comes from `sample`, once per step (the rollback core wants one input per seat per
  // step); `input` only notes the presses, in order, for the steps to come.
  input: (ev, ctx) => PAD.input(ev, ctx),
  sample: (ctx) => PAD.sample(ctx),
  // Presses still waiting for their step are input on its way: the host must not sleep on them.
  idle: (state) => PAD.waiting === 0 && wakeIdle(state),
  screenKeys: (state) => (state.phase === PHASE_SETUP ? SETUP_KEYS : state.phase === PHASE_MATCH_END ? END_KEYS : undefined),
  bot: wakeBot,
  talk: wakeTalk,
  codec: WAKE_CODEC,
  snapshot: snapshotWake,
  restore: restoreWake,
  hash: hashWake,
  serialize: serializeWake,
  deserialize: deserializeWake,
  demo: WAKE_DEMO,
  titleCard: drawWakeTitleCard,
  events: Object.freeze({
    drain: drainWake,
    achievements: ACHIEVEMENTS,
    cues: CUE_LIST,
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: wakeXp,
  }),
});

export default wakeRiders;
