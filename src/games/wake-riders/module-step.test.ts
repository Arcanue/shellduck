import { describe, expect, it } from 'vitest';

import type { GameResultEvent } from '../../engine/contracts/index.js';
import { ARENAS, DOWN, GRID_W, LEFT, RIGHT, UP, cellIndex } from './arena.js';
import {
  END_AGAIN,
  END_SETUP,
  IN_BOOST,
  IN_CLICK,
  IN_DOWN,
  IN_GO,
  IN_HOLD,
  IN_LEFT,
  IN_PAUSE,
  IN_REL,
  IN_RIGHT,
  IN_STEER_LEFT,
  IN_STEER_RIGHT,
  IN_UP,
  SETUP_POND,
  SETUP_RIVALS,
  SETUP_SKILL,
  SETUP_START,
  SETUP_TARGET,
  SETUP_TOUR,
  withEndCommand,
  withSetupCommand,
} from './module-input.js';
import {
  BOOST_BURST,
  CAUSE_BANK,
  CAUSE_REEDS,
  CAUSE_RIDER,
  CAUSE_WAKE,
  CLOSE_EVERY,
  CLOSE_START,
  CLOSE_WARN,
  COUNTDOWN,
  FAST_FORWARD,
  FUEL_MAX,
  FUEL_MIN,
  FUEL_REFILL_EVERY,
  MATCH_END_DELAY,
  CARD_MOVES,
  MATCH_END_LOCK,
  PHASE_COUNTDOWN,
  PHASE_MATCH_END,
  PHASE_RACE,
  PHASE_ROUND_END,
  PHASE_SETUP,
  POND_TOUR,
  ROUND_END_STEPS,
  ROUND_SKIP_AFTER,
  ROW_POND,
  ROW_RIVALS,
  ROW_SKILL,
  ROW_START,
  ROW_TARGET,
  STEPS_PER_CELL,
  WAKE_LIFE,
  WAKE_XP,
  aliveCount,
  initWake,
  raceSpeed,
  wakeIdle,
  wakeLeft,
  wakeXp,
  type WakeState,
  WIPEOUT_CUE_DELAY,
} from './module-state.js';
import { stepWake } from './module-step.js';
import { cuesOf, place, raceOf, run, seatsOf, sink, tap, tick, wakeOpts, wall, type Seen } from './testing.js';

/** Parks rider `i` far from everything, riding a long clear row. */
function park(s: WakeState, i: number, row: number): void {
  place(s, i, 4, row, RIGHT);
}

describe('riding', () => {
  it('crosses a cell every five steps and leaves a wake in the cell it left', () => {
    const s = raceOf(2);
    place(s, 0, 10, 10, RIGHT);
    park(s, 1, 25);
    tick(s);
    expect(s.r[0]!.x).toBe(11);
    expect(s.owner[cellIndex(10, 10)]).toBe(1);
    run(s, STEPS_PER_CELL - 1);
    expect(s.r[0]!.x).toBe(11);
    tick(s);
    expect(s.r[0]!.x).toBe(12);
    run(s, STEPS_PER_CELL * 10);
    expect(s.r[0]!.x).toBe(22);
    expect(s.r[0]!.cells).toBe(12);
    for (let x = 10; x < 22; x++) expect(s.owner[cellIndex(x, 10)]).toBe(1);
    expect(s.owner[cellIndex(22, 10)]).toBe(0);
  });

  it('a wake stays solid for WAKE_LIFE steps, then is open water again', () => {
    const s = raceOf(2);
    place(s, 0, 10, 10, RIGHT);
    park(s, 1, 25);
    tick(s);
    const c = cellIndex(10, 10);
    expect(wakeLeft(s, c)).toBe(WAKE_LIFE);
    run(s, 100);
    expect(wakeLeft(s, c)).toBe(WAKE_LIFE - 100);
    // Turn both riders around the pond so nobody hits anything while the clock runs.
    place(s, 0, 4, 6, RIGHT);
    place(s, 1, 4, 27, RIGHT);
    run(s, 150);
    place(s, 0, 4, 8, RIGHT);
    place(s, 1, 4, 29, RIGHT);
    run(s, WAKE_LIFE - 251);
    expect(s.phase).toBe(PHASE_RACE);
    expect(wakeLeft(s, c)).toBe(1);
    tick(s);
    expect(wakeLeft(s, c)).toBe(0);
  });

  it('turns at the next cell, queues a second turn for the cell after, and ignores a turn straight back', () => {
    const s = raceOf(2);
    place(s, 0, 10, 10, RIGHT);
    park(s, 1, 25);
    tick(s); // now entering (11, 10)
    tick(s, [IN_UP]);
    tick(s, [IN_LEFT]); // second turn: applies one cell later
    tick(s, [IN_DOWN]); // the queue is full: dropped
    expect(s.r[0]!.qn).toBe(2);
    run(s, 2);
    expect([s.r[0]!.x, s.r[0]!.y, s.r[0]!.dir]).toEqual([11, 9, UP]);
    run(s, STEPS_PER_CELL);
    expect([s.r[0]!.x, s.r[0]!.y, s.r[0]!.dir]).toEqual([10, 9, LEFT]);
    expect(s.r[0]!.qn).toBe(0);
    // Straight back (right, while heading left) and the heading itself are no turns.
    tick(s, [IN_RIGHT]);
    tick(s, [IN_LEFT]);
    expect(s.r[0]!.qn).toBe(0);
    run(s, STEPS_PER_CELL);
    expect(s.r[0]!.dir).toBe(LEFT);
    expect(s.r[0]!.alive).toBe(true);
  });

  it('relative steering turns once per press, from the way the rider will be heading', () => {
    const s = raceOf(2);
    place(s, 0, 20, 16, RIGHT);
    park(s, 1, 25);
    tick(s);
    const left = IN_REL | IN_STEER_LEFT;
    const right = IN_REL | IN_STEER_RIGHT;
    // Held for a whole cell: one turn, not a spin.
    run(s, STEPS_PER_CELL, () => left);
    expect(s.r[0]!.dir).toBe(UP);
    expect(s.r[0]!.qn).toBe(0);
    run(s, STEPS_PER_CELL, () => left);
    expect(s.r[0]!.dir).toBe(UP);
    // Release, then two quick presses: left of up is left, left of left is down, taken cell by cell.
    tick(s, [IN_REL]);
    tick(s, [left]);
    tick(s, [IN_REL]);
    tick(s, [left]);
    expect(s.r[0]!.qn).toBe(2);
    run(s, STEPS_PER_CELL * 2, () => IN_REL);
    expect(s.r[0]!.dir).toBe(DOWN);
    tick(s, [right]);
    run(s, STEPS_PER_CELL, () => IN_REL);
    expect(s.r[0]!.dir).toBe(LEFT);
    // The state remembers that the seat steers relatively (the help line says so).
    expect(s.r[0]!.prev & IN_REL).toBe(IN_REL);
    tick(s, [0]);
    expect(s.r[0]!.prev).toBe(0);
  });

  it('a steer key held through the countdown does not turn at GO', () => {
    const s = initWake(3, wakeOpts(seatsOf(2), { setup: false, riders: 2, pond: 'open' }));
    const held = IN_REL | IN_STEER_LEFT;
    run(s, COUNTDOWN, () => held);
    expect(s.phase).toBe(PHASE_RACE);
    const dir = s.r[0]!.dir;
    run(s, STEPS_PER_CELL * 2, () => held);
    expect(s.r[0]!.dir).toBe(dir);
  });
});

describe('boost', () => {
  it('a tap is a short burst that rides half again as fast and drains the tank', () => {
    const s = raceOf(2);
    place(s, 0, 4, 10, RIGHT);
    place(s, 1, 4, 25, RIGHT);
    const seen: Seen = [];
    tick(s, [IN_BOOST], seen);
    expect(cuesOf(seen)).toContain('wake-riders/boost');
    expect(s.r[0]!.boosting).toBe(true);
    run(s, BOOST_BURST - 1);
    expect(s.r[0]!.fuel).toBe(FUEL_MAX - BOOST_BURST);
    expect(s.r[0]!.boosting).toBe(true);
    // Thirty steps: six cells at cruising speed, nine with the boost.
    expect(s.r[1]!.x - 4).toBe(6);
    expect(s.r[0]!.x - 4).toBe(9);
    tick(s);
    expect(s.r[0]!.boosting).toBe(false);
  });

  it('holding burns the tank dry, which then has to refill to FUEL_MIN before it works again', () => {
    const s = raceOf(2);
    place(s, 0, 4, 10, RIGHT);
    place(s, 1, 4, 25, RIGHT);
    run(s, FUEL_MAX, () => IN_REL | IN_HOLD);
    expect(s.r[0]!.fuel).toBe(0);
    expect(s.r[0]!.spent).toBe(true);
    // Turn around before the bank; a dry tank does nothing however hard it is held.
    place(s, 0, 4, 12, RIGHT);
    place(s, 1, 4, 27, RIGHT);
    run(s, 6, () => IN_REL | IN_HOLD);
    expect(s.r[0]!.boosting).toBe(false);
    expect(s.r[0]!.fuel).toBe(2);
    tick(s, [IN_BOOST]);
    expect(s.r[0]!.burst).toBe(0);
    run(s, FUEL_MIN * FUEL_REFILL_EVERY - 7);
    expect(s.r[0]!.fuel).toBe(FUEL_MIN);
    expect(s.r[0]!.spent).toBe(false);
    tick(s, [IN_BOOST]);
    expect(s.r[0]!.boosting).toBe(true);
  });

  it('the tank refills one step of boost every FUEL_REFILL_EVERY steps and never past full', () => {
    const s = raceOf(2);
    place(s, 0, 4, 10, RIGHT);
    place(s, 1, 4, 25, RIGHT);
    run(s, 12, () => IN_REL | IN_HOLD);
    expect(s.r[0]!.fuel).toBe(FUEL_MAX - 12);
    run(s, 12 * FUEL_REFILL_EVERY);
    expect(s.r[0]!.fuel).toBe(FUEL_MAX);
    run(s, 30);
    expect(s.r[0]!.fuel).toBe(FUEL_MAX);
  });
});

describe('wipeouts', () => {
  it('the splash is heard once, exactly WIPEOUT_CUE_DELAY steps after the throw, also after the round ended', () => {
    const s = raceOf(2);
    place(s, 0, GRID_W - 1, 10, RIGHT);
    park(s, 1, 25);
    const heard: number[] = [];
    for (let i = 0; i < WIPEOUT_CUE_DELAY + 20; i++) {
      const seen: Seen = [];
      tick(s, [], seen);
      for (const c of cuesOf(seen)) if (c === 'wake-riders/wipeout') heard.push(i);
    }
    expect(s.phase).toBe(PHASE_ROUND_END);
    expect(heard).toEqual([WIPEOUT_CUE_DELAY]);
  });


  it('the edge of the grid and a rock are the bank', () => {
    const s = raceOf(2);
    place(s, 0, GRID_W - 1, 10, RIGHT);
    park(s, 1, 25);
    const seen: Seen = [];
    tick(s, [], seen);
    expect(s.r[0]!.alive).toBe(false);
    expect(s.r[0]!.cause).toBe(CAUSE_BANK);
    // The throw is on screen at once; its splash waits out the corrections a network may bring.
    expect(cuesOf(seen)).not.toContain('wake-riders/wipeout');
    expect(s.phase).toBe(PHASE_ROUND_END);
    expect(s.roundWinner).toBe(1);

    const t = raceOf(2, { pond: 'isles' });
    // Twin Isles has rock around (16, 16).
    expect(ARENAS[1]!.rock[cellIndex(16, 16)]).toBe(1);
    let x = 16;
    while (ARENAS[1]!.rock[cellIndex(x - 1, 16)] === 1) x--;
    place(t, 0, x - 1, 16, RIGHT);
    place(t, 1, 4, 28, RIGHT);
    tick(t);
    expect(t.r[0]!.alive).toBe(false);
    expect(t.r[0]!.cause).toBe(CAUSE_BANK);
  });

  it("a rival's wake throws the rider and is credited to the rival; so does a rider's own wake", () => {
    const s = raceOf(2);
    place(s, 0, 20, 10, DOWN);
    place(s, 1, 4, 25, RIGHT);
    run(s, STEPS_PER_CELL * 3); // rider 0 lays (20, 10..12)
    place(s, 1, 19, 11, RIGHT);
    tick(s);
    expect(s.r[1]!.alive).toBe(false);
    expect(s.r[1]!.cause).toBe(CAUSE_WAKE);
    expect(s.r[1]!.killer).toBe(0);
    expect(s.r[0]!.cuts).toBe(1);
    expect(s.roundWinner).toBe(0);

    const t = raceOf(2);
    place(t, 0, 20, 10, RIGHT);
    park(t, 1, 25);
    tick(t);
    // A tight loop back into its own wake: up, left, down.
    tick(t, [IN_UP]);
    run(t, STEPS_PER_CELL);
    tick(t, [IN_LEFT]);
    run(t, STEPS_PER_CELL);
    tick(t, [IN_DOWN]);
    run(t, STEPS_PER_CELL * 2);
    expect(t.r[0]!.alive).toBe(false);
    expect(t.r[0]!.cause).toBe(CAUSE_WAKE);
    expect(t.r[0]!.killer).toBe(0);
    expect(t.r[0]!.cuts).toBe(0);
  });

  it('two riders after the same cell are both out, and nobody takes the round', () => {
    const s = raceOf(2);
    place(s, 0, 20, 10, RIGHT);
    place(s, 1, 22, 10, LEFT);
    tick(s);
    expect(s.r[0]!.alive).toBe(false);
    expect(s.r[1]!.alive).toBe(false);
    expect(s.r[0]!.cause).toBe(CAUSE_RIDER);
    expect(s.r[0]!.killer).toBe(1);
    expect(s.r[1]!.killer).toBe(0);
    expect(s.phase).toBe(PHASE_ROUND_END);
    expect(s.roundWinner).toBe(-1);
    expect(s.draws).toBe(1);
    expect(s.r[0]!.points + s.r[1]!.points).toBe(0);
  });

  it('head-on in neighbouring cells, and riding into a rider, are out too, whatever the rider order', () => {
    const s = raceOf(2);
    place(s, 0, 20, 10, RIGHT);
    place(s, 1, 21, 10, LEFT);
    tick(s);
    expect(aliveCount(s)).toBe(0);

    for (const [a, b] of [
      [0, 1],
      [1, 0],
    ] as const) {
      const t = raceOf(2);
      // `b` is in the middle of its cell (20, 11); `a` rides into that cell from the side.
      place(t, b, 20, 12, UP);
      tick(t);
      expect([t.r[b]!.x, t.r[b]!.y]).toEqual([20, 11]);
      place(t, a, 19, 11, RIGHT);
      tick(t);
      expect(t.r[a]!.alive).toBe(false);
      expect(t.r[a]!.cause).toBe(CAUSE_RIDER);
      expect(t.r[a]!.killer).toBe(b);
      expect(t.r[b]!.alive).toBe(true);
      expect(t.roundWinner).toBe(b);
    }
  });

  it('a thrown rider leaves foam where it was, which fades like any wake', () => {
    const s = raceOf(3);
    place(s, 0, GRID_W - 1, 10, RIGHT);
    park(s, 1, 25);
    place(s, 2, 4, 28, RIGHT);
    tick(s);
    expect(s.r[0]!.alive).toBe(false);
    expect(s.phase).toBe(PHASE_RACE);
    const c = cellIndex(GRID_W - 1, 10);
    expect(s.owner[c]).toBe(1);
    expect(wakeLeft(s, c)).toBe(WAKE_LIFE);
    expect(s.r[0]!.outAt).toBe(s.roundStep);
  });
});

describe('the reeds', () => {
  it('rustle, then close a ring over whoever is in it, on the clock', () => {
    const s = raceOf(3);
    // Rider 0 sits on the edge row; the others are inside.
    s.roundStep = CLOSE_START - CLOSE_WARN - 1;
    place(s, 0, 10, 1, RIGHT);
    place(s, 1, 10, 12, RIGHT);
    place(s, 2, 10, 20, RIGHT);
    const seen: Seen = [];
    tick(s, [], seen);
    expect(cuesOf(seen)).toContain('wake-riders/rustle');
    s.roundStep = CLOSE_START - 2;
    place(s, 0, 10, 1, RIGHT);
    tick(s);
    expect(s.rings).toBe(0);
    expect(s.r[0]!.alive).toBe(true);
    seen.length = 0;
    tick(s, [], seen);
    expect(s.rings).toBe(1);
    expect(cuesOf(seen)).toContain('wake-riders/reeds');
    expect(s.r[0]!.alive).toBe(false);
    expect(s.r[0]!.cause).toBe(CAUSE_REEDS);
    expect(s.r[1]!.alive).toBe(true);
    // Riding into the reeds is out as well.
    place(s, 1, 10, 2, UP);
    tick(s);
    expect(s.r[1]!.cause).toBe(CAUSE_REEDS);
    expect(s.roundWinner).toBe(2);
  });

  it('end every round: left alone, the pond closes completely', () => {
    const s = raceOf(2);
    s.roundStep = CLOSE_START + ARENAS[0]!.maxRings * CLOSE_EVERY - 2;
    place(s, 0, 20, 15, RIGHT);
    place(s, 1, 20, 16, RIGHT);
    run(s, 3);
    expect(s.phase).toBe(PHASE_ROUND_END);
    expect(s.rings).toBe(ARENAS[0]!.maxRings);
    expect(aliveCount(s)).toBe(0);
  });

  it('a ring that leaves one rider ends the round at once, before that rider moves', () => {
    const s = raceOf(2);
    s.roundStep = CLOSE_START - 1;
    place(s, 0, 10, 0, RIGHT);
    place(s, 1, GRID_W - 3, 10, RIGHT);
    tick(s);
    expect(s.r[0]!.alive).toBe(false);
    expect(s.r[1]!.alive).toBe(true);
    expect([s.r[1]!.x, s.r[1]!.y]).toEqual([GRID_W - 3, 10]);
    expect(s.roundWinner).toBe(1);
  });
});

describe('rounds and matches', () => {
  /** Throws every rider but `winner` into the bank on the next race step. */
  function decide(s: WakeState, winner: number): void {
    let guard = 0;
    while (s.phase !== PHASE_RACE && guard++ < 2000) run(s, 1);
    for (let i = 0; i < s.riders; i++) {
      if (i === winner) place(s, i, 4, 16, RIGHT);
      else sink(s, i, 20 + i * 8, 8);
    }
    tick(s);
  }

  it('counts down with three beats and a GO', () => {
    const s = initWake(5, wakeOpts(seatsOf(2), { setup: false, riders: 2 }));
    expect(s.phase).toBe(PHASE_COUNTDOWN);
    const seen: Seen = [];
    run(s, COUNTDOWN, undefined, seen);
    expect(cuesOf(seen)).toEqual(['wake-riders/count', 'wake-riders/count', 'wake-riders/count', 'wake-riders/go']);
    expect(s.phase).toBe(PHASE_RACE);
    expect(s.round).toBe(1);
  });

  it('a round goes to the last rider afloat; the next one starts by itself or on a key', () => {
    const s = raceOf(2, { rounds: 2 });
    const seen: Seen = [];
    decide(s, 1);
    run(s, 0, undefined, seen);
    expect(s.phase).toBe(PHASE_ROUND_END);
    expect(s.r[1]!.points).toBe(1);
    // Too early, a key does nothing, and a key held down since then is no new press.
    run(s, ROUND_SKIP_AFTER - 2, (_seat, k) => (k % 2 === 0 ? IN_GO : 0));
    expect(s.phase).toBe(PHASE_ROUND_END);
    run(s, 6, () => IN_BOOST);
    expect(s.phase).toBe(PHASE_ROUND_END);
    tick(s);
    tick(s, [IN_GO]);
    expect(s.phase).toBe(PHASE_COUNTDOWN);
    expect(s.round).toBe(2);
    // Starting places rotate each round.
    const open = ARENAS[0]!;
    expect([s.r[0]!.x, s.r[0]!.y]).toEqual([open.spawns[1]!.x, open.spawns[1]!.y]);
    expect([s.r[1]!.x, s.r[1]!.y]).toEqual([open.spawns[0]!.x, open.spawns[0]!.y]);
    // The pond is clean again.
    expect(s.owner.some((v) => v !== 0)).toBe(false);

    const t = raceOf(2, { rounds: 3 });
    decide(t, 0);
    run(t, ROUND_END_STEPS - 1);
    expect(t.phase).toBe(PHASE_ROUND_END);
    tick(t);
    expect(t.phase).toBe(PHASE_COUNTDOWN);
  });

  it('first to the target takes the match: one result, neutral, with rounds per rider', () => {
    const s = raceOf(3, { rounds: 2 });
    const seen: Seen = [];
    decide(s, 2);
    decide(s, 0);
    run(s, 1, undefined, seen);
    decide(s, 2);
    expect(s.matchWinner).toBe(2);
    run(s, MATCH_END_DELAY, undefined, seen);
    expect(s.phase).toBe(PHASE_MATCH_END);
    const results = seen.filter((e): e is GameResultEvent => e.type === 'result');
    expect(results).toEqual([{ type: 'result', outcome: 'win', winner: 2, scores: [1, 0, 2], stats: { rounds: 3, draws: 0, riders: 3 } }]);
    expect(wakeXp(results[0]!, 2)).toBe(WAKE_XP.win + 2 * WAKE_XP.perRound);
    expect(wakeXp(results[0]!, 0)).toBe(WAKE_XP.loss + WAKE_XP.perRound);
    expect(wakeXp(results[0]!, 1)).toBe(WAKE_XP.loss);
    expect(wakeXp({ type: 'result', outcome: 'draw' }, 0)).toBe(0);
    // Several people: nobody's win-or-lose jingle, the neutral one.
    expect(cuesOf(seen)).toContain('wake-riders/win');
    expect(s.matches).toBe(1);
  });

  it('the tour visits a different pond every round; a chosen pond stays', () => {
    const s = raceOf(2, { pond: 'tour', rounds: 5 });
    const ponds = [s.arena];
    for (let k = 0; k < 3; k++) {
      // Keep the score level, so the match lasts.
      decide(s, k % 2);
      run(s, ROUND_END_STEPS);
      ponds.push(s.arena);
    }
    expect(new Set(ponds).size).toBe(4);
    expect(ponds.every((p) => p !== 4)).toBe(true);

    const t = raceOf(2, { pond: 'stones', rounds: 5 });
    decide(t, 0);
    run(t, ROUND_END_STEPS);
    expect(t.arena).toBe(3);
  });

  it('after a match: Play again starts a new one, Change setup opens the card (never before the lock)', () => {
    const s = raceOf(1, { riders: 2, rounds: 2 });
    decide(s, 0);
    decide(s, 0);
    run(s, MATCH_END_DELAY);
    expect(s.phase).toBe(PHASE_MATCH_END);
    run(s, MATCH_END_LOCK - 2, () => IN_GO);
    expect(s.phase).toBe(PHASE_MATCH_END);
    tick(s, [IN_RIGHT]);
    expect(s.cursor).toBe(1);
    tick(s, [IN_LEFT]);
    expect(s.cursor).toBe(0);
    tick(s, [IN_GO]);
    expect(s.phase).toBe(PHASE_COUNTDOWN);
    expect(s.round).toBe(1);
    expect(s.r[0]!.points).toBe(0);

    decide(s, 0);
    decide(s, 0);
    run(s, MATCH_END_DELAY + MATCH_END_LOCK);
    tick(s, [withEndCommand(0, END_SETUP)]);
    expect(s.phase).toBe(PHASE_SETUP);
    expect(s.owner.some((v) => v !== 0)).toBe(false);
    expect(s.matches).toBe(2);

    const t = raceOf(1, { riders: 2, rounds: 2 });
    decide(t, 0);
    decide(t, 0);
    run(t, MATCH_END_DELAY + MATCH_END_LOCK);
    tick(t, [withEndCommand(0, END_AGAIN)]);
    expect(t.phase).toBe(PHASE_COUNTDOWN);
  });

  it('once every person is out, the rest of the round runs three times as fast', () => {
    const s = raceOf(1, { riders: 3 });
    expect(raceSpeed(s)).toBe(1);
    place(s, 0, GRID_W - 1, 4, RIGHT);
    place(s, 1, 4, 12, RIGHT);
    place(s, 2, 4, 20, RIGHT);
    tick(s);
    expect(s.r[0]!.alive).toBe(false);
    expect(raceSpeed(s)).toBe(FAST_FORWARD);
    const before = s.roundStep;
    tick(s);
    expect(s.roundStep - before).toBe(FAST_FORWARD);
    // Not in a preview: nobody there is a person.
    const demo = initWake(1, wakeOpts(seatsOf(0, 2, 'hard'), { riders: 4 }, 'attract'));
    expect(raceSpeed(demo)).toBe(1);
  });
});

describe('the setup card', () => {
  it('opens a solo match, and Enter starts it with the defaults', () => {
    const s = initWake(9, wakeOpts(seatsOf(1, 1)));
    expect(s.phase).toBe(PHASE_SETUP);
    expect(s.cursor).toBe(ROW_START);
    expect([s.riders, s.level, s.pond, s.target]).toEqual([3, 1, POND_TOUR, 3]);
    // The title rides in; then the host may rest.
    expect(wakeIdle(s)).toBe(false);
    run(s, CARD_MOVES + 1);
    expect(wakeIdle(s)).toBe(true);
    const seen: Seen = [];
    tick(s, [IN_GO], seen);
    expect(s.phase).toBe(PHASE_COUNTDOWN);
    expect(cuesOf(seen)).toEqual(['ui.confirm']);
    expect(aliveCount(s)).toBe(3);
    expect(wakeIdle(s)).toBe(false);
  });

  it('is driven by the arrow keys', () => {
    const s = initWake(9, wakeOpts(seatsOf(1, 1)));
    const seen: Seen = [];
    for (let k = 0; k < 6; k++) tap(s, IN_UP, seen);
    expect(s.cursor).toBe(ROW_RIVALS);
    tap(s, IN_RIGHT);
    expect(s.riders).toBe(4);
    tap(s, IN_RIGHT);
    expect(s.riders).toBe(4);
    tap(s, IN_LEFT);
    tap(s, IN_LEFT);
    tap(s, IN_LEFT);
    expect(s.riders).toBe(2);
    tap(s, IN_DOWN);
    expect(s.cursor).toBe(ROW_SKILL);
    tap(s, IN_RIGHT);
    expect(s.level).toBe(2);
    // The skill goes to every computer rider, the bot seat included.
    expect(s.r[1]!.level).toBe(2);
    expect(s.r[0]!.human).toBe(true);
    tap(s, IN_DOWN);
    expect(s.cursor).toBe(ROW_POND);
    tap(s, IN_RIGHT);
    tap(s, IN_RIGHT);
    expect(s.pond).toBe(1);
    tap(s, IN_DOWN);
    expect(s.cursor).toBe(ROW_TARGET);
    tap(s, IN_RIGHT);
    expect(s.target).toBe(5);
    tap(s, IN_LEFT);
    tap(s, IN_LEFT);
    tap(s, IN_LEFT);
    expect(s.target).toBe(2);
    expect(cuesOf(seen)).toContain('nav.move');
    tap(s, IN_BOOST);
    expect(s.phase).toBe(PHASE_COUNTDOWN);
    expect(s.arena).toBe(1);
    expect(s.riders).toBe(2);
  });

  it('a key held down is one press: the selection moves once, until the key repeats', () => {
    const s = initWake(9, wakeOpts(seatsOf(1, 1)));
    run(s, 10, () => IN_UP);
    expect(s.cursor).toBe(ROW_START - 1);
    // Auto-repeat reaches the game as fresh presses with gaps between them.
    run(s, 8, (_seat, k) => (k % 2 === 0 ? 0 : IN_UP));
    expect(s.cursor).toBe(ROW_RIVALS);
  });

  it('takes clicks as commands, whatever row the cursor is on', () => {
    const s = initWake(9, wakeOpts(seatsOf(1, 1)));
    const seen: Seen = [];
    tap(s, withSetupCommand(0, SETUP_RIVALS + 2), seen);
    expect(s.riders).toBe(4);
    expect(s.cursor).toBe(ROW_RIVALS);
    expect(cuesOf(seen)).toEqual(['ui.toggle']);
    tap(s, withSetupCommand(0, SETUP_SKILL));
    expect(s.level).toBe(0);
    tap(s, withSetupCommand(0, SETUP_POND + 4));
    expect(s.pond).toBe(4);
    tap(s, withSetupCommand(0, SETUP_TOUR));
    expect(s.pond).toBe(POND_TOUR);
    tap(s, withSetupCommand(0, SETUP_TARGET + 2));
    expect(s.target).toBe(5);
    // A click that hit nothing does nothing.
    tap(s, IN_CLICK);
    expect(s.phase).toBe(PHASE_SETUP);
    // A command without a new click is no command (a guessed repeat of the last input).
    tick(s, [withSetupCommand(0, SETUP_TARGET)]);
    tick(s, [withSetupCommand(0, SETUP_START)]);
    expect(s.phase).toBe(PHASE_SETUP);
    expect(s.target).toBe(2);
    tick(s);
    tick(s, [withSetupCommand(0, SETUP_START)]);
    expect(s.phase).toBe(PHASE_COUNTDOWN);
    expect(s.riders).toBe(4);
  });

  it('never drops below one rival per seat, and options can skip the card', () => {
    const three = initWake(9, wakeOpts(seatsOf(1, 2)));
    tick(three, [withSetupCommand(0, SETUP_RIVALS)]);
    expect(three.riders).toBe(3);
    const s = initWake(9, wakeOpts(seatsOf(1, 1), { setup: false, rivals: 3, level: 'hard', pond: 'puddle', rounds: 5 }));
    expect(s.phase).toBe(PHASE_COUNTDOWN);
    expect([s.riders, s.level, s.arena, s.target]).toEqual([4, 2, 4, 5]);
    // Nonsense options fall back to the defaults.
    const odd = initWake(9, wakeOpts(seatsOf(1, 1), { setup: false, riders: 9, level: 'godlike', pond: 'ocean', rounds: 4 }));
    expect([odd.riders, odd.level, odd.pond, odd.target]).toEqual([3, 1, POND_TOUR, 3]);
  });

  it('LAN and attract matches start at once: there is no card to wait on', () => {
    const lan = initWake(9, wakeOpts(seatsOf(3), {}, 'lan'));
    expect(lan.phase).toBe(PHASE_COUNTDOWN);
    expect(lan.riders).toBe(3);
    const demo = initWake(9, wakeOpts(seatsOf(0, 2, 'hard'), { riders: 4, pond: 'puddle' }, 'attract'));
    expect(demo.phase).toBe(PHASE_COUNTDOWN);
    expect(demo.riders).toBe(4);
    expect(wakeIdle(demo)).toBe(false);
  });
});

describe('pause', () => {
  it('stops everything until a key resumes it', () => {
    const s = raceOf(2);
    place(s, 0, 10, 10, RIGHT);
    park(s, 1, 25);
    tick(s);
    const seen: Seen = [];
    tick(s, [IN_PAUSE], seen);
    expect(s.paused).toBe(true);
    expect(cuesOf(seen)).toEqual(['game.pause']);
    expect(wakeIdle(s)).toBe(true);
    const at = [s.roundStep, s.r[0]!.x, s.r[0]!.progress];
    run(s, 50);
    run(s, 5, () => IN_UP);
    expect([s.roundStep, s.r[0]!.x, s.r[0]!.progress]).toEqual(at);
    expect(s.r[0]!.qn).toBe(0);
    seen.length = 0;
    tick(s, [0, IN_PAUSE], seen);
    expect(s.paused).toBe(false);
    expect(cuesOf(seen)).toEqual(['game.resume']);
    tick(s);
    expect(s.roundStep).toBe(at[0]! + 1);
  });

  it('a pause key held down pauses once (and so does rollback guessing that it is still down)', () => {
    const s = raceOf(2);
    place(s, 0, 10, 10, RIGHT);
    park(s, 1, 25);
    const seen: Seen = [];
    run(s, 20, () => IN_PAUSE, seen);
    expect(s.paused).toBe(true);
    expect(cuesOf(seen)).toEqual(['game.pause']);
    // Boost held from a card into the race is no boost either.
    const t = initWake(3, wakeOpts(seatsOf(2), { setup: false, riders: 2, pond: 'open' }));
    run(t, COUNTDOWN + 10, () => IN_BOOST);
    expect(t.phase).toBe(PHASE_RACE);
    expect(t.r[0]!.fuel).toBe(FUEL_MAX);
    expect(t.r[0]!.boosting).toBe(false);
  });

  it('is not offered on the cards', () => {
    const s = initWake(9, wakeOpts(seatsOf(1, 1)));
    tick(s, [IN_PAUSE]);
    expect(s.paused).toBe(false);
  });
});

describe('computer riders beyond the seats', () => {
  it('ride by themselves from the state alone, the same way every time', () => {
    const a = raceOf(1, { riders: 4, level: 'hard' }, 77);
    const b = raceOf(1, { riders: 4, level: 'hard' }, 77);
    expect(a.r.map((r) => r.human)).toEqual([true, false, false, false]);
    run(a, 400);
    run(b, 400);
    expect(a.r.map((r) => [r.x, r.y, r.dir, r.alive])).toEqual(b.r.map((r) => [r.x, r.y, r.dir, r.alive]));
    // They steer: after 400 steps none of them is where a straight line would have put it.
    const open = ARENAS[0]!;
    for (let i = 1; i < 4; i++) {
      const spawn = open.spawns[i]!;
      expect(a.r[i]!.x !== spawn.x && a.r[i]!.y !== spawn.y).toBe(true);
    }
  });
});

describe('stats and achievements of the single player', () => {
  it('counts rounds, wins, cuts and wipeouts, and awards the double cut once', () => {
    const s = raceOf(1, { riders: 3 });
    const seen: Seen = [];
    place(s, 0, 20, 10, DOWN);
    place(s, 1, 4, 22, RIGHT);
    place(s, 2, 4, 28, RIGHT);
    run(s, STEPS_PER_CELL * 4, undefined, seen); // lays (20, 10..13)
    // Two computer riders with nowhere to go but the player's wake.
    place(s, 1, 19, 11, RIGHT);
    place(s, 2, 19, 12, RIGHT);
    wall(s, 19, 10, 1);
    wall(s, 19, 13, 2);
    tick(s, [], seen);
    expect(s.r[0]!.cuts).toBe(2);
    expect(s.roundWinner).toBe(0);
    const stats = seen.filter((e) => e.type === 'stat');
    expect(stats).toEqual([
      { type: 'stat', key: 'cuts', delta: 1 },
      { type: 'stat', key: 'cuts', delta: 1 },
      { type: 'stat', key: 'rounds', delta: 1 },
      { type: 'stat', key: 'rounds-won', delta: 1 },
    ]);
    expect(seen.filter((e) => e.type === 'achievement')).toEqual([{ type: 'achievement', id: 'double-cut' }]);
    expect(seen.filter((e) => e.type === 'score')).toEqual([{ type: 'score', player: 0, score: 1 }]);
  });

  it('a wipeout of the player is counted; matches with several people count nothing', () => {
    const s = raceOf(1, { riders: 2 });
    const seen: Seen = [];
    place(s, 0, GRID_W - 1, 10, RIGHT);
    place(s, 1, 4, 22, RIGHT);
    tick(s, [], seen);
    expect(seen.filter((e) => e.type === 'stat')).toEqual([
      { type: 'stat', key: 'wipeouts', delta: 1 },
      { type: 'stat', key: 'rounds', delta: 1 },
    ]);
    const two = raceOf(2);
    const none: Seen = [];
    place(two, 0, GRID_W - 1, 10, RIGHT);
    place(two, 1, 4, 22, RIGHT);
    tick(two, [], none);
    expect(none.filter((e) => e.type === 'stat' || e.type === 'achievement')).toEqual([]);
    // The score of a seat is still reported.
    expect(none.filter((e) => e.type === 'score')).toEqual([{ type: 'score', player: 1, score: 1 }]);
  });

  it('awards the clean sweep, the reed dancer and the space hog', () => {
    const s = raceOf(1, { riders: 2, rounds: 2 });
    const seen: Seen = [];
    for (let k = 0; k < 2; k++) {
      let guard = 0;
      while (s.phase !== PHASE_RACE && guard++ < 2000) run(s, 1, undefined, seen);
      s.rings = 3;
      s.roundStep = CLOSE_START + 2 * CLOSE_EVERY + 5;
      place(s, 0, 20, 14, RIGHT);
      sink(s, 1, 30, 20);
      tick(s, [], seen);
    }
    run(s, MATCH_END_DELAY, undefined, seen);
    const got = seen.flatMap((e) => (e.type === 'achievement' ? [e.id] : []));
    expect(got).toEqual(['reed-dancer', 'clean-sweep']);
    expect(cuesOf(seen)).toContain('wake-riders/win');
    expect(cuesOf(seen)).not.toContain('wake-riders/lose');

    const hog = raceOf(1, { riders: 2 });
    const more: Seen = [];
    hog.r[0]!.cells = 239;
    place(hog, 0, 10, 10, RIGHT);
    place(hog, 1, 4, 22, RIGHT);
    tick(hog, [], more);
    expect(more.filter((e) => e.type === 'achievement')).toEqual([{ type: 'achievement', id: 'space-hog' }]);
  });

  it('losing a match plays the losing jingle', () => {
    const s = raceOf(1, { riders: 2, rounds: 2 });
    const seen: Seen = [];
    for (let k = 0; k < 2; k++) {
      let guard = 0;
      while (s.phase !== PHASE_RACE && guard++ < 2000) run(s, 1, undefined, seen);
      place(s, 0, GRID_W - 1, 10, RIGHT);
      place(s, 1, 4, 22, RIGHT);
      tick(s, [], seen);
    }
    run(s, MATCH_END_DELAY, undefined, seen);
    expect(cuesOf(seen)).toContain('wake-riders/lose');
    expect(seen.filter((e) => e.type === 'achievement')).toEqual([]);
  });
});

describe('junk input', () => {
  it('is ignored: bad seats and values that are no input', () => {
    const s = raceOf(2);
    place(s, 0, 10, 10, RIGHT);
    park(s, 1, 25);
    tick(s);
    for (const input of [-1, 1.5, 1 << 20, Number.NaN, 'up' as unknown as number, IN_REL | IN_STEER_LEFT | IN_STEER_RIGHT]) {
      stepWake(s, [
        { player: 0, input },
        { player: 7, input: IN_UP },
        { player: -1, input: IN_UP },
        { player: 0.5, input: IN_UP },
      ]);
    }
    expect(s.r[0]!.qn).toBe(0);
    expect(s.r[0]!.dir).toBe(RIGHT);
    expect(s.r[1]!.qn).toBe(0);
    // Two inputs for one seat in a step are taken together.
    stepWake(s, [
      { player: 0, input: IN_UP },
      { player: 0, input: IN_BOOST },
    ]);
    expect(s.r[0]!.qn).toBe(1);
    expect(s.r[0]!.burst).toBeGreaterThan(0);
  });
});
