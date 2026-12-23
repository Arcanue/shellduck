/** Crockford base32, as used for pairing codes and fingerprints. */

import { describe, expect, it } from 'vitest';
import { CROCKFORD_ALPHABET, crockfordEncode, crockfordNormalize, groupSymbols } from './crockford.js';

describe('crockford base32', () => {
  it('has 32 symbols and none of I, L, O, U', () => {
    expect(CROCKFORD_ALPHABET).toHaveLength(32);
    expect(new Set(CROCKFORD_ALPHABET).size).toBe(32);
    expect(CROCKFORD_ALPHABET).not.toMatch(/[ILOU]/);
  });

  it('reads bytes five bits at a time, most significant first', () => {
    expect(crockfordEncode(Uint8Array.of(0), 1)).toBe('0');
    expect(crockfordEncode(Uint8Array.of(0xff), 1)).toBe('Z');
    expect(crockfordEncode(Uint8Array.of(0b00001_000, 0b10_000000), 2)).toBe('12');
    // 0xff 0xff 0xff 0xff 0xff = eight symbols of 11111.
    expect(crockfordEncode(new Uint8Array(5).fill(0xff), 8)).toBe('ZZZZZZZZ');
    // The well-known vector: "Hello" in standard base32 is JBSWY3DP; in Crockford's alphabet 91JPRV3F.
    expect(crockfordEncode(new TextEncoder().encode('Hello'), 8)).toBe('91JPRV3F');
    expect(crockfordEncode(new Uint8Array(4), 6)).toBe('000000');
    expect(crockfordEncode(new Uint8Array(0), 0)).toBe('');
  });

  it('refuses to make more symbols than it has bits for', () => {
    expect(() => crockfordEncode(new Uint8Array(3), 5)).toThrow(RangeError);
    expect(() => crockfordEncode(new Uint8Array(4), 7)).toThrow(RangeError);
    expect(() => crockfordEncode(new Uint8Array(4), -1)).toThrow(RangeError);
    expect(() => crockfordEncode(new Uint8Array(4), 1.5)).toThrow(RangeError);
  });

  it('normalizes what people type', () => {
    expect(crockfordNormalize('91jprv3f', 8)).toBe('91JPRV3F');
    expect(crockfordNormalize('91JP-RV3F', 8)).toBe('91JPRV3F');
    expect(crockfordNormalize(' 9 1 J P\tR V 3 F ', 8)).toBe('91JPRV3F');
    expect(crockfordNormalize('oOiIlL', 6)).toBe('001111');
    // Every symbol survives a round trip.
    expect(crockfordNormalize(CROCKFORD_ALPHABET.toLowerCase(), 32)).toBe(CROCKFORD_ALPHABET);
  });

  it('refuses everything else', () => {
    expect(crockfordNormalize('91JPRV3', 8)).toBeNull();
    expect(crockfordNormalize('91JPRV3FF', 8)).toBeNull();
    expect(crockfordNormalize('91JPRV3U', 8)).toBeNull();
    expect(crockfordNormalize('91JPRV3_', 8)).toBeNull();
    expect(crockfordNormalize('91JPRV3\n', 8)).toBeNull();
    expect(crockfordNormalize('９１ＪＰＲＶ３Ｆ', 8)).toBeNull();
    expect(crockfordNormalize('ß1JPRV3F', 8)).toBeNull();
    expect(crockfordNormalize('\u001b[2J91JPRV3F', 8)).toBeNull();
    expect(crockfordNormalize(' '.repeat(100_000), 8)).toBeNull();
    expect(crockfordNormalize('', 0)).toBe('');
  });

  it('groups symbols for display', () => {
    expect(groupSymbols('91JPRV3F', 4)).toBe('91JP-RV3F');
    expect(groupSymbols('ABCDEF', 3)).toBe('ABC-DEF');
    expect(groupSymbols('ABCDE', 2)).toBe('AB-CD-E');
    expect(groupSymbols('', 4)).toBe('');
  });
});
