/**
 * The import rules of `src/net/transport` and `src/net/sim`, checked on the source.
 *
 * - The transport imports its own files and the engine's contracts, nothing else. Node modules
 *   appear in one file, `udp.ts`. It knows no discovery, no identity, no lobby and no game: those
 *   are built on it.
 * - NetSim imports its own files, the transport's socket interface and the engine's contracts. It
 *   never touches a Node module, so a simulation cannot reach the real network or the real clock.
 * - Neither uses a package from node_modules.
 * - Neither reads the wall clock or draws its own random numbers: time comes from the `Clock` it is
 *   given and randomness from a seeded `Rng`. (One exception, named below: connection ids come from
 *   the system's secure generator unless the caller supplies one, as every test does.)
 *
 * Test files and `testkit.ts` are exempt: test doubles are built from real parts.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const TRANSPORT = import.meta.dirname;
const NET = resolve(TRANSPORT, '..');
const SRC = resolve(NET, '..');
const SIM = join(NET, 'sim');
const CONTRACTS = join(SRC, 'engine', 'contracts');

function productionFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'testkit.ts')
    .map((name) => join(dir, name));
}

/** The source with comments and string contents removed, so words in prose are not mistaken for code. */
function codeOf(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/ .*$/gm, '');
}

/** Every module specifier of `file`. */
function specifiers(file: string): string[] {
  return [...codeOf(file).matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)].map((m) => m[1]!);
}

function resolved(file: string, specifier: string): string {
  return resolve(dirname(file), specifier).replace(/\.js$/, '.ts');
}

const inside = (dir: string, path: string): boolean => !relative(dir, path).startsWith('..');

describe('imports of src/net/transport and src/net/sim', () => {
  it('the folders hold the files this test expects to check', () => {
    expect(productionFiles(TRANSPORT).map((f) => relative(TRANSPORT, f)).sort()).toEqual(
      ['ack.ts', 'bytes.ts', 'channels.ts', 'config.ts', 'connection.ts', 'endpoint.ts', 'handshake.ts', 'index.ts', 'rtt.ts', 'socket.ts', 'udp.ts', 'wire.ts'].sort(),
    );
    expect(productionFiles(SIM).map((f) => relative(SIM, f)).sort()).toEqual(['conditions.ts', 'impair.ts', 'index.ts', 'network.ts', 'shaper.ts']);
  });

  it('the transport imports itself and the engine contracts; Node modules only in udp.ts', () => {
    const problems: string[] = [];
    for (const file of productionFiles(TRANSPORT)) {
      const name = relative(TRANSPORT, file);
      for (const spec of specifiers(file)) {
        if (spec.startsWith('node:')) {
          if (name !== 'udp.ts') problems.push(`${name} imports ${spec}`);
          else if (spec !== 'node:dgram' && spec !== 'node:net') problems.push(`udp.ts imports ${spec}`);
          continue;
        }
        if (!spec.startsWith('.')) {
          problems.push(`${name} imports the package ${spec}`);
          continue;
        }
        const target = resolved(file, spec);
        if (!existsSync(target)) problems.push(`${name} imports ${spec}, which does not exist`);
        else if (target.endsWith('testkit.ts') || target.endsWith('.test.ts')) problems.push(`${name} imports test code ${spec}`);
        else if (!inside(TRANSPORT, target) && !inside(CONTRACTS, target)) problems.push(`${name} → ${relative(SRC, target)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('NetSim imports itself, the socket interface and the engine contracts; no Node module at all', () => {
    const problems: string[] = [];
    const socket = join(TRANSPORT, 'socket.ts');
    for (const file of productionFiles(SIM)) {
      const name = `sim/${relative(SIM, file)}`;
      for (const spec of specifiers(file)) {
        if (!spec.startsWith('.')) {
          problems.push(`${name} imports ${spec}`);
          continue;
        }
        const target = resolved(file, spec);
        if (!existsSync(target)) problems.push(`${name} imports ${spec}, which does not exist`);
        else if (!inside(SIM, target) && !inside(CONTRACTS, target) && target !== socket) problems.push(`${name} → ${relative(SRC, target)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('nothing reads the wall clock, draws its own random numbers, or writes to the console', () => {
    const forbidden: readonly (readonly [RegExp, string])[] = [
      [/\bDate\s*\.\s*now\b|\bnew\s+Date\b/, 'the wall clock'],
      [/\bperformance\s*\.\s*now\b/, 'performance.now'],
      [/\bMath\s*\.\s*random\b/, 'Math.random'],
      [/\bset(?:Timeout|Interval|Immediate)\b/, 'a timer of its own'],
      [/\bconsole\s*\./, 'the console'],
      [/\bprocess\s*\.\s*(?:env|argv|exit|stdout|stderr|hrtime)\b/, 'the process'],
    ];
    const problems: string[] = [];
    for (const file of [...productionFiles(TRANSPORT), ...productionFiles(SIM)]) {
      const code = codeOf(file);
      for (const [pattern, what] of forbidden) if (pattern.test(code)) problems.push(`${relative(NET, file)} uses ${what}`);
    }
    expect(problems).toEqual([]);
    // The one source of randomness outside a seeded Rng: the default connection ids, in one place.
    const users = [...productionFiles(TRANSPORT), ...productionFiles(SIM)].filter((file) => /getRandomValues/.test(codeOf(file)));
    expect(users.map((f) => relative(NET, f))).toEqual([join('transport', 'endpoint.ts')]);
    expect(codeOf(join(TRANSPORT, 'endpoint.ts')).match(/getRandomValues/g)).toHaveLength(1);
  });

  it('bytes from the network are read in one place, behind length checks', () => {
    // Every multi-byte read goes through ByteReader (bytes.ts), which checks the length before each
    // read and never throws. Only the codec (wire.ts) looks at single received bytes, each time
    // behind an explicit comparison of the length. Connections and endpoints never index a datagram.
    const problems: string[] = [];
    for (const file of productionFiles(TRANSPORT)) {
      const name = relative(TRANSPORT, file);
      const code = codeOf(file);
      if (name !== 'bytes.ts' && /\bDataView\b|\.(?:get|set)U?[Ii]nt(?:8|16|32)\b|\breadU?Int|\bwriteU?Int/.test(code)) problems.push(`${name} reads or writes integers without ByteReader or ByteWriter`);
      if (name !== 'bytes.ts' && name !== 'wire.ts' && /\b(?:data|body|datagram|sealed|opened|payload|prefix|packet|message)\s*\[/.test(code)) problems.push(`${name} indexes packet bytes directly`);
    }
    expect(problems).toEqual([]);
    // In the codec, each direct read sits behind a length check that the fuzz and truncation tests exercise.
    const wire = codeOf(join(TRANSPORT, 'wire.ts'));
    expect(wire.match(/\b(?:datagram|body)\[\w+\]/g)).toEqual(['datagram[i]', 'body[0]', 'body[1]', 'body[0]', 'body[0]']);
    expect(wire).toMatch(/if \(datagram\.length < PREFIX_BYTES\) return 'too-short';/);
    expect(wire).toMatch(/body\.length === 1 \? body\[0\]! : undefined/);
  });

  it('the public entry points never reach test code or a manual clock', () => {
    for (const entry of [join(TRANSPORT, 'index.ts'), join(SIM, 'index.ts')]) {
      const seen = new Set<string>();
      const queue = [entry];
      while (queue.length > 0) {
        const file = queue.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        for (const spec of specifiers(file)) if (spec.startsWith('.')) queue.push(resolved(file, spec));
      }
      const reached = [...seen].map((f) => relative(SRC, f));
      expect(reached.filter((f) => f.includes('testkit') || f.includes('.test.') || f.startsWith(join('engine', 'loop')))).toEqual([]);
      // And every production file of the folder is reachable from its entry point: nothing is orphaned.
      const folder = dirname(entry);
      for (const file of productionFiles(folder)) expect(seen.has(file), relative(SRC, file)).toBe(true);
    }
  });
});
