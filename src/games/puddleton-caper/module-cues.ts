/**
 * The sounds Puddleton asks for. Games never hold an audio port: a step pushes cue events and the
 * host plays them. Until the audio engine has patches for these names, each falls back to a sound of
 * the shared kit.
 */

import type { CueId, HubCueId, KitCueId } from '../../engine/contracts/index.js';
import { CAPER_ID } from './meta.js';

const id = <N extends string>(name: N): `${typeof CAPER_ID}/${N}` => `${CAPER_ID}/${name}`;

/** Cues this game emits (namespaced: `puddleton-caper/<name>`). */
export const CUE = Object.freeze({
  /** A door: in or out of a vehicle. */
  door: id('door'),
  honk: id('honk'),
  /** Vehicle against something hard. */
  crash: id('crash'),
  /** Vehicle against something soft. */
  bump: id('bump'),
  clatter: id('clatter'),
  rustle: id('rustle'),
  splash: id('splash'),
  /** Tyres let go. */
  skid: id('skid'),
  boost: id('boost'),
  /** The patrol: a goose more, a goose fewer, all lost. */
  heatUp: id('heat-up'),
  heatDown: id('heat-down'),
  heatClear: id('heat-clear'),
  siren: id('siren'),
  nabbed: id('nabbed'),
  /** The lock: a pin falls, a miss, open. */
  pin: id('pin'),
  slip: id('slip'),
  open: id('open'),
  /** Jobs. */
  accept: id('accept'),
  step: id('step'),
  tick: id('tick'),
  done: id('done'),
  fail: id('fail'),
  medal: id('medal'),
  camera: id('camera'),
  talk: id('talk'),
  /** Money. */
  crumb: id('crumb'),
  golden: id('golden'),
  buy: id('buy'),
  sell: id('sell'),
  deny: id('deny'),
  spray: id('spray'),
  squeak: id('squeak'),
  pause: 'game.pause',
  resume: 'game.resume',
} as const);

export type CueName = keyof typeof CUE;

/** Every cue the game may emit, for `GameEvents.cues` (pre-rendering). */
export const CUES: readonly CueId[] = Object.freeze([...Object.values(CUE)]);

/** The kit sound each cue stands in for until Puddleton has its own patches. */
export const CUE_KIT_FALLBACK: Readonly<Record<string, KitCueId | HubCueId>> = Object.freeze({
  [CUE.door]: 'sfx.step',
  [CUE.honk]: 'sfx.jump',
  [CUE.crash]: 'sfx.explode',
  [CUE.bump]: 'sfx.hit',
  [CUE.clatter]: 'sfx.hit',
  [CUE.rustle]: 'sfx.step',
  [CUE.splash]: 'sfx.land',
  [CUE.skid]: 'sfx.step',
  [CUE.boost]: 'sfx.powerup',
  [CUE.heatUp]: 'sfx.countdown',
  [CUE.heatDown]: 'sfx.jump',
  [CUE.heatClear]: 'sfx.powerup',
  [CUE.siren]: 'sfx.countdown',
  [CUE.nabbed]: 'sfx.lose',
  [CUE.pin]: 'ui.toggle',
  [CUE.slip]: 'ui.error',
  [CUE.open]: 'sfx.powerup',
  [CUE.accept]: 'ui.confirm',
  [CUE.step]: 'sfx.coin',
  [CUE.tick]: 'sfx.countdown',
  [CUE.done]: 'sfx.win',
  [CUE.fail]: 'sfx.lose',
  [CUE.medal]: 'sfx.highscore',
  [CUE.camera]: 'ui.toggle',
  [CUE.talk]: 'ui.toggle',
  [CUE.crumb]: 'sfx.coin',
  [CUE.golden]: 'sfx.highscore',
  [CUE.buy]: 'sfx.coin',
  [CUE.sell]: 'sfx.coin',
  [CUE.deny]: 'ui.error',
  [CUE.spray]: 'sfx.powerup',
  [CUE.squeak]: 'sfx.hurt',
});
