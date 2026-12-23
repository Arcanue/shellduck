/**
 * Import rules of the security layers, checked on the source:
 *
 * ```
 * src/net/crypto    node:crypto only. Knows nothing of files, sockets, the hub or the transport.
 * src/net/identity  crypto + the hub's home helpers and contracts + node:fs.
 * src/net/pairing   crypto + identity.
 * ```
 *
 * No dependency from npm, no socket, no child process, no timer: the state machines are bytes in,
 * bytes out, on the caller's clock. Tests may also use the hub's and the engine's contracts, and
 * one test (pairing/link.test.ts) runs the layers through the real transport.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '..', '..');

interface Rule {
  /** Relative-import targets allowed: path prefixes relative to src. */
  readonly allow: readonly string[];
  /** Bare specifiers allowed, exactly. */
  readonly packages: readonly string[];
}

const SOURCE_RULES: Readonly<Record<string, Rule>> = {
  'net/crypto': { allow: ['net/crypto/'], packages: ['node:crypto'] },
  'net/identity': { allow: ['net/identity/', 'net/crypto/', 'hub/contracts/home.ts', 'hub/contracts/text.ts', 'hub/contracts/runner.ts', 'hub/home/index.ts'], packages: ['node:crypto', 'node:fs/promises'] },
  'net/pairing': { allow: ['net/pairing/', 'net/identity/', 'net/crypto/'], packages: [] },
};

/** What test files (and crypto/testing.ts) may use on top of their folder's rule. */
const TEST_EXTRA: Rule = { allow: ['net/crypto/', 'net/identity/', 'hub/contracts/', 'hub/home/index.ts', 'engine/contracts/'], packages: ['vitest', 'node:util', 'node:os', 'node:path', 'node:fs', 'node:fs/promises', 'node:crypto'] };
/** The one test that reaches into another unit. */
const TRANSPORT_TEST = 'net/pairing/link.test.ts';

const isTest = (file: string): boolean => /\.test\.ts$/.test(file) || file.endsWith(`${sep}testing.ts`);

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : []));
}

/** Every import specifier of a file (static, dynamic, re-exports, type-only), comments removed. */
function specifiers(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const patterns = [/^\s*(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]/gm, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /\bvi\.mock\(\s*['"]([^'"]+)['"]/g];
  return patterns.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!));
}

const toSrc = (file: string): string => relative(SRC, file).split(sep).join('/');

function violations(folder: string, rule: Rule): string[] {
  const found: string[] = [];
  for (const file of files(join(SRC, folder))) {
    const name = toSrc(file);
    const test = isTest(file);
    const allow = [...rule.allow, ...(test ? TEST_EXTRA.allow : []), ...(name === TRANSPORT_TEST ? ['net/transport/'] : [])];
    const packages = [...rule.packages, ...(test ? TEST_EXTRA.packages : [])];
    for (const spec of specifiers(file)) {
      if (spec.startsWith('.')) {
        const target = toSrc(resolve(dirname(file), spec).replace(/\.js$/, '.ts'));
        if (!allow.some((prefix) => (prefix.endsWith('/') ? target.startsWith(prefix) : target === prefix))) found.push(`${name} imports ${target}`);
      } else if (!packages.includes(spec)) found.push(`${name} imports ${spec}`);
    }
  }
  return found;
}

describe('import rules of src/net/{crypto,identity,pairing}', () => {
  for (const [folder, rule] of Object.entries(SOURCE_RULES)) {
    it(`${folder} imports only what its layer allows`, () => {
      expect(files(join(SRC, folder)).length).toBeGreaterThan(3);
      expect(violations(folder, rule)).toEqual([]);
    });
  }

  it('the rule checker sees imports of every form', () => {
    expect(specifiers(join(SRC, 'net/pairing/leak.test.ts'))).toEqual(expect.arrayContaining(['node:util', 'vitest', '../crypto/primitives.js', './host.js']));
    expect(violations('net/crypto', { allow: [], packages: [] }).length).toBeGreaterThan(10);
  });

  it('the state machines keep no clock, timer or randomness of their own', () => {
    // The clock and the random source are parameters. The two documented defaults are the
    // responder's `now = Date.now()` and the identity and friends files' time stamps.
    const allowedDateNow = new Set(['net/crypto/handshake.ts', 'net/identity/identity.ts', 'net/identity/friends.ts']);
    const found: string[] = [];
    for (const folder of Object.keys(SOURCE_RULES)) {
      for (const file of files(join(SRC, folder))) {
        if (isTest(file)) continue;
        const name = toSrc(file);
        const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        for (const banned of ['Math.random', 'setTimeout', 'setInterval', 'setImmediate', 'performance.now', 'console.', 'process.env']) if (code.includes(banned)) found.push(`${name} uses ${banned}`);
        if (code.includes('Date.now') && !allowedDateNow.has(name)) found.push(`${name} uses Date.now`);
      }
    }
    expect(found).toEqual([]);
  });

  it('random bytes come from one place', () => {
    // `randomBytes` is imported by primitives.ts (the system source behind `RandomSource`) and by
    // identity/files.ts (a temp-file name, not a key). Nothing else draws randomness directly.
    const users = Object.keys(SOURCE_RULES)
      .flatMap((folder) => files(join(SRC, folder)))
      .filter((file) => !isTest(file) && /\brandomBytes\b/.test(readFileSync(file, 'utf8')))
      .map(toSrc)
      .sort();
    expect(users).toEqual(['net/crypto/primitives.ts', 'net/identity/files.ts']);
  });
});
