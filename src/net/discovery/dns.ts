/**
 * A DNS message encoder and decoder for multicast DNS (RFC 1035 §4, RFC 6762, RFC 6763), written by
 * hand so discovery needs no dependency.
 *
 * Names are arrays of labels, not dotted strings: a DNS-SD instance name is free UTF-8 and may hold
 * dots and spaces (RFC 6763 §4.3), so `['My.Box', '_ducky', '_udp', 'local']` is one instance.
 * Labels compare case-insensitively in ASCII only (RFC 6762 §16).
 *
 * The decoder takes bytes from anyone on the Wi-Fi, so it never throws and never loops:
 * - every read is bounds-checked; a short or malformed message is an error result, not an exception;
 * - a compression pointer must point strictly before the label that holds it, and a name follows at
 *   most `MAX_POINTER_JUMPS` pointers, so a pointer loop ends;
 * - a name is at most 255 bytes on the wire and a label at most 63 (RFC 1035 §2.3.4);
 * - a message is at most `MAX_MESSAGE` bytes (RFC 6762 §17: 9000 at most) and holds at most
 *   `MAX_RECORDS` entries in all sections, so a forged count cannot make us allocate much;
 * - unknown record types decode to their raw bytes and re-encode unchanged.
 *
 * The encoder compresses every name against the names already written (RFC 1035 §4.1.4), except the
 * names inside unknown rdata. It refuses (returns an error) for labels over 63 bytes, names over 255
 * bytes and fields out of range rather than writing a broken message.
 *
 * mDNS specifics carried in the types: the top bit of a question's class is the "unicast response"
 * (QU) bit (RFC 6762 §5.4), the top bit of a record's class is "cache flush" (RFC 6762 §10.2).
 */

export const TYPE = {
  A: 1,
  PTR: 12,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  NSEC: 47,
  ANY: 255,
} as const;

export const CLASS_IN = 1;

export const MAX_MESSAGE = 9000;
export const MAX_RECORDS = 256;
export const MAX_NAME_BYTES = 255;
export const MAX_LABEL_BYTES = 63;
export const MAX_POINTER_JUMPS = 32;

export type DnsName = readonly string[];

export interface DnsQuestion {
  readonly name: DnsName;
  readonly type: number;
  /** RFC 6762 §5.4: ask for a unicast reply. */
  readonly unicastResponse?: boolean;
}

interface RecordBase {
  readonly name: DnsName;
  /** Seconds. 0 is a goodbye (RFC 6762 §10.1). */
  readonly ttl: number;
  /** RFC 6762 §10.2: this record replaces every other record of its name and type. */
  readonly cacheFlush?: boolean;
}

export interface ARecord extends RecordBase {
  readonly type: typeof TYPE.A;
  readonly address: string;
}
export interface AaaaRecord extends RecordBase {
  readonly type: typeof TYPE.AAAA;
  readonly address: string;
}
export interface PtrRecord extends RecordBase {
  readonly type: typeof TYPE.PTR;
  readonly target: DnsName;
}
export interface SrvRecord extends RecordBase {
  readonly type: typeof TYPE.SRV;
  readonly priority: number;
  readonly weight: number;
  readonly port: number;
  readonly target: DnsName;
}
export interface TxtRecord extends RecordBase {
  readonly type: typeof TYPE.TXT;
  /** Each character-string of the record, raw bytes (RFC 6763 §6: "key=value" pairs). */
  readonly entries: readonly Uint8Array[];
}
export interface NsecRecord extends RecordBase {
  readonly type: typeof TYPE.NSEC;
  readonly next: DnsName;
  /** The record types that exist for this name (RFC 6762 §6.1 restricted form). */
  readonly types: readonly number[];
}
export interface UnknownRecord extends RecordBase {
  readonly type: number;
  /** Class without the cache-flush bit. */
  readonly rclass?: number;
  readonly data: Uint8Array;
}

export type DnsRecord = ARecord | AaaaRecord | PtrRecord | SrvRecord | TxtRecord | NsecRecord | UnknownRecord;

export interface DnsMessage {
  readonly id: number;
  /** Flags word: 0x8400 for an authoritative mDNS response, 0 for a query. */
  readonly flags: number;
  readonly questions: readonly DnsQuestion[];
  readonly answers: readonly DnsRecord[];
  readonly authorities: readonly DnsRecord[];
  readonly additionals: readonly DnsRecord[];
}

export const FLAG_RESPONSE = 0x8000;
export const FLAG_AUTHORITATIVE = 0x0400;
export const FLAG_TRUNCATED = 0x0200;

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export function isResponse(msg: DnsMessage): boolean {
  return (msg.flags & FLAG_RESPONSE) !== 0;
}

// ------------------------------------------------------------------------------------------------
// Names

const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/** `'_ducky._udp.local'` → `['_ducky', '_udp', 'local']`. Only for names without dots in labels. */
export function parseName(dotted: string): DnsName {
  return dotted.split('.').filter((l) => l.length > 0);
}

/** Display form; dots and backslashes inside labels are escaped as in RFC 1035 master files. */
export function nameToString(name: DnsName): string {
  return name.map((l) => l.replace(/\\/g, '\\\\').replace(/\./g, '\\.')).join('.');
}

const HAS_UPPER = /[A-Z]/;

function lowerAscii(label: string): string {
  if (!HAS_UPPER.test(label)) return label;
  return label.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/** Case-insensitive (ASCII) name equality, RFC 6762 §16. */
export function nameEquals(a: DnsName, b: DnsName): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x !== y && lowerAscii(x) !== lowerAscii(y)) return false;
  }
  return true;
}

/** True when `name` ends with `suffix`. */
export function nameEndsWith(name: DnsName, suffix: DnsName): boolean {
  if (suffix.length > name.length) return false;
  return nameEquals(name.slice(name.length - suffix.length), suffix);
}

// Names are never mutated once built (decoded records, our own records), so a key computed once is
// remembered per name array: the cache indexes are rebuilt on every change.
const nameKeys = new WeakMap<DnsName, string>();

/** A stable lowercase key for a name, safe for any label content. */
export function nameKey(name: DnsName): string {
  let k = nameKeys.get(name);
  if (k === undefined) {
    k = JSON.stringify(name.map(lowerAscii));
    nameKeys.set(name, k);
  }
  return k;
}

// ------------------------------------------------------------------------------------------------
// TXT helpers (RFC 6763 §6)

export function txtEntry(key: string, value?: string): Uint8Array {
  return utf8.encode(value === undefined ? key : `${key}=${value}`);
}

/**
 * TXT entries as a key → value map. Keys are case-insensitive and the first occurrence wins
 * (RFC 6763 §6.4); a key with no '=' maps to `true`; entries with an empty key are ignored.
 */
export function txtToMap(entries: readonly Uint8Array[]): Map<string, string | true> {
  const map = new Map<string, string | true>();
  for (const entry of entries) {
    const eq = entry.indexOf(0x3d);
    const keyBytes = eq < 0 ? entry : entry.subarray(0, eq);
    if (keyBytes.length === 0) continue;
    const key = lowerAscii(utf8Decoder.decode(keyBytes));
    if (map.has(key)) continue;
    map.set(key, eq < 0 ? true : utf8Decoder.decode(entry.subarray(eq + 1)));
  }
  return map;
}

// ------------------------------------------------------------------------------------------------
// Addresses

function encodeIpv4(address: string): Uint8Array | undefined {
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const p = parts[i]!;
    if (!/^\d{1,3}$/.test(p)) return undefined;
    const n = Number(p);
    if (n > 255) return undefined;
    out[i] = n;
  }
  return out;
}

function encodeIpv6(address: string): Uint8Array | undefined {
  let text = address.split('%')[0]!;
  // An embedded IPv4 tail (::ffff:192.0.2.1) becomes two groups.
  const v4tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  const tail: number[] = [];
  if (v4tail) {
    const v4 = encodeIpv4(v4tail[1]!);
    if (!v4) return undefined;
    tail.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
    text = text.slice(0, text.length - v4tail[1]!.length);
    if (!text.endsWith('::')) text = text.slice(0, -1);
  }
  const parse = (s: string): number[] | undefined => {
    if (s === '') return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return undefined;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const halves = text.split('::');
  let groups: number[];
  if (halves.length === 1) {
    const all = parse(halves[0]!);
    if (!all) return undefined;
    groups = [...all, ...tail];
    if (groups.length !== 8) return undefined;
  } else if (halves.length === 2) {
    const head = parse(halves[0]!);
    const rest = parse(halves[1]!);
    if (!head || !rest) return undefined;
    const fill = 8 - head.length - rest.length - tail.length;
    if (fill < 1) return undefined;
    groups = [...head, ...new Array<number>(fill).fill(0), ...rest, ...tail];
  } else {
    return undefined;
  }
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  return out;
}

function decodeIpv6(bytes: Uint8Array): string {
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) groups.push((bytes[i]! << 8) | bytes[i + 1]!);
  // RFC 5952: compress the longest run of two or more zero groups.
  let best = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

export function isIpv4(address: string): boolean {
  return encodeIpv4(address) !== undefined;
}
export function isIpv6(address: string): boolean {
  return !isIpv4(address) && encodeIpv6(address) !== undefined;
}

// ------------------------------------------------------------------------------------------------
// Encoder

class Writer {
  private buf = new Uint8Array(512);
  length = 0;
  /** Name suffix key → offset, for compression. */
  private readonly names = new Map<string, number>();

  private ensure(n: number): void {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }
  u8(v: number): void {
    this.ensure(1);
    this.buf[this.length++] = v & 0xff;
  }
  u16(v: number): void {
    this.ensure(2);
    this.buf[this.length++] = (v >> 8) & 0xff;
    this.buf[this.length++] = v & 0xff;
  }
  u32(v: number): void {
    this.u16(Math.floor(v / 0x10000) & 0xffff);
    this.u16(v & 0xffff);
  }
  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }
  setU16(at: number, v: number): void {
    this.buf[at] = (v >> 8) & 0xff;
    this.buf[at + 1] = v & 0xff;
  }
  name(name: DnsName, compress = true): void {
    const labels = name.map((l) => utf8.encode(l));
    let wire = 1;
    for (const l of labels) {
      if (l.length === 0) throw new CodecError('empty label in a name');
      if (l.length > MAX_LABEL_BYTES) throw new CodecError(`label longer than ${MAX_LABEL_BYTES} bytes`);
      wire += l.length + 1;
    }
    if (wire > MAX_NAME_BYTES) throw new CodecError(`name longer than ${MAX_NAME_BYTES} bytes`);
    for (let i = 0; i < labels.length; i++) {
      const key = nameKey(name.slice(i));
      if (compress) {
        const at = this.names.get(key);
        if (at !== undefined) {
          this.u16(0xc000 | at);
          return;
        }
        if (this.length < 0x3fff) this.names.set(key, this.length);
      }
      this.u8(labels[i]!.length);
      this.bytes(labels[i]!);
    }
    this.u8(0);
  }
  result(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

class CodecError extends Error {}

function checkU16(v: number, what: string): void {
  if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new CodecError(`${what} out of range`);
}

function writeRecord(w: Writer, r: DnsRecord): void {
  w.name(r.name);
  checkU16(r.type, 'record type');
  w.u16(r.type);
  const rclass = 'rclass' in r && r.rclass !== undefined ? r.rclass : CLASS_IN;
  checkU16(rclass, 'record class');
  w.u16((rclass & 0x7fff) | (r.cacheFlush ? 0x8000 : 0));
  if (!Number.isInteger(r.ttl) || r.ttl < 0 || r.ttl > 0x7fffffff) throw new CodecError('TTL out of range');
  w.u32(r.ttl);
  const lenAt = w.length;
  w.u16(0);
  const start = w.length;
  if (r.type === TYPE.A && 'address' in r) {
    const a = encodeIpv4(r.address);
    if (!a) throw new CodecError(`not an IPv4 address: ${r.address}`);
    w.bytes(a);
  } else if (r.type === TYPE.AAAA && 'address' in r) {
    const a = encodeIpv6(r.address);
    if (!a || isIpv4(r.address)) throw new CodecError(`not an IPv6 address: ${r.address}`);
    w.bytes(a);
  } else if (r.type === TYPE.PTR && 'target' in r && !('port' in r)) {
    w.name(r.target);
  } else if (r.type === TYPE.SRV && 'port' in r) {
    checkU16(r.priority, 'SRV priority');
    checkU16(r.weight, 'SRV weight');
    checkU16(r.port, 'SRV port');
    w.u16(r.priority);
    w.u16(r.weight);
    w.u16(r.port);
    // RFC 6762 §18.14: compression is allowed in SRV targets in mDNS.
    w.name(r.target);
  } else if (r.type === TYPE.TXT && 'entries' in r) {
    // RFC 6763 §6.1: an empty TXT record is one zero-length string.
    if (r.entries.length === 0) w.u8(0);
    for (const e of r.entries) {
      if (e.length > 255) throw new CodecError('TXT entry longer than 255 bytes');
      w.u8(e.length);
      w.bytes(e);
    }
  } else if (r.type === TYPE.NSEC && 'next' in r) {
    w.name(r.next, false);
    writeTypeBitmap(w, r.types);
  } else if ('data' in r) {
    w.bytes(r.data);
  } else {
    throw new CodecError(`record of type ${r.type} has the wrong fields`);
  }
  const len = w.length - start;
  if (len > 0xffff) throw new CodecError('rdata too long');
  w.setU16(lenAt, len);
}

function writeTypeBitmap(w: Writer, types: readonly number[]): void {
  const windows = new Map<number, Uint8Array>();
  for (const t of types) {
    checkU16(t, 'NSEC type');
    const win = t >> 8;
    const bit = t & 0xff;
    let bm = windows.get(win);
    if (!bm) windows.set(win, (bm = new Uint8Array(32)));
    bm[bit >> 3]! |= 0x80 >> (bit & 7);
  }
  for (const win of [...windows.keys()].sort((a, b) => a - b)) {
    const bm = windows.get(win)!;
    let len = 32;
    while (len > 0 && bm[len - 1] === 0) len--;
    w.u8(win);
    w.u8(len);
    w.bytes(bm.subarray(0, len));
  }
}

/** Encodes a message. Never throws: a bad field is an error result. */
export function encodeMessage(msg: DnsMessage): Result<Uint8Array> {
  try {
    const w = new Writer();
    checkU16(msg.id, 'message id');
    checkU16(msg.flags, 'flags');
    w.u16(msg.id);
    w.u16(msg.flags);
    const counts = [msg.questions.length, msg.answers.length, msg.authorities.length, msg.additionals.length];
    for (const c of counts) checkU16(c, 'section count');
    for (const c of counts) w.u16(c);
    for (const q of msg.questions) {
      w.name(q.name);
      checkU16(q.type, 'question type');
      w.u16(q.type);
      w.u16(CLASS_IN | (q.unicastResponse ? 0x8000 : 0));
    }
    for (const section of [msg.answers, msg.authorities, msg.additionals]) for (const r of section) writeRecord(w, r);
    return { ok: true, value: w.result() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ------------------------------------------------------------------------------------------------
// Decoder

class Reader {
  pos = 0;
  readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }
  need(n: number): void {
    if (this.pos + n > this.buf.length) throw new CodecError('message ends early');
  }
  u8(): number {
    this.need(1);
    return this.buf[this.pos++]!;
  }
  u16(): number {
    this.need(2);
    const v = (this.buf[this.pos]! << 8) | this.buf[this.pos + 1]!;
    this.pos += 2;
    return v;
  }
  u32(): number {
    const hi = this.u16();
    return hi * 0x10000 + this.u16();
  }
  bytes(n: number): Uint8Array {
    this.need(n);
    const out = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  /** Reads a possibly compressed name at the current position. */
  name(limit = this.buf.length): DnsName {
    const labels: string[] = [];
    let at = this.pos;
    let jumps = 0;
    let wire = 1;
    let resumeAt = -1;
    for (;;) {
      if (at >= limit) throw new CodecError('name runs past its data');
      const len = this.buf[at]!;
      if ((len & 0xc0) === 0xc0) {
        if (at + 1 >= limit) throw new CodecError('name runs past its data');
        const target = ((len & 0x3f) << 8) | this.buf[at + 1]!;
        // A pointer must point strictly backwards: no loop can form.
        if (target >= at) throw new CodecError('compression pointer does not point backwards');
        if (++jumps > MAX_POINTER_JUMPS) throw new CodecError('too many compression pointers');
        if (resumeAt < 0) resumeAt = at + 2;
        at = target;
        // Targets of pointers are in the already-read part of the message.
        limit = this.buf.length;
        continue;
      }
      if ((len & 0xc0) !== 0) throw new CodecError('unsupported label type');
      if (len === 0) {
        at += 1;
        break;
      }
      if (at + 1 + len > limit) throw new CodecError('label runs past its data');
      wire += len + 1;
      if (wire > MAX_NAME_BYTES) throw new CodecError(`name longer than ${MAX_NAME_BYTES} bytes`);
      labels.push(utf8Decoder.decode(this.buf.subarray(at + 1, at + 1 + len)));
      at += 1 + len;
    }
    this.pos = resumeAt >= 0 ? resumeAt : at;
    return labels;
  }
}

function readTypeBitmap(r: Reader, end: number): number[] {
  const types: number[] = [];
  while (r.pos < end) {
    const win = r.u8();
    const len = r.u8();
    if (len < 1 || len > 32 || r.pos + len > end) throw new CodecError('bad NSEC type bitmap');
    const bm = r.bytes(len);
    for (let i = 0; i < len; i++) {
      for (let b = 0; b < 8; b++) if (bm[i]! & (0x80 >> b)) types.push((win << 8) | (i * 8 + b));
    }
  }
  return types;
}

function readRecord(r: Reader): DnsRecord {
  const name = r.name();
  const type = r.u16();
  const klass = r.u16();
  const ttl = r.u32();
  const len = r.u16();
  r.need(len);
  const end = r.pos + len;
  const cacheFlush = (klass & 0x8000) !== 0;
  const rclass = klass & 0x7fff;
  // RFC 2181 §8: a TTL with the top bit set is treated as zero.
  const base = { name, ttl: ttl > 0x7fffffff ? 0 : ttl, ...(cacheFlush ? { cacheFlush } : {}) };
  let rec: DnsRecord;
  if (rclass !== CLASS_IN) {
    rec = { ...base, type, rclass, data: r.bytes(len) };
  } else if (type === TYPE.A) {
    if (len !== 4) throw new CodecError('A record is not 4 bytes');
    rec = { ...base, type, address: Array.from(r.bytes(4)).join('.') };
  } else if (type === TYPE.AAAA) {
    if (len !== 16) throw new CodecError('AAAA record is not 16 bytes');
    rec = { ...base, type, address: decodeIpv6(r.bytes(16)) };
  } else if (type === TYPE.PTR) {
    rec = { ...base, type, target: r.name(end) };
  } else if (type === TYPE.SRV) {
    if (len < 7) throw new CodecError('SRV record too short');
    const priority = r.u16();
    const weight = r.u16();
    const port = r.u16();
    rec = { ...base, type, priority, weight, port, target: r.name(end) };
  } else if (type === TYPE.TXT) {
    const entries: Uint8Array[] = [];
    while (r.pos < end) {
      const n = r.u8();
      if (r.pos + n > end) throw new CodecError('TXT string runs past its record');
      const e = r.bytes(n);
      if (n > 0) entries.push(e);
    }
    rec = { ...base, type, entries };
  } else if (type === TYPE.NSEC) {
    const next = r.name(end);
    rec = { ...base, type, next, types: readTypeBitmap(r, end) };
  } else {
    rec = { ...base, type, data: r.bytes(len) };
  }
  if (r.pos !== end) throw new CodecError(`record of type ${type} has trailing or missing bytes`);
  return rec;
}

/** Decodes a message. Never throws and never loops; anything malformed is an error result. */
export function decodeMessage(bytes: Uint8Array): Result<DnsMessage> {
  try {
    if (bytes.length > MAX_MESSAGE) throw new CodecError(`message longer than ${MAX_MESSAGE} bytes`);
    const r = new Reader(bytes);
    const id = r.u16();
    const flags = r.u16();
    const counts = [r.u16(), r.u16(), r.u16(), r.u16()] as const;
    if (counts[0] + counts[1] + counts[2] + counts[3] > MAX_RECORDS) throw new CodecError('too many records');
    // Each question takes at least 5 bytes and each record 11: a count larger than the bytes allow is a lie.
    if (counts[0] * 5 + (counts[1] + counts[2] + counts[3]) * 11 > bytes.length - 12) {
      throw new CodecError('section counts exceed the message');
    }
    const questions: DnsQuestion[] = [];
    for (let i = 0; i < counts[0]; i++) {
      const name = r.name();
      const type = r.u16();
      const klass = r.u16();
      questions.push((klass & 0x8000) !== 0 ? { name, type, unicastResponse: true } : { name, type });
    }
    const sections: DnsRecord[][] = [[], [], []];
    for (let s = 0; s < 3; s++) for (let i = 0; i < counts[s + 1]!; i++) sections[s]!.push(readRecord(r));
    return { ok: true, value: { id, flags, questions, answers: sections[0]!, authorities: sections[1]!, additionals: sections[2]! } };
  } catch (err) {
    return { ok: false, error: err instanceof CodecError ? err.message : 'malformed message' };
  }
}

function hex(b: Uint8Array): string {
  let s = '';
  for (const c of b) s += c.toString(16).padStart(2, '0');
  return s;
}

/**
 * A key for a record's type and data, without name, TTL or cache-flush bit: two records with the same
 * key are the same record (RFC 6762 §8.2 compares rdata). Names inside rdata compare case-insensitively;
 * TXT bytes compare exactly.
 */
export function recordDataKey(r: DnsRecord): string {
  if (r.type === TYPE.A && 'address' in r) return `a:${r.address}`;
  if (r.type === TYPE.AAAA && 'address' in r) {
    const b = encodeIpv6(r.address);
    return `aaaa:${b ? hex(b) : r.address}`;
  }
  if (r.type === TYPE.SRV && 'port' in r) return `srv:${r.priority}:${r.weight}:${r.port}:${nameKey(r.target)}`;
  if (r.type === TYPE.PTR && 'target' in r) return `ptr:${nameKey(r.target)}`;
  if (r.type === TYPE.TXT && 'entries' in r) return `txt:${r.entries.map(hex).join(',')}`;
  if (r.type === TYPE.NSEC && 'next' in r) return `nsec:${nameKey(r.next)}:${r.types.join(',')}`;
  if ('data' in r) return `${r.type}:${'rclass' in r ? (r.rclass ?? CLASS_IN) : CLASS_IN}:${hex(r.data)}`;
  return `${r.type}:?`;
}

/** Two records are the same record: name, type and data (TTL and cache-flush ignored). */
export function sameRecord(a: DnsRecord, b: DnsRecord): boolean {
  return a.type === b.type && nameEquals(a.name, b.name) && recordDataKey(a) === recordDataKey(b);
}
