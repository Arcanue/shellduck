// The pond banks: every generated map is playable (500 seeds for each number of ducks), generation
// is a pure function of the seed, and craters, soaking and collapse do exactly what they say.
import { describe, expect, it } from 'vitest';
import { createRng, seedRng } from '../../engine/contracts/index.js';
import { testSeats } from './fixtures.js';
import { initLob } from './module-state.js';
import { duckTarget, solveAims } from './predict.js';
import { AIR, CLAY, CRUMB, DUCK_H, DUCK_HALF_W, MAP_H, MAP_W, SAND, WATER_Y, WET } from './rules.js';
import { SHAPES, bodyFree, carveDisc, collapseStep, generateMap, groundBelow, inDisc, markDirty, soakDisc, solidAt, surfaceY, type DirtyRange } from './terrain.js';

const SEEDS = 500;

describe('bread-lobbers terrain: every generated map is playable', () => {
  for (const seats of [2, 3, 4]) {
    it(`${SEEDS} seeds with ${seats} ducks: each duck has dry ground, room to stand and a duck to throw at`, () => {
      const shapes = new Set<number>();
      let watered = 0;
      for (let seed = 1; seed <= SEEDS; seed++) {
        const map = generateMap(createRng(seedRng(seed * 7919)), seats);
        const at = `seed ${seed * 7919}, ${SHAPES[map.shape]}`;
        shapes.add(map.shape);
        expect(map.spawns, at).toHaveLength(seats);
        expect(map.cells).toHaveLength(MAP_W * MAP_H);
        for (const sp of map.spawns) {
          // Inside the map, with room for a shove on either side.
          expect(sp.x, at).toBeGreaterThanOrEqual(8);
          expect(sp.x, at).toBeLessThanOrEqual(MAP_W - 9);
          // Ground under its feet, and under the whole of its body's width.
          expect(surfaceY(map.cells, sp.x), at).toBe(sp.y);
          for (let dx = -DUCK_HALF_W; dx <= DUCK_HALF_W; dx++) expect(solidAt(map.cells, sp.x + dx, sp.y), `${at}: ground at ${dx}`).toBe(true);
          // Not buried: every cell of its body is open, with open sky above.
          for (let dx = -DUCK_HALF_W; dx <= DUCK_HALF_W; dx++) for (let k = 1; k <= DUCK_H + 3; k++) expect(solidAt(map.cells, sp.x + dx, sp.y - k), `${at}: body ${dx},${k}`).toBe(false);
          expect(bodyFree(map.cells, sp.x, sp.y), at).toBe(true);
          // Not in the water, nor about to be: at least ten rows above the pond.
          expect(sp.y, at).toBeLessThanOrEqual(WATER_Y - 10);
          expect(sp.y, at).toBeGreaterThanOrEqual(16);
        }
        // No two ducks start within reach of one blast.
        const xs = map.spawns.map((s) => s.x).sort((a, b) => a - b);
        for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!, at).toBeGreaterThanOrEqual(26);
        // The bottom row is ground everywhere (nothing falls out of the map), and there is a pond.
        for (let x = 0; x < MAP_W; x++) expect(map.cells[(MAP_H - 1) * MAP_W + x], at).not.toBe(AIR);
        let water = 0;
        for (let x = 0; x < MAP_W; x++) if (map.cells[WATER_Y * MAP_W + x] === AIR) water++;
        if (water > 0) watered++;
        expect(water, at).toBeGreaterThanOrEqual(6);
        expect(water, at).toBeLessThan(MAP_W >> 1);
      }
      expect(shapes.size).toBe(SHAPES.length);
      expect(watered).toBe(SEEDS);
    });
  }

  it('every duck can reach another with a plain throw on its first turn (500 seeds, 2 to 4 ducks)', () => {
    const fan = [80, 70, 60, 50, 40, 30, 20];
    let worst = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const seats = 2 + (seed % 3);
      const st = initLob(seed * 104729, { mode: 'attract', seats: testSeats(seats) });
      for (let seat = 0; seat < seats; seat++) {
        const others = st.ducks.map((_, i) => i).filter((i) => i !== seat);
        const best = solveAims({ ...st, turn: seat }, seat, others.map((i) => duckTarget(st, i)), CRUMB, fan, 5, st.wind)[0];
        expect(best, `seed ${seed * 104729} seat ${seat}`).toBeDefined();
        if (best!.miss > worst) worst = best!.miss;
        // Within a crumb's blast of somebody.
        expect(best!.miss, `seed ${seed * 104729} seat ${seat} on ${SHAPES[st.shape]}`).toBeLessThanOrEqual(9);
      }
    }
    expect(worst).toBeLessThanOrEqual(9);
  });

  it('is a pure function of the seed and the number of ducks', () => {
    const a = generateMap(createRng(seedRng(42)), 3);
    const b = generateMap(createRng(seedRng(42)), 3);
    expect(Buffer.from(a.cells).equals(Buffer.from(b.cells))).toBe(true);
    expect(a.spawns).toEqual(b.spawns);
    const c = generateMap(createRng(seedRng(43)), 3);
    expect(Buffer.from(a.cells).equals(Buffer.from(c.cells))).toBe(false);
    const d = generateMap(createRng(seedRng(42)), 4);
    expect(d.spawns).toHaveLength(4);
  });

  it('seats are dealt to the slots in a seeded order, not always left to right', () => {
    let leftFirst = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const map = generateMap(createRng(seedRng(seed)), 2);
      if (map.spawns[0]!.x < map.spawns[1]!.x) leftFirst++;
    }
    expect(leftFirst).toBeGreaterThan(60);
    expect(leftFirst).toBeLessThan(140);
  });

  it('banks are sand over clay: a coat a few pixels deep, clay beneath', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const map = generateMap(createRng(seedRng(seed)), 2);
      for (let x = 0; x < MAP_W; x += 7) {
        const top = surfaceY(map.cells, x);
        expect(map.cells[top * MAP_W + x]).toBe(SAND);
        let depth = 0;
        while (top + depth < MAP_H && map.cells[(top + depth) * MAP_W + x] === SAND) depth++;
        expect(depth).toBeGreaterThanOrEqual(1);
        expect(depth).toBeLessThanOrEqual(12);
        for (let y = top + depth; y < MAP_H; y++) expect(map.cells[y * MAP_W + x]).toBe(CLAY);
      }
    }
  });
});

describe('bread-lobbers terrain: craters, soaking, collapse', () => {
  const block = (): Uint8Array => {
    const cells = new Uint8Array(MAP_W * MAP_H);
    for (let y = 40; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) cells[y * MAP_W + x] = y < 50 ? SAND : CLAY;
    return cells;
  };

  it.each([
    [0, 1],
    [1, 9],
    [2, 21],
    [5, 97],
    [9, 293],
  ])('a disc of radius %i covers %i cells', (r, n) => {
    let count = 0;
    for (let dy = -r - 2; dy <= r + 2; dy++) for (let dx = -r - 2; dx <= r + 2; dx++) if (inDisc(dx, dy, r)) count++;
    expect(count).toBe(n);
  });

  it('carveDisc opens exactly the disc, counts what it removed and marks the columns dirty', () => {
    const cells = block();
    const dirty: DirtyRange = { x0: 0, x1: -1 };
    const removed = carveDisc(cells, 80, 60, 5, dirty);
    expect(removed).toBe(97);
    for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) expect(cells[(60 + dy) * MAP_W + 80 + dx] === AIR, `${dx},${dy}`).toBe(inDisc(dx, dy, 5));
    expect(dirty).toEqual({ x0: 75, x1: 85 });
    // A crater in thin air removes nothing and dirties nothing.
    const clean: DirtyRange = { x0: 0, x1: -1 };
    expect(carveDisc(cells, 80, 10, 5, clean)).toBe(0);
    expect(clean).toEqual({ x0: 0, x1: -1 });
    // At the edge of the map it is clipped, not wrapped.
    expect(carveDisc(cells, 0, 60, 5, clean)).toBeLessThan(97);
    expect(clean.x0).toBe(0);
    expect(cells[60 * MAP_W + MAP_W - 1]).toBe(CLAY);
  });

  it('markDirty widens a range and clips it to the map', () => {
    const d: DirtyRange = { x0: 0, x1: -1 };
    markDirty(d, 40, 50);
    markDirty(d, 30, 45);
    markDirty(d, 48, 400);
    expect(d).toEqual({ x0: 30, x1: MAP_W - 1 });
  });

  it('soakDisc turns sand soggy and leaves clay and air alone', () => {
    const cells = block();
    const soaked = soakDisc(cells, 80, 45, 6);
    expect(soaked).toBeGreaterThan(40);
    expect(cells[45 * MAP_W + 80]).toBe(WET);
    expect(cells[51 * MAP_W + 80]).toBe(CLAY);
    expect(cells[39 * MAP_W + 80]).toBe(AIR);
    expect(soakDisc(cells, 80, 45, 6)).toBe(0);
  });

  it('collapseStep drops unsupported sand one row a step, column by column, until it rests', () => {
    const cells = new Uint8Array(MAP_W * MAP_H);
    for (let x = 0; x < MAP_W; x++) cells[70 * MAP_W + x] = CLAY;
    // A stack of three sand cells ten rows up, a clay cell and a soggy cell beside it.
    for (const y of [57, 58, 59]) cells[y * MAP_W + 20] = SAND;
    cells[59 * MAP_W + 22] = CLAY;
    cells[59 * MAP_W + 24] = WET;
    let steps = 0;
    while (collapseStep(cells, 18, 26)) steps++;
    expect(steps).toBe(10);
    for (const y of [67, 68, 69]) expect(cells[y * MAP_W + 20]).toBe(SAND);
    expect(cells[59 * MAP_W + 20]).toBe(AIR);
    expect(cells[59 * MAP_W + 22]).toBe(CLAY);
    expect(cells[59 * MAP_W + 24]).toBe(WET);
    // Columns outside the range are not looked at.
    cells[50 * MAP_W + 100] = SAND;
    expect(collapseStep(cells, 18, 26)).toBe(false);
    expect(cells[50 * MAP_W + 100]).toBe(SAND);
  });

  it('collapse keeps every grain: sand is moved, never made or lost', () => {
    const cells = block();
    const count = (): number => cells.reduce((n, c) => n + (c === SAND ? 1 : 0), 0);
    const dirty: DirtyRange = { x0: 0, x1: -1 };
    // A cave under the sand coat.
    carveDisc(cells, 80, 58, 8, dirty);
    const sand = count();
    while (collapseStep(cells, dirty.x0, dirty.x1)) {
      /* settle */
    }
    expect(count()).toBe(sand);
    for (let x = dirty.x0; x <= dirty.x1; x++) for (let y = 0; y < MAP_H - 1; y++) expect(cells[y * MAP_W + x] === SAND && cells[(y + 1) * MAP_W + x] === AIR).toBe(false);
  });

  it('groundBelow, surfaceY, solidAt and bodyFree read the map the way the rules need', () => {
    const cells = block();
    expect(surfaceY(cells, 10)).toBe(40);
    expect(groundBelow(cells, 10, 45)).toBe(45);
    expect(groundBelow(cells, -1, 0)).toBe(MAP_H);
    expect(groundBelow(cells, MAP_W, 0)).toBe(MAP_H);
    expect(solidAt(cells, 10, 40)).toBe(true);
    expect(solidAt(cells, 10, 39)).toBe(false);
    expect(solidAt(cells, -1, 60)).toBe(false);
    expect(solidAt(cells, 10, MAP_H)).toBe(false);
    expect(bodyFree(cells, 10, 40)).toBe(true);
    cells[37 * MAP_W + 10] = CLAY;
    expect(bodyFree(cells, 10, 40)).toBe(false);
    const open = new Uint8Array(MAP_W * MAP_H);
    expect(surfaceY(open, 5)).toBe(MAP_H);
  });
});
