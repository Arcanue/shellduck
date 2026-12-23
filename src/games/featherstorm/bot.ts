/**
 * The autopilot: plays the waterworks from wherever the state stands to the outflow hatch.
 *
 * It is what the picker's preview shows (demo.ts), what the golden replays record (golden.ts) and
 * what proves, in the tests, that the level can be finished from the start: the secret, the valve
 * wheel, the gate and all three kinds of pest on the way.
 *
 * It has no memory. Every step it reads the state and decides again:
 * 1. A pest in sight and in reach: face it and fire (the Squirt Cannon up close when there is water
 *    in it, else the Crumb Popper), backing away from biters and sidestepping under a Heron's throw.
 * 2. Otherwise walk to the next thing still to do, tile by tile along the shortest way, opening
 *    what is shut: the loose reeds and the golden crumb behind them, the canister, the Squirt
 *    Cannon, the valve wheel, then the hatch.
 *
 * Like everything a step consumes, its decisions use fixed-point maths and nothing but the state,
 * so a bot-driven run is as reproducible as a recorded one.
 */

import type { BotLevel, Fixed, Rng } from '../../engine/contracts/index.js';
import { fixedAtan2, wrapAngle } from '../../engine/contracts/index.js';
import { ENEMY_KINDS, isDoorTile, type Level } from './level.js';
import { LEVEL } from './module-state.js';
import { circleBlocked, distance, lineOfSight, nextTile, tileCentre } from './sim-grid.js';
import { DOOR, ENEMIES, PLAYER, WEAPONS, W_CANNON, W_POPPER } from './sim-tuning.js';
import { BTN, MODE, type FsInput, type FsState } from './sim-types.js';

/** Most angle units the bot turns in one step (a brisk key turn; a player's hand, not a machine's). */
const TURN_MAX = 34;
/** It walks forward only when it faces its way to within this many angle units. */
const WALK_WITHIN = 260;
/** How far it notices pests, in tiles. */
const NOTICE: Fixed = 9 << 16;
/** It backs away from a biter closer than this. */
const TOO_CLOSE: Fixed = Math.round(1.7 * 65536);
/** Steps between two presses of Use at the same door. */
const USE_EVERY = 12;

/** The signed shortest turn from `from` to `to`, in angle units (-2048..2047). */
export function turnTo(from: number, to: number): number {
  const d = wrapAngle(to - from);
  return d >= 2048 ? d - 4096 : d;
}

function clampTurn(turn: number): number {
  return turn > TURN_MAX ? TURN_MAX : turn < -TURN_MAX ? -TURN_MAX : turn;
}

/** A thing still to do: stand on a tile (and for the hatch, face a way and press Use). */
interface Goal {
  readonly x: number;
  readonly y: number;
  /** Facing to take up on arrival before pressing Use, or -1. */
  readonly use: number;
}

/** What the bot wants next, from the state alone; undefined when nothing is left. */
export function botGoal(state: FsState, level: Level): Goal | undefined {
  const pickup = (kind: string): Goal | undefined => {
    const i = level.pickups.findIndex((q, at) => q.kind === kind && !state.taken[at]);
    return i < 0 ? undefined : { x: level.pickups[i]!.x, y: level.pickups[i]!.y, use: -1 };
  };
  const p = state.player;
  // The secret first (it is on the way), then what the gate needs, then out.
  const crumb = pickup('crumb');
  if (crumb !== undefined) return crumb;
  if (!p.hasCannon) {
    // The canister in the cache is two steps from the crumb: take it while there.
    const cache = level.pickups.findIndex((q, i) => q.kind === 'canister' && !state.taken[i] && level.zones[level.zoneOf[q.y * level.w + q.x]! - 1]?.secret === true);
    if (cache >= 0 && p.water < WEAPONS[W_CANNON]!.capacity) return { x: level.pickups[cache]!.x, y: level.pickups[cache]!.y, use: -1 };
    const cannon = pickup('cannon');
    if (cannon !== undefined) return cannon;
  }
  if (!p.valve) {
    const valve = pickup('valve');
    if (valve !== undefined) return valve;
  }
  // The tile in front of the hatch: the open neighbour of the exit.
  const { x, y } = level.exit;
  const sides: readonly (readonly [number, number, number])[] = [
    [x, y - 1, 1024],
    [x + 1, y, 2048],
    [x, y + 1, 3072],
    [x - 1, y, 0],
  ];
  for (const [sx, sy, facing] of sides) {
    if (sx >= 0 && sy >= 0 && sx < level.w && sy < level.h && level.tiles[sy * level.w + sx] === 0) return { x: sx, y: sy, use: facing };
  }
  return undefined;
}

/** `GameModule.bot`. */
export function featherstormBot(state: FsState, player: number, _level: BotLevel, _rng: Rng): FsInput | null {
  if (player !== 0) return null;
  const level = LEVEL;
  if (state.phase === 'ready') return { b: BTN.FWD, t: 0 };
  if (state.phase !== 'play' || state.paused) return null;
  const p = state.player;
  const doors = state.doorOpen;

  // 1. A pest in sight.
  let target = -1;
  let targetDist: Fixed = NOTICE;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i]!;
    if (e.mode === MODE.GONE) continue;
    const d = distance(p.x, p.y, e.x, e.y);
    if (d < targetDist && lineOfSight(level, doors, p.x, p.y, e.x, e.y)) {
      target = i;
      targetDist = d;
    }
  }
  if (target >= 0) {
    const e = state.enemies[target]!;
    const spec = ENEMIES[ENEMY_KINDS[e.kind]!]!;
    const off = turnTo(p.angle, fixedAtan2(e.y - p.y, e.x - p.x));
    let b = 0;
    const cannon = WEAPONS[W_CANNON]!;
    const wantCannon = p.hasCannon && p.water >= 4 && targetDist < cannon.range - 0x4000;
    if (wantCannon && p.weapon !== W_CANNON) b |= BTN.WEAPON_2;
    if (!wantCannon && p.weapon !== W_POPPER) b |= BTN.WEAPON_1;
    // Close enough to the line to hit: the nearer the pest, the wider it stands in the sights.
    const tiles = Math.max(1, targetDist >> 16);
    const aimed = Math.abs(off) <= Math.max(10, Math.floor(110 / tiles));
    if (aimed) b |= BTN.FIRE;
    if (!spec.ranged && targetDist < TOO_CLOSE) {
      b |= BTN.BACK;
    } else if (spec.ranged && e.mode === MODE.WINDUP) {
      // A throw is coming: step aside (one way for a while, then the other).
      b |= ((state.frame >> 5) & 1) === 0 ? BTN.LEFT : BTN.RIGHT;
    }
    return { b, t: clampTurn(off) };
  }

  // 2. On to the next thing.
  const goal = botGoal(state, level);
  if (goal === undefined) return null;
  const from = (p.y >> 16) * level.w + (p.x >> 16);
  const to = goal.y * level.w + goal.x;
  const cx = tileCentre(p.x >> 16);
  const cy = tileCentre(p.y >> 16);
  if (from === to) {
    const gx = tileCentre(goal.x);
    const gy = tileCentre(goal.y);
    const near = distance(p.x, p.y, gx, gy) < 0x3000;
    if (goal.use >= 0 && near) {
      const off = turnTo(p.angle, goal.use);
      return { b: Math.abs(off) <= 24 && state.frame % USE_EVERY === 0 ? BTN.USE : 0, t: clampTurn(off) };
    }
    return steer(state, level, gx, gy, false);
  }
  const next = nextTile(level, doors, from, to, true);
  if (next < 0) return null;
  const nx = next % level.w;
  const ny = Math.floor(next / level.w);
  const shut = isDoorTile(level.tiles[next]!) && doors[level.doorAt[next]!]! < DOOR.pass;
  if (shut) {
    // Stand square in front of the door, face it, press Use, wait.
    const off = turnTo(p.angle, fixedAtan2(tileCentre(ny) - cy, tileCentre(nx) - cx));
    const centred = distance(p.x, p.y, cx, cy) < 0x2800;
    if (!centred) return steer(state, level, cx, cy, false);
    return { b: Math.abs(off) <= 24 && state.frame % USE_EVERY === 0 ? BTN.USE : 0, t: clampTurn(off) };
  }
  // Straight for the middle of the next tile when the way is clear, else square up on this one first.
  const tx = tileCentre(nx);
  const ty = tileCentre(ny);
  return clearWay(level, doors, p.x, p.y, tx, ty) ? steer(state, level, tx, ty, true) : steer(state, level, cx, cy, false);
}

/** True when a player-sized circle can go straight from one point to the other. */
function clearWay(level: Level, doors: ArrayLike<number>, x0: Fixed, y0: Fixed, x1: Fixed, y1: Fixed): boolean {
  for (let i = 1; i <= 4; i++) {
    const x = x0 + (((x1 - x0) * i) >> 2);
    const y = y0 + (((y1 - y0) * i) >> 2);
    if (circleBlocked(level, doors, x, y, PLAYER.radius + 0x0800)) return false;
  }
  return true;
}

/** Turn towards a point and walk when facing it. `through`: keep walking on arrival (a waypoint). */
function steer(state: FsState, _level: Level, x: Fixed, y: Fixed, through: boolean): FsInput {
  const p = state.player;
  const gap = distance(p.x, p.y, x, y);
  if (!through && gap < 0x1800) return { b: 0, t: 0 };
  const off = turnTo(p.angle, fixedAtan2(y - p.y, x - p.x));
  return { b: Math.abs(off) <= WALK_WITHIN ? BTN.FWD : 0, t: clampTurn(off) };
}
