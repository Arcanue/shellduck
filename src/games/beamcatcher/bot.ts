/**
 * The built-in pilot, for the preview, the golden replays and the balance tests. It reads the state
 * and nothing else, and never changes it; what makes the weaker levels weak is a blind eye that is a
 * pure function of the seed and the step, so a run of the bot replays exactly.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { mirrored, shieldRadius, sweepAt } from './logic.js';
import { CARD_GUARD, CHARGE_MIN, EDGE, KINDS, OVER_DELAY, SHIP_HW, SHIP_SPEED, SHIP_Y, SWEEP_WARN, WORLD_W, isBoss } from './tuning.js';
import { B, Mode, Phase, type BeamInput, type BeamState, type Foe } from './types.js';
import { Up } from './upgrades.js';

const NONE: BeamInput = Object.freeze({ b: 0, m: 0, x: -1, c: -1 });
const press = (b: number): BeamInput => ({ b, m: 0, x: -1, c: -1 });

interface Skill {
  /** Steps ahead it sees a bolt coming. */
  readonly sees: number;
  /** Share of threats it does not notice (per half second). */
  readonly blind: number;
  /** Steps before the hit it raises the shield. */
  readonly raise: number;
  /** Charge at which it throws. */
  readonly throws: number;
  /** How exactly it lines up with a ship. */
  readonly aim: number;
}
const SKILL: Readonly<Record<BotLevel, Skill>> = Object.freeze({
  easy: { sees: 24, blind: 0.5, raise: 20, throws: 90, aim: 7 },
  normal: { sees: 32, blind: 0.25, raise: 15, throws: 70, aim: 5 },
  hard: { sees: 44, blind: 0.05, raise: 9, throws: 50, aim: 2.5 },
});

/** Cards in the order the bot likes them. */
const WANTS: readonly number[] = Object.freeze([Up.Patch, Up.Twin, Up.Quick, Up.Long, Up.Wide, Up.Ducklings, Up.Fork, Up.Battery]);

/** Steps until something would hit a rocket standing at `x` (thorns only, or everything), at most `far`. */
function danger(state: BeamState, x: number, far: number, thornsOnly: boolean): number {
  let soon = far;
  for (const b of state.bolts) {
    if ((thornsOnly && !b.thorn) || b.vy <= 0) continue;
    const t = (SHIP_Y - 3 - b.y) / b.vy;
    if (t < -4 || t >= soon) continue;
    if (Math.abs(b.x + b.vx * t - x) <= SHIP_HW + 1.4) soon = Math.max(0, t);
  }
  return soon;
}

/** Steps until a long beam reaches a rocket at `x`. */
function sweepIn(state: BeamState, x: number, far: number): number {
  let soon = far;
  for (const s of state.sweeps) {
    const wait = Math.max(0, SWEEP_WARN - s.t);
    const at = sweepAt(s, SHIP_Y - 3);
    // How fast it crosses the rocket's height, from how fast its foot walks.
    const v = s.v * 0.9;
    const d = x - at;
    if (Math.abs(d) < 7) soon = Math.min(soon, wait);
    else if (v !== 0 && d / v > 0) soon = Math.min(soon, wait + Math.max(0, d / v - 6 / Math.abs(v)));
  }
  return soon;
}

/** The ship to go for: the lowest, and of those the nearest. Mirrors only when there is something to throw. */
function target(state: BeamState, canThrow: boolean): Foe | undefined {
  let best: Foe | undefined;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const f of state.foes) {
    if (f.y < 0 || (f.mode === Mode.Enter && f.t < 30)) continue;
    const cost = Math.abs(f.x - state.x) - f.y * 0.9 + (mirrored(f) && !canThrow ? 60 : 0) - (f.k >= 4 && !isBoss(f.k) ? 12 : 0);
    if (cost < bestCost) {
      best = f;
      bestCost = cost;
    }
  }
  return best;
}

export function beamBot(state: BeamState, _player: number, level: BotLevel, _rng: Rng): BeamInput | null {
  if (state.paused) return null;
  const skill = SKILL[level];
  switch (state.phase) {
    case Phase.Ready:
      return state.phaseT >= 40 ? press(B.Shield) : null;
    case Phase.Over:
      return state.phaseT >= OVER_DELAY + CARD_GUARD + 60 ? press(B.Shield) : null;
    case Phase.Cards: {
      if (state.phaseT < CARD_GUARD + 34) return null;
      const want = WANTS.find((u) => state.offer.includes(u));
      const at = want === undefined ? 0 : state.offer.indexOf(want);
      return press([B.Card1, B.Card2, B.Card3][at] ?? B.Card1);
    }
  }
  const x = state.x;
  // One look each half second decides whether it sees what comes.
  const blind = (hash32(`${state.seed}/${state.run}/${state.wave}/${Math.floor(state.waveT / 30)}`) % 1000) / 1000 < skill.blind;
  const sees = blind ? 0 : skill.sees;

  const thorn = danger(state, x, sees, true);
  const beam = Math.min(danger(state, x, sees, false), sweepIn(state, x, sees));

  let b = 0;
  if (state.shield === 0 && beam < skill.raise && thorn > beam) b |= B.Shield;

  const foe = target(state, state.charge >= CHARGE_MIN);
  const boss = foe !== undefined && isBoss(foe.k);
  if (foe !== undefined && state.charge >= (mirrored(foe) ? CHARGE_MIN + 12 : skill.throws) && Math.abs(foe.x - x) < KINDS[foe.k]!.hw + 2 && (state.shield === 0 || state.charge >= 95)) {
    const crowd = state.foes.filter((f) => f.y > 0 && Math.abs(f.x - x) < KINDS[f.k]!.hw + 5).length;
    if (crowd >= 2 || boss || mirrored(foe) || state.charge >= 95) b |= B.Blast;
  }

  // Where to stand: out of a thorn's way first, else under a ship.
  let m: -1 | 0 | 1 = 0;
  const needDodge = thorn < sees || (state.shieldWait > 0 && beam < sees);
  if (needDodge) {
    const thorns = thorn < sees;
    let bestT = -1;
    for (const d of [0, 6, -6, 11, -11, 17, -17, 25, -25, 36, -36]) {
      const nx = x + d;
      if (nx < EDGE || nx > WORLD_W - EDGE) continue;
      const t = danger(state, nx, 70, thorns) - Math.abs(d) / SHIP_SPEED * 0.4;
      if (t > bestT + 0.5) {
        bestT = t;
        m = d === 0 ? 0 : d > 0 ? 1 : -1;
      }
    }
  } else if (foe !== undefined && state.blast === 0) {
    const d = foe.x - x;
    const off = mirrored(foe) && state.charge < CHARGE_MIN ? Math.min(3, shieldRadius(state) / 3) : skill.aim;
    if (Math.abs(d) > off) m = d > 0 ? 1 : -1;
  }
  return b === 0 && m === 0 ? NONE : { b, m, x: -1, c: -1 };
}
