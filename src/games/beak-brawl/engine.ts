/**
 * Beak Brawl as an engine GameModule: a one-on-one fighter, 60 Hz, one number of input per seat
 * per frame, integer state with snapshot, restore and hash (built for rollback).
 *
 * The pieces, in small files next to this one:
 * - meta.ts             catalog metadata (importable without loading the game)
 * - data.ts, fighters.ts  the rules and the four fighters, as tables
 * - state.ts, sim.ts, codec.ts  the fight: its state, its step, and save / load / hash
 * - bot.ts, tournament.ts  the Versus bot, and bot matches for tests and golden replays
 * - controls.ts, module-keymap.ts  the two control schemes, the keys, and the input number
 * - modes.ts, layout.ts, module-state.ts  the mode menu, the screens around the fight, the step
 * - module-events.ts    cues, achievements, the result and its XP
 * - module-save.ts      Continue-shelf saves
 * - talk.ts             what the other fighter has to say
 * - demo.ts, demo-script.ts  the picker preview
 * - sprites.ts, stage-art.ts, surface-scene.ts, surface-render.ts  the renderer
 *
 * The catalog loads this file lazily: `import('./beak-brawl/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { BEAK_BRAWL_DEMO } from './demo.js';
import { BEAK_BRAWL_META } from './meta.js';
import { ACTION_CONFIRM, BEAK_BRAWL_KEYMAP, BRAWL_CODEC, brawlInput, brawlSample, padAction, type BrawlInput } from './module-keymap.js';
import { deserializeBrawl, serializeBrawl } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, brawlXp, drainBrawl } from './module-events.js';
import { Screen, brawlBot, brawlIdle, hashBrawl, initBrawl, restoreBrawl, snapshotBrawl, stepBrawl, type BrawlState } from './module-state.js';
import { drawBrawlTitleCard, renderBrawl } from './surface-render.js';
import { tacticsOf } from './tactics/agent.js';
import { brawlTalk } from './talk.js';

/** The keys of the menus and of Tactics, where nobody walks, for the key bar of `sudocade beak-brawl`. */
const MENU_KEYS: readonly ScreenKey[] = [
  { action: ACTION_CONFIRM, label: 'Select' },
  { action: padAction(0, 'up'), label: 'Choose' },
];
const TACTICS_KEYS: readonly ScreenKey[] = [
  { action: ACTION_CONFIRM, label: 'Lock in' },
  { action: padAction(0, 'up'), label: 'Choose' },
];

export const beakBrawl: GameModule<BrawlState, BrawlInput> = defineGame<BrawlState, BrawlInput>({
  meta: BEAK_BRAWL_META,
  keymap: BEAK_BRAWL_KEYMAP,
  init: (seed, opts) => initBrawl(seed, opts),
  step: (state, inputs) => stepBrawl(state, inputs),
  render: (state, view, ctx) => renderBrawl(state, view, ctx),
  input: brawlInput,
  sample: brawlSample,
  idle: brawlIdle,
  screenKeys: (state) => (state.screen !== Screen.FIGHT ? MENU_KEYS : tacticsOf(state) !== undefined ? TACTICS_KEYS : undefined),
  // The bot's randomness lives in the fight's state (seeded from the match), so the host's stream is not needed.
  bot: (state, player) => brawlBot(state, player),
  talk: brawlTalk,
  codec: BRAWL_CODEC,
  snapshot: snapshotBrawl,
  restore: restoreBrawl,
  hash: hashBrawl,
  serialize: serializeBrawl,
  deserialize: deserializeBrawl,
  demo: BEAK_BRAWL_DEMO,
  titleCard: drawBrawlTitleCard,
  events: Object.freeze({
    drain: drainBrawl,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: brawlXp,
  }),
});

export default beakBrawl;

/**
 * The agent seat of the Tactics mode (candidates, public state, rules). Not on the module: the
 * contract offers `candidates` to turn-based games only, and Tactics is a turn-based mode of a
 * real-time game. SEAM(providers): the provider layer asks this when the match is a Tactics match.
 */
export { BEAK_TACTICS_AGENT } from './tactics/agent.js';
export { showQuip as showTacticsQuip } from './tactics/quip.js';
