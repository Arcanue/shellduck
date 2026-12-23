/**
 * One frame of the training room: the dummy's buttons, the fight step, and what the readouts learn
 * from it. The room never ends a round: no clock, and a knockout is undone on the spot. Health comes
 * back once a fighter has been left alone for a moment, and the Bread Meter stays full if asked.
 */

import {
  B_BRACE,
  B_HEAVY,
  B_LEFT,
  B_LIGHT,
  B_RIGHT,
  B_UP,
  MAX_HEALTH,
  METER_MAX,
  PERFECT_FRAMES,
  BRACE_FRAMES,
  Phase,
  ROUND_FRAMES,
  SUB,
  Slot,
  St,
} from '../data.js';
import { reachOf } from '../bot.js';
import { stepFight } from '../sim.js';
import { Ev, defOf, type Fight } from '../state.js';
import { lessonStep } from './lesson.js';
import { BraceNote, Contact, Dummy, HIST, REC_GAP, REC_MAX, Refill, type TrainingRoom } from './room.js';

/** Frames a fighter must be left alone before its health comes back. */
export const REFILL_AFTER = 40;
/** The striking dummy's rests between strikes, in turn (so the timing cannot be learned by rhythm alone). */
export const STRIKE_RESTS: readonly number[] = Object.freeze([45, 62, 80]);
/** Frames after a move touched that the readout waits for both sides to be free. */
const READ_MAX = 240;

/** Left and right swapped when facing left: turns screen directions into back and forward, and back. */
export function relative(buttons: number, face: number): number {
  if (face > 0) return buttons;
  const lr = buttons & (B_LEFT | B_RIGHT);
  const swapped = (lr & B_LEFT ? B_RIGHT : 0) | (lr & B_RIGHT ? B_LEFT : 0);
  return (buttons & ~(B_LEFT | B_RIGHT)) | swapped;
}

/** Free to act: standing, Bracing, or about to jump. */
export function free(st: number): boolean {
  return st === St.STAND || st === St.GUARD || st === St.PREJUMP;
}

/** The dummy's buttons for this frame (moves the playback and the striking clock on). */
export function dummyButtons(r: TrainingRoom, f: Fight): number {
  if (f.phase !== Phase.FIGHT) return 0;
  const me = f.p[1]!;
  switch (r.dummy) {
    case Dummy.GUARD:
      return B_BRACE;
    case Dummy.JUMP:
      // A fresh press of Up whenever it stands: it jumps again on landing.
      return me.st === St.STAND && (f.frame & 1) === 0 ? B_UP : 0;
    case Dummy.STRIKE: {
      const def = defOf(f, 1);
      const light = def.moves[Slot.L]!;
      const gap = Math.abs(f.p[0]!.x - me.x) / SUB;
      const reach = reachOf(light, defOf(f, 0).halfWidth, false) - 2;
      if (me.st !== St.STAND) return 0;
      if (gap > reach) {
        r.atkT = 0;
        return relative(B_RIGHT, me.face);
      }
      r.atkT++;
      if (r.atkT < STRIKE_RESTS[r.atkN % STRIKE_RESTS.length]!) return 0;
      r.atkT = 0;
      r.atkN = (r.atkN + 1) & 255;
      // Every third strike is a Heavy: a longer wind-up to read.
      return r.atkN % 3 === 0 ? B_HEAVY : B_LIGHT;
    }
    case Dummy.PLAYBACK: {
      if (r.recLen === 0) return 0;
      const at = r.recAt;
      r.recAt = (r.recAt + 1) % (r.recLen + REC_GAP);
      return at < r.recLen ? relative(r.rec[at]!, me.face) : 0;
    }
    default:
      return 0;
  }
}

/** Ends a recording: the dummy plays it back from the start. */
export function stopRecording(r: TrainingRoom): void {
  r.recording = 0;
  r.recAt = 0;
  r.dummy = r.recLen > 0 ? Dummy.PLAYBACK : Dummy.STAND;
}

/** Starts a recording: from now on your keys drive the dummy, for up to REC_MAX frames. */
export function startRecording(r: TrainingRoom): void {
  r.recording = 1;
  r.recLen = 0;
  r.recAt = 0;
  r.rec.fill(0);
  r.dummy = Dummy.RECORD;
}

/** Undoes a knockout: the round goes on with both fighters' health back. */
function undoKnockout(f: Fight): void {
  if (f.phase !== Phase.KO) return;
  f.phase = Phase.FIGHT;
  f.phaseT = 0;
  f.roundWinner = 0;
  f.timeUp = 0;
  for (const me of f.p) {
    me.wins = 0;
    if (me.hp <= 0) me.hp = MAX_HEALTH;
  }
  // No knockout to report.
  for (let i = f.ev.length - 1; i >= 0; i--) {
    const code = f.ev[i]! & 255;
    if (code === Ev.KO || code === Ev.TIME_UP) f.ev.splice(i, 1);
  }
}

/** One frame of the room: `b0` is the player's buttons. */
export function stepRoom(r: TrainingRoom, f: Fight, b0: number): void {
  // No clock in the training room.
  f.timer = ROUND_FRAMES;
  let mine = b0;
  let theirs: number;
  if (r.recording === 1 && f.phase === Phase.FIGHT) {
    // Your keys drive the dummy, as if you stood where it stands: forward is towards you.
    const rel = relative(b0 & 0xff, f.p[0]!.face);
    r.rec[r.recLen] = rel;
    r.recLen++;
    theirs = relative(rel, f.p[1]!.face);
    mine = 0;
    if (r.recLen >= REC_MAX) stopRecording(r);
  } else {
    theirs = dummyButtons(r, f);
  }
  stepFight(f, mine, theirs);
  undoKnockout(f);
  observe(r, f, b0 & 0xff);
}

function noteInput(r: TrainingRoom, b: number): void {
  if (r.histN > 0 && r.hist[0] === b) {
    if (r.histT[0]! < 99) r.histT[0]!++;
    return;
  }
  r.hist.copyWithin(1, 0, HIST - 1);
  r.histT.copyWithin(1, 0, HIST - 1);
  r.hist[0] = b;
  r.histT[0] = 1;
  if (r.histN < HIST) r.histN++;
}

/** What the readouts learn from the frame just stepped. */
function observe(r: TrainingRoom, f: Fight, b0: number): void {
  const me = f.p[0]!;
  const foe = f.p[1]!;
  noteInput(r, b0);

  // The last move: its slot as soon as it starts, then what it met and the advantage after it.
  const started = me.st === St.ATTACK && (r.prevSt[0] !== St.ATTACK || me.t < r.prevT[0]!);
  if (started) {
    r.mvSlot = me.slot;
    r.mvWho = f.who[0];
    r.mvState = 1;
    r.mvContact = Contact.NONE;
    r.mvFree = 0;
    r.mvFoeFree = 0;
    r.mvCount = 0;
    r.mvHasAdv = 0;
    r.mvAdv = 0;
  } else if (r.mvState === 1 && me.st === St.ATTACK) {
    // A second press within the chord window may still turn the move into another one.
    r.mvSlot = me.slot;
  }
  if (r.mvState === 1) {
    if (me.st === St.ATTACK && me.touched !== 0) {
      r.mvContact = me.touched === 1 ? Contact.GUARD : me.touched === 2 ? Contact.HIT : Contact.THROW;
      r.mvState = 2;
      r.mvCount = 0;
    } else if (me.st !== St.ATTACK) {
      r.mvContact = Contact.WHIFF;
      r.mvState = 3;
    }
  } else if (r.mvState === 2) {
    r.mvCount++;
    if (r.mvFree === 0 && free(me.st)) r.mvFree = r.mvCount;
    if (r.mvFoeFree === 0 && free(foe.st)) r.mvFoeFree = r.mvCount;
    if (r.mvFree > 0 && r.mvFoeFree > 0) {
      r.mvAdv = Math.max(-999, Math.min(999, r.mvFoeFree - r.mvFree));
      r.mvHasAdv = 1;
      r.mvState = 3;
    } else if (r.mvCount >= READ_MAX) r.mvState = 3;
  }

  // The last Brace against the dummy.
  for (const e of f.ev) {
    const code = e & 255;
    const who = (e >> 8) & 255;
    if (code === Ev.PERFECT && who === 0) {
      r.brKind = BraceNote.PERFECT;
      r.brN = 0;
    } else if (code === Ev.GUARD && who === 0 && r.prevSt[0] === St.GUARD) {
      // The hit landed on the Brace's frame t (counted from 1): Perfect needs t <= PERFECT_FRAMES.
      const t = r.prevT[0]! + 1;
      if (t > BRACE_FRAMES) {
        r.brKind = BraceNote.HELD;
        r.brN = 0;
      } else {
        r.brKind = BraceNote.EARLY;
        r.brN = Math.min(255, t - PERFECT_FRAMES);
      }
    } else if (code === Ev.HIT && who === 1 && f.p[0]!.st !== St.THROWN) {
      if (r.prevSt[0] === St.GUARDREC) {
        r.brKind = BraceNote.ENDED;
        r.brN = Math.min(255, r.prevT[0]!);
      } else if (r.prevSt[0] !== St.HITSTUN && r.prevSt[0] !== St.AIRHIT) {
        r.brKind = BraceNote.LATE;
        r.brN = 0;
      }
    }
  }

  // Health back after a quiet moment; Bread kept full.
  for (let p = 0; p < 2; p++) {
    const it = f.p[p]!;
    r.quiet[p] = free(it.st) && it.combo === 0 ? Math.min(255, r.quiet[p]! + 1) : 0;
    if (r.refill !== Refill.OFF && r.quiet[p]! >= REFILL_AFTER && it.hp < MAX_HEALTH) it.hp = MAX_HEALTH;
  }
  if (r.refill === Refill.ALL) me.meter = METER_MAX;

  if (r.lesson > 0) lessonStep(r, f);

  r.prevSt[0] = me.st;
  r.prevSt[1] = foe.st;
  r.prevT[0] = Math.min(0xffff, me.t);
  r.prevT[1] = Math.min(0xffff, foe.t);
  r.prevB = b0;
}
