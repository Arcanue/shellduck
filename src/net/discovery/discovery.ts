/**
 * Sudocade discovery: announce this machine's game, browse for others, and the join intent that
 * lets a host knock back through a one-way firewall (research 05 §4.3 "double knock", step 1).
 *
 * One `SudocadeDiscovery` per hub. Its instance id is random per session (service.ts explains what is
 * announced and what never is). Everything runs over an `MdnsSocket`, so tests use the in-memory
 * network and the clock is injected.
 *
 * Status, for the Multiplayer section:
 * - `idle` before anything starts;
 * - `active` while announcing or browsing works;
 * - `blocked` when the system refused multicast (macOS Local Network permission, a firewall): the UI
 *   shows the explainer and the manual join form (explainer.ts);
 * - `no-network` when no interface could send;
 * - `failed` for anything else, with the system's message;
 * - `port-in-use` when the socket is query-only (5353 could not be shared): we can see others but
 *   they cannot see us, so nothing is announced; this one lasts as long as the socket.
 * `blocked`, `no-network` and `failed` describe the LAST send: the next multicast that leaves without
 * an error (a query after Refresh, a back-off query, an announcement) brings the status back to
 * `active`, so a permission granted later or a Wi-Fi that came back clears the message.
 *
 * Addresses: when the socket reports new local addresses (a Wi-Fi switch, a new lease), the
 * announcement and any join intent are announced again with the new A/AAAA records; cache-flush
 * removes the old ones from peers' caches (RFC 6762 §10.2).
 *
 * Join intents come from records any device on the LAN can send, so (verify-discovery-1):
 * - a joiner's address is the SOURCE address of the packet that carried its SRV, never the A/AAAA
 *   records it claims: a forged intent can only make the host knock the forger itself;
 * - `onJoiner` hears at most `JOINER_BURST` new or changed joiners per `JOINER_WINDOW_MS`, and at
 *   most one per source address per `JOINER_SOURCE_GAP_MS`; the rest are dropped (they come back on
 *   the next change on the network if they are real).
 *
 * Cost on a noisy LAN: each change rebuilds the peer list in time linear in the cache (records are
 * indexed by name once per change), never a scan of the cache per record.
 */

import { randomBytes } from 'node:crypto';
import { type Clock, realClock } from './clock.js';
import { type CacheEntry, MdnsNode, type BrowseHandle, type PublishHandle, indexByName } from './mdns.js';
import {
  type SudocadeJoiner,
  type SudocadePeer,
  JOIN_SERVICE_TYPE,
  SERVICE_TYPE,
  instanceIdFrom,
  joinRecords,
  readSudocadePeer,
  readJoiner,
  serviceRecords,
} from './service.js';
import { type DnsName, type DnsRecord, TYPE, nameEquals, nameKey } from './dns.js';
import type { MdnsSocket, SocketProblem } from './socket.js';

export const JOINER_BURST = 4;
export const JOINER_WINDOW_MS = 10_000;
export const JOINER_SOURCE_GAP_MS = 5_000;

export type DiscoveryStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'active' }
  | { readonly state: 'blocked' | 'failed' | 'no-network' | 'port-in-use'; readonly problem: SocketProblem; readonly detail: string };

export interface PeerChange {
  readonly up: readonly SudocadePeer[];
  readonly down: readonly SudocadePeer[];
  readonly updated: readonly SudocadePeer[];
}

export interface DiscoveryOptions {
  readonly socket: MdnsSocket;
  /** Our protocol version, announced as TXT `v`. */
  readonly protocol: number;
  readonly clock?: Clock;
  readonly random?: () => number;
  readonly randomBytes?: (n: number) => Uint8Array;
}

export interface AnnounceOptions {
  readonly port: number;
  readonly displayName: string;
}

export class SudocadeDiscovery {
  private readonly node: MdnsNode;
  private readonly socket: MdnsSocket;
  private readonly bytes: (n: number) => Uint8Array;
  private readonly protocol: number;
  private ownId: string;
  /** Ids this session used before a rename: their looped-back records are ours, never a peer. */
  private readonly pastIds = new Set<string>();
  private joinId: string;
  private announced: AnnounceOptions | undefined;
  private publication: PublishHandle | undefined;
  private joinPublication: PublishHandle | undefined;
  private joinTarget: { to: string; port: number } | undefined;
  private peerBrowse: BrowseHandle | undefined;
  private joinBrowse: BrowseHandle | undefined;
  private known = new Map<string, SudocadePeer>();
  private knownJoiners = new Map<string, SudocadeJoiner>();
  private readonly peerHandlers = new Set<(peers: readonly SudocadePeer[], change: PeerChange) => void>();
  private readonly joinerHandlers = new Set<(joiner: SudocadeJoiner) => void>();
  private readonly statusHandlers = new Set<(s: DiscoveryStatus) => void>();
  private currentStatus: DiscoveryStatus = { state: 'idle' };
  private closed = false;
  private readonly clock: Clock;
  /** When joiner notifications went out (rate limit), and per source address. */
  private joinerTimes: number[] = [];
  private readonly joinerBySource = new Map<string, number>();

  constructor(opts: DiscoveryOptions) {
    this.socket = opts.socket;
    this.protocol = opts.protocol;
    this.bytes = opts.randomBytes ?? ((n) => new Uint8Array(randomBytes(n)));
    const random = opts.random ?? (() => this.bytes(4).reduce((a, b) => a * 256 + b, 0) / 2 ** 32);
    this.clock = opts.clock ?? realClock;
    this.node = new MdnsNode({ socket: opts.socket, clock: this.clock, random });
    this.ownId = instanceIdFrom(this.bytes(8));
    this.joinId = instanceIdFrom(this.bytes(8));
    this.node.onChange(() => this.recompute());
    if (this.queryOnly) {
      this.currentStatus = {
        state: 'port-in-use',
        problem: 'port-in-use',
        detail: 'another program holds UDP port 5353 alone; this computer can look for others but cannot be seen',
      };
    }
    this.node.onError((e) => {
      if (this.queryOnly) return;
      this.setStatus({ state: e.problem, problem: e.problem, detail: e.detail });
    });
    this.socket.onMulticastSent(() => {
      const s = this.currentStatus.state;
      if (s === 'blocked' || s === 'no-network' || s === 'failed') this.setStatus({ state: 'active' });
    });
    this.socket.onAddressesChanged(() => this.addressesChanged());
  }

  /** True when the socket could not share 5353: nobody hears our announcements (RFC 6762 §11). */
  get queryOnly(): boolean {
    return this.socket.mode === 'query-only';
  }

  /** This session's random instance id (changes on a name conflict). */
  get id(): string {
    return this.ownId;
  }

  get status(): DiscoveryStatus {
    return this.currentStatus;
  }

  onStatus(handler: (s: DiscoveryStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  private setStatus(s: DiscoveryStatus): void {
    const same = s.state === this.currentStatus.state && ('detail' in s ? s.detail : '') === ('detail' in this.currentStatus ? this.currentStatus.detail : '');
    if (same) return;
    this.currentStatus = s;
    for (const h of [...this.statusHandlers]) h(s);
  }

  private active(): void {
    if (this.currentStatus.state === 'idle') this.setStatus({ state: 'active' });
  }

  // ----------------------------------------------------------------------------------------------
  // Announcing

  /**
   * Announces this machine. In query-only mode the options are kept but nothing is sent (nobody would
   * hear it); the status already says `port-in-use`, so the UI offers join by address.
   */
  announce(opts: AnnounceOptions): void {
    if (this.closed) return;
    this.announced = opts;
    if (this.queryOnly) return;
    if (this.publication) {
      this.publication.update(this.records());
      return;
    }
    this.publication = this.node.publish(this.records(), {
      onConflict: () => {
        // §9: someone has our name. A fresh random id and we probe again.
        this.pastIds.add(this.ownId);
        this.ownId = instanceIdFrom(this.bytes(8));
        this.publication?.rename(this.records());
      },
    });
    this.active();
  }

  private records() {
    const a = this.announced!;
    return serviceRecords({ id: this.ownId, port: a.port, protocol: this.protocol, displayName: a.displayName, addresses: this.socket.localAddresses() });
  }

  private addressesChanged(): void {
    if (this.closed) return;
    if (this.publication && this.announced) this.publication.update(this.records());
    if (this.joinPublication && this.joinTarget) {
      const { to, port } = this.joinTarget;
      this.joinPublication.update(joinRecords({ id: this.joinId, to, port, protocol: this.protocol, addresses: this.socket.localAddresses() }));
    }
  }

  /** Changes the display name or port; announced again at once (RFC 6762 §8.4). */
  update(changes: Partial<AnnounceOptions>): void {
    if (!this.announced) return;
    this.announce({ ...this.announced, ...changes });
  }

  /** Stops announcing and sends goodbye packets. */
  withdraw(): void {
    this.publication?.withdraw();
    this.publication = undefined;
    this.announced = undefined;
  }

  get announcing(): boolean {
    return this.publication !== undefined;
  }

  // ----------------------------------------------------------------------------------------------
  // Browsing

  browse(): void {
    if (this.closed || this.peerBrowse) return;
    this.peerBrowse = this.node.browse(SERVICE_TYPE);
    this.active();
  }

  /** Starts the query back-off over (the person pressed Refresh). */
  refresh(): void {
    this.peerBrowse?.refresh();
  }

  stopBrowsing(): void {
    this.peerBrowse?.stop();
    this.peerBrowse = undefined;
  }

  /** Other Sudocade machines, sorted by display name. Our own announcement is never listed. */
  peers(): SudocadePeer[] {
    return [...this.known.values()].sort((a, b) => a.displayName.localeCompare(b.displayName) || a.instance.localeCompare(b.instance));
  }

  onPeers(handler: (peers: readonly SudocadePeer[], change: PeerChange) => void): () => void {
    this.peerHandlers.add(handler);
    return () => this.peerHandlers.delete(handler);
  }

  // ----------------------------------------------------------------------------------------------
  // Join intent (the double knock's discovery half)

  /** Tells the host with id `to` that we are joining from `port`, so it can knock back. */
  announceJoin(to: string, port: number): void {
    if (this.closed || this.queryOnly) return;
    this.joinTarget = { to, port };
    const records = () => joinRecords({ id: this.joinId, to, port, protocol: this.protocol, addresses: this.socket.localAddresses() });
    if (this.joinPublication) this.joinPublication.update(records());
    else
      this.joinPublication = this.node.publish(records(), {
        onConflict: () => {
          this.joinId = instanceIdFrom(this.bytes(8));
          this.joinPublication?.rename(joinRecords({ id: this.joinId, to, port, protocol: this.protocol, addresses: this.socket.localAddresses() }));
        },
      });
  }

  withdrawJoin(): void {
    this.joinPublication?.withdraw();
    this.joinPublication = undefined;
    this.joinTarget = undefined;
  }

  /** Calls `handler` for each joiner that names this machine as its host (needs `announce` first). */
  onJoiner(handler: (joiner: SudocadeJoiner) => void): () => void {
    this.joinerHandlers.add(handler);
    if (!this.joinBrowse && !this.closed) this.joinBrowse = this.node.browse(JOIN_SERVICE_TYPE);
    return () => {
      this.joinerHandlers.delete(handler);
      if (this.joinerHandlers.size === 0) {
        this.joinBrowse?.stop();
        this.joinBrowse = undefined;
      }
    };
  }

  // ----------------------------------------------------------------------------------------------

  private recompute(): void {
    const byName = indexByName(this.node.entries());
    const named = (name: DnsName): CacheEntry[] => byName.get(nameKey(name)) ?? [];
    /** The records about one instance: its own and those of the host(s) its SRV names. */
    const about = (instance: DnsName): { records: DnsRecord[]; source: string | undefined } => {
      const own = named(instance);
      const records = own.map((e) => e.record);
      let source: string | undefined;
      for (const e of own) {
        if (e.record.type !== TYPE.SRV || !('target' in e.record)) continue;
        source ??= e.source;
        for (const h of named(e.record.target)) records.push(h.record);
      }
      return { records, source };
    };
    const next = new Map<string, SudocadePeer>();
    const joiners = new Map<string, { joiner: SudocadeJoiner; source: string }>();
    if (this.peerBrowse) {
      for (const e of named(SERVICE_TYPE)) {
        const r = e.record;
        if (r.type !== TYPE.PTR || !('target' in r)) continue;
        const instance = r.target;
        if (instance.length !== SERVICE_TYPE.length + 1 || !nameEquals(instance.slice(1), SERVICE_TYPE)) continue;
        const { records, source } = about(instance);
        const peer = readSudocadePeer(instance, records, source ? [source] : []);
        if (peer && peer.id !== this.ownId && !(peer.id && this.pastIds.has(peer.id))) next.set(peer.instance.toLowerCase(), peer);
      }
    }
    if (this.joinBrowse) {
      for (const e of named(JOIN_SERVICE_TYPE)) {
        const r = e.record;
        if (r.type !== TYPE.PTR || !('target' in r)) continue;
        const instance = r.target;
        if (instance.length !== JOIN_SERVICE_TYPE.length + 1 || !nameEquals(instance.slice(1), JOIN_SERVICE_TYPE)) continue;
        const { records, source } = about(instance);
        if (!source) continue;
        const j = readJoiner(instance, records);
        // Knock back only to where the intent came from, never to addresses it claims (header).
        if (j && j.to === this.ownId && j.id !== this.joinId) joiners.set(j.id, { joiner: { ...j, addresses: [source] }, source });
      }
    }
    const up: SudocadePeer[] = [];
    const updated: SudocadePeer[] = [];
    const down: SudocadePeer[] = [];
    for (const [k, p] of next) {
      const old = this.known.get(k);
      if (!old) up.push(p);
      else if (JSON.stringify(old) !== JSON.stringify(p)) updated.push(p);
    }
    for (const [k, p] of this.known) if (!next.has(k)) down.push(p);
    this.known = next;
    if (up.length + down.length + updated.length > 0) {
      const list = this.peers();
      for (const h of [...this.peerHandlers]) h(list, { up, down, updated });
    }
    const kept = new Map<string, SudocadeJoiner>();
    for (const [k, { joiner, source }] of joiners) {
      const old = this.knownJoiners.get(k);
      if (old && JSON.stringify(old) === JSON.stringify(joiner)) {
        kept.set(k, joiner);
        continue;
      }
      if (!this.allowJoiner(source)) continue; // dropped: not remembered, so a real one is heard later
      kept.set(k, joiner);
      for (const h of [...this.joinerHandlers]) h(joiner);
    }
    this.knownJoiners = kept;
  }

  /** The joiner rate limit (header). */
  private allowJoiner(source: string): boolean {
    const now = this.clock.now();
    this.joinerTimes = this.joinerTimes.filter((t) => now - t < JOINER_WINDOW_MS);
    for (const [s, t] of this.joinerBySource) if (now - t >= JOINER_SOURCE_GAP_MS) this.joinerBySource.delete(s);
    const key = source.split('%')[0]!.toLowerCase();
    if (this.joinerTimes.length >= JOINER_BURST || this.joinerBySource.has(key)) return false;
    this.joinerTimes.push(now);
    this.joinerBySource.set(key, now);
    return true;
  }

  /** Goodbyes for everything announced, then the socket closes. Safe to call twice. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.peerBrowse = undefined;
    this.joinBrowse = undefined;
    this.publication = undefined;
    this.joinPublication = undefined;
    this.joinTarget = undefined;
    this.node.close();
  }

  /** For diagnostics (doctor): packets that did not decode. */
  get malformedPackets(): number {
    return this.node.malformed;
  }

  /** The join this machine is announcing, if any. */
  get joining(): { readonly to: string; readonly port: number } | undefined {
    return this.joinTarget;
  }
}
