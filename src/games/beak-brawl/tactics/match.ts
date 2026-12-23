/**
 * The moves of a Tactics match that are not about frames: lock a pick, reveal a beat, land it on the
 * fight, end a round, end the match. step.ts calls them at the right frames and animates between;
 * the tournament (`playTacticsMatch`) calls them back to back. Both reach the same results.
 *
 * Health, Bread, rounds won and the counters of the result card live in the fight (state.ts
 * `Fight`), the same fields Versus uses, so the HUD, the result card and the events work unchanged.
 */

import { MAX_HEALTH, ROUNDS_TO_WIN } from '../data.js';
import { Ev, newFight, type Fight } from '../state.js';
import { botPick, mix32, seatView, thinkFrames, type SeatView } from './bot.js';
import { Fate, Kind, METER_CAP, OPTION_COUNT, resolveBeat, specialLevel, type Outcome } from './rules.js';
import { Last, Lock, PLAN_FRAMES, ROUND_BEATS, TP, countHabit, newTactics, type TacticsState } from './state.js';

/** An event for sound and counters, packed the way state.ts `Ev` codes are. */
export function emit(f: Fight, code: number, player: number, arg = 0): void {
  f.ev.push(code | (player << 8) | (arg << 16));
}

/** Locks `opt` in for `seat` during planning. False when it is not the time or the seat is locked. */
export function lockIn(ts: TacticsState, seat: number, opt: number, timed = false): boolean {
  if (ts.phase !== TP.PLAN || seat < 0 || seat > 1 || opt < 0 || opt >= OPTION_COUNT) return false;
  if (ts.locked[seat] === Lock.KNOWN) return false;
  if (ts.locked[seat] === Lock.HIDDEN && ts.choice[seat]! >= 0) return false;
  // A hidden commitment is completed by its reveal; otherwise this is the commitment itself.
  if (ts.locked[seat] === Lock.NONE) ts.locked[seat] = Lock.KNOWN;
  ts.choice[seat] = opt;
  ts.cursor[seat] = opt;
  ts.last[Last.TIMED0 + seat] = timed ? 1 : 0;
  if (timed) ts.timeouts[seat]!++;
  return true;
}

/** Commits `seat` without saying what (the commit of a commit-reveal over LAN). */
export function commitHidden(ts: TacticsState, seat: number): boolean {
  if (ts.phase !== TP.PLAN || seat < 0 || seat > 1 || ts.locked[seat] !== Lock.NONE) return false;
  ts.locked[seat] = Lock.HIDDEN;
  return true;
}

/** Both picks are in and known: the beat can be revealed. */
export function readyToReveal(ts: TacticsState): boolean {
  return ts.choice[0]! >= 0 && ts.choice[1]! >= 0 && ts.locked[0] !== Lock.NONE && ts.locked[1] !== Lock.NONE;
}

/** The public view of `seat` in the match on `f`. */
export function viewOf(ts: TacticsState, f: Fight, seat: number): SeatView {
  return seatView(ts, seat, f.who, [f.p[0].hp, f.p[1].hp], [f.p[0].meter, f.p[1].meter]);
}

/** The pick a bot of `level` makes for `seat` this beat. */
export function botChoice(ts: TacticsState, f: Fight, seat: number, level: number): number {
  return botPick(viewOf(ts, f, seat), level);
}

/** Frames into planning at which a bot of `level` in `seat` locks in this beat. */
export function botLockAt(ts: TacticsState, seat: number, level: number): number {
  return thinkFrames(level, mix32(mix32(ts.salt ^ 0x5eed, ts.beats), seat));
}

/** A fresh beat: planning, nobody locked. */
export function startPlanning(ts: TacticsState): void {
  ts.phase = TP.PLAN;
  ts.t = 0;
  ts.planLeft = PLAN_FRAMES;
  ts.locked = [Lock.NONE, Lock.NONE];
  ts.choice = [-1, -1];
}

/** The clock ran out: whoever has not picked plays its highlighted option. */
export function timeUp(ts: TacticsState): void {
  for (let seat = 0; seat < 2; seat++) {
    if (ts.choice[seat]! < 0 && ts.locked[seat] !== Lock.HIDDEN) lockIn(ts, seat, ts.cursor[seat]!, true);
  }
}

/** The outcome of the beat on the table now (both picks known). */
export function outcomeOf(ts: TacticsState, f: Fight): Outcome {
  return resolveBeat(ts.band, ts.choice[0]!, ts.choice[1]!, f.who, [f.p[0].meter, f.p[1].meter]);
}

/** Reveals the beat: the picks become public, the outcome is written down, habits are counted. */
export function reveal(ts: TacticsState, f: Fight): Outcome {
  const o = outcomeOf(ts, f);
  const L = ts.last;
  L[Last.VALID] = 1;
  L[Last.A] = ts.choice[0]!;
  L[Last.B] = ts.choice[1]!;
  L[Last.BAND] = ts.band;
  L[Last.AFTER] = o.band;
  L[Last.WHY] = o.why;
  L[Last.DMG0] = o.damage[0];
  L[Last.DMG1] = o.damage[1];
  L[Last.FATE0] = o.fate[0];
  L[Last.FATE1] = o.fate[1];
  L[Last.EDGE] = o.edge;
  L[Last.LEVEL0] = specialLevel(f.p[0].meter);
  L[Last.LEVEL1] = specialLevel(f.p[1].meter);
  L[Last.CONTACT] = o.contact;
  countHabit(ts, 0, ts.band, ts.choice[0]!);
  countHabit(ts, 1, ts.band, ts.choice[1]!);
  ts.phase = TP.REVEAL;
  ts.t = 0;
  return o;
}

/** Lands a revealed beat on the fight: health, Bread, counters, events. */
export function land(ts: TacticsState, f: Fight, o: Outcome): void {
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    me.hp = Math.max(0, me.hp - o.damage[p]!);
    me.meter = Math.max(0, Math.min(METER_CAP, me.meter - o.cost[p]! + o.gain[p]!));
    const dealt = o.damage[1 - p]!;
    if (dealt > 0) {
      me.hitsLanded++;
      me.damageDealt += dealt;
      if (o.acts[p]!.kind === Kind.THROW) me.throwsLanded++;
    }
    if (o.fate[1 - p] === Fate.COUNTER || o.fate[1 - p] === Fate.PARRIED) me.counters++;
    if (o.fate[p] === Fate.BLOCKED) me.perfects++;
    // Beats in a row that landed something: the result card's "best combo".
    if (dealt > 0) me.combo++;
    else me.combo = 0;
    me.maxCombo = Math.max(me.maxCombo, me.combo);
  }
  ts.band = o.band;
  ts.beats++;
  // Sounds: what landed, from the side of whoever did it.
  for (let p = 0; p < 2; p++) {
    const fate = o.fate[1 - p];
    if (o.cost[p]! > 0) emit(f, o.cost[p]! >= METER_CAP ? Ev.SUPER : Ev.EX, p);
    if (fate === Fate.THROWN) emit(f, Ev.SLAM, p);
    else if (fate === Fate.HIT || fate === Fate.COUNTER || fate === Fate.TRADE || fate === Fate.ARMORED) emit(f, fate === Fate.ARMORED ? Ev.ARMOR : Ev.HIT, p);
    else if (fate === Fate.PUNISHED || fate === Fate.PARRIED) emit(f, Ev.PARRY, 1 - p);
    if (o.fate[p] === Fate.BLOCKED) emit(f, Ev.PERFECT, p);
  }
}

/** After a beat: 0 or 1 won the round, 2 a draw, -1 the round goes on. */
export function roundResult(ts: TacticsState, f: Fight): number {
  const a = f.p[0].hp;
  const b = f.p[1].hp;
  if (a === 0 || b === 0) return a === 0 && b === 0 ? 2 : a === 0 ? 1 : 0;
  if (ts.beat >= ROUND_BEATS) return a === b ? 2 : a > b ? 0 : 1;
  return -1;
}

/** Ends the round: the KO phase with its winner, a win counted (both, for a draw). */
export function endRound(ts: TacticsState, f: Fight, winner: number): void {
  const timeUpEnd = f.p[0].hp > 0 && f.p[1].hp > 0;
  f.roundWinner = winner;
  f.timeUp = timeUpEnd ? 1 : 0;
  if (winner === 2) {
    f.p[0].wins++;
    f.p[1].wins++;
  } else f.p[winner]!.wins++;
  emit(f, timeUpEnd ? Ev.TIME_UP : Ev.KO, winner === 2 ? 0 : winner, winner);
  ts.phase = TP.KO;
  ts.t = 0;
}

/** After the KO: the match is over (returns true) or the next round starts at mid with full health. */
export function afterRound(ts: TacticsState, f: Fight): boolean {
  const a = f.p[0].wins >= ROUNDS_TO_WIN;
  const b = f.p[1].wins >= ROUNDS_TO_WIN;
  if (a || b) {
    f.winner = a && b ? 2 : a ? 0 : 1;
    emit(f, Ev.MATCH, 0, f.winner);
    ts.phase = TP.END;
    ts.t = 0;
    return true;
  }
  f.round++;
  for (const me of f.p) {
    me.hp = MAX_HEALTH;
    me.combo = 0;
  }
  ts.beat = 1;
  ts.band = 1;
  ts.phase = TP.INTRO;
  ts.t = 0;
  return false;
}

/** The result of a match the tournament played. */
export interface TacticsMatchResult {
  readonly winner: number;
  readonly wins: readonly [number, number];
  readonly beats: number;
  /** Picks each seat made, by option. */
  readonly picks: readonly [readonly number[], readonly number[]];
}

/**
 * A whole match between two bots (or a bot and a scripted `pick`), beat after beat with no
 * animation: the tournament and the balance tests. `pick(seat, view)` may replace a seat's bot.
 */
export function playTacticsMatch(opts: {
  readonly seed: number;
  readonly fighters: readonly [number, number];
  readonly levels: readonly [number, number];
  readonly pick?: (seat: number, view: SeatView, ts: TacticsState) => number | undefined;
}): TacticsMatchResult {
  const f = newFight({ seed: opts.seed, stage: 0, fighters: opts.fighters, levels: opts.levels });
  const ts = newTactics();
  ts.salt = opts.seed >>> 0;
  const picks: [number[], number[]] = [new Array<number>(OPTION_COUNT).fill(0), new Array<number>(OPTION_COUNT).fill(0)];
  for (let guard = 0; guard < 400; guard++) {
    startPlanning(ts);
    for (let seat = 0; seat < 2; seat++) {
      const view = viewOf(ts, f, seat);
      const own = opts.pick?.(seat, view, ts);
      lockIn(ts, seat, own ?? botPick(view, opts.levels[seat]!));
    }
    picks[0][ts.choice[0]!]!++;
    picks[1][ts.choice[1]!]!++;
    const o = reveal(ts, f);
    land(ts, f, o);
    f.ev.length = 0;
    const r = roundResult(ts, f);
    if (r < 0) {
      ts.beat++;
      continue;
    }
    endRound(ts, f, r);
    if (afterRound(ts, f)) break;
  }
  return { winner: f.winner, wins: [f.p[0].wins, f.p[1].wins], beats: ts.beats, picks };
}
