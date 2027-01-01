import { homedir, hostname, userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { VirtualClock } from './clock.js';
import { type DnsMessage, type DnsRecord, TYPE, decodeMessage, encodeMessage, nameToString, parseName, txtToMap } from './dns.js';
import { SudocadeDiscovery, JOINER_BURST } from './discovery.js';
import { statusMessage } from './explainer.js';
import { RESOLVE_BATCH } from './mdns.js';
import { ALLOWED_JOIN_TXT_KEYS, ALLOWED_TXT_KEYS, type SudocadePeer } from './service.js';
import { MDNS_PORT, MemoryNetwork, type MemoryHostOptions, type MemorySocket } from './socket.js';

/** sfc32 seeded from a number: deterministic delays and ids. */
function rng(seed: number): () => number {
  let a = seed | 0;
  let b = 0x9e3779b9;
  let c = 0x243f6a88;
  let d = 0xb7e15162;
  return () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

function world() {
  const clock = new VirtualClock();
  const net = new MemoryNetwork(clock);
  let seed = 1;
  const sockets = new Map<SudocadeDiscovery, MemorySocket>();
  const make = (address: string, extra: Partial<MemoryHostOptions> = {}, firstIds?: Uint8Array) => {
    const random = rng(seed++);
    // The first two draws (instance id, join id) can be forced, to stage a name conflict.
    let draws = 0;
    const randomBytes = (n: number) =>
      firstIds && draws++ < 2 ? firstIds.slice(0, n) : Uint8Array.from({ length: n }, () => Math.floor(random() * 256));
    const socket = net.attach({ addresses: [address], ...extra });
    const d = new SudocadeDiscovery({ socket, protocol: 1, clock, random, randomBytes });
    sockets.set(d, socket);
    return d;
  };
  const socketOf = (d: SudocadeDiscovery): MemorySocket => sockets.get(d)!;
  return { clock, net, make, socketOf };
}

function decoded(net: MemoryNetwork, from: string): DnsMessage[] {
  return net.log.filter((p) => p.from === from).map((p) => {
    const r = decodeMessage(p.data);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  });
}

const isQuery = (m: DnsMessage) => (m.flags & 0x8000) === 0;
const isProbe = (m: DnsMessage) => isQuery(m) && m.authorities.length > 0;

describe('announce and browse on the in-memory network', () => {
  it('finds a peer with its port, name, protocol and address, and never lists itself', () => {
    const { clock, make } = world();
    const a = make('192.168.1.10');
    const b = make('192.168.1.11');
    a.announce({ port: 47777, displayName: 'Alice' });
    a.browse();
    b.announce({ port: 47778, displayName: 'Bob' });
    b.browse();
    clock.advance(3000);
    expect(b.peers()).toEqual<SudocadePeer[]>([
      { instance: a.id, id: a.id, displayName: 'Alice', protocol: 1, port: 47777, host: `sudocade-${a.id}.local`, addresses: ['192.168.1.10'] },
    ]);
    expect(a.peers().map((p) => p.displayName)).toEqual(['Bob']);
    expect(a.status).toEqual({ state: 'active' });
  });

  it('probes three times 250 ms apart, then announces twice one second apart (RFC 6762 §8.1, §8.3)', () => {
    const { clock, net, make } = world();
    const a = make('10.0.0.1');
    a.announce({ port: 4000, displayName: 'A' });
    const times: number[] = [];
    const origPush = net.log.push.bind(net.log);
    net.log.push = (...items) => {
      times.push(clock.now());
      return origPush(...items);
    };
    clock.advance(4000);
    const msgs = decoded(net, '10.0.0.1');
    expect(msgs.slice(0, 3).every(isProbe)).toBe(true);
    expect(msgs[0]!.questions.every((q) => q.type === TYPE.ANY && q.unicastResponse === true)).toBe(true);
    expect(msgs[1]!.questions.every((q) => !q.unicastResponse)).toBe(true);
    expect(times[1]! - times[0]!).toBe(250);
    expect(times[2]! - times[1]!).toBe(250);
    expect(times[0]!).toBeLessThan(250);
    const announcements = msgs.slice(3);
    expect(announcements.length).toBe(2);
    expect(times[4]! - times[3]!).toBe(1000);
    for (const m of announcements) {
      expect(m.id).toBe(0);
      expect(m.flags).toBe(0x8400);
      expect(m.questions).toEqual([]);
      // Unique records carry cache-flush; shared PTRs do not.
      for (const r of m.answers) expect(Boolean(r.cacheFlush)).toBe(r.type !== TYPE.PTR);
      expect(m.additionals.every((r) => r.type === TYPE.NSEC)).toBe(true);
    }
  });

  it('queries with a doubling interval from 1 s and lists known answers (§5.2, §7.1)', () => {
    const { clock, net, make } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: 'A' });
    b.browse();
    const sent: number[] = [];
    const origPush = net.log.push.bind(net.log);
    net.log.push = (...items) => {
      for (const it of items) {
        const r = decodeMessage(it.data);
        if (it.from === '10.0.0.2' && r.ok && isQuery(r.value) && r.value.questions.some((q) => q.type === TYPE.PTR)) sent.push(clock.now());
      }
      return origPush(...items);
    };
    clock.advance(64_000);
    expect(sent[0]!).toBeGreaterThanOrEqual(20);
    expect(sent[0]!).toBeLessThanOrEqual(120);
    const gaps = sent.slice(1).map((t, i) => t - sent[i]!);
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 16000, 32000]);
    // Later queries carry A's PTR as a known answer, and A then stays quiet for that PTR.
    const queries = decoded(net, '10.0.0.2').filter((m) => isQuery(m) && m.questions.some((q) => q.type === TYPE.PTR));
    const last = queries[queries.length - 1]!;
    expect(last.answers.map((r) => r.type)).toEqual([TYPE.PTR]);
    const responsesAfter = decoded(net, '10.0.0.1').filter((m) => !isQuery(m) && m.answers.some((r) => r.type === TYPE.PTR && r.ttl > 0));
    // Two announcements plus the answer to B's first query (known answers suppress the rest).
    expect(responsesAfter.length).toBeLessThanOrEqual(3);
  });

  it('sees an update (new name, new port) within about a second (§8.4, §10.2)', () => {
    const { clock, make } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: 'Old' });
    b.browse();
    clock.advance(3000);
    const changes: string[] = [];
    b.onPeers((_list, c) => changes.push(...c.updated.map((p) => `${p.displayName}:${p.port}`)));
    a.update({ displayName: 'New', port: 4001 });
    clock.advance(1500);
    expect(b.peers().map((p) => [p.displayName, p.port])).toEqual([['New', 4001]]);
    expect(changes).toContain('New:4001');
  });

  it('drops a peer on its goodbye within about a second (§10.1)', () => {
    const { clock, net, make } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: 'A' });
    b.browse();
    clock.advance(3000);
    const downs: string[] = [];
    b.onPeers((_l, c) => downs.push(...c.down.map((p) => p.displayName)));
    a.withdraw();
    const bye = decoded(net, '10.0.0.1').pop()!;
    expect(bye.answers.every((r) => r.ttl === 0)).toBe(true);
    clock.advance(1100);
    expect(b.peers()).toEqual([]);
    expect(downs).toEqual(['A']);
  });

  it('expires a stale peer by TTL when it vanishes without a goodbye, after refresh queries go unanswered', () => {
    const { clock, net, make } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: 'A' });
    b.browse();
    clock.advance(3000);
    const seenAt = clock.now();
    // A loses power: nothing more from it.
    net.drop = (_d, from) => from === '10.0.0.1';
    let downAt = -1;
    b.onPeers((_l, c) => {
      if (c.down.length > 0) downAt = clock.now();
    });
    clock.advance(90_000);
    expect(b.peers().length).toBe(1);
    clock.advance(40_000);
    expect(b.peers()).toEqual([]);
    // The SRV and address records live 120 s; the peer goes when they expire, not before.
    expect(downAt - seenAt).toBeGreaterThan(115_000);
    expect(downAt - seenAt).toBeLessThanOrEqual(121_000);
    // B asked for the SRV again at 80, 85, 90 and 95 % of its TTL.
    const srvQueries = decoded(net, '10.0.0.2').filter((m) => isQuery(m) && m.questions.some((q) => q.type === TYPE.SRV));
    expect(srvQueries.length).toBeGreaterThanOrEqual(4);
  });

  it('keeps a live peer past its TTL because the refresh queries are answered', () => {
    const { clock, make } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: 'A' });
    b.browse();
    let downs = 0;
    b.onPeers((_l, c) => (downs += c.down.length));
    clock.advance(600_000);
    expect(b.peers().length).toBe(1);
    expect(downs).toBe(0);
  });

  it('renames on a conflict with a live owner: both stay visible under different ids (§8.2, §9)', () => {
    const { clock, make } = world();
    const same = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const a = make('10.0.0.1', {}, same);
    const b = make('10.0.0.2');
    const c = make('10.0.0.3', {}, same);
    a.announce({ port: 4000, displayName: 'A' });
    b.browse();
    clock.advance(5000);
    expect(c.id).toBe(a.id);
    c.announce({ port: 4003, displayName: 'C' });
    clock.advance(5000);
    expect(a.id).toBe('0102030405060708');
    expect(c.id).not.toBe(a.id);
    expect(b.peers().map((p) => [p.displayName, p.port, p.id])).toEqual([
      ['A', 4000, a.id],
      ['C', 4003, c.id],
    ]);
  });

  it('settles simultaneous probes for the same name: one keeps it, the other renames (§8.2)', () => {
    const { clock, make } = world();
    const same = Uint8Array.from([9, 9, 9, 9, 9, 9, 9, 9]);
    const a = make('10.0.0.1', {}, same);
    const c = make('10.0.0.3', {}, same);
    const b = make('10.0.0.2');
    b.browse();
    a.announce({ port: 4000, displayName: 'A' });
    c.announce({ port: 4003, displayName: 'C' });
    clock.advance(8000);
    expect(a.id).not.toBe(c.id);
    expect([a.id, c.id]).toContain('0909090909090909');
    expect(b.peers().map((p) => p.displayName)).toEqual(['A', 'C']);
  });

  it('answers a legacy unicast query by unicast with its id, its question and TTLs of at most 10 s (§6.7)', () => {
    const { clock, net, make } = world();
    const a = make('10.0.0.1');
    a.announce({ port: 4000, displayName: 'A' });
    clock.advance(3000);
    const q = encodeMessage({ id: 0x4242, flags: 0, questions: [{ name: parseName('_ducky._udp.local'), type: TYPE.PTR }], answers: [], authorities: [], additionals: [] });
    if (!q.ok) throw new Error(q.error);
    net.inject(q.value, { address: '10.0.0.9', port: 54321 });
    clock.advance(10);
    const reply = net.log.filter((p) => p.from === '10.0.0.1' && p.to === '10.0.0.9').map((p) => decodeMessage(p.data));
    expect(reply.length).toBe(1);
    const m = reply[0]!.ok ? reply[0]!.value : undefined;
    expect(m?.id).toBe(0x4242);
    expect(m?.questions.length).toBe(1);
    expect([...m!.answers, ...m!.additionals].every((r) => r.ttl <= 10 && !r.cacheFlush)).toBe(true);
    expect(m!.additionals.some((r) => r.type === TYPE.SRV)).toBe(true);
  });

  it('ignores responses from a port other than 5353 and survives garbage', () => {
    const { clock, net, make } = world();
    const b = make('10.0.0.2');
    b.browse();
    const fake = encodeMessage({
      id: 0,
      flags: 0x8400,
      questions: [],
      answers: [
        { name: parseName('_ducky._udp.local'), type: TYPE.PTR, ttl: 4500, target: ['0123456789abcdef', '_ducky', '_udp', 'local'] },
        { name: ['0123456789abcdef', '_ducky', '_udp', 'local'], type: TYPE.SRV, ttl: 120, priority: 0, weight: 0, port: 1, target: parseName('x.local') },
      ],
      authorities: [],
      additionals: [],
    });
    if (!fake.ok) throw new Error(fake.error);
    net.inject(fake.value, { address: '10.0.0.66', port: 9999 });
    const rand = rng(5);
    for (let i = 0; i < 200; i++) net.inject(Uint8Array.from({ length: Math.floor(rand() * 300) }, () => Math.floor(rand() * 256)), { address: '10.0.0.66', port: MDNS_PORT });
    clock.advance(2000);
    expect(b.peers()).toEqual([]);
    expect(b.malformedPackets).toBeGreaterThan(150);
    // From 5353 the same packet is accepted, with the packet source as the address fallback.
    net.inject(fake.value, { address: '10.0.0.66', port: MDNS_PORT });
    clock.advance(10);
    expect(b.peers().map((p) => [p.port, p.addresses])).toEqual([[1, ['10.0.0.66']]]);
  });

  it('cleans a hostile display name before anyone can show it', () => {
    const { clock, make } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: '\u001b]52;c;cHduZWQ=\u0007Mallory\u202e\u0000 with a very long name indeed' });
    b.browse();
    clock.advance(3000);
    const name = b.peers()[0]!.displayName;
    expect(name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    expect(Array.from(name).length).toBeLessThanOrEqual(24);
  });

  it('lists a peer of another protocol version with its version, so the UI can say why it cannot join', () => {
    const { clock, net, make } = world();
    const a = new SudocadeDiscovery({ socket: net.attach({ addresses: ['10.0.0.1'] }), protocol: 7, clock, random: rng(3) });
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: 'Future' });
    b.browse();
    clock.advance(3000);
    expect(b.peers()[0]!.protocol).toBe(7);
    a.close();
  });

  it('reports blocked multicast as a status the UI can explain', () => {
    const { clock, make } = world();
    const a = make('10.0.0.1', { blockMulticastOut: true });
    const seen: string[] = [];
    a.onStatus((s) => seen.push(s.state));
    a.browse();
    clock.advance(500);
    expect(a.status.state).toBe('blocked');
    expect(seen).toContain('blocked');
  });

  it('returns to active once multicast works again: after the person allows it and presses Refresh', () => {
    const { clock, make, socketOf } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2', { blockMulticastOut: true });
    a.announce({ port: 4000, displayName: 'A' });
    b.browse();
    clock.advance(3000);
    expect(b.status.state).toBe('blocked');
    expect(statusMessage(b.status, 'darwin', 'Ghostty')).toBeDefined();
    const seen: string[] = [];
    b.onStatus((s) => seen.push(s.state));
    socketOf(b).setBlockedOut(false);
    b.refresh();
    clock.advance(2000);
    expect(b.peers().map((p) => p.displayName)).toEqual(['A']);
    expect(b.status).toEqual({ state: 'active' });
    expect(statusMessage(b.status, 'darwin', 'Ghostty')).toBeUndefined();
    expect(seen).toEqual(['active']);
    // Blocked again (the permission was turned off): the next send says so.
    socketOf(b).setBlockedOut(true);
    b.refresh();
    clock.advance(500);
    expect(b.status.state).toBe('blocked');
  });

  it('a one-off send error does not stick: the next good multicast clears it', () => {
    const { clock, make, socketOf } = world();
    const b = make('10.0.0.2');
    b.browse();
    clock.advance(200);
    socketOf(b).setBlockedOut(true);
    clock.advance(1000); // the 1 s back-off query fails
    expect(b.status.state).toBe('blocked');
    socketOf(b).setBlockedOut(false);
    clock.advance(2000); // the 2 s back-off query leaves
    expect(b.status.state).toBe('active');
  });

  it('query-only (5353 not shareable): the status says so, nothing is announced, others still show', () => {
    const { clock, net, make } = world();
    const a = make('10.0.0.1');
    const q = make('10.0.0.5', { mode: 'query-only' });
    expect(q.queryOnly).toBe(true);
    expect(q.status.state).toBe('port-in-use');
    expect(statusMessage(q.status, 'linux', 'kitty')).toMatch(/cannot see this computer/);
    a.announce({ port: 4000, displayName: 'A' });
    a.browse();
    q.announce({ port: 4005, displayName: 'Q' });
    q.announceJoin('0123456789abcdef', 4005);
    q.browse();
    clock.advance(5000);
    expect(q.announcing).toBe(false);
    expect(q.joining).toBeUndefined();
    // Nothing that claims a name: only questions leave the query-only socket.
    expect(decoded(net, '10.0.0.5').every((m) => isQuery(m) && m.authorities.length === 0)).toBe(true);
    expect(a.peers()).toEqual([]);
    // It still sees A through legacy unicast replies (RFC 6762 §6.7).
    expect(q.peers().map((p) => p.displayName)).toEqual(['A']);
    // A good send does not hide the port problem.
    expect(q.status.state).toBe('port-in-use');
  });

  it('announces the new address after a Wi-Fi switch, and peers drop the old one (§10.2)', () => {
    const { clock, make, socketOf } = world();
    const a = make('192.168.1.10');
    const b = make('192.168.1.11');
    a.announce({ port: 4000, displayName: 'A' });
    b.browse();
    clock.advance(5000);
    expect(b.peers()[0]!.addresses).toEqual(['192.168.1.10']);
    socketOf(a).setAddresses(['10.20.0.7']);
    clock.advance(3000);
    expect(b.peers().map((p) => p.addresses)).toEqual([['10.20.0.7']]);
  });

  it('a join intent follows the joiner to its new address too', () => {
    const { clock, make, socketOf } = world();
    const host = make('10.0.0.1');
    const joiner = make('10.0.0.2');
    host.announce({ port: 4000, displayName: 'Host' });
    const seen: string[] = [];
    host.onJoiner((j) => seen.push(j.addresses.join(',')));
    clock.advance(2000);
    joiner.announceJoin(host.id, 4555);
    clock.advance(6000);
    socketOf(joiner).setAddresses(['10.0.0.9']);
    clock.advance(3000);
    expect(seen).toEqual(['10.0.0.2', '10.0.0.9']);
  });

  it('carries a join intent to the host it names, so the host can knock back', () => {
    const { clock, make } = world();
    const host = make('10.0.0.1');
    const joiner = make('10.0.0.2');
    const other = make('10.0.0.3');
    host.announce({ port: 4000, displayName: 'Host' });
    other.announce({ port: 4002, displayName: 'Other' });
    const toHost: string[] = [];
    const toOther: string[] = [];
    host.onJoiner((j) => toHost.push(`${j.addresses.join(',')}:${j.port}`));
    other.onJoiner((j) => toOther.push(j.id));
    clock.advance(2000);
    joiner.announceJoin(host.id, 4555);
    clock.advance(3000);
    expect(toHost).toEqual(['10.0.0.2:4555']);
    expect(toOther).toEqual([]);
  });

  it('stops every timer and sends goodbyes on close', () => {
    const { clock, net, make } = world();
    const a = make('10.0.0.1');
    const b = make('10.0.0.2');
    a.announce({ port: 4000, displayName: 'A' });
    a.browse();
    b.browse();
    b.onJoiner(() => {});
    clock.advance(5000);
    a.close();
    b.close();
    a.close();
    const last = decoded(net, '10.0.0.1').pop()!;
    expect(last.answers.length).toBeGreaterThan(0);
    expect(last.answers.every((r) => r.ttl === 0)).toBe(true);
    clock.advance(1000);
    expect(clock.timers).toBe(0);
  });
});

describe('what goes on the wire is only what is allowed', () => {
  it('our announcements, answers and join intents hold only the allowed names and TXT keys', () => {
    const { clock, net, make } = world();
    const a = make('192.168.7.20');
    const b = make('192.168.7.21');
    a.announce({ port: 47777, displayName: 'Pip' });
    a.browse();
    b.browse();
    b.announceJoin(a.id, 47778);
    a.onJoiner(() => {});
    clock.advance(20_000);
    a.update({ displayName: 'Pip 2' });
    clock.advance(5000);
    a.close();
    b.close();

    const forbidden = [hostname(), userInfo().username, homedir()].filter((s) => s.length >= 3).map((s) => s.toLowerCase());
    const allowedName = (n: string): boolean =>
      /^(_ducky|_ducky-join)\._udp\.local$/.test(n) ||
      n === '_services._dns-sd._udp.local' ||
      /^[0-9a-f]{16}\._ducky(-join)?\._udp\.local$/.test(n) ||
      /^sudocade-[0-9a-f]{16}\.local$/.test(n);
    let txtSeen = 0;
    for (const p of net.log) {
      const text = Buffer.from(p.data).toString('latin1').toLowerCase();
      for (const f of forbidden) expect(text.includes(f), `packet holds "${f}"`).toBe(false);
      const r = decodeMessage(p.data);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      const records: DnsRecord[] = [...r.value.answers, ...r.value.authorities, ...r.value.additionals];
      for (const q of r.value.questions) expect(allowedName(nameToString(q.name)), nameToString(q.name)).toBe(true);
      for (const rec of records) {
        expect(allowedName(nameToString(rec.name)), nameToString(rec.name)).toBe(true);
        expect([TYPE.PTR, TYPE.SRV, TYPE.TXT, TYPE.A, TYPE.AAAA, TYPE.NSEC]).toContain(rec.type);
        if ('target' in rec) expect(allowedName(nameToString(rec.target))).toBe(true);
        if ('entries' in rec) {
          txtSeen++;
          const keys = [...txtToMap(rec.entries).keys()].sort();
          const join = rec.name[1] === '_ducky-join';
          expect(keys).toEqual([...(join ? ALLOWED_JOIN_TXT_KEYS : ALLOWED_TXT_KEYS)].sort());
          expect(rec.entries.length).toBe(2);
        }
        if ('address' in rec) expect(['192.168.7.20', '192.168.7.21']).toContain(rec.address);
      }
    }
    expect(txtSeen).toBeGreaterThan(0);
  });
});

describe('a noisy or hostile LAN', () => {
  function ptrFlood(n: number): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (let i = 0; i < n; i++) {
      const id = i.toString(16).padStart(16, '0');
      const enc = encodeMessage({
        id: 0,
        flags: 0x8400,
        questions: [],
        answers: [{ name: parseName('_ducky._udp.local'), type: TYPE.PTR, ttl: 4500, target: [id, '_ducky', '_udp', 'local'] }],
        authorities: [],
        additionals: [],
      });
      if (!enc.ok) throw new Error(enc.error);
      out.push(enc.value);
    }
    return out;
  }

  it('600 injected PTR-only packets cost few queries: one batch a second, at most RESOLVE_BATCH instances', () => {
    const { clock, net, make } = world();
    const b = make('10.0.0.2');
    b.browse();
    clock.advance(200);
    const before = decoded(net, '10.0.0.2').length;
    for (const p of ptrFlood(600)) net.inject(p, { address: '10.0.0.66', port: MDNS_PORT });
    clock.advance(1000);
    // Queries that ask something (the rest are §7.2 known-answer continuations with the TC chain).
    const asking = () => decoded(net, '10.0.0.2').slice(before).filter((m) => isQuery(m) && m.questions.length > 0);
    // Before the fix: 601 queries in that second (one per PTR).
    expect(asking().length).toBeLessThanOrEqual(4);
    const asked = new Set(asking().flatMap((m) => m.questions.filter((q) => q.type === TYPE.SRV).map((q) => nameToString(q.name))));
    expect(asked.size).toBeLessThanOrEqual(RESOLVE_BATCH * 2);
    clock.advance(10_000);
    // Over ten more seconds: at most two resolve datagrams a second plus the back-off PTR queries.
    expect(asking().length).toBeLessThanOrEqual(30);
    expect(b.peers()).toEqual([]);
  });

  it('the cost of a flood grows linearly, not with the square of the cache', () => {
    const run = (n: number): number => {
      const { clock, net, make } = world();
      const b = make('10.0.0.2');
      b.browse();
      clock.advance(200);
      const packets = ptrFlood(n);
      for (const p of packets) net.inject(p, { address: '10.0.0.66', port: MDNS_PORT });
      const t0 = process.cpuUsage();
      clock.advance(50);
      const t = process.cpuUsage(t0);
      b.close();
      return (t.user + t.system) / 1000;
    };
    run(100); // warm up the JIT
    const ms = run(500);
    // Before the fix this took about 800 ms (verify-discovery-1); after it, a few tens of ms.
    expect(ms).toBeLessThan(250);
  });

  it('a join intent is knocked back only at its packet source, never at an address it claims', () => {
    const { clock, net, make } = world();
    const host = make('10.0.0.1');
    host.announce({ port: 4000, displayName: 'Host' });
    const seen: string[] = [];
    host.onJoiner((j) => seen.push(`${j.addresses.join(',')}:${j.port}`));
    clock.advance(2000);
    const instance = ['1111222233334444', '_ducky-join', '_udp', 'local'];
    const target = parseName('sudocade-1111222233334444.local');
    const forged = encodeMessage({
      id: 0,
      flags: 0x8400,
      questions: [],
      answers: [
        { name: parseName('_ducky-join._udp.local'), type: TYPE.PTR, ttl: 4500, target: instance },
        { name: instance, type: TYPE.SRV, ttl: 120, cacheFlush: true, priority: 0, weight: 0, port: 53, target },
        { name: instance, type: TYPE.TXT, ttl: 4500, cacheFlush: true, entries: [new TextEncoder().encode('v=1'), new TextEncoder().encode(`to=${host.id}`)] },
        // The victim the forger wants the host to knock.
        { name: target, type: TYPE.A, ttl: 120, cacheFlush: true, address: '192.0.2.99' },
      ],
      authorities: [],
      additionals: [],
    });
    if (!forged.ok) throw new Error(forged.error);
    net.inject(forged.value, { address: '10.0.0.66', port: MDNS_PORT });
    clock.advance(100);
    expect(seen).toEqual(['10.0.0.66:53']);
  });

  it('rate-limits joiner notifications: a burst of forged intents reaches the lobby at most JOINER_BURST times', () => {
    const { clock, net, make } = world();
    const host = make('10.0.0.1');
    host.announce({ port: 4000, displayName: 'Host' });
    let heard = 0;
    host.onJoiner(() => heard++);
    clock.advance(2000);
    for (let i = 0; i < 50; i++) {
      const id = (0x5000 + i).toString(16).padStart(16, '0');
      const instance = [id, '_ducky-join', '_udp', 'local'];
      const enc = encodeMessage({
        id: 0,
        flags: 0x8400,
        questions: [],
        answers: [
          { name: parseName('_ducky-join._udp.local'), type: TYPE.PTR, ttl: 4500, target: instance },
          { name: instance, type: TYPE.SRV, ttl: 120, cacheFlush: true, priority: 0, weight: 0, port: 4000 + i, target: parseName(`sudocade-${id}.local`) },
          { name: instance, type: TYPE.TXT, ttl: 4500, cacheFlush: true, entries: [new TextEncoder().encode('v=1'), new TextEncoder().encode(`to=${host.id}`)] },
        ],
        authorities: [],
        additionals: [],
      });
      if (!enc.ok) throw new Error(enc.error);
      // Fifty sources, and the same source again and again.
      net.inject(enc.value, { address: i % 2 === 0 ? `10.0.1.${i}` : '10.0.0.77', port: MDNS_PORT });
    }
    clock.advance(500);
    expect(heard).toBe(JOINER_BURST);
  });
});
