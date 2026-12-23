/**
 * Wake Riders' state as bytes: the rollback snapshot, the desync hash and the Continue-shelf save.
 *
 * One encoder writes the whole state in a fixed order and width (little-endian, SNAPSHOT_BYTES long),
 * so equal states give equal bytes on every machine, and everything else is built on it:
 * - `snapshot` is those bytes; `restore` reads them back, checking every field (they may come from a
 *   LAN peer) and throwing on anything a real state could not hold.
 * - `hash` is the fixed-point library's state hash of the same bytes, folded to 32 bits, so the hash
 *   covers exactly what a snapshot carries.
 * - `serialize` wraps the bytes in hex for the Continue shelf; `deserialize` restores them unpaused
 *   and without pending sounds (the host holds a resumed real-time game behind its own menu).
 *
 * Nothing is derived on the way back but the pond (from its index): the wakes, the riders, the
 * random stream and the pending events are all in the bytes.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { FIXED_ONE, StateHasher } from '../../engine/fixed/index.js';
import { ARENAS, CELLS, GRID_H, GRID_W, TOUR } from './arena.js';
import { WAKE_SIM_ABI } from './meta.js';
import { IN_KEYS, IN_STEER_LEFT, IN_STEER_RIGHT } from './module-input.js';
import {
  ACHIEVEMENTS,
  BOOST_BURST,
  BOOST_SPEED,
  CAUSE_REEDS,
  CLOSE_START,
  CLOSE_START_ATTRACT,
  EVENT_CAP,
  FUEL_MAX,
  FUEL_REFILL_EVERY,
  MAX_RIDERS,
  MODE_ATTRACT,
  MODE_LOCAL,
  PHASE_MATCH_END,
  PHASE_SETUP,
  SETUP_ROW_COUNT,
  TARGETS,
  TURN_QUEUE,
  blankState,
  type WakeState,
} from './module-state.js';

/** Layout version of the bytes (the first byte). */
const VERSION = 1;
const HEADER_BYTES = 60;
const RIDER_BYTES = 32;
const EVENTS_AT = HEADER_BYTES + MAX_RIDERS * RIDER_BYTES;
const OWNER_AT = EVENTS_AT + 4 + EVENT_CAP * 12;
const LAID_AT = OWNER_AT + CELLS;
/** Size of every snapshot: about 6 KB, well under the 64 KiB cap. */
export const SNAPSHOT_BYTES = LAID_AT + CELLS * 2;

function put32(out: Uint8Array, o: number, v: number): void {
  out[o] = v & 0xff;
  out[o + 1] = (v >>> 8) & 0xff;
  out[o + 2] = (v >>> 16) & 0xff;
  out[o + 3] = (v >>> 24) & 0xff;
}

function get32(src: Uint8Array, o: number): number {
  return (src[o]! | (src[o + 1]! << 8) | (src[o + 2]! << 16) | (src[o + 3]! << 24)) >>> 0;
}

/** Writes `s` into `out` (SNAPSHOT_BYTES long). Every byte is written, so `out` may be reused. */
function encode(s: WakeState, out: Uint8Array): void {
  out[0] = VERSION;
  out[1] = s.mode;
  out[2] = s.seats;
  out[3] = s.riders;
  out[4] = s.level;
  out[5] = s.pond + 1;
  out[6] = s.target;
  out[7] = s.phase;
  out[8] = s.paused ? 1 : 0;
  out[9] = s.cursor;
  out[10] = s.roundWinner + 1;
  out[11] = s.matchWinner + 1;
  out[12] = s.arena;
  out[13] = s.rings;
  out[14] = s.tour;
  out[15] = s.awarded;
  put32(out, 16, s.seed);
  put32(out, 20, s.closeStart);
  put32(out, 24, s.t);
  put32(out, 28, s.round);
  put32(out, 32, s.matches);
  put32(out, 36, s.roundStep);
  put32(out, 40, s.draws);
  for (let k = 0; k < 4; k++) put32(out, 44 + k * 4, s.rng[k]!);
  for (let i = 0; i < MAX_RIDERS; i++) {
    const r = s.r[i]!;
    const o = HEADER_BYTES + i * RIDER_BYTES;
    out[o] = r.x;
    out[o + 1] = r.y;
    out[o + 2] = r.px;
    out[o + 3] = r.py;
    out[o + 4] = r.dir;
    out[o + 5] = (r.alive ? 1 : 0) | (r.spent ? 2 : 0) | (r.boosting ? 4 : 0) | (r.human ? 8 : 0);
    out[o + 6] = r.cause;
    out[o + 7] = r.killer + 1;
    out[o + 8] = r.q0;
    out[o + 9] = r.q1;
    out[o + 10] = r.qn;
    out[o + 11] = r.fuel;
    out[o + 12] = r.burst;
    out[o + 13] = r.refill;
    out[o + 14] = r.level;
    out[o + 15] = r.cuts;
    out[o + 16] = r.points & 0xff;
    out[o + 17] = (r.points >>> 8) & 0xff;
    out[o + 18] = r.cells & 0xff;
    out[o + 19] = (r.cells >>> 8) & 0xff;
    out[o + 20] = r.prev & 0xff;
    out[o + 21] = (r.prev >>> 8) & 0xff;
    out[o + 22] = 0;
    out[o + 23] = 0;
    put32(out, o + 24, r.outAt + 1);
    put32(out, o + 28, r.progress);
  }
  put32(out, EVENTS_AT, s.evN);
  for (let k = 0; k < EVENT_CAP * 3; k++) put32(out, EVENTS_AT + 4 + k * 4, k < s.evN * 3 ? s.ev[k]! : 0);
  out.set(s.owner, OWNER_AT);
  for (let c = 0, o = LAID_AT; c < CELLS; c++, o += 2) {
    const v = s.laid[c]!;
    out[o] = v & 0xff;
    out[o + 1] = v >>> 8;
  }
}

/** `GameModule.snapshot`. */
export function snapshotWake(s: WakeState): Uint8Array {
  const out = new Uint8Array(SNAPSHOT_BYTES);
  encode(s, out);
  return out;
}

const scratch = new Uint8Array(SNAPSHOT_BYTES);
const hasher = new StateHasher();

/** `GameModule.hash`: 32 bits over exactly the snapshot's bytes. */
export function hashWake(s: WakeState): number {
  encode(s, scratch);
  const d = hasher.reset().bytes(scratch).digest();
  return (d.hi ^ d.lo) >>> 0;
}

function bad(what: string): never {
  throw new RangeError(`wake-riders snapshot: bad ${what}`);
}

/** `GameModule.restore`: the state the bytes describe. Throws on anything malformed. */
export function restoreWake(bytes: Uint8Array): WakeState {
  if (!(bytes instanceof Uint8Array) || bytes.length !== SNAPSHOT_BYTES) bad('length');
  if (bytes[0] !== VERSION) bad('version');
  const mode = bytes[1]!;
  const seats = bytes[2]!;
  const riders = bytes[3]!;
  if (mode > MODE_ATTRACT) bad('mode');
  if (seats < 1 || seats > MAX_RIDERS) bad('seats');
  if (riders < 2 || riders > MAX_RIDERS || riders < seats) bad('riders');
  const closeStart = get32(bytes, 20);
  if (closeStart !== CLOSE_START && closeStart !== CLOSE_START_ATTRACT) bad('reeds');
  const s = blankState(get32(bytes, 16), mode, seats, closeStart);
  s.riders = riders;
  s.level = bytes[4]!;
  s.pond = bytes[5]! - 1;
  s.target = bytes[6]!;
  s.phase = bytes[7]!;
  s.cursor = bytes[9]!;
  s.roundWinner = bytes[10]! - 1;
  s.matchWinner = bytes[11]! - 1;
  s.arena = bytes[12]!;
  s.rings = bytes[13]!;
  s.tour = bytes[14]!;
  s.awarded = bytes[15]!;
  if (s.level > 2) bad('level');
  if (s.pond >= ARENAS.length) bad('pond');
  if (!TARGETS.includes(s.target)) bad('target');
  if (s.phase > PHASE_MATCH_END || (s.phase === PHASE_SETUP && mode !== MODE_LOCAL)) bad('phase');
  if (bytes[8]! > 1) bad('pause');
  s.paused = bytes[8] === 1;
  if (s.cursor >= SETUP_ROW_COUNT) bad('cursor');
  if (s.roundWinner >= riders || s.matchWinner >= riders) bad('winner');
  const arena = ARENAS[s.arena];
  if (arena === undefined) bad('arena');
  if (s.rings > arena.maxRings) bad('rings');
  if (s.tour >= TOUR.length) bad('tour');
  if (s.awarded >= 1 << ACHIEVEMENTS.length) bad('achievements');
  s.t = get32(bytes, 24);
  s.round = get32(bytes, 28);
  s.matches = get32(bytes, 32);
  s.roundStep = get32(bytes, 36);
  s.draws = get32(bytes, 40);
  if (s.t > 0x7fffffff || s.round > 0x7fffffff || s.matches > 0x7fffffff || s.draws > 0x7fffffff) bad('counter');
  // A round cannot outlast the reeds, and wakes are stamped with 16-bit steps.
  if (s.roundStep > 0xffff) bad('round step');
  for (let k = 0; k < 4; k++) s.rng[k] = get32(bytes, 44 + k * 4);

  for (let i = 0; i < MAX_RIDERS; i++) {
    const r = s.r[i]!;
    const o = HEADER_BYTES + i * RIDER_BYTES;
    r.x = bytes[o]!;
    r.y = bytes[o + 1]!;
    r.px = bytes[o + 2]!;
    r.py = bytes[o + 3]!;
    r.dir = bytes[o + 4]!;
    const flags = bytes[o + 5]!;
    r.cause = bytes[o + 6]!;
    r.killer = bytes[o + 7]! - 1;
    r.q0 = bytes[o + 8]!;
    r.q1 = bytes[o + 9]!;
    r.qn = bytes[o + 10]!;
    r.fuel = bytes[o + 11]!;
    r.burst = bytes[o + 12]!;
    r.refill = bytes[o + 13]!;
    r.level = bytes[o + 14]!;
    r.cuts = bytes[o + 15]!;
    r.points = bytes[o + 16]! | (bytes[o + 17]! << 8);
    r.cells = bytes[o + 18]! | (bytes[o + 19]! << 8);
    r.prev = bytes[o + 20]! | (bytes[o + 21]! << 8);
    r.outAt = get32(bytes, o + 24) - 1;
    r.progress = get32(bytes, o + 28);
    if (r.x >= GRID_W || r.px >= GRID_W || r.y >= GRID_H || r.py >= GRID_H) bad('rider place');
    if (r.dir > 3 || r.q0 > 3 || r.q1 > 3 || r.qn > TURN_QUEUE) bad('rider heading');
    if (flags > 15) bad('rider flags');
    if (r.cause > CAUSE_REEDS || r.killer >= MAX_RIDERS) bad('rider wipeout');
    if (r.fuel > FUEL_MAX || r.burst > BOOST_BURST || r.refill >= FUEL_REFILL_EVERY) bad('rider boost');
    if (r.level > 2 || r.cuts >= MAX_RIDERS) bad('rider');
    // Only a seat has pressed keys, and never both ways at once.
    if (r.prev > IN_KEYS || (i >= seats && r.prev !== 0) || ((r.prev & IN_STEER_LEFT) !== 0 && (r.prev & IN_STEER_RIGHT) !== 0)) bad('rider keys');
    if (bytes[o + 22] !== 0 || bytes[o + 23] !== 0) bad('rider padding');
    if (r.outAt > 0xffff || r.progress >= FIXED_ONE + BOOST_SPEED) bad('rider motion');
    r.alive = (flags & 1) !== 0;
    r.spent = (flags & 2) !== 0;
    r.boosting = (flags & 4) !== 0;
    r.human = (flags & 8) !== 0;
    if (i >= riders && r.alive) bad('rider count');
  }

  const evN = get32(bytes, EVENTS_AT);
  if (evN > EVENT_CAP) bad('event count');
  s.evN = evN;
  for (let k = 0; k < EVENT_CAP * 3; k++) {
    const v = get32(bytes, EVENTS_AT + 4 + k * 4) | 0;
    if (k >= evN * 3 && v !== 0) bad('event padding');
    if (k < evN * 3 && k % 3 === 0 && (v < 1 || v > 5)) bad('event kind');
    s.ev[k] = v;
  }
  for (let c = 0; c < CELLS; c++) {
    const owner = bytes[OWNER_AT + c]!;
    const laid = bytes[LAID_AT + c * 2]! | (bytes[LAID_AT + c * 2 + 1]! << 8);
    if (owner > MAX_RIDERS) bad('wake owner');
    // A wake was laid in this round, and open water carries no stamp (one form per state).
    if (owner === 0 ? laid !== 0 : laid > s.roundStep) bad('wake clock');
    s.owner[c] = owner;
    s.laid[c] = laid;
  }
  return s;
}

// ─── Continue-shelf saves ────────────────────────────────────────────────────────────────────────

const HEX = '0123456789abcdef';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += HEX[bytes[i]! >>> 4]! + HEX[bytes[i]! & 15]!;
  return out;
}

function fromHex(text: string): Uint8Array {
  if (text.length !== SNAPSHOT_BYTES * 2 || !/^[0-9a-f]*$/.test(text)) throw new RangeError('wake-riders save: bad state');
  const out = new Uint8Array(SNAPSHOT_BYTES);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * `GameModule.serialize`: a save of a local match under way, or null when there is nothing worth
 * resuming (the setup card, a finished match) or nothing that could be (previews, LAN matches).
 */
export function serializeWake(s: WakeState): JsonValue | null {
  if (s.mode !== MODE_LOCAL || s.phase === PHASE_SETUP || s.phase === PHASE_MATCH_END) return null;
  return { abi: WAKE_SIM_ABI, state: toHex(snapshotWake(s)) };
}

/** `GameModule.deserialize`: the saved match, unpaused and with no sounds pending. Throws on a malformed save. */
export function deserializeWake(data: JsonValue): WakeState {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new RangeError('wake-riders save: not an object');
  const o = data as { readonly [key: string]: JsonValue };
  if (o['abi'] !== WAKE_SIM_ABI) throw new RangeError('wake-riders save: made by another version of the game');
  const text = o['state'];
  if (typeof text !== 'string') throw new RangeError('wake-riders save: bad state');
  const s = restoreWake(fromHex(text));
  if (s.mode !== MODE_LOCAL) throw new RangeError('wake-riders save: not a local match');
  s.paused = false;
  s.evN = 0;
  s.ev.fill(0);
  return s;
}
