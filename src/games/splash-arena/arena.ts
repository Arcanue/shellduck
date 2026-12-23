/**
 * Splash Arena's ponds: five layouts of mossy stones, with reeds and the power-ups under them placed
 * from the round's seed.
 *
 * Every pond is the same from all four corners: stones follow a rule in the distances from the two
 * middle lines, and each reed and each hidden power-up is decided once for a cell and its mirror
 * images. So no start corner is luckier than another. Around each start corner an L of three cells
 * is always open water: room to drop a first seed and step out of its way (arena.test.ts checks it
 * for 500 seeds of every layout, with the simulation's own burst rules).
 *
 * Integers only, and all randomness from the state's sfc32 stream.
 */

import { sfc32Next } from '../../engine/contracts/index.js';
import { CELLS, GRID_H, GRID_W, ITEM_KINDS, Item, LAYOUTS, Tile, cellAt, rngInt, type SplashState } from './rules.js';

/** Middle column and row of the grid. */
const MID_X = 7;
const MID_Y = 6;

/** Start corners by duck: opposite corners first, so two ducks start as far apart as they can. */
export const SPAWN_X: readonly number[] = Object.freeze([1, GRID_W - 2, GRID_W - 2, 1]);
export const SPAWN_Y: readonly number[] = Object.freeze([1, GRID_H - 2, 1, GRID_H - 2]);

/** Percent of free cells that grow reeds, by layout. */
const REED_PERCENT: readonly number[] = Object.freeze([70, 72, 72, 68, 78]);
/** Percent of reeds that hide a power-up. */
const ITEM_PERCENT = 34;
/** Out of 100: range, seeds, flippers, kick, shield. */
const ITEM_WEIGHTS: readonly number[] = Object.freeze([30, 28, 14, 12, 16]);

function abs(v: number): number {
  return v < 0 ? -v : v;
}

/** True inside the pond (not on the bank ring). */
export function inPond(x: number, y: number): boolean {
  return x >= 1 && y >= 1 && x <= GRID_W - 2 && y <= GRID_H - 2;
}

/** True for the three open cells at each start corner. */
export function inSpawnZone(x: number, y: number): boolean {
  const ax = abs(x - MID_X);
  const ay = abs(y - MID_Y);
  return (ay === 5 && ax >= 5) || (ax === 6 && ay >= 4);
}

/** True where layout `layout` puts a stone. `ax`, `ay`: distances from the middle column and row. */
export function stoneAt(layout: number, x: number, y: number): boolean {
  if (!inPond(x, y)) return true;
  const ax = abs(x - MID_X);
  const ay = abs(y - MID_Y);
  switch (layout) {
    case 0:
      // Lily Rings: a broken ring of stones two cells in, four stones and a middle one inside it.
      return (ay === 3 && ax >= 1 && ax <= 3) || (ax === 4 && ay >= 1 && ay <= 2) || (ax === 2 && ay === 1) || (ax === 0 && ay === 0);
    case 1:
      // Channels: long bars across, with gaps in the middle and at the banks.
      return (ay === 3 && ax >= 1 && ax <= 4) || (ay === 1 && (ax <= 2 || ax === 4));
    case 2:
      // Islands: four blocks of four, and a short bar in the middle.
      return (ax >= 3 && ax <= 4 && ay >= 2 && ay <= 3) || (ay === 0 && ax <= 1);
    case 3:
      // Stepping Stones: single stones in staggered rows.
      return ay % 2 === 1 && ax % 3 === (ay === 3 ? 2 : 1);
    default:
      // Open Pond: a plus of rock in the middle and four lone stones.
      return ax + ay <= 1 || (ax === 3 && ay === 2);
  }
}

/**
 * Fills the pond for a round: stones by `layout`, reeds and hidden power-ups from the state's RNG,
 * the same in all four quarters. Clears everything else that lies in the pond.
 */
export function generateArena(state: Pick<SplashState, 'tiles' | 'hidden' | 'items' | 'wet' | 'wetBy' | 'wetAx' | 'rng'>, layout: number): void {
  const lay = layout >= 0 && layout < LAYOUTS ? layout : 0;
  const { tiles, hidden, rng } = state;
  state.items.fill(0);
  state.wet.fill(0);
  state.wetBy.fill(0);
  state.wetAx.fill(0);
  hidden.fill(0);
  for (let c = 0; c < CELLS; c++) tiles[c] = Tile.Stone;
  const percent = REED_PERCENT[lay] ?? 70;
  // One decision per quarter cell (x ≤ middle, y ≤ middle), copied to its mirror images.
  for (let y = 1; y <= MID_Y; y++) {
    for (let x = 1; x <= MID_X; x++) {
      let tile: number = Tile.Floor;
      let item: number = Item.None;
      if (stoneAt(lay, x, y)) {
        tile = Tile.Stone;
      } else if (!inSpawnZone(x, y)) {
        // The draws happen for every free cell, reed or not, so the stream does not depend on them.
        const reed = rngInt(rng, 100, sfc32Next) < percent;
        const hides = rngInt(rng, 100, sfc32Next) < ITEM_PERCENT;
        const kind = pickItem(rngInt(rng, 100, sfc32Next));
        if (reed) {
          tile = Tile.Reed;
          if (hides) item = kind;
        }
      }
      const mx = GRID_W - 1 - x;
      const my = GRID_H - 1 - y;
      for (const c of [cellAt(x, y), cellAt(mx, y), cellAt(x, my), cellAt(mx, my)]) {
        tiles[c] = tile;
        hidden[c] = item;
      }
    }
  }
}

function pickItem(roll: number): number {
  let acc = 0;
  for (let k = 0; k < ITEM_KINDS; k++) {
    acc += ITEM_WEIGHTS[k] ?? 0;
    if (roll < acc) return k + 1;
  }
  return Item.Range;
}

/**
 * The order the tide takes the pond in: a spiral from the top-left corner, clockwise, ring by ring
 * to the middle. Every pond cell appears once.
 */
export const TIDE_ORDER: readonly number[] = Object.freeze(buildTideOrder());

function buildTideOrder(): number[] {
  const out: number[] = [];
  let x0 = 1;
  let y0 = 1;
  let x1 = GRID_W - 2;
  let y1 = GRID_H - 2;
  while (x0 <= x1 && y0 <= y1) {
    for (let x = x0; x <= x1; x++) out.push(cellAt(x, y0));
    for (let y = y0 + 1; y <= y1; y++) out.push(cellAt(x1, y));
    if (y1 > y0) for (let x = x1 - 1; x >= x0; x--) out.push(cellAt(x, y1));
    if (x1 > x0) for (let y = y1 - 1; y > y0; y--) out.push(cellAt(x0, y));
    x0++;
    y0++;
    x1--;
    y1--;
  }
  return out;
}

/** Cells of the pond (the tide's whole course). */
export const POND_CELLS = TIDE_ORDER.length;
