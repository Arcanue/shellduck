/**
 * The ponds of Wake Riders: a fixed 56×32 grid of water cells, the rocks and banks in it, and where
 * the riders start.
 *
 * The grid never follows the window (LAN peers have different windows): the renderer scales it. Rocks
 * and banks are built from 2×2 blocks, so at the smallest scale (one terminal cell = two grid cells
 * stacked) every obstacle fills whole terminal cells and stays readable without colour.
 *
 * Shapes are tested with the fixed-point library's exact circle test, so a pond is the same bits on
 * every machine. All of it is immutable and built once per pond.
 */

import { fixedFromInt, pointInCircle } from '../../engine/fixed/index.js';

/** Grid size in cells. Both even: the coarse grid of 2×2 blocks is 28×16. */
export const GRID_W = 56;
export const GRID_H = 32;
export const CELLS = GRID_W * GRID_H;

/** Headings, clockwise from up. The step, the bots and the renderer share these numbers. */
export const UP = 0;
export const RIGHT = 1;
export const DOWN = 2;
export const LEFT = 3;
export type Heading = 0 | 1 | 2 | 3;

/** Cell offsets per heading (+y is down). */
export const DX: readonly number[] = Object.freeze([0, 1, 0, -1]);
export const DY: readonly number[] = Object.freeze([-1, 0, 1, 0]);

/** Index of cell (x, y); only for cells inside the grid. */
export function cellIndex(x: number, y: number): number {
  return y * GRID_W + x;
}

/** A starting place: the cell a rider sits in during the countdown and the way it faces. */
export interface Spawn {
  readonly x: number;
  readonly y: number;
  readonly dir: Heading;
}

/** One pond. */
export interface Arena {
  /** Position in ARENAS: what states, snapshots and inputs store. */
  readonly index: number;
  /** Option value (`options.pond`). */
  readonly id: string;
  readonly name: string;
  /** One line for the setup card. */
  readonly blurb: string;
  /** 1 where a cell is rock or bank (never water), CELLS long. */
  readonly rock: Uint8Array;
  /** The box around the water, in cells: what the reeds close in from and what previews show. */
  readonly bounds: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  /**
   * For each cell, how many cells it is from the edge of `bounds` (0 on the edge row or column). The
   * reeds have taken a cell when this is below twice the ring count.
   */
  readonly edge: Uint8Array;
  /** Reed rings until no water is left. */
  readonly maxRings: number;
  /** Starting places for riders 0 to 3: each has open water ahead (arena.test.ts). */
  readonly spawns: readonly Spawn[];
  /** Water cells before any reeds. */
  readonly water: number;
}

/** Marks the 2×2 block of coarse cell (cx, cy) as rock. */
function block(rock: Uint8Array, cx: number, cy: number): void {
  if (cx < 0 || cy < 0 || cx >= GRID_W / 2 || cy >= GRID_H / 2) return;
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) rock[cellIndex(cx * 2 + dx, cy * 2 + dy)] = 1;
}

/** Rock for every coarse block whose centre lies within `r` cells of (x, y), in grid cells. */
function island(rock: Uint8Array, x: number, y: number, r: number): void {
  for (let cy = 0; cy < GRID_H / 2; cy++) {
    for (let cx = 0; cx < GRID_W / 2; cx++) {
      if (pointInCircle(fixedFromInt(cx * 2 + 1), fixedFromInt(cy * 2 + 1), fixedFromInt(x), fixedFromInt(y), fixedFromInt(r))) block(rock, cx, cy);
    }
  }
}

/** Rock for the coarse blocks of a rectangle given in coarse cells. */
function slab(rock: Uint8Array, cx: number, cy: number, w: number, h: number): void {
  for (let y = cy; y < cy + h; y++) for (let x = cx; x < cx + w; x++) block(rock, x, y);
}

interface ArenaSpec {
  readonly id: string;
  readonly name: string;
  readonly blurb: string;
  readonly bounds?: Arena['bounds'];
  readonly spawns: readonly Spawn[];
  build(rock: Uint8Array): void;
}

const FULL: Arena['bounds'] = Object.freeze({ x: 0, y: 0, w: GRID_W, h: GRID_H });
/** The small pond: 40×28 cells in the middle of the grid. */
const PUDDLE: Arena['bounds'] = Object.freeze({ x: 8, y: 2, w: 40, h: 28 });

const SPECS: readonly ArenaSpec[] = [
  {
    id: 'open',
    name: 'Open Water',
    blurb: 'Nothing but pond',
    spawns: [
      { x: 9, y: 16, dir: RIGHT },
      { x: 46, y: 15, dir: LEFT },
      { x: 27, y: 4, dir: DOWN },
      { x: 28, y: 27, dir: UP },
    ],
    build: () => undefined,
  },
  {
    id: 'isles',
    name: 'Twin Isles',
    blurb: 'Two islands to circle',
    spawns: [
      { x: 5, y: 26, dir: RIGHT },
      { x: 50, y: 5, dir: LEFT },
      { x: 27, y: 3, dir: DOWN },
      { x: 28, y: 28, dir: UP },
    ],
    build(rock) {
      island(rock, 16, 16, 5);
      island(rock, 40, 16, 5);
    },
  },
  {
    id: 'narrows',
    name: 'The Narrows',
    blurb: 'Two bays, one strait',
    spawns: [
      { x: 5, y: 16, dir: RIGHT },
      { x: 50, y: 15, dir: LEFT },
      { x: 13, y: 4, dir: DOWN },
      { x: 42, y: 27, dir: UP },
    ],
    build(rock) {
      // A spit from each bank with a round head, leaving a strait of twelve cells between the heads.
      slab(rock, 13, 0, 2, 5);
      slab(rock, 13, 11, 2, 5);
      island(rock, 28, 7, 4);
      island(rock, 28, 25, 4);
    },
  },
  {
    id: 'stones',
    name: 'Stepping Stones',
    blurb: 'Rocks all over',
    spawns: [
      { x: 4, y: 20, dir: RIGHT },
      { x: 51, y: 11, dir: LEFT },
      { x: 24, y: 2, dir: DOWN },
      { x: 31, y: 29, dir: UP },
    ],
    build(rock) {
      // Point-symmetric, so both sides of the pond are the same water.
      const stones: readonly (readonly [number, number])[] = [
        [4, 3],
        [10, 3],
        [17, 3],
        [23, 3],
        [7, 7],
        [13, 7],
        [14, 8],
        [20, 8],
        [4, 12],
        [10, 12],
        [17, 12],
        [23, 12],
      ];
      for (const [cx, cy] of stones) block(rock, cx, cy);
    },
  },
  {
    id: 'puddle',
    name: 'Puddle',
    blurb: 'Small and crowded',
    bounds: PUDDLE,
    spawns: [
      { x: 13, y: 16, dir: RIGHT },
      { x: 42, y: 15, dir: LEFT },
      { x: 27, y: 6, dir: DOWN },
      { x: 28, y: 25, dir: UP },
    ],
    build(rock) {
      // Bank everywhere outside the small pond, and its corners rounded off.
      const b = PUDDLE;
      for (let cy = 0; cy < GRID_H / 2; cy++) {
        for (let cx = 0; cx < GRID_W / 2; cx++) {
          const x = cx * 2;
          const y = cy * 2;
          if (x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h) block(rock, cx, cy);
        }
      }
      for (const [cx, cy] of [
        [4, 1],
        [23, 1],
        [4, 14],
        [23, 14],
      ] as const)
        block(rock, cx, cy);
    },
  },
];

function buildArena(spec: ArenaSpec, index: number): Arena {
  const rock = new Uint8Array(CELLS);
  spec.build(rock);
  const bounds = spec.bounds ?? FULL;
  if (bounds === FULL) {
    // A pond, not a tank: the four corners are bank.
    block(rock, 0, 0);
    block(rock, GRID_W / 2 - 1, 0);
    block(rock, 0, GRID_H / 2 - 1);
    block(rock, GRID_W / 2 - 1, GRID_H / 2 - 1);
  }
  const edge = new Uint8Array(CELLS);
  let water = 0;
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const i = cellIndex(x, y);
      const inside = x >= bounds.x && y >= bounds.y && x < bounds.x + bounds.w && y < bounds.y + bounds.h;
      edge[i] = inside ? Math.min(x - bounds.x, bounds.x + bounds.w - 1 - x, y - bounds.y, bounds.y + bounds.h - 1 - y) : 0;
      if (rock[i] === 0) water++;
    }
  }
  return Object.freeze({
    index,
    id: spec.id,
    name: spec.name,
    blurb: spec.blurb,
    rock,
    bounds,
    edge,
    // Two cells a ring from every side: a quarter of the shorter side, rounded up.
    maxRings: (Math.min(bounds.w, bounds.h) + 3) >> 2,
    spawns: Object.freeze(spec.spawns.map((s) => Object.freeze({ ...s }))),
    water,
  });
}

/** Every pond, in menu order. The order is part of the simulation (states store the index). */
export const ARENAS: readonly Arena[] = Object.freeze(SPECS.map(buildArena));

/** The pond with option value `id`, or undefined. */
export function arenaById(id: string): Arena | undefined {
  return ARENAS.find((a) => a.id === id);
}

/** The ponds a tour visits in turn, round after round (the small one is for previews and by choice). */
export const TOUR: readonly number[] = Object.freeze(ARENAS.filter((a) => a.id !== 'puddle').map((a) => a.index));

/** True when the reeds have taken cell `i` of `arena` at `rings` rings. */
export function reedsAt(arena: Arena, i: number, rings: number): boolean {
  return arena.edge[i]! < rings * 2;
}
