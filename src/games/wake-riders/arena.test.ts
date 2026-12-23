import { describe, expect, it } from 'vitest';

import { ARENAS, CELLS, DX, DY, GRID_H, GRID_W, TOUR, arenaById, cellIndex, reedsAt } from './arena.js';
import { CLOSE_EVERY, CLOSE_START, MAX_RIDERS, reedStep, ringsAt } from './module-state.js';

/** Water cells reachable from (x, y) through water. */
function flood(rock: Uint8Array, x: number, y: number): number {
  const seen = new Uint8Array(CELLS);
  const stack = [cellIndex(x, y)];
  seen[stack[0]!] = 1;
  let n = 0;
  while (stack.length > 0) {
    const c = stack.pop()!;
    n++;
    const cx = c % GRID_W;
    const cy = (c - cx) / GRID_W;
    for (let d = 0; d < 4; d++) {
      const nx = cx + DX[d]!;
      const ny = cy + DY[d]!;
      if (nx < 0 || ny < 0 || nx >= GRID_W || ny >= GRID_H) continue;
      const i = cellIndex(nx, ny);
      if (seen[i] !== 0 || rock[i] !== 0) continue;
      seen[i] = 1;
      stack.push(i);
    }
  }
  return n;
}

describe('the ponds', () => {
  it('lists five ponds with unique ids, a tour of four, and stable indexes', () => {
    expect(ARENAS.map((a) => a.id)).toEqual(['open', 'isles', 'narrows', 'stones', 'puddle']);
    expect(ARENAS.map((a) => a.index)).toEqual([0, 1, 2, 3, 4]);
    expect(TOUR).toEqual([0, 1, 2, 3]);
    expect(arenaById('narrows')?.name).toBe('The Narrows');
    expect(arenaById('nope')).toBeUndefined();
  });

  it.each(ARENAS.map((a) => [a.id, a] as const))('%s is built from 2×2 blocks, so it looks the same at every scale', (_id, arena) => {
    for (let cy = 0; cy < GRID_H / 2; cy++) {
      for (let cx = 0; cx < GRID_W / 2; cx++) {
        const v = arena.rock[cellIndex(cx * 2, cy * 2)];
        expect(arena.rock[cellIndex(cx * 2 + 1, cy * 2)]).toBe(v);
        expect(arena.rock[cellIndex(cx * 2, cy * 2 + 1)]).toBe(v);
        expect(arena.rock[cellIndex(cx * 2 + 1, cy * 2 + 1)]).toBe(v);
      }
    }
  });

  it.each(ARENAS.map((a) => [a.id, a] as const))('%s is one body of water with room to ride', (_id, arena) => {
    const first = arena.spawns[0]!;
    expect(flood(arena.rock, first.x, first.y)).toBe(arena.water);
    expect(arena.water).toBeGreaterThan(900);
    // Every water cell lies inside the bounds the reeds close in from.
    const b = arena.bounds;
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        if (arena.rock[cellIndex(x, y)] !== 0) continue;
        expect(x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h).toBe(true);
      }
    }
  });

  it.each(ARENAS.map((a) => [a.id, a] as const))('%s has four starting places on water, apart, each with a clear run ahead', (_id, arena) => {
    expect(arena.spawns).toHaveLength(MAX_RIDERS);
    const seen = new Set<number>();
    for (const spawn of arena.spawns) {
      expect(arena.rock[cellIndex(spawn.x, spawn.y)]).toBe(0);
      // Nobody starts where the first reeds will grow, or closer than six cells to another rider.
      expect(arena.edge[cellIndex(spawn.x, spawn.y)]).toBeGreaterThanOrEqual(2);
      for (const other of arena.spawns) {
        if (other === spawn) continue;
        expect(Math.abs(other.x - spawn.x) + Math.abs(other.y - spawn.y)).toBeGreaterThanOrEqual(6);
      }
      seen.add(cellIndex(spawn.x, spawn.y));
      // Ten cells of water straight ahead: nobody is thrown before they can steer.
      for (let k = 1; k <= 10; k++) {
        const x = spawn.x + DX[spawn.dir]! * k;
        const y = spawn.y + DY[spawn.dir]! * k;
        expect(x >= 0 && y >= 0 && x < GRID_W && y < GRID_H, `${arena.id} spawn ${spawn.x},${spawn.y} step ${k} leaves the grid`).toBe(true);
        expect(arena.rock[cellIndex(x, y)], `${arena.id} spawn ${spawn.x},${spawn.y} step ${k} is rock`).toBe(0);
      }
    }
    expect(seen.size).toBe(MAX_RIDERS);
  });

  it.each(ARENAS.map((a) => [a.id, a] as const))('%s: no two starting runs cross within the first eight cells', (_id, arena) => {
    const early = new Map<number, number>();
    arena.spawns.forEach((spawn, who) => {
      for (let k = 0; k <= 8; k++) {
        const c = cellIndex(spawn.x + DX[spawn.dir]! * k, spawn.y + DY[spawn.dir]! * k);
        expect(early.has(c), `${arena.id}: riders ${early.get(c)} and ${who} meet at step ${k}`).toBe(false);
        early.set(c, who);
      }
    });
  });

  it.each(ARENAS.map((a) => [a.id, a] as const))('%s: the reeds take the whole pond by the last ring, two cells per ring', (_id, arena) => {
    const clock = { closeStart: CLOSE_START };
    let last = arena.water + 1;
    for (let rings = 0; rings <= arena.maxRings; rings++) {
      let open = 0;
      for (let i = 0; i < CELLS; i++) if (arena.rock[i] === 0 && !reedsAt(arena, i, rings)) open++;
      expect(open).toBeLessThan(last);
      last = open;
      if (rings === arena.maxRings) expect(open).toBe(0);
      else expect(open).toBeGreaterThan(0);
    }
    expect(ringsAt(clock, arena, CLOSE_START - 1)).toBe(0);
    expect(ringsAt(clock, arena, CLOSE_START)).toBe(1);
    expect(ringsAt(clock, arena, CLOSE_START + CLOSE_EVERY)).toBe(2);
    expect(ringsAt(clock, arena, 1_000_000)).toBe(arena.maxRings);
    // The step a cell is taken at is the step its ring closes.
    for (const edge of [0, 1, 2, 3, 6, 7]) {
      const at = reedStep(clock, edge);
      expect(ringsAt(clock, arena, at) * 2).toBeGreaterThan(edge);
      expect(ringsAt(clock, arena, at - 1) * 2).toBeLessThanOrEqual(edge);
    }
    // A round always ends well inside what the wake clock (16 bits) can count.
    expect(CLOSE_START + arena.maxRings * CLOSE_EVERY).toBeLessThan(60_000);
  });
});
