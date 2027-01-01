import { describe, expect, it } from 'vitest';
import {
  type DnsMessage,
  type DnsRecord,
  MAX_MESSAGE,
  TYPE,
  decodeMessage,
  encodeMessage,
  nameEquals,
  parseName,
  recordDataKey,
  sameRecord,
  txtEntry,
  txtToMap,
} from './dns.js';

const SERVICE = parseName('_ducky._udp.local');
const INSTANCE = ['Pond 7.Box', '_ducky', '_udp', 'local'];
const HOST = parseName('sudocade-0011223344556677.local');

const ALL: DnsRecord[] = [
  { name: SERVICE, type: TYPE.PTR, ttl: 4500, target: INSTANCE },
  { name: INSTANCE, type: TYPE.SRV, ttl: 120, cacheFlush: true, priority: 0, weight: 0, port: 47777, target: HOST },
  { name: INSTANCE, type: TYPE.TXT, ttl: 4500, cacheFlush: true, entries: [txtEntry('v', '1'), txtEntry('n', 'Quackers ✨')] },
  { name: HOST, type: TYPE.A, ttl: 120, cacheFlush: true, address: '192.168.1.20' },
  { name: HOST, type: TYPE.AAAA, ttl: 120, cacheFlush: true, address: 'fe80::1c2b:3aff:fe4d:5e6f' },
  { name: HOST, type: TYPE.NSEC, ttl: 120, cacheFlush: true, next: HOST, types: [TYPE.A, TYPE.AAAA] },
  { name: INSTANCE, type: 99, ttl: 10, data: new Uint8Array([1, 2, 3]) },
];

function msg(over: Partial<DnsMessage>): DnsMessage {
  return { id: 0, flags: 0x8400, questions: [], answers: [], authorities: [], additionals: [], ...over };
}

function encode(m: DnsMessage): Uint8Array {
  const r = encodeMessage(m);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function decode(b: Uint8Array): DnsMessage {
  const r = decodeMessage(b);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe('DNS codec round trip', () => {
  it('round-trips every record type in every section, with questions and the mDNS bits', () => {
    const m = msg({
      id: 0x1234,
      flags: 0,
      questions: [
        { name: SERVICE, type: TYPE.PTR, unicastResponse: true },
        { name: INSTANCE, type: TYPE.ANY },
      ],
      answers: ALL,
      authorities: [ALL[1]!],
      additionals: ALL.slice(3),
    });
    const back = decode(encode(m));
    expect(back.id).toBe(0x1234);
    expect(back.questions).toEqual(m.questions);
    expect(back.answers.length).toBe(ALL.length);
    back.answers.forEach((r, i) => {
      expect(sameRecord(r, ALL[i]!)).toBe(true);
      expect(r.ttl).toBe(ALL[i]!.ttl);
      expect(Boolean(r.cacheFlush)).toBe(Boolean(ALL[i]!.cacheFlush));
    });
    expect(back.authorities.length).toBe(1);
    expect(back.additionals.length).toBe(ALL.length - 3);
  });

  it('keeps instance labels with dots, spaces and UTF-8 intact', () => {
    const back = decode(encode(msg({ answers: [ALL[0]!] })));
    const ptr = back.answers[0]!;
    expect('target' in ptr && ptr.target).toEqual(INSTANCE);
  });

  it('compresses repeated names', () => {
    const bytes = encode(msg({ answers: ALL.slice(0, 4) }));
    // '_ducky._udp.local' written once, then pointers: far smaller than spelling every name out.
    const text = Buffer.from(bytes).toString('latin1');
    expect(text.split('_ducky').length - 1).toBe(1);
    expect(text.split('local').length - 1).toBe(1);
  });

  it('writes an empty TXT record as one zero-length string and reads it back as no entries', () => {
    const bytes = encode(msg({ answers: [{ name: INSTANCE, type: TYPE.TXT, ttl: 1, entries: [] }] }));
    expect(bytes[bytes.length - 1]).toBe(0);
    expect(bytes[bytes.length - 2]).toBe(1); // rdlength 1
    const r = decode(bytes).answers[0]!;
    expect('entries' in r && r.entries).toEqual([]);
  });

  it('formats IPv6 addresses canonically (RFC 5952) and accepts embedded IPv4 and zones', () => {
    const cases: [string, string][] = [
      ['fe80:0:0:0:1:2:3:4', 'fe80::1:2:3:4'],
      ['2001:db8::1', '2001:db8::1'],
      ['::1', '::1'],
      ['::ffff:192.0.2.1', '::ffff:c000:201'],
      ['fe80::1%en0', 'fe80::1'],
      ['1:0:0:2:0:0:0:3', '1:0:0:2::3'],
    ];
    for (const [input, want] of cases) {
      const r = decode(encode(msg({ answers: [{ name: HOST, type: TYPE.AAAA, ttl: 1, address: input }] }))).answers[0]!;
      expect('address' in r && r.address).toBe(want);
    }
  });

  it('refuses to write broken data instead of throwing', () => {
    const bad: DnsRecord[] = [
      { name: HOST, type: TYPE.A, ttl: 1, address: '300.1.1.1' },
      { name: HOST, type: TYPE.AAAA, ttl: 1, address: '1::2::3' },
      { name: HOST, type: TYPE.AAAA, ttl: 1, address: '10.0.0.1' },
      { name: ['x'.repeat(64), 'local'], type: TYPE.A, ttl: 1, address: '1.2.3.4' },
      { name: Array.from({ length: 60 }, () => 'abcd'), type: TYPE.A, ttl: 1, address: '1.2.3.4' },
      { name: ['', 'local'], type: TYPE.A, ttl: 1, address: '1.2.3.4' },
      { name: INSTANCE, type: TYPE.SRV, ttl: 1, priority: 0, weight: 0, port: 70000, target: HOST },
      { name: INSTANCE, type: TYPE.TXT, ttl: 1, entries: [new Uint8Array(256)] },
      { name: INSTANCE, type: TYPE.TXT, ttl: -1, entries: [] },
    ];
    for (const r of bad) {
      const out = encodeMessage(msg({ answers: [r] }));
      expect(out.ok, JSON.stringify(r.name).slice(0, 40)).toBe(false);
    }
  });

  it('reads TXT keys case-insensitively, first occurrence wins, flags without a value are true', () => {
    const map = txtToMap([txtEntry('V', '1'), txtEntry('v', '2'), txtEntry('flag'), txtEntry('', 'x'), txtEntry('n', 'a=b')]);
    expect(map.get('v')).toBe('1');
    expect(map.get('flag')).toBe(true);
    expect(map.get('n')).toBe('a=b');
    expect(map.size).toBe(3);
  });

  it('compares names case-insensitively in ASCII only', () => {
    expect(nameEquals(parseName('_Ducky._UDP.Local'), SERVICE)).toBe(true);
    expect(nameEquals(['É'], ['é'])).toBe(false);
    expect(recordDataKey({ name: SERVICE, type: TYPE.PTR, ttl: 1, target: parseName('A.local') })).toBe(
      recordDataKey({ name: SERVICE, type: TYPE.PTR, ttl: 9, target: parseName('a.LOCAL') }),
    );
  });
});

/** sfc32: a deterministic generator for the fuzz cases. */
function rng(seed: number): () => number {
  let a = seed | 0;
  let b = 0x9e3779b9;
  let c = 0x243f6a88;
  let d = 0xb7e15162;
  return () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

describe('DNS decoder under hostile input', () => {
  const good = encode(msg({ questions: [{ name: SERVICE, type: TYPE.PTR }], answers: ALL, additionals: ALL }));

  it('decodes every truncation of a valid message to an error, never a throw', () => {
    for (let n = 0; n < good.length; n++) {
      const r = decodeMessage(good.subarray(0, n));
      expect(r.ok).toBe(false);
    }
  });

  it('survives random bit flips, byte changes and splices', () => {
    const rand = rng(7);
    for (let i = 0; i < 4000; i++) {
      const b = Uint8Array.from(good);
      const edits = 1 + Math.floor(rand() * 8);
      for (let e = 0; e < edits; e++) {
        const at = Math.floor(rand() * b.length);
        const kind = rand();
        if (kind < 0.5) b[at] = b[at]! ^ (1 << Math.floor(rand() * 8));
        else if (kind < 0.8) b[at] = Math.floor(rand() * 256);
        else b[at] = 0xc0 | Math.floor(rand() * 64);
      }
      const r = decodeMessage(b);
      if (r.ok) {
        // Whatever decodes must encode again without throwing.
        expect(() => encodeMessage(r.value)).not.toThrow();
      }
    }
  });

  it('survives pure random bytes', () => {
    const rand = rng(11);
    for (let i = 0; i < 3000; i++) {
      const b = new Uint8Array(Math.floor(rand() * 600));
      for (let j = 0; j < b.length; j++) b[j] = Math.floor(rand() * 256);
      expect(() => decodeMessage(b)).not.toThrow();
    }
  });

  it('rejects a self-pointing and a looping compression pointer quickly', () => {
    // Header: one question. The name at offset 12 is a pointer to itself.
    const self = new Uint8Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 12, 0, 1, 0, 1]);
    expect(decodeMessage(self)).toEqual({ ok: false, error: 'compression pointer does not point backwards' });
    // Two pointers pointing at each other: offset 12 → 14, offset 14 → 12.
    const loop = new Uint8Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 14, 0xc0, 12, 0, 1, 0, 1]);
    expect(decodeMessage(loop).ok).toBe(false);
    // A chain of pointers longer than the jump cap: question k's name points at question k-1's name,
    // itself a pointer, so question 40 needs 39 jumps.
    const chain = [0, 0, 0, 0, 0, 40, 0, 0, 0, 0, 0, 0, 1, 0x61, 0, 0, 1, 0, 1];
    let prev = 12;
    for (let q = 1; q < 40; q++) {
      const at = chain.length;
      chain.push(0xc0, prev, 0, 1, 0, 1);
      prev = at;
    }
    expect(decodeMessage(new Uint8Array(chain))).toEqual({ ok: false, error: 'too many compression pointers' });
    // The same chain cut to 30 questions decodes: legitimate chains are fine.
    const short = chain.slice(0, 19 + 29 * 6);
    short[5] = 30;
    const ok = decodeMessage(new Uint8Array(short));
    expect(ok.ok && ok.value.questions[29]!.name).toEqual(['a']);
  });

  it('rejects oversized names, labels with reserved bits, oversized messages and lying counts', () => {
    // A name of 5 labels of 63 bytes: 320 bytes, over the 255 limit.
    const parts: number[] = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 5; i++) parts.push(63, ...new Array<number>(63).fill(0x61));
    parts.push(0, 0, 1, 0, 1);
    expect(decodeMessage(new Uint8Array(parts))).toEqual({ ok: false, error: 'name longer than 255 bytes' });
    // Label type 0x40 (extended) is not supported.
    expect(decodeMessage(new Uint8Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0x41, 0x61, 0, 0, 1, 0, 1])).ok).toBe(false);
    expect(decodeMessage(new Uint8Array(MAX_MESSAGE + 1)).ok).toBe(false);
    // 65535 answers claimed in 12 bytes.
    expect(decodeMessage(new Uint8Array([0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 0, 0])).ok).toBe(false);
  });

  it('treats a TTL with the top bit set as zero (RFC 2181 §8)', () => {
    const bytes = encode(msg({ answers: [{ name: HOST, type: TYPE.A, ttl: 120, address: '10.0.0.1' }] }));
    // TTL sits 10 bytes before the end (4 TTL, 2 rdlength, 4 address).
    bytes[bytes.length - 10] = 0x80;
    expect(decode(bytes).answers[0]!.ttl).toBe(0);
  });

  it('rejects records whose rdata length disagrees with their content', () => {
    const bytes = encode(msg({ answers: [{ name: HOST, type: TYPE.A, ttl: 120, address: '10.0.0.1' }] }));
    const longer = new Uint8Array([...bytes, 9]);
    longer[longer.length - 6] = 5; // rdlength 5 for an A record
    expect(decodeMessage(longer).ok).toBe(false);
  });
});
