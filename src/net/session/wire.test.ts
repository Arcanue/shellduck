import { describe, expect, it } from 'vitest';

import { createRng } from '../../engine/contracts/rng.js';
import { MAX_GAMES, MAX_GAME_PAYLOAD_BYTES, MAX_LOBBY_MESSAGE_BYTES, MAX_SEATS, MAX_STATE_PAYLOAD_BYTES } from './limits.js';
import { decodeMessage, encodeMessage, isChat, isWireId, type SessionMessage, type WireSeat, type WireTable } from './wire.js';

const seat = (over: Partial<WireSeat> = {}): WireSeat => ({ taken: true, ready: false, paused: false, away: false, host: false, rematch: false, liveness: 'ok', graceLeftMs: 0, pauseLeftMs: 0, pausesLeft: 2, name: 'Pip', ...over });
const table = (over: Partial<WireTable> = {}): WireTable => ({
  id: '0123456789abcdef',
  revision: 3,
  phase: 'lobby',
  gameId: 'tic-tac-toe',
  options: { first: 'host', size: 'x3' },
  seats: [seat({ host: true, ready: true, name: 'Host Duck' }), seat({ name: 'Guest' })],
  you: 1,
  matchId: 0,
  lastEnd: undefined,
  ...over,
});

const SAMPLES: readonly SessionMessage[] = [
  { type: 'hello', version: 1, minVersion: 1, app: '0.3.0-alpha.1', name: 'Pip', games: [{ id: 'tic-tac-toe', simAbi: 'ttt-1' }, { id: 'nim', simAbi: 'nim-1' }], table: undefined },
  { type: 'hello', version: 3, minVersion: 2, app: '1.0.0', name: 'Quackers', games: [], table: { open: true, phase: 'lobby', seatsTaken: 1, seatsTotal: 2, gameId: 'nim' } },
  { type: 'status', table: undefined },
  { type: 'status', table: { open: false, phase: 'playing', seatsTaken: 2, seatsTotal: 2, gameId: undefined } },
  { type: 'join' },
  { type: 'refused', reason: 'full' },
  { type: 'table', table: table() },
  { type: 'table', table: table({ phase: 'playing', matchId: 77, seats: [seat({ host: true, ready: true, paused: true, away: true, pauseLeftMs: 60_000, name: 'Host Duck' }), seat({ ready: true, liveness: 'waiting', graceLeftMs: 21_500, pausesLeft: 0 })] }) },
  { type: 'table', table: table({ phase: 'finished', matchId: 77, lastEnd: { matchId: 77, reason: 'finished', winner: 'draw', seat: undefined }, seats: [seat({ host: true, ready: true, rematch: true }), seat(), seat({ taken: false, name: '' })], you: 1 }) },
  { type: 'ready', ready: true, revision: 12 },
  { type: 'start', match: { matchId: 5, round: 2, seed: 0xdeadbeef, gameId: 'nim', simAbi: 'nim-1', options: { pile: 'large' }, names: ['Host Duck', 'Pip'], you: 1 } },
  { type: 'pause', paused: true, why: 'away' },
  { type: 'rematch', want: false },
  { type: 'end', end: { matchId: 9, reason: 'peer-timeout', winner: undefined, seat: 1 } },
  { type: 'end', end: { matchId: 9, reason: 'forfeit', winner: 0, seat: 1 } },
  { type: 'leave', reason: 'table-closed' },
  { type: 'game', matchId: 4, payload: Uint8Array.of(1, 2, 3, 250) },
  { type: 'abandon', matchId: 4, reason: 'desync' },
  { type: 'duck', duck: { stage: 'grown', breed: 'mallard' } },
  { type: 'duck', duck: { stage: 'egg' } },
  { type: 'duck', duck: { stage: 'legend', breed: 'call', wear: { head: 'top-hat', eyes: '3d-glasses', neck: 'x'.repeat(24), body: 'b' } } },
  { type: 'say', matchId: 4, what: 2 },
];

describe('the lobby codec', () => {
  it('reads back every message it writes', () => {
    for (const message of SAMPLES) expect(decodeMessage(encodeMessage(message)), message.type).toEqual(message);
  });

  it('refuses a message that is cut short or has bytes left over', () => {
    for (const message of SAMPLES) {
      const bytes = encodeMessage(message);
      // A game message's payload is "the rest", so a shorter or longer one is another valid payload.
      if (message.type === 'game') continue;
      for (let cut = 1; cut < bytes.length; cut++) expect(decodeMessage(bytes.subarray(0, cut)), `${message.type} cut at ${cut}`).toBeUndefined();
      expect(decodeMessage(Uint8Array.of(...bytes, 0)), `${message.type} with a byte too many`).toBeUndefined();
    }
    expect(decodeMessage(new Uint8Array(0))).toBeUndefined();
    expect(decodeMessage(Uint8Array.of(99))).toBeUndefined();
    expect(decodeMessage(Uint8Array.of(8))).toBeUndefined();
  });

  it('holds every message to the size of its kind', () => {
    const join = new Uint8Array(MAX_LOBBY_MESSAGE_BYTES + 1);
    join[0] = 3;
    expect(decodeMessage(join)).toBeUndefined();
    const biggest = encodeMessage({ type: 'game', matchId: 1, payload: new Uint8Array(MAX_GAME_PAYLOAD_BYTES) });
    expect(decodeMessage(biggest)?.type).toBe('game');
    expect(decodeMessage(Uint8Array.of(...biggest, 0))).toBeUndefined();
    expect(() => encodeMessage({ type: 'game', matchId: 1, payload: new Uint8Array(MAX_GAME_PAYLOAD_BYTES + 1) })).toThrow(RangeError);
    // The unreliable channel carries game messages of one datagram, and nothing else.
    const small = encodeMessage({ type: 'game', matchId: 1, payload: new Uint8Array(MAX_STATE_PAYLOAD_BYTES) });
    expect(decodeMessage(small, 'state')?.type).toBe('game');
    expect(decodeMessage(encodeMessage({ type: 'game', matchId: 1, payload: new Uint8Array(MAX_STATE_PAYLOAD_BYTES + 1) }), 'state')).toBeUndefined();
    expect(decodeMessage(encodeMessage({ type: 'join' }), 'state')).toBeUndefined();
    expect(decodeMessage(encodeMessage({ type: 'pause', paused: true, why: 'player' }), 'state')).toBeUndefined();
  });

  it('refuses lists longer than the caps', () => {
    const games = Array.from({ length: MAX_GAMES + 1 }, (_, i) => ({ id: `g${i}`, simAbi: 'a' }));
    expect(() => encodeMessage({ type: 'hello', version: 1, minVersion: 1, app: '1', name: 'x', games, table: undefined })).toThrow(RangeError);
    // Hand-built: a hello that claims 200 games.
    const good = encodeMessage({ type: 'hello', version: 1, minVersion: 1, app: '1', name: 'x', games: [], table: undefined });
    const forged = good.slice();
    forged[forged.length - 2] = 200;
    expect(decodeMessage(forged)).toBeUndefined();
    expect(() => encodeMessage({ type: 'table', table: table({ seats: Array.from({ length: MAX_SEATS + 1 }, () => seat()) }) })).toThrow(RangeError);
  });

  it('accepts identifiers of [a-z0-9-] only, so no peer text but a name reaches the screen', () => {
    expect(isWireId('tic-tac-toe')).toBe(true);
    for (const bad of ['', 'Tic', 'a b', 'a\u001b[2J', '../etc', '__proto__', 'constructor!', '-a', 'a-', 'x'.repeat(41), 'café']) expect(isWireId(bad), JSON.stringify(bad)).toBe(false);
    expect(() => encodeMessage({ type: 'start', match: { matchId: 1, round: 0, seed: 1, gameId: '../../x', simAbi: 'a', options: {}, names: ['a', 'b'], you: 1 } })).toThrow(RangeError);
    expect(() => encodeMessage({ type: 'table', table: table({ options: { 'bad key': 'x' } }) })).toThrow(RangeError);
    // On the wire: a game id with an escape byte in it.
    const bytes = encodeMessage({ type: 'status', table: { open: true, phase: 'lobby', seatsTaken: 1, seatsTotal: 2, gameId: 'nim' } });
    const at = bytes.length - 3;
    expect(String.fromCharCode(...bytes.subarray(at))).toBe('nim');
    const forged = bytes.slice();
    forged[at] = 0x1b;
    expect(decodeMessage(forged)).toBeUndefined();
  });

  it('cleans a hostile display name at the door', () => {
    const hostile = '\u001b]0;pwned\u0007\u001b[2J\u202eevil\u0000name\r\nsecond line';
    const hello = decodeMessage(encodeMessage({ type: 'hello', version: 1, minVersion: 1, app: '1', name: hostile, games: [], table: undefined }));
    expect(hello?.type).toBe('hello');
    const name = (hello as Extract<SessionMessage, { type: 'hello' }>).name;
    // eslint-disable-next-line no-control-regex
    expect(name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect([...name].length).toBeLessThanOrEqual(24);
    // Raw bytes a modified build could send: an escape sequence as the name.
    const good = encodeMessage({ type: 'hello', version: 1, minVersion: 1, app: '1', name: 'abcdef', games: [], table: undefined });
    const raw = good.slice();
    const at = raw.indexOf(0x61);
    raw.set([0x1b, 0x5b, 0x32, 0x4a, 0x07, 0x9b], at);
    const forged = decodeMessage(raw) as Extract<SessionMessage, { type: 'hello' }>;
    // eslint-disable-next-line no-control-regex
    expect(forged.name).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    // A name of nothing visible gets the fallback, never an empty cell run.
    const blank = decodeMessage(encodeMessage({ type: 'hello', version: 1, minVersion: 1, app: '1', name: '\u200b\u200b', games: [], table: undefined })) as Extract<SessionMessage, { type: 'hello' }>;
    expect(blank.name).toBe('Mystery Duck');
  });

  it('refuses a table that cannot be: no host, two hosts, the receiver in the host seat or in a free one', () => {
    const forge = (t: WireTable): SessionMessage | undefined => decodeMessage(encodeMessage({ type: 'table', table: t }));
    expect(forge(table())?.type).toBe('table');
    expect(forge(table({ seats: [seat(), seat()] }))).toBeUndefined();
    expect(forge(table({ seats: [seat({ host: true }), seat({ host: true })] }))).toBeUndefined();
    expect(forge(table({ you: 0 }))).toBeUndefined();
    expect(forge(table({ seats: [seat({ host: true }), seat({ taken: false, name: '' })] }))).toBeUndefined();
    expect(forge(table({ phase: 'playing', matchId: 0 }))).toBeUndefined();
    expect(forge(table({ phase: 'finished', matchId: 4, lastEnd: undefined }))).toBeUndefined();
    expect(forge(table({ phase: 'finished', matchId: 4, lastEnd: { matchId: 5, reason: 'finished', winner: 0, seat: undefined } }))).toBeUndefined();
  });

  it('refuses numbers out of range: phases, reasons, seats, flags, versions', () => {
    const tamper = (message: SessionMessage, at: number, value: number): SessionMessage | undefined => {
      const bytes = encodeMessage(message).slice();
      bytes[at < 0 ? bytes.length + at : at] = value;
      return decodeMessage(bytes);
    };
    expect(tamper({ type: 'refused', reason: 'full' }, 1, 9)).toBeUndefined();
    expect(tamper({ type: 'leave', reason: 'left' }, 1, 3)).toBeUndefined();
    expect(tamper({ type: 'pause', paused: true, why: 'player' }, 1, 2)).toBeUndefined();
    expect(tamper({ type: 'pause', paused: true, why: 'player' }, 2, 7)).toBeUndefined();
    expect(tamper({ type: 'rematch', want: true }, 1, 255)).toBeUndefined();
    expect(tamper({ type: 'end', end: { matchId: 9, reason: 'finished', winner: 0, seat: undefined } }, 5, 8)).toBeUndefined();
    expect(tamper({ type: 'end', end: { matchId: 9, reason: 'finished', winner: 0, seat: undefined } }, 6, 100)).toBeUndefined();
    expect(tamper({ type: 'abandon', matchId: 4, reason: 'forfeit' }, 5, 3)).toBeUndefined();
    expect(tamper({ type: 'ready', ready: true, revision: 1 }, 1, 2)).toBeUndefined();
    // A hello whose oldest version is newer than its newest.
    expect(tamper({ type: 'hello', version: 1, minVersion: 1, app: '1', name: 'x', games: [], table: undefined }, 3, 2)).toBeUndefined();
    // Match id 0 means "no match": never valid in a game message.
    expect(decodeMessage(Uint8Array.of(13, 0, 0, 0, 0, 1))).toBeUndefined();
  });

  it('takes a duck from its lists and a quick say as a number, and nothing longer', () => {
    // A breed only the sender knows is none, whichever end is the newer one.
    expect(decodeMessage(encodeMessage({ type: 'duck', duck: { stage: 'legend', breed: 'space-duck' } }))).toEqual({ type: 'duck', duck: { stage: 'legend' } });
    expect(decodeMessage(Uint8Array.of(15, 3, 200, 0))).toEqual({ type: 'duck', duck: { stage: 'grown' } });
    expect(decodeMessage(Uint8Array.of(15, 6, 1, 0))).toBeUndefined();
    // A phrase only the sender knows is a message all the same: the hub lets it pass.
    expect(decodeMessage(Uint8Array.of(16, 1, 0, 0, 0, 255))).toEqual({ type: 'say', matchId: 1, what: 255 });
    expect(decodeMessage(Uint8Array.of(16, 0, 0, 0, 0, 1))).toBeUndefined();
    for (const what of [-1, 1.5, 256, Number.NaN]) expect(() => encodeMessage({ type: 'say', matchId: 1, what })).toThrow(RangeError);
    // Words where the number should be.
    expect(decodeMessage(Uint8Array.of(16, 1, 0, 0, 0, ...new TextEncoder().encode('hello')))).toBeUndefined();
    for (const message of SAMPLES) {
      const bytes = encodeMessage(message);
      expect(isChat(bytes), message.type).toBe(message.type === 'duck' || message.type === 'say');
      expect(decodeMessage(bytes, 'state') !== undefined, message.type).toBe(message.type === 'game');
    }
    expect(isChat(new Uint8Array(4000).fill(16))).toBe(false);
  });

  it('takes what a duck wears in the four places it knows; what cannot be is left out, not refused', () => {
    const duck = (...worn: (readonly number[])[]): SessionMessage | undefined => decodeMessage(Uint8Array.of(15, 3, 2, worn.length, ...worn.flat()));
    const worn = (place: number, id: string): number[] => [place, id.length, ...new TextEncoder().encode(id)];
    const bare = { type: 'duck', duck: { stage: 'grown', breed: 'mallard' } };
    expect(duck()).toEqual(bare);
    expect(duck(worn(1, 'crown'), worn(3, 'scarf-2'))).toEqual({ type: 'duck', duck: { ...bare.duck, wear: { head: 'crown', neck: 'scarf-2' } } });
    // A fifth place of a newer build, no place, and ids that are none: the rest stays.
    for (const odd of [worn(5, 'boots'), worn(0, 'hat'), worn(1, ''), worn(1, 'Top Hat'), worn(1, '\u001b[2J'), worn(1, '../x'), worn(1, '__proto__'), worn(1, 'x'.repeat(25)), worn(1, 'x'.repeat(200))]) {
      expect(duck(odd), JSON.stringify(odd)).toEqual(bare);
      expect(duck(odd, worn(2, 'monocle'))).toEqual({ type: 'duck', duck: { ...bare.duck, wear: { eyes: 'monocle' } } });
    }
    // Cut short, it is no message.
    for (const cut of [[], [1], [1, 5, 0x61], [1, 255]]) expect(duck(cut)).toBeUndefined();
    // This end leaves out the same: nothing of it reaches the wire.
    expect(encodeMessage({ type: 'duck', duck: { stage: 'grown', breed: 'mallard', wear: { head: 'Top Hat', eyes: 'x'.repeat(25), neck: '', ...({ feet: 'boots' } as object) } } })).toEqual(Uint8Array.of(15, 3, 2, 0));
    expect(encodeMessage({ type: 'duck', duck: { stage: 'grown', breed: 'mallard', wear: {} } })).toEqual(Uint8Array.of(15, 3, 2, 0));
  });

  it('never throws on any bytes, and what it accepts it can write again', () => {
    const rng = createRng(20261220);
    let accepted = 0;
    for (let i = 0; i < 4000; i++) {
      const length = rng.int(80);
      const bytes = new Uint8Array(length);
      for (let j = 0; j < length; j++) bytes[j] = rng.u32() & 0xff;
      if (length > 0 && rng.chance(0.7)) bytes[0] = 1 + rng.int(16);
      const message = decodeMessage(bytes, rng.chance(0.2) ? 'state' : 'reliable');
      if (message !== undefined) {
        accepted++;
        expect(() => encodeMessage(message)).not.toThrow();
      }
    }
    expect(accepted).toBeGreaterThan(0);
    // Every valid message with one byte changed: refused or still a message, never a throw.
    for (const sample of SAMPLES) {
      const bytes = encodeMessage(sample);
      for (let at = 0; at < bytes.length; at++) {
        for (const value of [0, 1, 0x1b, 0x7f, 0xff]) {
          const mutated = bytes.slice();
          mutated[at] = value;
          const message = decodeMessage(mutated);
          if (message !== undefined) expect(() => encodeMessage(message)).not.toThrow();
        }
      }
    }
  });

  it('gives options a null prototype, so no key can reach Object.prototype', () => {
    const decoded = decodeMessage(encodeMessage({ type: 'table', table: table() })) as Extract<SessionMessage, { type: 'table' }>;
    expect(Object.getPrototypeOf(decoded.table.options)).toBeNull();
    expect(({} as Record<string, unknown>)['first']).toBeUndefined();
  });
});
