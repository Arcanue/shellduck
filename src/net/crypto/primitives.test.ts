/**
 * Known-answer tests for every primitive the net layers use. The vectors are the published ones
 * (FIPS 180-4, RFC 4231, RFC 5869, RFC 7748, RFC 8032, the McGrew-Viega GCM paper), so a runtime
 * whose `node:crypto` behaved differently, or a wrapper that mixed up an argument, fails here.
 */

import { describe, expect, it } from 'vitest';
import { fromHex, toHex, utf8 } from './bytes.js';
import {
  aesGcmOpen,
  aesGcmSeal,
  constantTimeEqual,
  CryptoError,
  ed25519PrivateKey,
  ed25519PublicOf,
  ed25519Sign,
  ed25519Verify,
  hkdfExpand,
  hkdfExtract,
  hmacSha256,
  sha256,
  sha512,
  systemRandom,
  x25519,
  X25519_BASE_POINT,
  x25519KeyPair,
  x25519Public,
} from './primitives.js';

const h = fromHex;

describe('SHA-2 (FIPS 180-4)', () => {
  it('SHA-256 of "abc" and of nothing', () => {
    expect(toHex(sha256(utf8('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(toHex(sha256())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('hashes parts as one message', () => {
    expect(toHex(sha256(utf8('a'), utf8('b'), utf8('c')))).toBe(toHex(sha256(utf8('abc'))));
  });

  it('SHA-512 of "abc"', () => {
    expect(toHex(sha512(utf8('abc')))).toBe(
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    );
  });
});

describe('HMAC-SHA-256 (RFC 4231)', () => {
  it('test case 1', () => {
    expect(toHex(hmacSha256(new Uint8Array(20).fill(0x0b), utf8('Hi There')))).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  });

  it('test case 2', () => {
    expect(toHex(hmacSha256(utf8('Jefe'), utf8('what do ya want '), utf8('for nothing?')))).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  });
});

describe('HKDF-SHA-256 (RFC 5869)', () => {
  const ikm = new Uint8Array(22).fill(0x0b);

  it('test case 1', () => {
    const prk = hkdfExtract(h('000102030405060708090a0b0c'), ikm);
    expect(toHex(prk)).toBe('077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5');
    expect(toHex(hkdfExpand(prk, h('f0f1f2f3f4f5f6f7f8f9'), 42))).toBe('3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
  });

  it('test case 3 (no salt, no info)', () => {
    const prk = hkdfExtract(new Uint8Array(0), ikm);
    expect(toHex(prk)).toBe('19ef24a32c717b167f33a91d6f648bdf96596776afdb6377ac434c1c293ccb04');
    expect(toHex(hkdfExpand(prk, new Uint8Array(0), 42))).toBe('8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8');
  });

  it('gives exactly the length asked for, and refuses more than 255 blocks', () => {
    const prk = hkdfExtract(new Uint8Array(0), ikm);
    expect(hkdfExpand(prk, new Uint8Array(0), 0)).toHaveLength(0);
    expect(hkdfExpand(prk, new Uint8Array(0), 32)).toHaveLength(32);
    expect(hkdfExpand(prk, new Uint8Array(0), 33)).toHaveLength(33);
    expect(() => hkdfExpand(prk, new Uint8Array(0), 255 * 32 + 1)).toThrow(CryptoError);
  });
});

describe('X25519 (RFC 7748)', () => {
  it('§5.2 scalar multiplication vectors', () => {
    expect(toHex(x25519(h('a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4'), h('e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c')))).toBe(
      'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552',
    );
    expect(toHex(x25519(h('4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d'), h('e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493')))).toBe(
      '95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957',
    );
  });

  it('§6.1 Diffie-Hellman between Alice and Bob', () => {
    const alice = h('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
    const bob = h('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
    const alicePublic = x25519Public(alice);
    const bobPublic = x25519Public(bob);
    expect(toHex(alicePublic)).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
    expect(toHex(bobPublic)).toBe('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
    expect(toHex(x25519(alice, bobPublic))).toBe('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
    expect(toHex(x25519(bob, alicePublic))).toBe('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
  });

  it('takes any base point: with u = 9 it is the public key', () => {
    const scalar = h('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
    expect(toHex(x25519(scalar, X25519_BASE_POINT))).toBe(toHex(x25519Public(scalar)));
  });

  it('refuses small-order points instead of returning an all-zero secret', () => {
    const scalar = h('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
    // u = 0, u = 1 and the order-8 point of RFC 7748 §6.1's security note (curve25519 small-order list).
    for (const point of [
      '0000000000000000000000000000000000000000000000000000000000000000',
      '0100000000000000000000000000000000000000000000000000000000000000',
      'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
      '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
      'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    ]) {
      expect(() => x25519(scalar, h(point)), point).toThrow(CryptoError);
    }
  });

  it('refuses keys of the wrong length', () => {
    expect(() => x25519(new Uint8Array(31), X25519_BASE_POINT)).toThrow(CryptoError);
    expect(() => x25519(new Uint8Array(32).fill(1), new Uint8Array(33))).toThrow(CryptoError);
  });

  it('makes key pairs from the random source it is given', () => {
    const pair = x25519KeyPair(() => h('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'));
    expect(toHex(pair.publicKey)).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
    const a = x25519KeyPair();
    const b = x25519KeyPair();
    expect(toHex(a.secret)).not.toBe(toHex(b.secret));
    expect(toHex(x25519(a.secret, b.publicKey))).toBe(toHex(x25519(b.secret, a.publicKey)));
  });
});

describe('Ed25519 (RFC 8032 §7.1)', () => {
  const vectors = [
    {
      seed: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
      message: '',
      signature:
        'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    },
    {
      seed: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
      publicKey: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
      message: '72',
      signature:
        '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
    },
  ];

  for (const [i, v] of vectors.entries()) {
    it(`test ${i + 1}: public key, signature, verification`, () => {
      const key = ed25519PrivateKey(h(v.seed));
      expect(toHex(ed25519PublicOf(key))).toBe(v.publicKey);
      expect(toHex(ed25519Sign(key, h(v.message)))).toBe(v.signature);
      expect(ed25519Verify(h(v.publicKey), h(v.message), h(v.signature))).toBe(true);
    });
  }

  it('rejects a changed message, signature or key, and never throws on junk', () => {
    const v = vectors[1]!;
    const signature = h(v.signature);
    expect(ed25519Verify(h(v.publicKey), h('73'), signature)).toBe(false);
    const bent = signature.slice();
    bent[10]! ^= 1;
    expect(ed25519Verify(h(v.publicKey), h(v.message), bent)).toBe(false);
    expect(ed25519Verify(h(vectors[0]!.publicKey), h(v.message), signature)).toBe(false);
    expect(ed25519Verify(new Uint8Array(31), h(v.message), signature)).toBe(false);
    expect(ed25519Verify(h(v.publicKey), h(v.message), signature.subarray(0, 63))).toBe(false);
    expect(ed25519Verify(new Uint8Array(32).fill(0xff), h(v.message), signature)).toBe(false);
  });

  it('a private key object does not print its bytes', async () => {
    const { inspect } = await import('node:util');
    const seed = vectors[0]!.seed;
    const key = ed25519PrivateKey(h(seed));
    const shown = `${inspect(key, { depth: 8, showHidden: true })} ${JSON.stringify(key)} ${String(key)}`;
    expect(shown).not.toContain(seed);
    expect(shown).not.toContain(Buffer.from(seed, 'hex').toString('base64').replace(/=+$/, ''));
  });
});

describe('AES-256-GCM (McGrew-Viega test cases 13 to 16)', () => {
  const zeroKey = new Uint8Array(32);
  const zeroNonce = new Uint8Array(12);
  const key = h('feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308');
  const nonce = h('cafebabefacedbaddecaf888');
  const plaintext = h(
    'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255',
  );
  const ciphertext =
    '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662898015ad';
  const none = new Uint8Array(0);

  it('13: empty plaintext gives only the tag', () => {
    expect(toHex(aesGcmSeal(zeroKey, zeroNonce, none, none))).toBe('530f8afbc74536b9a963b4f1c4cb738b');
  });

  it('14: one zero block', () => {
    expect(toHex(aesGcmSeal(zeroKey, zeroNonce, new Uint8Array(16), none))).toBe('cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919');
  });

  it('15: four blocks', () => {
    const sealed = aesGcmSeal(key, nonce, plaintext, none);
    expect(toHex(sealed)).toBe(`${ciphertext}b094dac5d93471bdec1a502270e3cc6c`);
    expect(toHex(aesGcmOpen(key, nonce, sealed, none)!)).toBe(toHex(plaintext));
  });

  it('16: with associated data', () => {
    const aad = h('feedfacedeadbeeffeedfacedeadbeefabaddad2');
    const sealed = aesGcmSeal(key, nonce, plaintext.subarray(0, 60), aad);
    expect(toHex(sealed)).toBe(`${ciphertext.slice(0, 120)}76fc6ece0f4e1768cddf8853bb2d551b`);
    expect(toHex(aesGcmOpen(key, nonce, sealed, aad)!)).toBe(toHex(plaintext.subarray(0, 60)));
  });

  it('opens nothing that was changed: ciphertext, tag, nonce, key or associated data', () => {
    const aad = utf8('header');
    const sealed = aesGcmSeal(key, nonce, plaintext, aad);
    for (const at of [0, 17, sealed.length - 16, sealed.length - 1]) {
      const bent = sealed.slice();
      bent[at]! ^= 0x80;
      expect(aesGcmOpen(key, nonce, bent, aad), `byte ${at}`).toBeNull();
    }
    expect(aesGcmOpen(key, h('cafebabefacedbaddecaf889'), sealed, aad)).toBeNull();
    expect(aesGcmOpen(zeroKey, nonce, sealed, aad)).toBeNull();
    expect(aesGcmOpen(key, nonce, sealed, utf8('headeR'))).toBeNull();
    expect(aesGcmOpen(key, nonce, sealed, none)).toBeNull();
    expect(aesGcmOpen(key, nonce, sealed.subarray(0, sealed.length - 1), aad)).toBeNull();
    expect(aesGcmOpen(key, nonce, sealed.subarray(0, 15), aad)).toBeNull();
    expect(aesGcmOpen(key, nonce, none, aad)).toBeNull();
  });

  it('refuses keys and nonces of the wrong length', () => {
    expect(() => aesGcmSeal(new Uint8Array(16), nonce, plaintext, none)).toThrow(CryptoError);
    expect(() => aesGcmSeal(key, new Uint8Array(8), plaintext, none)).toThrow(CryptoError);
    expect(() => aesGcmOpen(key, new Uint8Array(16), plaintext, none)).toThrow(CryptoError);
  });
});

describe('helpers', () => {
  it('constantTimeEqual compares contents and lengths', () => {
    expect(constantTimeEqual(h('0102'), h('0102'))).toBe(true);
    expect(constantTimeEqual(h('0102'), h('0103'))).toBe(false);
    expect(constantTimeEqual(h('0102'), h('010203'))).toBe(false);
    expect(constantTimeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });

  it('systemRandom gives the length asked for and different bytes each time', () => {
    expect(systemRandom(32)).toHaveLength(32);
    expect(toHex(systemRandom(32))).not.toBe(toHex(systemRandom(32)));
  });

  it('errors never quote key bytes', () => {
    const secret = new Uint8Array(33).fill(0xab);
    try {
      ed25519PrivateKey(secret);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('abab');
    }
  });
});
