/**
 * The lobby's messages and their binary form.
 *
 * Every message is one byte of type and a body of fixed-order, little-endian fields with explicit
 * lengths. `decodeMessage` trusts nothing (report 05 §4.12): a message that is longer than its type
 * allows, runs short, runs long, names a seat, phase or reason that does not exist, lists more
 * games, options or seats than the caps, or carries an identifier with a character outside
 * `[a-z0-9-]` is refused whole (`undefined`), and the peer session then closes the link.
 *
 * The only free text a peer can put on this hub's screen is its display name, and that goes
 * through `cleanPeerName` here, at the door: no control or escape byte, no bidi override, at most
 * 24 code points. Game titles and option labels are never taken from the wire: both ends look them
 * up locally by identifier. The quick chat is no exception: what a player says is a number, and the
 * words are this build's own.
 *
 * ```text
 *  reliable channel (0)                          unreliable channel (1)
 *   1 HELLO     version, name, games, table       13 GAME   match id, payload (≤ 1000 bytes)
 *   2 STATUS    this peer's table, if any
 *   3 JOIN      ask for a seat
 *   4 REFUSED   why not
 *   5 TABLE     the whole table (host → guest)
 *   6 READY     ready or not, for a table revision
 *   7 START     a match begins (host → guest)
 *   9 PAUSE     pause or resume my hold on the match
 *  10 REMATCH   I want another round, or no longer
 *  11 END       the match is over (host → guest)
 *  12 LEAVE     I leave the table (from the host: the table closed)
 *  13 GAME      match id, payload (the game model's message)
 *  14 ABANDON   I end this match: I give up, or my copy of the game cannot go on (guest → host)
 *  15 DUCK      what my duck looks like: stage, breed, what it wears (since version 2)
 *  16 SAY       match id, number of a quick say (since version 2)
 * ```
 */

import type { DuckFace, DuckStageId, DuckWear, WearSlot } from '../../engine/contracts/talk.js';
import { cleanPeerName, encodePeerName, PEER_NAME_WIRE_BYTES } from '../identity/names.js';
import { ByteReader, ByteWriter } from '../transport/bytes.js';
import { MAX_GAMES, MAX_GAME_PAYLOAD_BYTES, MAX_ID_CHARS, MAX_LOBBY_MESSAGE_BYTES, MAX_OPTIONS, MAX_SEATS, MAX_STATE_PAYLOAD_BYTES } from './limits.js';

/** A game a build can play over LAN, as its hello lists it. */
export interface GameRef {
  readonly id: string;
  readonly simAbi: string;
}

/** Where a table is in its life. */
export type TablePhase = 'lobby' | 'playing' | 'finished';
const PHASES: readonly TablePhase[] = ['lobby', 'playing', 'finished'];

/** What a peer tells its friends about the table it hosts. */
export interface TableSummary {
  /** A seat is free and no match runs: a join would be accepted. */
  readonly open: boolean;
  readonly phase: TablePhase;
  readonly seatsTaken: number;
  readonly seatsTotal: number;
  /** The chosen game, if any. */
  readonly gameId: string | undefined;
}

/** How well a seat's computer is heard. */
export type Liveness = 'ok' | 'unstable' | 'waiting';
const LIVENESS: readonly Liveness[] = ['ok', 'unstable', 'waiting'];

/** One seat of a table, as the host sends it. */
export interface WireSeat {
  readonly taken: boolean;
  readonly ready: boolean;
  readonly paused: boolean;
  /** Paused because its player went to look at an agent session. */
  readonly away: boolean;
  readonly host: boolean;
  readonly rematch: boolean;
  readonly liveness: Liveness;
  /** While `waiting`: how long the host still waits for this seat, ms. */
  readonly graceLeftMs: number;
  /** While `paused`: how long this seat's pause still holds, ms. */
  readonly pauseLeftMs: number;
  /** Pauses this seat may still let run out. */
  readonly pausesLeft: number;
  /** The seat's display name (clean). Empty for a free seat. */
  readonly name: string;
}

/** Why a match ended. */
export type EndReason =
  /** The game reached its end. */
  | 'finished'
  /** A player gave up. */
  | 'forfeit'
  /** A player left the table or quit. */
  | 'peer-left'
  /** A player's computer was silent for the whole reconnect time. */
  | 'peer-timeout'
  /** The two computers disagreed about the game and could not be brought back in step. */
  | 'desync'
  /** A computer broke the game's rules of conversation. */
  | 'misbehaved'
  /** The host closed the table. */
  | 'table-closed'
  /** A player did not move in time. */
  | 'turn-timeout';
const END_REASONS: readonly EndReason[] = ['finished', 'forfeit', 'peer-left', 'peer-timeout', 'desync', 'misbehaved', 'table-closed', 'turn-timeout'];

/** How a match ended: the reason, the winning seat or a draw when there is one, and the seat the reason is about. */
export interface MatchEnd {
  readonly matchId: number;
  readonly reason: EndReason;
  /** The winning seat, 'draw', or undefined when nobody won (an abandoned match). */
  readonly winner: number | 'draw' | undefined;
  /** The seat that gave up, left, timed out or misbehaved, when the reason has one. */
  readonly seat: number | undefined;
}

/** The whole table, as the host sends it to one guest. */
export interface WireTable {
  /** 16 hex digits, random per table. */
  readonly id: string;
  /** Goes up whenever the game or an option changes: a READY is for one revision. */
  readonly revision: number;
  readonly phase: TablePhase;
  readonly gameId: string | undefined;
  readonly options: Readonly<Record<string, string>>;
  readonly seats: readonly WireSeat[];
  /** The receiver's seat. */
  readonly you: number;
  /** The running or last match's id; 0 when there was none. */
  readonly matchId: number;
  /** How the last match ended, in phase 'finished'. */
  readonly lastEnd: MatchEnd | undefined;
}

/** A match begins. Both ends build the same game from it. */
export interface MatchStart {
  readonly matchId: number;
  /** 0 for a table's first match, then 1, 2, … for rematches (games use it to swap who begins). */
  readonly round: number;
  readonly seed: number;
  readonly gameId: string;
  readonly simAbi: string;
  readonly options: Readonly<Record<string, string>>;
  /** Display names by seat (clean). */
  readonly names: readonly string[];
  /** The receiver's seat. */
  readonly you: number;
}

export type JoinRefusal = 'no-table' | 'full' | 'playing' | 'missing-game';
const JOIN_REFUSALS: readonly JoinRefusal[] = ['no-table', 'full', 'playing', 'missing-game'];

export type LeaveReason = 'left' | 'table-closed' | 'cannot-play';
const LEAVE_REASONS: readonly LeaveReason[] = ['left', 'table-closed', 'cannot-play'];

/** Why a seat holds the match. 'away' is the hub's own pause when its player jumps to a session. */
export type PauseWhy = 'player' | 'away';
const PAUSE_WHYS: readonly PauseWhy[] = ['player', 'away'];

/** Why a guest ends a match from its side: it gives up, or its copy of the game cannot go on. */
export type AbandonReason = 'forfeit' | 'desync' | 'misbehaved';
const ABANDON_REASONS: readonly AbandonReason[] = ['forfeit', 'desync', 'misbehaved'];

/**
 * A duck on the wire is two places in these lists, so they only ever grow at the end. A breed this
 * build does not know is none; a stage it does not know is refused, so a new one needs a new version.
 */
const DUCK_STAGES: readonly DuckStageId[] = ['egg', 'duckling', 'fledgling', 'grown', 'seasoned', 'legend'];
const DUCK_BREEDS: readonly string[] = ['pekin', 'mallard', 'rouen', 'khaki-campbell', 'cayuga', 'indian-runner', 'call', 'muscovy', 'swedish-blue'];
/**
 * What a duck wears follows as a count and pairs of a place (its number in this list, from 1; it too
 * only grows at the end) and an item id. The ids are the shop's and are not looked up here: one the other build does
 * not have is not drawn there. A place or an id that cannot be is left out, never a reason to hang up.
 */
const WEAR_SLOTS: readonly WearSlot[] = ['head', 'eyes', 'neck', 'body'];
const WEAR_PATTERN = /^[a-z0-9-]{1,24}$/;
const MAX_WEAR_CHARS = 24;

export type SessionMessage =
  | { readonly type: 'hello'; readonly version: number; readonly minVersion: number; readonly app: string; readonly name: string; readonly games: readonly GameRef[]; readonly table: TableSummary | undefined }
  | { readonly type: 'status'; readonly table: TableSummary | undefined }
  | { readonly type: 'join' }
  | { readonly type: 'refused'; readonly reason: JoinRefusal }
  | { readonly type: 'table'; readonly table: WireTable }
  | { readonly type: 'ready'; readonly ready: boolean; readonly revision: number }
  | { readonly type: 'start'; readonly match: MatchStart }
  | { readonly type: 'pause'; readonly paused: boolean; readonly why: PauseWhy }
  | { readonly type: 'rematch'; readonly want: boolean }
  | { readonly type: 'end'; readonly end: MatchEnd }
  | { readonly type: 'leave'; readonly reason: LeaveReason }
  | { readonly type: 'game'; readonly matchId: number; readonly payload: Uint8Array }
  | { readonly type: 'abandon'; readonly matchId: number; readonly reason: AbandonReason }
  | { readonly type: 'duck'; readonly duck: DuckFace }
  /** `what`: a place in the quick chat's list (engine/util/quick-says.ts). One this build does not have is a newer friend's, not a breach. */
  | { readonly type: 'say'; readonly matchId: number; readonly what: number };

export type SessionMessageType = SessionMessage['type'];

const TYPE_BYTE: Readonly<Record<SessionMessageType, number>> = Object.freeze({
  hello: 1,
  status: 2,
  join: 3,
  refused: 4,
  table: 5,
  ready: 6,
  start: 7,
  pause: 9,
  rematch: 10,
  end: 11,
  leave: 12,
  game: 13,
  abandon: 14,
  duck: 15,
  say: 16,
});

/** The longest of the two, a `duck` with something in every place: type, stage, breed, count, and each place, length and id. */
const MAX_CHAT_BYTES = 4 + WEAR_SLOTS.length * (2 + MAX_WEAR_CHARS);

/** True for bytes that can only be a `duck` or a `say`: they have an allowance of their own (peer.ts). */
export function isChat(bytes: Uint8Array): boolean {
  return (bytes[0] === TYPE_BYTE.duck || bytes[0] === TYPE_BYTE.say) && bytes.length <= MAX_CHAT_BYTES;
}

const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const APP_PATTERN = /^[A-Za-z0-9._+-]{1,32}$/;
const ABI_PATTERN = /^[A-Za-z0-9._+:/@-]{1,64}$/;
const TABLE_ID_PATTERN = /^[0-9a-f]{16}$/;
const NO_SEAT = 255;
const DRAW = 254;
const MAX_MS = 0xffff_ffff;

/** True for a game id, option key or option value the wire can carry. */
export function isWireId(text: string): boolean {
  return text.length <= MAX_ID_CHARS && ID_PATTERN.test(text);
}

// ─── writing ───────────────────────────────────────────────────────────────────────────────────

function ascii(w: ByteWriter, text: string): void {
  w.u8(text.length);
  for (let i = 0; i < text.length; i++) w.u8(text.charCodeAt(i));
}

function putName(w: ByteWriter, name: string): void {
  const bytes = name === '' ? new Uint8Array(0) : encodePeerName(name);
  w.u8(bytes.length).put(bytes);
}

function putOptions(w: ByteWriter, options: Readonly<Record<string, string>>): void {
  const entries = Object.entries(options).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length > MAX_OPTIONS) throw new RangeError('too many table options');
  w.u8(entries.length);
  for (const [key, value] of entries) {
    if (!isWireId(key) || !isWireId(value)) throw new RangeError(`table option ${key}=${value} is not an identifier`);
    ascii(w, key);
    ascii(w, value);
  }
}

function putSummary(w: ByteWriter, table: TableSummary | undefined): void {
  if (table === undefined) {
    w.u8(0);
    return;
  }
  w.u8(1).u8(table.open ? 1 : 0).u8(PHASES.indexOf(table.phase)).u8(table.seatsTaken).u8(table.seatsTotal);
  ascii(w, table.gameId ?? '');
}

function putWear(w: ByteWriter, wear: DuckWear): void {
  const worn = WEAR_SLOTS.flatMap((slot, i) => (WEAR_PATTERN.test(wear[slot] ?? '') ? [{ place: i + 1, id: wear[slot]! }] : []));
  w.u8(worn.length);
  for (const { place, id } of worn) {
    w.u8(place);
    ascii(w, id);
  }
}

function putEnd(w: ByteWriter, end: MatchEnd): void {
  w.u32(end.matchId).u8(END_REASONS.indexOf(end.reason));
  w.u8(end.winner === undefined ? NO_SEAT : end.winner === 'draw' ? DRAW : end.winner);
  w.u8(end.seat ?? NO_SEAT);
}

const ms = (value: number): number => Math.max(0, Math.min(MAX_MS, Math.round(value)));

/** The bytes of `message`. Throws RangeError for a message this build must never send (a local bug). */
export function encodeMessage(message: SessionMessage): Uint8Array {
  const size = message.type === 'game' ? message.payload.length + 8 : MAX_LOBBY_MESSAGE_BYTES;
  const w = new ByteWriter(new Uint8Array(size));
  w.u8(TYPE_BYTE[message.type]);
  switch (message.type) {
    case 'hello': {
      if (!APP_PATTERN.test(message.app)) throw new RangeError('hello: bad app version');
      if (message.games.length > MAX_GAMES) throw new RangeError('hello: too many games');
      w.u16(message.version).u16(message.minVersion);
      ascii(w, message.app);
      putName(w, message.name);
      w.u8(message.games.length);
      for (const g of message.games) {
        if (!isWireId(g.id) || !ABI_PATTERN.test(g.simAbi)) throw new RangeError(`hello: bad game ${g.id}`);
        ascii(w, g.id);
        ascii(w, g.simAbi);
      }
      putSummary(w, message.table);
      break;
    }
    case 'status':
      putSummary(w, message.table);
      break;
    case 'join':
      break;
    case 'refused':
      w.u8(JOIN_REFUSALS.indexOf(message.reason));
      break;
    case 'table': {
      const t = message.table;
      if (!TABLE_ID_PATTERN.test(t.id)) throw new RangeError('table: bad id');
      if (t.seats.length < 2 || t.seats.length > MAX_SEATS) throw new RangeError('table: bad seat count');
      for (let i = 0; i < 16; i += 2) w.u8(parseInt(t.id.slice(i, i + 2), 16));
      w.u32(t.revision).u8(PHASES.indexOf(t.phase));
      ascii(w, t.gameId ?? '');
      putOptions(w, t.options);
      w.u8(t.seats.length).u8(t.you).u32(t.matchId);
      for (const s of t.seats) {
        w.u8((s.taken ? 1 : 0) | (s.ready ? 2 : 0) | (s.paused ? 4 : 0) | (s.host ? 8 : 0) | (s.rematch ? 16 : 0) | (s.paused && s.away ? 32 : 0));
        w.u8(LIVENESS.indexOf(s.liveness)).u32(ms(s.graceLeftMs)).u32(ms(s.pauseLeftMs)).u8(Math.max(0, Math.min(255, s.pausesLeft)));
        putName(w, s.name);
      }
      if (t.lastEnd === undefined) w.u8(0);
      else {
        w.u8(1);
        putEnd(w, t.lastEnd);
      }
      break;
    }
    case 'ready':
      w.u8(message.ready ? 1 : 0).u32(message.revision);
      break;
    case 'start': {
      const m = message.match;
      if (!isWireId(m.gameId) || !ABI_PATTERN.test(m.simAbi)) throw new RangeError('start: bad game');
      if (m.names.length < 2 || m.names.length > MAX_SEATS) throw new RangeError('start: bad seat count');
      w.u32(m.matchId).u16(m.round).u32(m.seed);
      ascii(w, m.gameId);
      ascii(w, m.simAbi);
      putOptions(w, m.options);
      w.u8(m.names.length).u8(m.you);
      for (const name of m.names) putName(w, name);
      break;
    }
    case 'pause':
      w.u8(message.paused ? 1 : 0).u8(PAUSE_WHYS.indexOf(message.why));
      break;
    case 'rematch':
      w.u8(message.want ? 1 : 0);
      break;
    case 'end':
      putEnd(w, message.end);
      break;
    case 'leave':
      w.u8(LEAVE_REASONS.indexOf(message.reason));
      break;
    case 'game':
      if (message.payload.length > MAX_GAME_PAYLOAD_BYTES) throw new RangeError('game: payload too large');
      w.u32(message.matchId).put(message.payload);
      break;
    case 'abandon':
      w.u32(message.matchId).u8(ABANDON_REASONS.indexOf(message.reason));
      break;
    case 'duck':
      // 0 is no breed, or one that is not in the list.
      w.u8(DUCK_STAGES.indexOf(message.duck.stage)).u8(DUCK_BREEDS.indexOf(message.duck.breed ?? '') + 1);
      putWear(w, message.duck.wear ?? {});
      break;
    case 'say':
      if (!Number.isInteger(message.what) || message.what < 0 || message.what > 255) throw new RangeError('say: not a number of the quick chat');
      w.u32(message.matchId).u8(message.what);
      break;
  }
  return w.toBytes();
}

// ─── reading ───────────────────────────────────────────────────────────────────────────────────

/** Thrown inside the decoder for a field that parsed but is not allowed; never leaves this file. */
class Refuse extends Error {}
const refuse = (): never => {
  throw new Refuse();
};

function readAscii(r: ByteReader, pattern: RegExp, max: number, allowEmpty = false): string {
  const length = r.u8();
  if (length > max) refuse();
  const bytes = r.take(length);
  if (r.failed) refuse();
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  if (text === '' ? !allowEmpty : !pattern.test(text)) refuse();
  return text;
}

const readId = (r: ByteReader, allowEmpty = false): string => readAscii(r, ID_PATTERN, MAX_ID_CHARS, allowEmpty);

function readName(r: ByteReader, allowEmpty: boolean): string {
  const length = r.u8();
  if (length > PEER_NAME_WIRE_BYTES) refuse();
  const bytes = r.take(length);
  if (r.failed) refuse();
  if (length === 0) return allowEmpty ? '' : cleanPeerName('');
  return cleanPeerName(bytes);
}

function pick<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) return refuse();
  return value;
}

function readFlag(r: ByteReader): boolean {
  const v = r.u8();
  if (v > 1) refuse();
  return v === 1;
}

function readOptions(r: ByteReader): Record<string, string> {
  const count = r.u8();
  if (count > MAX_OPTIONS) refuse();
  // A null-prototype object: a key named `__proto__` could not pass the pattern, and this makes sure.
  const options: Record<string, string> = Object.create(null) as Record<string, string>;
  let previous = '';
  for (let i = 0; i < count; i++) {
    const key = readId(r);
    // Sorted and unique: one table has one byte form.
    if (i > 0 && !(key > previous)) refuse();
    previous = key;
    options[key] = readId(r);
  }
  return options;
}

/** What a duck wears; undefined for nothing. */
function readWear(r: ByteReader): DuckWear | undefined {
  const wear: { -readonly [slot in WearSlot]?: string } = {};
  for (let left = r.u8(); left > 0 && !r.failed; left--) {
    const slot = WEAR_SLOTS[r.u8() - 1];
    const id = String.fromCharCode(...r.take(r.u8()));
    if (slot !== undefined && WEAR_PATTERN.test(id)) wear[slot] = id;
  }
  return Object.keys(wear).length > 0 ? wear : undefined;
}

function readSummary(r: ByteReader): TableSummary | undefined {
  if (!readFlag(r)) return undefined;
  const open = readFlag(r);
  const phase = pick(PHASES, r.u8());
  const seatsTaken = r.u8();
  const seatsTotal = r.u8();
  const gameId = readId(r, true);
  if (seatsTotal < 2 || seatsTotal > MAX_SEATS || seatsTaken < 1 || seatsTaken > seatsTotal) refuse();
  return { open, phase, seatsTaken, seatsTotal, gameId: gameId === '' ? undefined : gameId };
}

function readEnd(r: ByteReader, seats: number): MatchEnd {
  const matchId = r.u32();
  const reason = pick(END_REASONS, r.u8());
  const winnerByte = r.u8();
  const seatByte = r.u8();
  if (matchId === 0) refuse();
  if (winnerByte !== NO_SEAT && winnerByte !== DRAW && winnerByte >= seats) refuse();
  if (seatByte !== NO_SEAT && seatByte >= seats) refuse();
  return { matchId, reason, winner: winnerByte === NO_SEAT ? undefined : winnerByte === DRAW ? 'draw' : winnerByte, seat: seatByte === NO_SEAT ? undefined : seatByte };
}

function decodeBody(type: number, r: ByteReader, channel: 'reliable' | 'state'): SessionMessage {
  if (channel === 'state' && type !== TYPE_BYTE.game) refuse();
  switch (type) {
    case TYPE_BYTE.hello: {
      const version = r.u16();
      const minVersion = r.u16();
      if (version < 1 || minVersion < 1 || minVersion > version) refuse();
      const app = readAscii(r, APP_PATTERN, 32);
      const name = readName(r, false);
      const count = r.u8();
      if (count > MAX_GAMES) refuse();
      const games: GameRef[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < count; i++) {
        const id = readId(r);
        const simAbi = readAscii(r, ABI_PATTERN, 64);
        if (seen.has(id)) refuse();
        seen.add(id);
        games.push({ id, simAbi });
      }
      return { type: 'hello', version, minVersion, app, name, games, table: readSummary(r) };
    }
    case TYPE_BYTE.status:
      return { type: 'status', table: readSummary(r) };
    case TYPE_BYTE.join:
      return { type: 'join' };
    case TYPE_BYTE.refused:
      return { type: 'refused', reason: pick(JOIN_REFUSALS, r.u8()) };
    case TYPE_BYTE.table: {
      let id = '';
      for (const b of r.take(8)) id += b.toString(16).padStart(2, '0');
      const revision = r.u32();
      const phase = pick(PHASES, r.u8());
      const gameId = readId(r, true);
      const options = readOptions(r);
      const seatCount = r.u8();
      const you = r.u8();
      const matchId = r.u32();
      if (r.failed || seatCount < 2 || seatCount > MAX_SEATS || you >= seatCount) refuse();
      const seats: WireSeat[] = [];
      let hosts = 0;
      for (let i = 0; i < seatCount; i++) {
        const flags = r.u8();
        if (flags > 63) refuse();
        const liveness = pick(LIVENESS, r.u8());
        const graceLeftMs = r.u32();
        const pauseLeftMs = r.u32();
        const pausesLeft = r.u8();
        const taken = (flags & 1) !== 0;
        const name = readName(r, !taken);
        if ((flags & 8) !== 0) hosts++;
        seats.push({ taken, ready: (flags & 2) !== 0, paused: (flags & 4) !== 0, away: (flags & 36) === 36, host: (flags & 8) !== 0, rematch: (flags & 16) !== 0, liveness, graceLeftMs, pauseLeftMs, pausesLeft, name: taken ? name : '' });
      }
      // Exactly one host, seated; the receiver's own seat is taken and is not the host's.
      if (hosts !== 1 || seats.some((s) => s.host && !s.taken) || !seats[you]!.taken || seats[you]!.host) refuse();
      const lastEnd = readFlag(r) ? readEnd(r, seatCount) : undefined;
      if ((phase === 'playing' || phase === 'finished') && (matchId === 0 || gameId === '')) refuse();
      if (phase === 'finished' ? lastEnd === undefined || lastEnd.matchId !== matchId : false) refuse();
      return { type: 'table', table: { id, revision, phase, gameId: gameId === '' ? undefined : gameId, options, seats, you, matchId, lastEnd } };
    }
    case TYPE_BYTE.ready: {
      const ready = readFlag(r);
      return { type: 'ready', ready, revision: r.u32() };
    }
    case TYPE_BYTE.start: {
      const matchId = r.u32();
      const round = r.u16();
      const seed = r.u32();
      const gameId = readId(r);
      const simAbi = readAscii(r, ABI_PATTERN, 64);
      const options = readOptions(r);
      const count = r.u8();
      const you = r.u8();
      if (r.failed || matchId === 0 || count < 2 || count > MAX_SEATS || you >= count) refuse();
      const names: string[] = [];
      for (let i = 0; i < count; i++) names.push(readName(r, false));
      return { type: 'start', match: { matchId, round, seed, gameId, simAbi, options, names, you } };
    }
    case TYPE_BYTE.pause: {
      const paused = readFlag(r);
      return { type: 'pause', paused, why: pick(PAUSE_WHYS, r.u8()) };
    }
    case TYPE_BYTE.rematch:
      return { type: 'rematch', want: readFlag(r) };
    case TYPE_BYTE.end:
      return { type: 'end', end: readEnd(r, MAX_SEATS) };
    case TYPE_BYTE.leave:
      return { type: 'leave', reason: pick(LEAVE_REASONS, r.u8()) };
    case TYPE_BYTE.game: {
      const matchId = r.u32();
      if (matchId === 0) refuse();
      // A copy: the payload outlives the datagram buffer it came in.
      return { type: 'game', matchId, payload: r.take(r.remaining).slice() };
    }
    case TYPE_BYTE.abandon: {
      const matchId = r.u32();
      if (matchId === 0) refuse();
      return { type: 'abandon', matchId, reason: pick(ABANDON_REASONS, r.u8()) };
    }
    case TYPE_BYTE.duck: {
      const stage = pick(DUCK_STAGES, r.u8());
      const breed = DUCK_BREEDS[r.u8() - 1];
      const wear = readWear(r);
      return { type: 'duck', duck: { stage, ...(breed !== undefined ? { breed } : {}), ...(wear !== undefined ? { wear } : {}) } };
    }
    case TYPE_BYTE.say: {
      const matchId = r.u32();
      if (matchId === 0) refuse();
      return { type: 'say', matchId, what: r.u8() };
    }
    default:
      return refuse();
  }
}

/**
 * The message in `bytes`, or undefined when it is not one this build accepts. Never throws.
 * `channel` is where it arrived: the unreliable channel carries game messages only.
 */
export function decodeMessage(bytes: Uint8Array, channel: 'reliable' | 'state' = 'reliable'): SessionMessage | undefined {
  if (bytes.length < 1) return undefined;
  const type = bytes[0]!;
  const cap = type === TYPE_BYTE.game ? (channel === 'state' ? MAX_STATE_PAYLOAD_BYTES : MAX_GAME_PAYLOAD_BYTES) + 5 : MAX_LOBBY_MESSAGE_BYTES;
  if (bytes.length > cap) return undefined;
  const r = new ByteReader(bytes, 1);
  try {
    const message = decodeBody(type, r, channel);
    // Every field was inside the message, and nothing is left over.
    return r.failed || r.remaining !== 0 ? undefined : message;
  } catch (error) {
    if (error instanceof Refuse) return undefined;
    throw error;
  }
}

/** One table option, checked: both parts are identifiers. */
export function cleanOptions(options: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(options)) if (isWireId(key) && isWireId(value) && Object.keys(out).length < MAX_OPTIONS) out[key] = value;
  return out;
}
