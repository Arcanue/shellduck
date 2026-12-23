// Every pond the generator makes is fair (the same from all four corners) and playable (each duck
// can drop its first seed and get out of its way; nothing is walled off for good), over 500 seeds of
// every layout.

import { describe, expect, it } from 'vitest';
import { SPAWN_X, SPAWN_Y, generateArena, inPond, inSpawnZone, stoneAt } from './arena.js';
import { canStayDry, createTimeline, forecast } from './danger.js';
import { GRID_H, GRID_W, ITEM_KINDS, Item, LAYOUTS, LAYOUT_NAMES, MAX_DUCKS, Phase, START_RANGE, Tile, cellAt, type SplashState } from './rules.js';
import { initSplash } from './sim.js';
import { place, sketch } from './testing.js';

const SEEDS = 500;

function pond(seed: number, layout: number): SplashState {
  const state = initSplash(seed, { mode: 'vs-ai', seats: [], options: { quickStart: true, rivals: 3, arena: layout + 1 } });
  if (state.phase !== Phase.Countdown || state.layout !== layout) throw new Error('the match did not start on the layout asked for');
  return state;
}

/** The three open cells of duck `i`'s corner: the corner, and its neighbour along each bank. */
function zone(i: number): [number, number][] {
  const x = SPAWN_X[i]!;
  const y = SPAWN_Y[i]!;
  return [
    [x, y],
    [x === 1 ? 2 : GRID_W - 3, y],
    [x, y === 1 ? 2 : GRID_H - 3],
  ];
}

describe('the ponds', () => {
  it('there are five layouts, each with its own stones', () => {
    expect(LAYOUTS).toBe(5);
    expect(new Set(LAYOUT_NAMES).size).toBe(5);
    const maps = new Set<string>();
    for (let layout = 0; layout < LAYOUTS; layout++) {
      let map = '';
      for (let y = 1; y < GRID_H - 1; y++) for (let x = 1; x < GRID_W - 1; x++) map += stoneAt(layout, x, y) ? '#' : '.';
      maps.add(map);
      // Stones leave most of the pond open.
      const stones = [...map].filter((ch) => ch === '#').length;
      expect(stones).toBeGreaterThanOrEqual(8);
      expect(stones).toBeLessThanOrEqual(36);
    }
    expect(maps.size).toBe(5);
  });

  it('the four start corners are apart and open', () => {
    const corners = new Set<number>();
    for (let i = 0; i < MAX_DUCKS; i++) {
      corners.add(cellAt(SPAWN_X[i]!, SPAWN_Y[i]!));
      for (const [x, y] of zone(i)) expect(inSpawnZone(x, y)).toBe(true);
    }
    expect(corners.size).toBe(4);
    // Two ducks start in opposite corners.
    expect([SPAWN_X[0], SPAWN_Y[0], SPAWN_X[1], SPAWN_Y[1]]).toEqual([1, 1, GRID_W - 2, GRID_H - 2]);
  });

  it(`fair: ${SEEDS} seeds of every layout are the same from all four corners`, () => {
    for (let layout = 0; layout < LAYOUTS; layout++) {
      for (let seed = 0; seed < SEEDS; seed++) {
        const state = pond(seed * 7919 + layout, layout);
        for (let y = 1; y <= 6; y++) {
          for (let x = 1; x <= 7; x++) {
            const c = cellAt(x, y);
            for (const m of [cellAt(GRID_W - 1 - x, y), cellAt(x, GRID_H - 1 - y), cellAt(GRID_W - 1 - x, GRID_H - 1 - y)]) {
              if (state.tiles[m] !== state.tiles[c] || state.hidden[m] !== state.hidden[c]) {
                throw new Error(`layout ${layout} seed ${seed}: cell ${x},${y} differs from its mirror image\n${sketch(state)}`);
              }
            }
          }
        }
      }
    }
  });

  it(`playable: ${SEEDS} seeds of every layout give every duck room to drop a seed and get out of its way`, () => {
    const tl = createTimeline();
    let reedsInReach = 0;
    let ponds = 0;
    for (let layout = 0; layout < LAYOUTS; layout++) {
      for (let seed = 0; seed < SEEDS; seed++) {
        const state = pond(seed * 7919 + layout, layout);
        ponds++;
        let reedsHere = 0;
        for (let i = 0; i < MAX_DUCKS; i++) {
          const cells = zone(i);
          let room = false;
          for (const [x, y] of cells) {
            // The corner cells are open water with nothing on them.
            const c = cellAt(x, y);
            if (state.tiles[c] !== Tile.Floor || state.items[c] !== Item.None) {
              throw new Error(`layout ${layout} seed ${seed}: start cell ${x},${y} is not open\n${sketch(state)}`);
            }
            place(state, i, x, y);
            const seedHere = { x, y, range: START_RANGE };
            if (canStayDry(state, i, seedHere)) {
              room = true;
              forecast(state, tl, seedHere);
              if (i === 0) reedsHere += tl.reeds;
            }
          }
          place(state, i, SPAWN_X[i]!, SPAWN_Y[i]!);
          if (!room) throw new Error(`layout ${layout} seed ${seed}: duck ${i + 1} has nowhere to drop a seed and stay dry\n${sketch(state)}`);
          // Dropping it in the very corner would be the end of it: the corner is a place to hide, not to start.
        }
        if (reedsHere > 0) reedsInReach++;
      }
    }
    // Most ponds put a reed within reach of the first seed; where not, the way on is already open.
    expect(reedsInReach).toBeGreaterThan(ponds * 0.6);
  });

  it(`playable: nothing is walled off by stones, and there is plenty to burst and to find`, () => {
    for (let layout = 0; layout < LAYOUTS; layout++) {
      const kinds = new Array<number>(ITEM_KINDS + 1).fill(0);
      for (let seed = 0; seed < SEEDS; seed++) {
        const state = pond(seed * 7919 + layout, layout);
        // Flood from duck 1's corner through everything that is not stone.
        const seen = new Uint8Array(GRID_W * GRID_H);
        const queue = [cellAt(SPAWN_X[0]!, SPAWN_Y[0]!)];
        seen[queue[0]!] = 1;
        let open = 0;
        while (queue.length > 0) {
          const c = queue.pop()!;
          open++;
          for (const step of [-GRID_W, 1, GRID_W, -1]) {
            const to = c + step;
            if (seen[to] === 1 || state.tiles[to] === Tile.Stone) continue;
            seen[to] = 1;
            queue.push(to);
          }
        }
        let cells = 0;
        let reeds = 0;
        let items = 0;
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            const c = cellAt(x, y);
            const tile = state.tiles[c]!;
            const bad = (what: string): never => {
              throw new Error(`layout ${layout} seed ${seed}: cell ${x},${y} ${what}\n${sketch(state)}`);
            };
            if (!inPond(x, y)) {
              if (tile !== Tile.Stone) bad('is a gap in the bank');
              continue;
            }
            if (tile !== Tile.Stone) cells++;
            if (tile === Tile.Reed) reeds++;
            // Power-ups hide under reeds only, and nothing lies in the open at the start.
            if (state.items[c] !== Item.None) bad('has a power-up in the open');
            if (state.hidden[c] !== Item.None) {
              if (tile !== Tile.Reed) bad('hides a power-up without a reed');
              items++;
              kinds[state.hidden[c]!]!++;
            }
            if (stoneAt(layout, x, y) !== (tile === Tile.Stone)) bad('does not follow the layout');
          }
        }
        if (open !== cells) throw new Error(`layout ${layout} seed ${seed}: ${cells - open} cells are walled off\n${sketch(state)}`);
        if (reeds < 36 || reeds > 124) throw new Error(`layout ${layout} seed ${seed}: ${reeds} reeds\n${sketch(state)}`);
        if (items < 4) throw new Error(`layout ${layout} seed ${seed}: only ${items} power-ups\n${sketch(state)}`);
      }
      // Every kind of power-up turns up in every layout.
      for (let k = 1; k <= ITEM_KINDS; k++) expect(kinds[k]).toBeGreaterThan(SEEDS);
    }
  });

  it('the same seed gives the same pond, another seed another', () => {
    const a = pond(42, 0);
    const b = pond(42, 0);
    const c = pond(43, 0);
    expect(sketch(a)).toBe(sketch(b));
    expect([...a.hidden]).toEqual([...b.hidden]);
    expect(sketch(a)).not.toBe(sketch(c));
    // "Random" picks a layout from the seed, and the pond changes from round to round.
    const layouts = new Set<number>();
    for (let seed = 0; seed < 60; seed++) layouts.add(initSplash(seed, { mode: 'vs-ai', seats: [], options: { quickStart: true } }).layout);
    expect(layouts.size).toBe(LAYOUTS);
  });

  it('generateArena clears what the last round left', () => {
    const state = pond(5, 2);
    state.wet.fill(3);
    state.items.fill(2);
    generateArena(state, 2);
    expect(state.wet.every((v) => v === 0)).toBe(true);
    expect(state.items.every((v) => v === 0)).toBe(true);
  });
});
