/**
 * Splash Arena: the engine module the catalog loads (default export).
 *
 * Two to four ducks in a pond of reeds. A Splash Seed bursts after 2.5 seconds into a plus of
 * water; bursts chain; a soaked duck is out (or comes back, in Party mode); reeds hide power-ups;
 * after two minutes the tide comes in. Best of one, three or five.
 *
 * Built for lockstep (and rollback) from the start: the simulation is integers only, every seat's
 * input is one byte a tick (`codec`), the state snapshots to under 2 KB and hashes exactly, and the
 * bots run inside the simulation, so a seat nobody plays is the same bot on every peer. LAN play is
 * not offered in `meta.modes` until the net stack drives it.
 *
 * Originality (DECISIONS O12): Genre mechanics only (grid arena, timed area bursts, breakable
 * blocks). Ours: the name, ducks in a reed pond, Splash Seeds that burst into a plus of water after
 * 2.5 s and chain, reeds that hide power-ups, the tide that closes a match, Classic and Party modes,
 * the art and the power-up set. No name, character or level of an existing game.
 */

import type { GameModule, ScreenKey } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { SPLASH_DEMO } from './demo.js';
import { SPLASH_META } from './meta.js';
import { CUES, CUE_KIT_FALLBACK, drainSplash, splashXp } from './module-events.js';
import { ACTION_CONFIRM, ACTION_UP, SPLASH_CODEC, SPLASH_KEYMAP, splashInput, splashSample } from './module-keymap.js';
import { deserializeSplash, serializeSplash } from './module-save.js';
import { CMD_AUTOPILOT, Phase, type SplashInput, type SplashState } from './rules.js';
import { initSplash, splashIdle, stepSplash } from './sim.js';
import { hashSplash, restoreSplash, snapshotSplash } from './snapshot.js';
import { drawSplashTitleCard, renderSplash } from './surface-render.js';
import { splashTalk } from './talk.js';

/** The keys of the setup card, for the key bar of `sudocade splash-arena`. */
const SETUP_KEYS: readonly ScreenKey[] = [
  { action: ACTION_CONFIRM, label: 'Start' },
  { action: ACTION_UP, label: 'Choose' },
];

export const splashArena: GameModule<SplashState, SplashInput> = defineGame<SplashState, SplashInput>({
  meta: SPLASH_META,
  keymap: SPLASH_KEYMAP,
  init: (seed, opts) => initSplash(seed, opts),
  step: (state, inputs) => stepSplash(state, inputs),
  render: (state, view, ctx) => renderSplash(state, view, ctx),
  input: splashInput,
  sample: splashSample,
  idle: splashIdle,
  screenKeys: (state) => (state.phase === Phase.Setup ? SETUP_KEYS : undefined),
  // The bots live in the simulation (bot.ts): a bot seat only says "play this duck for me", so both
  // LAN peers get the same moves from the same state, whatever the host's own rng does.
  bot: () => CMD_AUTOPILOT,
  talk: splashTalk,
  codec: SPLASH_CODEC,
  snapshot: snapshotSplash,
  restore: restoreSplash,
  hash: hashSplash,
  serialize: serializeSplash,
  deserialize: deserializeSplash,
  demo: SPLASH_DEMO,
  titleCard: drawSplashTitleCard,
  events: Object.freeze({
    drain: drainSplash,
    achievements: ACHIEVEMENTS,
    cues: CUES,
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: splashXp,
  }),
});

export default splashArena;
