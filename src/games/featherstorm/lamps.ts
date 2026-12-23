/**
 * The light of the waterworks: where the lamps hang, what else hangs on its walls, and how bright
 * each spot of floor is. All of it is looks: nothing here is part of the simulation, and the level
 * file knows nothing about it.
 *
 * Light is a grid of four steps a tile, worked out once for a level: near a lamp and in its line of
 * sight a spot is one to three shades brighter than the gloom.
 */

import { T_BRICK, T_DOOR, T_MOSS, T_OPEN, T_PIPES, T_TANK, type Level } from './level.js';
import { DECOR } from './textures.js';

/** A lamp hangs on the wall you see from open tile (x, y) looking that way. */
type Lamp = readonly [x: number, y: number, way: 'E' | 'S' | 'W' | 'N'];
const WAYS = { E: [1, 0, 0], S: [0, 1, 1], W: [-1, 0, 2], N: [0, -1, 3] } as const;

/** They mark the ways on: beside the doors, the sluice gate and the hatch, and one in each corner room. */
const LAMPS: readonly Lamp[] = Object.freeze([
  [4, 5, 'E'],
  [4, 7, 'E'],
  [1, 6, 'W'],
  [7, 7, 'S'],
  [12, 7, 'S'],
  [8, 1, 'N'],
  [15, 5, 'W'],
  [18, 3, 'N'],
  [21, 7, 'E'],
  [17, 9, 'S'],
  [19, 9, 'S'],
  [25, 5, 'S'],
  [18, 18, 'S'],
  [20, 18, 'S'],
  [12, 15, 'W'],
  [25, 15, 'E'],
  [15, 13, 'N'],
  [22, 13, 'N'],
] as const);

/** Light steps along one side of a tile. */
export const LIGHT_STEPS = 4;
const REACH: readonly number[] = Object.freeze([3.6, 2.4, 1.3]);

export interface Lighting {
  /** Shades gained, row-major, `LIGHT_STEPS` a tile. */
  readonly light: Uint8Array;
  readonly w: number;
  readonly h: number;
  /** What hangs on each face (`tile index × 4 + way the ray goes`), a DECOR value. */
  readonly hung: Uint8Array;
}

function litLevel(level: Level): Lighting {
  const w = level.w * LIGHT_STEPS;
  const h = level.h * LIGHT_STEPS;
  const light = new Uint8Array(w * h);
  const hung = new Uint8Array(level.w * level.h * 4);
  const tileAt = (x: number, y: number): number => (x < 0 || y < 0 || x >= level.w || y >= level.h ? T_BRICK : level.tiles[y * level.w + x]!);
  const clear = (x0: number, y0: number, x1: number, y1: number): boolean => {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 8);
    for (let i = 1; i < n; i++) {
      const tile = tileAt(Math.floor(x0 + ((x1 - x0) * i) / n), Math.floor(y0 + ((y1 - y0) * i) / n));
      if (tile !== T_OPEN && tile < T_DOOR) return false;
    }
    return true;
  };
  // Drains and grates on plain walls that are seen from open floor, here and there.
  for (let y = 0; y < level.h; y++) {
    for (let x = 0; x < level.w; x++) {
      const tile = tileAt(x, y);
      if (tile !== T_BRICK && tile !== T_MOSS) continue;
      for (const [dx, dy, way] of Object.values(WAYS)) {
        if (tileAt(x - dx, y - dy) !== T_OPEN) continue;
        const pick = (x * 7 + y * 13 + way * 5) % 9;
        if (pick === 2) hung[(y * level.w + x) * 4 + way] = DECOR.DRAIN;
        else if (pick === 6) hung[(y * level.w + x) * 4 + way] = DECOR.GRATE;
      }
    }
  }
  for (const [x, y, name] of LAMPS) {
    const [dx, dy, way] = WAYS[name];
    const wall = tileAt(x + dx, y + dy);
    if (tileAt(x, y) !== T_OPEN || (wall !== T_BRICK && wall !== T_MOSS && wall !== T_PIPES && wall !== T_TANK)) throw new Error(`featherstorm: no wall for the lamp at ${x},${y} ${name}`);
    hung[((y + dy) * level.w + x + dx) * 4 + way] = DECOR.LAMP;
    const lx = x + 0.5 + dx * 0.38;
    const ly = y + 0.5 + dy * 0.38;
    for (let sy = 0; sy < h; sy++) {
      for (let sx = 0; sx < w; sx++) {
        const px = (sx + 0.5) / LIGHT_STEPS;
        const py = (sy + 0.5) / LIGHT_STEPS;
        const d = Math.hypot(px - lx, py - ly);
        if (d >= REACH[0]!) continue;
        const gain = d < REACH[2]! ? 3 : d < REACH[1]! ? 2 : 1;
        const at = sy * w + sx;
        if (gain > light[at]! && clear(lx, ly, px, py)) light[at] = gain;
      }
    }
  }
  return Object.freeze({ light, w, h, hung });
}

const lightings = new WeakMap<Level, Lighting>();

/** The lighting of a level, worked out the first time it is asked for. */
export function lightingOf(level: Level): Lighting {
  let lit = lightings.get(level);
  if (lit === undefined) {
    lit = litLevel(level);
    lightings.set(level, lit);
  }
  return lit;
}
