/**
 * Bounds-checked little-endian reading and writing for the wire format.
 *
 * Everything a peer sends is hostile until proven otherwise, so the reader never throws and never
 * reads outside its range: a read past the end sets `failed` and returns 0 (or an empty view), and
 * every later read fails too. A decoder reads all the fields it wants and checks `failed` once
 * before it trusts any of them; that single check is the length check of every field.
 *
 * The writer works on a fixed buffer the caller sized. Writing past the end is our own bug, never
 * the peer's, so it throws.
 */

/** Reads little-endian fields from a byte range. Never throws; see `failed`. */
export class ByteReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private pos: number;
  private readonly end: number;
  /** True once a read ran past the end. Values read at or after that point are 0 or empty. */
  failed = false;

  /** Reads `length` bytes of `bytes` from `offset` (default: all of it). A range outside `bytes` fails at once. */
  constructor(bytes: Uint8Array, offset = 0, length: number = bytes.length - offset) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const valid = Number.isInteger(offset) && Number.isInteger(length) && offset >= 0 && length >= 0 && offset + length <= bytes.length;
    this.pos = valid ? offset : 0;
    this.end = valid ? offset + length : 0;
    if (!valid) this.failed = true;
  }

  /** Bytes left to read. */
  get remaining(): number {
    return this.failed ? 0 : this.end - this.pos;
  }

  /** Offset of the next read inside the underlying bytes. */
  get offset(): number {
    return this.pos;
  }

  private need(n: number): boolean {
    if (this.failed || n < 0 || this.end - this.pos < n) {
      this.failed = true;
      return false;
    }
    return true;
  }

  /** Next unsigned 8-bit value. */
  u8(): number {
    if (!this.need(1)) return 0;
    return this.bytes[this.pos++]!;
  }

  /** Next unsigned 16-bit value, little-endian. */
  u16(): number {
    if (!this.need(2)) return 0;
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  /** Next unsigned 32-bit value, little-endian. */
  u32(): number {
    if (!this.need(4)) return 0;
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /** A view (no copy) of the next `n` bytes; empty when fewer are left. */
  take(n: number): Uint8Array {
    if (!Number.isInteger(n) || !this.need(n)) {
      this.failed = true;
      return EMPTY_BYTES;
    }
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

/** The empty byte string (shared; never written to). */
export const EMPTY_BYTES: Uint8Array = new Uint8Array(0);

/** Writes little-endian fields into a fixed buffer. Throws RangeError on overflow (a local bug). */
export class ByteWriter {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private pos = 0;

  constructor(buffer: Uint8Array) {
    this.bytes = buffer;
    this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  /** Bytes written so far. */
  get length(): number {
    return this.pos;
  }

  /** Bytes that still fit. */
  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  /** Starts over at offset 0. */
  reset(): void {
    this.pos = 0;
  }

  private need(n: number): void {
    if (this.bytes.length - this.pos < n) throw new RangeError(`ByteWriter: ${n} bytes do not fit (${this.remaining} left)`);
  }

  u8(value: number): this {
    this.need(1);
    this.bytes[this.pos++] = value & 0xff;
    return this;
  }

  u16(value: number): this {
    this.need(2);
    this.view.setUint16(this.pos, value & 0xffff, true);
    this.pos += 2;
    return this;
  }

  u32(value: number): this {
    this.need(4);
    this.view.setUint32(this.pos, value >>> 0, true);
    this.pos += 4;
    return this;
  }

  /** Appends `source` as is. */
  put(source: Uint8Array): this {
    this.need(source.length);
    this.bytes.set(source, this.pos);
    this.pos += source.length;
    return this;
  }

  /** A view (no copy) of what was written. */
  written(): Uint8Array {
    return this.bytes.subarray(0, this.pos);
  }

  /** A copy of what was written. */
  toBytes(): Uint8Array {
    return this.bytes.slice(0, this.pos);
  }
}

/** True when both byte strings hold the same bytes. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
