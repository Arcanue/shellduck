/**
 * The presenter's output buffer: a growable `Uint8Array` that escape sequences, numbers and UTF-8
 * glyphs are written into byte by byte.
 *
 * Why not strings: building a frame by string concatenation took 1.0 ms and 23 scavenges per 600
 * frames in report 05 §2.7; writing bytes into a preallocated buffer took 0.21 ms with no GC at
 * all. The buffer only grows (doubling), so after the first large frame nothing is allocated.
 *
 * Callers reserve room with `ensure(n)` before a burst of unchecked writes; every single-byte
 * write below assumes the room is there. The per-cell worst case is bounded (`CELL_RESERVE`), so
 * the encoder checks capacity once per cell, not once per byte.
 */

/** Bytes reserved before encoding one cell: a cursor move, a full SGR, a link close and a glyph. */
export const CELL_RESERVE = 192;

/** An ASCII string as bytes (for the fixed escape sequences, encoded once at module load). */
export function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0x7f;
  return out;
}

/** Number of decimal digits of a non-negative integer (1 for 0). */
export function decimalDigits(n: number): number {
  return n < 10 ? 1 : n < 100 ? 2 : n < 1000 ? 3 : n < 10000 ? 4 : n < 100000 ? 5 : String(n).length;
}

/** A growable byte buffer with cheap appends. `pos` is the number of bytes written. */
export class OutBuffer {
  buf: Uint8Array;
  pos = 0;

  constructor(initialBytes = 64 * 1024) {
    this.buf = new Uint8Array(Math.max(256, initialBytes));
  }

  /** Forgets the contents (keeps the allocation). */
  reset(): void {
    this.pos = 0;
  }

  /** Makes room for `n` more bytes. */
  ensure(n: number): void {
    if (this.pos + n > this.buf.length) this.grow(this.pos + n);
  }

  private grow(min: number): void {
    let size = this.buf.length * 2;
    while (size < min) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  /** The bytes written so far (a view: valid until the next write or reset). */
  view(): Uint8Array {
    return this.buf.subarray(0, this.pos);
  }

  /** Appends one byte (room must be reserved). */
  byte(b: number): void {
    this.buf[this.pos++] = b;
  }

  /** Appends `ESC [` (room must be reserved). */
  csi(): void {
    const buf = this.buf;
    buf[this.pos] = 0x1b;
    buf[this.pos + 1] = 0x5b;
    this.pos += 2;
  }

  /** Appends bytes, reserving room for them. */
  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  /**
   * Appends a non-negative integer in decimal, without leading zeros (room must be reserved; at most
   * 10 bytes). The common cases (colour channels, coordinates) take the first three branches.
   */
  num(n: number): void {
    const buf = this.buf;
    let p = this.pos;
    if (n < 10) {
      buf[p++] = 48 + n;
    } else if (n < 100) {
      const t = (n / 10) | 0;
      buf[p++] = 48 + t;
      buf[p++] = 48 + n - t * 10;
    } else if (n < 1000) {
      const h = (n / 100) | 0;
      const r = n - h * 100;
      const t = (r / 10) | 0;
      buf[p++] = 48 + h;
      buf[p++] = 48 + t;
      buf[p++] = 48 + r - t * 10;
    } else {
      const s = String(Math.max(0, Math.trunc(n)));
      for (let i = 0; i < s.length; i++) buf[p++] = s.charCodeAt(i);
    }
    this.pos = p;
  }

  /** Appends one Unicode scalar value as UTF-8 (room must be reserved; at most 4 bytes). */
  codePoint(cp: number): void {
    const buf = this.buf;
    let p = this.pos;
    if (cp < 0x80) {
      buf[p++] = cp;
    } else if (cp < 0x800) {
      buf[p++] = 0xc0 | (cp >> 6);
      buf[p++] = 0x80 | (cp & 0x3f);
    } else if (cp < 0x10000) {
      buf[p++] = 0xe0 | (cp >> 12);
      buf[p++] = 0x80 | ((cp >> 6) & 0x3f);
      buf[p++] = 0x80 | (cp & 0x3f);
    } else {
      buf[p++] = 0xf0 | (cp >> 18);
      buf[p++] = 0x80 | ((cp >> 12) & 0x3f);
      buf[p++] = 0x80 | ((cp >> 6) & 0x3f);
      buf[p++] = 0x80 | (cp & 0x3f);
    }
    this.pos = p;
  }
}
