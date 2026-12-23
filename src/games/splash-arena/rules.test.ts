// Splash Arena's rules, one table row at a time: the fuse, a burst's reach and what stops it, chains,
// every power-up, the kick, the shield, a soak, the return in Party mode, the round timer, the tide
// and the end of a match. Every case builds its own little pond and steps real ticks.

import { describe, expect, it } from 'vitest';
import { TIDE_ORDER } from './arena.js';
import {
  BLAST_TICKS,
  CHAIN_TICKS,
  CMD_AUTOPILOT,
  CMD_CONFIRM,
  CMD_HELP,
  CMD_PAUSE,
  CMD_SCHEME,
  END_GRACE_TICKS,
  FUSE_TICKS,
  IN_DOWN,
  IN_KICK,
  IN_LEFT,
  IN_RIGHT,
  IN_SEED,
  IN_STOP,
  IN_TAPS,
  IN_UP,
  Item,
  MATCH_ROW_AGAIN,
  MATCH_ROW_SETUP,
  MAX_RANGE,
  MAX_ROUND_SECONDS,
  MAX_SEEDS,
  MIN_ROUND_SECONDS,
  MOVE_TICKS,
  MOVE_TICKS_FAST,
  PAUSE_ROW_HOWTO,
  PAUSE_ROW_RESUME,
  PAUSE_ROW_SCHEME,
  Phase,
  RESPAWN_SAFE_TICKS,
  RESPAWN_TICKS,
  ROUND_CARD_MIN_TICKS,
  ROUND_CARD_TICKS,
  ROUND_TICKS,
  ROW_ARENA,
  ROW_HOWTO,
  ROW_RIVALS,
  ROW_START,
  SHIELD_SAFE_TICKS,
  SHRINK_EVERY,
  START_RANGE,
  START_SEEDS,
  TIE_NONE,
  TIE_ON_REEDS,
  TIE_ON_SOAKS,
  Tile,
  cellAt,
  centreX,
  pickCommand,
  tieBreak,
} from './rules.js';
import { Ach, CHAIN_REACTION, Cue, EV_ACHIEVEMENT, EV_CUE, EV_RESULT, EV_SCORE, initSplash } from './sim.js';
import { eventsOf, openPond, place, plant, playing, seatList, setTile, sketch, startedMatch, tick, wetCells } from './testing.js';

/** Steps until the seed planted with `fuse` has burst (the burst happens in the last of these ticks). */
function untilBurst(state: ReturnType<typeof openPond>, fuse: number): void {
  tick(state, [], fuse);
}

describe('the fuse', () => {
  it('a dropped seed bursts 2.5 seconds (30 ticks) later', () => {
    const state = openPond();
    place(state, 0, 5, 5);
    place(state, 1, 12, 10);
    tick(state, [IN_SEED]);
    expect(state.seeds).toHaveLength(1);
    expect(state.seeds[0]).toMatchObject({ x: 5, y: 5, owner: 0, range: START_RANGE });
    // The duck walks well away.
    tick(state, [IN_RIGHT], 12);
    tick(state, [IN_DOWN], 9);
    expect(state.seeds).toHaveLength(1);
    tick(state, [], FUSE_TICKS - 23);
    expect(state.seeds).toHaveLength(1);
    expect(wetCells(state)).toEqual([]);
    tick(state);
    expect(state.seeds).toHaveLength(0);
    expect(state.wet[cellAt(5, 5)]).toBeGreaterThan(0);
    expect(state.ducks[0]!.alive).toBe(1);
  });

  it('a duck drops no more seeds than it carries, and none on top of another', () => {
    const state = openPond();
    place(state, 0, 5, 5);
    tick(state, [IN_SEED]);
    tick(state, [IN_SEED]);
    expect(state.seeds).toHaveLength(1);
    tick(state, [IN_RIGHT | IN_SEED], MOVE_TICKS);
    expect(state.seeds).toHaveLength(1);
    state.ducks[0]!.cap = 2;
    tick(state, [IN_SEED]);
    expect(state.seeds.map((s) => `${s.x},${s.y}`)).toEqual(['5,5', '6,5']);
    tick(state, [IN_SEED]);
    expect(state.seeds).toHaveLength(2);
    // A seed comes back when it has burst.
    state.ducks[0]!.inv = 60;
    tick(state, [], FUSE_TICKS + BLAST_TICKS);
    expect(state.seeds).toHaveLength(0);
    expect(state.ducks[0]!.alive).toBe(1);
    tick(state, [IN_SEED]);
    expect(state.seeds).toHaveLength(1);
  });
});

describe('a burst', () => {
  it('is a plus of the seed’s range, and stays wet for half a second', () => {
    const state = openPond();
    place(state, 0, 1, 1);
    place(state, 1, 13, 11);
    plant(state, 7, 6, 0, 3, 2);
    untilBurst(state, 3);
    expect(wetCells(state)).toEqual(['5,6', '6,6', '7,4', '7,5', '7,6', '7,7', '7,8', '8,6', '9,6'].sort());
    // Six ticks of soaking: the tick of the burst and five more.
    expect(state.wet[cellAt(7, 6)]).toBe(BLAST_TICKS - 1);
    tick(state, [], BLAST_TICKS - 2);
    expect(wetCells(state)).toHaveLength(9);
    tick(state);
    expect(wetCells(state)).toEqual([]);
  });

  it('a longer range reaches further', () => {
    const state = openPond();
    place(state, 0, 1, 1);
    place(state, 1, 13, 11);
    plant(state, 7, 6, 0, 1, 4);
    untilBurst(state, 1);
    expect(state.wet[cellAt(11, 6)]).toBeGreaterThan(0);
    expect(state.wet[cellAt(3, 6)]).toBeGreaterThan(0);
    expect(state.wet[cellAt(7, 2)]).toBeGreaterThan(0);
    expect(state.wet[cellAt(7, 10)]).toBeGreaterThan(0);
    expect(state.wet[cellAt(12, 6)]).toBe(0);
  });

  it('a stone stops an arm, and the bank is stone', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    setTile(state, 4, 1, Tile.Stone);
    plant(state, 2, 1, 0, 1, 5);
    untilBurst(state, 1);
    expect(wetCells(state)).toEqual(['1,1', '2,1', '2,2', '2,3', '2,4', '2,5', '2,6', '3,1'].sort());
    expect(state.tiles[cellAt(4, 1)]).toBe(Tile.Stone);
  });

  it('a reed stops an arm and bursts, showing what it hid', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    setTile(state, 4, 1, Tile.Reed, Item.Kick);
    setTile(state, 5, 1, Tile.Reed, Item.Range);
    plant(state, 2, 1, 0, 1, 5);
    untilBurst(state, 1);
    expect(state.tiles[cellAt(4, 1)]).toBe(Tile.Floor);
    expect(state.items[cellAt(4, 1)]).toBe(Item.Kick);
    expect(state.hidden[cellAt(4, 1)]).toBe(Item.None);
    // Only the first reed in the way.
    expect(state.tiles[cellAt(5, 1)]).toBe(Tile.Reed);
    expect(state.wet[cellAt(5, 1)]).toBe(0);
  });

  it('two bursts in the same tick both stop at the same reed', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    setTile(state, 5, 3, Tile.Reed, Item.Seeds);
    plant(state, 3, 3, 0, 1, 4);
    plant(state, 5, 5, 0, 1, 4);
    untilBurst(state, 1);
    expect(state.tiles[cellAt(5, 3)]).toBe(Tile.Floor);
    expect(state.items[cellAt(5, 3)]).toBe(Item.Seeds);
    // Neither arm went on past the reed.
    expect(state.wet[cellAt(6, 3)]).toBe(0);
    expect(state.wet[cellAt(5, 2)]).toBe(0);
  });

  it('washes away a power-up lying in the open', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    state.items[cellAt(8, 6)] = Item.Flippers;
    plant(state, 7, 6, 0, 1, 2);
    untilBurst(state, 1);
    expect(state.items[cellAt(8, 6)]).toBe(Item.None);
  });

  it('deep water stops an arm', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    setTile(state, 8, 6, Tile.Deep);
    plant(state, 7, 6, 0, 1, 3);
    untilBurst(state, 1);
    expect(state.wet[cellAt(8, 6)]).toBe(0);
    expect(state.wet[cellAt(9, 6)]).toBe(0);
    expect(state.wet[cellAt(6, 6)]).toBeGreaterThan(0);
  });
});

describe('chains', () => {
  it('a seed touched by a burst bursts two ticks later, and so on down the line', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    plant(state, 3, 3, 0, 2, 2);
    plant(state, 5, 3, 0, 30, 2);
    plant(state, 7, 3, 0, 30, 2);
    plant(state, 9, 3, 0, 30, 2);
    untilBurst(state, 2);
    expect(state.seeds.map((s) => s.fuse)).toEqual([CHAIN_TICKS, 30 - 2, 30 - 2]);
    tick(state, [], CHAIN_TICKS);
    expect(state.seeds.map((s) => s.x)).toEqual([7, 9]);
    expect(state.seeds[0]!.fuse).toBe(CHAIN_TICKS);
    tick(state, [], CHAIN_TICKS);
    expect(state.seeds.map((s) => s.x)).toEqual([9]);
    tick(state, [], CHAIN_TICKS);
    expect(state.seeds).toHaveLength(0);
    expect(state.chainBest).toBe(4);
    // The ripple: the first burst is drying while the last one is fresh.
    expect(state.wet[cellAt(1, 3)]).toBe(0);
    expect(state.wet[cellAt(9, 3)]).toBe(BLAST_TICKS - 1);
  });

  it('an arm goes on past a seed it sets off', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    plant(state, 3, 3, 0, 1, 4);
    plant(state, 5, 3, 1, 30, 1);
    untilBurst(state, 1);
    expect(state.wet[cellAt(7, 3)]).toBeGreaterThan(0);
    expect(state.seeds).toHaveLength(1);
    expect(state.seeds[0]).toMatchObject({ fuse: CHAIN_TICKS, link: 1, root: 0 });
  });

  it('a seed about to burst anyway keeps its own time', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    plant(state, 3, 3, 0, 1, 2);
    plant(state, 4, 3, 0, 2, 2);
    untilBurst(state, 1);
    expect(state.seeds).toHaveLength(1);
    expect(state.seeds[0]!.fuse).toBe(1);
    tick(state);
    expect(state.seeds).toHaveLength(0);
  });

  it('five in a chain is a Chain Reaction for the duck that started it', () => {
    const state = openPond();
    place(state, 0, 1, 11);
    place(state, 1, 13, 11);
    for (let k = 0; k < CHAIN_REACTION; k++) plant(state, 2 + 2 * k, 5, 0, k === 0 ? 1 : 30, 2);
    state.ev.length = 0;
    tick(state, [], 1 + CHAIN_TICKS * (CHAIN_REACTION - 1));
    expect(state.seeds).toHaveLength(0);
    expect(state.chainBest).toBe(CHAIN_REACTION);
    expect(eventsOf(state, EV_ACHIEVEMENT)).toEqual([[Ach.ChainReaction, 0, 0]]);
    const chainCues = eventsOf(state, EV_CUE).filter((e) => e[0] === Cue.Chain);
    expect(chainCues.map((e) => e[2])).toEqual([1, 2, 3, 4]);
  });

  it('a seed dropped into a burst goes off with it', () => {
    const state = openPond();
    place(state, 0, 6, 6);
    place(state, 1, 13, 11);
    state.ducks[0]!.inv = 20;
    plant(state, 4, 6, 1, 1, 3);
    tick(state);
    expect(state.wet[cellAt(6, 6)]).toBeGreaterThan(0);
    tick(state, [IN_SEED]);
    expect(state.seeds).toHaveLength(1);
    expect(state.seeds[0]!.fuse).toBe(CHAIN_TICKS - 1);
  });
});

describe('power-ups', () => {
  function pickUp(item: number): ReturnType<typeof openPond> {
    const state = openPond();
    place(state, 0, 3, 3);
    place(state, 1, 13, 11);
    state.items[cellAt(4, 3)] = item;
    tick(state, [IN_RIGHT], MOVE_TICKS);
    expect(state.items[cellAt(4, 3)]).toBe(Item.None);
    return state;
  }

  it('Long Splash: one more cell of range, up to the limit', () => {
    const state = pickUp(Item.Range);
    expect(state.ducks[0]!.range).toBe(START_RANGE + 1);
    tick(state, [IN_SEED]);
    expect(state.seeds[0]!.range).toBe(START_RANGE + 1);
    state.ducks[0]!.range = MAX_RANGE;
    state.items[cellAt(5, 3)] = Item.Range;
    tick(state, [IN_RIGHT], MOVE_TICKS);
    expect(state.ducks[0]!.range).toBe(MAX_RANGE);
  });

  it('Extra Seed: one more seed at a time, up to the limit', () => {
    const state = pickUp(Item.Seeds);
    expect(state.ducks[0]!.cap).toBe(START_SEEDS + 1);
    state.ducks[0]!.cap = MAX_SEEDS;
    state.items[cellAt(5, 3)] = Item.Seeds;
    tick(state, [IN_RIGHT], MOVE_TICKS);
    expect(state.ducks[0]!.cap).toBe(MAX_SEEDS);
  });

  it('Flippers: a cell takes two ticks, not three', () => {
    const plain = openPond();
    place(plain, 0, 3, 3);
    tick(plain, [IN_RIGHT], 12);
    expect(plain.ducks[0]!.x).toBe(3 + 12 / MOVE_TICKS);
    const fast = pickUp(Item.Flippers);
    expect(fast.ducks[0]!.flippers).toBe(1);
    const from = fast.ducks[0]!.x;
    tick(fast, [IN_RIGHT], 12);
    expect(fast.ducks[0]!.x).toBe(from + 12 / MOVE_TICKS_FAST);
  });

  it('Kick and the Rubber-Duck Shield are carried', () => {
    expect(pickUp(Item.Kick).ducks[0]!.kick).toBe(1);
    expect(pickUp(Item.Shield).ducks[0]!.shield).toBe(1);
  });

  it('a new round starts everyone plain again', () => {
    const state = pickUp(Item.Kick);
    const d = state.ducks[0]!;
    d.range = 5;
    d.cap = 4;
    d.flippers = 1;
    d.shield = 1;
    // Duck 1 walks into a burst; the round ends and the next begins.
    plant(state, 13, 11, 0, 1, 1);
    tick(state, [], 1 + END_GRACE_TICKS + ROUND_CARD_TICKS);
    expect(state.round).toBe(2);
    expect(state.ducks[0]).toMatchObject({ range: START_RANGE, cap: START_SEEDS, flippers: 0, kick: 0, shield: 0, wins: 1 });
  });
});

describe('the kick', () => {
  it('walking into a seed with Kick sends it sliding until something stops it', () => {
    const state = openPond();
    place(state, 0, 3, 5);
    place(state, 1, 13, 11);
    state.ducks[0]!.kick = 1;
    setTile(state, 9, 5, Tile.Stone);
    plant(state, 4, 5, 1, 30, 2);
    tick(state, [IN_RIGHT]);
    // The duck stays; the seed is on its way, a cell a tick.
    expect(state.ducks[0]!.x).toBe(3);
    expect(state.seeds[0]).toMatchObject({ x: 5, dir: 2, slid: 1 });
    tick(state, [], 3);
    expect(state.seeds[0]).toMatchObject({ x: 8, dir: 2 });
    tick(state);
    expect(state.seeds[0]).toMatchObject({ x: 8, dir: 0, slid: 0 });
    // It keeps its fuse while it slides.
    expect(state.seeds[0]!.fuse).toBe(30 - 5);
  });

  it('without Kick a seed is a wall', () => {
    const state = openPond();
    place(state, 0, 3, 5);
    plant(state, 4, 5, 1, 30, 2);
    tick(state, [IN_RIGHT], 4);
    expect(state.ducks[0]!.x).toBe(3);
    expect(state.seeds[0]).toMatchObject({ x: 4, dir: 0 });
  });

  it('the kick key sends the seed ahead, or the one underfoot, the way the duck faces', () => {
    const state = openPond();
    place(state, 0, 3, 5);
    place(state, 1, 13, 11);
    const d = state.ducks[0]!;
    d.kick = 1;
    d.face = 3;
    plant(state, 3, 6, 0, 30, 2);
    tick(state, [IN_KICK]);
    expect(state.seeds[0]).toMatchObject({ x: 3, y: 7, dir: 3 });
    // Underfoot: drop one and kick it away to the right.
    tick(state, [], 8);
    d.cap = 2;
    d.face = 2;
    tick(state, [IN_SEED]);
    tick(state, [IN_KICK]);
    expect(state.seeds[1]).toMatchObject({ x: 4, y: 5, dir: 2 });
  });

  it('a sliding seed stops at a duck and at another seed', () => {
    const state = openPond();
    place(state, 0, 3, 5);
    place(state, 1, 7, 5);
    state.ducks[0]!.kick = 1;
    plant(state, 4, 5, 0, 30, 2);
    tick(state, [IN_RIGHT]);
    tick(state, [], 5);
    expect(state.ducks[0]!.x).toBe(3);
    expect(state.seeds[0]).toMatchObject({ x: 6, dir: 0 });
    plant(state, 4, 5, 0, 30, 2);
    tick(state, [IN_RIGHT]);
    tick(state, [], 3);
    expect(state.seeds[1]).toMatchObject({ x: 5, dir: 0 });
  });

  it('a seed that slides into a burst goes off', () => {
    const state = openPond();
    place(state, 0, 3, 5);
    place(state, 1, 13, 11);
    state.ducks[0]!.kick = 1;
    plant(state, 4, 5, 0, 30, 1);
    plant(state, 8, 5, 1, 1, 2);
    tick(state, [IN_RIGHT]);
    tick(state);
    expect(state.seeds).toHaveLength(1);
    expect(state.seeds[0]).toMatchObject({ x: 6, fuse: CHAIN_TICKS - 1 });
  });
});

describe('a soak', () => {
  it('a duck in a wet cell is out; the seed’s owner is credited', () => {
    const state = openPond({ ducks: 3 });
    place(state, 0, 1, 1);
    place(state, 1, 7, 7);
    place(state, 2, 13, 11);
    plant(state, 7, 6, 0, 1, 2);
    state.ev.length = 0;
    tick(state);
    expect(state.ducks[1]).toMatchObject({ alive: 0, outTick: 0, soakT: 2 });
    expect(state.ducks[0]!.soaks).toBe(1);
    expect(eventsOf(state, EV_CUE).some((e) => e[0] === Cue.Soak)).toBe(true);
    // Two ducks are left: the round goes on.
    expect(state.phase).toBe(Phase.Play);
  });

  it('a duck counts as in the cell it left for the first tick of a move, then in the next', () => {
    const state = openPond();
    place(state, 0, 5, 6);
    place(state, 1, 13, 11);
    tick(state, [IN_RIGHT]);
    expect(centreX(state.ducks[0]!)).toBe(5);
    tick(state, [IN_RIGHT]);
    expect(centreX(state.ducks[0]!)).toBe(6);
    // A burst that reaches (5,6) but not (6,6) misses a duck that is past the half-way point.
    const dodge = openPond();
    place(dodge, 0, 5, 6);
    place(dodge, 1, 13, 11);
    plant(dodge, 3, 6, 1, 2, 2);
    tick(dodge, [IN_RIGHT], 2);
    expect(dodge.wet[cellAt(5, 6)]).toBeGreaterThan(0);
    expect(dodge.ducks[0]!.alive).toBe(1);
    // One tick later and it would have been caught.
    const late = openPond();
    place(late, 0, 5, 6);
    place(late, 1, 13, 11);
    plant(late, 3, 6, 1, 1, 2);
    tick(late, [IN_RIGHT]);
    expect(late.ducks[0]!.alive).toBe(0);
  });

  it('walking into a wet cell soaks too', () => {
    const state = openPond();
    place(state, 0, 9, 6);
    place(state, 1, 13, 11);
    plant(state, 7, 6, 1, 1, 1);
    tick(state);
    expect(state.ducks[0]!.alive).toBe(1);
    tick(state, [IN_LEFT], 2);
    expect(state.ducks[0]!.alive).toBe(0);
  });

  it('soaking yourself credits nobody', () => {
    const state = openPond({ ducks: 3 });
    place(state, 0, 5, 5);
    plant(state, 5, 5, 0, 1, 1);
    tick(state);
    expect(state.ducks[0]!.alive).toBe(0);
    expect(state.ducks.map((d) => d.soaks)).toEqual([0, 0, 0, 0]);
  });

  it('the last dry duck wins the round; two soaked together is a draw', () => {
    const win = openPond();
    place(win, 0, 1, 1);
    place(win, 1, 7, 7);
    plant(win, 7, 6, 0, 1, 2);
    tick(win);
    expect(win.phase).toBe(Phase.Ending);
    tick(win, [], END_GRACE_TICKS);
    expect(win.phase).toBe(Phase.RoundOver);
    expect(win.roundWinner).toBe(0);
    expect(win.ducks[0]!.wins).toBe(1);

    const draw = openPond();
    place(draw, 0, 7, 5);
    place(draw, 1, 7, 7);
    plant(draw, 7, 6, 0, 1, 2);
    tick(draw);
    expect(draw.phase).toBe(Phase.RoundOver);
    expect(draw.roundWinner).toBe(-1);
    expect(draw.ducks.map((d) => d.wins)).toEqual([0, 0, 0, 0]);

    // A winner caught by the same chain a moment later: still a draw.
    const late = openPond();
    place(late, 0, 3, 5);
    place(late, 1, 7, 7);
    plant(late, 7, 6, 0, 1, 2);
    plant(late, 5, 6, 0, 30, 2);
    plant(late, 3, 6, 0, 30, 2);
    tick(late, [], 1 + 2 * CHAIN_TICKS);
    expect(late.phase).toBe(Phase.RoundOver);
    expect(late.roundWinner).toBe(-1);
  });
});

describe('the Rubber-Duck Shield', () => {
  it('takes one burst for its duck, then it is gone', () => {
    const state = openPond();
    place(state, 0, 7, 7);
    place(state, 1, 13, 11);
    state.ducks[0]!.shield = 1;
    plant(state, 7, 6, 1, 1, 2);
    tick(state);
    expect(state.ducks[0]).toMatchObject({ alive: 1, shield: 0, inv: SHIELD_SAFE_TICKS - 1 });
    // It stands in the same burst until it dries, and stays dry.
    tick(state, [], BLAST_TICKS);
    expect(state.ducks[0]!.alive).toBe(1);
    // The next burst soaks it.
    tick(state, [], SHIELD_SAFE_TICKS);
    plant(state, 7, 6, 1, 1, 2);
    tick(state);
    expect(state.ducks[0]!.alive).toBe(0);
  });
});

describe('Party mode', () => {
  it('a soaked duck comes back after three seconds, plain and safe for a moment', () => {
    const state = openPond({ mode: 'party', ducks: 3 });
    place(state, 0, 5, 5);
    place(state, 1, 7, 7);
    place(state, 2, 13, 1);
    const d = state.ducks[1]!;
    d.range = 5;
    d.kick = 1;
    plant(state, 7, 6, 0, 1, 2);
    tick(state);
    expect(d.alive).toBe(0);
    expect(d.respawn).toBe(RESPAWN_TICKS - 1);
    expect(state.ducks[0]!.points).toBe(1);
    expect(state.phase).toBe(Phase.Play);
    tick(state, [], RESPAWN_TICKS - 2);
    expect(d.alive).toBe(0);
    tick(state);
    expect(d).toMatchObject({ alive: 1, x: 13, y: 11, range: START_RANGE, kick: 0, inv: RESPAWN_SAFE_TICKS, respawn: 0 });
    // Safe: a burst right away does not soak it.
    plant(state, 13, 10, 0, 1, 2);
    tick(state);
    expect(d.alive).toBe(1);
  });

  it('soaking yourself costs a point', () => {
    const state = openPond({ mode: 'party' });
    place(state, 0, 5, 5);
    plant(state, 5, 5, 0, 1, 1);
    tick(state);
    expect(state.ducks[0]!.points).toBe(-1);
    expect(state.ducks[1]!.points).toBe(0);
  });

  it('nobody is out for good, so the round runs its two minutes; most points wins', () => {
    const state = openPond({ mode: 'party' });
    place(state, 0, 1, 1);
    place(state, 1, 7, 7);
    plant(state, 7, 6, 0, 1, 2);
    tick(state, [], 40);
    expect(state.phase).toBe(Phase.Play);
    state.tick = ROUND_TICKS - 1;
    tick(state);
    expect(state.phase).toBe(Phase.RoundOver);
    expect(state.roundWinner).toBe(0);
    expect(state.sudden).toBe(0);
  });

  it('a tie on points goes to sudden death between the leaders, with no coming back', () => {
    const state = openPond({ mode: 'party', ducks: 3 });
    place(state, 0, 6, 6);
    place(state, 1, 7, 6);
    place(state, 2, 8, 6);
    state.ducks[0]!.points = 2;
    state.ducks[1]!.points = 2;
    state.ducks[2]!.points = 1;
    state.tick = ROUND_TICKS - 1;
    tick(state);
    expect(state.sudden).toBe(1);
    expect(state.phase).toBe(Phase.Play);
    expect(state.ducks.map((d) => d.alive)).toEqual([1, 1, 0, 0]);
    plant(state, 7, 5, 0, 1, 1);
    tick(state);
    expect(state.ducks[1]).toMatchObject({ alive: 0, respawn: 0 });
    tick(state, [], END_GRACE_TICKS);
    expect(state.roundWinner).toBe(0);
  });
});

describe('the round timer and the tide', () => {
  it('after two minutes the tide comes in', () => {
    const state = openPond();
    place(state, 0, 6, 6);
    place(state, 1, 8, 6);
    state.tick = ROUND_TICKS - 2;
    tick(state);
    expect(state.sudden).toBe(0);
    state.ev.length = 0;
    tick(state);
    expect(state.sudden).toBe(1);
    expect(eventsOf(state, EV_CUE).some((e) => e[0] === Cue.Tide)).toBe(true);
  });

  it('one cell goes under every quarter of a second, in a spiral from the corner', () => {
    const state = openPond();
    place(state, 0, 6, 6);
    place(state, 1, 8, 6);
    state.tick = ROUND_TICKS - 1;
    tick(state);
    tick(state, [], SHRINK_EVERY - 1);
    expect(state.tideN).toBe(0);
    tick(state);
    expect(state.tideN).toBe(1);
    expect(state.tiles[cellAt(1, 1)]).toBe(Tile.Deep);
    tick(state, [], SHRINK_EVERY * 12);
    expect(state.tideN).toBe(13);
    for (let x = 1; x <= 13; x++) expect(state.tiles[cellAt(x, 1)]).toBe(Tile.Deep);
    expect(state.tiles[cellAt(13, 2)]).toBe(Tile.Floor);
    tick(state, [], SHRINK_EVERY);
    expect(state.tiles[cellAt(13, 2)]).toBe(Tile.Deep);
    // The order covers every cell of the pond once, ending in the middle row.
    expect(new Set(TIDE_ORDER).size).toBe(13 * 11);
    expect(TIDE_ORDER.slice(-3)).toEqual([cellAt(6, 6), cellAt(7, 6), cellAt(8, 6)]);
  });

  it('the tide takes stones, reeds, power-ups, seeds and ducks alike', () => {
    const state = openPond({ ducks: 3 });
    place(state, 0, 2, 1);
    place(state, 1, 7, 6);
    place(state, 2, 8, 6);
    setTile(state, 1, 1, Tile.Reed, Item.Kick);
    setTile(state, 3, 1, Tile.Stone);
    state.items[cellAt(4, 1)] = Item.Range;
    plant(state, 5, 1, 1, 60, 2);
    state.tick = ROUND_TICKS - 1;
    tick(state);
    tick(state, [], SHRINK_EVERY * 5);
    for (let x = 1; x <= 5; x++) expect(state.tiles[cellAt(x, 1)]).toBe(Tile.Deep);
    expect(state.hidden[cellAt(1, 1)]).toBe(Item.None);
    expect(state.items[cellAt(4, 1)]).toBe(Item.None);
    expect(state.seeds).toHaveLength(0);
    expect(state.ducks[0]!.alive).toBe(0);
    expect(state.ducks.map((d) => d.soaks)).toEqual([0, 0, 0, 0]);
  });

  it('a duck cannot walk into deep water, and the duck that stays dry longest wins', () => {
    const state = openPond();
    place(state, 0, 2, 2);
    place(state, 1, 7, 6);
    state.tick = ROUND_TICKS - 1;
    tick(state);
    tick(state, [], SHRINK_EVERY * 2);
    expect(state.tiles[cellAt(2, 1)]).toBe(Tile.Deep);
    tick(state, [IN_UP], 4);
    expect(state.ducks[0]).toMatchObject({ x: 2, y: 2, alive: 1 });
    // Neither moves: the spiral reaches (2,2) long before the middle.
    for (let k = 0; k < 13 * 11 * SHRINK_EVERY && state.phase !== Phase.RoundOver; k++) tick(state);
    expect(state.phase).toBe(Phase.RoundOver);
    expect(state.roundWinner).toBe(1);
  });
});

describe('when the tide takes the last ducks together', () => {
  /** Three ducks: duck 2 goes under early, ducks 0 and 1 stand on one cell until the tide takes it. */
  function together(setup: (state: ReturnType<typeof openPond>) => void): ReturnType<typeof openPond> {
    const state = openPond({ ducks: 3 });
    place(state, 2, 1, 1);
    place(state, 0, 7, 6);
    place(state, 1, 7, 6);
    setup(state);
    state.tick = ROUND_TICKS - 1;
    for (let k = 0; k < (13 * 11 + 2) * SHRINK_EVERY && state.phase === Phase.Play; k++) tick(state);
    expect(state.sudden).toBe(1);
    expect(state.ducks[0]!.outTick).toBe(state.ducks[1]!.outTick);
    expect(state.ducks[2]!.outTick).toBeLessThan(state.ducks[0]!.outTick);
    return state;
  }

  it('the round goes to the one that soaked more rivals in it', () => {
    const state = together((st) => {
      st.ducks[1]!.points = 1;
      st.ducks[0]!.reeds = 9;
    });
    expect(state.phase).toBe(Phase.RoundOver);
    expect(state.roundWinner).toBe(1);
    expect(tieBreak(state)).toBe(TIE_ON_SOAKS);
    expect(state.ducks[1]!.wins).toBe(1);
  });

  it('level on soaks, to the one whose seeds cleared more reeds', () => {
    const state = together((st) => {
      st.ducks[0]!.reeds = 4;
      st.ducks[1]!.reeds = 3;
    });
    expect(state.roundWinner).toBe(0);
    expect(tieBreak(state)).toBe(TIE_ON_REEDS);
    // A duck that went under earlier never wins it, whatever it had done.
    const late = together((st) => {
      st.ducks[2]!.points = 5;
      st.ducks[2]!.reeds = 50;
      st.ducks[1]!.reeds = 1;
    });
    expect(late.roundWinner).toBe(1);
  });

  it('level on both, the round is a draw and is played again', () => {
    const state = together((st) => {
      st.ducks[0]!.reeds = 2;
      st.ducks[1]!.reeds = 2;
    });
    expect(state.roundWinner).toBe(-1);
    expect(tieBreak(state)).toBe(TIE_NONE);
    expect(state.ducks.map((d) => d.wins)).toEqual([0, 0, 0, 0]);
  });

  it('a duck that simply outlasts the others needs no tie-break, and neither does a round the tide never reached', () => {
    const state = openPond();
    place(state, 0, 2, 2);
    place(state, 1, 7, 6);
    state.ducks[0]!.points = 3;
    state.tick = ROUND_TICKS - 1;
    for (let k = 0; k < 13 * 11 * SHRINK_EVERY && state.phase !== Phase.RoundOver; k++) tick(state);
    expect(state.roundWinner).toBe(1);
    expect(tieBreak(state)).toBe(TIE_NONE);
    // Two ducks soaked by one burst, no tide: a draw, as ever.
    const plain = openPond();
    place(plain, 0, 5, 5);
    place(plain, 1, 6, 5);
    plain.ducks[0]!.reeds = 7;
    plant(plain, 5, 5, 0, 1, 2);
    tick(plain, [], 1 + END_GRACE_TICKS + 1);
    expect(plain.phase).toBe(Phase.RoundOver);
    expect(plain.roundWinner).toBe(-1);
  });

  it('reeds are counted for the duck whose seed cleared them, round by round', () => {
    const state = openPond({ bestOf: 5 });
    place(state, 0, 1, 1);
    place(state, 1, 11, 11);
    setTile(state, 4, 6, Tile.Reed);
    setTile(state, 8, 6, Tile.Reed);
    setTile(state, 6, 4, Tile.Reed);
    plant(state, 6, 6, 1, 1, 2);
    tick(state);
    expect(state.ducks.map((d) => d.reeds)).toEqual([0, 3, 0, 0]);
    // A new round starts everyone at none.
    place(state, 0, 6, 9);
    plant(state, 6, 9, 1, 1, 1);
    tick(state, [], 1 + END_GRACE_TICKS + 1);
    expect(state.phase).toBe(Phase.RoundOver);
    tick(state, [], ROUND_CARD_TICKS);
    expect(state.round).toBe(2);
    expect(state.ducks.map((d) => d.reeds)).toEqual([0, 0, 0, 0]);
  });
});

describe('the match', () => {
  /** Duck `winner` wins the round that is in play. */
  function winRound(state: ReturnType<typeof playing>, winner: number): void {
    const loser = 1 - winner;
    const d = state.ducks[loser]!;
    state.tiles[cellAt(d.x, d.y)] = Tile.Floor;
    plant(state, d.x, d.y, winner, 1, 1);
    state.ducks[winner]!.inv = 30;
    tick(state, [], 1 + END_GRACE_TICKS);
  }

  it('best of three: the first duck to two rounds wins', () => {
    const state = playing({ bestOf: 3 });
    winRound(state, 0);
    expect(state.phase).toBe(Phase.RoundOver);
    expect(eventsOf(state, EV_SCORE)).toEqual([[0, 1, 0]]);
    tick(state, [], ROUND_CARD_TICKS);
    expect(state.phase).toBe(Phase.Countdown);
    expect(state.round).toBe(2);
    tick(state, [], 30);
    winRound(state, 1);
    tick(state, [], ROUND_CARD_TICKS + 30);
    expect(state.round).toBe(3);
    state.ev.length = 0;
    winRound(state, 1);
    expect(state.phase).toBe(Phase.MatchOver);
    expect(state.matchWinner).toBe(1);
    expect(state.ducks.map((d) => d.wins)).toEqual([1, 2, 0, 0]);
    const result = eventsOf(state, EV_RESULT);
    expect(result).toHaveLength(1);
    expect(result[0]![0]).toBe(1);
    expect(result[0]![1]).toBe(1 | (2 << 4));
  });

  it('best of one ends after a round; best of five needs three', () => {
    const one = playing({ bestOf: 1 });
    winRound(one, 0);
    expect(one.phase).toBe(Phase.MatchOver);
    const five = playing({ bestOf: 5 });
    for (let r = 0; r < 3; r++) {
      expect(five.phase).toBe(Phase.Play);
      winRound(five, 0);
      if (r < 2) tick(five, [], ROUND_CARD_TICKS + 30);
    }
    expect(five.phase).toBe(Phase.MatchOver);
    expect(five.ducks[0]!.wins).toBe(3);
    expect(eventsOf(five, EV_ACHIEVEMENT).some((e) => e[0] === Ach.CleanSweep)).toBe(true);
  });

  it('a drawn round counts for nobody and is played again', () => {
    const state = playing({ bestOf: 1 });
    const a = state.ducks[0]!;
    const b = state.ducks[1]!;
    plant(state, a.x, a.y, 0, 1, 1);
    plant(state, b.x, b.y, 0, 1, 1);
    tick(state);
    expect(state.phase).toBe(Phase.RoundOver);
    expect(state.roundWinner).toBe(-1);
    tick(state, [], ROUND_CARD_TICKS);
    expect(state.phase).toBe(Phase.Countdown);
    expect(state.round).toBe(2);
  });

  it('the seed key skips the round card once it has been up a moment', () => {
    const state = playing();
    winRound(state, 0);
    tick(state, [IN_SEED]);
    expect(state.phase).toBe(Phase.RoundOver);
    tick(state, [], 12);
    tick(state, [IN_SEED]);
    expect(state.phase).toBe(Phase.Countdown);
  });
});

describe('controls', () => {
  it('hold: one cell per tap, and on while the key is held', () => {
    const state = openPond();
    place(state, 0, 3, 3);
    tick(state, [IN_RIGHT]);
    tick(state, [], 8);
    expect(state.ducks[0]!.x).toBe(4);
    tick(state, [IN_RIGHT], 7);
    tick(state, [], 4);
    expect(state.ducks[0]!.x).toBe(7);
  });

  it('hold: a tap during a move is taken at the next cell', () => {
    const state = openPond();
    place(state, 0, 3, 3);
    tick(state, [IN_RIGHT]);
    tick(state, [IN_DOWN]);
    tick(state, [], 6);
    expect(state.ducks[0]).toMatchObject({ x: 4, y: 4 });
  });

  it('latch (no key-release events): a tap sets the duck going until something stops it', () => {
    const state = openPond();
    place(state, 0, 3, 3);
    setTile(state, 8, 3, Tile.Stone);
    tick(state, [IN_RIGHT | IN_TAPS]);
    tick(state, [IN_TAPS], 20);
    expect(state.ducks[0]).toMatchObject({ x: 7, y: 3, heading: 0, latch: 1 });
  });

  it('latch: a turn waits for its opening, and Stop stops', () => {
    const state = openPond();
    place(state, 0, 3, 3);
    for (let x = 3; x <= 5; x++) setTile(state, x, 4, Tile.Stone);
    tick(state, [IN_RIGHT | IN_TAPS]);
    tick(state, [IN_DOWN | IN_TAPS]);
    tick(state, [IN_TAPS], 3 * MOVE_TICKS + 2 * MOVE_TICKS - 2);
    expect(state.ducks[0]).toMatchObject({ x: 6, y: 5, heading: 3 });
    tick(state, [IN_STOP | IN_TAPS]);
    tick(state, [IN_TAPS], 6);
    expect(state.ducks[0]).toMatchObject({ x: 6, y: 5, heading: 0 });
  });

  it('T swaps the scheme for that duck', () => {
    const state = openPond();
    place(state, 0, 3, 3);
    tick(state, [CMD_SCHEME]);
    tick(state, [IN_RIGHT]);
    tick(state, [], 11);
    expect(state.ducks[0]).toMatchObject({ x: 7, latch: 1 });
    tick(state, [CMD_SCHEME]);
    tick(state, [], 6);
    const x = state.ducks[0]!.x;
    tick(state, [], 6);
    expect(state.ducks[0]!.x).toBe(x);
  });

  it('a command says nothing about the pad: a latched duck swims on through a pause, and stays latched', () => {
    const state = openPond();
    place(state, 0, 2, 3);
    tick(state, [IN_RIGHT | IN_TAPS]);
    tick(state, [IN_TAPS], 2);
    expect(state.ducks[0]).toMatchObject({ latch: 1, heading: 2 });
    tick(state, [CMD_PAUSE]);
    // The card names the scheme the pad is on, in the very tick it opens.
    expect(state.ducks[0]).toMatchObject({ latch: 1, heading: 2 });
    tick(state, [IN_TAPS], 5);
    const x = state.ducks[0]!.x;
    tick(state, [CMD_PAUSE]);
    tick(state, [IN_TAPS], 6);
    expect(state.ducks[0]!.latch).toBe(1);
    expect(state.ducks[0]!.x).toBeGreaterThan(x);
    // The same for a pad that holds: a command tick does not turn it into a latching one.
    const hold = openPond();
    place(hold, 0, 2, 3);
    tick(hold, [IN_RIGHT], 2);
    tick(hold, [CMD_HELP]);
    expect(hold.ducks[0]!.latch).toBe(0);
  });

  it('pause holds everything still', () => {
    const state = openPond();
    place(state, 0, 3, 3);
    plant(state, 9, 9, 1, 10, 1);
    tick(state, [CMD_PAUSE]);
    expect(state.paused).toBe(1);
    const before = sketch(state);
    tick(state, [IN_RIGHT], 20);
    expect(sketch(state)).toBe(before);
    expect(state.seeds[0]!.fuse).toBe(10);
    // The tick that resumes already plays.
    tick(state, [CMD_PAUSE]);
    expect(state.paused).toBe(0);
    expect(state.seeds[0]!.fuse).toBe(9);
    tick(state, [], 3);
    expect(state.seeds[0]!.fuse).toBe(6);
  });

  it('the countdown holds the ducks for 2.5 seconds', () => {
    const state = startedMatch();
    expect(state.phase).toBe(Phase.Countdown);
    const x = state.ducks[0]!.x;
    tick(state, [IN_RIGHT | IN_SEED], 29);
    expect(state.phase).toBe(Phase.Countdown);
    expect(state.ducks[0]!.x).toBe(x);
    expect(state.seeds).toHaveLength(0);
    tick(state, [IN_RIGHT]);
    expect(state.phase).toBe(Phase.Play);
    tick(state, [IN_RIGHT]);
    expect(state.ducks[0]!.x).toBe(x + 1);
  });
});

describe('when only bots are left', () => {
  const AUTO = CMD_AUTOPILOT;

  it('Classic: every player soaked and two bots still dry, the tide does not wait for the clock', () => {
    const state = openPond({ ducks: 3, level: 'hard' });
    place(state, 0, 1, 1);
    place(state, 1, 11, 1);
    place(state, 2, 11, 11);
    plant(state, 1, 1, 0, 1, 1);
    tick(state, [0, AUTO, AUTO], 1);
    expect(state.ducks[0]!.alive).toBe(0);
    expect(state.sudden).toBe(1);
    expect(state.tick).toBeLessThan(ROUND_TICKS);
    // The round still ends with a winner, long before the two-minute mark.
    for (let k = 0; k < 143 * SHRINK_EVERY + 60 && state.phase === Phase.Play; k++) tick(state, [0, AUTO, AUTO], 1);
    expect(state.phase).not.toBe(Phase.Play);
    expect(state.tick).toBeLessThan(ROUND_TICKS);
  });

  it('with one bot left the round is simply over; with a player still dry the clock is kept', () => {
    const over = openPond({ ducks: 2 });
    place(over, 0, 1, 1);
    place(over, 1, 11, 11);
    plant(over, 1, 1, 0, 1, 1);
    tick(over, [0, AUTO], 1);
    expect(over.sudden).toBe(0);
    tick(over, [0, AUTO], END_GRACE_TICKS + 1);
    expect(over.roundWinner).toBe(1);

    const kept = openPond({ ducks: 4 });
    place(kept, 0, 1, 1);
    place(kept, 1, 11, 1);
    place(kept, 2, 11, 11);
    place(kept, 3, 1, 11);
    // Seat 1 is a second player (a pad at rest); it stays dry, so nothing is hurried.
    plant(kept, 1, 1, 0, 1, 1);
    tick(kept, [0, 0, AUTO, AUTO], 1);
    expect(kept.ducks[0]!.alive).toBe(0);
    expect(kept.sudden).toBe(0);
  });

  it('a match of bots only (the picker preview) keeps the clock, and so does Party mode', () => {
    const bots = openPond({ ducks: 3 });
    place(bots, 0, 1, 1);
    place(bots, 1, 11, 1);
    place(bots, 2, 11, 11);
    tick(bots, [AUTO, AUTO, AUTO], 20);
    expect(bots.played).toBe(0);
    expect(bots.sudden).toBe(0);

    const party = openPond({ ducks: 3, mode: 'party' });
    place(party, 0, 1, 1);
    place(party, 1, 11, 1);
    place(party, 2, 11, 11);
    plant(party, 1, 1, 0, 1, 1);
    tick(party, [0, AUTO, AUTO], 1);
    expect(party.ducks[0]!.alive).toBe(0);
    expect(party.sudden).toBe(0);
  });
});

describe('options and the cards', () => {
  it('the options a host passes are kept in range; nonsense falls back to the defaults', () => {
    const seats = seatList(2);
    const plain = initSplash(1, { seats });
    expect(plain).toMatchObject({ ducksN: 2, level: 1, mode: 0, rounds: 1, arenaPick: 0, clock: ROUND_TICKS, phase: Phase.Setup });
    const set = initSplash(1, { seats, options: { rivals: 3, level: 'hard', mode: 'party', bestOf: 5, arena: 4, roundSeconds: 45 } });
    expect(set).toMatchObject({ ducksN: 4, level: 2, mode: 1, rounds: 2, arenaPick: 4, clock: 45 * 12 });
    const odd = initSplash(1, { seats, options: { rivals: 9, level: 'expert', mode: 'chaos', bestOf: 4, arena: -3, roundSeconds: 5 } });
    expect(odd).toMatchObject({ ducksN: 4, level: 1, mode: 0, rounds: 1, arenaPick: 0, clock: MIN_ROUND_SECONDS * 12 });
    expect(initSplash(1, { seats, options: { roundSeconds: 9999 } }).clock).toBe(MAX_ROUND_SECONDS * 12);
    expect(initSplash(1, { seats, options: { roundSeconds: 'soon', rivals: 1.5 } })).toMatchObject({ clock: ROUND_TICKS, ducksN: 2 });
    // Four seats are four ducks whatever the option says; more than four are cut to four.
    expect(initSplash(1, { seats: seatList(4), options: { rivals: 1 } }).ducksN).toBe(4);
    expect(initSplash(1, { seats: [...seatList(4), ...seatList(3)] }).ducksN).toBe(4);
    // The preview: four hard bots, straight into a match.
    expect(initSplash(1, { mode: 'attract', seats: [] })).toMatchObject({ attract: 1, ducksN: 4, level: 2, phase: Phase.Countdown });
  });

  it('the setup card: up and down move, left and right change a row, and the pond behind follows', () => {
    const state = initSplash(8, { seats: seatList(2) });
    expect(state.menuRow).toBe(ROW_START);
    const press = (byte: number): void => {
      tick(state, [byte], 1);
      tick(state, [0], 1);
    };
    press(IN_UP);
    expect(state.menuRow).toBe(ROW_ARENA);
    press(IN_RIGHT);
    expect(state.arenaPick).toBe(1);
    expect(state.layout).toBe(0);
    press(IN_RIGHT);
    expect(state.layout).toBe(1);
    press(IN_LEFT);
    press(IN_LEFT);
    expect(state.arenaPick).toBe(0);
    press(IN_LEFT);
    expect(state.arenaPick).toBe(5);
    for (let k = 0; k < 4; k++) press(IN_UP);
    expect(state.menuRow).toBe(ROW_RIVALS);
    press(IN_RIGHT);
    press(IN_RIGHT);
    expect(state.ducksN).toBe(4);
    press(IN_RIGHT);
    expect(state.ducksN).toBe(2);
    press(IN_UP);
    expect(state.menuRow).toBe(ROW_HOWTO);
    // A held key is one press, not one a tick.
    tick(state, [IN_UP], 5);
    expect(state.menuRow).toBe(ROW_START);
    tick(state, [0], 1);
    // Nothing plays behind the card.
    expect(state.tick).toBe(0);
    expect(state.seeds).toHaveLength(0);
    press(IN_SEED);
    expect(state.phase).toBe(Phase.Countdown);
    expect(state.matchNo).toBe(1);
  });

  it('the pause card: Resume, How to play, and the control scheme of the duck that asked', () => {
    const state = openPond();
    tick(state, [CMD_PAUSE], 1);
    expect(state.menuRow).toBe(PAUSE_ROW_RESUME);
    tick(state, [pickCommand(PAUSE_ROW_SCHEME, 0)], 1);
    expect(state.ducks[0]!.flip).toBe(1);
    expect(state.ducks[1]!.flip).toBe(0);
    tick(state, [pickCommand(PAUSE_ROW_HOWTO, 0)], 1);
    expect(state.help).toBe(1);
    tick(state, [CMD_CONFIRM], 1);
    expect(state.help).toBe(0);
    expect(state.paused).toBe(1);
    tick(state, [pickCommand(PAUSE_ROW_RESUME, 1)], 1);
    expect(state.paused).toBe(0);
    // ? during play pauses and opens the how-to; closing it leaves the pause card.
    tick(state, [CMD_HELP], 1);
    expect(state).toMatchObject({ paused: 1, help: 1 });
    tick(state, [CMD_HELP], 1);
    expect(state).toMatchObject({ paused: 1, help: 0 });
  });

  it('the match card: play again keeps the settings, back to setup shows the card', () => {
    const state = openPond({ bestOf: 1, ducks: 3, mode: 'classic' });
    place(state, 0, 1, 1);
    place(state, 1, 11, 11);
    place(state, 2, 11, 1);
    plant(state, 11, 11, 0, 1, 1);
    plant(state, 11, 1, 0, 1, 1);
    tick(state, [], 1 + END_GRACE_TICKS + 1);
    expect(state.phase).toBe(Phase.MatchOver);
    expect(state.matchWinner).toBe(0);
    // The card takes nothing in its first second (a press meant for the round), then every press.
    tick(state, [IN_DOWN], 1);
    tick(state, [CMD_CONFIRM], 1);
    expect(state).toMatchObject({ phase: Phase.MatchOver, menuRow: MATCH_ROW_AGAIN });
    tick(state, [0], ROUND_CARD_MIN_TICKS);
    tick(state, [IN_DOWN], 1);
    expect(state.menuRow).toBe(MATCH_ROW_SETUP);
    tick(state, [CMD_CONFIRM], 1);
    expect(state.phase).toBe(Phase.Setup);
    expect(state).toMatchObject({ ducksN: 3, rounds: 0 });
    tick(state, [CMD_CONFIRM], 1);
    expect(state.phase).toBe(Phase.Countdown);
    expect(state.matchNo).toBe(2);
    expect(state.ducks.map((d) => d.wins)).toEqual([0, 0, 0, 0]);
  });
});
