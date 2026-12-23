/**
 * The field arithmetic: Elligator 2 against the RFC 9380 vectors, and Ed25519 public-key checks
 * against real keys and the known bad ones.
 */

import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fromHex, toHex } from './bytes.js';
import { ed25519PublicKeyProblem, elligator2, fromLittleEndian, inv0, isOnCurve25519, isSquare, mod, P, pow, toLittleEndian } from './field25519.js';
import { x25519, x25519Public } from './primitives.js';
import { seededRandom } from './testing.js';

describe('field arithmetic', () => {
  it('mod, pow and inv0 behave', () => {
    expect(mod(-1n)).toBe(P - 1n);
    expect(mod(P)).toBe(0n);
    expect(pow(2n, 255n)).toBe(19n);
    expect(pow(5n, 0n)).toBe(1n);
    expect(inv0(0n)).toBe(0n);
    for (const a of [1n, 2n, 486662n, P - 1n, 123456789012345678901234567890n]) expect(mod(a * inv0(a))).toBe(1n);
  });

  it('isSquare: squares are, 2 is not (P is 5 mod 8)', () => {
    expect(isSquare(0n)).toBe(true);
    expect(isSquare(4n)).toBe(true);
    expect(isSquare(mod(-1n))).toBe(true);
    expect(isSquare(2n)).toBe(false);
    for (const a of [3n, 17n, 99999n]) expect(isSquare(mod(a * a))).toBe(true);
  });

  it('little-endian round trip', () => {
    const bytes = seededRandom('le')(32);
    bytes[31]! &= 0x7f;
    expect(toHex(toLittleEndian(fromLittleEndian(bytes)))).toBe(toHex(bytes));
    expect(fromLittleEndian(Uint8Array.of(9))).toBe(9n);
  });
});

describe('elligator2 (RFC 9380 appendix J.4.2, curve25519_XMD:SHA-512_ELL2_NU_)', () => {
  // u[0] → Q.x of the five published vectors (big-endian hex, as printed in the RFC).
  const vectors: readonly (readonly [string, string])[] = [
    ['608d892b641f0328523802a6603427c26e55e6f27e71a91a478148d45b5093cd', '51125222da5e763d97f3c10fcc92ea6860b9ccbbd2eb1285728f566721c1e65b'],
    ['46f5b22494bfeaa7f232cc8d054be68561af50230234d7d1d63d1d9abeca8da5', '7d56d1e08cb0ccb92baf069c18c49bb5a0dcd927eff8dcf75ca921ef7f3e6eeb'],
    ['235fe40c443766ce7e18111c33862d66c3b33267efa50d50f9e8e5d252a40aaa', '3fbe66b9c9883d79e8407150e7c2a1c8680bee496c62fabe4619a72b3cabe90f'],
    ['001e92a544463bda9bd04ddbe3d6eed248f82de32f522669efc5ddce95f46f5b', '227e0bb89de700385d19ec40e857db6e6a3e634b1c32962f370d26f84ff19683'],
    ['1a68a1af9f663592291af987203393f707305c7bac9c8d63d6a729bdc553dc19', '3bcd651ee54d5f7b6013898aab251ee8ecc0688166fce6e9548d38472f6bd196'],
  ];

  for (const [i, [u, x]] of vectors.entries()) {
    it(`vector ${i + 1}`, () => {
      expect(elligator2(BigInt(`0x${u}`)).toString(16).padStart(64, '0')).toBe(x);
    });
  }

  it('always lands on the curve, never on the twist', () => {
    const random = seededRandom('elligator');
    for (let i = 0; i < 300; i++) {
      const r = mod(fromLittleEndian(random(32)));
      expect(isOnCurve25519(elligator2(r)), `input ${i}`).toBe(true);
    }
    for (const r of [0n, 1n, 2n, P - 1n, P - 2n]) expect(isOnCurve25519(elligator2(r))).toBe(true);
  });

  it('isOnCurve25519 tells curve points from twist points', () => {
    expect(isOnCurve25519(9n)).toBe(true);
    // u = 2 is on the twist (RFC 7748's twist-security discussion uses it as the twist generator).
    expect(isOnCurve25519(2n)).toBe(false);
    const random = seededRandom('on-curve');
    for (let i = 0; i < 20; i++) expect(isOnCurve25519(fromLittleEndian(x25519Public(random(32))))).toBe(true);
  });

  it('a mapped point works as an X25519 base point: both sides reach the same secret', () => {
    const random = seededRandom('mapped base');
    const base = toLittleEndian(elligator2(mod(fromLittleEndian(random(32)))));
    const a = random(32);
    const b = random(32);
    expect(toHex(x25519(a, x25519(b, base)))).toBe(toHex(x25519(b, x25519(a, base))));
  });
});

describe('ed25519PublicKeyProblem', () => {
  it('accepts real keys: the RFC 8032 ones and a hundred fresh ones', () => {
    expect(ed25519PublicKeyProblem(fromHex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'))).toBeNull();
    expect(ed25519PublicKeyProblem(fromHex('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c'))).toBeNull();
    for (let i = 0; i < 100; i++) {
      const der = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
      expect(ed25519PublicKeyProblem(new Uint8Array(der.subarray(der.length - 32)))).toBeNull();
    }
  });

  it('refuses the eight small-order points', () => {
    for (const hex of [
      '0100000000000000000000000000000000000000000000000000000000000000',
      'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
      '0000000000000000000000000000000000000000000000000000000000000000',
      '0000000000000000000000000000000000000000000000000000000000000080',
      '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
      '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
      'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
      'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
    ]) {
      expect(ed25519PublicKeyProblem(fromHex(hex)), hex).toBe('is a small-order point');
    }
  });

  it('refuses other spellings of a point, non-points and wrong lengths', () => {
    // y = P and y = P + 1: second spellings of y = 0 and y = 1.
    expect(ed25519PublicKeyProblem(fromHex('edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'))).toBe('is not a point on the curve');
    expect(ed25519PublicKeyProblem(fromHex('eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'))).toBe('is not a point on the curve');
    expect(ed25519PublicKeyProblem(new Uint8Array(32).fill(0xff))).toBe('is not a point on the curve');
    // The identity with the sign bit set: x = 0 cannot be negative.
    expect(ed25519PublicKeyProblem(fromHex('0100000000000000000000000000000000000000000000000000000000000080'))).toBe('is not a point on the curve');
    expect(ed25519PublicKeyProblem(new Uint8Array(31))).toBe('is not 32 bytes');
    expect(ed25519PublicKeyProblem(new Uint8Array(33))).toBe('is not 32 bytes');
    // About half of all y values have no x: some of these must fail, and none may throw.
    const random = seededRandom('non-points');
    let refused = 0;
    for (let i = 0; i < 64; i++) if (ed25519PublicKeyProblem(random(32)) !== null) refused++;
    expect(refused).toBeGreaterThan(16);
    expect(refused).toBeLessThan(56);
  });
});
