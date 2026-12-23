/**
 * Test doubles for the session layer and the layers built on it. Not for production.
 *
 * - `simTable(options)`: a host and one or more guests on the simulated network (the transport's
 *   real endpoints, a stand-in packet protector, a manual clock), each pair joined by a
 *   `PeerSession`, with helpers to let simulated time pass and to cut and mend a link.
 * - `NIM`: a tiny turn-based game (model A) with a real snapshot, restore and hash.
 * - `seededRandom(seed)`: a `RandomSource` that gives the same bytes every run.
 */

import { createRng, hash32 } from '../../engine/contracts/rng.js';
import { manualClock, type ManualClock } from '../../engine/loop/clock.js';
import type { RandomSource } from '../crypto/primitives.js';
import { joinTable, type GuestTable } from './guest.js';
import { createHostTable, type HostTable } from './host.js';
import type { LinkConditions } from '../sim/conditions.js';
import { createSimNetwork, type SimNetwork } from '../sim/network.js';
import type { Connection } from '../transport/connection.js';
import { createEndpoint, type Endpoint } from '../transport/endpoint.js';
import type { NetAddress } from '../transport/socket.js';
import { scriptedHandshake } from '../transport/testkit.js';
import { SESSION_PROTOCOL_ID, SESSION_TRANSPORT_TIMEOUT_MS, type SessionLimits, type SessionTiming } from './limits.js';
import { linkOf } from './link.js';
import { createPeerSession, type PeerSelf, type PeerSession } from './peer.js';
import type { MatchLink, TableGame } from './table.js';
import type { TurnGame } from './turn.js';
import type { GameRef, TableSummary } from './wire.js';

/** A `RandomSource` with a seed. */
export function seededRandom(seed: number): RandomSource {
  const rng = createRng(hash32(`session-test|${seed}`));
  return (count) => {
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) out[i] = rng.u32() & 0xff;
    return out;
  };
}

/** The one game the kit's builds have, unless a test says otherwise. */
export const NIM_GAME: TableGame = Object.freeze({ id: 'nim', simAbi: 'nim-1', seats: Object.freeze({ min: 2, max: 3 }), options: Object.freeze([Object.freeze({ key: 'pile', values: Object.freeze(['small', 'large']), default: 'small' })]) });

export interface SimTableOptions {
  /** Guests (default 1). */
  readonly guests?: number;
  readonly seed?: number;
  readonly conditions?: LinkConditions;
  /** What each end says about itself; index 0 is the host. Missing entries get defaults. */
  readonly selves?: readonly Partial<PeerSelf>[];
  readonly games?: readonly GameRef[];
  readonly timing?: Partial<SessionTiming>;
  readonly limits?: Partial<SessionLimits>;
  /** The host's table summary for its hellos. */
  readonly hostTable?: () => TableSummary | undefined;
}

/** One guest's end and the host's end of the same link. */
export interface SimSeat {
  readonly address: NetAddress;
  readonly endpoint: Endpoint;
  /** The guest's connection to the host, and the host's to the guest. */
  readonly guestConnection: Connection;
  readonly hostConnection: Connection;
  /** The guest's session with the host. */
  readonly session: PeerSession;
  /** The host's session with this guest. */
  readonly hostSession: PeerSession;
}

export interface SimTable {
  readonly clock: ManualClock;
  readonly network: SimNetwork;
  readonly hostAddress: NetAddress;
  readonly host: Endpoint;
  readonly guests: readonly SimSeat[];
  run(ms: number, stepMs?: number): void;
  runUntil(done: () => boolean, maxMs: number, stepMs?: number): boolean;
  /** Cuts or mends the link between the host and guest `index`. */
  cut(index?: number): void;
  mend(index?: number): void;
}

/** A host and its guests, connected, every peer session past its hello (unless the hellos cannot agree). */
export function simTable(options: SimTableOptions = {}): SimTable {
  const seed = options.seed ?? 1;
  const count = options.guests ?? 1;
  const clock = manualClock(1000);
  const network = createSimNetwork({ clock, seed, ...(options.conditions === undefined ? {} : { conditions: options.conditions }) });
  const ids = createRng(hash32(`session-ids|${seed}`));
  const tuning = { timeoutMs: SESSION_TRANSPORT_TIMEOUT_MS };
  const script = { messages: 3, protectorKey: 0x5eed + seed };
  const games = options.games ?? [{ id: NIM_GAME.id, simAbi: NIM_GAME.simAbi }];
  const self = (index: number): PeerSelf => ({ name: index === 0 ? 'Host Duck' : `Guest ${index}`, app: '0.3.0-test', games, ...options.selves?.[index] });
  const sessionOptions = { clock, ...(options.timing === undefined ? {} : { timing: options.timing }), ...(options.limits === undefined ? {} : { limits: options.limits }) };

  const hostAddress: NetAddress = { host: '10.0.0.1', port: 47000 };
  const host = createEndpoint({ socket: network.bind(hostAddress), clock, protocolId: SESSION_PROTOCOL_ID, tuning, randomU32: () => ids.u32() });
  host.listen({ handshake: () => scriptedHandshake('responder', script) });

  const run = (ms: number, stepMs = 1): void => {
    const end = clock.now() + ms;
    while (clock.now() < end) clock.advance(Math.min(stepMs, end - clock.now()));
  };
  const runUntil = (done: () => boolean, maxMs: number, stepMs = 1): boolean => {
    const end = clock.now() + maxMs;
    clock.flush();
    while (!done() && clock.now() < end) clock.advance(Math.min(stepMs, end - clock.now()));
    return done();
  };

  const guests: SimSeat[] = [];
  for (let i = 1; i <= count; i++) {
    const address: NetAddress = { host: `10.0.0.${i + 1}`, port: 47000 };
    const endpoint = createEndpoint({ socket: network.bind(address), clock, protocolId: SESSION_PROTOCOL_ID, tuning, randomU32: () => ids.u32() });
    let accepted: Connection | undefined;
    const stop = host.onConnection((c) => void (accepted ??= c));
    const dialled = endpoint.connect(hostAddress, { handshake: scriptedHandshake('initiator', script) });
    const ok = runUntil(() => dialled.state === 'connected' && accepted !== undefined, 20_000);
    stop();
    if (!ok || accepted === undefined) throw new Error(`simTable: guest ${i} did not connect (${dialled.state})`);
    const hostSession = createPeerSession({ ...sessionOptions, link: linkOf(accepted), self: self(0), ...(options.hostTable === undefined ? {} : { table: options.hostTable }) });
    const session = createPeerSession({ ...sessionOptions, link: linkOf(dialled), self: self(i) });
    runUntil(() => hostSession.state !== 'greeting' && session.state !== 'greeting', 20_000);
    guests.push({ address, endpoint, guestConnection: dialled, hostConnection: accepted, session, hostSession });
  }

  return {
    clock,
    network,
    hostAddress,
    host,
    guests,
    run,
    runUntil,
    cut: (index = 0) => network.cut(hostAddress, guests[index]!.address),
    mend: (index = 0) => network.mend(hostAddress, guests[index]!.address),
  };
}

export interface SimLobbyOptions extends Omit<SimTableOptions, 'games'> {
  /** Seats at the table (default: one for the host and one for each guest). */
  readonly seats?: number;
  /** The LAN games of the host's build and of the guests' (default: `NIM_GAME`). */
  readonly hostGames?: readonly TableGame[];
  readonly guestGames?: readonly TableGame[];
}

export interface SimLobby extends SimTable {
  readonly hostTable: HostTable;
  /** One per guest, in order; a guest the table refused is 'closed'. */
  readonly guestTables: readonly GuestTable[];
}

/** `simTable` with a hosted table and every guest asking for a seat. */
export function simLobby(options: SimLobbyOptions = {}): SimLobby {
  const hostGames = options.hostGames ?? [NIM_GAME];
  const guestGames = options.guestGames ?? [NIM_GAME];
  const refs = (games: readonly TableGame[]): GameRef[] => games.map((g) => ({ id: g.id, simAbi: g.simAbi }));
  const count = options.guests ?? 1;
  const selves = Array.from({ length: count + 1 }, (_, index) => ({ games: refs(index === 0 ? hostGames : guestGames), ...options.selves?.[index] }));
  const t = simTable({ ...options, selves });
  const timing = options.timing === undefined ? {} : { timing: options.timing };
  const hostTable = createHostTable({ clock: t.clock, random: seededRandom(options.seed ?? 1), name: selves[0]?.name ?? 'Host Duck', games: hostGames, seats: options.seats ?? count + 1, ...timing });
  const guestTables = t.guests.map((g) => {
    hostTable.attach(g.hostSession);
    const guest = joinTable({ session: g.session, clock: t.clock, games: guestGames, ...timing });
    t.runUntil(() => guest.status !== 'joining', 20_000);
    return guest;
  });
  return { ...t, hostTable, guestTables };
}

export interface SimMatch extends SimLobby {
  /** The match as each seat sees it: `links[0]` is the host's. */
  readonly links: readonly MatchLink[];
}

/** `simLobby` with a match of `gameId` running: game chosen, options set, everybody ready, started. */
export function simMatch(options: SimLobbyOptions & { readonly gameId?: string; readonly tableOptions?: Readonly<Record<string, string>> } = {}): SimMatch {
  const l = simLobby(options);
  const gameId = options.gameId ?? (options.hostGames ?? [NIM_GAME])[0]!.id;
  if (!l.hostTable.chooseGame(gameId)) throw new Error(`simMatch: the table cannot play ${gameId}`);
  for (const [key, value] of Object.entries(options.tableOptions ?? {})) if (!l.hostTable.setOption(key, value)) throw new Error(`simMatch: no option ${key}=${value}`);
  const revision = l.hostTable.state.revision;
  l.runUntil(() => l.guestTables.every((g) => g.state?.revision === revision), 20_000);
  for (const guest of l.guestTables) guest.setReady(true);
  if (!l.runUntil(() => l.hostTable.startBlock() === undefined, 20_000)) throw new Error(`simMatch: cannot start (${String(l.hostTable.startBlock())})`);
  l.hostTable.start();
  if (!l.runUntil(() => l.guestTables.every((g) => g.match !== undefined), 20_000)) throw new Error('simMatch: a guest did not get the start');
  return { ...l, links: [l.hostTable.match!, ...l.guestTables.map((g) => g.match!)] };
}

/** The state of `NIM`. */
export interface NimState {
  pile: number;
  toMove: number;
  seats: number;
  /** The seat that took the last stone, once the pile is empty. */
  winner: number | undefined;
}

/**
 * Nim, for tests of model A: a pile of stones, each seat in turn takes one, two or three, and
 * whoever takes the last one wins. A move is one byte (the number taken). The 'pile' option picks
 * 9 or 21 stones; the seed picks who begins.
 */
export const NIM: TurnGame<NimState> = {
  init: ({ seed, seats, round, options }) => ({ pile: options['pile'] === 'large' ? 21 : 9, toMove: (seed + round) % seats, seats, winner: undefined }),
  turn: (s) => (s.pile === 0 ? undefined : s.toMove),
  legal: (s, seat, move) => s.pile > 0 && seat === s.toMove && move.length === 1 && move[0]! >= 1 && move[0]! <= 3 && move[0]! <= s.pile,
  apply(s, seat, move) {
    s.pile -= move[0]!;
    if (s.pile === 0) s.winner = seat;
    else s.toMove = (s.toMove + 1) % s.seats;
  },
  hash: (s) => hash32(Uint8Array.of(s.pile, s.toMove, s.seats, s.winner ?? 255)),
  snapshot: (s) => Uint8Array.of(s.pile, s.toMove, s.seats, s.winner ?? 255),
  restore(bytes) {
    if (bytes.length !== 4) throw new RangeError('nim: a snapshot is four bytes');
    const [pile, toMove, seats, winner] = bytes as unknown as [number, number, number, number];
    if (pile > 21 || seats < 2 || seats > 8 || toMove >= seats || (winner !== 255 && winner >= seats) || (winner !== 255) !== (pile === 0)) throw new RangeError('nim: not a state');
    return { pile, toMove, seats, winner: winner === 255 ? undefined : winner };
  },
  winner: (s) => s.winner,
};
