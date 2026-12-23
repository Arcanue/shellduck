/**
 * The first-launch how-to-play: five short steps in the training room (move, strike, Brace, throw,
 * special). Each step sets the dummy, says what to do in the words of the control scheme the
 * terminal has (hold where key releases are reported, taps elsewhere), and moves on by itself once
 * the player has done it. Progress is three counters in the room, so it saves and replays like the
 * rest of the state.
 */

import { BRACE_FRAMES, PERFECT_FRAMES, Slot, St } from '../data.js';
import { Ev, type Fight } from '../state.js';
import { Dummy, type TrainingRoom } from './room.js';

export const LESSON_STEPS = 5;
/** `TrainingRoom.lesson` once every step is done. */
export const LESSON_DONE = LESSON_STEPS + 1;

export const Step = Object.freeze({ MOVE: 1, STRIKE: 2, BRACE: 3, THROW: 4, SPECIAL: 5 } as const);

/** Frames of walking each way the first step asks for. */
export const WALK_FRAMES = 20;
/** Braced strikes the third step asks for. */
export const BRACES = 2;
/** Different specials the fifth step asks for. */
export const SPECIALS = 2;

/** What the dummy does during a step. */
export function lessonDummy(step: number): number {
  if (step === Step.BRACE) return Dummy.STRIKE;
  if (step === Step.THROW) return Dummy.GUARD;
  return Dummy.STAND;
}

/** Starts a step: the dummy set for it, the counters cleared. */
export function beginStep(r: TrainingRoom, step: number): void {
  r.lesson = step;
  r.la = 0;
  r.lb = 0;
  r.lc = 0;
  r.dummy = lessonDummy(step);
  r.atkT = 0;
  r.atkN = 0;
}

export interface LessonCard {
  readonly title: string;
  /** What to do, a line or two. */
  readonly how: readonly string[];
  /** The goals, each ticked when done. */
  readonly goals: readonly (readonly [label: string, done: boolean])[];
}

function bits(n: number): number {
  let c = 0;
  for (let v = n; v !== 0; v &= v - 1) c++;
  return c;
}

/** The text of the step the room is on. `release`: the terminal reports key releases (the hold scheme). */
export function lessonCard(r: TrainingRoom, release: boolean): LessonCard {
  switch (r.lesson) {
    case Step.MOVE:
      return {
        title: 'MOVE',
        how: release
          ? ['Hold D to walk forward, hold A to walk back.', 'Tap W to jump.']
          : ['This terminal sends no key releases: tap D to start walking, tap D again (or S) to stop.', 'A walks back the same way. Tap W to jump.'],
        goals: [
          ['Walk forward', r.la >= WALK_FRAMES],
          ['Walk back', r.lb >= WALK_FRAMES],
          ['Jump', r.lc >= 1],
        ],
      };
    case Step.STRIKE:
      return {
        title: 'STRIKE',
        how: ['Walk up to the dummy. F is Light: fast and short. G is Heavy: slower, hurts more.', 'Light chains into Heavy: try F then G.'],
        goals: [
          ['Land a Light', r.la >= 1],
          ['Land a Heavy', r.lb >= 1],
        ],
      };
    case Step.BRACE:
      return {
        title: 'BRACE',
        how: release
          ? [`The dummy swings on a rhythm. Tap T just before it lands: within ${PERFECT_FRAMES} frames is a Perfect Brace.`, 'Holding T keeps guarding, but only a fresh tap can be Perfect.']
          : [`The dummy swings on a rhythm. Tap T just before it lands: within ${PERFECT_FRAMES} frames is a Perfect Brace.`, `A tap guards for ${BRACE_FRAMES} frames; tap again for the next swing.`],
        goals: [
          [`Brace ${BRACES} strikes`, r.la >= BRACES],
          ['A Perfect Brace (bonus)', r.lb >= 1],
        ],
      };
    case Step.THROW:
      return {
        title: 'THROW',
        how: ['Now the dummy Braces: strikes bounce off it. Throws beat Brace.', 'Walk right up and press F and G together (or R) to throw it.'],
        goals: [['Throw the Bracing dummy', r.la >= 1]],
      };
    case Step.SPECIAL:
      return {
        title: 'SPECIAL',
        how: ['H is Special. With a direction it is a different one: H alone, then', 'forward + H, back + H or S + H. With Bread, H + T is the EX version.'],
        goals: [[`Use ${SPECIALS} different specials`, bits(r.la) >= SPECIALS]],
      };
    default:
      return {
        title: 'LESSON COMPLETE',
        how: ['You can move, strike, Brace, throw and use specials. The Arcade awaits.', 'P opens the training menu: dummy, hitboxes, frame data, move list.'],
        goals: [],
      };
  }
}

/** Whether the step the room is on is done. */
export function stepDone(r: TrainingRoom): boolean {
  switch (r.lesson) {
    case Step.MOVE:
      return r.la >= WALK_FRAMES && r.lb >= WALK_FRAMES && r.lc >= 1;
    case Step.STRIKE:
      return r.la >= 1 && r.lb >= 1;
    case Step.BRACE:
      return r.la >= BRACES;
    case Step.THROW:
      return r.la >= 1;
    case Step.SPECIAL:
      return bits(r.la) >= SPECIALS;
    default:
      return false;
  }
}

/** Moves the lesson on by the frame just stepped (called after the room's own readouts). */
export function lessonStep(r: TrainingRoom, f: Fight): void {
  if (r.lesson < Step.MOVE || r.lesson > LESSON_STEPS) return;
  const me = f.p[0]!;
  const cap = (v: number): number => Math.min(0xffff, v + 1);
  switch (r.lesson) {
    case Step.MOVE:
      if (me.st === St.STAND && me.walk === 1) r.la = cap(r.la);
      if (me.st === St.STAND && me.walk === -1) r.lb = cap(r.lb);
      break;
    case Step.SPECIAL: {
      const started = me.st === St.ATTACK && (r.prevSt[0] !== St.ATTACK || me.t < r.prevT[0]!);
      // The input counts (forward, back, down), whether or not the fighter has a move for each.
      if (started && me.slot >= Slot.SN && me.slot <= Slot.ED) r.la |= 1 << ((me.slot - Slot.SN) & 3);
      break;
    }
    default:
      break;
  }
  for (const e of f.ev) {
    const code = e & 255;
    const who = (e >> 8) & 255;
    if (who !== 0) continue;
    if (r.lesson === Step.MOVE && code === Ev.JUMP) r.lc = cap(r.lc);
    else if (r.lesson === Step.STRIKE && code === Ev.HIT) {
      if (me.slot === Slot.L || me.slot === Slot.AL) r.la = cap(r.la);
      else if (me.slot === Slot.H || me.slot === Slot.AH || me.slot === Slot.DH) r.lb = cap(r.lb);
    } else if (r.lesson === Step.BRACE && (code === Ev.GUARD || code === Ev.PERFECT)) {
      r.la = cap(r.la);
      if (code === Ev.PERFECT) r.lb = cap(r.lb);
    } else if (r.lesson === Step.THROW && code === Ev.GRAB) r.la = cap(r.la);
  }
  if (stepDone(r)) beginStep(r, r.lesson + 1);
}
