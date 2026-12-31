/** States worth drawing, for the tests of the renderer. */

import { createRng } from '../../engine/contracts/index.js';
import { beamBot } from './bot.js';
import { addBolt, addSweep } from './logic.js';
import { drainBeam, initBeam, stepBeam } from './module-state.js';
import { Bit, popup, ring } from './module-fx.js';
import { SWEEP_WARN } from './tuning.js';
import { Phase, type BeamState } from './types.js';

const RNG = createRng(0);

/** Flies the hard bot until `when` holds, trying a few seeds; the state it stopped in. */
export function flyUntil(when: (s: BeamState) => boolean): BeamState {
  for (let seed = 7; seed < 60; seed++) {
    const s = initBeam(seed, { best: 500 });
    for (let i = 0; i < 60 * 60 * 6 && !(s.phase === Phase.Over && s.phaseT > 200); i++) {
      if (when(s)) return s;
      const move = beamBot(s, 0, 'hard', RNG);
      stepBeam(s, move === null ? [] : [{ player: 0, input: move }]);
      drainBeam(s);
    }
  }
  throw new Error('no run reaches this scene');
}

/** Every screen of the game by name: each chapter, each flagship, every card. */
export function scenes(): (readonly [string, BeamState])[] {
  const playing = (wave: number, t: number) => (s: BeamState): boolean => s.phase === Phase.Play && s.wave === wave && s.waveT >= t;
  const paused = flyUntil(playing(1, 200));
  paused.paused = true;
  const busy = flyUntil(playing(7, 160));
  for (let i = 0; i < 12; i++) addBolt(busy, 10 + i * 12, 20 + ((i * 17) % 60), 0, 0.5, i % 3 === 0);
  if (busy.foes[0] !== undefined) {
    addSweep(busy, busy.foes[0], 30, 120);
    addSweep(busy, busy.foes[0], 120, 30);
    busy.sweeps[0]!.t = SWEEP_WARN + 20;
  }
  ring(busy, 40, 40, Bit.Spark);
  for (const word of ['Perfect', '+240', 'New best', 'Splash!', 'Untouched +800']) popup(busy, busy.x, 30 + word.length * 3, word);
  busy.shield = 30;
  busy.latch = true;
  const latch = initBeam(1, {});
  latch.latch = true;
  return [
    ['ready', initBeam(1, {})],
    ['ready, tap controls', latch],
    ['dusk opens', flyUntil(playing(0, 60))],
    ['a crowded midnight', busy],
    ['a blast', flyUntil((s) => s.phase === Phase.Play && s.blast > 8 && s.wave > 4)],
    ['cards', flyUntil((s) => s.phase === Phase.Cards && s.wave >= 2)],
    ['the Lamplighter', flyUntil(playing(4, 400))],
    ['the Mirror Count', flyUntil(playing(9, 300))],
    ['the storm', flyUntil(playing(11, 200))],
    ['the Crown Nest', flyUntil(playing(14, 300))],
    ['clear', flyUntil((s) => s.phase === Phase.Clear && s.phaseT > 20)],
    ['paused', paused],
    ['over', flyUntil((s) => s.phase === Phase.Over && s.phaseT > 120)],
  ];
}
