// The bots, soaked: 1,000 seeded rounds in which every tick of every Normal and Hard bot is checked.
//
// The rule they must keep: a bot that has a way to stay dry at the start of a tick still has one
// after it, unless a rival took it away (a seed dropped this tick). So it never drops a seed it
// cannot get away from, and never steps into a burst it could have kept out of. "A way to stay dry"
// is the search of danger.ts, which danger.test.ts proves against the real simulation.
//
// One thing is allowed, and counted: a Normal bot reckons with the tide only two cells ahead when
// it picks where to stand, so in sudden death it can stroll into water that is about to rise. That
// is what makes it Normal. It still never gives a way out up to a burst.
//
// Then the levels against each other: Easy loses to Normal, Normal loses to Hard, by a margin.

import { describe, expect, it } from 'vitest';
import { SKILLS, botByte } from './bot.js';
import { HORIZON, canStayDry } from './danger.js';
import { CMD_AUTOPILOT, FUSE_TICKS, IN_DIRS, IN_SEED, Mode, Phase, TIE_NONE, Tile, cellAt, tieBreak, type SplashState } from './rules.js';
import { initSplash, stepSplash } from './sim.js';
import { restoreSplash, snapshotSplash } from './snapshot.js';
import { openPond, place, plant, setTile, sketch, tick } from './testing.js';

const LEVEL_NAMES = ['easy', 'normal', 'hard'] as const;

interface Watch {
  rounds: number;
  ticks: number;
  /** Ticks at which a watched bot was checked. */
  checks: number;
  /** Times a rival's fresh seed took a watched bot's last way out. */
  trapped: number;
  /** Times a bot with a short view of the tide walked where the tide then cut it off. */
  adrift: number;
  /** Watched bots soaked: by the tide, and by a burst after losing their way out to a rival or the tide. */
  soakedByTide: number;
  soakedTrapped: number;
  /** Watched bots soaked by a burst before the tide was anywhere near. */
  soakedEarly: number;
  /** What must stay empty: every tick a watched bot gave up its own way out. */
  faults: string[];
  /** Round wins by level (index 3: drawn rounds). */
  wins: number[];
}

function newWatch(): Watch {
  return { rounds: 0, ticks: 0, checks: 0, trapped: 0, adrift: 0, soakedByTide: 0, soakedTrapped: 0, soakedEarly: 0, faults: [], wins: [0, 0, 0, 0] };
}

interface RoundSetup {
  readonly seed: number;
  /** Level of each duck (0..2). */
  readonly levels: readonly number[];
  /** Ducks that never touch their pad (a person who walked away): everything else is a bot. */
  readonly idle?: readonly number[];
  readonly mode?: 'classic' | 'party';
  readonly roundSeconds?: number;
}

/** The seeds in the pond as numbers, to tell which are new a tick later. */
function seedKeys(state: SplashState): number[] {
  return state.seeds.map((s) => s.x | (s.y << 4) | (s.owner << 8));
}

function startRound(setup: RoundSetup): SplashState {
  const n = setup.levels.length;
  const state = initSplash(setup.seed, {
    mode: 'vs-ai',
    seats: [],
    options: { quickStart: true, rivals: n - 1, bestOf: 1, mode: setup.mode ?? 'classic', roundSeconds: setup.roundSeconds ?? 120 },
  });
  setup.levels.forEach((level, i) => (state.ducks[i]!.level = level));
  return state;
}

function inputsOf(setup: RoundSetup): { player: number; input: number }[] {
  const idle = setup.idle ?? [];
  return setup.levels.map((_, i) => ({ player: i, input: idle.includes(i) ? 0 : CMD_AUTOPILOT }));
}

/** The round of `setup` as it stood after `steps` steps (rounds replay exactly), drawn as text. */
function sketchAt(setup: RoundSetup, steps: number): string {
  const state = startRound(setup);
  const inputs = inputsOf(setup);
  for (let k = 0; k < steps; k++) stepSplash(state, inputs);
  return `${sketch(state)}\nseeds: ${state.seeds.map((s) => `${s.x},${s.y} fuse ${s.fuse} of duck ${s.owner + 1}`).join('; ')}`;
}

/**
 * Plays one round to its end, checking every Normal and Hard bot at every tick.
 *
 * To keep 1,000 rounds affordable the search is asked only when the answer can have changed: a bot
 * that had a way out and is between two cells still has one unless a seed was dropped in that tick,
 * and a bot that has lost its way out stays lost (nothing in the pond takes a burst back).
 */
function watchRound(setup: RoundSetup, watch: Watch): SplashState {
  const n = setup.levels.length;
  const state = startRound(setup);
  const idle = setup.idle ?? [];
  const inputs = inputsOf(setup);
  const watched: number[] = [];
  for (let i = 0; i < n; i++) if (!idle.includes(i) && setup.levels[i]! >= 1) watched.push(i);
  /** What is known of each bot: 1 it has a way out, 0 it has lost it, -1 ask the search. */
  const way: number[] = new Array<number>(n).fill(-1);
  /** Why it was lost: a rival's seed, or the tide (seen too late, or closing in on everyone). */
  const excuse: boolean[] = new Array<boolean>(n).fill(false);
  let steps = 0;
  const fault = (i: number, what: string): void => {
    if (watch.faults.length >= 3) return;
    watch.faults.push(
      `seed ${setup.seed}, levels ${setup.levels.join('')}, tick ${state.tick}: duck ${i + 1} (${LEVEL_NAMES[setup.levels[i]!]}) ${what}\n` +
        `before:\n${sketchAt(setup, steps - 1)}\nafter:\n${sketchAt(setup, steps)}`,
    );
  };

  while (state.phase !== Phase.RoundOver && state.phase !== Phase.MatchOver && steps < 6000) {
    const playing = state.phase === Phase.Play || state.phase === Phase.Ending;
    // Party mode's two-minute mark is no tide, and the forecast does not model it: stop checking there.
    const checking = playing && !(state.mode === Mode.Party && state.tick > state.clock - 70);
    if (!checking) {
      stepSplash(state, inputs);
      state.ev.length = 0;
      steps++;
      watch.ticks++;
      way.fill(-1);
      continue;
    }
    // With the tide in sight every tick shows a bot a little more of it: ask afresh each time.
    const tideNear = state.sudden !== 0 || state.tick >= state.clock - 70;
    const before = seedKeys(state);
    const slidingBefore = state.seeds.some((s) => s.dir !== 0);
    const free: boolean[] = [];
    const wasAlive: number[] = [];
    for (let i = 0; i < n; i++) {
      const d = state.ducks[i]!;
      free.push(d.moveT === 0);
      wasAlive.push(d.alive);
    }
    for (const i of watched) {
      const d = state.ducks[i]!;
      if (d.alive === 0) continue;
      if (way[i] === 0) continue;
      if (way[i] === -1 || tideNear) {
        way[i] = canStayDry(state, i) ? 1 : 0;
        // Lost between two ticks: one more tick of the tide has come into view, for everyone.
        if (way[i] === 0 && tideNear) excuse[i] = true;
      }
    }

    stepSplash(state, inputs);
    state.ev.length = 0;
    steps++;
    watch.ticks++;

    const sliding = slidingBefore || state.seeds.some((s) => s.dir !== 0);
    let fresh = false;
    for (const s of state.seeds) if (!before.includes(s.x | (s.y << 4) | (s.owner << 8))) fresh = true;
    for (const i of watched) {
      const d = state.ducks[i]!;
      if (wasAlive[i] === 0) {
        // Party: back in the pond, with a clean slate.
        if (d.alive === 1) {
          way[i] = -1;
          excuse[i] = false;
        }
        continue;
      }
      watch.checks++;
      if (d.alive === 0) {
        // A rival's seed dropped in this very tick right beside it: the step it was taking is blocked.
        let blocked = false;
        for (const s of state.seeds) {
          if (s.owner === i || before.includes(s.x | (s.y << 4) | (s.owner << 8))) continue;
          if (Math.abs(s.x - d.x) + Math.abs(s.y - d.y) <= 1) blocked = true;
        }
        if (state.tiles[cellAt(d.x, d.y)] === Tile.Deep) watch.soakedByTide++;
        else if (blocked) watch.trapped++;
        else if (way[i] === 1 && !sliding) fault(i, 'was soaked by a burst it had a way out of');
        else if (excuse[i] || sliding) watch.soakedTrapped++;
        else fault(i, 'was soaked without ever having been trapped');
        if (!tideNear && state.tiles[cellAt(d.x, d.y)] !== Tile.Deep) watch.soakedEarly++;
        way[i] = -1;
        continue;
      }
      // Nothing it did, and nothing new in the pond: what was true is still true.
      if (way[i] === 0 || (!free[i] && !fresh && !tideNear)) continue;
      if (sliding) {
        way[i] = -1;
        continue;
      }
      // One tick on, with the tide known exactly as far as it was a tick ago.
      const sight = HORIZON - 1;
      if (canStayDry(state, i, undefined, sight)) continue;
      way[i] = 0;
      // It has lost its way out in this tick. A rival's doing, if a rival dropped a seed in this tick
      // that stands in the way: right beside the duck (the step it was about to take is blocked), or
      // anywhere, when taking that seed away again opens a way.
      let rivals = 0;
      let beside = false;
      for (const s of state.seeds) {
        if (s.owner === i || before.includes(s.x | (s.y << 4) | (s.owner << 8))) continue;
        rivals++;
        if (Math.abs(s.x - d.fx) + Math.abs(s.y - d.fy) <= 1 || Math.abs(s.x - d.x) + Math.abs(s.y - d.y) <= 1) beside = true;
      }
      let excused = beside;
      if (!excused && rivals > 0) {
        const without = restoreSplash(snapshotSplash(state));
        without.seeds = without.seeds.filter((s) => s.owner === i || before.includes(s.x | (s.y << 4) | (s.owner << 8)));
        excused = canStayDry(without, i, undefined, sight);
      }
      if (excused) {
        watch.trapped++;
        excuse[i] = true;
      } else if (tideNear && SKILLS[d.level]!.tide < HORIZON && canStayDry(state, i, undefined, SKILLS[d.level]!.tide - 1)) {
        // No burst in it: it walked where the tide will cut it off, further ahead than it reckons.
        watch.adrift++;
        excuse[i] = true;
      } else {
        fault(i, 'gave up its own way out');
      }
    }
  }
  watch.rounds++;
  if (state.roundWinner < 0) watch.wins[3]!++;
  else watch.wins[state.ducks[state.roundWinner]!.level]!++;
  return state;
}

describe('1,000 seeded rounds', () => {
  it('400 rounds alone with their own seeds: a Normal or Hard bot is never soaked, and gets its duck', () => {
    const watch = newWatch();
    let won = 0;
    for (let r = 0; r < 400; r++) {
      const level = 1 + (r % 2);
      // The other duck never moves: every seed in the pond is the bot's own.
      const state = watchRound({ seed: 20_000 + r, levels: [level, 0], idle: [1], roundSeconds: 30 }, watch);
      if (state.roundWinner === 0) won++;
    }
    expect(watch.faults).toEqual([]);
    expect(watch.rounds).toBe(400);
    // Nobody else drops a seed here, so nothing can trap the bot, and no burst ever gets it before
    // the tide is in. (In the tide a Normal bot may find itself cut off; see the top of the file.)
    expect(watch.trapped).toBe(0);
    expect(watch.soakedEarly).toBe(0);
    // It also outlasts the duck that stands still, whether it gets to it or the tide does. (The few
    // it does not are Normal bots the tide cut off: `adrift`.)
    expect(won).toBeGreaterThanOrEqual(394);
    expect(400 - won).toBeLessThanOrEqual(watch.adrift + watch.soakedByTide);
    expect(watch.checks).toBeGreaterThan(100_000);
  }, 120_000);

  it('600 rounds against each other: no Normal or Hard bot ever gives up its own way out', () => {
    const watch = newWatch();
    const tables: readonly (readonly number[])[] = [
      [1, 0],
      [0, 1],
      [2, 0],
      [0, 2],
      [2, 1],
      [1, 2],
      [1, 1],
      [2, 2],
      [2, 1, 0],
      [1, 2, 0, 1],
    ];
    for (let r = 0; r < 600; r++) {
      const levels = tables[r % tables.length]!;
      const party = r % 7 === 6;
      watchRound({ seed: 30_000 + r, levels, mode: party ? 'party' : 'classic', roundSeconds: 20 }, watch);
    }
    expect(watch.faults).toEqual([]);
    expect(watch.rounds).toBe(600);
    expect(watch.checks).toBeGreaterThan(200_000);
    // Rivals do trap them now and then: that is the game, and the only way a burst gets one.
    expect(watch.trapped).toBeGreaterThan(0);
  }, 240_000);
});

/** What two levels made of a run of rounds: every round, and the ones that were won outright (no tie at the tide). */
interface Tally {
  high: number;
  low: number;
  drawn: number;
  highOutright: number;
  lowOutright: number;
}

/** Plays `rounds` two-duck rounds between two levels, seats swapped every other round. */
function versus(high: number, low: number, rounds: number, seed: number): Tally {
  const out: Tally = { high: 0, low: 0, drawn: 0, highOutright: 0, lowOutright: 0 };
  for (let r = 0; r < rounds; r++) {
    const setup: RoundSetup = { seed: seed + r, levels: r % 2 === 0 ? [high, low] : [low, high], roundSeconds: 60 };
    const state = startRound(setup);
    const inputs = inputsOf(setup);
    for (let k = 0; k < 6000 && state.phase !== Phase.RoundOver && state.phase !== Phase.MatchOver; k++) {
      stepSplash(state, inputs);
      state.ev.length = 0;
    }
    if (state.roundWinner < 0) {
      out.drawn++;
      continue;
    }
    const won = state.ducks[state.roundWinner]!.level === high;
    const outright = tieBreak(state) === TIE_NONE;
    if (won) out.high++;
    else out.low++;
    if (won && outright) out.highOutright++;
    if (!won && outright) out.lowOutright++;
  }
  return out;
}

describe('the three levels, measured', () => {
  it('Normal beats Easy, and Hard beats Normal: 220 rounds, seats swapped every round', () => {
    const normalEasy = versus(1, 0, 60, 40_000);
    const hardNormal = versus(2, 1, 100, 41_000);
    const hardEasy = versus(2, 0, 60, 42_000);
    // Measured with these seeds (the snapshot below). A level shows in the rounds won outright: the
    // other duck was soaked, or went under the tide first. Two bots that both dodge everything go
    // under together at the end of the tide, and that tie is broken on reeds cleared, which is
    // about level between Normal and Hard: so Hard wins two of three rounds decided outright against
    // Normal, and a little more than half of all of them.
    expect(normalEasy.high).toBeGreaterThanOrEqual(36);
    expect(normalEasy.high).toBeGreaterThanOrEqual(4 * normalEasy.low);
    expect(normalEasy.highOutright).toBeGreaterThanOrEqual(4 * normalEasy.lowOutright);
    expect(hardEasy.high).toBeGreaterThanOrEqual(42);
    expect(hardEasy.high).toBeGreaterThanOrEqual(6 * hardEasy.low);
    expect(hardEasy.highOutright).toBeGreaterThanOrEqual(6 * hardEasy.lowOutright);
    // Hard is better against Easy than Normal is.
    expect(hardEasy.high - hardEasy.low).toBeGreaterThan(normalEasy.high - normalEasy.low);
    expect(hardEasy.highOutright - hardEasy.lowOutright).toBeGreaterThan(normalEasy.highOutright - normalEasy.lowOutright);
    // Hard against Normal.
    expect(hardNormal.highOutright).toBeGreaterThanOrEqual(hardNormal.lowOutright + 10);
    expect(hardNormal.highOutright * 2).toBeGreaterThanOrEqual(hardNormal.lowOutright * 3);
    expect(hardNormal.high).toBeGreaterThan(hardNormal.low);
    expect([normalEasy, hardNormal, hardEasy].map((v) => `${v.high}-${v.low}-${v.drawn}, outright ${v.highOutright}-${v.lowOutright}`)).toMatchInlineSnapshot(`
      [
        "53-7-0, outright 41-6",
        "52-45-3, outright 34-17",
        "56-4-0, outright 54-3",
      ]
    `);
  }, 120_000);
});

describe('the levels, one at a time', () => {
  /** A corridor along the top bank with one pocket, a long seed at its far end, the bot beside it. */
  function corridor(level: number, fuse: number, seedNo: number): SplashState {
    const state = openPond({ seed: 100 + seedNo, level: LEVEL_NAMES[level]! });
    for (let x = 1; x <= 13; x++) setTile(state, x, 2, Tile.Stone);
    setTile(state, 6, 2, Tile.Floor);
    setTile(state, 6, 3, Tile.Stone);
    setTile(state, 5, 3, Tile.Stone);
    setTile(state, 7, 3, Tile.Stone);
    place(state, 0, 2, 1);
    place(state, 1, 13, 11);
    state.ducks[0]!.level = level;
    plant(state, 1, 1, 1, fuse, 8);
    return state;
  }

  /** Lets the bot play duck 0 until the seed has burst; true when it is still dry. */
  function survives(state: SplashState): boolean {
    for (let t = 0; t < FUSE_TICKS + 8; t++) {
      stepSplash(state, [
        { player: 0, input: CMD_AUTOPILOT },
        { player: 1, input: 0 },
      ]);
    }
    return state.ducks[0]!.alive === 1;
  }

  it('Normal and Hard see a seed the moment it lies there, and walk', () => {
    for (const level of [1, 2]) {
      const state = corridor(level, 24, 0);
      const byte = botByte(state, 0);
      expect(byte & IN_DIRS).not.toBe(0);
      expect(survives(state)).toBe(true);
    }
  });

  it('Easy sees a second ahead and dithers: it gets out of a short corridor, not of a long one', () => {
    // The pocket is five cells away: 14 ticks of walking. Easy notices 13 ticks before the burst.
    let dry = 0;
    for (let k = 0; k < 12; k++) if (survives(corridor(0, 24, k))) dry++;
    expect(dry).toBeLessThanOrEqual(3);
    // Normal and Hard make it from the same spot, every time.
    for (let k = 0; k < 12; k++) {
      expect(survives(corridor(1, 24, k))).toBe(true);
      expect(survives(corridor(2, 24, k))).toBe(true);
    }
  });

  it('no bot of any level drops a seed where one already lies, or more than it carries', () => {
    const state = openPond();
    place(state, 0, 5, 5);
    place(state, 1, 9, 5);
    setTile(state, 4, 5, Tile.Reed);
    plant(state, 5, 5, 0, 20, 2);
    for (const level of [0, 1, 2]) {
      state.ducks[0]!.level = level;
      state.ducks[0]!.goal = -1;
      state.ducks[0]!.think = 0;
      expect(botByte(restoreSplash(snapshotSplash(state)), 0) & IN_SEED).toBe(0);
    }
  });

  it('a Normal bot bursts the reeds between it and the rest of the pond', () => {
    const state = openPond({ level: 'normal' });
    for (let y = 1; y <= 11; y++) setTile(state, 4, y, Tile.Reed);
    place(state, 0, 1, 6);
    place(state, 1, 12, 6);
    state.ducks[1]!.inv = 250;
    let reeds = 11;
    for (let t = 0; t < 240 && reeds === 11; t++) {
      stepSplash(state, [
        { player: 0, input: CMD_AUTOPILOT },
        { player: 1, input: 0 },
      ]);
      reeds = 0;
      for (let y = 1; y <= 11; y++) if (state.tiles[cellAt(4, y)] === Tile.Reed) reeds++;
    }
    expect(reeds).toBeLessThan(11);
    expect(state.ducks[0]!.alive).toBe(1);
  });

  it('the bots are part of the simulation: the same seed plays the same round', () => {
    const play = (): string => {
      const state = initSplash(77, { mode: 'vs-ai', seats: [], options: { quickStart: true, rivals: 3, level: 'hard' } });
      for (let t = 0; t < 600; t++) {
        stepSplash(state, []);
        state.ev.length = 0;
      }
      return `${state.tick}\n${sketch(state)}\n${state.ducks.map((d) => `${d.x},${d.y},${d.alive},${d.range},${d.cap}`).join(' ')}`;
    };
    expect(play()).toBe(play());
  });

  it('a duck nobody plays is played by the bot; one byte of pad at rest keeps it still', () => {
    const state = openPond();
    place(state, 0, 5, 5);
    place(state, 1, 9, 9);
    setTile(state, 6, 5, Tile.Reed);
    setTile(state, 9, 8, Tile.Reed);
    // Duck 0 gets a byte and stands; duck 1 gets none and plays.
    for (let t = 0; t < 60; t++) stepSplash(state, [{ player: 0, input: 0 }]);
    expect(state.ducks[0]).toMatchObject({ x: 5, y: 5, bot: 0 });
    expect(state.ducks[1]!.bot).toBe(1);
    expect(state.seeds.length + (state.tiles[cellAt(9, 8)] === Tile.Floor ? 1 : 0)).toBeGreaterThan(0);
    tick(state);
    expect(state.ducks[1]!.bot).toBe(0);
  });
});
