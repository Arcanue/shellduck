/**
 * A small multicast DNS responder and browser (RFC 6762) with DNS-SD records (RFC 6763), on top of
 * the `MdnsSocket` interface, so it runs the same over node:dgram and over the in-memory network.
 *
 * What it follows, point by point (tests in discovery.test.ts and rfc-fixtures.test.ts; the §6.1 NSEC,
 * §7.2 TC and §8.1 back-off points were checked by hand by the verifier, see the stream results):
 * - §5.2  Continuous querying: the first query 20-120 ms after start, then intervals that double
 *         from 1 s up to one hour. Cache maintenance re-queries a record at 80, 85, 90 and 95 % of
 *         its TTL (plus up to 2 % random) while someone browses for it.
 * - §5.4  The first query asks for a unicast response (QU bit), and a QU question is answered by
 *         unicast when the record was multicast within the last quarter of its TTL.
 * - §6    Responses: id 0, flags 0x8400, no questions. Answers made only of our unique records go out
 *         at once; answers with shared records (PTR) wait 20-120 ms at random. A record is not
 *         multicast again within 1 s (250 ms when defending against a probe) (§6.2).
 * - §6.1  NSEC records say which types exist for our names (negative answers).
 * - §6.2  An address record pulls the other address family into the additional section.
 * - §6.7  Legacy unicast: a query from a port other than 5353 is answered by unicast to its source,
 *         with its id and question, TTLs capped at 10 s and no cache-flush bits.
 * - §7.1  Known-answer suppression: a record is not sent when the query lists it with at least half
 *         our TTL; our queries list the PTRs we hold with more than half their TTL left.
 * - §7.2  A truncated (TC) query waits 400-500 ms for the rest of its known answers.
 * - §8.1  Probing: three probes 250 ms apart after a 0-250 ms random wait, questions of type ANY
 *         with the QU bit, our records in the authority section; after 15 conflicts in 10 s the next
 *         probe waits 5 s.
 * - §8.2  Simultaneous probes: the lexicographically later authority data wins; the loser waits 1 s
 *         and probes again. A probe for a name we own is answered at once (defence).
 * - §8.3  Announcing: two unsolicited responses one second apart.
 * - §8.4  Updates are announced the same way, with cache-flush on unique records.
 * - §9    A conflicting record for a name we probe for or own makes us rename (the caller picks a new
 *         random id).
 * - §10   TTLs: 120 s for SRV and address records, 4500 s for the others. §10.1 goodbye packets
 *         carry TTL 0 and a cache keeps such a record one more second. §10.2 a cache-flush record
 *         expires older records of the same name and type received more than 1 s before.
 * - §11/§6 Responses from a source port other than 5353 are ignored. §18.3/§18.11 messages with a
 *         non-zero opcode or rcode are ignored.
 * - §12 of RFC 6763: a PTR answer carries SRV, TXT and address records in the additional section.
 * - §9 of RFC 6763: we answer the service type enumeration with `_ducky._udp.local`.
 * Not implemented (not needed by two Shellduck machines, harmless to others): duplicate question and
 * duplicate answer suppression (§7.3, §7.4), the "goodbye" for the shared service-enumeration PTR
 * (other Shellduck machines still own it), and the interface-specific conflict rules of §14.
 *
 * Bounds against a noisy or hostile LAN: at most `MAX_CACHE` cached records (the soonest-expiring go
 * first), decoding never throws (dns.ts), and nothing from the network is ever executed or printed
 * unescaped (service.ts cleans names). Questions for instances still missing their SRV/TXT/address
 * go out in one batch at most once a second, for at most `RESOLVE_BATCH` instances, so a flood of
 * PTR records cannot make us flood the network with queries (one query per injected PTR before).
 */

import type { Clock, TimerHandle } from './clock.js';
import {
  type DnsMessage,
  type DnsName,
  type DnsQuestion,
  type DnsRecord,
  FLAG_AUTHORITATIVE,
  FLAG_RESPONSE,
  FLAG_TRUNCATED,
  TYPE,
  decodeMessage,
  encodeMessage,
  nameEquals,
  nameKey,
  recordDataKey,
  sameRecord,
} from './dns.js';
import { MDNS_PORT, type MdnsSocket, type PacketSource, type SocketError } from './socket.js';

export const MAX_CACHE = 512;
/** Keep each datagram within one Ethernet/Wi-Fi frame (RFC 6762 §17). */
export const MAX_SEND = 1400;
const ONE_HOUR = 3_600_000;
/** Instances resolved per batch, and the gap between batches. */
export const RESOLVE_BATCH = 16;
const RESOLVE_INTERVAL = 1000;
/** Questions per resolve datagram (each is about 30-60 bytes with compression). */
const QUESTIONS_PER_MESSAGE = 24;

const parents = new WeakMap<DnsName, DnsName>();
/** `name` without its first label, the same array every time (so its `nameKey` is remembered). */
function parentOf(name: DnsName): DnsName {
  let p = parents.get(name);
  if (!p) {
    p = name.slice(1);
    parents.set(name, p);
  }
  return p;
}

/** Cache entries grouped by name, so a lookup costs one map access instead of a scan of the cache. */
export function indexByName(entries: readonly CacheEntry[]): Map<string, CacheEntry[]> {
  const index = new Map<string, CacheEntry[]>();
  for (const e of entries) {
    const list = index.get(e.nameKey);
    if (list) list.push(e);
    else index.set(e.nameKey, [e]);
  }
  return index;
}

export interface PublishedRecords {
  readonly unique: readonly DnsRecord[];
  readonly shared: readonly DnsRecord[];
  readonly probeNames: readonly DnsName[];
}

export type PublishState = 'waiting' | 'probing' | 'announcing' | 'live' | 'withdrawn';

export interface PublishHandle {
  readonly state: PublishState;
  /** Announces changed records (§8.4); names must stay the same. */
  update(records: PublishedRecords): void;
  /** Starts over under new names (after a conflict). */
  rename(records: PublishedRecords): void;
  /** Sends goodbye packets (§10.1) and stops answering. */
  withdraw(): void;
}

export interface PublishCallbacks {
  /** A name we probe for or own is taken: call `rename` with fresh records. */
  readonly onConflict?: () => void;
  readonly onLive?: () => void;
}

export interface BrowseHandle {
  /** Starts the query back-off from the beginning (the user pressed Refresh). */
  refresh(): void;
  stop(): void;
}

export interface CacheEntry {
  readonly record: DnsRecord;
  /** `nameKey(record.name)`, computed once (indexes are rebuilt on every change). */
  readonly nameKey: string;
  /** The address the record came from. */
  readonly source: string;
  readonly receivedAt: number;
  expiresAt: number;
  /** How many of the 80/85/90/95 % refresh queries were sent. */
  refreshStage: number;
  /** 0-2 % of the TTL added to each refresh point (§5.2), so browsers do not ask in lockstep. */
  readonly jitter: number;
}

interface Publication {
  records: PublishedRecords;
  state: PublishState;
  callbacks: PublishCallbacks;
  timer: TimerHandle | undefined;
  conflicts: number[];
}

interface Browse {
  readonly type: DnsName;
  interval: number;
  timer: TimerHandle | undefined;
  stopped: boolean;
  first: boolean;
}

interface PendingQuery {
  questions: DnsQuestion[];
  known: DnsRecord[];
  timer: TimerHandle;
  id: number;
}

export interface MdnsNodeOptions {
  readonly socket: MdnsSocket;
  readonly clock: Clock;
  /** In [0, 1): random delays (injected so tests are exact). */
  readonly random: () => number;
}

export class MdnsNode {
  private readonly socket: MdnsSocket;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly publications = new Set<Publication>();
  private readonly browses = new Set<Browse>();
  private readonly cache = new Map<string, CacheEntry>();
  private readonly lastMulticast = new Map<string, number>();
  private readonly pendingTc = new Map<string, PendingQuery>();
  private readonly lastResolve = new Map<string, number>();
  private readonly changeHandlers = new Set<() => void>();
  private readonly errorHandlers = new Set<(e: SocketError) => void>();
  private sweepTimer: TimerHandle | undefined;
  private sweepAt = Infinity;
  private resolveTimer: TimerHandle | undefined;
  private lastResolveBatch = -Infinity;
  private closed = false;
  /** Packets that did not decode (diagnostics). */
  malformed = 0;

  constructor(opts: MdnsNodeOptions) {
    this.socket = opts.socket;
    this.clock = opts.clock;
    this.random = opts.random;
    this.socket.onPacket((data, from) => this.receive(data, from));
    this.socket.onError((e) => this.errorHandlers.forEach((h) => h(e)));
  }

  onChange(handler: () => void): () => void {
    this.changeHandlers.add(handler);
    return () => this.changeHandlers.delete(handler);
  }

  onError(handler: (e: SocketError) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  /** Live cache entries. */
  entries(): CacheEntry[] {
    const now = this.clock.now();
    return [...this.cache.values()].filter((e) => e.expiresAt > now);
  }

  records(): DnsRecord[] {
    return this.entries().map((e) => e.record);
  }

  // ----------------------------------------------------------------------------------------------
  // Publishing

  publish(records: PublishedRecords, callbacks: PublishCallbacks = {}): PublishHandle {
    const pub: Publication = { records, state: 'waiting', callbacks, timer: undefined, conflicts: [] };
    this.publications.add(pub);
    this.startProbing(pub, this.random() * 250);
    const node = this;
    return {
      get state() {
        return pub.state;
      },
      update(next) {
        if (pub.state === 'withdrawn') return;
        const removed = [...pub.records.unique, ...pub.records.shared].filter(
          (old) => ![...next.unique, ...next.shared].some((r) => sameRecord(r, old)),
        );
        pub.records = next;
        if (pub.state === 'live' || pub.state === 'announcing') {
          // Records that went away (an address, an old TXT) get a goodbye; the rest are announced.
          const bye = removed.filter((r) => r.type !== TYPE.NSEC && !r.cacheFlush).map((r) => ({ ...r, ttl: 0 }));
          if (bye.length > 0) node.sendResponse(bye, [], undefined);
          node.announce(pub, 0);
        }
      },
      rename(next) {
        if (pub.state === 'withdrawn') return;
        pub.records = next;
        node.startProbing(pub, node.conflictDelay(pub));
      },
      withdraw() {
        node.withdraw(pub);
      },
    };
  }

  private conflictDelay(pub: Publication): number {
    const now = this.clock.now();
    pub.conflicts = pub.conflicts.filter((t) => now - t < 10_000);
    return pub.conflicts.length >= 15 ? 5000 : this.random() * 250;
  }

  private startProbing(pub: Publication, delay: number): void {
    if (pub.timer) this.clock.clearTimeout(pub.timer);
    pub.state = 'waiting';
    let sent = 0;
    const step = (): void => {
      if (pub.state === 'withdrawn' || this.closed) return;
      if (sent < 3) {
        pub.state = 'probing';
        this.sendProbe(pub, sent === 0);
        sent++;
        pub.timer = this.clock.setTimeout(step, 250);
      } else {
        this.announce(pub, 0);
      }
    };
    pub.timer = this.clock.setTimeout(step, delay);
  }

  private sendProbe(pub: Publication, unicast: boolean): void {
    const questions = pub.records.probeNames.map((name) => ({ name, type: TYPE.ANY, unicastResponse: unicast }));
    const authorities = pub.records.unique.filter((r) => r.type !== TYPE.NSEC).map((r) => ({ ...r, cacheFlush: false }));
    this.send({ id: 0, flags: 0, questions, answers: [], authorities, additionals: [] }, undefined);
  }

  private announce(pub: Publication, count: number): void {
    if (pub.timer) this.clock.clearTimeout(pub.timer);
    pub.state = count >= 1 ? 'live' : 'announcing';
    const all = [...pub.records.unique.filter((r) => r.type !== TYPE.NSEC), ...pub.records.shared];
    const nsec = pub.records.unique.filter((r) => r.type === TYPE.NSEC);
    this.sendResponse(all, nsec, undefined, true);
    if (count === 0) pub.callbacks.onLive?.();
    if (count < 1) pub.timer = this.clock.setTimeout(() => this.announce(pub, count + 1), 1000);
    else pub.timer = undefined;
  }

  private withdraw(pub: Publication): void {
    if (pub.state === 'withdrawn') return;
    if (pub.timer) this.clock.clearTimeout(pub.timer);
    const wasAnnounced = pub.state === 'live' || pub.state === 'announcing';
    pub.state = 'withdrawn';
    this.publications.delete(pub);
    if (!wasAnnounced) return;
    const bye = [
      ...pub.records.unique.filter((r) => r.type !== TYPE.NSEC),
      // The service enumeration PTR is shared by every Shellduck machine: leave it to expire.
      ...pub.records.shared.filter((r) => !(r.type === TYPE.PTR && r.name[0] === '_services')),
    ].map((r) => ({ ...r, ttl: 0 }));
    this.sendResponse(bye, [], undefined, true);
  }

  // ----------------------------------------------------------------------------------------------
  // Browsing

  browse(type: DnsName): BrowseHandle {
    const b: Browse = { type, interval: 1000, timer: undefined, stopped: false, first: true };
    this.browses.add(b);
    const tick = (): void => {
      if (b.stopped || this.closed) return;
      this.sendBrowseQuery(b);
      b.timer = this.clock.setTimeout(tick, b.interval);
      b.interval = Math.min(b.interval * 2, ONE_HOUR);
    };
    b.timer = this.clock.setTimeout(tick, 20 + this.random() * 100);
    return {
      refresh: () => {
        if (b.stopped) return;
        if (b.timer) this.clock.clearTimeout(b.timer);
        b.interval = 1000;
        b.first = true;
        b.timer = this.clock.setTimeout(tick, 20 + this.random() * 100);
      },
      stop: () => {
        b.stopped = true;
        if (b.timer) this.clock.clearTimeout(b.timer);
        this.browses.delete(b);
      },
    };
  }

  private sendBrowseQuery(b: Browse): void {
    const now = this.clock.now();
    const known = this.entries()
      .filter((e) => e.record.type === TYPE.PTR && nameEquals(e.record.name, b.type))
      .filter((e) => e.expiresAt - now > (e.record.ttl * 1000) / 2)
      .map((e) => ({ ...e.record, ttl: Math.max(1, Math.floor((e.expiresAt - now) / 1000)) }));
    this.send({ id: 0, flags: 0, questions: [{ name: b.type, type: TYPE.PTR, unicastResponse: b.first }], answers: known, authorities: [], additionals: [] }, undefined);
    b.first = false;
  }

  private browsing(name: DnsName): boolean {
    if (this.browses.size === 0) return false;
    const k = nameKey(name);
    for (const b of this.browses) if (nameKey(b.type) === k) return true;
    return false;
  }

  /**
   * Asks for SRV/TXT/addresses instances still lack: one batch at most every second, each instance at
   * most once a second, at most `RESOLVE_BATCH` instances per batch (the rest wait for the next one).
   */
  private resolveMissing(): void {
    if (this.resolveTimer || this.closed) return;
    const wait = this.lastResolveBatch + RESOLVE_INTERVAL - this.clock.now();
    if (wait > 0) {
      this.resolveTimer = this.clock.setTimeout(() => {
        this.resolveTimer = undefined;
        this.resolveBatch();
      }, wait);
      return;
    }
    this.resolveBatch();
  }

  private resolveBatch(): void {
    if (this.closed) return;
    const now = this.clock.now();
    for (const [k, t] of this.lastResolve) if (now - t >= RESOLVE_INTERVAL) this.lastResolve.delete(k);
    const index = indexByName(this.entries());
    const has = (name: DnsName, test: (r: DnsRecord) => boolean): DnsRecord | undefined => index.get(nameKey(name))?.find((e) => test(e.record))?.record;
    const questions: DnsQuestion[] = [];
    let instances = 0;
    let more = false;
    for (const b of this.browses) {
      for (const { record: ptr } of index.get(nameKey(b.type)) ?? []) {
        if (ptr.type !== TYPE.PTR || !('target' in ptr)) continue;
        const instance = ptr.target;
        const key = nameKey(instance);
        if (this.lastResolve.has(key)) continue;
        const ask: DnsQuestion[] = [];
        const srv = has(instance, (r) => r.type === TYPE.SRV);
        if (!srv) ask.push({ name: instance, type: TYPE.SRV });
        if (!has(instance, (r) => r.type === TYPE.TXT)) ask.push({ name: instance, type: TYPE.TXT });
        if (srv && 'target' in srv && !has(srv.target, (r) => r.type === TYPE.A || r.type === TYPE.AAAA)) {
          ask.push({ name: srv.target, type: TYPE.A }, { name: srv.target, type: TYPE.AAAA });
        }
        if (ask.length === 0) continue;
        if (instances >= RESOLVE_BATCH) {
          more = true;
          break;
        }
        instances++;
        this.lastResolve.set(key, now);
        questions.push(...ask);
      }
    }
    if (questions.length === 0) return;
    this.lastResolveBatch = now;
    for (let i = 0; i < questions.length; i += QUESTIONS_PER_MESSAGE) {
      this.send({ id: 0, flags: 0, questions: questions.slice(i, i + QUESTIONS_PER_MESSAGE), answers: [], authorities: [], additionals: [] }, undefined);
    }
    if (more) this.resolveMissing();
  }

  // ----------------------------------------------------------------------------------------------
  // Receiving

  private receive(data: Uint8Array, from: PacketSource): void {
    if (this.closed) return;
    const r = decodeMessage(data);
    if (!r.ok) {
      this.malformed++;
      return;
    }
    const m = r.value;
    const opcode = (m.flags >> 11) & 0xf;
    const rcode = m.flags & 0xf;
    if (opcode !== 0 || rcode !== 0) return;
    if ((m.flags & FLAG_RESPONSE) !== 0) {
      if (from.port !== MDNS_PORT) return;
      this.receiveResponse(m, from);
    } else {
      this.receiveQuery(m, from);
    }
  }

  private receiveResponse(m: DnsMessage, from: PacketSource): void {
    const records = [...m.answers, ...m.additionals];
    // §9: a record for one of our names with other data is a conflict.
    for (const pub of [...this.publications]) {
      if (pub.state === 'withdrawn') continue;
      if (this.conflicts(pub, records)) {
        pub.conflicts.push(this.clock.now());
        if (pub.timer) this.clock.clearTimeout(pub.timer);
        pub.state = 'waiting';
        pub.callbacks.onConflict?.();
      }
    }
    const now = this.clock.now();
    let changed = false;
    for (const rec of records) {
      const sameKind = (e: CacheEntry): boolean => e.record.type === rec.type && nameEquals(e.record.name, rec.name);
      const nk = nameKey(rec.name);
      const key = `${nk}|${rec.type}|${recordDataKey(rec)}`;
      if (rec.cacheFlush) {
        for (const [k, e] of this.cache) {
          if (k !== key && sameKind(e) && e.receivedAt < now - 1000 && e.expiresAt > now + 1000) {
            e.expiresAt = now + 1000;
            changed = true;
          }
        }
      }
      const existing = this.cache.get(key);
      if (rec.ttl === 0) {
        if (existing && existing.expiresAt > now + 1000) {
          existing.expiresAt = now + 1000;
          changed = true;
        }
        continue;
      }
      const entry: CacheEntry = { record: rec, nameKey: nk, source: from.address, receivedAt: now, expiresAt: now + rec.ttl * 1000, refreshStage: 0, jitter: this.random() * 0.02 };
      if (!existing || recordDataKey(existing.record) !== recordDataKey(rec) || existing.expiresAt <= now) changed = true;
      this.cache.set(key, entry);
    }
    this.trimCache();
    this.scheduleSweep();
    if (changed) {
      this.emitChange();
      this.resolveMissing();
    }
  }

  private conflicts(pub: Publication, records: readonly DnsRecord[]): boolean {
    for (const rec of records) {
      if (rec.ttl === 0 || rec.type === TYPE.NSEC) continue;
      if (!pub.records.probeNames.some((n) => nameEquals(n, rec.name))) continue;
      const ours = pub.records.unique.filter((r) => r.type === rec.type && nameEquals(r.name, rec.name));
      if (ours.length === 0) {
        // Another responder claims our name with a type we do not have: still a conflict for SRV/TXT/A.
        if (rec.type === TYPE.SRV || rec.type === TYPE.TXT || rec.type === TYPE.A || rec.type === TYPE.AAAA) return true;
        continue;
      }
      if (!ours.some((r) => sameRecord(r, rec))) {
        // Address records are a set: another of our own addresses is not a conflict.
        if ((rec.type === TYPE.A || rec.type === TYPE.AAAA) && this.socket.localAddresses().includes('address' in rec ? rec.address : '')) continue;
        return true;
      }
    }
    return false;
  }

  private receiveQuery(m: DnsMessage, from: PacketSource): void {
    const key = `${from.address}|${from.port}`;
    const pending = this.pendingTc.get(key);
    if (pending) {
      // §7.2: the rest of a truncated query's known answers.
      pending.questions.push(...m.questions);
      pending.known.push(...m.answers);
      if ((m.flags & FLAG_TRUNCATED) === 0) {
        this.clock.clearTimeout(pending.timer);
        this.pendingTc.delete(key);
        this.answer(pending.id, pending.questions, pending.known, [], from);
      }
      return;
    }
    if ((m.flags & FLAG_TRUNCATED) !== 0) {
      const p: PendingQuery = {
        questions: [...m.questions],
        known: [...m.answers],
        id: m.id,
        timer: this.clock.setTimeout(() => {
          this.pendingTc.delete(key);
          this.answer(p.id, p.questions, p.known, [], from);
        }, 400 + this.random() * 100),
      };
      this.pendingTc.set(key, p);
      return;
    }
    this.answer(m.id, m.questions, m.answers, m.authorities, from);
  }

  private answer(id: number, questions: readonly DnsQuestion[], known: readonly DnsRecord[], authorities: readonly DnsRecord[], from: PacketSource): void {
    if (questions.length === 0) return;
    const legacy = from.port !== MDNS_PORT;
    const isProbe = authorities.length > 0;
    const answers: DnsRecord[] = [];
    const add = (r: DnsRecord): void => {
      if (!answers.some((a) => sameRecord(a, r))) answers.push(r);
    };
    for (const pub of this.publications) {
      if (isProbe) this.handleProbe(pub, questions, authorities);
      if (pub.state !== 'live' && pub.state !== 'announcing') continue;
      const mine = [...pub.records.unique, ...pub.records.shared];
      for (const q of questions) {
        const named = mine.filter((r) => nameEquals(r.name, q.name));
        if (named.length === 0) continue;
        const matching = named.filter((r) => r.type !== TYPE.NSEC && (q.type === TYPE.ANY || r.type === q.type));
        if (matching.length > 0) matching.forEach(add);
        else {
          // §6.1: a type we do not have for a name we own is answered with our NSEC.
          const nsec = named.find((r) => r.type === TYPE.NSEC);
          if (nsec && pub.records.probeNames.some((n) => nameEquals(n, q.name))) add(nsec);
        }
      }
    }
    // §7.1 known-answer suppression.
    const suppressed = (r: DnsRecord): boolean => known.some((k) => sameRecord(k, r) && k.ttl >= r.ttl / 2);
    const kept = answers.filter((r) => !suppressed(r));
    if (kept.length === 0) return;
    const additionals = this.additionalsFor(kept).filter((r) => !suppressed(r));
    const allUnique = kept.every((r) => r.cacheFlush === true);
    const qu = questions.every((q) => q.unicastResponse === true);
    if (legacy) {
      this.sendResponse(kept, additionals, from, false, { id, questions });
      return;
    }
    const delay = allUnique || isProbe ? 0 : 20 + this.random() * 100;
    this.clock.setTimeout(() => {
      if (this.closed) return;
      const now = this.clock.now();
      const recentlyMulticast = (r: DnsRecord): boolean => now - (this.lastMulticast.get(this.mkey(r)) ?? -Infinity) < (r.ttl * 1000) / 4;
      if (qu && kept.every(recentlyMulticast)) this.sendResponse(kept, additionals, from);
      else this.sendResponse(kept, additionals, undefined, false, undefined, isProbe ? 250 : 1000);
    }, delay);
  }

  /** §8.2: a probe for one of our names. */
  private handleProbe(pub: Publication, questions: readonly DnsQuestion[], authorities: readonly DnsRecord[]): void {
    for (const name of pub.records.probeNames) {
      if (!questions.some((q) => nameEquals(q.name, name))) continue;
      const theirs = authorities.filter((r) => nameEquals(r.name, name));
      const ours = pub.records.unique.filter((r) => r.type !== TYPE.NSEC && nameEquals(r.name, name));
      if (theirs.length === 0) continue;
      const order = (rs: readonly DnsRecord[]): string => rs.map((r) => `${String(r.type).padStart(5, '0')}|${recordDataKey(r)}`).sort().join('\n');
      const a = order(ours);
      const b = order(theirs);
      if (a === b) continue; // our own probe, looped back
      if (pub.state === 'probing' || pub.state === 'waiting') {
        // Simultaneous probe: the later data wins; the loser waits one second and starts again.
        if (a < b) {
          this.startProbing(pub, 1000);
          return;
        }
      }
      // Live (or winning): our answer goes out at once through `answer`.
    }
  }

  private additionalsFor(answers: readonly DnsRecord[]): DnsRecord[] {
    const out: DnsRecord[] = [];
    const all = [...this.publications].flatMap((p) => (p.state === 'live' || p.state === 'announcing' ? [...p.records.unique, ...p.records.shared] : []));
    const add = (r: DnsRecord): void => {
      if (!answers.some((a) => sameRecord(a, r)) && !out.some((a) => sameRecord(a, r))) out.push(r);
    };
    const addHost = (host: DnsName): void => {
      for (const r of all) if ((r.type === TYPE.A || r.type === TYPE.AAAA || r.type === TYPE.NSEC) && nameEquals(r.name, host)) add(r);
    };
    for (const a of answers) {
      if (a.type === TYPE.PTR && 'target' in a) {
        for (const r of all) if ((r.type === TYPE.SRV || r.type === TYPE.TXT || r.type === TYPE.NSEC) && nameEquals(r.name, a.target)) add(r);
        const srv = all.find((r) => r.type === TYPE.SRV && nameEquals(r.name, a.target));
        if (srv && 'target' in srv) addHost(srv.target);
      } else if (a.type === TYPE.SRV && 'target' in a) {
        addHost(a.target);
      } else if (a.type === TYPE.A || a.type === TYPE.AAAA) {
        addHost(a.name);
      }
    }
    return out;
  }

  // ----------------------------------------------------------------------------------------------
  // Sending

  private mkey(r: DnsRecord): string {
    return `${nameKey(r.name)}|${r.type}|${recordDataKey(r)}`;
  }

  /**
   * Sends records as a response. `to` undefined means multicast; `legacy` carries the query id and
   * question for a legacy unicast reply. `minInterval` drops records multicast more recently (§6.2).
   */
  private sendResponse(
    answers: readonly DnsRecord[],
    additionals: readonly DnsRecord[],
    to: PacketSource | undefined,
    force = false,
    legacy?: { id: number; questions: readonly DnsQuestion[] },
    minInterval = 1000,
  ): void {
    const now = this.clock.now();
    let ans = [...answers];
    if (!to && !force) ans = ans.filter((r) => r.ttl === 0 || now - (this.lastMulticast.get(this.mkey(r)) ?? -Infinity) >= minInterval);
    if (ans.length === 0) return;
    if (!to) for (const r of ans) this.lastMulticast.set(this.mkey(r), now);
    const fix = (r: DnsRecord): DnsRecord => (legacy ? { ...r, ttl: Math.min(r.ttl, 10), cacheFlush: false } : r);
    const msg: DnsMessage = {
      id: legacy?.id ?? 0,
      flags: FLAG_RESPONSE | FLAG_AUTHORITATIVE,
      questions: legacy ? [...legacy.questions] : [],
      answers: ans.map(fix),
      authorities: [],
      additionals: additionals.map(fix),
    };
    this.send(msg, to);
  }

  /** Encodes and sends, splitting a message that would not fit in one datagram. */
  private send(msg: DnsMessage, to: PacketSource | undefined): void {
    if (this.closed) return;
    const enc = encodeMessage(msg);
    if (!enc.ok) return;
    if (enc.value.length <= MAX_SEND || msg.answers.length + msg.additionals.length + msg.authorities.length <= 1) {
      if (to) this.socket.sendUnicast(enc.value, to);
      else this.socket.sendMulticast(enc.value);
      return;
    }
    if (msg.additionals.length > 0) {
      this.send({ ...msg, additionals: [] }, to);
      return;
    }
    if ((msg.flags & FLAG_RESPONSE) === 0 && msg.questions.length > 0 && msg.answers.length > 1) {
      // §7.2: a query whose known answers do not fit goes out as several packets, every one but the
      // last with the TC bit, the questions only in the first.
      const chunks: DnsRecord[][] = [];
      const split = (answers: DnsRecord[]): void => {
        const enc = encodeMessage({ ...msg, answers });
        if (answers.length <= 1 || (enc.ok && enc.value.length <= MAX_SEND)) chunks.push(answers);
        else {
          const half = Math.ceil(answers.length / 2);
          split(answers.slice(0, half));
          split(answers.slice(half));
        }
      };
      split([...msg.answers]);
      chunks.forEach((answers, i) => {
        const last = i === chunks.length - 1;
        const part = encodeMessage({
          ...msg,
          flags: last ? msg.flags & ~FLAG_TRUNCATED : msg.flags | FLAG_TRUNCATED,
          questions: i === 0 ? msg.questions : [],
          answers,
        });
        if (!part.ok) return;
        if (to) this.socket.sendUnicast(part.value, to);
        else this.socket.sendMulticast(part.value);
      });
      return;
    }
    if (msg.answers.length > 1) {
      const half = Math.ceil(msg.answers.length / 2);
      this.send({ ...msg, answers: msg.answers.slice(0, half) }, to);
      this.send({ ...msg, answers: msg.answers.slice(half) }, to);
      return;
    }
    // A probe with many authority records: send it with the TC bit as RFC 6762 §7.2 allows.
    const half = Math.ceil(msg.authorities.length / 2);
    this.send({ ...msg, flags: msg.flags | FLAG_TRUNCATED, authorities: msg.authorities.slice(0, half) }, to);
    this.send({ ...msg, questions: [], authorities: msg.authorities.slice(half) }, to);
  }

  /** A one-shot query (used to resolve a typed-in instance or to refresh by hand). */
  query(questions: readonly DnsQuestion[]): void {
    this.send({ id: 0, flags: 0, questions: [...questions], answers: [], authorities: [], additionals: [] }, undefined);
  }

  // ----------------------------------------------------------------------------------------------
  // Cache upkeep

  private trimCache(): void {
    if (this.cache.size <= MAX_CACHE) return;
    const sorted = [...this.cache.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    for (const [k] of sorted.slice(0, this.cache.size - MAX_CACHE)) this.cache.delete(k);
  }

  private nextRefreshAt(e: CacheEntry): number {
    if (e.refreshStage >= 4) return Infinity;
    if (!this.interesting(e.record)) return Infinity;
    const pct = 0.8 + 0.05 * e.refreshStage + e.jitter;
    return e.receivedAt + e.record.ttl * 1000 * pct;
  }

  /** Records a browse depends on: PTRs of a browsed type and the SRV/TXT/addresses they lead to. */
  private interesting(r: DnsRecord): boolean {
    if (r.type === TYPE.PTR) return this.browsing(r.name);
    if (r.type === TYPE.SRV || r.type === TYPE.TXT) return r.name.length > 1 && this.browsing(parentOf(r.name));
    return false;
  }

  private scheduleSweep(): void {
    let next = Infinity;
    for (const e of this.cache.values()) next = Math.min(next, e.expiresAt, this.nextRefreshAt(e));
    if (next === this.sweepAt && this.sweepTimer) return;
    if (this.sweepTimer) this.clock.clearTimeout(this.sweepTimer);
    this.sweepTimer = undefined;
    this.sweepAt = next;
    if (next === Infinity || this.closed) return;
    this.sweepTimer = this.clock.setTimeout(() => this.sweep(), Math.max(0, next - this.clock.now()));
  }

  private sweep(): void {
    this.sweepTimer = undefined;
    this.sweepAt = Infinity;
    if (this.closed) return;
    const now = this.clock.now();
    let changed = false;
    const refresh: DnsQuestion[] = [];
    for (const [k, e] of this.cache) {
      if (e.expiresAt <= now) {
        this.cache.delete(k);
        changed = true;
        continue;
      }
      if (this.nextRefreshAt(e) <= now) {
        e.refreshStage++;
        if (!refresh.some((q) => q.type === e.record.type && nameEquals(q.name, e.record.name))) {
          refresh.push({ name: e.record.name, type: e.record.type });
        }
      }
    }
    if (refresh.length > 0) this.query(refresh);
    if (changed) this.emitChange();
    this.scheduleSweep();
  }

  private emitChange(): void {
    for (const h of [...this.changeHandlers]) h();
  }

  /** Sends goodbyes for everything published, stops every timer and closes the socket. */
  close(): void {
    if (this.closed) return;
    for (const pub of [...this.publications]) this.withdraw(pub);
    for (const b of [...this.browses]) {
      b.stopped = true;
      if (b.timer) this.clock.clearTimeout(b.timer);
    }
    this.browses.clear();
    for (const p of this.pendingTc.values()) this.clock.clearTimeout(p.timer);
    this.pendingTc.clear();
    if (this.sweepTimer) this.clock.clearTimeout(this.sweepTimer);
    if (this.resolveTimer) this.clock.clearTimeout(this.resolveTimer);
    this.resolveTimer = undefined;
    this.lastResolve.clear();
    this.closed = true;
    this.socket.close();
  }
}
