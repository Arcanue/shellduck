/**
 * A bench for the tests: a run that has started, cleared of pests, where a test stands the player
 * and wakes the pests it wants. Only test files import this.
 *
 * `stepEnemies` reads an enemy's kind from the level by index, so a test wakes the level's own
 * enemy of the kind it wants (`ROSTER`) and moves it.
 */

import type { GameEvent, SeatInput } from '../../engine/contracts/index.js';
import { toFixed } from '../../engine/contracts/index.js';
import type { EnemyKind } from './level.js';
import { LEVEL, drainFeatherstorm, initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { spawnEnemy } from './sim-enemies.js';
import { BTN, MODE, type Enemy, type FsInput, type FsState } from './sim-types.js';

/** Compass headings in angle units (0 = east, growing clockwise on the map). */
export const EAST = 0;
export const SOUTH = 1024;
export const WEST = 2048;
export const NORTH = 3072;

/** Indexes into the level's enemies, by kind. */
export const ROSTER: Readonly<Record<EnemyKind, readonly number[]>> = Object.freeze({
  gnatling: LEVEL.enemies.flatMap((e, i) => (e.kind === 'gnatling' ? [i] : [])),
  snapjaw: LEVEL.enemies.flatMap((e, i) => (e.kind === 'snapjaw' ? [i] : [])),
  heron: LEVEL.enemies.flatMap((e, i) => (e.kind === 'heron' ? [i] : [])),
});

/** One seat-0 input. */
export function press(b: number, t = 0): SeatInput<FsInput>[] {
  return [{ player: 0, input: { b, t } }];
}

/** A run past the ready card, events drained, the hush after the starting key (START_HUSH) over. */
export function started(seed = 1): FsState {
  const state = initFeatherstorm(seed, {});
  stepFeatherstorm(state, press(BTN.USE));
  drainFeatherstorm(state);
  state.player.cooldown = 0;
  return state;
}

/** A started run with every pest put away (not popped: `pops` stays 0). */
export function bench(seed = 1): FsState {
  const state = started(seed);
  for (const e of state.enemies) e.mode = MODE.GONE;
  return state;
}

/** Stands the player at tile coordinates `(x, y)` facing `angle`, at rest. */
export function stand(state: FsState, x: number, y: number, angle = EAST): void {
  const p = state.player;
  p.x = toFixed(x);
  p.y = toFixed(y);
  p.angle = angle;
  p.vx = 0;
  p.vy = 0;
  p.latchMove = 0;
  p.strafeImpulse = 0;
  p.turnPending = 0;
}

/** Wakes the level's enemy `index` fresh at its post, or at `(x, y)` facing `angle` when given. */
export function wake(state: FsState, index: number, x?: number, y?: number, angle?: number): Enemy {
  const e = spawnEnemy(LEVEL.enemies[index]!, state.rng);
  if (x !== undefined && y !== undefined) {
    e.x = toFixed(x);
    e.y = toFixed(y);
  }
  if (angle !== undefined) e.angle = angle;
  state.enemies[index] = e;
  return e;
}

/** Steps `frames` times with the same input and returns every event. */
export function run(state: FsState, frames: number, b = 0, t = 0): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < frames; i++) {
    stepFeatherstorm(state, b === 0 && t === 0 ? [] : press(b, t));
    out.push(...drainFeatherstorm(state));
  }
  return out;
}

/** Steps until `done(state)` or `limit` frames, and returns the frames it took (or -1). */
export function runUntil(state: FsState, done: (s: FsState) => boolean, limit: number, b = 0): number {
  for (let i = 1; i <= limit; i++) {
    stepFeatherstorm(state, b === 0 ? [] : press(b));
    drainFeatherstorm(state);
    if (done(state)) return i;
  }
  return -1;
}

/** Tile coordinates of a fixed-point position, as plain numbers. */
export function tiles(v: number): number {
  return v / 65536;
}
