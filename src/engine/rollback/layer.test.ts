/**
 * The import rule of the module header (index.ts): rollback/ imports `contracts/` and `util/` only;
 * the game host sits above it and plugs a rollback match in structurally (game/session.ts
 * `NetMatchHooks`). src/engine/layers.test.ts does not know this layer yet, so the rule is checked
 * here, on every source file of the directory including its test doubles under testing/.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROLLBACK = import.meta.dirname;
const ENGINE = resolve(ROLLBACK, '..');
/** Engine directories rollback/ may import besides itself. */
const ALLOWED = ['contracts', 'util'];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/**
 * Every import of `text` (a file at `file`) that leaves rollback/ for anything but the allowed
 * engine directories: relative paths outside them, and any bare package (rollback/ needs no
 * dependency, and `node:` modules would tie it to one runtime).
 */
function strayImports(file: string, text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specs = [...code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  const problems: string[] = [];
  for (const spec of specs) {
    if (!spec.startsWith('.')) {
      problems.push(`${spec} (a package)`);
      continue;
    }
    const target = relative(ENGINE, resolve(dirname(file), spec));
    const top = target.split(/[\\/]/)[0]!;
    if (target.startsWith('..')) problems.push(`${spec} (outside the engine)`);
    else if (top !== 'rollback' && !ALLOWED.includes(top)) problems.push(`${spec} (${top}/)`);
  }
  return problems;
}

describe('rollback/ imports', () => {
  it('reach only contracts/, util/ and rollback/ itself', () => {
    const files = sourceFiles(ROLLBACK);
    expect(files.length).toBeGreaterThan(8);
    const problems = files.flatMap((file) => strayImports(file, readFileSync(file, 'utf8')).map((p) => `${relative(ENGINE, file)} → ${p}`));
    expect(problems).toEqual([]);
  });

  it('the check itself flags the host, other layers and packages', () => {
    const file = join(ROLLBACK, 'session.ts');
    expect(strayImports(file, "import type { Match } from '../game/match.js';")).toEqual(['../game/match.js (game/)']);
    expect(strayImports(file, "import { createFixedStepLoop } from '../loop/index.js';")).toEqual(['../loop/index.js (loop/)']);
    expect(strayImports(file, "const m = await import('../../hub/app.js');")).toEqual(['../../hub/app.js (outside the engine)']);
    expect(strayImports(file, "import { createSocket } from 'node:dgram';")).toEqual(['node:dgram (a package)']);
    expect(strayImports(join(ROLLBACK, 'testing', 'x.ts'), "import { session } from '../session.js';\nimport { hash32 } from '../../contracts/index.js';")).toEqual([]);
    // Comments do not count.
    expect(strayImports(file, "// import { x } from '../game/session.js';\n/* from '../term/index.js' */")).toEqual([]);
  });
});
