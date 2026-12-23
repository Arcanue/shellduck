// The generated city: the same from the same seed, whole, and with everything the story needs.
import { describe, expect, it } from 'vitest';
import { CRUMB_COUNT, generateCity } from './city.js';
import { routeBetween } from './city-graph.js';
import { CITY_W, DISTRICTS, T, TILE, type City } from './city-types.js';
import { GIGS, MISSIONS } from './missions.js';
import { roundOf } from './sim-jobs.js';
import { JOB } from './sim-types.js';

const SEEDS = Array.from({ length: 24 }, (_, i) => i * 7919 + 1);
const kindAt = (c: City, x: number, y: number): number => c.kind[Math.floor(y / TILE) * CITY_W + Math.floor(x / TILE)]!;
const solidAt = (c: City, x: number, y: number): number => c.solid[Math.floor(y / TILE) * CITY_W + Math.floor(x / TILE)]!;

describe('the city', { timeout: 60_000 }, () => {
  it('is a pure function of its seed', () => {
    const a = generateCity(42);
    const b = generateCity(42);
    expect(Buffer.from(a.kind).equals(Buffer.from(b.kind))).toBe(true);
    expect(b.places).toEqual(a.places);
    expect(b.crumbs).toEqual(a.crumbs);
    expect(Buffer.from(generateCity(43).kind).equals(Buffer.from(a.kind))).toBe(false);
  });

  it.each(SEEDS)('seed %i: one street net joins every place, every crossing and every stop', (seed) => {
    const city = generateCity(seed);
    // One net: every crossing is reached from the first.
    const seen = new Set([0]);
    const todo = [0];
    while (todo.length > 0) {
      const n = todo.pop()!;
      for (const e of city.nodes[n]!.edges) {
        const o = city.edges[e]!.a === n ? city.edges[e]!.b : city.edges[e]!.a;
        if (!seen.has(o)) {
          seen.add(o);
          todo.push(o);
        }
      }
    }
    expect(seen.size).toBe(city.nodes.length);
    // All six districts, canals, bridges.
    for (let d = 0; d < DISTRICTS; d++) expect(city.district.includes(d), `district ${d}`).toBe(true);
    expect(city.kind.includes(T.WATER)).toBe(true);
    expect(city.edges.some((e) => e.bridge)).toBe(true);

    const ids = new Set<string>(['bakery', 'hq', 'spa', 'spa-2', 'bandstand', 'windmill', 'lighthouse', 'factory']);
    for (const m of MISSIONS) {
      ids.add(m.at);
      if (m.ride !== undefined) ids.add(m.ride.at);
      for (const s of m.stages) if (s.at !== undefined) ids.add(s.at);
    }
    for (const g of GIGS) ids.add(g.at);
    const home = city.places['bakery']!;
    for (const id of ids) {
      const p = city.places[id];
      expect(p, id).toBeDefined();
      // Where to stop is dry and open; and the way there is a way.
      expect(solidAt(city, p!.x, p!.y), id).toBe(0);
      expect(kindAt(city, p!.x, p!.y), id).not.toBe(T.WATER);
      const way = routeBetween(city, home.x, home.y, p!.x, p!.y);
      expect(Number.isFinite(way.length), id).toBe(true);
      expect(way.points.length, id).toBeGreaterThan(0);
    }
    for (const g of GIGS) {
      const stops = roundOf(city, g.kind, g.id);
      expect(stops.length, g.title).toBeGreaterThanOrEqual(3);
      for (const s of stops) {
        expect(solidAt(city, s.x, s.y), g.title).toBe(0);
        if (g.kind === JOB.RACE) expect([T.ROAD, T.BRIDGE]).toContain(kindAt(city, s.x, s.y));
      }
    }
  });

  it.each(SEEDS)('seed %i: hides fifty Golden Crumbs where a duck can stand', (seed) => {
    const city = generateCity(seed);
    expect(city.crumbs).toHaveLength(CRUMB_COUNT);
    for (const c of city.crumbs) {
      expect(solidAt(city, c.x, c.y)).toBe(0);
      expect(kindAt(city, c.x, c.y)).not.toBe(T.WATER);
    }
    for (const p of city.parked) expect(solidAt(city, p.x, p.y)).toBe(0);
  });
});
