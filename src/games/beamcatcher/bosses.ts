/**
 * The three flagships. Each has three phases, by how much hull is left, and says what it will do a
 * moment before: long beams are announced, thorns come in rows with a gap.
 */

import type { Rng } from '../../engine/contracts/index.js';
import { addBolt, addSweep, aimBolt, cue, sin } from './logic.js';
import { CUE } from './module-cues.js';
import { KINDS, MAX, SHIP_Y, WORLD_W, boltSpeed, hullOf } from './tuning.js';
import { Kind, Mode, type BeamState, type Foe } from './types.js';

/** 0, 1, 2: two thirds left, one third left, the last of it. */
export const bossPhase = (f: Pick<Foe, 'hp' | 'max'>): number => (f.hp > (f.max * 2) / 3 ? 0 : f.hp > f.max / 3 ? 1 : 2);

/** Steps a flagship takes to come down into the picture. It cannot be hurt meanwhile. */
export const BOSS_ENTER = 150;
/** The Mirror Count: steps with the mirrors out, and without. */
export const MIRROR_SHUT = 210;
export const MIRROR_OPEN = 170;

export function stepBoss(state: BeamState, f: Foe, rng: Rng): void {
  const top = f.hy + 7;
  if (f.mode === Mode.Enter) {
    const u = Math.min(1, f.t / BOSS_ENTER);
    f.y = -14 + (top + 14) * (1 - (1 - u) * (1 - u));
    if (f.t === 1) cue(state, CUE.bossHere, f.x);
    if (u >= 1) {
      f.mode = Mode.Flock;
      f.t = 0;
      f.cd = f.k === Kind.MirrorCount ? MIRROR_SHUT : 0;
    }
    return;
  }
  const phase = bossPhase(f);
  const speed = Math.max(0.6, boltSpeed(state.wave) * 0.92);
  // It heads for its place at a limited pace: a new phase changes the swing, never the spot it is on.
  const to = WORLD_W / 2 + (34 + phase * 5) * sin(f.t * (6 + phase * 2));
  f.x += Math.max(-0.9, Math.min(0.9, to - f.x));
  f.y = top + 2.5 * sin(f.t * 17);
  const y = f.y + KINDS[f.k]!.hh;
  const t = f.t;
  const say = (): void => cue(state, CUE.beam, f.x, { volume: 0.6 });

  if (f.k === Kind.Lamplighter) {
    // A fan of light, and a long beam across the shore.
    if (t % (96 - phase * 14) === 40) {
      const n = 1 + phase;
      for (let i = -n; i <= n; i++) aimBolt(state, f.x, y, speed, i * 0.2);
      say();
    }
    if (t % (330 - phase * 60) === 200) sweepAcross(state, f, rng.chance(0.5));
    if (phase === 2 && t % 150 === 90) for (const dx of [-14, 14]) addBolt(state, f.x + dx, y, 0, speed * 1.1, true);
  } else if (f.k === Kind.MirrorCount) {
    // `cd` runs down through 0: above it the mirrors are out, below it they are folded.
    if (--f.cd <= -(MIRROR_OPEN - phase * 20)) {
      f.cd = MIRROR_SHUT;
      cue(state, CUE.mirror, f.x);
    }
    const open = f.cd <= 0;
    if (t % (74 - phase * 12) === 30) {
      // Pairs that open out from both ends of the ship.
      for (const s of [-1, 1]) {
        addBolt(state, f.x + s * 13, y, s * 0.12, speed);
        if (phase > 0) addBolt(state, f.x + s * 5, y, -s * 0.1, speed);
      }
      say();
    }
    if (!open && t % 150 === 60) aimBolt(state, f.x, y, speed * 1.1);
    if (phase > 0 && open && t % 160 === 20) sweepAcross(state, f, rng.chance(0.5));
  } else {
    // The Crown Nest: kites, a curtain of thorns with one gap, and two long beams that cross.
    if (t % (200 - phase * 30) === 60 && state.foes.length < Math.min(MAX.foes, 4 + phase)) {
      for (const s of [-1, 1]) state.foes.push({ id: state.nextId++, k: Kind.Kite, x: f.x + s * 14, y, hp: hullOf(Kind.Kite, state.wave), max: hullOf(Kind.Kite, state.wave), hx: s, hy: 0, mode: Mode.Loose, t: 0, fx: f.x, fy: y, cd: 0, hit: 0 });
      cue(state, CUE.launch, f.x);
    }
    if (t % (88 - phase * 12) === 30) {
      for (let i = -1 - (phase >> 1); i <= 1 + (phase >> 1); i++) aimBolt(state, f.x, y, speed, i * 0.22);
      say();
    }
    if (t % (300 - phase * 50) === 150) curtain(state, rng, speed * 0.8);
    if (phase > 0 && t % 340 === 250) {
      sweepAcross(state, f, true);
      if (phase === 2) sweepAcross(state, f, false);
    }
  }
}

function sweepAcross(state: BeamState, f: Foe, fromLeft: boolean): void {
  const a = Math.max(6, state.x - 46);
  const b = Math.min(WORLD_W - 6, state.x + 46);
  addSweep(state, f, fromLeft ? a : b, fromLeft ? b : a);
}

/** A row of thorns over the whole shore, with a gap within reach of the rocket. */
function curtain(state: BeamState, rng: Rng, speed: number): void {
  const reach = 40;
  const gap = Math.max(16, Math.min(WORLD_W - 16, state.x + (rng.next() * 2 - 1) * reach));
  for (let x = 8; x < WORLD_W; x += 9) if (Math.abs(x - gap) > 13) addBolt(state, x, Math.min(4, SHIP_Y), 0, speed, true);
  cue(state, CUE.warn, gap);
}
