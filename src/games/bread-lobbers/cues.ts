/**
 * Bread Lobbers' sound cues, and the one place where a step's output turns into floats: the audio
 * layer takes volume as 0..1 and pan as -1..1. These numbers leave the simulation as events and never
 * come back into the state, which is why this file sits outside the integer-only source scan.
 */

import type { CueId, GameEvent } from '../../engine/contracts/index.js';
import { LOB_ID } from './meta.js';
import { MAP_W } from './rules.js';

/** Cues (namespaced `bread-lobbers/<name>`). */
export const CUE = Object.freeze({
  fire: `${LOB_ID}/fire`,
  boom: `${LOB_ID}/boom`,
  splash: `${LOB_ID}/splash`,
  bounce: `${LOB_ID}/bounce`,
  dig: `${LOB_ID}/dig`,
  warp: `${LOB_ID}/warp`,
  tumble: `${LOB_ID}/tumble`,
  out: `${LOB_ID}/out`,
  turn: `${LOB_ID}/turn`,
  tick: `${LOB_ID}/tick`,
  timeUp: `${LOB_ID}/time-up`,
  round: `${LOB_ID}/round`,
  select: `${LOB_ID}/select`,
  waddle: `${LOB_ID}/waddle`,
  bump: `${LOB_ID}/bump`,
} as const);

export const CUES: readonly CueId[] = Object.freeze(Object.values(CUE)) as readonly CueId[];

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.fire]: 'sfx.shoot',
  [CUE.boom]: 'sfx.explode',
  [CUE.splash]: 'sfx.land',
  [CUE.bounce]: 'sfx.jump',
  [CUE.dig]: 'sfx.step',
  [CUE.warp]: 'sfx.powerup',
  [CUE.tumble]: 'sfx.hurt',
  [CUE.out]: 'sfx.lose',
  [CUE.turn]: 'ui.toggle',
  [CUE.tick]: 'sfx.countdown',
  [CUE.timeUp]: 'ui.error',
  [CUE.round]: 'sfx.win',
  [CUE.select]: 'nav.move',
  [CUE.waddle]: 'sfx.step',
  [CUE.bump]: 'ui.error',
} as const);

/**
 * A cue event. `level` is loudness in tenths (10 = full); `x` is the map column it happened at, which
 * pans it gently towards that side (undefined: centre).
 */
export function cueEvent(cue: CueId, x: number | undefined, level: number): GameEvent {
  const volume = Math.max(0, Math.min(10, level)) / 10;
  if (x === undefined) return volume === 1 ? { type: 'cue', cue } : { type: 'cue', cue, volume };
  const pan = Math.round(Math.max(-1, Math.min(1, (x - MAP_W / 2) / (MAP_W / 2))) * 80) / 100;
  return volume === 1 ? { type: 'cue', cue, pan } : { type: 'cue', cue, volume, pan };
}
