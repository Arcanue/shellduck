/**
 * Bread Lobbers as an engine GameModule: an original artillery game for two to four ducks on
 * destructible pond banks (research 04 §5.3). Turn-based on a 30 Hz clock; you against one to three
 * bots at three strengths (chosen on the match-setup card before the first turn), or an agent seat that picks one of five played-out throws.
 *
 * Files next to this one:
 * - meta.ts               catalog metadata
 * - rules.ts              every number of the game: map, physics, ducks, the six kinds of bread
 * - fx.ts                 integer helpers (the one place the simulation divides)
 * - terrain.ts            seeded bank shapes, craters, soaking, collapsing sand
 * - shot.ts               a piece of bread in flight (Q16.16), bounces, burrowing, read-only probes
 * - types.ts              the state and the inputs
 * - module-state.ts       init, the pure step, turns, damage, falls, the tide, events
 * - predict.ts            what a throw would do, by playing it on a copy; aim solving
 * - bot.ts                Easy, Normal and Hard
 * - house.ts              house ducks: the bots the step plays itself (ducks beyond the host's seats)
 * - module-agent.ts       five played-out candidates and the public state, for agent seats
 * - module-keymap.ts      keys, the mouse slingshot, clicks on chips
 * - module-save.ts        Continue-shelf saves
 * - module-net.ts         the input codec and the turn digest for LAN turn lockstep
 * - cues.ts               sound cues
 * - talk.ts            what the opponent says, from what is public
 * - surface-layout.ts     where everything goes in a view of any size
 * - palette.ts, surface-render-world.ts, surface-render.ts   the picture and the HUD
 * - demo.ts               the attract preview
 * - golden.ts             pinned replays of whole matches (tests)
 * - fixtures.ts           hand-built matches and a person's keys and drags (tests only)
 * - dev-play.ts           `tsx src/games/bread-lobbers/dev-play.ts`: play it before the catalog lists it
 *
 * The catalog loads this file lazily: `import('./bread-lobbers/engine.js').then((m) => m.default)`.
 *
 * Originality (DECISIONS O12): Genre mechanics only (artillery: lob a projectile, mind the wind,
 * destructible ground). Ours: the name, ducks as the throwers, the six breads (Crumb, Triple Seed,
 * Bouncing Acorn, Splash Bomb, Burrow, Warp) and their rules, the five banks drawn from the seed,
 * sand that slides into craters, the slingshot drag, fuel for waddling, the HUD and palette. No name,
 * level, weapon or art of an existing game.
 */

import type { GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { lobBot } from './bot.js';
import { CUES, CUE_KIT_FALLBACK } from './cues.js';
import { LOB_DEMO } from './demo.js';
import { stepMatch } from './house.js';
import { LOB_META } from './meta.js';
import { lobCandidates, lobPublicState } from './module-agent.js';
import { ACTION_AIM_LEFT, ACTION_FIRE, ACTION_POWER_UP, LOB_KEYMAP, lobInput } from './module-keymap.js';
import { LOB_CODEC } from './module-net.js';
import { deserializeLob, serializeLob } from './module-save.js';
import { drainLob, initLob, lobIdle, lobXp, setupOpen } from './module-state.js';
import { drawLobTitleCard, renderLob } from './surface-render.js';
import { lobTalk } from './talk.js';
import type { LobGame, LobInput } from './types.js';

/** The keys of the setup card, for the key bar of `sudocade bread-lobbers`. */
const SETUP_KEYS: readonly ScreenKey[] = [
  { action: ACTION_FIRE, label: 'Start' },
  { action: ACTION_POWER_UP, label: 'Row' },
  { action: ACTION_AIM_LEFT, label: 'Change' },
];

export const breadLobbers: GameModule<LobGame, LobInput> = defineGame<LobGame, LobInput>({
  meta: LOB_META,
  keymap: LOB_KEYMAP,
  init: (seed, opts) => initLob(seed, opts),
  step: (state, inputs) => stepMatch(state, inputs),
  render: (state, view, ctx) => renderLob(state, view, ctx),
  input: lobInput,
  idle: lobIdle,
  screenKeys: (state) => (setupOpen(state) ? SETUP_KEYS : undefined),
  bot: lobBot,
  candidates: lobCandidates,
  publicState: lobPublicState,
  talk: lobTalk,
  codec: LOB_CODEC,
  serialize: serializeLob,
  deserialize: deserializeLob,
  demo: LOB_DEMO,
  titleCard: drawLobTitleCard,
  events: Object.freeze({
    drain: drainLob,
    achievements: ACHIEVEMENTS,
    cues: CUES,
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: lobXp,
  }),
});

export default breadLobbers;
