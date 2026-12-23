/**
 * The sounds Featherstorm asks for. Games never hold an audio port: a step pushes cue events and the
 * host plays them (or nothing, in a preview or a test). Until the audio engine has patches for these
 * names, each falls back to a sound of the shared kit.
 */

import type { HubCueId, KitCueId } from '../../engine/contracts/index.js';
import { FEATHERSTORM_ID } from './meta.js';

/** Cues this game emits (namespaced: `featherstorm/<name>`). */
export const CUE = Object.freeze({
  /** The Crumb Popper fires. */
  popper: `${FEATHERSTORM_ID}/popper`,
  /** One tick of the Squirt Cannon's stream. */
  squirt: `${FEATHERSTORM_ID}/squirt`,
  /** A weapon has nothing to fire. */
  dry: `${FEATHERSTORM_ID}/dry`,
  /** An enemy popped. */
  pop: `${FEATHERSTORM_ID}/pop`,
  /** An enemy noticed the player. */
  alert: `${FEATHERSTORM_ID}/alert`,
  /** A Heron threw. */
  lob: `${FEATHERSTORM_ID}/lob`,
  /** The player was hit. */
  hurt: `${FEATHERSTORM_ID}/hurt`,
  pickup: `${FEATHERSTORM_ID}/pickup`,
  valve: `${FEATHERSTORM_ID}/valve`,
  door: `${FEATHERSTORM_ID}/door`,
  gate: `${FEATHERSTORM_ID}/gate`,
  /** Something would not open. */
  locked: `${FEATHERSTORM_ID}/locked`,
  secret: `${FEATHERSTORM_ID}/secret`,
  swap: `${FEATHERSTORM_ID}/swap`,
  win: `${FEATHERSTORM_ID}/win`,
  lose: `${FEATHERSTORM_ID}/lose`,
} as const);

/** Every cue the game may emit, for `GameEvents.cues` (pre-rendering). */
export const CUES: readonly string[] = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume']);

/** The kit sound each cue stands in for until Featherstorm has its own patches. */
export const CUE_KIT_FALLBACK: Readonly<Record<string, KitCueId | HubCueId>> = Object.freeze({
  [CUE.popper]: 'sfx.shoot',
  [CUE.squirt]: 'sfx.laser',
  [CUE.dry]: 'ui.error',
  [CUE.pop]: 'sfx.explode',
  [CUE.alert]: 'sfx.countdown',
  [CUE.lob]: 'sfx.jump',
  [CUE.hurt]: 'sfx.hurt',
  [CUE.pickup]: 'sfx.coin',
  [CUE.valve]: 'sfx.powerup',
  [CUE.door]: 'sfx.step',
  [CUE.gate]: 'sfx.land',
  [CUE.locked]: 'ui.error',
  [CUE.secret]: 'sfx.highscore',
  [CUE.swap]: 'ui.toggle',
  [CUE.win]: 'sfx.win',
  [CUE.lose]: 'sfx.lose',
});
