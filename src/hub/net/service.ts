/**
 * LAN play for the hub: the one place that opens a network socket.
 *
 * ```text
 *  Multiplayer section ── LanService (src/hub/contracts/lan.ts) ── this file
 *                                                                   │
 *     identity + friends (src/net/identity)   pairing (src/net/pairing)   discovery (src/net/discovery)
 *                                                                   │
 *     one UDP endpoint (src/net/transport) with the friend handshake (src/net/crypto)
 *                                                                   │
 *     one PeerSession per online friend ── tables and matches (src/net/session) ── LAN games (games.ts)
 * ```
 *
 * Rules this file keeps (synthesis §3.12):
 * - **Off means off.** With `lan.enabled` false nothing here runs: no identity is read or made, no
 *   socket is opened, nothing is announced. Turning it off closes every connection and the socket.
 * - **Strangers get nothing.** The socket answers two things: a friend handshake from a pinned key,
 *   and a pairing attempt (with decoys when no code is on offer). Everything else is dropped by the
 *   transport before it reaches this file.
 * - **A peer can only move lobby state.** What arrives is decoded and limited by the session layer;
 *   here it becomes seats, ready flags and moves of a game this build has. No message starts a
 *   program, reaches a model or a prompt, or names a file.
 * - **The only files written** are `identity/` and `friends.json` in the Sudocade home (through
 *   `src/net/identity`), plus `config.json` through the settings store. No path comes from a peer.
 * - **Names are cleaned** where they enter (the decoder, the friends store) and every other text in
 *   a snapshot is this build's wording.
 *
 * Friends are "online" while a session with them is open. Sessions come from three places: a
 * computer found by discovery is dialled with the friend handshake (it answers only if both pinned
 * each other), an address the player typed, and friends dialling in. Two links to the same friend
 * are reduced to one by a rule both ends compute alike.
 */

import type { Clock, DuckFace, GameResultEvent } from '../../engine/contracts/index.js';
import { quickSay } from '../../engine/util/index.js';
import type { AtomicWriter, SudocadePaths, LanFriendView, LanNearbyView, LanPairingView, LanSeatView, LanService, LanSnapshot, LanState, LanTableView, SettingsStore } from '../contracts/index.js';
import { createHandshakeResponder, maskKeyHex, refusalFromLinkCode, sessionInitiatorDriver, sessionResponderDriver, systemRandom, toHex, type BuildInfo, type FriendLink, type HandshakeResponder, type RandomSource } from '../../net/crypto/index.js';
import { firstRunExplainer, nobodyFoundHelp, parseJoinAddress, statusMessage, terminalAppName, type DiscoveryStatus, type SudocadeJoiner, type SudocadePeer } from '../../net/discovery/index.js';
import { cleanPeerName, loadOrCreateIdentity, openFriendsStore, type FriendsStore, type Identity } from '../../net/identity/index.js';
import { createPairingHost, createPairingJoiner, pairingHostDriver, pairingJoinerDriver, responderDriver, type PairedLink, type PairedPeer, type PairingHost, type PairingOffer } from '../../net/pairing/index.js';
import {
  CloseCode,
  SESSION_MIN_VERSION,
  SESSION_PROTOCOL_ID,
  SESSION_TRANSPORT_TIMEOUT_MS,
  createHostTable,
  createPeerSession,
  joinTable,
  linkOf,
  type GuestTable,
  type HostTable,
  type MatchEnd,
  type MatchLink,
  type PeerClose,
  type PeerSession,
  type Said,
  type StartBlock,
  type TableNotice,
  type TableState,
} from '../../net/session/index.js';
import { createEndpoint, formatAddress, addressKey, type Connection, type DatagramSocket, type Endpoint, type NetAddress } from '../../net/transport/index.js';
import { tableGameOf, type LanGameAdapter, type LanPlay } from './games.js';
import { endCard, lanMatch, type LanMatch, type LanMatchFriend } from './match.js';

/** The part of `SudocadeDiscovery` the service uses (a test passes its own). */
export interface LanDiscovery {
  readonly status: DiscoveryStatus;
  /**
   * While this end dials the host discovery knows as `to`: tells it so (from this end's game `port`),
   * so the host knocks back and its firewall lets the hello in (the "double knock", research 05 §4.3).
   */
  announceJoin(to: string, port: number): void;
  /** The dial ended: the join intent is taken back. */
  withdrawJoin(): void;
  onStatus(handler: (status: DiscoveryStatus) => void): () => void;
  announce(options: { readonly port: number; readonly displayName: string }): void;
  update(changes: { readonly displayName?: string }): void;
  browse(): void;
  refresh(): void;
  peers(): SudocadePeer[];
  onPeers(handler: (peers: readonly SudocadePeer[]) => void): () => void;
  onJoiner(handler: (joiner: SudocadeJoiner) => void): () => void;
  close(): void;
}

export interface LanServiceOptions {
  readonly paths: Pick<SudocadePaths, 'identity' | 'friends'>;
  readonly settings: SettingsStore;
  /** Timers and elapsed time (`systemClock()` in the hub, a manual clock in tests). */
  readonly clock: Clock;
  /** The app version, for the handshake and for messages to people. */
  readonly version: string;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Opens the UDP socket. Called only while LAN play is on. */
  readonly openSocket: (options: { readonly host: string; readonly port: number }) => Promise<DatagramSocket>;
  /** Opens discovery; undefined (or left out) for none. Called only while LAN play is on. */
  readonly openDiscovery?: () => Promise<LanDiscovery | undefined>;
  /** The IP to bind (default every IPv4 interface). */
  readonly bindHost?: string;
  /** This computer's addresses on its networks, for "others can reach you at". */
  readonly localAddresses?: () => readonly string[];
  /** Turns a host name the player typed into an IP address. */
  readonly resolve?: (host: string) => Promise<string | undefined>;
  /** The LAN games of this build (the hub gives the catalog's, see `lanGamesFromCatalog`). */
  readonly games?: readonly LanGameAdapter[];
  readonly writer?: AtomicWriter;
  readonly random?: RandomSource;
  /** Epoch ms, for the times stored with friends (default `Date.now`). */
  readonly now?: () => number;
  /** A line for hub.log. Never holds a key, a code or an address. */
  readonly log?: (line: string) => void;
  /** A test switch degrades what this hub sends (`SUDOCADE_LAN_NETSIM`): the words shown about it. */
  readonly testConditions?: string;
  /** Tests only: another build's numbers for the friend handshake. */
  readonly build?: Partial<BuildInfo>;
  /** Tests only: the lobby version of another build. */
  readonly lobbyVersion?: number;
  /** The player's duck, which friends see across the table, and when it changes. Left out: they are not told of it. */
  readonly duck?: { face(): DuckFace; subscribe(listener: () => void): () => void };
  /**
   * A LAN match produced a result (once per game, only for moves both computers confirmed). The
   * hub books it with the duck like a local match's and raises the same `game.result` notice; no XP
   * or reward logic lives in LAN code.
   */
  readonly onResult?: (result: LanMatchResult) => void;
  /** A match of an engine game started: the hub plays it in its game slot. */
  readonly onMatch?: (match: LanMatch) => void;
}

/** A LAN match's result, from this computer's seat. */
export interface LanMatchResult {
  readonly gameId: string;
  readonly title: string;
  /** The engine's own result event of the game (neutral: `winner` names the winning seat). */
  readonly result: GameResultEvent;
  readonly localSeat: number;
  /** The result from this player's side. */
  readonly outcome: 'win' | 'loss' | 'draw';
  /** The game's own rating of it (`events.xpFor`): 0 means "not really played". */
  readonly rating?: number;
}

/** A result event read from the local seat's side ('win' with another seat as `winner` is a loss). */
export function lanOutcome(result: GameResultEvent, localSeat: number): 'win' | 'loss' | 'draw' {
  if (result.winner !== undefined) return result.winner === localSeat ? 'win' : 'loss';
  return result.outcome === 'win' ? 'win' : result.outcome === 'loss' ? 'loss' : 'draw';
}

/** What `sudocade doctor` and the tests read. */
export interface LanReport {
  readonly state: LanState;
  readonly problem?: string;
  readonly port?: number;
  readonly sockets: number;
  readonly friends: number;
  readonly online: number;
  readonly discovery: string;
}

/** The hub's LAN service: the shell's `LanService` plus what the composition root needs. */
export interface HubLanService extends LanService {
  /** Brings LAN play to what the settings say (nothing at all while it is off). Resolves when that is done. */
  open(): Promise<void>;
  /** Resolves when no start or stop is in flight. */
  settled(): Promise<void>;
  /** Stops everything and waits for the socket to close. */
  close(): Promise<void>;
  /** The player jumped to a session: a running match is held as "away". */
  noteJump(): void;
  /**
   * The player started a local game (`title`) in the hub's game slot: one game at a time, so a running
   * LAN match is held as "away" (within its pause allowance) and the player is told so.
   */
  noteLocalGame(title: string): void;
  /** The player looks at another part of the hub: a running match is held as "away". */
  noteAway(): void;
  report(): LanReport;
}

interface PeerEntry {
  readonly key: string;
  readonly publicKey: Uint8Array;
  readonly session: PeerSession;
  readonly connection: Connection;
  /** This end dialled. */
  readonly mine: boolean;
  /** Closed here as the second link to a friend: its end is not news. */
  dropped: boolean;
}

/** The transport protocol version the hub speaks in the friend handshake. */
export const LAN_PROTOCOL = 1;
/**
 * The handshake's sim-ABI token: the lobby's own format. Games are compared one by one in the lobby.
 * The handshake refuses any other token, so this names the oldest lobby this build still speaks, not
 * the newest: which one two builds use is for their hellos to agree on (`SESSION_VERSION`).
 */
export const LAN_ABI = `lobby-${SESSION_MIN_VERSION}`;
const NOBODY_HELP_AFTER_MS = 10_000;
const PAIRED_LINK_LINGER_MS = 5_000;
const NOTICE_MS = 30_000;

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * An IPv4 address of a local network (RFC 1918 private ranges, loopback, link-local, and the shared
 * 100.64/10 range some hotspots hand out). LAN play never dials anything else (DECISIONS O5).
 */
export function isLocalIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m === null) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/** How a match ended, in words for the local player. */
export function describeEnd(end: MatchEnd, names: readonly string[], you: number): string {
  const who = (seat: number | undefined): string => (seat === undefined ? 'A player' : seat === you ? 'You' : (names[seat] ?? 'The other player'));
  const result = end.winner === undefined ? ' Nobody wins.' : end.winner === 'draw' ? ' A draw.' : end.winner === you ? ' You win.' : ` ${who(end.winner)} wins.`;
  switch (end.reason) {
    case 'finished':
      return end.winner === 'draw' ? 'A draw.' : end.winner === you ? 'You won.' : end.winner === undefined ? 'The match is over.' : `${who(end.winner)} won.`;
    case 'forfeit':
      return `${who(end.seat)} gave up.${result}`;
    case 'peer-left':
      return end.seat === you ? `You left the match.${result}` : `${who(end.seat)} left, so the match is over.${result}`;
    case 'peer-timeout':
      return `The connection was lost, so the match is over.${end.winner === undefined ? ' It does not count.' : result}`;
    case 'turn-timeout':
      return `${who(end.seat)} ran out of time.${result}`;
    case 'desync':
      return 'The two computers disagreed about the game and could not fix it, so the match was stopped. Nobody wins.';
    case 'misbehaved':
      return `${end.seat === you ? 'This computer' : `${who(end.seat)}'s computer`} broke the rules of the game, so the match was stopped. Nobody wins.`;
    case 'table-closed':
      return 'The host closed the table, so the match is over.';
  }
}

/** Creates the LAN service. Nothing happens until `open()`. */
export function createLanService(options: LanServiceOptions): HubLanService {
  const { settings, paths, platform } = options;
  const time = options.clock;
  const random = options.random ?? systemRandom;
  const now = options.now ?? Date.now;
  // Every line passes the key-hex mask first (the hub log's own redaction runs after it).
  const toLog = options.log ?? (() => undefined);
  const log = (line: string): void => toLog(maskKeyHex(line));
  const adapters = (options.games ?? []).filter((g) => /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(g.id));
  const tableGames = adapters.map(tableGameOf);
  const gameRefs = adapters.map((g) => ({ id: g.id, simAbi: g.simAbi }));
  const terminal = terminalAppName(options.env);
  const build: BuildInfo = { protocol: LAN_PROTOCOL, app: /^[A-Za-z0-9._+-]{1,32}$/.test(options.version) ? options.version : '0.0.0', simAbi: LAN_ABI, ...options.build };

  let state: LanState = 'off';
  let problem: string | undefined;
  let portNote: string | undefined;
  let identity: Identity | undefined;
  let friends: FriendsStore | undefined;
  let endpoint: Endpoint | undefined;
  let responder: HandshakeResponder | undefined;
  let discovery: LanDiscovery | undefined;
  let discoveryTrouble: string | undefined;
  let searchingSince = 0;
  let pairingHost: PairingHost | undefined;
  let offer: PairingOffer | undefined;
  let pairingJoin: { readonly connection: Connection } | undefined;
  let pairingText: { text: string; tone: 'info' | 'success' | 'error' } | undefined;
  let sockets = 0;
  let closed = false;
  /** What is running was started with these. */
  let running: { port: number; name: string } | undefined;

  const peers = new Map<string, PeerEntry>();
  const greeting = new Set<PeerEntry>();
  /** Addresses being dialled, and discovery ids already tried (so one computer is dialled once). */
  const dialling = new Set<string>();
  const tried = new Map<string, string | null>();
  let hostTable: HostTable | undefined;
  let guest: { readonly table: GuestTable; readonly key: string } | undefined;
  /** Wants to sit at this friend's table as soon as a session with it is open. */
  let joinWhenOnline: string | undefined;
  /** `ears`: whoever draws the match and wants to hear what the friend says. */
  let play: { readonly link: MatchLink; readonly game: LanPlay; readonly ears: Set<(what: number) => void> } | undefined;
  /** Friends' ducks as last seen, by key: the picture stays when the connection goes. */
  const ducks = new Map<string, DuckFace>();
  let lastResult: string | undefined;
  let notice: LanSnapshot['notice'];
  let cancelNotice: (() => void) | undefined;
  let cancelNobody: (() => void) | undefined;
  const stops: (() => void)[] = [];
  const listeners = new Set<() => void>();
  let chain: Promise<void> = Promise.resolve();

  const emit = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        log(`lan: a listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  const say = (text: string, tone: 'info' | 'success' | 'error' = 'info'): void => {
    notice = { text, tone, at: now() };
    cancelNotice?.();
    cancelNotice = time.at(time.now() + NOTICE_MS, () => {
      notice = undefined;
      emit();
    });
    emit();
  };

  const displayName = (): string => {
    const set = settings.get().lan.name.trim();
    if (set !== '') return cleanPeerName(set);
    return identity === undefined ? 'Duck' : `Duck ${identity.fingerprint.slice(0, 4)}`;
  };

  const friendName = (key: string): string => friends?.list().find((f) => toHex(f.publicKey) === key)?.name ?? peers.get(key)?.session.peer?.name ?? 'A friend';
  /** The friend in another seat of this table. Tables seat two: for a guest it is the host. */
  const entryAt = (seat: number): PeerEntry | undefined => (guest !== undefined ? peers.get(guest.key) : [...peers.values()].find((e) => e.session === hostTable?.sessionAt(seat)));
  const titleOf = (id: string | undefined): string | undefined => adapters.find((g) => g.id === id)?.title;

  // ─── matches ─────────────────────────────────────────────────────────────────────────────────

  const startPlay = (link: MatchLink): void => {
    play?.game.dispose();
    play = undefined;
    lastResult = undefined;
    // "Bo joined the table." is old news now.
    notice = undefined;
    const adapter = adapters.find((g) => g.id === link.gameId);
    if (adapter === undefined) {
      link.abort('desync');
      return;
    }
    let game: LanPlay;
    try {
      game = adapter.play(link);
    } catch (error) {
      log(`lan: ${adapter.id} did not start: ${error instanceof Error ? error.message : String(error)}`);
      link.abort('desync');
      return;
    }
    const current = { link, game, ears: new Set<(what: number) => void>() };
    play = current;
    game.onChange(emit);
    game.onResult?.((result, localSeat, rating) => {
      try {
        options.onResult?.({ gameId: adapter.id, title: adapter.title, result, localSeat, outcome: lanOutcome(result, localSeat), ...(rating !== undefined ? { rating } : {}) });
      } catch (error) {
        log(`lan: result listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    link.onHeld(emit);
    // Who the other player is, for the picture and for the record kept with the friend (two seats: one opponent).
    const across = entryAt(1 - link.localSeat);
    const opponent = guest?.key ?? across?.key;
    const table = hostTable ?? guest?.table;
    const friend: LanMatchFriend | undefined =
      across === undefined || table === undefined || !across.session.chats
        ? undefined
        : {
            duck: () => ducks.get(across.key),
            send: (what) => void table.say(link.matchId, what),
            onSay(listener) {
              current.ears.add(listener);
              return () => void current.ears.delete(listener);
            },
          };
    link.onEnd((end) => {
      lastResult = describeEnd(end, link.names, link.localSeat);
      const outcome = end.winner === undefined ? undefined : end.winner === 'draw' ? 'draw' : end.winner === link.localSeat ? 'win' : 'loss';
      const friend = opponent === undefined ? undefined : friends?.list().find((f) => toHex(f.publicKey) === opponent);
      if (outcome !== undefined && friend !== undefined && link.names.length === 2) {
        void friends!.noteResult(friend.publicKey, outcome).then(emit, (error: unknown) => log(`lan: the record could not be saved: ${error instanceof Error ? error.message : String(error)}`));
      }
      // The last position stays at the table with the result; the model itself is done. A game with
      // a screen of its own still shows its last move there.
      if (play === current && game.screen === undefined) game.dispose();
      emit();
    });
    emit();
    if (game.screen !== undefined) options.onMatch?.(lanMatch(adapter, link, game.screen, () => hostTable?.state ?? guest?.table.state, friend));
  };

  /**
   * A friend said something about the match. Its screen shows it; when that is not there (this player
   * has closed the end card and the friend says "Good game!"), it is a line at the table, in nobody's
   * way: a problem that is still there stays.
   */
  const heard = (said: Said): void => {
    const words = quickSay(said.what)?.text;
    if (words === undefined || play === undefined || said.matchId !== play.link.matchId) return;
    if (play.ears.size > 0) for (const listener of [...play.ears]) listener(said.what);
    else if (settings.get().opponents.talk && notice?.tone !== 'error') say(`${play.link.names[said.seat] ?? 'Your friend'}: ${words}`);
  };

  const tableNotice = (n: TableNotice): void => {
    switch (n.kind) {
      case 'joined':
        return say(`${n.name} joined the table.`, 'success');
      case 'left':
        return say(`${n.name} left the table.`);
      case 'quit':
        return say(`${n.name} closed Sudocade or turned Friends off.`);
      case 'timed-out':
        return say(`${n.name} did not come back in time.`);
      case 'lost':
        return say(`The connection to ${n.name} was lost.`);
      case 'back':
        return say(`${n.name} is back.`, 'success');
      case 'pause-over':
        return say(`${n.name}'s pause ran out of time; the match goes on.`);
      case 'pause-refused':
        return say('No pauses left in this match.', 'error');
      case 'match-ended':
        return emit();
    }
  };

  const dropTables = (): void => {
    const dropped = play;
    play = undefined;
    if (hostTable !== undefined) {
      const table = hostTable;
      hostTable = undefined;
      table.close();
    }
    if (guest !== undefined) {
      const g = guest;
      guest = undefined;
      g.table.leave();
    }
    // Last, so the match's own screen hears how it ended.
    dropped?.game.dispose();
    joinWhenOnline = undefined;
  };

  const sitAt = (entry: PeerEntry): void => {
    if (guest !== undefined || hostTable !== undefined) return;
    joinWhenOnline = undefined;
    lastResult = undefined;
    const table = joinTable({ session: entry.session, clock: time, games: tableGames });
    const mine = { table, key: entry.key };
    guest = mine;
    table.onNotice(tableNotice);
    table.onMatch(startPlay);
    table.onSaid(heard);
    table.onChange(() => {
      if (table.status === 'closed' && guest === mine) {
        guest = undefined;
        play?.game.dispose();
        play = undefined;
        const why = table.closed;
        if (why !== undefined && why.reason !== 'left') say(why.text, why.reason === 'table-closed' || why.reason === 'host-quit' ? 'info' : 'error');
      }
      emit();
    });
    if (table.status === 'closed') {
      guest = undefined;
      say(table.closed?.text ?? 'The table could not be joined.', 'error');
    }
    emit();
  };

  // ─── friend sessions ─────────────────────────────────────────────────────────────────────────

  const gone = (entry: PeerEntry, close: PeerClose): void => {
    greeting.delete(entry);
    const wasOnline = peers.get(entry.key) === entry;
    if (wasOnline) peers.delete(entry.key);
    for (const [id, key] of tried) if (key === entry.key && wasOnline) tried.delete(id);
    if (!entry.dropped && close.reason !== 'duplicate' && close.reason !== 'done' && !(close.by === 'local' && (close.reason === 'quit' || close.reason === 'unfriended'))) {
      if (wasOnline || close.reason === 'version') say(close.text, close.reason === 'version' || close.reason === 'protocol' || close.reason === 'flood' ? 'error' : 'info');
    }
    emit();
  };

  const ready = (entry: PeerEntry): void => {
    greeting.delete(entry);
    if (identity === undefined || friends === undefined || !friends.isFriend(entry.publicKey)) {
      entry.dropped = true;
      entry.session.close('unfriended');
      return;
    }
    const existing = peers.get(entry.key);
    if (existing !== undefined && existing !== entry) {
      // Two links to one friend. Both ends pick the same one: of two dialled the same way the first
      // stays (unless it has gone quiet); of two that crossed, the one dialled by the smaller key.
      const keep = existing.mine === entry.mine ? (existing.session.liveness === 'ok' ? existing : entry) : existing.mine === compareBytes(identity.publicKey, entry.publicKey) < 0 ? existing : entry;
      const drop = keep === existing ? entry : existing;
      drop.dropped = true;
      if (keep === entry) peers.set(entry.key, entry);
      drop.session.close('duplicate');
      if (keep !== entry) return;
    } else peers.set(entry.key, entry);
    hostTable?.attach(entry.session);
    void friends.noteSeen(entry.publicKey, now(), entry.session.peer?.name).catch(() => undefined);
    if (joinWhenOnline === entry.key) sitAt(entry);
    emit();
  };

  const adopt = (connection: Connection, link: FriendLink, mine: boolean): PeerEntry => {
    const session = createPeerSession({ link: linkOf(connection), clock: time, self: { name: displayName(), app: build.app, games: gameRefs, ...(options.lobbyVersion !== undefined ? { version: options.lobbyVersion } : {}) }, table: () => hostTable?.summary(), ...(options.duck !== undefined ? { duck: () => options.duck!.face() } : {}) });
    const entry: PeerEntry = { key: toHex(link.publicKey), publicKey: link.publicKey, session, connection, mine, dropped: false };
    greeting.add(entry);
    session.onReady(() => ready(entry));
    session.onClose((close) => gone(entry, close));
    session.onPresence(emit);
    session.onDuck((duck) => {
      ducks.set(entry.key, duck);
      emit();
    });
    session.onLiveness(emit);
    // A friend asks for a seat and there is no table: say so (a hosted table answers for itself).
    session.onMessage((message) => {
      if (message.type === 'join' && hostTable === undefined) session.send({ type: 'refused', reason: 'no-table' });
    });
    if (session.state === 'ready') ready(entry);
    return entry;
  };

  /** The join intent on the air now (one at a time; a newer dial replaces it). */
  let joinIntent: object | undefined;
  /**
   * While this end dials `to`: when discovery knows the computer there, it is told that we are coming,
   * so it knocks back through its own firewall. Returns what ends the intent (call it once the dial is
   * over either way).
   */
  const announceJoining = (to: NetAddress): (() => void) => {
    const found = discovery;
    const point = endpoint;
    const peer = found?.peers().find((p) => p.id !== undefined && p.port === to.port && p.addresses.includes(to.host));
    if (found === undefined || point === undefined || peer?.id === undefined) return () => undefined;
    const mine = {};
    joinIntent = mine;
    try {
      found.announceJoin(peer.id, point.local.port);
    } catch (error) {
      log(`lan: join intent not announced: ${error instanceof Error ? error.message : String(error)}`);
      return () => undefined;
    }
    return () => {
      if (joinIntent !== mine) return;
      joinIntent = undefined;
      if (discovery !== found) return;
      try {
        found.withdrawJoin();
      } catch {
        // withdrawing is best effort; the record expires by itself
      }
    };
  };

  const nobodyAnswered = (to: NetAddress, what: string): string =>
    `Nothing answered at ${formatAddress(to)}. ${what} If that computer runs Linux with a firewall, it allows the port: sudo ufw allow ${to.port}/udp (or firewall-cmd --add-port=${to.port}/udp).`;

  /** Dials `to` with the friend handshake. `told` gets the outcome when the player asked for it. */
  const dial = (to: NetAddress, why: { readonly expect?: Uint8Array; readonly discoveryId?: string; readonly told?: boolean; readonly join?: boolean }): void => {
    if (endpoint === undefined || identity === undefined || friends === undefined) return;
    const store = friends;
    const where = addressKey(to);
    if (dialling.has(where)) return;
    for (const entry of [...peers.values(), ...greeting]) {
      if (addressKey(entry.connection.remote) === where) {
        if (why.discoveryId !== undefined) tried.set(why.discoveryId, entry.key);
        if (why.join === true && peers.get(entry.key) === entry) sitAt(entry);
        else if (why.join === true) joinWhenOnline = entry.key;
        else if (why.told === true) say(`Already connected to ${friendName(entry.key)}.`);
        return;
      }
    }
    const driver = sessionInitiatorDriver({ identity, build, isFriend: (key) => store.isFriend(key), random, ...(why.expect !== undefined ? { expect: why.expect } : {}) });
    let connection: Connection;
    try {
      connection = endpoint.connect(to, { handshake: driver });
    } catch (error) {
      if (why.told === true) say(`Could not connect: ${error instanceof Error ? error.message : 'too many connections'}.`, 'error');
      return;
    }
    dialling.add(where);
    const endJoin = announceJoining(to);
    let opened = false;
    connection.onOpen(() => {
      opened = true;
      endJoin();
      dialling.delete(where);
      const link = connection.peer as FriendLink | undefined;
      if (link?.kind !== 'friend') {
        connection.close(CloseCode.protocol);
        return;
      }
      if (why.discoveryId !== undefined) tried.set(why.discoveryId, toHex(link.publicKey));
      if (why.join === true && hostTable === undefined && guest === undefined) joinWhenOnline = toHex(link.publicKey);
      adopt(connection, link, true);
    });
    connection.onClose((info) => {
      dialling.delete(where);
      endJoin();
      if (opened) return;
      if (why.discoveryId !== undefined) tried.set(why.discoveryId, null);
      if (why.told !== true) return;
      const refusal = driver.refusal ?? (info.reason === 'rejected' ? refusalFromLinkCode(info.detail, build) : undefined);
      if (refusal !== undefined) say(refusal.text, 'error');
      else if (info.reason === 'connect-timeout') say(nobodyAnswered(to, 'Check the address and that Sudocade is open there with Friends on.'), 'error');
      else if (info.reason !== 'endpoint-closed' && info.reason !== 'local') say(`Could not connect to ${formatAddress(to)}.`, 'error');
    });
  };

  // ─── pairing ─────────────────────────────────────────────────────────────────────────────────

  /** Pins a paired computer's key. Resolves to the friend's name; rejects with words when it could not be kept. */
  const befriend = async (peer: PairedPeer): Promise<string> => {
    if (friends === undefined) throw new Error('Friends was turned off.');
    const result = await friends.add({ publicKey: peer.publicKey, name: peer.name }, now());
    if (!result.ok) throw new Error(result.message);
    return result.friend.name;
  };

  const accept = (connection: Connection): void => {
    const link = connection.peer as FriendLink | PairedLink | undefined;
    if (link?.kind === 'friend') {
      adopt(connection, link, false);
      return;
    }
    if (link?.kind !== 'paired') {
      connection.close(CloseCode.protocol);
      return;
    }
    // Somebody typed the code this hub shows. Pin the key; the link has done its work.
    offer = undefined;
    const cancel = time.at(time.now() + PAIRED_LINK_LINGER_MS, () => connection.close(CloseCode.done));
    connection.onClose(() => cancel());
    void befriend(link.peer).then(
      (name) => {
        pairingText = { text: `You and ${name} are now friends.`, tone: 'success' };
        emit();
      },
      (error: unknown) => {
        pairingText = { text: `The friend could not be saved. ${error instanceof Error ? error.message : String(error)}`, tone: 'error' };
        emit();
      },
    );
  };

  // ─── discovery ───────────────────────────────────────────────────────────────────────────────

  const lookAt = (found: readonly SudocadePeer[]): void => {
    if (friends !== undefined && friends.list().length > 0) {
      for (const peer of found) {
        if (peer.id === undefined || peer.protocol !== LAN_PROTOCOL || tried.has(peer.id)) continue;
        const address = peer.addresses[0];
        if (address === undefined) continue;
        tried.set(peer.id, null);
        dial({ host: address, port: peer.port }, { discoveryId: peer.id });
      }
    }
    emit();
  };

  // ─── start and stop ──────────────────────────────────────────────────────────────────────────

  const fail = (text: string): void => {
    state = 'failed';
    problem = text;
    log(`lan: could not start: ${text}`);
    emit();
  };

  const bringDown = async (): Promise<void> => {
    if (state === 'off') return;
    dropTables();
    for (const stop of stops.splice(0)) stop();
    cancelNobody?.();
    cancelNobody = undefined;
    for (const entry of [...peers.values(), ...greeting]) entry.session.close('quit');
    peers.clear();
    greeting.clear();
    dialling.clear();
    tried.clear();
    pairingHost?.close();
    pairingHost = undefined;
    offer = undefined;
    pairingJoin = undefined;
    pairingText = undefined;
    try {
      discovery?.close();
    } catch {
      // closing discovery is best effort
    }
    discovery = undefined;
    discoveryTrouble = undefined;
    joinIntent = undefined;
    const ending = endpoint;
    endpoint = undefined;
    responder = undefined;
    running = undefined;
    portNote = undefined;
    problem = undefined;
    state = 'off';
    emit();
    if (ending !== undefined) {
      await ending.close(CloseCode.quit).catch(() => undefined);
      sockets = Math.max(0, sockets - 1);
    }
  };

  const bringUp = async (): Promise<void> => {
    const wanted = settings.get().lan;
    state = 'starting';
    problem = undefined;
    emit();
    // Read once per hub run and kept while LAN play is switched off and on again: a second store on
    // the same file would not see what the first has not finished writing.
    if (identity === undefined) {
      const loaded = await loadOrCreateIdentity({ paths, platform, random });
      if (!loaded.ok) return fail(loaded.message);
      identity = loaded.identity;
      for (const warning of loaded.warnings) log(`lan: ${warning}`);
    }
    const me = identity;
    if (friends === undefined) {
      const opened = await openFriendsStore({ paths, self: me.publicKey, platform, ...(options.writer !== undefined ? { writer: options.writer } : {}) });
      if (!opened.ok) return fail(opened.message);
      friends = opened.store;
    }
    const store = friends;
    const host = options.bindHost ?? '0.0.0.0';
    let socket: DatagramSocket;
    try {
      socket = await options.openSocket({ host, port: wanted.port });
    } catch (first) {
      const kind = (first as { kind?: string } | undefined)?.kind;
      if (kind === 'in-use' && wanted.port !== 0) {
        try {
          socket = await options.openSocket({ host, port: 0 });
          portNote = `Port ${wanted.port} is in use by another program, so this time Sudocade listens on ${socket.local.port}. A friend who connects by address needs the new number.`;
        } catch {
          return fail(`Another program uses port ${wanted.port}. Close it, or choose another port in Settings, under Friends.`);
        }
      } else if (kind === 'denied') {
        return fail(`This computer does not let Sudocade open port ${wanted.port}. Choose another one in Settings, under Friends.`);
      } else {
        return fail(`Friends could not open its network port (${first instanceof Error ? first.message : String(first)}).`);
      }
    }
    sockets++;
    if (closed || !settings.get().lan.enabled) {
      await socket.close().catch(() => undefined);
      sockets--;
      state = 'off';
      emit();
      return;
    }
    const mine = createEndpoint({ socket, clock: time, protocolId: SESSION_PROTOCOL_ID, tuning: { timeoutMs: SESSION_TRANSPORT_TIMEOUT_MS }, onListenerError: (error) => log(`lan: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`) });
    endpoint = mine;
    responder = createHandshakeResponder({ identity: me, build, isFriend: (key) => store.isFriend(key), random });
    const answering = responder;
    pairingHost = createPairingHost({ identity: me, name: displayName(), random });
    mine.listen({
      handshake: () =>
        responderDriver({
          session: () => sessionResponderDriver(answering, { now: () => time.now() }),
          // Always answered, with decoys when no code is on offer: "no code" and "wrong code" look alike.
          ...(pairingHost !== undefined ? { pairing: () => pairingHostDriver(pairingHost!, () => time.now()) } : {}),
        }),
    });
    stops.push(mine.onConnection(accept));
    running = { port: mine.local.port, name: displayName() };
    state = 'on';
    emit();
    if (options.openDiscovery !== undefined) {
      try {
        discovery = await options.openDiscovery();
      } catch (error) {
        const detail = (error as { detail?: string } | undefined)?.detail ?? (error instanceof Error ? error.message : String(error));
        const sort = (error as { problem?: string } | undefined)?.problem;
        discoveryTrouble = statusMessage(sort === 'no-network' ? { state: 'no-network', problem: 'no-network', detail } : sort === 'blocked' ? { state: 'blocked', problem: 'blocked', detail } : { state: 'failed', problem: 'failed', detail }, platform, terminal);
      }
      if (endpoint !== mine) {
        // Turned off while discovery was opening.
        discovery?.close();
        discovery = undefined;
        return;
      }
      const found = discovery;
      if (found !== undefined) {
        searchingSince = time.now();
        stops.push(found.onStatus(emit), found.onPeers(lookAt));
        // A joiner that cannot be reached first: knock, so this computer's firewall lets its packets in.
        stops.push(found.onJoiner((joiner) => void joiner.addresses.slice(0, 2).forEach((address) => stops.push(mine.knock({ host: address, port: joiner.port })))));
        found.announce({ port: mine.local.port, displayName: displayName() });
        found.browse();
        cancelNobody = time.at(time.now() + NOBODY_HELP_AFTER_MS, emit);
      }
      emit();
    }
  };

  /** Brings what runs in line with the settings. One at a time. */
  const reconcile = (): Promise<void> => {
    chain = chain.then(async () => {
      if (closed) return;
      const wanted = settings.get().lan;
      try {
        if (!wanted.enabled) return await bringDown();
        if (state === 'on' && running !== undefined && wanted.port !== 0 && running.port !== wanted.port && portNote === undefined) await bringDown();
        if (state === 'off' || state === 'failed') {
          state = 'off';
          await bringUp();
        } else if (running !== undefined && running.name !== displayName()) {
          // The new name is announced at once; friends already connected read it at the next connection.
          running = { ...running, name: displayName() };
          discovery?.update({ displayName: displayName() });
          if (identity !== undefined && offer === undefined) {
            pairingHost?.close();
            pairingHost = createPairingHost({ identity, name: displayName(), random });
          }
          emit();
        }
      } catch (error) {
        fail(`Friends stopped: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    return chain;
  };

  const unsubscribeSettings = settings.subscribe((next, previous) => {
    if (next.lan.enabled !== previous.lan.enabled || next.lan.port !== previous.lan.port || next.lan.name !== previous.lan.name) void reconcile();
    else if (next.lan.explained !== previous.lan.explained) emit();
  });
  // It grew, or has another breed.
  const unsubscribeDuck = options.duck?.subscribe(() => {
    for (const entry of peers.values()) entry.session.showDuck();
  });

  // ─── the snapshot ────────────────────────────────────────────────────────────────────────────

  const blockText = (block: StartBlock | undefined, table: TableState): string | undefined => {
    const other = table.seats.find((s) => s.taken && !s.you);
    switch (block) {
      case undefined:
      case 'playing':
        return undefined;
      case 'no-game':
        return adapters.length === 0 ? 'No game here can be played with friends.' : 'Choose a game.';
      case 'players':
        return 'Waiting for a friend to join.';
      case 'not-ready':
        return `Waiting for ${table.seats.find((s) => s.taken && !s.ready)?.name ?? 'the other player'} to be ready.`;
      case 'missing-game':
        return `${other?.name ?? 'Your friend'}'s Sudocade does not have this game in the same version. Update both computers.`;
    }
  };

  const tableView = (): LanTableView | undefined => {
    const table = hostTable?.state ?? guest?.table.state;
    if (table === undefined) {
      if (guest === undefined) return undefined;
      return { role: 'guest', status: 'joining', hostName: friendName(guest.key), phase: 'lobby', seats: [], games: [], held: false };
    }
    const duckAt = (s: TableState['seats'][number]): DuckFace | undefined => (s.taken && !s.you ? ducks.get(entryAt(s.index)?.key ?? '') : undefined);
    const seats: LanSeatView[] = table.seats.map((s) => ({
      index: s.index,
      taken: s.taken,
      name: s.name,
      ready: s.ready,
      paused: s.paused,
      away: s.away,
      host: s.host,
      you: s.you,
      ...(duckAt(s) !== undefined ? { duck: duckAt(s)! } : {}),
      rematch: s.rematch,
      liveness: s.liveness,
      ...(s.graceLeftMs !== undefined ? { graceLeftMs: s.graceLeftMs } : {}),
      ...(s.pauseLeftMs !== undefined ? { pauseLeftMs: s.pauseLeftMs } : {}),
      pausesLeft: s.pausesLeft,
    }));
    const adapter = adapters.find((g) => g.id === table.gameId);
    const game =
      table.gameId === undefined
        ? undefined
        : {
            id: table.gameId,
            title: adapter?.title ?? 'A game this computer does not have',
            options: (adapter?.options ?? []).map((o) => ({ key: o.key, label: o.label, value: table.options[o.key] ?? o.default, values: o.values })),
          };
    let heldText: string | undefined;
    if (table.held) {
      const silent = table.seats.find((s) => s.taken && s.liveness === 'waiting');
      const paused = table.seats.filter((s) => s.taken && s.paused);
      if (silent !== undefined) heldText = `Waiting for ${silent.you ? 'the network' : `${silent.name}'s computer`}${silent.graceLeftMs !== undefined ? ` (${clock(silent.graceLeftMs)})` : ''}. The match goes on when it is back.`;
      else if (paused.length > 0) {
        heldText = `Paused by ${paused.map((s) => (s.you ? 'you' : s.name)).join(' and ')}${paused[0]!.pauseLeftMs !== undefined ? ` (${clock(paused[0]!.pauseLeftMs)} left)` : ''}.`;
        // A pause because a player left the match screen says so, on both screens: this end knows
        // where it went (an agent session, another game), the other end only that it stepped away.
        const away = paused.filter((s) => s.away);
        const mine = away.find((s) => s.you);
        const theirs = away.filter((s) => !s.you);
        if (mine !== undefined && awayWhy !== 'hub') heldText += awayWhy === 'game' ? ' You are playing another game.' : ' You are looking at an agent session.';
        if (theirs.length > 0) heldText += ` ${theirs.map((s) => s.name).join(' and ')} stepped away (an agent session or another game).`;
      }
    }
    const block = hostTable !== undefined && table.phase !== 'playing' ? blockText(hostTable.startBlock(), table) : undefined;
    const showPlay = play?.game.view !== undefined && (table.phase === 'playing' || (table.phase === 'finished' && table.lastEnd?.matchId === play.link.matchId));
    return {
      role: table.role,
      status: 'seated',
      hostName: table.seats.find((s) => s.host)?.name ?? 'The host',
      phase: table.phase,
      seats,
      ...(game !== undefined ? { game } : {}),
      games: table.role === 'host' ? adapters.map((g) => ({ id: g.id, title: g.title })) : [],
      ...(block !== undefined ? { startBlock: block } : {}),
      held: table.held,
      ...(heldText !== undefined ? { heldText } : {}),
      ...(table.phase === 'finished' && table.lastEnd !== undefined ? { result: lastResult ?? describeEnd(table.lastEnd, table.seats.filter((s) => s.taken).map((s) => s.name), table.you), end: endCard(table.lastEnd, play?.link.names ?? table.seats.map((s) => s.name), table.you) } : {}),
      ...(showPlay ? { play: play!.game.view!() } : {}),
    };
  };

  const snapshot = (): LanSnapshot => {
    const lan = settings.get().lan;
    const explainer = firstRunExplainer(platform, terminal);
    const base = { name: displayName(), explainer, explained: lan.explained, games: adapters.length, playable: adapters.map((g) => g.id), ...(options.testConditions !== undefined ? { testConditions: options.testConditions } : {}) };
    if (state !== 'on' || endpoint === undefined || friends === undefined || identity === undefined) {
      return { ...base, state, ...(problem !== undefined ? { problem } : {}), ...(identity !== undefined ? { fingerprint: identity.fingerprint } : {}), addresses: [], discovery: { state: 'off' }, friends: [], nearby: [], pairing: { state: 'idle' }, nobodyHelp: [] };
    }
    const port = endpoint.local.port;
    const friendViews: LanFriendView[] = friends.list().map((f) => {
      const key = toHex(f.publicKey);
      const entry = peers.get(key);
      const remote = entry?.session.remoteTable;
      const title = titleOf(remote?.gameId);
      return {
        key,
        name: f.name,
        fingerprint: f.fingerprint,
        online: entry !== undefined,
        ...(ducks.has(key) ? { duck: ducks.get(key)! } : {}),
        waiting: entry?.session.liveness === 'waiting',
        ...(remote !== undefined ? { table: { open: remote.open, seatsTaken: remote.seatsTaken, seatsTotal: remote.seatsTotal, playing: remote.phase === 'playing', ...(title !== undefined ? { game: title } : {}) } } : {}),
        lastSeenAt: f.lastSeenAt,
        ...(f.record.wins + f.record.losses + f.record.draws > 0 ? { record: { ...f.record } } : {}),
      };
    });
    const nearby: LanNearbyView[] = (discovery?.peers() ?? [])
      .filter((p) => p.id !== undefined && p.addresses.length > 0)
      .map((p) => {
        const friend = tried.get(p.id!);
        return {
          id: p.id!,
          name: cleanPeerName(p.displayName),
          address: formatAddress({ host: p.addresses[0]!, port: p.port }),
          compatible: p.protocol === LAN_PROTOCOL,
          ...(typeof friend === 'string' && peers.has(friend) ? { friend } : {}),
        };
      });
    let pairing: LanPairingView = { state: 'idle', ...(pairingText !== undefined ? { text: pairingText.text, tone: pairingText.tone } : {}) };
    if (pairingJoin !== undefined) pairing = { state: 'joining', text: 'Checking the code…', tone: 'info' };
    else if (offer !== undefined && pairingHost !== undefined) {
      const status = pairingHost.status(time.now());
      if (status.state === 'offering') pairing = { state: 'offering', code: offer.display(), expiresInMs: Math.max(0, offer.expiresAt - time.now()), text: status.text, tone: 'info' };
      else pairing = { state: 'idle', text: pairingText?.text ?? status.text, tone: pairingText?.tone ?? (status.state === 'used' ? 'success' : 'info') };
    }
    let found: LanSnapshot['discovery'] = { state: 'off' };
    if (discoveryTrouble !== undefined) found = { state: 'trouble', text: discoveryTrouble };
    else if (discovery !== undefined) {
      const text = statusMessage(discovery.status, platform, terminal);
      found = text !== undefined ? { state: 'trouble', text } : nearby.length > 0 ? { state: 'active' } : { state: 'searching' };
    }
    const nobody = found.state === 'searching' && time.now() - searchingSince >= NOBODY_HELP_AFTER_MS ? nobodyFoundHelp(platform, terminal, port).lines : [];
    const table = tableView();
    const addresses = (options.localAddresses?.() ?? []).map((host) => formatAddress({ host, port }));
    return {
      ...base,
      state,
      ...(portNote !== undefined ? { problem: portNote } : {}),
      fingerprint: identity.fingerprint,
      port,
      addresses,
      discovery: found,
      friends: friendViews,
      nearby,
      pairing,
      ...(table !== undefined ? { table } : {}),
      ...(notice !== undefined ? { notice } : {}),
      nobodyHelp: nobody,
    };
  };

  /** Why this end's last "away" pause was taken. */
  let awayWhy: 'jump' | 'game' | 'hub' = 'jump';
  /** Holds a running match as "away". False when no match is running. */
  const stepAway = (why: 'jump' | 'game' | 'hub'): boolean => {
    if (play === undefined || play.link.ended !== undefined) return false;
    awayWhy = why;
    if (hostTable !== undefined) hostTable.pause(true, 'away');
    else guest?.table.pause(true, 'away');
    emit();
    return true;
  };

  // ─── commands ────────────────────────────────────────────────────────────────────────────────

  const on = (): boolean => state === 'on' && endpoint !== undefined && identity !== undefined && friends !== undefined;

  /** The address the player typed, as an IP and port; says what is wrong otherwise. */
  const addressOf = async (text: string, tell: (problem: string) => void): Promise<NetAddress | undefined> => {
    const parsed = parseJoinAddress(text, settings.get().lan.port !== 0 ? settings.get().lan.port : undefined);
    if (!parsed.ok) {
      tell(parsed.message);
      return undefined;
    }
    const { host, port, family } = parsed.value;
    const example = `like 192.168.1.20:${port}`;
    if (family === 6 && !(options.bindHost ?? '0.0.0.0').includes(':')) {
      tell(`IPv6 addresses are not supported yet. Type the IPv4 address on your friend's screen, ${example}.`);
      return undefined;
    }
    if (family === 4 && !isLocalIPv4(host)) {
      tell(`${host} is not on your own network. Type the address on your friend's screen, ${example}.`);
      return undefined;
    }
    if (family !== 'name') return { host, port };
    // Only names that this network answers for itself (multicast DNS): no name is sent to a DNS server outside it.
    if (!/\.local\.?$/i.test(host)) {
      tell(`"${host}" is not a name on this network. Type the numbers on your friend's screen, ${example}, or a name ending in .local.`);
      return undefined;
    }
    const ip = await options.resolve?.(host).catch(() => undefined);
    if (ip === undefined || !isLocalIPv4(ip)) {
      tell(`"${host}" could not be found on this network. Type the numbers on your friend's screen, ${example}.`);
      return undefined;
    }
    return { host: ip, port };
  };

  const service: HubLanService = {
    snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setEnabled(enabled) {
      if (settings.get().lan.enabled === enabled) {
        if (enabled && state === 'failed') void reconcile();
        return;
      }
      const problems = settings.update({ lan: { enabled, ...(enabled ? { explained: true } : {}) } });
      if (problems.length > 0) say(problems[0]!, 'error');
    },
    setName(name) {
      const clean = name.trim() === '' ? '' : cleanPeerName(name);
      const problems = settings.update({ lan: { name: clean } });
      return problems[0];
    },
    markExplained() {
      if (!settings.get().lan.explained) settings.update({ lan: { explained: true } });
    },
    refresh() {
      if (state === 'failed') {
        void reconcile();
        return;
      }
      if (!on()) return;
      for (const [id, key] of tried) if (key === null) tried.delete(id);
      searchingSince = time.now();
      cancelNobody?.();
      cancelNobody = time.at(time.now() + NOBODY_HELP_AFTER_MS, emit);
      discovery?.refresh();
      if (discovery !== undefined) lookAt(discovery.peers());
      emit();
    },

    offerCode() {
      if (!on() || pairingHost === undefined) return;
      const made = pairingHost.offer(time.now());
      if (made.ok) {
        offer = made.offer;
        pairingText = undefined;
        // The code is gone when its time is up: redraw then.
        stops.push(time.at(made.offer.expiresAt + 50, emit));
      } else {
        offer = undefined;
        pairingText = { text: made.text, tone: 'error' };
      }
      emit();
    },
    cancelCode() {
      if (offer === undefined) return;
      pairingHost?.cancel();
      offer = undefined;
      pairingText = undefined;
      emit();
    },
    pairWith(addressText, code) {
      if (!on() || pairingJoin !== undefined) return;
      const me = identity!;
      const point = endpoint!;
      const tell = (text: string): void => {
        pairingText = { text, tone: 'error' };
        emit();
      };
      void addressOf(addressText, tell).then((to) => {
        if (to === undefined || endpoint !== point) return;
        const started = createPairingJoiner({ identity: me, name: displayName(), code, now: time.now(), random });
        if (!started.ok) return tell(started.failure.text);
        const joiner = started.joiner;
        let connection: Connection;
        try {
          connection = point.connect(to, { handshake: pairingJoinerDriver(joiner, () => time.now()) });
        } catch {
          joiner.close();
          return tell('Too many connections are open right now. Try again in a moment.');
        }
        const mine = { connection };
        pairingJoin = mine;
        pairingText = undefined;
        const endJoin = announceJoining(to);
        let paired = false;
        connection.onOpen(() => {
          paired = true;
          endJoin();
          const link = connection.peer as PairedLink | undefined;
          // The pairing link has done its work: pin the key, hang up, open a friend session for play.
          connection.close(CloseCode.done);
          if (link?.kind !== 'paired') return;
          void befriend(link.peer).then(
            (name) => {
              pairingText = { text: `You and ${name} are now friends.`, tone: 'success' };
              if (endpoint === point) dial(to, { expect: link.peer.publicKey });
              emit();
            },
            (error: unknown) => tell(`The friend could not be saved. ${error instanceof Error ? error.message : String(error)}`),
          );
        });
        connection.onClose((info) => {
          endJoin();
          if (pairingJoin === mine) pairingJoin = undefined;
          if (!paired) {
            const failure = joiner.failure ?? joiner.giveUp();
            pairingText = { text: info.reason === 'connect-timeout' && failure.reason !== 'no-match' ? nobodyAnswered(to, "Check the address, and that the code is still on your friend's screen.") : failure.text, tone: 'error' };
          }
          joiner.close();
          emit();
        });
        emit();
      });
    },
    connect(addressText) {
      if (!on()) return;
      const point = endpoint;
      void addressOf(addressText, (text) => say(text, 'error')).then((to) => {
        if (to === undefined || endpoint !== point) return;
        if (friends!.list().length === 0) return say('Add a friend with a pairing code first: connecting by address is for friends.', 'error');
        dial(to, { told: true });
      });
    },
    joinAt(addressText) {
      if (!on() || hostTable !== undefined || guest !== undefined) return;
      const point = endpoint;
      void addressOf(addressText, (text) => say(text, 'error')).then((to) => {
        if (to === undefined || endpoint !== point || hostTable !== undefined || guest !== undefined) return;
        if (friends!.list().length === 0) return say('Add a friend with a pairing code first: only friends can sit at your tables, and you at theirs.', 'error');
        dial(to, { told: true, join: true });
      });
    },
    removeFriend(key) {
      const friend = friends?.list().find((f) => toHex(f.publicKey) === key);
      if (friends === undefined || friend === undefined) return;
      const entry = peers.get(key);
      void friends.remove(friend.publicKey).then(() => {
        if (entry !== undefined) entry.session.close('unfriended');
        for (const pending of greeting) if (pending.key === key) pending.session.close('unfriended');
        say(`${friend.name} is no longer a friend. They need a new pairing code to connect again.`);
      });
    },
    renameFriend(key, name) {
      const friend = friends?.list().find((f) => toHex(f.publicKey) === key);
      if (friends === undefined || friend === undefined) return;
      void friends.rename(friend.publicKey, name).then(emit, () => say('The name could not be saved.', 'error'));
    },

    hostTable() {
      if (!on() || hostTable !== undefined || guest !== undefined) return;
      lastResult = undefined;
      const table = createHostTable({ clock: time, random, name: displayName(), games: tableGames, seats: 2 });
      hostTable = table;
      table.onNotice(tableNotice);
      table.onMatch(startPlay);
      table.onSaid(heard);
      table.onChange(emit);
      table.onSummary((summary) => {
        for (const entry of peers.values()) entry.session.announce(summary);
      });
      for (const entry of peers.values()) {
        table.attach(entry.session);
        entry.session.announce(table.summary());
      }
      if (adapters.length >= 1) table.chooseGame(adapters[0]!.id);
      emit();
    },
    joinFriend(key) {
      if (!on() || hostTable !== undefined || guest !== undefined) return;
      const entry = peers.get(key);
      if (entry === undefined) return say(`${friendName(key)} is not online.`, 'error');
      sitAt(entry);
    },
    leaveTable() {
      if (hostTable === undefined && guest === undefined) return;
      dropTables();
      lastResult = undefined;
      emit();
    },
    setReady(readyNow) {
      guest?.table.setReady(readyNow);
    },
    chooseGame(id) {
      hostTable?.chooseGame(id);
    },
    setOption(key, value) {
      hostTable?.setOption(key, value);
    },
    start() {
      hostTable?.start();
      emit();
    },
    pause(paused) {
      if (hostTable !== undefined) hostTable.pause(paused);
      else guest?.table.pause(paused);
    },
    rematch(want) {
      if (hostTable !== undefined) hostTable.rematch(want);
      else guest?.table.rematch(want);
    },
    forfeit() {
      if (hostTable !== undefined) hostTable.forfeit();
      else guest?.table.forfeit();
    },
    toLobby() {
      hostTable?.toLobby();
    },
    act(id) {
      if (play === undefined || play.link.ended !== undefined) return;
      play.game.act?.(id);
      emit();
    },

    open: () => reconcile(),
    settled: () => chain,
    async close() {
      if (closed) return chain;
      unsubscribeSettings();
      unsubscribeDuck?.();
      cancelNotice?.();
      chain = chain.then(async () => {
        const was = state;
        const goodbyes = peers.size + greeting.size;
        await bringDown();
        closed = true;
        await friends?.flush().catch(() => undefined);
        log(`lan: closed (${was === 'off' ? 'LAN play was off' : `${goodbyes} goodbye${goodbyes === 1 ? '' : 's'} sent, UDP port closed`})`);
      });
      await chain;
      listeners.clear();
    },
    noteJump() {
      stepAway('jump');
    },
    noteLocalGame(title) {
      const me = (hostTable?.state ?? guest?.table.state)?.seats.find((x) => x.you);
      const canPause = me !== undefined && (me.paused || me.pausesLeft > 0);
      if (!stepAway('game')) return;
      say(
        canPause ? `Your match with a friend is paused while you play ${title}. Resume it in Friends.` : `Your match with a friend goes on while you play ${title}: no pauses are left, and the clock for your move runs.`,
        canPause ? 'info' : 'error',
      );
    },
    noteAway() {
      stepAway('hub');
    },
    report() {
      return {
        state,
        ...(problem !== undefined ? { problem } : {}),
        ...(endpoint !== undefined ? { port: endpoint.local.port } : {}),
        sockets,
        friends: friends?.list().length ?? 0,
        online: peers.size,
        discovery: discovery === undefined ? (discoveryTrouble !== undefined ? 'trouble' : 'off') : discovery.status.state,
      };
    },
  };
  return service;
}
