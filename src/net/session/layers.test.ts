import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));

/** What production code of the session layer may import (relative to this folder). */
const ALLOWED = [/^\.\/[a-z]+\.js$/, /^\.\.\/\.\.\/engine\/contracts\/[a-z]+\.js$/, /^\.\.\/transport\/(bytes|connection)\.js$/, /^\.\.\/identity\/names\.js$/, /^\.\.\/crypto\/primitives\.js$/];

describe('the session layer keeps to itself', () => {
  const production = readdirSync(HERE).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'testkit.ts');

  it('imports only the clock contract, bytes, the connection type, name cleaning and SHA-256', () => {
    expect(production.length).toBeGreaterThan(8);
    for (const file of production) {
      const source = readFileSync(join(HERE, file), 'utf8');
      for (const match of source.matchAll(/from '([^']+)'/g)) {
        const target = match[1]!;
        expect(ALLOWED.some((rule) => rule.test(target)), `${file} imports ${target}`).toBe(true);
      }
      // The connection is a type here: the layer never opens a socket.
      for (const match of source.matchAll(/import (type )?\{[^}]*\} from '\.\.\/transport\/connection\.js'/g)) expect(match[1], `${file} imports the connection as a value`).toBe('type ');
    }
  });

  it('has no file access, no process, no socket, no wall clock and no randomness of its own', () => {
    for (const file of production) {
      const source = readFileSync(join(HERE, file), 'utf8');
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const banned of [/from 'node:/, /\brequire\(/, /\bDate\.now\b/, /\bnew Date\b/, /\bMath\.random\b/, /\bsetTimeout\b/, /\bsetInterval\b/, /\bprocess\./, /\bchild_process\b/, /\beval\(/, /\bnew Function\b/, /\bimport\(/]) expect(banned.test(code), `${file} uses ${String(banned)}`).toBe(false);
    }
  });
});
