/**
 * The three pests and their state machines.
 *
 *   POST ──sees──► ALERT ──reaction──► CHASE ──in reach──► WINDUP ──► RECOVER ──► CHASE …
 *     ▲                                  │ no sight for `giveUp` frames
 *     └──────────── RETURN ◄─────────────┘        (RETURN ──sees──► ALERT)
 *
 * - **Snapjaw (patrol).** Walks its route at POST. Alerted, it plods after the player and bites.
 * - **Gnatling (rush).** Waits at POST. Alerted, it weaves straight in faster than the player walks,
 *   nips, and backs off for a moment.
 * - **Heron Sentry (ranged).** Never leaves its post by itself: it turns, winds up where all can
 *   see it, and throws a mud pellet at where the player stands.
 *
 * Alerting needs no sound: an enemy notices the player by sight (range, field of view, a clear
 * line), by closeness (`sense`), or by being hit. It looks every fourth frame, staggered by index.
 * One that loses the player goes to where it last saw them, waits, then walks home and is a
 * patroller or a sentry again, facing the way it did.
 */

import type { Fixed } from '../../engine/contracts/index.js';
import { fixedAtan2, fixedCos, fixedDiv, fixedMul, fixedSin, sfc32Next, wrapAngle } from '../../engine/contracts/index.js';
import { ENEMY_KINDS, type EnemySpawn, type Level } from './level.js';
import { blocksMove, distance, lineOfSight, nextTile, slideMove, tileCentre, type DoorOpen } from './sim-grid.js';
import { ENEMIES, PELLET, PLAYER, type EnemySpec } from './sim-tuning.js';
import { MODE, type Enemy, type FsState, type Player } from './sim-types.js';
import { CUE } from './module-cues.js';

/** Frames between two looks, and between two route plans. */
const LOOK_EVERY = 4;
const PLAN_EVERY = 12;
/** Close enough to a waypoint or to home, in tiles. */
const ARRIVE = 6554;
/** An alerted enemy keeps track of the player a little beyond its sight. */
const TRACK_NUM = 5;
const TRACK_DEN = 4;

/** Most angle units a Heron's throw strays from its aim, either way (about 3°). */
const THROW_STRAY = 36;

/** One uniformly random integer in [0, n) from an sfc32 stream (n ≤ 2^16). */
export function rollInt(rng: Uint32Array, n: number): number {
  return ((sfc32Next(rng) >>> 16) * n) >>> 16;
}

/** A fresh enemy at its spawn. Its animation clock starts at a random beat, so a pack does not move as one. */
export function spawnEnemy(spawn: EnemySpawn, rng: Uint32Array): Enemy {
  return {
    kind: ENEMY_KINDS.indexOf(spawn.kind),
    x: tileCentre(spawn.x),
    y: tileCentre(spawn.y),
    angle: spawn.facing,
    hp: ENEMIES[spawn.kind].hp,
    mode: MODE.POST,
    timer: 0,
    stun: 0,
    hurt: 0,
    routeAt: 0,
    sees: false,
    lastX: 0,
    lastY: 0,
    lost: 0,
    nav: -1,
    navT: 0,
    phase: rollInt(rng, 64),
  };
}

/**
 * True when `e` can see the point `(px, py)`: within sight, inside its field of view (or close
 * enough to sense, or already alerted: then it is looking for the player and turns to follow),
 * and with nothing in the way.
 */
export function enemySees(level: Level, doors: DoorOpen, e: Enemy, spec: EnemySpec, px: Fixed, py: Fixed): boolean {
  const dist = distance(e.x, e.y, px, py);
  const alerted = e.mode !== MODE.POST && e.mode !== MODE.RETURN;
  if (dist > (alerted ? Math.floor((spec.sight * TRACK_NUM) / TRACK_DEN) : spec.sight)) return false;
  if (!alerted && dist > spec.sense) {
    // dot = dist × cos(angle between its facing and the player).
    const dot = fixedMul(px - e.x, fixedCos(e.angle)) + fixedMul(py - e.y, fixedSin(e.angle));
    if (dot < fixedMul(dist, spec.fovCos)) return false;
  }
  return lineOfSight(level, doors, e.x, e.y, px, py);
}

function face(e: Enemy, x: Fixed, y: Fixed): void {
  if (x !== e.x || y !== e.y) e.angle = fixedAtan2(y - e.y, x - e.x);
}

/**
 * Walks `e` towards `(tx, ty)` at `speed`: straight when `direct`, else tile by tile along the
 * shortest way round the walls. It never walks into the player. Returns true once it is there.
 */
function walkTo(state: FsState, level: Level, e: Enemy, spec: EnemySpec, tx: Fixed, ty: Fixed, speed: Fixed, direct: boolean, weave: Fixed): boolean {
  const doors = state.doorOpen;
  let gx = tx;
  let gy = ty;
  if (!direct) {
    const from = (e.y >> 16) * level.w + (e.x >> 16);
    const to = (ty >> 16) * level.w + (tx >> 16);
    if (from !== to) {
      if (e.nav < 0 || e.nav === from || --e.navT <= 0) {
        e.nav = nextTile(level, doors, from, to);
        e.navT = PLAN_EVERY;
      }
      if (e.nav < 0) return false;
      if (e.nav !== to) {
        gx = tileCentre(e.nav % level.w);
        gy = tileCentre(Math.floor(e.nav / level.w));
      }
    }
  }
  const dx = gx - e.x;
  const dy = gy - e.y;
  const len = distance(e.x, e.y, gx, gy);
  if (len <= ARRIVE && gx === tx && gy === ty) return true;
  if (len < 64) return false;
  const ux = fixedDiv(dx, len);
  const uy = fixedDiv(dy, len);
  const step = len < speed ? len : speed;
  // The weave pushes sideways: (-uy, ux) is the direction to the walker's right.
  const mx = fixedMul(ux, step) - fixedMul(uy, weave);
  const my = fixedMul(uy, step) + fixedMul(ux, weave);
  const p = state.player;
  const keep = spec.radius + PLAYER.radius;
  const before = distance(e.x, e.y, p.x, p.y);
  const ox = e.x;
  const oy = e.y;
  slideMove(level, doors, e, mx, my, spec.radius);
  const after = distance(e.x, e.y, p.x, p.y);
  if (after < keep && after < before) {
    e.x = ox;
    e.y = oy;
  }
  e.angle = fixedAtan2(dy, dx);
  return false;
}

/** Hurts the player and remembers where it came from, for the HUD's marker. */
export function hurtPlayer(state: FsState, damage: number, fromX: Fixed, fromY: Fixed): void {
  const p = state.player;
  if (state.phase !== 'play' || p.hp <= 0) return;
  p.hp = p.hp - damage > 0 ? p.hp - damage : 0;
  p.hurt = 30;
  p.hurtFrom = wrapAngle(fixedAtan2(fromY - p.y, fromX - p.x) - p.angle);
  state.events.push({ type: 'cue', cue: CUE.hurt }, { type: 'stat', key: 'damage-taken', delta: damage });
}

function throwPellet(state: FsState, e: Enemy, spec: EnemySpec, p: Player): void {
  if (p.x === e.x && p.y === e.y) return;
  // Aimed at where the player stands now, give or take a little: a sidestep dodges it.
  const aim = wrapAngle(fixedAtan2(p.y - e.y, p.x - e.x) + rollInt(state.rng, 2 * THROW_STRAY + 1) - THROW_STRAY);
  const ux = fixedCos(aim);
  const uy = fixedSin(aim);
  state.pellets.push({
    x: e.x + fixedMul(ux, spec.radius),
    y: e.y + fixedMul(uy, spec.radius),
    vx: fixedMul(ux, PELLET.speed),
    vy: fixedMul(uy, PELLET.speed),
    life: PELLET.life,
    damage: spec.damage,
  });
  state.events.push({ type: 'cue', cue: CUE.lob });
}

function stepEnemy(state: FsState, level: Level, e: Enemy, index: number): void {
  if (e.mode === MODE.GONE) return;
  const spawn = level.enemies[index]!;
  const spec = ENEMIES[spawn.kind];
  const p = state.player;
  const doors = state.doorOpen;
  e.phase++;
  if (e.hurt > 0) e.hurt--;
  if (((state.frame + index) & (LOOK_EVERY - 1)) === 0) e.sees = enemySees(level, doors, e, spec, p.x, p.y);
  if (e.sees) {
    e.lastX = p.x;
    e.lastY = p.y;
    e.lost = 0;
  } else if (e.mode !== MODE.POST && e.mode !== MODE.RETURN) {
    e.lost++;
  }
  if (e.stun > 0) {
    e.stun--;
    return;
  }
  const dist = distance(e.x, e.y, p.x, p.y);
  switch (e.mode) {
    case MODE.POST: {
      if (e.sees) {
        e.mode = MODE.ALERT;
        e.timer = spec.reaction;
        face(e, p.x, p.y);
        state.events.push({ type: 'cue', cue: CUE.alert });
        return;
      }
      if (spawn.route.length === 0) return;
      const wp = spawn.route[e.routeAt % spawn.route.length]!;
      if (walkTo(state, level, e, spec, tileCentre(wp[0]), tileCentre(wp[1]), spec.walk, true, 0)) e.routeAt = (e.routeAt + 1) % spawn.route.length;
      return;
    }
    case MODE.ALERT:
      if (e.sees) face(e, p.x, p.y);
      if (--e.timer <= 0) e.mode = MODE.CHASE;
      return;
    case MODE.CHASE: {
      if (e.lost > spec.giveUp) {
        e.mode = MODE.RETURN;
        e.nav = -1;
        return;
      }
      if (e.sees && dist <= spec.attackRange) {
        e.mode = MODE.WINDUP;
        e.timer = spec.windup;
        face(e, p.x, p.y);
        return;
      }
      if (spec.ranged) {
        // A sentry holds its post and keeps watching where the player went.
        face(e, e.lastX, e.lastY);
        return;
      }
      // Gnatlings weave from side to side as they come: a slow sine on their own clock.
      const weave = spawn.kind === 'gnatling' && e.sees ? fixedMul(spec.chase >> 1, fixedSin(wrapAngle(e.phase * 150))) : 0;
      walkTo(state, level, e, spec, e.lastX, e.lastY, spec.chase, e.sees, weave);
      return;
    }
    case MODE.WINDUP:
      if (e.sees) face(e, p.x, p.y);
      if (--e.timer > 0) return;
      if (spec.ranged) {
        if (e.sees) throwPellet(state, e, spec, p);
      } else if (dist <= spec.attackRange + 16384 && lineOfSight(level, doors, e.x, e.y, p.x, p.y)) {
        hurtPlayer(state, spec.damage, e.x, e.y);
      }
      e.mode = MODE.RECOVER;
      e.timer = spec.recover;
      return;
    case MODE.RECOVER:
      // A Gnatling darts back out of reach for the first half of its rest.
      if (spawn.kind === 'gnatling' && e.timer > spec.recover >> 1 && dist > 64) {
        const ux = fixedDiv(e.x - p.x, dist);
        const uy = fixedDiv(e.y - p.y, dist);
        slideMove(level, doors, e, fixedMul(ux, spec.walk), fixedMul(uy, spec.walk), spec.radius);
      }
      if (--e.timer <= 0) e.mode = MODE.CHASE;
      return;
    case MODE.RETURN: {
      if (e.sees) {
        e.mode = MODE.ALERT;
        e.timer = spec.reaction;
        face(e, p.x, p.y);
        state.events.push({ type: 'cue', cue: CUE.alert });
        return;
      }
      const home = spawn.route.length > 0 ? spawn.route[e.routeAt % spawn.route.length]! : ([spawn.x, spawn.y] as const);
      if (walkTo(state, level, e, spec, tileCentre(home[0]), tileCentre(home[1]), spec.walk, false, 0)) {
        e.mode = MODE.POST;
        e.lost = 0;
        e.nav = -1;
        if (spawn.route.length === 0) e.angle = spawn.facing;
      }
      return;
    }
    default:
      return;
  }
}

/** Advances every enemy one frame. */
export function stepEnemies(state: FsState, level: Level): void {
  for (let i = 0; i < state.enemies.length; i++) stepEnemy(state, level, state.enemies[i]!, i);
}

/** Advances the mud pellets: they fly straight, splash on walls and soak the player on contact. */
export function stepPellets(state: FsState, level: Level, splash: (x: Fixed, y: Fixed) => void): void {
  const p = state.player;
  const doors = state.doorOpen;
  let kept = 0;
  for (const pellet of state.pellets) {
    pellet.x += pellet.vx;
    pellet.y += pellet.vy;
    pellet.life--;
    const tx = pellet.x >> 16;
    const ty = pellet.y >> 16;
    let alive = pellet.life > 0;
    if (alive && distance(pellet.x, pellet.y, p.x, p.y) <= PELLET.radius) {
      hurtPlayer(state, pellet.damage, pellet.x - pellet.vx, pellet.y - pellet.vy);
      splash(pellet.x, pellet.y);
      alive = false;
    } else if (alive && blocksMove(level, doors, tx, ty)) {
      splash(pellet.x - pellet.vx, pellet.y - pellet.vy);
      alive = false;
    }
    if (alive) state.pellets[kept++] = pellet;
  }
  state.pellets.length = kept;
}
