// Bread Lobbers' rules, one table at a time: every kind of bread, wind, fuel, the turn timer, falls
// and water, and how a round ends. Each case is a hand-built bank (fixtures.ts) with numbers worked
// out from rules.ts, so a change to a rule shows up as the number that moved.
import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent } from '../../engine/contracts/index.js';
import { CUE } from './cues.js';
import { act, arena, lob, run, settle, solidCount, testSeats } from './fixtures.js';
import { ACHIEVEMENT, LOB_XP, PULL_FULL, PULL_MIN, applyLobInput, blastDamage, initLob, lobIdle, lobXp, stepLob } from './module-state.js';
import {
  ACORN,
  AIR,
  BURROW,
  CLAY,
  CRUMB,
  FUEL,
  MAP_W,
  MAX_WIND,
  NEXT_DELAY,
  SAFE_FALL,
  SAND,
  SIM_HZ,
  SPLASH,
  SPLASH_WET,
  START_HP,
  TIDE_RISE,
  TIDE_TURNS,
  TRIPLE,
  TURN_SECONDS,
  WARP,
  WATER_Y,
  WEAPONS,
  WEAPON_COUNT,
  WET,
  WIND_DRIFT,
} from './rules.js';
import { inDisc } from './terrain.js';
import { BANNER_FIZZLE, BANNER_TIME_UP, CARD_HELP, CARD_NONE, CARD_PAUSED, IN_PLAY, OUT_KO, OUT_SOAKED, type LobGame } from './types.js';

const cell = (st: LobGame, x: number, y: number): number => st.cells[y * MAP_W + x]!;
const results = (events: readonly GameEvent[]): GameResultEvent[] => events.filter((e): e is GameResultEvent => e.type === 'result');
const cues = (events: readonly GameEvent[], id: string): number => events.filter((e) => e.type === 'cue' && e.cue === id).length;
const pond = (x: number): number => (x >= 40 && x <= 120 ? 76 : 60);
const hill = (x: number): number => (x >= 70 && x <= 90 ? 40 : 60);

describe('bread-lobbers rules: the six kinds of bread', () => {
  it('lists six kinds with the stock, crater, damage and reach the design gives them', () => {
    expect(WEAPONS.map((w) => [w.name, w.ammo, w.radius, w.damage, w.reach])).toEqual([
      ['Crumb Shot', -1, 9, 32, 13],
      ['Triple Seed', 3, 5, 15, 9],
      ['Bouncing Acorn', 3, 8, 28, 12],
      ['Splash Bomb', 2, 4, 14, 15],
      ['Burrow Loaf', 2, 8, 30, 12],
      ['Feather Warp', 1, 0, 0, 0],
    ]);
    expect(WEAPONS).toHaveLength(WEAPON_COUNT);
  });

  it.each([
    // bread, pixels from the blast to the duck's middle, health lost
    [CRUMB, 0, 32],
    [CRUMB, 2, 27],
    [CRUMB, 6, 17],
    [CRUMB, 12, 2],
    [CRUMB, 13, 0],
    [TRIPLE, 0, 15],
    [TRIPLE, 4, 8],
    [TRIPLE, 8, 2],
    [TRIPLE, 9, 0],
    [ACORN, 0, 28],
    [ACORN, 6, 14],
    [ACORN, 11, 2],
    [ACORN, 12, 0],
    [SPLASH, 0, 14],
    [SPLASH, 7, 7],
    [SPLASH, 14, 1],
    [SPLASH, 15, 0],
    [BURROW, 0, 30],
    [BURROW, 5, 18],
    [BURROW, 11, 3],
    [BURROW, 12, 0],
    [WARP, 0, 0],
  ])('bread %i at distance %i takes %i health', (kind, dist, damage) => {
    expect(blastDamage(kind, dist)).toBe(damage);
  });

  it('Crumb Shot: one round crater of radius 9 where it lands, and it never runs out', () => {
    const st = arena({ ducks: [30, 140] });
    const before = solidCount(st);
    const rec = lob(st, 45, 50, CRUMB);
    expect([rec.hitX, rec.hitY]).toEqual([87, 60]);
    for (let dy = 0; dy <= 12; dy++) {
      for (let dx = -12; dx <= 12; dx++) {
        const open = cell(st, 87 + dx, 60 + dy) === AIR;
        expect(open, `cell ${dx},${dy}`).toBe(inDisc(dx, dy, 9));
      }
    }
    expect(before - solidCount(st)).toBe(156);
    expect(st.ducks[0]!.ammo[CRUMB]).toBe(-1);
    expect(rec.damage).toEqual([0, 0]);
  });

  it('Crumb Shot: a duck near the blast loses health by distance, is shoved away and drops into the crater', () => {
    const st = arena({ ducks: [30, 92] });
    const rec = lob(st, 45, 50, CRUMB);
    // Lands at 87,60; the duck's middle is at 92,57: 5 pixels away.
    expect([rec.hitX, rec.hitY, rec.direct]).toEqual([87, 60, false]);
    expect(rec.damage).toEqual([0, blastDamage(CRUMB, 5)]);
    const d = st.ducks[1]!;
    expect(d.hp).toBe(START_HP - 20);
    // 20 damage shoves 4 pixels away from the blast; the crater's own wall stops the last one.
    expect(d.x).toBe(95);
    expect(d.y).toBeGreaterThan(60);
    expect(st.ducks[0]!.dealt).toBe(20);
    expect(d.taken).toBe(20);
  });

  it('Crumb Shot: bread that strikes a duck bursts on it (a direct hit)', () => {
    const st = arena({ ducks: [30, 87] });
    const rec = lob(st, 45, 50, CRUMB);
    expect(rec.direct).toBe(true);
    expect(rec.damage[1]).toBeGreaterThanOrEqual(25);
  });

  it('Triple Seed: three seeds in a five-degree fan, three small craters, three throws a round', () => {
    const st = arena({ ducks: [20, 150] });
    const before = solidCount(st);
    act(st, 0, { kind: 'shot', angle: 30, power: 60, weapon: TRIPLE });
    expect(st.shots).toHaveLength(3);
    settle(st);
    const landed = st.shots.map((s) => s.hitX).sort((a, b) => a - b);
    // 25, 30 and 35 degrees carry different distances: three separate craters.
    expect(landed[1]! - landed[0]!).toBeGreaterThanOrEqual(4);
    expect(landed[2]! - landed[1]!).toBeGreaterThanOrEqual(3);
    for (const x of landed) expect(cell(st, x, 60)).toBe(AIR);
    expect(before - solidCount(st)).toBeGreaterThan(90);
    expect(st.ducks[0]!.ammo[TRIPLE]).toBe(2);
  });

  it('a kind that has run out cannot be thrown, and the duck goes back to crumbs', () => {
    const st = arena({ ducks: [20, 150] });
    st.ducks[0]!.ammo[TRIPLE] = 1;
    lob(st, 30, 30, TRIPLE);
    expect(st.ducks[0]!.ammo[TRIPLE]).toBe(0);
    expect(st.ducks[0]!.weapon).toBe(CRUMB);
    act(st, 1, { kind: 'pass' });
    expect(st.turn).toBe(0);
    const events = act(st, 0, { kind: 'shot', angle: 30, power: 30, weapon: TRIPLE });
    expect(st.phase).toBe('aim');
    expect(events.some((e) => e.type === 'stat' && e.key === 'throws')).toBe(false);
    act(st, 0, { kind: 'weapon', weapon: TRIPLE });
    expect(st.ducks[0]!.weapon).toBe(CRUMB);
  });

  it('Bouncing Acorn: bounces twice and bursts on the third touch, well past where a crumb lands', () => {
    const st = arena({ ducks: [30, 150] });
    const rec = lob(st, 45, 50, ACORN);
    expect(rec.bounces).toBe(2);
    expect(rec.skipped).toBe(false);
    expect(rec.hitX).toBe(118);
    expect(cell(st, 118, 60)).toBe(AIR);
    // The two bounces left the ground alone.
    expect(cell(st, 87, 60)).toBe(CLAY);
    expect(st.ducks[0]!.ammo[ACORN]).toBe(2);
  });

  it('Bouncing Acorn: a flat throw skips off the pond where a crumb just sinks', () => {
    const crumb = lob(arena({ ducks: [20, 140], ground: pond }), 20, 60, CRUMB);
    expect([crumb.hitY, crumb.bounces, crumb.skipped]).toEqual([WATER_Y, 0, false]);
    const st = arena({ ducks: [20, 140], ground: pond });
    const acorn = lob(st, 20, 60, ACORN);
    expect(acorn.skipped).toBe(true);
    expect(acorn.bounces).toBeGreaterThanOrEqual(1);
    expect(acorn.hitX).toBeGreaterThan(crumb.hitX);
  });

  it('Splash Bomb: little damage, a wide soggy patch, and a duck it hits starts its turn on half fuel', () => {
    const st = arena({ ducks: [30, 84], sand: 8 });
    const rec = lob(st, 45, 50, SPLASH);
    expect(rec.damage[1]).toBe(12);
    let wet = 0;
    for (let i = 0; i < st.cells.length; i++) if (st.cells[i] === WET) wet++;
    expect(wet).toBeGreaterThan(80);
    // Soggy sand reaches further than the crater: SPLASH_WET pixels from the burst.
    expect(cell(st, rec.hitX - (SPLASH_WET - 2), 60)).toBe(WET);
    expect(cell(st, rec.hitX - (SPLASH_WET + 3), 60)).toBe(SAND);
    // It is now the soaked duck's turn: half the fuel, and the sogginess is used up.
    expect(st.turn).toBe(1);
    expect(st.ducks[1]!.fuel).toBe(FUEL >> 1);
    expect(st.ducks[1]!.soggy).toBe(false);
    expect(st.ducks[0]!.ammo[SPLASH]).toBe(1);
  });

  it('Burrow Loaf: tunnels level through a hill and bursts under the duck behind it; a crumb cannot get there', () => {
    const crumb = lob(arena({ ducks: [30, 98], ground: hill }), 20, 45, CRUMB);
    expect(crumb.damage).toEqual([0, 0]);
    const st = arena({ ducks: [30, 98], ground: hill });
    const rec = lob(st, 20, 45, BURROW);
    expect(rec.damage[1]).toBe(18);
    expect(rec.hitY).toBe(60);
    expect(rec.hitX).toBeGreaterThan(90);
    // The tunnel is open all the way through the hill, at the height the loaf went in.
    for (let x = 70; x <= 90; x++) expect(cell(st, x, 60), `tunnel at ${x}`).toBe(AIR);
    // The hill above the tunnel still stands (clay holds).
    expect(cell(st, 80, 50)).toBe(CLAY);
    expect(st.ducks[0]!.ammo[BURROW]).toBe(1);
  });

  it('Burrow Loaf: with nothing to come out of, it bursts after 30 pixels of tunnel', () => {
    const st = arena({ ducks: [20, 150] });
    const crumb = lob(arena({ ducks: [20, 150] }), 45, 40, CRUMB);
    const rec = lob(st, 45, 40, BURROW);
    expect(rec.hitX - crumb.hitX).toBeGreaterThanOrEqual(28);
    expect(rec.hitX - crumb.hitX).toBeLessThanOrEqual(31);
  });

  it('Feather Warp: the thrower appears where the feather lands; no crater, no damage, one a round', () => {
    const st = arena({ ducks: [30, 140] });
    const before = solidCount(st);
    const rec = lob(st, 45, 50, WARP);
    expect(rec.warped).toBe(true);
    expect([st.ducks[0]!.x, st.ducks[0]!.y]).toEqual([86, 60]);
    expect(solidCount(st)).toBe(before);
    expect(rec.damage).toEqual([0, 0]);
    expect(st.ducks[0]!.ammo[WARP]).toBe(0);
  });

  it('Feather Warp: a feather that lands in the pond fizzles and the thrower stays put', () => {
    const st = arena({ ducks: [20, 140], ground: pond });
    act(st, 0, { kind: 'shot', angle: 45, power: 50, weapon: WARP });
    let fizzled = false;
    for (let i = 0; i < 400 && st.phase !== 'aim'; i++) {
      stepLob(st, []);
      if (st.banner?.kind === BANNER_FIZZLE) fizzled = true;
    }
    expect(fizzled).toBe(true);
    expect(st.last!.warped).toBe(false);
    expect(st.ducks[0]!.x).toBe(20);
  });

  it('Feather Warp: it will not put a duck on top of another duck', () => {
    const st = arena({ ducks: [30, 87] });
    const rec = lob(st, 45, 50, WARP);
    expect(rec.warped).toBe(false);
    expect(st.ducks[0]!.x).toBe(30);
    expect(st.ducks[1]!.hp).toBe(START_HP);
  });
});

describe('bread-lobbers rules: terrain', () => {
  it('sand over a tunnel slides straight down until it rests, and the hill above dips', () => {
    // A hill of sand all the way down; a Burrow Loaf goes through its foot.
    const st = arena({ ducks: [30, 150], ground: hill, sand: 40 });
    lob(st, 20, 45, BURROW);
    let floating = 0;
    for (let x = 0; x < MAP_W; x++) for (let y = 0; y < 79; y++) if (cell(st, x, y) === SAND && cell(st, x, y + 1) === AIR) floating++;
    expect(floating).toBe(0);
    // The tunnel has filled from above and the hilltop is lower by the tunnel's height.
    expect(cell(st, 80, 60)).toBe(SAND);
    expect(cell(st, 80, 40)).toBe(AIR);
    expect(cell(st, 80, 45)).toBe(SAND);
  });

  it('clay holds: the same tunnel through a clay hill stays open, with the hill standing over it', () => {
    const st = arena({ ducks: [30, 150], ground: hill });
    lob(st, 20, 45, BURROW);
    for (let x = 70; x <= 88; x++) expect(cell(st, x, 60), `tunnel at ${x}`).toBe(AIR);
    expect(cell(st, 80, 57)).toBe(CLAY);
    expect(cell(st, 80, 40)).toBe(CLAY);
  });

  it('soggy sand holds too: a soaked shelf stays up where dry sand falls', () => {
    const shelf = (soaked: boolean): LobGame => {
      const st = arena({ ducks: [20, 150] });
      for (let x = 96; x <= 104; x++) st.cells[40 * MAP_W + x] = soaked ? WET : SAND;
      act(st, 0, { kind: 'shot', angle: 135, power: 30, weapon: CRUMB });
      st.dirty = { x0: 96, x1: 104 };
      settle(st);
      return st;
    };
    expect(cell(shelf(true), 100, 40)).toBe(WET);
    const dry = shelf(false);
    expect(cell(dry, 100, 40)).toBe(AIR);
    expect(cell(dry, 100, 59)).toBe(SAND);
  });

  it('a duck standing where a crater opens drops to the new ground', () => {
    const st = arena({ ducks: [30, 92] });
    lob(st, 45, 50, CRUMB);
    const d = st.ducks[1]!;
    expect(cell(st, d.x, d.y)).not.toBe(AIR);
    expect(cell(st, d.x, d.y - 1)).toBe(AIR);
    expect(d.fall).toBe(0);
  });

  it('a duck that sand slides onto shakes free instead of being buried', () => {
    const st = arena({ ducks: [20, 100] });
    // Five rows of loose sand hang over the duck's head; a throw the other way sets them falling.
    for (let y = 40; y <= 44; y++) for (let x = 96; x <= 104; x++) st.cells[y * MAP_W + x] = SAND;
    act(st, 0, { kind: 'shot', angle: 135, power: 30, weapon: CRUMB });
    st.dirty = { x0: 96, x1: 104 };
    settle(st);
    const d = st.ducks[1]!;
    expect(d.out).toBe(IN_PLAY);
    // The sand lies five deep on the old ground and the duck stands on top of it.
    expect(d.y).toBe(55);
    for (let k = 1; k <= 5; k++) expect(cell(st, d.x, d.y - k), `body row ${k}`).toBe(AIR);
    expect(d.hp).toBe(START_HP);
  });
});

describe('bread-lobbers rules: wind', () => {
  it.each([
    [-10, 75],
    [-5, 81],
    [0, 87],
    [5, 93],
    [10, 99],
  ])('wind %i carries the same throw to column %i', (wind, x) => {
    const st = arena({ ducks: [30, 140], wind });
    expect(lob(st, 45, 50, CRUMB).hitX).toBe(x);
  });

  it('a round starts with a breeze of at most 6 and the wind shifts by at most 4 a turn, never past 10', () => {
    const first = new Set<number>();
    for (let seed = 1; seed <= 300; seed++) {
      const st = initLob(seed, { mode: 'attract', seats: testSeats(2) });
      expect(Math.abs(st.wind)).toBeLessThanOrEqual(6);
      first.add(st.wind);
    }
    expect(first.size).toBe(13);
    const st = arena({ ducks: [30, 140], turnSeconds: 0 });
    const seen = new Set<number>();
    for (let turn = 0; turn < 12; turn++) {
      const before = st.wind;
      act(st, st.turn, { kind: 'pass' });
      if (st.phase !== 'aim') break;
      expect(Math.abs(st.wind - before)).toBeLessThanOrEqual(WIND_DRIFT);
      expect(Math.abs(st.wind)).toBeLessThanOrEqual(MAX_WIND);
      seen.add(st.wind - before);
    }
    expect(seen.size).toBeGreaterThan(2);
  });
});

describe('bread-lobbers rules: waddling and fuel', () => {
  const walk = (st: LobGame, dx: number): void => {
    act(st, 0, { kind: 'walk', dx });
    run(st, 3 * Math.abs(dx) + 4);
  };

  it.each<[string, (x: number) => number, number, number, number, number]>([
    // case, ground, pixels asked, column reached, ground row reached, fuel left
    ['flat ground: 1 a pixel', () => 60, 5, 35, 60, 15],
    ['to the left as well', () => 60, -5, 25, 60, 15],
    ['uphill: 2 a pixel', (x) => (x > 30 ? Math.max(50, 60 - (x - 30)) : 60), 4, 34, 56, 12],
    ['downhill: 1 a pixel', (x) => (x > 30 ? Math.min(70, 60 + (x - 30)) : 60), 4, 34, 64, 16],
    ['fuel runs out after 20 pixels', () => 60, 30, 50, 60, 0],
    ['a step of 3 can be climbed', (x) => (x >= 35 ? 57 : 60), 6, 36, 57, 13],
    ['a wall of 4 cannot', (x) => (x >= 35 ? 56 : 60), 6, 34, 60, 16],
    ['not into the pond', (x) => (x >= 35 ? 76 : 60), 8, 34, 60, 16],
    ['not off a drop that would hurt', (x) => (x >= 35 ? 60 + SAFE_FALL + 1 : 60), 8, 34, 60, 16],
    ['down a drop that is safe', (x) => (x >= 35 ? 60 + SAFE_FALL : 60), 6, 36, 70, 14],
  ])('%s', (_name, ground, dx, x, y, fuel) => {
    const st = arena({ ducks: [30, 140], ground });
    walk(st, dx);
    const d = st.ducks[0]!;
    expect([d.x, d.y, d.fuel]).toEqual([x, y, fuel]);
    expect(d.hp).toBe(START_HP);
    expect(st.walk).toBe(0);
  });

  it('soggy sand costs three times as much', () => {
    const st = arena({ ducks: [30, 140], sand: 4 });
    for (let x = 31; x <= 40; x++) st.cells[60 * MAP_W + x] = WET;
    walk(st, 3);
    expect([st.ducks[0]!.x, st.ducks[0]!.fuel]).toEqual([33, FUEL - 9]);
  });

  it('another duck is in the way', () => {
    const st = arena({ ducks: [30, 36] });
    walk(st, 6);
    expect(st.ducks[0]!.x).toBe(31);
  });

  it('the edge of the map stops a waddle', () => {
    const st = arena({ ducks: [5, 140] });
    walk(st, -10);
    expect(st.ducks[0]!.x).toBe(3);
  });

  it('fuel is for the turn: it is back to 20 the next time round', () => {
    const st = arena({ ducks: [30, 140] });
    walk(st, 8);
    expect(st.ducks[0]!.fuel).toBe(12);
    act(st, 0, { kind: 'pass' });
    act(st, 1, { kind: 'pass' });
    expect(st.turn).toBe(0);
    expect(st.ducks[0]!.fuel).toBe(FUEL);
  });

  it('only the duck whose turn it is waddles, and nobody waddles while bread is in the air', () => {
    const st = arena({ ducks: [30, 140] });
    act(st, 1, { kind: 'walk', dx: -5 });
    run(st, 20);
    expect(st.ducks[1]!.x).toBe(140);
    act(st, 0, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB });
    act(st, 0, { kind: 'walk', dx: 5 });
    run(st, 10);
    expect(st.ducks[0]!.x).toBe(30);
  });
});

describe('bread-lobbers rules: the turn timer', () => {
  it('a turn lasts 20 seconds on the engine clock; then it passes on without a throw', () => {
    const st = arena({ ducks: [30, 140] });
    expect(st.turnSteps).toBe(TURN_SECONDS * SIM_HZ);
    expect(st.timer).toBe(600);
    const before = run(st, 599);
    expect([st.turn, st.phase, st.timer]).toEqual([0, 'aim', 1]);
    // One tick a second for the last five seconds.
    expect(cues(before, CUE.tick)).toBe(5);
    const events = run(st, 1);
    expect([st.turn, st.phase, st.timer]).toEqual([1, 'aim', 600]);
    expect(st.banner?.kind).toBe(BANNER_TIME_UP);
    expect(cues(events, CUE.timeUp)).toBe(1);
    expect(st.last).toBeNull();
    expect(st.ducks.map((d) => d.hp)).toEqual([START_HP, START_HP]);
  });

  it('the timer stops while bread is in the air and starts afresh for the next duck', () => {
    const st = arena({ ducks: [30, 140] });
    run(st, 100);
    act(st, 0, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB });
    const left = st.timer;
    run(st, 20);
    expect(st.phase).toBe('flight');
    expect(st.timer).toBe(left);
    settle(st);
    expect([st.turn, st.timer]).toEqual([1, 600]);
  });

  it.each([
    [0, 0],
    [5, 150],
    [120, 3600],
    [999, 3600],
    [-3, 0],
  ])('the turnSeconds option %i gives %i steps (0: no limit)', (seconds, steps) => {
    const st = initLob(3, { mode: 'vs-ai', seats: testSeats(2), options: { turnSeconds: seconds } });
    expect(st.turnSteps).toBe(steps);
  });

  it('with no limit a turn waits for ever', () => {
    const st = arena({ ducks: [30, 140], turnSeconds: 0 });
    run(st, 5000);
    expect([st.turn, st.phase]).toEqual([0, 'aim']);
  });

  it('the pause card and the help card freeze the match, timer included', () => {
    const st = arena({ ducks: [30, 140] });
    run(st, 10);
    for (const [kind, card] of [
      ['pause', CARD_PAUSED],
      ['help', CARD_HELP],
    ] as const) {
      act(st, 0, { kind });
      expect(st.card).toBe(card);
      const frozen = JSON.stringify({ ...st, cells: 0, rng: 0 });
      run(st, 900);
      expect(JSON.stringify({ ...st, cells: 0, rng: 0 })).toBe(frozen);
      expect(lobIdle(st)).toBe(true);
      act(st, 0, { kind });
      expect(st.card).toBe(CARD_NONE);
    }
    expect(st.timer).toBe(600 - 12);
  });

  it('a LAN match has no pause', () => {
    const st = arena({ ducks: [30, 140], mode: 'lan' });
    act(st, 0, { kind: 'pause' });
    expect(st.card).toBe(CARD_NONE);
  });

  it('the how-to-play card holds the first turn (and its timer) until a key', () => {
    const st = initLob(5, { mode: 'vs-ai', seats: testSeats(2) });
    expect(st.phase).toBe('ready');
    run(st, 900);
    expect([st.phase, st.timer, st.frames]).toEqual(['ready', 600, 0]);
    expect(lobIdle(st)).toBe(true);
    act(st, 0, { kind: 'fire' });
    expect(st.phase).toBe('aim');
    expect(st.last).toBeNull();
  });
});

describe('bread-lobbers rules: falls and water', () => {
  /** Duck 1 hangs `drop` pixels over a floor at row `floor`; duck 0 throws the other way to set things moving. */
  const dropDuck = (drop: number, floor = 70): LobGame => {
    const st = arena({ ducks: [10, 100], ground: (x) => (x < 40 ? 60 : floor) });
    st.ducks[1]!.y = floor - drop;
    lob(st, 135, 40, CRUMB);
    return st;
  };

  it.each([
    [4, 0],
    [SAFE_FALL, 0],
    [11, 2],
    [15, 10],
    [29, 38],
    [30, 40],
    [45, 40],
  ])('a fall of %i pixels costs %i health', (drop, damage) => {
    const st = dropDuck(drop);
    const d = st.ducks[1]!;
    expect(d.y).toBe(70);
    expect(d.hp).toBe(START_HP - damage);
    expect(d.out).toBe(IN_PLAY);
    // A fall after a throw counts for the thrower.
    expect(st.ducks[0]!.dealt).toBe(damage);
    expect(st.last!.damage).toEqual([0, damage]);
  });

  it('a duck that falls into the pond is out, and the round is over', () => {
    const st = dropDuck(20, WATER_Y + 4);
    expect(st.ducks[1]!.out).toBe(OUT_SOAKED);
    expect(st.last!.outs).toEqual([0, OUT_SOAKED]);
    expect([st.phase, st.winner]).toEqual(['over', 0]);
  });

  it('ankle-deep is fine: it is a duck', () => {
    const st = dropDuck(6, WATER_Y + 1);
    expect(st.ducks[1]!.out).toBe(IN_PLAY);
    expect(st.ducks[1]!.y).toBe(WATER_Y + 1);
  });

  it('a duck whose footing is blown away over the pond falls in', () => {
    // Duck 1 stands on a thin clay bridge across a pond.
    const st = arena({ ducks: [30, 100], ground: (x) => (x >= 90 && x <= 110 ? 77 : 60) });
    for (let x = 90; x <= 110; x++) for (const y of [60, 61]) st.cells[y * MAP_W + x] = CLAY;
    st.ducks[1]!.y = 60;
    const rec = lob(st, 45, 54, CRUMB);
    expect([rec.hitX, rec.hitY]).toEqual([95, 60]);
    expect(rec.damage).toEqual([0, 20]);
    expect(rec.outs).toEqual([0, OUT_SOAKED]);
    expect(st.ducks[1]!.y).toBe(WATER_Y + 2);
    expect(st.winner).toBe(0);
  });

  it('the tide: after six turns each the pond rises 2 pixels before every turn, and the low duck is out', () => {
    const st = arena({ ducks: [30, 140], ground: (x) => (x < 80 ? 50 : 60), turnSeconds: 0 });
    let turns = 0;
    const levels: number[] = [];
    while (st.phase === 'aim' && turns < 40) {
      act(st, st.turn, { kind: 'pass' });
      levels.push(st.waterY);
      turns++;
    }
    // Twelve turns begin before the first rise; the low duck (ground row 60) is soaked when the
    // surface reaches row 58: seven rises.
    expect(levels.slice(0, 11).every((y) => y === WATER_Y)).toBe(true);
    expect(levels[11]).toBe(WATER_Y - TIDE_RISE);
    expect(TIDE_TURNS * 2).toBe(12);
    expect(st.waterY).toBe(58);
    expect(turns).toBe(18);
    expect(st.ducks[1]!.out).toBe(OUT_SOAKED);
    expect([st.phase, st.winner]).toEqual(['over', 0]);
  });

  it('the tide ends any round: ducks that never throw are all soaked in the end', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const st = initLob(seed, { mode: 'attract', seats: testSeats(2 + (seed % 3)), options: { turnSeconds: 0 } });
      let turns = 0;
      while (st.phase === 'aim' && turns < 200) {
        act(st, st.turn, { kind: 'pass' });
        turns++;
      }
      expect(st.phase, `seed ${seed}`).toBe('over');
      expect(turns).toBeLessThan(60);
    }
  });
});

describe('bread-lobbers rules: how a round ends', () => {
  it('a duck with no health left is out when the turn ends; the last duck in play wins', () => {
    const st = arena({ ducks: [30, 87] });
    st.ducks[1]!.hp = 20;
    act(st, 0, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB });
    const events = settle(st);
    expect(st.ducks[1]!.out).toBe(OUT_KO);
    expect([st.phase, st.winner, st.wins, st.draws]).toEqual(['over', 0, [1, 0], 0]);
    const [result] = results(events);
    expect(result).toMatchObject({ outcome: 'win', winner: 0, stats: { round: 1, turns: 1, ducks: 2 } });
    expect(result!.scores).toEqual([20, 0]);
    expect(events.some((e) => e.type === 'score' && e.player === 0 && e.score === 1)).toBe(true);
    expect(st.last!.outs).toEqual([0, OUT_KO]);
  });

  it('a duck that knocks itself out hands the round to the other', () => {
    const st = arena({ ducks: [30, 140] });
    st.ducks[0]!.hp = 10;
    // Straight up, with a little wind to bring it back down on the thrower's own head.
    const events = [...act(st, 0, { kind: 'shot', angle: 90, power: 30, weapon: CRUMB }), ...settle(st)];
    expect(st.ducks[0]!.out).toBe(OUT_KO);
    expect(st.winner).toBe(1);
    expect(results(events)[0]).toMatchObject({ outcome: 'win', winner: 1 });
  });

  it('everyone out at once: nobody wins', () => {
    const st = arena({ ducks: [30, 36] });
    st.ducks[0]!.hp = 5;
    st.ducks[1]!.hp = 5;
    const events = [...act(st, 0, { kind: 'shot', angle: 90, power: 30, weapon: CRUMB }), ...settle(st)];
    expect(st.ducks.map((d) => d.out)).toEqual([OUT_KO, OUT_KO]);
    expect([st.phase, st.winner, st.draws, st.wins]).toEqual(['over', -1, 1, [0, 0]]);
    expect(results(events)[0]).toMatchObject({ outcome: 'draw' });
    expect(results(events)[0]!.winner).toBeUndefined();
  });

  it('with three ducks the round goes on, and the turn skips the duck that is out', () => {
    const st = arena({ ducks: [30, 87, 150] });
    st.ducks[1]!.hp = 20;
    lob(st, 45, 50, CRUMB);
    expect(st.ducks[1]!.out).toBe(OUT_KO);
    expect([st.phase, st.turn]).toEqual(['aim', 2]);
    act(st, 2, { kind: 'pass' });
    expect(st.turn).toBe(0);
  });

  it('the next round: a new bank, full health and stock, the tally kept, and the next seat starts', () => {
    const st = arena({ ducks: [30, 87] });
    st.ducks[1]!.hp = 20;
    lob(st, 45, 50, CRUMB);
    const old = Uint8Array.from(st.cells);
    act(st, 0, { kind: 'next' });
    expect(st.phase).toBe('over'); // too soon: the result must be seen first
    run(st, NEXT_DELAY);
    expect(lobIdle(st)).toBe(false);
    run(st, 60);
    expect(lobIdle(st)).toBe(true);
    act(st, 1, { kind: 'fire' });
    expect([st.phase, st.round, st.turn, st.wins]).toEqual(['aim', 1, 1, [1, 0]]);
    expect(st.ducks.map((d) => [d.hp, d.out, d.dealt])).toEqual([
      [START_HP, IN_PLAY, 0],
      [START_HP, IN_PLAY, 0],
    ]);
    expect(st.ducks[0]!.ammo).toEqual(WEAPONS.map((w) => w.ammo));
    expect(Buffer.from(st.cells).equals(Buffer.from(old))).toBe(false);
    expect(st.waterY).toBe(WATER_Y);
  });

  it.each<[GameResultEvent, number, number]>([
    [{ type: 'result', outcome: 'win', winner: 0, stats: { turns: 6 } }, 0, LOB_XP.win],
    [{ type: 'result', outcome: 'win', winner: 1, stats: { turns: 6 } }, 0, LOB_XP.loss],
    [{ type: 'result', outcome: 'win', winner: 1, stats: { turns: 6 } }, 1, LOB_XP.win],
    [{ type: 'result', outcome: 'draw', stats: { turns: 6 } }, 0, LOB_XP.draw],
    [{ type: 'result', outcome: 'win', winner: 0, stats: { turns: 1 } }, 0, 0],
    [{ type: 'result', outcome: 'abandoned' }, 0, 0],
  ])('XP for %j as seat %i is %i', (result, player, xp) => {
    expect(lobXp(result, player)).toBe(xp);
  });

  it('achievements: a direct hit is Special Delivery, a clean win is Dry Feathers; bots earn none', () => {
    const st = arena({ ducks: [30, 87] });
    st.ducks[1]!.hp = 20;
    const events = [...act(st, 0, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB }), ...settle(st)];
    const got = events.filter((e) => e.type === 'achievement').map((e) => (e.type === 'achievement' ? e.id : ''));
    expect(got.sort()).toEqual([ACHIEVEMENT.dryFeathers, ACHIEVEMENT.delivery].sort());
    // The same throw by the bot's duck earns nothing.
    const bot = arena({ ducks: [87, 30] });
    bot.ducks[0]!.hp = 20;
    act(bot, 0, { kind: 'pass' });
    const theirs = [...act(bot, 1, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB }), ...settle(bot)];
    expect(bot.winner).toBe(1);
    expect(theirs.filter((e) => e.type === 'achievement')).toEqual([]);
  });

  it('achievement: an acorn that skips off the pond into a duck is a Skip Shot', () => {
    // A pond with a low far bank; the acorn skims the water and hops up onto the duck.
    const st = arena({ ducks: [20, 96], ground: (x) => (x >= 40 && x <= 90 ? 76 : x > 90 ? 68 : 60) });
    const events = [...act(st, 0, { kind: 'shot', angle: 10, power: 43, weapon: ACORN }), ...settle(st)];
    expect(st.last).toMatchObject({ skipped: true, direct: true, damage: [0, 23] });
    const got = events.filter((e) => e.type === 'achievement').map((e) => (e.type === 'achievement' ? e.id : ''));
    expect(got).toContain(ACHIEVEMENT.skipShot);
  });
});

describe('bread-lobbers rules: inputs', () => {
  it('only the duck whose turn it is can aim, pick or throw', () => {
    const st = arena({ ducks: [30, 140] });
    const before = JSON.stringify(st.ducks);
    for (const input of [
      { kind: 'aim', da: 5, dp: 5 },
      { kind: 'set', angle: 10, power: 10 },
      { kind: 'weapon', weapon: 2 },
      { kind: 'cycle', dir: 1 },
      { kind: 'shot', angle: 45, power: 50, weapon: 0 },
      { kind: 'fire' },
      { kind: 'pass' },
      { kind: 'pull', phase: 'start', x: 50, y: 50 },
    ] as const) {
      act(st, 1, input);
    }
    expect(JSON.stringify(st.ducks)).toBe(before);
    expect([st.turn, st.phase, st.pull]).toEqual([0, 'aim', null]);
  });

  it.each<[string, unknown]>([
    ['an angle past 180', { kind: 'shot', angle: 181, power: 50, weapon: 0 }],
    ['a negative angle', { kind: 'shot', angle: -1, power: 50, weapon: 0 }],
    ['no power', { kind: 'shot', angle: 45, power: 0, weapon: 0 }],
    ['too much power', { kind: 'shot', angle: 45, power: 101, weapon: 0 }],
    ['half a degree', { kind: 'shot', angle: 45.5, power: 50, weapon: 0 }],
    ['a seventh bread', { kind: 'shot', angle: 45, power: 50, weapon: 6 }],
    ['a bread that is not a number', { kind: 'shot', angle: 45, power: 50, weapon: '0' }],
    ['a set past the range', { kind: 'set', angle: 200, power: 50 }],
    ['a nudge of NaN', { kind: 'aim', da: Number.NaN, dp: 0 }],
    ['an unknown kind', { kind: 'explode-everything' }],
    ['nothing at all', null],
  ])('%s is ignored', (_name, input) => {
    const st = arena({ ducks: [30, 140] });
    const before = JSON.stringify(st.ducks);
    applyLobInput(st, 0, input as never);
    expect(st.phase).toBe('aim');
    expect(JSON.stringify(st.ducks)).toBe(before);
  });

  it('nudges stop at the ends of the scales', () => {
    const st = arena({ ducks: [30, 140] });
    act(st, 0, { kind: 'aim', da: 500, dp: 500 });
    expect([st.ducks[0]!.angle, st.ducks[0]!.power]).toEqual([180, 100]);
    act(st, 0, { kind: 'aim', da: -500, dp: -500 });
    expect([st.ducks[0]!.angle, st.ducks[0]!.power]).toEqual([0, 1]);
    act(st, 0, { kind: 'set', angle: 77, power: 33, weapon: ACORN });
    expect([st.ducks[0]!.angle, st.ducks[0]!.power, st.ducks[0]!.weapon]).toEqual([77, 33, ACORN]);
  });

  it('stepping through the breads skips what has run out', () => {
    const st = arena({ ducks: [30, 140] });
    st.ducks[0]!.ammo = [-1, 0, 2, 0, 0, 1];
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      act(st, 0, { kind: 'cycle', dir: 1 });
      seen.push(st.ducks[0]!.weapon);
    }
    expect(seen).toEqual([ACORN, WARP, CRUMB, ACORN]);
    act(st, 0, { kind: 'cycle', dir: -1 });
    expect(st.ducks[0]!.weapon).toBe(CRUMB);
  });

  it.each([
    // anchor, pointer, angle, power: the throw goes opposite to the pull
    [50, 50, 26, 74, 45, 69],
    [50, 50, 74, 74, 135, 69],
    [50, 50, 2, 50, 0, 100],
    [50, 50, 98, 50, 180, 100],
    [50, 50, 50, 74, 90, 50],
    [50, 50, 38, 50, 0, 25],
    [50, 50, 30, 30, 0, 58], // pulled up and back: would throw downwards, held at flat
    [50, 50, 70, 30, 180, 58],
  ])('slingshot: anchored at %i,%i and pulled to %i,%i aims %i degrees at power %i', (ax, ay, px, py, angle, power) => {
    const st = arena({ ducks: [30, 140] });
    act(st, 0, { kind: 'pull', phase: 'start', x: ax, y: ay });
    expect(st.pull).toEqual({ ax, ay, px: ax, py: ay });
    act(st, 0, { kind: 'pull', phase: 'move', x: px, y: py });
    expect([st.ducks[0]!.angle, st.ducks[0]!.power]).toEqual([angle, power]);
    expect(st.phase).toBe('aim');
    act(st, 0, { kind: 'pull', phase: 'end', x: px, y: py });
    expect(st.phase).toBe('flight');
    expect(st.pull).toBeNull();
    expect([st.last!.angle, st.last!.power]).toEqual([angle, power]);
  });

  it('slingshot: a pull shorter than a click does nothing, and a pull can be let go', () => {
    const st = arena({ ducks: [30, 140] });
    act(st, 0, { kind: 'pull', phase: 'start', x: 50, y: 50 });
    act(st, 0, { kind: 'pull', phase: 'end', x: 50 - (PULL_MIN - 1), y: 50 });
    expect([st.phase, st.pull, st.ducks[0]!.angle, st.ducks[0]!.power]).toEqual(['aim', null, 45, 50]);
    act(st, 0, { kind: 'pull', phase: 'start', x: 50, y: 50 });
    act(st, 0, { kind: 'pull', phase: 'move', x: 20, y: 60 });
    act(st, 0, { kind: 'pull', phase: 'cancel', x: 0, y: 0 });
    expect([st.phase, st.pull]).toEqual(['aim', null]);
    act(st, 0, { kind: 'pull', phase: 'end', x: 0, y: 0 });
    expect(st.phase).toBe('aim');
    expect(PULL_FULL).toBe(48);
  });

  it('a nudge of nothing changes nothing (it is the wire format\'s "no input")', () => {
    const st = arena({ ducks: [30, 140] });
    const before = JSON.stringify({ ...st, cells: 0, rng: 0 });
    applyLobInput(st, 0, { kind: 'aim', da: 0, dp: 0 });
    expect(JSON.stringify({ ...st, cells: 0, rng: 0 })).toBe(before);
  });
});
