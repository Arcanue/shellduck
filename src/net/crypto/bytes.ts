/**
 * Byte helpers for the net crypto layers: hex, UTF-8, fixed-width integers, and a strict reader and
 * writer for the handshake and pairing messages.
 *
 * Everything a peer sends is parsed with `ByteReader`: every read is bounds-checked and a message
 * must be consumed exactly (`end()`), so a short, long or padded message is refused before any
 * cryptography runs (research 05 §4.12: strict decoding, explicit lengths).
 */

/** Thrown by `ByteReader` and `fromHex` on malformed input. Callers turn it into an "ignored" result. */
export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WireError';
  }
}

const HEX = '0123456789abcdef';

/** Lowercase hex of `bytes`. */
export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += HEX[b >> 4]! + HEX[b & 15]!;
  }
  return out;
}

/** Bytes of a hex string (either case). Throws WireError on anything else, odd lengths included. */
export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new WireError('not a hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** True for a string of exactly `bytes` bytes in lowercase or uppercase hex. */
export function isHexOf(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && value.length === bytes * 2 && /^[0-9a-fA-F]*$/.test(value);
}

const encoder = new TextEncoder();
const lenientDecoder = new TextDecoder('utf-8', { fatal: false });

/** UTF-8 bytes of `text`. */
export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

/** `bytes` as text; invalid UTF-8 becomes U+FFFD (never throws: peers send anything). */
export function utf8Lenient(bytes: Uint8Array): string {
  return lenientDecoder.decode(bytes);
}

/** One new array holding every part in order. */
export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Equality of public values (not constant time: use `constantTimeEqual` for secrets and tags). */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** True when every byte is zero. */
export function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) acc |= bytes[i]!;
  return acc === 0;
}

/** Overwrites `bytes` with zeros (best effort: JavaScript cannot promise no copy survives). */
export function wipe(bytes: Uint8Array): void {
  bytes.fill(0);
}

/** Big-endian u32 at `offset`. */
export function readU32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
}

/** Writes a big-endian u32 at `offset`. */
export function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

/** Builds a message field by field. */
export class ByteWriter {
  #parts: Uint8Array[] = [];
  #length = 0;

  get length(): number {
    return this.#length;
  }

  bytes(value: Uint8Array): this {
    this.#parts.push(value);
    this.#length += value.length;
    return this;
  }

  u8(value: number): this {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) throw new RangeError('u8 out of range');
    return this.bytes(Uint8Array.of(value));
  }

  u16(value: number): this {
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new RangeError('u16 out of range');
    return this.bytes(Uint8Array.of(value >> 8, value & 0xff));
  }

  /** A length byte, then the bytes (at most 255). */
  var8(value: Uint8Array): this {
    return this.u8(value.length).bytes(value);
  }

  /** `count` zero bytes. */
  zeros(count: number): this {
    if (!Number.isInteger(count) || count < 0) throw new RangeError('negative padding');
    return this.bytes(new Uint8Array(count));
  }

  finish(): Uint8Array {
    return concatBytes(...this.#parts);
  }
}

/** Reads a message field by field; every read throws WireError past the end. */
export class ByteReader {
  readonly #bytes: Uint8Array;
  #at = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  get remaining(): number {
    return this.#bytes.length - this.#at;
  }

  /** A copy of the next `count` bytes. */
  take(count: number): Uint8Array {
    if (!Number.isInteger(count) || count < 0 || count > this.remaining) throw new WireError('message is too short');
    const out = this.#bytes.slice(this.#at, this.#at + count);
    this.#at += count;
    return out;
  }

  u8(): number {
    if (this.remaining < 1) throw new WireError('message is too short');
    return this.#bytes[this.#at++]!;
  }

  u16(): number {
    if (this.remaining < 2) throw new WireError('message is too short');
    const value = (this.#bytes[this.#at]! << 8) | this.#bytes[this.#at + 1]!;
    this.#at += 2;
    return value;
  }

  /** A length byte, then that many bytes; refuses more than `max`. */
  var8(max: number): Uint8Array {
    const length = this.u8();
    if (length > max) throw new WireError('field is too long');
    return this.take(length);
  }

  /** The rest must be `count` zero bytes exactly. */
  zeros(count: number): void {
    const pad = this.take(count);
    if (!isAllZero(pad)) throw new WireError('padding is not zero');
  }

  /** Refuses trailing bytes. */
  end(): void {
    if (this.remaining !== 0) throw new WireError('message is too long');
  }
}
