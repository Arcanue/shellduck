/**
 * The two blasters, and what a hit does to an enemy.
 *
 * - The Crumb Popper is a hit-scan shot: one crumb along the aim line, any distance, a little aim
 *   assist (`spread` is extra radius around the line), the nearest enemy only.
 * - The Squirt Cannon is a stream: every tick soaks every enemy inside a short cone, shoves it back
 *   and stops it acting for a moment. It runs on water (canisters, or wading in the channel).
 *
 * Nothing here is gory: enemies "pop" into confetti and springs (an FX.POP effect).
 */

import type { Fixed } from '../../engine/contracts/index.js';
import { fixedCos, fixedMul, fixedSin } from '../../engine/contracts/index.js';
import { ENEMY_KINDS, type Level } from './level.js';
import { castGrid, gridHit, lineOfSight, slideMove, type DoorOpen } from './sim-grid.js';
import { ENEMIES, WEAPONS, W_CANNON, W_POPPER, type WeaponSpec } from './sim-tuning.js';
import { FX, MODE, type Enemy, type FsState } from './sim-types.js';
import { CUE } from './module-cues.js';

/** Most effects alive at once; older ones make room. */
export const MAX_FX = 24;

/** Adds a short-lived effect. */
export function addFx(state: FsState, kind: number, x: Fixed, y: Fixed, max: number): void {
  if (state.fx.length >= MAX_FX) state.fx.shift();
  state.fx.push({ kind, x, y, t: 0, max });
}

/** What a shot along the aim line would hit. */
export interface AimResult {
  /** Index of the enemy hit, or -1. */
  readonly enemy: number;
  /** Distance to that enemy along the line, or to the wall. */
  readonly dist: Fixed;
  /** Distance to the first wall on the line (the weapon's range when none is closer). */
  readonly wall: Fixed;
}

const wallHit = gridHit();

/**
 * The nearest living enemy on the line from `(x, y)` along `angle`, within `range` and in front of
 * any wall, counting an enemy as hit when the line passes within its radius plus `spread`.
 */
export function aimLine(level: Level, doors: DoorOpen, enemies: readonly Enemy[], x: Fixed, y: Fixed, angle: number, range: Fixed, spread: Fixed): AimResult {
  const dx = fixedCos(angle);
  const dy = fixedSin(angle);
  castGrid(level, doors, x, y, dx, dy, range, wallHit);
  const wall = wallHit.dist;
  let best = -1;
  let bestDist = wall;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i]!;
    if (e.mode === MODE.GONE) continue;
    const ex = e.x - x;
    const ey = e.y - y;
    const along = fixedMul(ex, dx) + fixedMul(ey, dy);
    if (along <= 0 || along >= bestDist) continue;
    const across = fixedMul(ex, dy) - fixedMul(ey, dx);
    if ((across < 0 ? -across : across) > ENEMIES[ENEMY_KINDS[e.kind]!]!.radius + spread) continue;
    best = i;
    bestDist = along;
  }
  return { enemy: best, dist: bestDist, wall };
}

/**
 * Every living enemy inside the cone from `(x, y)` along `angle`: within `range`, no farther from
 * the axis than its radius plus `spread` per tile of distance, and with a clear line to the muzzle.
 */
export function aimCone(level: Level, doors: DoorOpen, enemies: readonly Enemy[], x: Fixed, y: Fixed, angle: number, range: Fixed, spread: Fixed): number[] {
  const dx = fixedCos(angle);
  const dy = fixedSin(angle);
  const out: number[] = [];
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i]!;
    if (e.mode === MODE.GONE) continue;
    const ex = e.x - x;
    const ey = e.y - y;
    const along = fixedMul(ex, dx) + fixedMul(ey, dy);
    if (along <= 0 || along > range) continue;
    const across = fixedMul(ex, dy) - fixedMul(ey, dx);
    if ((across < 0 ? -across : across) > ENEMIES[ENEMY_KINDS[e.kind]!]!.radius + fixedMul(spread, along)) continue;
    if (!lineOfSight(level, doors, x, y, e.x, e.y)) continue;
    out.push(i);
  }
  return out;
}

/**
 * Hurts enemy `index`: damage, a hit flash, a moment of stun, and it now knows where the player is
 * (alerting needs no sound: being hit is notice enough). Pops it when its health runs out.
 */
export function damageEnemy(state: FsState, index: number, damage: number, stun: number): void {
  const e = state.enemies[index]!;
  if (e.mode === MODE.GONE) return;
  const spec = ENEMIES[ENEMY_KINDS[e.kind]!]!;
  e.hp -= damage;
  e.hurt = 6;
  if (stun > e.stun) e.stun = stun;
  e.lastX = state.player.x;
  e.lastY = state.player.y;
  e.lost = 0;
  if (e.mode === MODE.POST || e.mode === MODE.RETURN) {
    e.mode = MODE.CHASE;
    e.nav = -1;
  }
  if (e.hp > 0) return;
  e.hp = 0;
  e.mode = MODE.GONE;
  state.pops++;
  state.score += spec.score;
  addFx(state, FX.POP, e.x, e.y, 26);
  state.events.push({ type: 'cue', cue: CUE.pop }, { type: 'score', player: 0, score: state.score }, { type: 'stat', key: 'pops', delta: 1 }, { type: 'stat', key: `pops-${spec.kind}`, delta: 1 });
}

/**
 * Fires the selected weapon once (the caller has checked cooldown and ammo and takes the ammo).
 * Returns the number of enemies hit.
 */
export function fireWeapon(state: FsState, level: Level): number {
  const p = state.player;
  const spec: WeaponSpec = WEAPONS[p.weapon]!;
  const doors = state.doorOpen;
  state.shots++;
  if (p.weapon === W_POPPER) {
    const aim = aimLine(level, doors, state.enemies, p.x, p.y, p.angle, spec.range, spec.spread);
    // The puff sits a little short of what was hit, so it is drawn in front of the wall.
    const reach = aim.dist - 6000 > 0 ? aim.dist - 6000 : 0;
    if (aim.enemy >= 0) {
      const e = state.enemies[aim.enemy]!;
      addFx(state, FX.PUFF, e.x, e.y, 8);
      damageEnemy(state, aim.enemy, spec.damage, spec.stun);
      state.hits++;
      return 1;
    }
    if (aim.wall < spec.range) addFx(state, FX.PUFF, p.x + fixedMul(fixedCos(p.angle), reach), p.y + fixedMul(fixedSin(p.angle), reach), 8);
    return 0;
  }
  if (p.weapon === W_CANNON) {
    const dx = fixedCos(p.angle);
    const dy = fixedSin(p.angle);
    const soaked = aimCone(level, doors, state.enemies, p.x, p.y, p.angle, spec.range, spec.spread);
    for (const i of soaked) {
      const e = state.enemies[i]!;
      const radius = ENEMIES[ENEMY_KINDS[e.kind]!]!.radius;
      slideMove(level, doors, e, fixedMul(dx, spec.push), fixedMul(dy, spec.push), radius);
      if ((state.shots & 1) === 0) addFx(state, FX.SPLASH, e.x, e.y, 8);
      damageEnemy(state, i, spec.damage, spec.stun);
    }
    if (soaked.length > 0) {
      state.hits++;
    } else if ((state.shots & 3) === 0) {
      // Nothing in the cone: the stream splashes on the first wall, or falls short at its range.
      castGrid(level, doors, p.x, p.y, dx, dy, spec.range, wallHit);
      const reach = wallHit.dist - 6000 > 0 ? wallHit.dist - 6000 : 0;
      addFx(state, FX.SPLASH, p.x + fixedMul(dx, reach), p.y + fixedMul(dy, reach), 8);
    }
    return soaked.length;
  }
  return 0;
}
