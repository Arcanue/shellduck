/**
 * Packets in the shape the system responders send (mDNSResponder on macOS, Avahi on Linux), built byte
 * by byte from RFC 6762 and RFC 6763 rather than captured from any network, so no real host name or
 * address of anyone is checked in. Each one is assembled here by hand, with the offsets the
 * compression pointers use written out, and decoded with our decoder: the encoder plays no part.
 */
import { describe, expect, it } from 'vitest';
import { TYPE, decodeMessage, nameEquals, parseName, txtToMap } from './dns.js';
import { readSudocadePeer } from './service.js';

/** Bytes from numbers and ASCII strings, a string `"s"` writing its characters. */
function bytes(...parts: (number | string)[]): Uint8Array {
  const out: number[] = [];
  for (const p of parts) {
    if (typeof p === 'number') out.push(p);
    else for (const c of p) out.push(c.charCodeAt(0));
  }
  return new Uint8Array(out);
}

const SUDOCADE_UDP_LOCAL = [6, '_ducky', 4, '_udp', 5, 'local', 0]; // 19 bytes

/**
 * An announcement as `dns-sd -R "Dock Pond" _ducky._udp local 47777 v=1 n=Dock` makes mDNSResponder
 * send it (RFC 6762 §8.3): PTR, TXT, SRV and A in answers, NSEC records in additionals, the
 * cache-flush bit on every unique record (§10.2), id 0 and flags 0x8400 (§18).
 */
const ANNOUNCEMENT = bytes(
  0, 0, 0x84, 0, 0, 0, 0, 4, 0, 0, 0, 2,
  // @12 _ducky._udp.local PTR, TTL 4500 → "Dock Pond" @41 + pointer to @12
  ...SUDOCADE_UDP_LOCAL, 0, 12, 0, 1, 0, 0, 0x11, 0x94, 0, 12, 9, 'Dock Pond', 0xc0, 12,
  // @53 instance TXT, cache flush, TTL 4500: "v=1" "n=Dock"
  0xc0, 41, 0, 16, 0x80, 1, 0, 0, 0x11, 0x94, 0, 11, 3, 'v=1', 6, 'n=Dock',
  // @76 instance SRV, cache flush, TTL 120: 0 0 47777 → "pond-host" @94 + pointer to "local" @24
  0xc0, 41, 0, 33, 0x80, 1, 0, 0, 0, 120, 0, 18, 0, 0, 0, 0, 0xba, 0xa1, 9, 'pond-host', 0xc0, 24,
  // @106 pond-host.local A, cache flush, TTL 120: 192.168.1.42
  0xc0, 94, 0, 1, 0x80, 1, 0, 0, 0, 120, 0, 4, 192, 168, 1, 42,
  // @122 instance NSEC (TXT, SRV exist), compressed next name as RFC 6762 §18.14 allows
  0xc0, 41, 0, 47, 0x80, 1, 0, 0, 0x11, 0x94, 0, 9, 0xc0, 41, 0, 5, 0, 0, 0x80, 0, 0x40,
  // @143 host NSEC (A and AAAA exist)
  0xc0, 94, 0, 47, 0x80, 1, 0, 0, 0, 120, 0, 8, 0xc0, 94, 0, 4, 0x40, 0, 0, 0x08,
);

/** A continuous query with the QU bit (§5.4) and one known answer (§7.1), TTL 4000. */
const QUERY_WITH_KNOWN_ANSWER = bytes(
  0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0,
  ...SUDOCADE_UDP_LOCAL, 0, 12, 0x80, 1,
  0xc0, 12, 0, 12, 0, 1, 0, 0, 0x0f, 0xa0, 0, 12, 9, 'Dock Pond', 0xc0, 12,
);

/** Avahi's goodbye when the service is withdrawn (§10.1): the PTR again with TTL 0. */
const GOODBYE = bytes(
  0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0,
  ...SUDOCADE_UDP_LOCAL, 0, 12, 0, 1, 0, 0, 0, 0, 0, 12, 9, 'Dock Pond', 0xc0, 12,
);

/** A reply to the service type enumeration query of RFC 6763 §9. */
const SERVICE_TYPES = bytes(
  0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0,
  // @12 _services @22 _dns-sd @30 _udp @35 local
  9, '_services', 7, '_dns-sd', 4, '_udp', 5, 'local', 0,
  0, 12, 0, 1, 0, 0, 0x11, 0x94, 0, 9, 6, '_ducky', 0xc0, 30,
);

describe('packets in the shape of a system responder', () => {
  it('decodes an mDNSResponder-style announcement with compression and NSEC', () => {
    expect(ANNOUNCEMENT.length).toBe(163);
    const r = decodeMessage(ANNOUNCEMENT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.value;
    expect(m.flags).toBe(0x8400);
    const [ptr, txt, srv, a] = m.answers;
    expect(ptr!.type).toBe(TYPE.PTR);
    expect('target' in ptr! && ptr.target).toEqual(['Dock Pond', '_ducky', '_udp', 'local']);
    expect(ptr!.cacheFlush).toBeUndefined();
    expect(txt!.cacheFlush).toBe(true);
    expect('entries' in txt! && Object.fromEntries(txtToMap(txt.entries))).toEqual({ v: '1', n: 'Dock' });
    expect('port' in srv! && [srv.port, srv.ttl]).toEqual([47777, 120]);
    expect('target' in srv! && nameEquals(srv.target, parseName('pond-host.local'))).toBe(true);
    expect('address' in a! && a.address).toBe('192.168.1.42');
    const [nsec1, nsec2] = m.additionals;
    expect('types' in nsec1! && nsec1.types).toEqual([TYPE.TXT, TYPE.SRV]);
    expect('types' in nsec2! && nsec2.types).toEqual([TYPE.A, TYPE.AAAA]);
  });

  it('turns that announcement into a Sudocade peer', () => {
    const r = decodeMessage(ANNOUNCEMENT);
    if (!r.ok) throw new Error(r.error);
    const peer = readSudocadePeer(['Dock Pond', '_ducky', '_udp', 'local'], [...r.value.answers, ...r.value.additionals]);
    expect(peer).toMatchObject({ instance: 'Dock Pond', port: 47777, protocol: 1, displayName: 'Dock', addresses: ['192.168.1.42'] });
  });

  it('decodes a QU query with a known answer', () => {
    const r = decodeMessage(QUERY_WITH_KNOWN_ANSWER);
    expect(r.ok && r.value.questions).toEqual([{ name: parseName('_ducky._udp.local'), type: TYPE.PTR, unicastResponse: true }]);
    expect(r.ok && r.value.answers[0]!.ttl).toBe(4000);
  });

  it('decodes a goodbye and a service type enumeration reply', () => {
    const g = decodeMessage(GOODBYE);
    expect(g.ok && g.value.answers[0]!.ttl).toBe(0);
    const s = decodeMessage(SERVICE_TYPES);
    const rec = s.ok ? s.value.answers[0]! : undefined;
    expect(rec && 'target' in rec && rec.target).toEqual(parseName('_ducky._udp.local'));
  });
});
