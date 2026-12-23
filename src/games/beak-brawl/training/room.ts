/**
 * The training room's state: the dummy's setting and recording, what is shown over the fight, the
 * readouts (the last move's frame data, the last Brace, the input history) and the how-to-play
 * lesson's progress. It lives in the BrawlState (`ext`) and in its snapshot, all plain integers.
 */

import { FIGHTERS } from '../fighters.js';
import { STAGES } from '../data.js';
import type { ModeExt } from '../modes.js';

export const TRAINING_KIND = 'training';

/** What the dummy does. */
export const Dummy = Object.freeze({
  /** Stands still. */
  STAND: 0,
  /** Holds Brace: guards every strike (a throw still takes it). */
  GUARD: 1,
  /** Jumps on the spot, again and again. */
  JUMP: 2,
  /** Walks in and strikes on a rhythm: the Perfect Brace drill. */
  STRIKE: 3,
  /** Your keys drive the dummy while it records. */
  RECORD: 4,
  /** Plays the recording back, over and over. */
  PLAYBACK: 5,
} as const);
export const DUMMY_COUNT = 6;
export const DUMMY_NAMES: readonly string[] = Object.freeze(['Stand', 'Guard', 'Jump', 'Strike', 'Record', 'Playback']);

/** What is drawn over the fight (`show` bits). */
export const Show = Object.freeze({ HITBOXES: 1, FRAMES: 2, INPUTS: 4 } as const);

/** What is refilled (`refill`): health and Bread, health only, nothing. */
export const Refill = Object.freeze({ ALL: 0, HEALTH: 1, OFF: 2 } as const);
export const REFILL_NAMES: readonly string[] = Object.freeze(['Health + Bread', 'Health', 'Off']);

/** Longest recording: five seconds. */
export const REC_MAX = 300;
/** Frames between two playbacks of the recording. */
export const REC_GAP = 30;
/** Inputs kept in the history. */
export const HIST = 10;

/** How the last move went (`mvContact`). */
export const Contact = Object.freeze({ NONE: 0, GUARD: 1, HIT: 2, THROW: 3, WHIFF: 4 } as const);

/** The last Brace (`brKind`). */
export const BraceNote = Object.freeze({ NONE: 0, PERFECT: 1, EARLY: 2, HELD: 3, LATE: 4, ENDED: 5 } as const);

export interface TrainingRoom extends ModeExt {
  readonly kind: typeof TRAINING_KIND;
  /** The fighters and stage of the room (restarting the room keeps the rest). */
  me: number;
  foe: number;
  stage: number;
  dummy: number;
  show: number;
  refill: number;
  /** 1 while the dummy records your keys. */
  recording: number;
  /** The recording: buttons with left and right as back and forward (bit 2 back, bit 3 forward). */
  readonly rec: Uint8Array;
  recLen: number;
  recAt: number;
  /** The training card's highlight. */
  card: number;
  /** Frames each fighter has been free and unhurt (health comes back after a while). */
  readonly quiet: number[];
  /** The striking dummy's clock, and strikes thrown. */
  atkT: number;
  atkN: number;

  /** The last move of yours: its slot (-1 none) and fighter, how far the reading is, and what it met. */
  mvSlot: number;
  mvWho: number;
  /** 0 nothing, 1 the move is out, 2 it touched and both sides are being timed, 3 read. */
  mvState: number;
  mvContact: number;
  /** Frames since contact until you and the dummy were free again (0: not yet). */
  mvFree: number;
  mvFoeFree: number;
  mvCount: number;
  /** Advantage measured on the screen (dummy free minus you free), and whether there is one. */
  mvAdv: number;
  mvHasAdv: number;

  /** The last Brace against the dummy: what it was and by how many frames. */
  brKind: number;
  brN: number;

  /** Your inputs, newest first: buttons and frames held (up to 99). */
  readonly hist: Uint8Array;
  readonly histT: Uint8Array;
  histN: number;

  /** Last frame's state of both fighters (to see a move start, a Brace begin, a guard land). */
  readonly prevSt: number[];
  readonly prevT: number[];
  prevB: number;

  /** The how-to-play lesson: 0 off, 1 to 5 the steps, 6 done; and three counters for the step. */
  lesson: number;
  la: number;
  lb: number;
  lc: number;
}

export function newRoom(me: number, foe: number, stage: number, lesson: boolean): TrainingRoom {
  return {
    kind: TRAINING_KIND,
    me: clamp(me, FIGHTERS.length),
    foe: clamp(foe, FIGHTERS.length),
    stage: clamp(stage, STAGES.length),
    dummy: Dummy.STAND,
    show: Show.FRAMES | Show.INPUTS,
    refill: Refill.ALL,
    recording: 0,
    rec: new Uint8Array(REC_MAX),
    recLen: 0,
    recAt: 0,
    card: 0,
    quiet: [0, 0],
    atkT: 0,
    atkN: 0,
    mvSlot: -1,
    mvWho: 0,
    mvState: 0,
    mvContact: Contact.NONE,
    mvFree: 0,
    mvFoeFree: 0,
    mvCount: 0,
    mvAdv: 0,
    mvHasAdv: 0,
    brKind: BraceNote.NONE,
    brN: 0,
    hist: new Uint8Array(HIST),
    histT: new Uint8Array(HIST),
    histN: 0,
    prevSt: [0, 0],
    prevT: [0, 0],
    prevB: 0,
    lesson: lesson ? 1 : 0,
    la: 0,
    lb: 0,
    lc: 0,
  };
}

function clamp(v: number, n: number): number {
  return Number.isInteger(v) && v >= 0 && v < n ? v : 0;
}

// ─── Bytes ───────────────────────────────────────────────────────────────────────────────────────

const ROOM_VERSION = 1;

/** The fields in save order: [read, write] pairs over a cursor. Every field is an integer. */
type Io = {
  u8(v: number, max: number): number;
  u16(v: number, max: number): number;
  i16(v: number, min: number, max: number): number;
  bytes(a: Uint8Array): void;
};

function sync(io: Io, r: TrainingRoom): void {
  r.me = io.u8(r.me, FIGHTERS.length - 1);
  r.foe = io.u8(r.foe, FIGHTERS.length - 1);
  r.stage = io.u8(r.stage, STAGES.length - 1);
  r.dummy = io.u8(r.dummy, DUMMY_COUNT - 1);
  r.show = io.u8(r.show, 7);
  r.refill = io.u8(r.refill, 2);
  r.recording = io.u8(r.recording, 1);
  io.bytes(r.rec);
  r.recLen = io.u16(r.recLen, REC_MAX);
  r.recAt = io.u16(r.recAt, REC_MAX + REC_GAP);
  r.card = io.u8(r.card, 31);
  r.quiet[0] = io.u8(r.quiet[0]!, 255);
  r.quiet[1] = io.u8(r.quiet[1]!, 255);
  r.atkT = io.u16(r.atkT, 0xffff);
  r.atkN = io.u8(r.atkN, 255);
  r.mvSlot = io.i16(r.mvSlot, -1, 31);
  r.mvWho = io.u8(r.mvWho, FIGHTERS.length - 1);
  r.mvState = io.u8(r.mvState, 3);
  r.mvContact = io.u8(r.mvContact, 4);
  r.mvFree = io.u16(r.mvFree, 0xffff);
  r.mvFoeFree = io.u16(r.mvFoeFree, 0xffff);
  r.mvCount = io.u16(r.mvCount, 0xffff);
  r.mvAdv = io.i16(r.mvAdv, -999, 999);
  r.mvHasAdv = io.u8(r.mvHasAdv, 1);
  r.brKind = io.u8(r.brKind, 5);
  r.brN = io.u8(r.brN, 255);
  io.bytes(r.hist);
  io.bytes(r.histT);
  r.histN = io.u8(r.histN, HIST);
  for (let p = 0; p < 2; p++) {
    r.prevSt[p] = io.u8(r.prevSt[p]!, 255);
    r.prevT[p] = io.u16(r.prevT[p]!, 0xffff);
  }
  r.prevB = io.u8(r.prevB, 255);
  r.lesson = io.u8(r.lesson, 6);
  r.la = io.u16(r.la, 0xffff);
  r.lb = io.u16(r.lb, 0xffff);
  r.lc = io.u16(r.lc, 0xffff);
}

function measure(): number {
  let n = 1;
  sync(
    {
      u8: (v) => ((n += 1), v),
      u16: (v) => ((n += 2), v),
      i16: (v) => ((n += 2), v),
      bytes: (a) => {
        n += a.length;
      },
    },
    newRoom(0, 0, 0, false),
  );
  return n;
}

export const ROOM_BYTES = measure();

export function saveRoom(r: TrainingRoom): Uint8Array {
  const out = new Uint8Array(ROOM_BYTES);
  const dv = new DataView(out.buffer);
  out[0] = ROOM_VERSION;
  let at = 1;
  sync(
    {
      u8: (v) => ((out[at++] = v), v),
      u16: (v) => (dv.setUint16(at, v, true), (at += 2), v),
      i16: (v) => (dv.setInt16(at, v, true), (at += 2), v),
      bytes: (a) => {
        out.set(a, at);
        at += a.length;
      },
    },
    r,
  );
  return out;
}

function bad(what: string): never {
  throw new RangeError(`beak-brawl training room: bad ${what}`);
}

export function loadRoom(bytes: Uint8Array): TrainingRoom {
  if (bytes.length !== ROOM_BYTES || bytes[0] !== ROOM_VERSION) bad('header');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = newRoom(0, 0, 0, false);
  let at = 1;
  const check = (v: number, min: number, max: number): number => (v < min || v > max ? bad(`field at byte ${at}`) : v);
  sync(
    {
      u8: (_v, max) => check(bytes[at++]!, 0, max),
      u16: (_v, max) => {
        const v = check(dv.getUint16(at, true), 0, max);
        at += 2;
        return v;
      },
      i16: (_v, min, max) => {
        const v = check(dv.getInt16(at, true), min, max);
        at += 2;
        return v;
      },
      bytes: (a) => {
        a.set(bytes.subarray(at, at + a.length));
        at += a.length;
      },
    },
    r,
  );
  if (r.recAt > r.recLen + REC_GAP) bad('playback');
  return r;
}
