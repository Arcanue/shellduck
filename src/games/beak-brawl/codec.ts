/**
 * Saving, loading and hashing a fight: the other half of what a rollback session needs from the
 * simulation (sim.ts has the step).
 *
 * One visitor, `sync`, names every field of the state once with the range it may hold. Writing
 * walks it with a writer, reading with a reader that refuses anything out of range, so a save can
 * never miss a field the load expects and bytes from another machine can never put the simulation
 * into a state it could not have reached by its own rules (an index outside a table, a move slot
 * with no shot behind a live shot). The layout is fixed: every save of this version has the same
 * length, little-endian, and equal states give equal bytes, so the hash is a hash of the bytes.
 */

import { BOT_LEVEL_SLOTS, CEILING, INPUT_BUFFER, MAX_HEALTH, METER_MAX, Phase, ROUND_FRAMES, SLOT_COUNT, STAGES, STATE_COUNT, SUB, St, THROW_PROTECT, T_MAX } from './data.js';
import { FIGHTERS } from './fighters.js';
import { ANTI_AIR_KINDS, BANNER_FRAMES, FX_FIELDS, FX_LIFE, HABIT_MAX, OBS_FIELDS, OKI_KINDS, Obs, WAKE_KINDS, newFight, type Brain, type Fight, type Fighter, type Shot } from './state.js';

/** First byte of every save, then the layout version. */
const MAGIC = 0xbb;
export const FIGHT_CODEC_VERSION = 1;

/** A bot's act: buttons in the low byte, a move slot + 1 above it. */
const ACT_MAX = (SLOT_COUNT << 8) | 0xff;
/** Largest value a frame or match counter may hold. */
const BIG = 0x3fffffff;

/** A walk over the state: each call hands a field over and takes back the value to keep. */
interface Io {
  /** A signed 32-bit field within `min..max`. */
  n(v: number, min: number, max: number): number;
  /** A signed 16-bit field within `min..max`. */
  s(v: number, min: number, max: number): number;
  /** An unsigned byte, at most `max`. */
  b(v: number, max: number): number;
  /** Any unsigned 32-bit word. */
  u(v: number): number;
}

function syncFighter(io: Io, me: Fighter): void {
  me.x = io.n(me.x, 0, 160 * SUB);
  me.y = io.n(me.y, 0, CEILING);
  me.vx = io.n(me.vx, -8000, 8000);
  me.vy = io.n(me.vy, -8000, 8000);
  me.face = io.n(me.face, -1, 1);
  me.st = io.n(me.st, 0, STATE_COUNT - 1);
  me.t = io.n(me.t, 0, T_MAX);
  me.slot = io.n(me.slot, -1, SLOT_COUNT - 1);
  me.hitsDone = io.n(me.hitsDone, 0, 64);
  me.rehitT = io.n(me.rehitT, 0, 120);
  me.touched = io.n(me.touched, 0, 3);
  me.armor = io.n(me.armor, 0, 8);
  me.aerial = io.n(me.aerial, 0, 1);
  me.kara = io.n(me.kara, 0, 255);
  me.chain = io.n(me.chain, 0, 16);
  me.hp = io.n(me.hp, 0, MAX_HEALTH);
  me.meter = io.n(me.meter, 0, METER_MAX);
  me.stun = io.n(me.stun, 0, 600);
  me.kb = io.n(me.kb, -8000, 8000);
  me.airJumps = io.n(me.airJumps, 0, 4);
  me.floatT = io.n(me.floatT, 0, 600);
  me.airActs = io.n(me.airActs, 0, 1);
  me.combo = io.n(me.combo, 0, 99);
  me.juggle = io.n(me.juggle, 0, 99);
  me.throwProt = io.n(me.throwProt, 0, THROW_PROTECT);
  me.prev = io.n(me.prev, 0, 255);
  me.bufL = io.n(me.bufL, 0, INPUT_BUFFER + 1);
  me.bufH = io.n(me.bufH, 0, INPUT_BUFFER + 1);
  me.bufS = io.n(me.bufS, 0, INPUT_BUFFER + 1);
  me.bufB = io.n(me.bufB, 0, INPUT_BUFFER + 1);
  me.bufU = io.n(me.bufU, 0, INPUT_BUFFER + 1);
  me.dirS = io.n(me.dirS, 0, 3);
  me.dirH = io.n(me.dirH, 0, 1);
  me.walk = io.n(me.walk, -1, 1);
  me.wins = io.n(me.wins, 0, 9);
  me.hitsLanded = io.n(me.hitsLanded, 0, BIG);
  me.damageDealt = io.n(me.damageDealt, 0, BIG);
  me.perfects = io.n(me.perfects, 0, BIG);
  me.throwsLanded = io.n(me.throwsLanded, 0, BIG);
  me.counters = io.n(me.counters, 0, BIG);
  me.maxCombo = io.n(me.maxCombo, 0, 99);
}

function syncShot(io: Io, s: Shot): void {
  s.live = io.n(s.live, 0, 1);
  s.x = io.n(s.x, -32 * SUB, 192 * SUB);
  s.y = io.n(s.y, 0, 64 * SUB);
  s.vx = io.n(s.vx, -8000, 8000);
  s.life = io.n(s.life, 0, 600);
  s.hits = io.n(s.hits, 0, 64);
  s.rehitT = io.n(s.rehitT, 0, 120);
  s.slot = io.n(s.slot, 0, SLOT_COUNT - 1);
}

function syncBrain(io: Io, br: Brain): void {
  br.out = io.n(br.out, 0, 255);
  br.act = io.n(br.act, 0, ACT_MAX);
  br.actT = io.n(br.actT, 0, 600);
  br.wait = io.n(br.wait, 0, 600);
  br.next = io.n(br.next, 0, ACT_MAX);
  br.nextT = io.n(br.nextT, 0, 600);
  br.nextWait = io.n(br.nextWait, 0, 600);
  br.cond = io.n(br.cond, 0, 3);
  br.idle = io.n(br.idle, 0, 600);
  br.mem = io.n(br.mem, 0, 0xffff);
  br.flags = io.n(br.flags, 0, 0xffff);
  br.seen = io.n(br.seen, 0, 0x1ff);
  br.seenT = io.n(br.seenT, 0, T_MAX);
  br.ago = io.n(br.ago, 0, 255);
  br.lag = io.n(br.lag, 0, 60);
  br.watch = io.n(br.watch, 0, 120);
  br.upT = io.n(br.upT, 0, 120);
  br.hurt = io.n(br.hurt, 0, 99);
  for (let i = 0; i < WAKE_KINDS; i++) br.wake[i] = io.b(br.wake[i]!, HABIT_MAX);
  for (let i = 0; i < ANTI_AIR_KINDS; i++) br.air[i] = io.b(br.air[i]!, HABIT_MAX);
  for (let i = 0; i < OKI_KINDS; i++) br.oki[i] = io.b(br.oki[i]!, HABIT_MAX);
  br.foeJumps = io.n(br.foeJumps, 0, HABIT_MAX);
  br.foeBraces = io.n(br.foeBraces, 0, HABIT_MAX);
  for (let i = 0; i < 4; i++) br.rng[i] = io.u(br.rng[i]!);
}

/** Every field that changes during a match, in the order it is stored. */
function sync(io: Io, f: Fight): void {
  f.frame = io.n(f.frame, 0, BIG);
  f.phase = io.n(f.phase, Phase.INTRO, Phase.MATCH_END);
  f.phaseT = io.n(f.phaseT, 0, T_MAX);
  f.round = io.n(f.round, 1, 9);
  f.timer = io.n(f.timer, 0, ROUND_FRAMES);
  f.hitstop = io.n(f.hitstop, 0, 120);
  f.freeze = io.n(f.freeze, 0, 120);
  f.freezeBy = io.n(f.freezeBy, 0, 1);
  f.roundWinner = io.n(f.roundWinner, 0, 2);
  f.timeUp = io.n(f.timeUp, 0, 1);
  f.winner = io.n(f.winner, -1, 2);
  f.banner = io.n(f.banner, 0, 5);
  f.bannerT = io.n(f.bannerT, 0, BANNER_FRAMES + 1);
  f.bannerP = io.n(f.bannerP, 0, 1);
  syncFighter(io, f.p[0]);
  syncFighter(io, f.p[1]);
  syncShot(io, f.shot[0]);
  syncShot(io, f.shot[1]);
  syncBrain(io, f.brain[0]);
  syncBrain(io, f.brain[1]);
  const obs = f.obs;
  for (let o = 0; o < obs.length; o += OBS_FIELDS) {
    obs[o + Obs.X] = io.s(obs[o + Obs.X]!, -64, 512);
    obs[o + Obs.Y] = io.s(obs[o + Obs.Y]!, 0, 255);
    obs[o + Obs.ST] = io.s(obs[o + Obs.ST]!, 0, STATE_COUNT - 1);
    obs[o + Obs.SLOT] = io.s(obs[o + Obs.SLOT]!, -1, SLOT_COUNT - 1);
    obs[o + Obs.T] = io.s(obs[o + Obs.T]!, 0, T_MAX);
    obs[o + Obs.SHOT] = io.s(obs[o + Obs.SHOT]!, 0, 0xfff);
    obs[o + Obs.HP] = io.s(obs[o + Obs.HP]!, 0, MAX_HEALTH);
    obs[o + Obs.METER] = io.s(obs[o + Obs.METER]!, 0, METER_MAX);
  }
  const fx = f.fx;
  for (let o = 0; o < fx.length; o += FX_FIELDS) {
    fx[o] = io.s(fx[o]!, 0, FX_LIFE.length - 1);
    fx[o + 1] = io.s(fx[o + 1]!, -64, 512);
    fx[o + 2] = io.s(fx[o + 2]!, -64, 512);
    fx[o + 3] = io.s(fx[o + 3]!, 0, 255);
    fx[o + 4] = io.s(fx[o + 4]!, -1, 1);
  }
}

/** Bytes before the synced fields: magic, version, stage, two fighters, two levels. */
const HEADER = 7;

function measure(): number {
  let bytes = HEADER;
  const io: Io = {
    n: (v) => ((bytes += 4), v),
    s: (v) => ((bytes += 2), v),
    b: (v) => ((bytes += 1), v),
    u: (v) => ((bytes += 4), v),
  };
  sync(io, newFight({ seed: 0, stage: 0, fighters: [0, 0] }));
  return bytes;
}

/** The length of every save, in bytes. */
export const FIGHT_BYTES = measure();

function writeInto(f: Fight, out: Uint8Array): void {
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = MAGIC;
  out[1] = FIGHT_CODEC_VERSION;
  out[2] = f.stage;
  out[3] = f.who[0];
  out[4] = f.who[1];
  out[5] = f.level[0];
  out[6] = f.level[1];
  let at = HEADER;
  const io: Io = {
    n: (v) => (view.setInt32(at, v, true), (at += 4), v),
    s: (v) => (view.setInt16(at, v, true), (at += 2), v),
    b: (v) => ((out[at++] = v), v),
    u: (v) => (view.setUint32(at, v, true), (at += 4), v),
  };
  sync(io, f);
}

/** The state as canonical bytes: equal states give equal bytes. */
export function saveFight(f: Fight): Uint8Array {
  const out = new Uint8Array(FIGHT_BYTES);
  writeInto(f, out);
  return out;
}

function bad(what: string): never {
  throw new RangeError(`beak-brawl: not a valid fight snapshot (${what})`);
}

/** A fight from bytes made by `saveFight`. Throws a RangeError for anything else. */
export function loadFight(bytes: Uint8Array): Fight {
  if (bytes.length !== FIGHT_BYTES) bad(`length ${bytes.length}, expected ${FIGHT_BYTES}`);
  if (bytes[0] !== MAGIC || bytes[1] !== FIGHT_CODEC_VERSION) bad('header');
  const stage = bytes[2]!;
  const a = bytes[3]!;
  const b = bytes[4]!;
  const la = bytes[5]!;
  const lb = bytes[6]!;
  if (stage >= STAGES.length || a >= FIGHTERS.length || b >= FIGHTERS.length || la >= BOT_LEVEL_SLOTS || lb >= BOT_LEVEL_SLOTS) bad('setup');
  const f = newFight({ seed: 0, stage, fighters: [a, b], levels: [la, lb] });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = HEADER;
  const check = (v: number, min: number, max: number): number => (v < min || v > max ? bad(`field at byte ${at}`) : v);
  const io: Io = {
    n: (_v, min, max) => {
      const v = check(view.getInt32(at, true), min, max);
      at += 4;
      return v;
    },
    s: (_v, min, max) => {
      const v = check(view.getInt16(at, true), min, max);
      at += 2;
      return v;
    },
    b: (_v, max) => check(bytes[at++]!, 0, max),
    u: () => {
      const v = view.getUint32(at, true);
      at += 4;
      return v;
    },
  };
  sync(io, f);
  // What ranges alone cannot say.
  for (let p = 0; p < 2; p++) {
    const me = f.p[p];
    const s = f.shot[p];
    if (me.face === 0) bad('facing');
    if (me.st === St.ATTACK && me.slot < 0) bad('attack without a move');
    if (s.live !== 0 && FIGHTERS[f.who[p]]!.moves[s.slot]!.shot === undefined) bad('shot without a move');
  }
  return f;
}

/** A separate copy of a fight. */
export function cloneFight(f: Fight): Fight {
  return loadFight(saveFight(f));
}

const scratch = new Uint8Array(FIGHT_BYTES);

/** A 32-bit hash of the state (FNV-1a over the saved bytes): equal on every machine for equal states. */
export function hashFight(f: Fight): number {
  writeInto(f, scratch);
  let h = 0x811c9dc5;
  for (let i = 0; i < FIGHT_BYTES; i++) h = Math.imul(h ^ scratch[i]!, 0x01000193);
  return h >>> 0;
}
