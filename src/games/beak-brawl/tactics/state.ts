/**
 * Tactics mode's own state: the beat clock, the two secret picks, the last reveal and what each
 * side has shown of its habits. It lives in BrawlState `ext` (modes.ts `ModeExt`) beside the fight,
 * whose health, Bread, rounds and fighters it shares with Versus, and goes into the snapshot as
 * bytes (`saveTactics`, `loadTactics`).
 *
 * Choosing and revealing are separate: `locked` says a seat has committed, `choice` holds the pick,
 * and only the reveal (phase REVEAL onwards) makes it public. Over LAN a seat can be locked with its
 * pick still unknown (`Lock.HIDDEN`, the commit of a commit-reveal); the beat waits for both picks.
 */

import type { ModeExt } from '../modes.js';
import { BAND_COUNT, Band, OPTION_COUNT } from './rules.js';

export const TACTICS_KIND = 'tactics';

/** Phases of a Tactics match. */
export const TP = Object.freeze({ INTRO: 0, PLAN: 1, REVEAL: 2, ACT: 3, KO: 4, END: 5 } as const);
export const TP_COUNT = 6;

/** A seat's commitment. */
export const Lock = Object.freeze({ NONE: 0, KNOWN: 1, HIDDEN: 2 } as const);

/** Frames of each phase (60 a second). */
export const INTRO_FRAMES = 84;
export const INTRO_FIGHT_AT = 54;
/** Planning time a beat: long enough for a model's answer (provider.ts PROVIDER_TIMEOUT_MS is 15 s). */
export const PLAN_FRAMES = 20 * 60;
export const REVEAL_FRAMES = 42;
export const ACT_FRAMES = 66;
/** The frame of the act on which the blows land. */
export const IMPACT = 30;
export const KO_FRAMES = 120;
/** Beats in a round before the clock ends it (the healthier fighter wins it). */
export const ROUND_BEATS = 20;

/** Fields of the last beat, for the reveal line and the log. */
export const Last = Object.freeze({
  VALID: 0,
  A: 1,
  B: 2,
  BAND: 3,
  AFTER: 4,
  WHY: 5,
  DMG0: 6,
  DMG1: 7,
  FATE0: 8,
  FATE1: 9,
  EDGE: 10,
  LEVEL0: 11,
  LEVEL1: 12,
  CONTACT: 13,
  /** 1 when a pick was made by the clock running out. */
  TIMED0: 14,
  TIMED1: 15,
} as const);
export const LAST_FIELDS = 16;

/** Habit counters stop here and halve. */
export const HABIT_CAP = 250;

export interface TacticsState extends ModeExt {
  readonly kind: typeof TACTICS_KIND;
  phase: number;
  /** Frames in the phase. */
  t: number;
  /** Beat of the round, from 1, and beats played in the match. */
  beat: number;
  beats: number;
  band: number;
  /** Planning frames left this beat. */
  planLeft: number;
  locked: [number, number];
  /** The picks (-1: none yet). Secret until the reveal. */
  choice: [number, number];
  /** Each seat's highlighted option (keys and the clock's default), and the option under its pointer. */
  cursor: [number, number];
  hover: [number, number];
  /** The last beat (`Last` fields). */
  readonly last: Int16Array;
  /** Picks shown so far, per seat: by band (`habit`) and by the seat's previous pick (`follow`). */
  readonly habit: Uint8Array;
  readonly follow: Uint8Array;
  /** Each seat's last revealed pick (-1 before the first). */
  prev: [number, number];
  /** Beats a seat let the clock pick for it. */
  timeouts: [number, number];
  /** The match's own number for the bots' dice (from the match seed). */
  salt: number;
  /** Where the fighters stood (sub-units) when the beat's action began. */
  from: [number, number];
}

export function newTactics(): TacticsState {
  return {
    kind: TACTICS_KIND,
    phase: TP.INTRO,
    t: 0,
    beat: 1,
    beats: 0,
    band: Band.MID,
    planLeft: PLAN_FRAMES,
    locked: [Lock.NONE, Lock.NONE],
    choice: [-1, -1],
    cursor: [0, 0],
    hover: [-1, -1],
    last: new Int16Array(LAST_FIELDS),
    habit: new Uint8Array(2 * BAND_COUNT * OPTION_COUNT),
    follow: new Uint8Array(2 * OPTION_COUNT * OPTION_COUNT),
    prev: [-1, -1],
    timeouts: [0, 0],
    salt: 0,
    from: [0, 0],
  };
}

export function habitAt(seat: number, band: number, opt: number): number {
  return (seat * BAND_COUNT + band) * OPTION_COUNT + opt;
}
export function followAt(seat: number, prev: number, opt: number): number {
  return (seat * OPTION_COUNT + prev) * OPTION_COUNT + opt;
}

/** Counts a revealed pick into a seat's habits (halving a row that reaches the cap). */
export function countHabit(ts: TacticsState, seat: number, band: number, opt: number): void {
  const bump = (arr: Uint8Array, at: number, rowStart: number): void => {
    if (arr[at]! >= HABIT_CAP) for (let i = rowStart; i < rowStart + OPTION_COUNT; i++) arr[i] = arr[i]! >> 1;
    arr[at]!++;
  };
  bump(ts.habit, habitAt(seat, band, opt), habitAt(seat, band, 0));
  const prev = ts.prev[seat]!;
  if (prev >= 0) bump(ts.follow, followAt(seat, prev, opt), followAt(seat, prev, 0));
  ts.prev[seat] = opt;
}

// ─── Bytes ───────────────────────────────────────────────────────────────────────────────────────

const MAGIC = 0x7a;
const VERSION = 1;
/** Fixed size: head, then the last beat, the habits and the follow-ups. */
const HEAD = 38;
export const TACTICS_BYTES = HEAD + LAST_FIELDS * 2 + 2 * BAND_COUNT * OPTION_COUNT + 2 * OPTION_COUNT * OPTION_COUNT;

export function saveTactics(ts: TacticsState): Uint8Array {
  const out = new Uint8Array(TACTICS_BYTES);
  const dv = new DataView(out.buffer);
  out[0] = MAGIC;
  out[1] = VERSION;
  out[2] = ts.phase;
  dv.setUint16(3, ts.t, true);
  out[5] = ts.beat;
  dv.setUint16(6, ts.beats, true);
  out[8] = ts.band;
  dv.setUint16(9, ts.planLeft, true);
  for (let p = 0; p < 2; p++) {
    out[11 + p] = ts.locked[p]!;
    out[13 + p] = ts.choice[p]! + 1;
    out[15 + p] = ts.cursor[p]!;
    out[17 + p] = ts.hover[p]! + 1;
    out[19 + p] = ts.prev[p]! + 1;
    dv.setUint16(21 + p * 2, ts.timeouts[p]!, true);
  }
  dv.setUint32(25, ts.salt >>> 0, true);
  out[29] = 0;
  dv.setInt32(30, ts.from[0], true);
  dv.setInt32(34, ts.from[1], true);
  for (let i = 0; i < LAST_FIELDS; i++) dv.setInt16(HEAD + i * 2, ts.last[i]!, true);
  out.set(ts.habit, HEAD + LAST_FIELDS * 2);
  out.set(ts.follow, HEAD + LAST_FIELDS * 2 + ts.habit.length);
  return out;
}

function bad(what: string): never {
  throw new RangeError(`beak-brawl tactics: bad ${what}`);
}

/** Reads what `saveTactics` wrote; refuses anything it could not have. */
export function loadTactics(bytes: Uint8Array): TacticsState {
  if (bytes.length !== TACTICS_BYTES) bad('length');
  if (bytes[0] !== MAGIC || bytes[1] !== VERSION) bad('header');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byte = (at: number, max: number, what: string): number => {
    const v = bytes[at]!;
    if (v > max) bad(what);
    return v;
  };
  const ts = newTactics();
  ts.phase = byte(2, TP_COUNT - 1, 'phase');
  ts.t = dv.getUint16(3, true);
  ts.beat = byte(5, 255, 'beat');
  if (ts.beat < 1 || ts.beat > ROUND_BEATS) bad('beat');
  ts.beats = dv.getUint16(6, true);
  ts.band = byte(8, BAND_COUNT - 1, 'band');
  ts.planLeft = dv.getUint16(9, true);
  if (ts.planLeft > PLAN_FRAMES) bad('clock');
  for (let p = 0; p < 2; p++) {
    ts.locked[p] = byte(11 + p, Lock.HIDDEN, 'lock');
    ts.choice[p] = byte(13 + p, OPTION_COUNT, 'choice') - 1;
    ts.cursor[p] = byte(15 + p, OPTION_COUNT - 1, 'cursor');
    ts.hover[p] = byte(17 + p, OPTION_COUNT, 'hover') - 1;
    ts.prev[p] = byte(19 + p, OPTION_COUNT, 'previous pick') - 1;
    ts.timeouts[p] = dv.getUint16(21 + p * 2, true);
    // A known lock has a pick; no lock has none.
    if ((ts.locked[p] === Lock.KNOWN) !== (ts.choice[p]! >= 0) && ts.locked[p] !== Lock.HIDDEN) bad('lock');
  }
  ts.salt = dv.getUint32(25, true);
  if (bytes[29] !== 0) bad('padding');
  ts.from = [dv.getInt32(30, true), dv.getInt32(34, true)];
  if (ts.from[0] < 0 || ts.from[1] < ts.from[0] || ts.from[1] > 0xffff00) bad('position');
  for (let i = 0; i < LAST_FIELDS; i++) ts.last[i] = dv.getInt16(HEAD + i * 2, true);
  ts.habit.set(bytes.subarray(HEAD + LAST_FIELDS * 2, HEAD + LAST_FIELDS * 2 + ts.habit.length));
  ts.follow.set(bytes.subarray(HEAD + LAST_FIELDS * 2 + ts.habit.length));
  for (const v of ts.habit) if (v > HABIT_CAP) bad('habit');
  for (const v of ts.follow) if (v > HABIT_CAP) bad('habit');
  return ts;
}
