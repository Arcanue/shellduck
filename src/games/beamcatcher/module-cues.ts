/** The sounds Beamcatcher asks for, and the kit sound each one is until it has its own. */

import type { CueId, HubCueId, KitCueId } from '../../engine/contracts/index.js';
import { BEAMCATCHER_ID } from './meta.js';

const own = (name: string): `${string}/${string}` => `${BEAMCATCHER_ID}/${name}`;

export const CUE = Object.freeze({
  shot: own('shot'),
  beam: own('beam'),
  sweep: own('sweep'),
  warn: own('warn'),
  shield: own('shield'),
  catch: own('catch'),
  perfect: own('perfect'),
  full: own('full'),
  empty: own('empty'),
  blast: own('blast'),
  pop: own('pop'),
  dive: own('dive'),
  launch: own('launch'),
  mirror: own('mirror'),
  hurt: own('hurt'),
  bossHere: own('boss-here'),
  bossDown: own('boss-down'),
  clear: own('clear'),
  card: own('card'),
  best: own('best'),
  over: own('over'),
});

export const CUES: readonly CueId[] = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume', 'nav.move'] as const);

export const CUE_KIT_FALLBACK: Readonly<Record<string, KitCueId | HubCueId>> = Object.freeze({
  [CUE.shot]: 'sfx.shoot',
  [CUE.beam]: 'sfx.shoot',
  [CUE.sweep]: 'sfx.laser',
  [CUE.warn]: 'sfx.countdown',
  [CUE.shield]: 'sfx.jump',
  [CUE.catch]: 'sfx.coin',
  [CUE.perfect]: 'sfx.powerup',
  [CUE.full]: 'sfx.powerup',
  [CUE.empty]: 'ui.error',
  [CUE.blast]: 'sfx.laser',
  [CUE.pop]: 'sfx.hit',
  [CUE.dive]: 'sfx.jump',
  [CUE.launch]: 'sfx.step',
  [CUE.mirror]: 'sfx.land',
  [CUE.hurt]: 'sfx.hurt',
  [CUE.bossHere]: 'alert.attention',
  [CUE.bossDown]: 'sfx.explode',
  [CUE.clear]: 'sfx.win',
  [CUE.card]: 'ui.confirm',
  [CUE.best]: 'sfx.highscore',
  [CUE.over]: 'sfx.lose',
});
