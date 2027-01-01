/**
 * The identity file in a temporary Sudocade home: created 0600, the same key after a restart, set aside
 * with a message when it cannot be used, never a crash. Nothing here touches the real home.
 *
 * Skipped on Windows: file modes and symbolic links (the POSIX-only cases are marked).
 */

import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { sudocadePaths, redact, redactText, TEMP_FILE_PATTERN, type SudocadePaths } from '../../hub/contracts/home.js';
import { toHex, utf8 } from '../crypto/bytes.js';
import { ed25519Verify } from '../crypto/primitives.js';
import { seededRandom } from '../crypto/testing.js';
import { createExclusive, fileStamp, setAsideFile } from './files.js';
import { fingerprintOf } from './fingerprint.js';
import { createEphemeralIdentity, IDENTITY_FILE_NAME, identityFilePath, loadOrCreateIdentity, type IdentityFile } from './identity.js';

const posix = process.platform !== 'win32';
const dirs: string[] = [];

async function tempPaths(): Promise<SudocadePaths> {
  const dir = await mkdtemp(join(tmpdir(), 'ducky-identity-'));
  dirs.push(dir);
  return sudocadePaths({ env: { SUDOCADE_HOME: dir }, platform: process.platform, homedir: dir });
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const NOW = Date.UTC(2026, 11, 20, 16, 1, 2);

describe('loadOrCreateIdentity', () => {
  it('makes an identity on first use, in the home, private', async () => {
    const paths = await tempPaths();
    const load = await loadOrCreateIdentity({ paths, now: () => NOW });
    expect(load.ok).toBe(true);
    if (!load.ok) return;
    expect(load.created).toBe(true);
    expect(load.message).toBeUndefined();
    expect(load.warnings).toEqual([]);
    expect(load.path).toBe(join(paths.identity, IDENTITY_FILE_NAME));
    expect(load.path).toBe(identityFilePath(paths));
    expect(load.path.startsWith(paths.home)).toBe(true);
    expect(load.identity.publicKey).toHaveLength(32);
    expect(load.identity.fingerprint).toBe(fingerprintOf(load.identity.publicKey));
    expect(load.identity.createdAt).toBe(NOW);

    const file = JSON.parse(await readFile(load.path, 'utf8')) as IdentityFile;
    expect(file).toMatchObject({ v: 1, kind: 'ducky-identity', algorithm: 'ed25519', publicKey: toHex(load.identity.publicKey), createdAt: NOW });
    expect(file.privateKey).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(file).sort()).toEqual(['algorithm', 'createdAt', 'kind', 'privateKey', 'publicKey', 'v']);
    // No temp file is left beside it.
    expect((await readdir(paths.identity)).filter((n) => TEMP_FILE_PATTERN.test(n))).toEqual([]);
    expect(await readdir(paths.identity)).toEqual([IDENTITY_FILE_NAME]);
  });

  it.skipIf(!posix)('the file is 0600 and its directory 0700, whatever the umask', async () => {
    const paths = await tempPaths();
    const before = process.umask(0o022);
    try {
      const load = await loadOrCreateIdentity({ paths });
      expect(load.ok).toBe(true);
      if (!load.ok) return;
      expect((await stat(load.path)).mode & 0o777).toBe(0o600);
      expect((await stat(paths.identity)).mode & 0o777).toBe(0o700);
    } finally {
      process.umask(before);
    }
  });

  it('survives a restart: the same key, and it still signs', async () => {
    const paths = await tempPaths();
    const first = await loadOrCreateIdentity({ paths, now: () => NOW });
    const again = await loadOrCreateIdentity({ paths, now: () => NOW + 86_400_000 });
    expect(first.ok && again.ok).toBe(true);
    if (!first.ok || !again.ok) return;
    expect(again.created).toBe(false);
    expect(toHex(again.identity.publicKey)).toBe(toHex(first.identity.publicKey));
    expect(again.identity.fingerprint).toBe(first.identity.fingerprint);
    expect(again.identity.createdAt).toBe(NOW);
    // What the first run signed verifies under the key the second run loaded, and the other way.
    const message = utf8('same duck');
    expect(ed25519Verify(again.identity.publicKey, message, first.identity.sign(message))).toBe(true);
    expect(ed25519Verify(first.identity.publicKey, message, again.identity.sign(message))).toBe(true);
    expect(toHex(first.identity.sign(message))).toBe(toHex(again.identity.sign(message)));
  });

  it('two installs get different identities', async () => {
    const a = await loadOrCreateIdentity({ paths: await tempPaths() });
    const b = await loadOrCreateIdentity({ paths: await tempPaths() });
    expect(a.ok && b.ok && toHex(a.identity.publicKey) !== toHex(b.identity.publicKey)).toBe(true);
  });

  const corruptCases: readonly (readonly [string, string | Uint8Array, RegExp])[] = [
    ['an empty file', '', /not valid JSON/],
    ['a cut-off file', '{"v":1,"kind":"ducky-identity","algorithm":"ed25519","publicKey":"ab', /not valid JSON/],
    ['binary junk', Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 0xff), /not valid JSON/],
    ['another JSON value', '[1,2,3]\n', /does not hold an identity/],
    ['no version', '{"kind":"ducky-identity"}', /has no version/],
    ['another kind of file', '{"v":1,"kind":"something-else","algorithm":"ed25519"}', /does not hold an identity/],
    ['a short key', `{"v":1,"kind":"ducky-identity","algorithm":"ed25519","publicKey":"${'ab'.repeat(32)}","privateKey":"abcd","createdAt":1}`, /its key is damaged/],
    ['a key that is not hex', `{"v":1,"kind":"ducky-identity","algorithm":"ed25519","publicKey":"${'ab'.repeat(32)}","privateKey":"${'zz'.repeat(32)}","createdAt":1}`, /its key is damaged/],
    ['a bad date', `{"v":1,"kind":"ducky-identity","algorithm":"ed25519","publicKey":"${'ab'.repeat(32)}","privateKey":"${'cd'.repeat(32)}","createdAt":"yesterday"}`, /its date is damaged/],
    ['keys that do not belong together', `{"v":1,"kind":"ducky-identity","algorithm":"ed25519","publicKey":"${'ab'.repeat(32)}","privateKey":"${'cd'.repeat(32)}","createdAt":1}`, /do not belong together/],
    ['a huge file', 'x'.repeat(64 * 1024), /too large/],
  ];

  for (const [name, content, reason] of corruptCases) {
    it(`a corrupt file is set aside with a message, not a crash: ${name}`, async () => {
      const paths = await tempPaths();
      await mkdir(paths.identity, { recursive: true, mode: 0o700 });
      const path = identityFilePath(paths);
      await writeFile(path, content, { mode: 0o600 });

      const load = await loadOrCreateIdentity({ paths, now: () => NOW });
      expect(load.ok).toBe(true);
      if (!load.ok) return;
      expect(load.created).toBe(true);
      expect(load.setAside?.reason).toMatch(reason);
      const kept = join(paths.identity, `${IDENTITY_FILE_NAME}.corrupt-20261220T160102Z`);
      expect(load.setAside?.path).toBe(kept);
      // The old bytes are still there for a person to look at.
      expect(Buffer.from(await readFile(kept)).equals(Buffer.from(content))).toBe(true);
      if (posix) expect((await stat(kept)).mode & 0o777).toBe(0o600);
      expect(load.message).toBe(
        `The network identity file could not be used (${load.setAside!.reason}), so Sudocade made a new identity. Friends have to pair with this computer again. The old file was kept as ${kept}.`,
      );
      // The new identity is a working one and is what the next start loads.
      const next = await loadOrCreateIdentity({ paths, now: () => NOW + 1 });
      expect(next.ok && !next.created && next.message === undefined && toHex(next.identity.publicKey)).toBe(toHex(load.identity.publicKey));
      expect((await readdir(paths.identity)).sort()).toEqual([IDENTITY_FILE_NAME, `${IDENTITY_FILE_NAME}.corrupt-20261220T160102Z`]);
    });
  }

  it('a directory where the file should be is set aside too', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.identity, IDENTITY_FILE_NAME), { recursive: true });
    const load = await loadOrCreateIdentity({ paths, now: () => NOW });
    expect(load.ok && load.created && load.setAside?.reason).toBe('it is not a regular file');
    expect((await stat(identityFilePath(paths))).isFile()).toBe(true);
  });

  it.skipIf(!posix)('a symbolic link is never followed: it is set aside as a link', async () => {
    const paths = await tempPaths();
    await mkdir(paths.identity, { recursive: true, mode: 0o700 });
    // Somewhere else, a valid identity file an attacker would like us to adopt.
    const elsewhere = await tempPaths();
    const planted = await loadOrCreateIdentity({ paths: elsewhere });
    if (!planted.ok) throw new Error('setup failed');
    await symlink(planted.path, identityFilePath(paths));

    const load = await loadOrCreateIdentity({ paths, now: () => NOW });
    expect(load.ok && load.created).toBe(true);
    if (!load.ok) return;
    expect(load.setAside?.reason).toBe('it is not a regular file');
    expect(toHex(load.identity.publicKey)).not.toBe(toHex(planted.identity.publicKey));
    // The target was not touched.
    expect((await stat(planted.path)).isFile()).toBe(true);
  });

  it('a second corrupt file on the same second gets its own name', async () => {
    const paths = await tempPaths();
    await mkdir(paths.identity, { recursive: true, mode: 0o700 });
    const path = identityFilePath(paths);
    await writeFile(path, 'junk one');
    const first = await loadOrCreateIdentity({ paths, now: () => NOW });
    await writeFile(path, 'junk two');
    const second = await loadOrCreateIdentity({ paths, now: () => NOW });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.setAside?.path).toBe(`${first.setAside!.path}-2`);
    expect(await readFile(first.setAside!.path, 'utf8')).toBe('junk one');
    expect(await readFile(second.setAside!.path, 'utf8')).toBe('junk two');
  });

  it('a file from a newer Sudocade is left untouched and LAN stays off', async () => {
    const paths = await tempPaths();
    await mkdir(paths.identity, { recursive: true, mode: 0o700 });
    const path = identityFilePath(paths);
    const newer = '{"v":2,"kind":"ducky-identity","algorithm":"ml-dsa","key":"…"}\n';
    await writeFile(path, newer, { mode: 0o600 });
    const load = await loadOrCreateIdentity({ paths });
    expect(load).toMatchObject({ ok: false, reason: 'newer-version' });
    expect(!load.ok && load.message).toBe(
      'The network identity file was written by a newer Sudocade (version 2 of the file; this build reads version 1). It was left untouched. Update Sudocade to play with friends.',
    );
    expect(await readFile(path, 'utf8')).toBe(newer);
    expect(await readdir(paths.identity)).toEqual([IDENTITY_FILE_NAME]);
  });

  it.skipIf(!posix)('a file other users could read is made private again, with a warning', async () => {
    const paths = await tempPaths();
    const first = await loadOrCreateIdentity({ paths });
    if (!first.ok) throw new Error('setup failed');
    await chmod(first.path, 0o644);
    const load = await loadOrCreateIdentity({ paths });
    expect(load.ok && !load.created).toBe(true);
    if (!load.ok) return;
    expect(load.warnings).toEqual([`The network identity file ${first.path} could be read by other users of this computer (mode 644). It is private again now.`]);
    expect((await stat(first.path)).mode & 0o777).toBe(0o600);
    expect(toHex(load.identity.publicKey)).toBe(toHex(first.identity.publicKey));
  });

  it.skipIf(!posix)('an identity directory that is not private and not ours to fix means no identity, said plainly', async () => {
    const paths = await tempPaths();
    // A file where the directory should be.
    await writeFile(paths.identity, 'not a directory');
    const load = await loadOrCreateIdentity({ paths });
    expect(load).toMatchObject({ ok: false, reason: 'unusable-directory' });
    expect(!load.ok && load.message).toContain('is not a directory');
  });

  it('two starts at the same moment end up with one identity', async () => {
    const paths = await tempPaths();
    const loads = await Promise.all(Array.from({ length: 8 }, () => loadOrCreateIdentity({ paths })));
    const keys = new Set(loads.map((l) => (l.ok ? toHex(l.identity.publicKey) : 'failed')));
    expect(keys.size).toBe(1);
    expect(keys.has('failed')).toBe(false);
    expect(loads.filter((l) => l.ok && l.created)).toHaveLength(1);
    const file = JSON.parse(await readFile(identityFilePath(paths), 'utf8')) as IdentityFile;
    expect(keys.has(file.publicKey)).toBe(true);
    expect(await readdir(paths.identity)).toEqual([IDENTITY_FILE_NAME]);
  });
});

describe('the private key never shows', () => {
  it('an Identity prints its public key and fingerprint only', async () => {
    const paths = await tempPaths();
    const load = await loadOrCreateIdentity({ paths, random: seededRandom('printed identity') });
    if (!load.ok) throw new Error('setup failed');
    const seed = seededRandom('printed identity')(32);
    const file = JSON.parse(await readFile(load.path, 'utf8')) as IdentityFile;
    // The test knows the seed: the file holds it, the object must not.
    expect(file.privateKey).toBe(toHex(seed));
    const shown = [inspect(load, { depth: 10, showHidden: true }), JSON.stringify(load), String(load.identity), inspect(load.identity.sign, { showHidden: true })].join('\n');
    for (const shape of [toHex(seed), Buffer.from(seed).toString('base64'), Buffer.from(seed).toString('base64url'), Array.from(seed).join(', '), Array.from(seed).join(',')]) {
      expect(shown.includes(shape), shape.slice(0, 12)).toBe(false);
    }
    expect(Object.keys(load.identity).sort()).toEqual(['createdAt', 'fingerprint', 'publicKey', 'sign']);
  });

  it('the log redaction covers the shape of the key material: the file content, quoted anywhere, loses the key', async () => {
    const paths = await tempPaths();
    const load = await loadOrCreateIdentity({ paths });
    if (!load.ok) throw new Error('setup failed');
    const text = await readFile(load.path, 'utf8');
    const file = JSON.parse(text) as IdentityFile;
    // As a structured value: the key name is masked.
    expect(redact(file)).toMatchObject({ privateKey: '[redacted]' });
    expect(JSON.stringify(redact({ error: 'bad identity', file }))).not.toContain(file.privateKey);
    // As free text (an error message that quoted the file): the 64-digit run is masked.
    for (const line of [text, `could not parse ${text}`, `privateKey=${file.privateKey}`, `seed ${file.privateKey.toUpperCase()} leaked`, `"${file.privateKey}"`]) {
      const safe = redactText(line);
      expect(safe.toLowerCase()).not.toContain(file.privateKey);
      expect(safe).toMatch(/\[token\]|\[redacted\]/);
    }
    expect(JSON.stringify(redact(text))).not.toContain(file.privateKey);
  });
});

describe('helpers', () => {
  it('fileStamp is a compact UTC time', () => {
    expect(fileStamp(NOW)).toBe('20261220T160102Z');
    expect(fileStamp(Number.NaN)).toBe('19700101T000000Z');
  });

  it('setAsideFile reports a file it cannot move', async () => {
    const paths = await tempPaths();
    expect(await setAsideFile(join(paths.home, 'missing.json'), NOW)).toBeNull();
  });

  it('createExclusive never replaces a file', async () => {
    const paths = await tempPaths();
    const path = join(paths.home, 'once.json');
    expect(await createExclusive(path, 'first')).toBe('created');
    expect(await createExclusive(path, 'second')).toBe('exists');
    expect(await readFile(path, 'utf8')).toBe('first');
    if (posix) expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await readdir(paths.home)).filter((n) => TEMP_FILE_PATTERN.test(n))).toEqual([]);
  });

  it('createEphemeralIdentity makes a signing identity with no file', () => {
    const identity = createEphemeralIdentity(seededRandom('ephemeral'));
    const again = createEphemeralIdentity(seededRandom('ephemeral'));
    expect(toHex(identity.publicKey)).toBe(toHex(again.publicKey));
    expect(ed25519Verify(identity.publicKey, utf8('hi'), identity.sign(utf8('hi')))).toBe(true);
    expect(toHex(createEphemeralIdentity().publicKey)).not.toBe(toHex(identity.publicKey));
  });
});
