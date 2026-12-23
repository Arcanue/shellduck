/**
 * The source rule of the fixed-point library: no function calls a float function whose result the
 * ECMAScript spec leaves to the engine (sin, cos, tan, atan2, pow, exp, log, sqrt …), uses the `**`
 * operator (Number::exponentiate is implementation-approximated too), or reads a clock or
 * Math.random. Tables are built with BigInt. Checked on the source, comments and strings removed.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const FIXED_DIR = import.meta.dirname;
const CONTRACTS = join(FIXED_DIR, '..', 'contracts');

/** Approximated Math functions, the clock and the random source. */
const FORBIDDEN: ReadonlyArray<[string, RegExp]> = [
  ['an approximated Math function', /\bMath\s*\.\s*(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|pow|exp|expm1|log|log1p|log2|log10|sqrt|cbrt|hypot)\b/],
  ['Math.random', /\bMath\s*\.\s*random\b/],
  ['the ** operator', /\*\*/],
  ['a clock', /\b(Date\s*\.\s*now|new\s+Date|performance\s*\.\s*now|process\s*\.\s*hrtime)\b/],
];

/** Source text without comments and without the contents of string and template literals. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
}

/** Every rule a source breaks. */
function violations(text: string): string[] {
  const body = code(text);
  return FORBIDDEN.filter(([, re]) => re.test(body)).map(([what]) => what);
}

const sources = (): string[] => [
  ...readdirSync(FIXED_DIR)
    .filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))
    .map((n) => join(FIXED_DIR, n)),
  join(CONTRACTS, 'fixed.ts'),
  join(CONTRACTS, 'rng.ts'),
];

describe('fixed-point source scan', () => {
  it('finds the rule breakers it is meant to find (control)', () => {
    expect(violations('const s = Math.sin(x);')).toEqual(['an approximated Math function']);
    expect(violations('const r = Math . sqrt(n);')).toEqual(['an approximated Math function']);
    expect(violations('const p = 2 ** 8;')).toEqual(['the ** operator']);
    expect(violations('const t = Date.now();')).toEqual(['a clock']);
    expect(violations('const u = Math.random();')).toEqual(['Math.random']);
    // Mentions in comments and strings are fine; exact functions are fine.
    expect(violations('// Math.sin is banned\n/** Math.pow too, 2 ** 3 */ const s = "Math.cos"; Math.floor(x); Math.imul(a, b);')).toEqual([]);
  });

  it('no library source uses an approximated function, **, a clock or Math.random', () => {
    const files = sources();
    expect(files.length).toBeGreaterThanOrEqual(8);
    const problems = files.flatMap((f) => violations(readFileSync(f, 'utf8')).map((v) => `${relative(FIXED_DIR, f)}: ${v}`));
    expect(problems).toEqual([]);
  });
});
