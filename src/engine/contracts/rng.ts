/**
 * Seeded random numbers for deterministic simulation.
 *
 * Game `step()` must never call `Math.random`, `Date.now` or any clock (DECISIONS.md, engineering
 * rules): replays, rollback and LAN lockstep all re-run the same steps and must get the same results
 * on every machine and runtime. Randomness comes from sfc32 (Chris Doty-Humphrey's Small Fast
 * Counting generator, PractRand-clean, 128-bit state), whose state lives **inside the game state** so
 * snapshots and rollback capture it for free.
 *
 * Everything here uses only 32-bit integer operations and exact divisions by powers of two, which
 * ECMAScript specifies exactly, so Node 22/24/26 and Bun agree bit for bit. The algorithm, the seeding
 * and the derived helpers are frozen: changing any of them changes every recorded replay and must
 * bump each affected game's `simAbi`. The golden vectors in `rng.test.ts` guard this.
 */

/** sfc32 state: four 32-bit words `[a, b, c, counter]`. Store it in game state; copy it to snapshot. */
export type RngState = Uint32Array;

/** Number of words in an RngState. */
export const RNG_STATE_WORDS = 4;

/** splitmix32: spreads a 32-bit seed into well-mixed words so nearby seeds give unrelated streams. */
function splitmix32(x: number): number {
  let z = (x + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
  return (z ^ (z >>> 15)) >>> 0;
}

/**
 * A fresh state for `seed` (any number; only its low 32 bits matter). Words a, b and c come from
 * splitmix32 of consecutive seed values, the counter starts at 1, and 12 outputs are discarded so
 * the first value is already well mixed.
 */
export function seedRng(seed: number): RngState {
  const s = seed >>> 0;
  const state = new Uint32Array(RNG_STATE_WORDS);
  state[0] = splitmix32(s);
  state[1] = splitmix32((s + 1) >>> 0);
  state[2] = splitmix32((s + 2) >>> 0);
  state[3] = 1;
  for (let i = 0; i < 12; i++) sfc32Next(state);
  return state;
}

/**
 * Advances `state` in place and returns the next uint32 (0 … 2^32−1). Allocation-free: this is the
 * hot path for simulations that keep the state in their own typed arrays.
 */
export function sfc32Next(state: RngState): number {
  const a = state[0]!;
  const b = state[1]!;
  const c = state[2]!;
  const d = state[3]!;
  const t = (((a + b) | 0) + d) | 0;
  state[3] = d + 1;
  state[0] = b ^ (b >>> 9);
  state[1] = c + (c << 3);
  state[2] = (((c << 21) | (c >>> 11)) + t) | 0;
  return t >>> 0;
}

/** A copy of a state (for snapshots, forks and replays). */
export function cloneRngState(state: RngState): RngState {
  return Uint32Array.from(state);
}

/** A seeded generator with the helpers games need. Every method advances the same sfc32 stream. */
export interface Rng {
  /** Next uint32. */
  u32(): number;
  /** Uniform float in [0, 1) with 32 bits of precision. Drop-in for `Math.random` in old logic. */
  next(): number;
  /** Uniform integer in [0, n). Unbiased (rejection sampling). `n` must be an integer in 1 … 2^32. */
  int(n: number): number;
  /** Uniform integer in [min, max], both inclusive. */
  range(min: number, max: number): number;
  /** True with probability `p` (0 … 1). */
  chance(p: number): boolean;
  /** A uniformly chosen element. Throws on an empty array. */
  pick<T>(items: readonly T[]): T;
  /** Shuffles `items` in place (Fisher–Yates) and returns it. */
  shuffle<T>(items: T[]): T[];
  /** A copy of the current state (store it, or hand it to `restore` later). */
  snapshot(): RngState;
  /** Continues from a previously snapshotted state. */
  restore(state: RngState): void;
}

/**
 * A generator over `state` (shared, not copied: the generator advances the very array the game
 * state holds, so snapshots of the game state stay in sync). Pass a number to start a new stream.
 */
export function createRng(seedOrState: number | RngState): Rng {
  const state: RngState = typeof seedOrState === 'number' ? seedRng(seedOrState) : seedOrState;
  if (state.length !== RNG_STATE_WORDS) throw new RangeError(`RNG state must have ${RNG_STATE_WORDS} words`);
  const u32 = (): number => sfc32Next(state);
  const int = (n: number): number => {
    if (!Number.isInteger(n) || n < 1 || n > 0x100000000) throw new RangeError(`rng.int: n must be an integer in 1..2^32, got ${n}`);
    // Largest multiple of n that fits in 2^32; values at or above it are rejected to remove bias.
    const limit = 0x100000000 - (0x100000000 % n);
    let x = u32();
    while (x >= limit) x = u32();
    return x % n;
  };
  return {
    u32,
    next: () => u32() / 0x100000000,
    int,
    range: (min, max) => {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) throw new RangeError(`rng.range: bad bounds ${min}..${max}`);
      return min + int(max - min + 1);
    },
    chance: (p) => u32() / 0x100000000 < p,
    pick: (items) => {
      if (items.length === 0) throw new RangeError('rng.pick: empty array');
      return items[int(items.length)]!;
    },
    shuffle: (items) => {
      for (let i = items.length - 1; i > 0; i--) {
        const j = int(i + 1);
        const tmp = items[i]!;
        items[i] = items[j]!;
        items[j] = tmp;
      }
      return items;
    },
    snapshot: () => cloneRngState(state),
    restore: (s) => {
      if (s.length !== RNG_STATE_WORDS) throw new RangeError(`RNG state must have ${RNG_STATE_WORDS} words`);
      state.set(s);
    },
  };
}

/**
 * FNV-1a 32-bit hash of a string (UTF-16 code units) or bytes. For deriving seeds from names
 * ("daily seed" from a date string), sim-ABI fingerprints and per-second state hashes in lockstep.
 * Not cryptographic.
 */
export function hash32(input: string | Uint8Array): number {
  let h = 0x811c9dc5;
  if (typeof input === 'string') {
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  } else {
    for (let i = 0; i < input.length; i++) {
      h ^= input[i]!;
      h = Math.imul(h, 0x01000193);
    }
  }
  return h >>> 0;
}
