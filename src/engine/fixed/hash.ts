/**
 * A deterministic 64-bit state hash for the rollback sync-test, periodic desync checks and the
 * turn-based hash exchange. Stable across runtimes: it uses only `Math.imul`, shifts and xor on
 * 32-bit words, and it reads typed arrays element by element (never through the platform's byte
 * order), so Node, Bun and any CPU agree.
 *
 * Two independent 32-bit lanes (a MurmurHash3-style lane and an xxHash32-style lane, different
 * constants) absorb the same word stream; each lane's update is a bijection of its state for a fixed
 * word and of the word for a fixed state, so two streams of equal length that differ in a single
 * word always give different digests. Plain values are encoded canonically first:
 *
 * - every value carries a type tag, and every container its length, so `[1, 2]` ≠ `[[1], 2]`;
 * - object keys are hashed in sorted (code unit) order, so objects built in different orders agree;
 * - Map and Set entries are hashed independently and combined in sorted digest order, so insertion
 *   order does not matter;
 * - numbers: int32 values as one word, everything else as the two words of its IEEE-754 bits, with
 *   −0 hashed as 0 and every NaN as one NaN;
 * - typed arrays by element values with a tag per element type (an Int32Array and a Uint32Array with
 *   the same bits differ); ArrayBuffer and DataView by bytes.
 *
 * Unsupported values (functions, symbols, class instances other than the above, cycles) throw a
 * TypeError: a hash that silently skipped them would call two different states equal.
 */

/** A 64-bit digest as two uint32 halves. */
export interface StateDigest {
  readonly hi: number;
  readonly lo: number;
}

const M1 = 0xcc9e2d51;
const M2 = 0x1b873593;
const P1 = 0x9e3779b1;
const P2 = 0x85ebca77;
const P3 = 0xc2b2ae3d;

const rotl = (x: number, r: number): number => (x << r) | (x >>> (32 - r));

/** Final avalanche of a lane (MurmurHash3's fmix32). */
function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Value tags: part of the frozen encoding (changing one changes every hash). */
const Tag = {
  Undefined: 1,
  Null: 2,
  False: 3,
  True: 4,
  Int: 5,
  Float: 6,
  String: 7,
  BigInt: 8,
  Array: 9,
  Object: 10,
  Map: 11,
  Set: 12,
  Bytes: 13,
  Int8: 14,
  Uint8: 15,
  Uint8Clamped: 16,
  Int16: 17,
  Uint16: 18,
  Int32: 19,
  Uint32: 20,
  Float32: 21,
  Float64: 22,
  BigInt64: 23,
  BigUint64: 24,
} as const;

/** Scratch for reading float bits (little-endian set and get on the same view: order-independent). */
const floatView = new DataView(new ArrayBuffer(8));

/**
 * A streaming hasher. Feed words and values in a fixed order, then `digest()`. Reusable after
 * `reset()`. Not thread-safe (nothing in a simulation is).
 */
export class StateHasher {
  private a = 0;
  private b = 0;
  private words = 0;
  private readonly seed: number;
  private readonly path: unknown[] = [];

  constructor(seed = 0) {
    this.seed = seed >>> 0;
    this.reset();
  }

  /** Back to the empty state with the constructor's seed. */
  reset(): this {
    this.a = this.seed;
    this.b = (this.seed + P1) | 0;
    this.words = 0;
    this.path.length = 0;
    return this;
  }

  /** One 32-bit word (any number: its low 32 bits, as by `| 0`). */
  u32(word: number): this {
    let k = Math.imul(word | 0, M1);
    k = Math.imul(rotl(k, 15), M2);
    this.a = (Math.imul(rotl(this.a ^ k, 13), 5) + 0xe6546b64) | 0;
    this.b = Math.imul(rotl((this.b + Math.imul(word | 0, P2)) | 0, 13), P1);
    this.words++;
    return this;
  }

  /** An int32 (same word as u32). */
  i32(value: number): this {
    return this.u32(value);
  }

  /** A boolean as one word. */
  bool(value: boolean): this {
    return this.u32(value ? 1 : 0);
  }

  /** A double as its two IEEE-754 words (−0 as 0, every NaN as one NaN). */
  f64(value: number): this {
    floatView.setFloat64(0, value === 0 ? 0 : value !== value ? Number.NaN : value, true);
    return this.u32(floatView.getUint32(0, true)).u32(floatView.getUint32(4, true));
  }

  /** A string: its length, then its UTF-16 code units two per word. */
  str(value: string): this {
    const n = value.length;
    this.u32(n);
    let i = 0;
    for (; i + 1 < n; i += 2) this.u32(value.charCodeAt(i) | (value.charCodeAt(i + 1) << 16));
    if (i < n) this.u32(value.charCodeAt(i));
    return this;
  }

  /** Bytes: their count, then four per word (little-endian packing, independent of the platform). */
  bytes(data: Uint8Array): this {
    const n = data.length;
    this.u32(n);
    let i = 0;
    for (; i + 3 < n; i += 4) this.u32(data[i]! | (data[i + 1]! << 8) | (data[i + 2]! << 16) | (data[i + 3]! << 24));
    if (i < n) {
      let w = 0;
      for (let s = 0; i < n; i++, s += 8) w |= data[i]! << s;
      this.u32(w);
    }
    return this;
  }

  /** An Int32Array or Uint32Array: its length, then one word per element. The rollback hot path. */
  words32(data: Int32Array | Uint32Array): this {
    this.u32(data.length);
    for (let i = 0; i < data.length; i++) this.u32(data[i]!);
    return this;
  }

  /** Any supported value with its type tag (see the module header). */
  value(v: unknown): this {
    switch (typeof v) {
      case 'undefined':
        return this.u32(Tag.Undefined);
      case 'boolean':
        return this.u32(v ? Tag.True : Tag.False);
      case 'number':
        return (v | 0) === v ? this.u32(Tag.Int).u32(v) : this.u32(Tag.Float).f64(v); // −0 → Int 0
      case 'string':
        return this.u32(Tag.String).str(v);
      case 'bigint':
        return this.u32(Tag.BigInt).str(v.toString(16));
      case 'object':
        if (v === null) return this.u32(Tag.Null);
        return this.object(v);
      default:
        throw new TypeError(`StateHasher: cannot hash a ${typeof v}`);
    }
  }

  /** The digest of everything fed so far (the hasher stays usable; more input extends the stream). */
  digest(): StateDigest {
    const n = this.words;
    return { hi: fmix32((this.b ^ Math.imul(n, P3)) | 0), lo: fmix32(this.a ^ n) };
  }

  private object(v: object): this {
    if (this.path.includes(v)) throw new TypeError('StateHasher: cyclic value');
    this.path.push(v);
    try {
      if (Array.isArray(v)) {
        this.u32(Tag.Array).u32(v.length);
        for (let i = 0; i < v.length; i++) this.value(v[i]);
      } else if (ArrayBuffer.isView(v)) {
        this.view(v);
      } else if (v instanceof ArrayBuffer) {
        this.u32(Tag.Bytes).bytes(new Uint8Array(v));
      } else if (v instanceof Map) {
        this.u32(Tag.Map).unordered([...v].map(([key, val]) => this.entry(key, val)));
      } else if (v instanceof Set) {
        this.u32(Tag.Set).unordered([...v].map((item) => this.entry(item, undefined)));
      } else {
        const proto: unknown = Object.getPrototypeOf(v);
        if (proto !== Object.prototype && proto !== null) throw new TypeError('StateHasher: cannot hash a class instance');
        const record = v as Record<string, unknown>;
        const keys = Object.keys(record).sort();
        this.u32(Tag.Object).u32(keys.length);
        for (const key of keys) this.str(key).value(record[key]);
      }
    } finally {
      this.path.pop();
    }
    return this;
  }

  private view(v: ArrayBufferView): void {
    if (v instanceof Int32Array) this.u32(Tag.Int32).words32(v);
    else if (v instanceof Uint32Array) this.u32(Tag.Uint32).words32(v);
    else if (v instanceof Uint8Array) this.u32(Tag.Uint8).bytes(v);
    else if (v instanceof Uint8ClampedArray) this.u32(Tag.Uint8Clamped).bytes(new Uint8Array(v.buffer, v.byteOffset, v.length));
    else if (v instanceof Int8Array) this.u32(Tag.Int8).bytes(new Uint8Array(v.buffer, v.byteOffset, v.length));
    else if (v instanceof Int16Array || v instanceof Uint16Array) {
      this.u32(v instanceof Int16Array ? Tag.Int16 : Tag.Uint16).u32(v.length);
      for (let i = 0; i < v.length; i++) this.u32(v[i]! & 0xffff);
    } else if (v instanceof Float32Array) {
      this.u32(Tag.Float32).u32(v.length);
      for (let i = 0; i < v.length; i++) {
        const x = v[i]!;
        floatView.setFloat32(0, x === 0 ? 0 : x !== x ? Number.NaN : x, true);
        this.u32(floatView.getUint32(0, true));
      }
    } else if (v instanceof Float64Array) {
      this.u32(Tag.Float64).u32(v.length);
      for (let i = 0; i < v.length; i++) this.f64(v[i]!);
    } else if (v instanceof BigInt64Array || v instanceof BigUint64Array) {
      this.u32(v instanceof BigInt64Array ? Tag.BigInt64 : Tag.BigUint64).u32(v.length);
      for (let i = 0; i < v.length; i++) {
        const x = BigInt.asUintN(64, v[i]!);
        this.u32(Number(x & 0xffffffffn)).u32(Number(x >> 32n));
      }
    } else {
      // DataView: its bytes.
      this.u32(Tag.Bytes).bytes(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    }
  }

  /** The digest of one Map or Set entry, hashed on its own (the cycle check still sees the path). */
  private entry(key: unknown, val: unknown): StateDigest {
    const child = new StateHasher();
    child.path.push(...this.path);
    return child.value(key).value(val).digest();
  }

  /** Entries whose order must not matter: their count, then their digests in sorted order. */
  private unordered(digests: StateDigest[]): this {
    digests.sort((x, y) => x.hi - y.hi || x.lo - y.lo);
    this.u32(digests.length);
    for (const d of digests) this.u32(d.hi).u32(d.lo);
    return this;
  }
}

/** The digest of a plain value (see the module header). */
export function hashState(value: unknown, seed = 0): StateDigest {
  return new StateHasher(seed).value(value).digest();
}

/** A 32-bit form for messages that carry one number (the low half of the digest). */
export function hashState32(value: unknown, seed = 0): number {
  return hashState(value, seed).lo;
}

/** The 16-digit lowercase hex form of a digest ("hi" first). */
export function digestHex(d: StateDigest): string {
  return d.hi.toString(16).padStart(8, '0') + d.lo.toString(16).padStart(8, '0');
}

/** Equal digests. */
export function digestEquals(x: StateDigest, y: StateDigest): boolean {
  return x.hi === y.hi && x.lo === y.lo;
}
