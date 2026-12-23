/**
 * Tactics bots: Easy, Normal and Hard. A bot sees a `SeatView`, the public side of a beat: the
 * range, both fighters' health and Bread, and the picks the opponent has *revealed* so far. It
 * never sees the opponent's pick for the beat being planned (the view has no field for it), so it
 * cannot read a choice, only habits.
 *
 * - Easy: two beats in three any option at all, else the best answer to an opponent who picks at random.
 * - Normal: one of the options close to the best answer to a random opponent (some variety).
 * - Hard: counts the opponent's revealed picks at this range and after its previous pick, and plays
 *   the best answer to that estimate (usually; now and then the second best, to stay hard to read).
 *
 * Integers only, and the dice are a hash of the match's salt, the beat and the seat: the same view
 * always gives the same pick, on every machine.
 */

import { OPTION_COUNT, resolveBeat, valueFor } from './rules.js';
import { followAt, habitAt, type TacticsState } from './state.js';

export const LEVELS = 3;

/** What a seat may know when it plans a beat. */
export interface SeatView {
  readonly seat: number;
  readonly band: number;
  /** Fighter indexes, mine first. */
  readonly fighters: readonly [number, number];
  readonly hp: readonly [number, number];
  readonly meter: readonly [number, number];
  /** The opponent's revealed picks at this band, and after its last revealed pick (8 counts each). */
  readonly foeHabit: readonly number[];
  readonly foeFollow: readonly number[];
  /** Beat number in the match, and the dice for this beat and seat. */
  readonly beats: number;
  readonly dice: number;
}

/** A 32-bit mix (integers only). */
export function mix32(a: number, b: number): number {
  let h = Math.imul((a ^ 0x9e3779b9) >>> 0, 0x85ebca6b) ^ Math.imul((b + 0x7f4a7c15) >>> 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

/** The public view of `seat` (fighters, health and Bread from the fight). */
export function seatView(ts: TacticsState, seat: number, fighters: readonly [number, number], hp: readonly [number, number], meter: readonly [number, number]): SeatView {
  const foe = 1 - seat;
  const foeHabit: number[] = [];
  const foeFollow: number[] = [];
  const prev = ts.prev[foe]!;
  for (let o = 0; o < OPTION_COUNT; o++) {
    foeHabit.push(ts.habit[habitAt(foe, ts.band, o)]!);
    foeFollow.push(prev >= 0 ? ts.follow[followAt(foe, prev, o)]! : 0);
  }
  return {
    seat,
    band: ts.band,
    fighters: [fighters[seat]!, fighters[foe]!],
    hp: [hp[seat]!, hp[foe]!],
    meter: [meter[seat]!, meter[foe]!],
    foeHabit,
    foeFollow,
    beats: ts.beats,
    dice: mix32(mix32(ts.salt, ts.beats), seat),
  };
}

/** How good each of my options is against each of the opponent's: `table[mine][theirs]`. */
export function payoffTable(v: SeatView): number[][] {
  const table: number[][] = [];
  const meter: [number, number] = [v.meter[0], v.meter[1]];
  for (let a = 0; a < OPTION_COUNT; a++) {
    const row: number[] = [];
    for (let b = 0; b < OPTION_COUNT; b++) row.push(valueFor(resolveBeat(v.band, a, b, v.fighters, meter), 0, v.fighters));
    table.push(row);
  }
  return table;
}

/** Expected value of each option against an opponent who picks with these weights. */
export function expected(table: readonly (readonly number[])[], weights: readonly number[]): number[] {
  return table.map((row) => row.reduce((sum, value, b) => sum + value * weights[b]!, 0));
}

/** The weights Hard reads off the opponent's habits: counts plus one, the follow-ups doubled. */
export function readHabits(v: SeatView): number[] {
  return v.foeHabit.map((n, o) => 1 + n + 2 * v.foeFollow[o]!);
}

const UNIFORM: readonly number[] = Object.freeze(new Array<number>(OPTION_COUNT).fill(1));

/** Index of the best value; ties go to the dice. */
function best(values: readonly number[], dice: number, skip = -1): number {
  let at = -1;
  let top = -Infinity;
  let ties = 0;
  for (let i = 0; i < values.length; i++) {
    if (i === skip) continue;
    const v = values[i]!;
    if (v > top) {
      top = v;
      at = i;
      ties = 1;
    } else if (v === top) {
      ties++;
      if (mix32(dice, i) % ties === 0) at = i;
    }
  }
  return at;
}

/**
 * A mixed strategy for the beat by fictitious play: both sides answer each other's history
 * `rounds` times; the counts of my answers are the mix (integers; a fixed number of rounds).
 */
export function mixFor(table: readonly (readonly number[])[], rounds = 96): number[] {
  const n = table.length;
  const mine = new Array<number>(n).fill(0);
  const theirs = new Array<number>(n).fill(0);
  let a = 0;
  let b = 0;
  for (let it = 0; it < rounds; it++) {
    mine[a]!++;
    theirs[b]!++;
    let top = -Infinity;
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let j = 0; j < n; j++) v += table[i]![j]! * theirs[j]!;
      if (v > top) {
        top = v;
        a = i;
      }
    }
    // The opponent's table is the same game from the other side: it wants my value low.
    let low = Infinity;
    for (let j = 0; j < n; j++) {
      let v = 0;
      for (let i = 0; i < n; i++) v += table[i]![j]! * mine[i]!;
      if (v < low) {
        low = v;
        b = j;
      }
    }
  }
  return mine;
}

/** Draws an index with probability proportional to `weights` (integers). */
export function draw(weights: readonly number[], dice: number): number {
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return 0;
  let r = dice % total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i]!;
    if (r < 0) return i;
  }
  return weights.length - 1;
}

/** Revealed picks Hard wants before it trusts its read of the opponent at a range. */
export const READ_AFTER = 4;

/** The bot's pick for a beat at `level` (0 Easy, 1 Normal, 2 Hard). */
export function botPick(v: SeatView, level: number): number {
  const dice = v.dice;
  const table = payoffTable(v);
  if (level <= 0) {
    // Easy: two beats in three anything at all, else the plain best answer to a random opponent.
    if (dice % 3 !== 0) return (dice >>> 8) % OPTION_COUNT;
    return best(expected(table, UNIFORM), dice >>> 4);
  }
  if (level === 1) {
    // Normal: a sound mix for the beat most of the time, the obvious answer the rest (a habit to read).
    if ((dice >>> 3) % 5 === 0) return best(expected(table, UNIFORM), dice >>> 6);
    return draw(mixFor(table), dice >>> 9);
  }
  // Hard: with enough of the opponent's picks seen at this range, the best answer to them.
  const seen = v.foeHabit.reduce((sum, n) => sum + n, 0);
  if (seen < READ_AFTER) return draw(mixFor(table), dice >>> 9);
  const ev = expected(table, readHabits(v));
  const first = best(ev, dice >>> 5);
  // One beat in six the sound mix instead, so its own habits do not become a tell.
  if ((dice >>> 11) % 6 === 0) return draw(mixFor(table), dice >>> 14);
  return first;
}

/** Frames a bot of `level` thinks before it locks in (it never waits on the opponent). */
export function thinkFrames(level: number, dice: number): number {
  const base = level <= 0 ? 100 : level === 1 ? 70 : 50;
  return base + ((dice >>> 17) % 40);
}
