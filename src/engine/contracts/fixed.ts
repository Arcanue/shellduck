/**
 * Q16.16 fixed-point maths for simulations that must agree bit for bit across machines and runtimes
 * (lockstep and rollback games, replays, report 05 §4.8).
 *
 * Why: IEEE `+ - * /` and square root are correctly rounded, so they give identical results on V8
 * and JavaScriptCore, but `Math.sin`, `cos`, `pow`, `exp`, `atan2` … are only approximated, and their
 * last bits differ between engines and versions. One differing bit in a fighter's position desyncs a
 * rollback match. So netplay simulations keep positions and velocities as Q16.16 integers and take
 * trigonometry from tables built here with exact integer (BigInt) operations only. No function in
 * this file or in src/engine/fixed calls Math.sin, cos, tan, atan2, pow, exp, log or sqrt (a source
 * scan in src/engine/fixed/scan.test.ts enforces it).
 *
 * Representation: a `Fixed` is a JS number holding a signed 32-bit integer; the real value is
 * `fixed / 65536`. Results wrap modulo 2^32 like C `int32_t` (never NaN or Infinity), so keep values
 * within ±32767. Inputs must be int32 (results of these functions, `toFixed` or `| 0`).
 *
 * Angles are integers in binary units: ANGLE_UNITS (4096) per full turn, so wrapping is `& 4095`
 * and a quarter turn is 1024. Angle 0 points along +x; increasing angles turn towards +y (clockwise
 * on screen, where y grows downwards).
 */

/** A Q16.16 fixed-point value (an int32 number). */
export type Fixed = number;

/** An angle in binary units: ANGLE_UNITS per turn. */
export type Angle = number;

/** 1.0 as Fixed. */
export const FIXED_ONE: Fixed = 65536;
/** 0.5 as Fixed. */
export const FIXED_HALF: Fixed = 32768;
/** Angle units in one full turn. */
export const ANGLE_UNITS = 4096;
/** Angle units in a quarter turn. */
export const QUARTER_TURN = 1024;

/**
 * Converts a float to Fixed, rounding half up. For constants and setup only (it is exact for
 * literals, but floats computed at run time may already differ between machines).
 */
export function toFixed(value: number): Fixed {
  return Math.round(value * FIXED_ONE) | 0;
}

/** Converts Fixed to a float, for rendering (never feed the result back into the simulation). */
export function fromFixed(value: Fixed): number {
  return value / FIXED_ONE;
}

/** An integer as Fixed (wraps outside ±32767). */
export function fixedFromInt(value: number): Fixed {
  return (value << 16) | 0;
}

/** The largest integer ≤ value. */
export function fixedFloor(value: Fixed): number {
  return value >> 16;
}

/**
 * The nearest integer, halves rounded up. Exact for every int32 (FIXED_MAX rounds to 32768; adding
 * the half first would wrap past int32 and give −32768).
 */
export function fixedRound(value: Fixed): number {
  return (value >> 16) + ((value & 0xffff) >= FIXED_HALF ? 1 : 0);
}

/**
 * a × b, rounded towards −∞ and wrapped to int32. Splitting `a` into its high and low 16 bits keeps
 * every intermediate product below 2^47, where doubles are exact, so the result is the true floor.
 */
export function fixedMul(a: Fixed, b: Fixed): Fixed {
  const high = a >> 16;
  const low = a & 0xffff;
  return (high * b + Math.floor((low * b) / FIXED_ONE)) | 0;
}

/**
 * a ÷ b, rounded towards −∞ and wrapped to int32. Throws RangeError when b is 0, because a silent
 * Infinity would turn into 0 on one peer's code path and into a crash on another's.
 * Exact: the numerator stays below 2^47 and a correctly rounded quotient never crosses an integer.
 */
export function fixedDiv(a: Fixed, b: Fixed): Fixed {
  if (b === 0) throw new RangeError('fixedDiv: division by zero');
  return Math.floor((a * FIXED_ONE) / b) | 0;
}

/**
 * ⌊√n⌋ for an integer n in [0, 2^53), exactly, with no `Math.sqrt`: the digit-by-digit (base 4)
 * method on integer-valued doubles, where every `+ − ×` and halving stays below 2^53 and is exact.
 * At most 27 rounds. Callers guarantee the range; the result for anything else is unspecified.
 */
export function isqrtExact(n: number): number {
  let bit = 1;
  while (bit * 4 <= n) bit *= 4;
  let rem = n;
  let root = 0;
  while (bit >= 1) {
    if (rem >= root + bit) {
      rem -= root + bit;
      root = (root - (root % 2)) / 2 + bit;
    } else {
      root = (root - (root % 2)) / 2;
    }
    bit /= 4;
  }
  return root;
}

/**
 * √a, rounded down. Throws RangeError for negative input. The integer square root of a·2^16
 * (below 2^47) by `isqrtExact`: integer operations only, so no engine's `Math.sqrt` is involved.
 */
export function fixedSqrt(a: Fixed): Fixed {
  if (a < 0) throw new RangeError('fixedSqrt: negative input');
  return isqrtExact(a * FIXED_ONE);
}

/** Wraps an angle into [0, ANGLE_UNITS). */
export function wrapAngle(angle: Angle): Angle {
  return angle & (ANGLE_UNITS - 1);
}

/*
 * The tables are built once, on first use, with BigInt arithmetic only: angles and series terms are
 * integers scaled by 2^96, π comes from a 65-digit decimal literal, and each entry is rounded half
 * up. No float function is involved, so every engine builds the same tables. (They also equal the
 * tables of the earlier float-series build: no entry lies within 0.0005 of a rounding tie, and the
 * golden hash in fixed.test.ts pins them.)
 */

/** The BigInt scale of the table builder: 2^96. */
const TABLE_SCALE = 1n << 96n;
const PI_DIGITS = '31415926535897932384626433832795028841971693993751058209749445923';
/** π × 2^96, truncated. */
const PI_SCALED = (BigInt(PI_DIGITS) * TABLE_SCALE) / BigInt(`1${'0'.repeat(PI_DIGITS.length - 1)}`);

/** sin(x) × 2^96 for x × 2^96 in [0, π/2], by its Taylor series (30 terms: far past 2^-96). */
function scaledSin(x: bigint): bigint {
  const x2 = (x * x) / TABLE_SCALE;
  let term = x;
  let sum = x;
  for (let k = 1n; k <= 30n; k++) {
    term = -(term * x2) / TABLE_SCALE / (2n * k * (2n * k + 1n));
    sum += term;
  }
  return sum;
}

/** Radians × 2^96 of a table index in angle units. */
const scaledRadians = (units: number): bigint => (BigInt(units) * PI_SCALED) / BigInt(ANGLE_UNITS / 2);

/** A non-negative value × 2^96 as Q16.16, rounded half up. */
const scaledToFixed = (value: bigint): number => Number((value * BigInt(FIXED_ONE) + TABLE_SCALE / 2n) / TABLE_SCALE);

/**
 * sin of 0…1024 angle units (a quarter turn, both ends included), in Q16.16, and tan of 0…512 (an
 * eighth of a turn, both ends included) for fixedAtan2. Built on first use, not at import: the
 * BigInt build takes a few milliseconds that the hub's start-up should not pay.
 */
let SIN_TABLE = new Int32Array(0);
let TAN_TABLE = new Int32Array(0);

function buildTables(): void {
  const sin = new Int32Array(QUARTER_TURN + 1);
  for (let i = 0; i <= QUARTER_TURN; i++) sin[i] = scaledToFixed(scaledSin(scaledRadians(i)));
  const half = QUARTER_TURN / 2;
  const tan = new Int32Array(half + 1);
  for (let i = 0; i <= half; i++) {
    const s = scaledSin(scaledRadians(i));
    const c = scaledSin(scaledRadians(QUARTER_TURN - i));
    tan[i] = scaledToFixed((s * TABLE_SCALE) / c);
  }
  SIN_TABLE = sin;
  TAN_TABLE = tan;
}

/** Table entry for an index known to be in range (keeps `noUncheckedIndexedAccess` honest). */
const entry = (table: Int32Array, index: number): number => table[index] ?? 0;

/** sin(angle) in Q16.16. */
export function fixedSin(angle: Angle): Fixed {
  if (SIN_TABLE.length === 0) buildTables();
  const a = angle & (ANGLE_UNITS - 1);
  const index = a & (QUARTER_TURN - 1);
  switch (a >> 10) {
    case 0:
      return entry(SIN_TABLE, index);
    case 1:
      return entry(SIN_TABLE, QUARTER_TURN - index);
    case 2: // `| 0` turns −0 into 0: −0 would leak through 1/x and Object.is into state hashes.
      return -entry(SIN_TABLE, index) | 0;
    default:
      return -entry(SIN_TABLE, QUARTER_TURN - index) | 0;
  }
}

/** cos(angle) in Q16.16. */
export function fixedCos(angle: Angle): Fixed {
  return fixedSin(angle + QUARTER_TURN);
}

/** The first-octant angle (0…512) whose tangent is nearest `ratio` (Q16.16 in [0, 1]). */
function octantAngle(ratio: Fixed): Angle {
  let lo = 0;
  let hi = QUARTER_TURN / 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (entry(TAN_TABLE, mid) <= ratio) lo = mid;
    else hi = mid - 1;
  }
  if (lo < QUARTER_TURN / 2 && entry(TAN_TABLE, lo + 1) - ratio < ratio - entry(TAN_TABLE, lo)) return lo + 1;
  return lo;
}

/**
 * The angle of the vector (x, y), in [0, ANGLE_UNITS), accurate to ±1 unit: the inverse of
 * `(fixedCos(a), fixedSin(a))`. (0, 0) gives 0. For bot aiming and facing, not for drawing.
 */
export function fixedAtan2(y: Fixed, x: Fixed): Angle {
  if (x === 0 && y === 0) return 0;
  if (TAN_TABLE.length === 0) buildTables();
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const a = ay <= ax ? octantAngle(Math.floor((ay * FIXED_ONE) / ax)) : QUARTER_TURN - octantAngle(Math.floor((ax * FIXED_ONE) / ay));
  if (x >= 0) return y >= 0 ? a : wrapAngle(ANGLE_UNITS - a);
  return y >= 0 ? ANGLE_UNITS / 2 - a : ANGLE_UNITS / 2 + a;
}
