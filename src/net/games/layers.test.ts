import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));

/** What production code of the network seat may import (relative to this folder). */
const ALLOWED = [/^\.\/[a-z-]+\.js$/, /^\.\.\/\.\.\/engine\/contracts\/index\.js$/, /^\.\.\/session\/index\.js$/];

describe('the network seat keeps to the game contract and the session layer', () => {
  const production = readdirSync(HERE).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'testkit.ts');

  it('imports only engine contracts and the session layer: no provider, no process, no hub', () => {
    expect(production.length).toBeGreaterThanOrEqual(3);
    for (const file of production) {
      const source = readFileSync(join(HERE, file), 'utf8');
      for (const match of source.matchAll(/from '([^']+)'/g)) expect(ALLOWED.some((rule) => rule.test(match[1]!)), `${file} imports ${match[1]}`).toBe(true);
    }
  });

  it('has no file access, no clock, no randomness and nothing that could start a model', () => {
    for (const file of production) {
      const code = readFileSync(join(HERE, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const banned of [/from 'node:/, /\brequire\(/, /\bDate\.now\b/, /\bnew Date\b/, /\bMath\.random\b/, /\bsetTimeout\b/, /\bprocess\./, /\bchild_process\b/, /\bimport\(/, /provider/i, /claude|codex/i]) {
        expect(banned.test(code), `${file} uses ${String(banned)}`).toBe(false);
      }
    }
  });
});
