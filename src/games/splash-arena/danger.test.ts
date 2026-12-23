// The danger map against the real simulation: the forecast must name exactly the cells that are wet
// at each tick when nobody touches anything, and the search over it must agree with trying every
// way a duck could walk in the real thing. The bots and the bot tests both stand on these two.

import { describe, expect, it } from 'vitest';
import { HORIZON, NEVER, canStayDry, createPlan, createTimeline, dryFrom, forecast, plan, shortSight, wetAt } from './danger.js';
import {
  BLAST_TICKS,
  CELLS,
  FUSE_TICKS,
  IN_DOWN,
  IN_LEFT,
  IN_RIGHT,
  IN_UP,
  Mode,
  Phase,
  ROUND_TICKS,
  Tile,
  cellAt,
  type SplashState,
} from './rules.js';
import { initSplash, stepSplash } from './sim.js';
import { restoreSplash, snapshotSplash } from './snapshot.js';
import { openPond, place, plant, setTile, sketch, tick } from './testing.js';

function clone(state: SplashState): SplashState {
  return restoreSplash(snapshotSplash(state));
}

/**
 * States from the middle of bot matches: several moments from each of `matches` matches with
 * different seeds, layouts, duck counts and levels. With `sudden`, moments after the tide came in.
 */
function midGameStates(matches: number, sudden: boolean): SplashState[] {
  const out: SplashState[] = [];
  for (let k = 0; k < matches; k++) {
    const state = initSplash(7000 + k, {
      mode: 'vs-ai',
      seats: [],
      options: { quickStart: true, rivals: 1 + (k % 3), bestOf: 1, arena: k % 6, level: k % 2 === 0 ? 'hard' : 'normal' },
    });
    const live = (): boolean => state.phase === Phase.Countdown || state.phase === Phase.Play;
    const playTo = (tickNo: number): void => {
      while (live() && state.tick < tickNo) {
        stepSplash(state, []);
        state.ev.length = 0;
      }
    };
    if (sudden) {
      // Play a while, bring the two-minute mark forward, and let the tide run.
      playTo(100 + ((k * 53) % 200));
      if (!live()) continue;
      state.tick = ROUND_TICKS - 1;
    }
    for (let n = 0; n < 6; n++) {
      playTo(state.tick + 24 + ((k * 7 + n * 13) % 40));
      if (state.phase !== Phase.Play) break;
      if (state.seeds.some((s) => s.dir !== 0)) continue;
      if (!sudden && state.seeds.length === 0) continue;
      out.push(clone(state));
    }
  }
  return out;
}

let midGame: SplashState[] | undefined;
/** The moments most tests share (made once). */
function moments(): SplashState[] {
  midGame ??= midGameStates(36, false);
  return midGame;
}

/** Steps the real pond with every pad at rest and nobody able to be soaked by a burst. */
function stepUntouched(state: SplashState): void {
  for (const d of state.ducks) d.inv = 200;
  tick(state);
  state.ev.length = 0;
}

describe('the forecast', () => {
  it('marks a lone seed: the tick it bursts in and the five after, in a plus', () => {
    const state = openPond();
    place(state, 0, 1, 1);
    place(state, 1, 13, 11);
    setTile(state, 9, 6, Tile.Stone);
    plant(state, 7, 6, 0, 10, 3);
    const tl = createTimeline();
    forecast(state, tl);
    const c = cellAt(7, 6);
    expect(wetAt(tl, c, 8)).toBe(false);
    for (let t = 9; t < 9 + BLAST_TICKS; t++) expect(wetAt(tl, c, t)).toBe(true);
    expect(wetAt(tl, c, 9 + BLAST_TICKS)).toBe(false);
    expect(wetAt(tl, cellAt(4, 6), 9)).toBe(true);
    expect(wetAt(tl, cellAt(3, 6), 9)).toBe(false);
    expect(wetAt(tl, cellAt(8, 6), 9)).toBe(true);
    expect(wetAt(tl, cellAt(10, 6), 9)).toBe(false);
    expect(dryFrom(tl, c, 9 + BLAST_TICKS)).toBe(true);
    expect(dryFrom(tl, c, 0)).toBe(false);
    // The seed's cell cannot be walked into until the tick after it bursts.
    expect(tl.openAt[c]).toBe(10);
    expect(tl.openAt[cellAt(9, 6)]).toBe(NEVER);
    expect(tl.openAt[cellAt(6, 6)]).toBe(0);
  });

  it('counts what an extra seed would do: reeds burst, seeds set off', () => {
    const state = openPond();
    place(state, 0, 5, 5);
    place(state, 1, 13, 11);
    setTile(state, 6, 5, Tile.Reed);
    setTile(state, 5, 3, Tile.Reed);
    setTile(state, 5, 8, Tile.Reed);
    plant(state, 4, 5, 1, 20, 1);
    const tl = createTimeline();
    forecast(state, tl, { x: 5, y: 5, range: 2 });
    expect(tl.reeds).toBe(2);
    expect(tl.chained).toBe(1);
    // The other seed bursts at tick 19 and sets the extra one off two ticks later.
    expect(wetAt(tl, cellAt(5, 4), 20)).toBe(false);
    expect(wetAt(tl, cellAt(5, 4), 21)).toBe(true);
    expect(tl.openAt[cellAt(6, 5)]).toBe(22);
  });

  it('a short-sighted duck forgets what is further off', () => {
    const state = openPond();
    plant(state, 7, 6, 0, 20, 2);
    const tl = createTimeline();
    forecast(state, tl);
    shortSight(tl, 12);
    expect(dryFrom(tl, cellAt(7, 6), 0)).toBe(true);
    forecast(state, tl);
    shortSight(tl, 22);
    expect(wetAt(tl, cellAt(7, 6), 19)).toBe(true);
    expect(wetAt(tl, cellAt(7, 6), 21)).toBe(true);
    expect(wetAt(tl, cellAt(7, 6), 22)).toBe(false);
    for (const t of [0, 1, 31, 32, 33, 40, 63]) {
      forecast(state, tl);
      for (let c = 0; c < CELLS; c++) {
        tl.lo[c] = 0xffffffff;
        tl.hi[c] = 0xffffffff;
      }
      shortSight(tl, t);
      for (let k = 0; k < HORIZON; k++) expect(wetAt(tl, 20, k)).toBe(k < t);
    }
  });

  it('matches the real pond tick for tick: 100 and more moments from bot matches', () => {
    const states = moments();
    expect(states.length).toBeGreaterThanOrEqual(100);
    const tl = createTimeline();
    let wetTicks = 0;
    for (const start of states) {
      // Party mode's two-minute mark is not the tide: stay clear of it.
      if (start.mode === Mode.Party && start.tick > ROUND_TICKS - HORIZON) continue;
      forecast(start, tl);
      const state = clone(start);
      for (let t = 0; t < 48; t++) {
        const before = clone(state);
        stepUntouched(state);
        if (state.phase !== Phase.Play && state.phase !== Phase.Ending) break;
        for (let c = 0; c < CELLS; c++) {
          const deep = state.tiles[c] === Tile.Deep;
          const wet = deep || before.wet[c]! > 0 || state.wet[c] === BLAST_TICKS - 1;
          if (wet) wetTicks++;
          if (wetAt(tl, c, t) !== wet) {
            throw new Error(`tick ${t}, cell ${c % 15},${Math.floor(c / 15)}: forecast ${wetAt(tl, c, t)}, pond ${wet}\n${sketch(start)}`);
          }
          // What a duck may walk into at the start of the tick.
          if (before.tiles[c] !== Tile.Deep && tl.openAt[c] !== NEVER) {
            const open = before.tiles[c] === Tile.Floor && !before.seeds.some((s) => cellAt(s.x, s.y) === c);
            if (tl.openAt[c]! <= t !== open) {
              throw new Error(`tick ${t}, cell ${c % 15},${Math.floor(c / 15)}: openAt ${tl.openAt[c]}, pond open ${open}\n${sketch(start)}`);
            }
          }
        }
      }
    }
    expect(wetTicks).toBeGreaterThan(5000);
  });

  it('matches the real pond once the tide is in', () => {
    const states = midGameStates(8, true);
    expect(states.length).toBeGreaterThanOrEqual(15);
    const tl = createTimeline();
    for (const start of states) {
      forecast(start, tl);
      const state = clone(start);
      for (let t = 0; t < 40; t++) {
        const before = clone(state);
        stepUntouched(state);
        if (state.phase !== Phase.Play && state.phase !== Phase.Ending) break;
        for (let c = 0; c < CELLS; c++) {
          const wet = state.tiles[c] === Tile.Deep || before.wet[c]! > 0 || state.wet[c] === BLAST_TICKS - 1;
          if (wetAt(tl, c, t) !== wet) {
            throw new Error(`tick ${t}, cell ${c % 15},${Math.floor(c / 15)}: forecast ${wetAt(tl, c, t)}, pond ${wet}\n${sketch(start)}`);
          }
        }
      }
    }
  });

  it('sees the tide coming in the last seconds of a Classic round', () => {
    const state = openPond();
    place(state, 0, 7, 6);
    place(state, 1, 8, 6);
    state.tick = ROUND_TICKS - 10;
    const tl = createTimeline();
    forecast(state, tl);
    const real = clone(state);
    for (let t = 0; t < 60; t++) {
      tick(real);
      for (let c = 0; c < CELLS; c++) expect(wetAt(tl, c, t)).toBe(real.tiles[c] === Tile.Deep);
    }
  });
});

/**
 * Every way duck `i` could walk for `ticks` ticks in the real simulation, the others standing still:
 * true when at least one leaves it dry at the end.
 */
function bruteStaysDry(start: SplashState, i: number, ticks: number): boolean {
  const seen = new Set<string>();
  const pads = [0, IN_UP, IN_RIGHT, IN_DOWN, IN_LEFT];
  const walk = (state: SplashState, left: number): boolean => {
    const d = state.ducks[i]!;
    if (d.alive === 0) return false;
    if (left === 0) return true;
    const key = `${left}:${d.x},${d.y},${d.fx},${d.fy},${d.moveT}`;
    if (seen.has(key)) return false;
    seen.add(key);
    // Between cells the pad changes nothing.
    const choices = d.moveT > 0 ? [0] : pads;
    for (const pad of choices) {
      const next = clone(state);
      for (let k = 0; k < next.ducksN; k++) if (k !== i) next.ducks[k]!.inv = 200;
      const inputs = [];
      for (let k = 0; k < next.ducksN; k++) inputs.push({ player: k, input: k === i ? pad : 0 });
      stepSplash(next, inputs);
      next.ev.length = 0;
      // Holding a pad keeps the duck walking; here every tick chooses afresh.
      next.ducks[i]!.mask = 0;
      next.ducks[i]!.want = 0;
      next.ducks[i]!.queued = 0;
      if (walk(next, left - 1)) return true;
    }
    return false;
  };
  const first = clone(start);
  // The search does not count on a power-up picked up on the way (Flippers, a shield): take them out.
  first.items.fill(0);
  first.hidden.fill(0);
  first.ducks[i]!.mask = 0;
  first.ducks[i]!.want = 0;
  first.ducks[i]!.queued = 0;
  first.ducks[i]!.shield = 0;
  first.ducks[i]!.inv = 0;
  return walk(first, ticks);
}

describe('the search', () => {
  it('finds the way round a corner, and knows a dead end', () => {
    const state = openPond();
    place(state, 1, 13, 11);
    // A corridor along the top row, with one side pocket at (4,2).
    for (let x = 1; x <= 13; x++) setTile(state, x, 2, Tile.Stone);
    setTile(state, 4, 2, Tile.Floor);
    setTile(state, 4, 3, Tile.Stone);
    setTile(state, 7, 1, Tile.Stone);
    place(state, 0, 2, 1);
    plant(state, 1, 1, 1, 14, 8);
    const tl = createTimeline();
    const p = createPlan();
    forecast(state, tl);
    plan(state, 0, tl, p);
    // Only the pocket is out of the burst's line; the rest of the corridor is dry again afterwards.
    expect(p.nearest).toBe(cellAt(4, 2));
    // Back up out of the pocket once the burst (ticks 13 to 18) has dried, and one cell along.
    expect(p.safeAt[cellAt(3, 1)]).toBe(24);
    expect(p.safeAt[cellAt(4, 2)]).toBe(9);
    expect(p.step[cellAt(4, 2)]).toBe(2);
    expect(canStayDry(state, 0)).toBe(true);
    // A fuse of 8 is just enough: the burst comes in tick 7, when the duck's middle is in the pocket.
    state.seeds[0]!.fuse = 8;
    expect(canStayDry(state, 0)).toBe(true);
    // One tick less and it is caught in the corridor.
    state.seeds[0]!.fuse = 7;
    expect(canStayDry(state, 0)).toBe(false);
    forecast(state, tl);
    plan(state, 0, tl, p);
    expect(p.count).toBe(0);
    expect(p.lastTick).toBe(6);
    // Flippers get there in time.
    state.ducks[0]!.flippers = 1;
    expect(canStayDry(state, 0)).toBe(true);
  });

  it('waits for a burst to dry before crossing it', () => {
    const state = openPond();
    place(state, 1, 13, 11);
    for (let x = 1; x <= 13; x++) setTile(state, x, 2, Tile.Stone);
    place(state, 0, 2, 1);
    // The duck's cell is about to be wet from a seed further along; the only dry cells are behind it.
    plant(state, 5, 1, 1, 4, 2);
    plant(state, 1, 1, 1, 30, 1);
    const tl = createTimeline();
    const p = createPlan();
    forecast(state, tl);
    plan(state, 0, tl, p);
    // (2,1) is caught between the two; it must cross (3,1)…(7,1) after the first burst has dried.
    expect(wetAt(tl, cellAt(3, 1), 3)).toBe(true);
    expect(p.count).toBeGreaterThan(0);
    const far = cellAt(8, 1);
    expect(p.safeAt[far]).toBeGreaterThanOrEqual(3 + BLAST_TICKS);
    expect(p.safeAt[far]).toBeLessThan(FUSE_TICKS);
  });

  it('a duck between cells is carried on before it can choose', () => {
    const state = openPond();
    place(state, 0, 5, 5);
    place(state, 1, 13, 11);
    tick(state, [IN_RIGHT]);
    plant(state, 6, 3, 1, 1, 2);
    const tl = createTimeline();
    const p = createPlan();
    forecast(state, tl);
    plan(state, 0, tl, p);
    expect(p.caught).toBe(1);
    expect(canStayDry(state, 0)).toBe(false);
  });

  it('agrees with trying every walk in the real pond: 100 and more moments from bot matches', () => {
    const states = moments();
    let checked = 0;
    let doomed = 0;
    for (const state of states) {
      if (state.tick > ROUND_TICKS - 2 * HORIZON) continue;
      for (let i = 0; i < state.ducksN; i++) {
        const d = state.ducks[i]!;
        if (d.alive === 0 || checked >= 110) continue;
        const probe = clone(state);
        probe.ducks[i]!.shield = 0;
        probe.ducks[i]!.inv = 0;
        const model = canStayDry(probe, i);
        const real = bruteStaysDry(probe, i, 44);
        if (model !== real) throw new Error(`duck ${i + 1}: search says ${model}, the pond says ${real}\n${sketch(state)}`);
        checked++;
        if (!real) doomed++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(100);
    // Bots keep themselves out of trouble, so add moments made to be tight: a long seed under each
    // duck, wherever it stands; every other one with half the fuse gone.
    let tight = 0;
    for (const state of states.slice(0, 40)) {
      for (let i = 0; i < state.ducksN; i++) {
        const d = state.ducks[i]!;
        if (d.alive === 0 || d.moveT > 0 || state.seeds.some((s) => s.x === d.x && s.y === d.y)) continue;
        const probe = clone(state);
        probe.ducks[i]!.shield = 0;
        probe.ducks[i]!.inv = 0;
        const fresh = tight % 2 === 0;
        const withSeed = canStayDry(probe, i, { x: d.x, y: d.y, range: 8 });
        plant(probe, d.x, d.y, i, fresh ? FUSE_TICKS : 7, 8);
        const model = canStayDry(probe, i);
        // "What if I dropped one" is the same question as asking once it lies there.
        if (fresh) expect(model).toBe(withSeed);
        const real = bruteStaysDry(probe, i, 44);
        if (model !== real) throw new Error(`duck ${i + 1} with a seed under it: search says ${model}, the pond says ${real}\n${sketch(probe)}`);
        tight++;
        if (!real) doomed++;
      }
    }
    expect(tight).toBeGreaterThanOrEqual(40);
    expect(doomed).toBeGreaterThan(5);
  });
});
