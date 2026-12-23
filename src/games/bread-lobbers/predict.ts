/**
 * Looking ahead: what a throw would do, worked out by playing it on a copy of the match with the
 * very same `step` the live match runs. The bots rank their throws with it and the agent seat's
 * candidates quote it, so a prediction is not an estimate: it is what the engine then does.
 *
 * Also the cheaper tools the bots search with: the textbook ballistic guess (no wind, no ground) and
 * a refinement of it by read-only flights (shot.ts `probeShot`).
 */

import { fixedCos, fixedDiv, fixedMul, fixedSin, fixedSqrt } from '../../engine/contracts/index.js';
import { clampInt, degToUnits, idiv, idivRound, isqrt } from './fx.js';
import { applyLobInput, stepLob } from './module-state.js';
import { GRAVITY, MAP_W, MAX_POWER, MIN_POWER, OUT_MARGIN, POWER_SPEED } from './rules.js';
import { BOOM, GONE, probeShot, type Probe } from './shot.js';
import { CARD_NONE, cloneLob, type LobGame, type ShotRecord } from './types.js';

/** Steps a predicted throw may take to resolve before the prediction gives up (never reached in practice). */
const PREDICT_STEPS = 4000;

/**
 * What `seat` throwing `weapon` at `angle` and `power` would do right now: the finished record of the
 * throw (where it lands, health lost per seat, who it puts out), or null when the throw is not legal
 * (not that seat's turn to aim, bread out of stock, numbers out of range). The match is not changed.
 */
export function predictShot(st: LobGame, seat: number, angle: number, power: number, weapon: number): ShotRecord | null {
  if (st.phase !== 'aim' || st.turn !== seat) return null;
  const c = cloneLob(st);
  c.events = [];
  c.card = CARD_NONE;
  c.pull = null;
  applyLobInput(c, seat, { kind: 'shot', angle, power, weapon });
  if (c.phase !== 'flight' || c.last === null) return null;
  const rec = c.last;
  for (let i = 0; !rec.done && i < PREDICT_STEPS; i++) {
    stepLob(c, []);
    c.events.length = 0;
  }
  return rec.done ? rec : null;
}

/** Largest launch speed squared (Q16.16), with a little slack for the muzzle offset. */
const MAX_V2 = fixedMul(MAX_POWER * POWER_SPEED, MAX_POWER * POWER_SPEED) + 8192;

/**
 * The textbook answer: the power that carries bread thrown at `angle` to a point `dx` pixels across
 * and `dy` pixels down (negative: up) with no wind and nothing in the way:
 * v² = g·dx² / (2·cos a·(dx·sin a + dy·cos a)). Returns 0 when that angle cannot get there.
 */
export function ballisticPower(dx: number, dy: number, angle: number): number {
  const u = degToUnits(angle);
  const c = fixedCos(u);
  const den = fixedMul(c, dx * fixedSin(u) + dy * c);
  if (den <= 0) return 0;
  const num = idiv(GRAVITY * dx * dx, 2);
  if (num > fixedMul(MAX_V2, den)) return 0;
  return clampInt(idivRound(fixedSqrt(fixedDiv(num, den)), POWER_SPEED), MIN_POWER, MAX_POWER);
}

/** Something to aim at: a duck (`duck` is its seat), or a bare spot on the map (`duck` -1). */
export interface Target {
  /** Map column and the ground row there. */
  readonly x: number;
  readonly y: number;
  readonly duck: number;
}

/** The duck in `seat` as a target. */
export function duckTarget(st: LobGame, seat: number): Target {
  const d = st.ducks[seat]!;
  return { x: d.x, y: d.y, duck: seat };
}

/** One way of reaching a target: an aim and how close a read-only flight says it comes. */
export interface Solution {
  readonly angle: number;
  readonly power: number;
  /** Pixels from where the bread comes down to the target's middle (0 for a direct hit on the duck). */
  readonly miss: number;
  readonly target: Target;
  readonly probe: Probe;
}

/** How far a probe's landing is from the target's middle; a direct hit on it is 0, bread that left the map is far. */
function missOf(p: Probe, t: Target): number {
  if (t.duck >= 0 && p.duck === t.duck) return 0;
  if (p.code === GONE) return 2 * MAP_W;
  const dx = p.x - t.x;
  const dy = p.y - (t.y - 3);
  return isqrt(dx * dx + dy * dy);
}

/**
 * How far past the target (positive) or short of it (negative) a probe came down, measured along
 * the throw's direction `dir` (1 right, -1 left).
 */
function overshoot(p: Probe, t: Target, dir: number): number {
  if (t.duck >= 0 && p.duck === t.duck) return 0;
  if (p.code === GONE) {
    const beyond = dir > 0 ? p.x >= MAP_W : p.x < 0;
    return beyond ? MAP_W + OUT_MARGIN : -(MAP_W + OUT_MARGIN);
  }
  return (p.x - t.x) * dir;
}

/**
 * Finds a power for bread `kind` thrown by `seat` at `angle` that lands on `target`: the ballistic
 * guess, then up to `iterations` corrections by read-only flights under `wind` (a secant search on
 * power). Returns the best aim tried.
 */
export function refineAim(st: LobGame, seat: number, target: Target, kind: number, angle: number, iterations: number, wind: number): Solution {
  const me = st.ducks[seat]!;
  const dx = target.x - me.x;
  const dy = target.y - me.y;
  const dir = angle <= 90 ? 1 : -1;
  const fly = (power: number): Probe => probeShot(st.cells, st.waterY, st.ducks, wind, seat, angle, power, kind);
  let p0 = ballisticPower(dx, dy, angle);
  if (p0 === 0) p0 = clampInt(30 + (Math.abs(dx) >> 1), MIN_POWER, MAX_POWER);
  const probe0 = fly(p0);
  let f0 = overshoot(probe0, target, dir);
  let best: Solution = { angle, power: p0, miss: missOf(probe0, target), target, probe: probe0 };
  // First correction: range grows with the square of power, so d(power) is about power × d(range) ÷ (2 × range).
  let p1 = clampInt(p0 - idivRound(f0 * p0, 2 * Math.max(12, Math.abs(dx))), MIN_POWER, MAX_POWER);
  for (let i = 0; i < iterations && best.miss > 1 && p1 !== p0; i++) {
    const probe1 = fly(p1);
    const f1 = overshoot(probe1, target, dir);
    const miss = missOf(probe1, target);
    if (miss < best.miss) best = { angle, power: p1, miss, target, probe: probe1 };
    let p2: number;
    if (f1 === f0) p2 = p1 + (f1 > 0 ? -3 : 3);
    else p2 = p1 - idivRound(f1 * (p1 - p0), Math.abs(f1 - f0)) * (f1 > f0 ? 1 : -1);
    // A wild secant step (the two samples straddle a hill) is held to a quarter of the range.
    p2 = clampInt(clampInt(p2, p1 - 25, p1 + 25), MIN_POWER, MAX_POWER);
    p0 = p1;
    f0 = f1;
    p1 = p2;
  }
  return best;
}

/**
 * Thinking in steps: a generator that yields after every unit of work (one arc refined by a few
 * read-only flights, or one throw played out on a copy), so whoever drives it decides how much
 * thinking one simulation step pays for. What it returns does not depend on how it was driven.
 */
export type Thinking<T> = Generator<undefined, T, undefined>;

/** Runs a piece of thinking to its end in one go. */
export function finish<T>(thinking: Thinking<T>): T {
  let r = thinking.next();
  while (r.done !== true) r = thinking.next();
  return r.value;
}

/**
 * The best aims for `kind` from `seat` at each of `targets`, over a fan of angles on the target's
 * side (`fan` lists them for a target to the right; they are mirrored for one to the left), closest
 * first. Bread that would come down on the thrower itself is left out. One unit of work per arc.
 */
export function* solveAimsSteps(st: LobGame, seat: number, targets: readonly Target[], kind: number, fan: readonly number[], iterations: number, wind: number): Thinking<Solution[]> {
  const me = st.ducks[seat]!;
  const out: Solution[] = [];
  for (const target of targets) {
    const right = target.x >= me.x;
    for (const a of fan) {
      const sol = refineAim(st, seat, target, kind, right ? a : 180 - a, iterations, wind);
      yield;
      const selfDx = sol.probe.x - me.x;
      const selfDy = sol.probe.y - (me.y - 3);
      if (sol.probe.code === BOOM && selfDx * selfDx + selfDy * selfDy < 100) continue;
      out.push(sol);
    }
  }
  out.sort((a, b) => a.miss - b.miss || a.target.x - b.target.x || a.angle - b.angle || a.power - b.power);
  return out;
}

/** `solveAimsSteps`, all at once. */
export function solveAims(st: LobGame, seat: number, targets: readonly Target[], kind: number, fan: readonly number[], iterations: number, wind: number): Solution[] {
  return finish(solveAimsSteps(st, seat, targets, kind, fan, iterations, wind));
}

/** What a throw is worth to `seat`: health taken off the others (and a bonus for each put out), less its own. */
export function scoreRecord(seat: number, rec: ShotRecord): number {
  let score = 0;
  for (let i = 0; i < rec.damage.length; i++) {
    if (i === seat) score -= idiv(rec.damage[i]! * 3, 2) + (rec.outs[i] !== 0 ? 150 : 0);
    else score += rec.damage[i]! + (rec.outs[i] !== 0 ? 50 : 0);
  }
  return score;
}
