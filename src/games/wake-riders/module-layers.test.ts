// The engine-game layer rule (src/engine/layers.test.ts checks it for catalog entries) applied to
// Wake Riders before the catalog lists it: from engine.ts and meta.ts the module reaches only
// src/engine/contracts, src/engine/util, src/engine/fixed (the fixed-point maths every real-time
// simulation is built on) and its own directory. The dev entry, the golden replays and the test
// helpers are not part of the module and must stay unreachable from it.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const GAME_DIR = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(GAME_DIR, '..', '..');
const ENGINE = join(SRC, 'engine');
const ALLOWED_LAYERS = ['contracts', 'util', 'fixed'];
/** Files of the folder that are tools around the module, never part of it. */
const OUTSIDE_THE_MODULE = ['dev-play.ts', 'golden.ts', 'testing.ts', 'render-states.ts'];

function imports(file: string): { relative: string[]; bare: string[] } {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specs = [...text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)].map((m) => m[1]!);
  return {
    relative: specs
      .filter((s) => s.startsWith('.'))
      .map((s) => {
        const ts = resolve(dirname(file), s).replace(/\.js$/, '.ts');
        return existsSync(ts) ? ts : ts.replace(/\.ts$/, '.tsx');
      }),
    bare: specs.filter((s) => !s.startsWith('.')),
  };
}

describe('wake riders stays inside its layer', () => {
  it('reaches only contracts, util, fixed and its own files, and no package or Node module', () => {
    const seen = new Set<string>();
    const queue = [join(GAME_DIR, 'engine.ts'), join(GAME_DIR, 'meta.ts')];
    const problems: string[] = [];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const found = imports(file);
      for (const bare of found.bare) problems.push(`${relative(SRC, file)} → ${bare}`);
      for (const target of found.relative) {
        const layer = relative(ENGINE, target);
        if (ALLOWED_LAYERS.some((l) => layer.startsWith(l + sep))) continue;
        if (!relative(GAME_DIR, target).startsWith('..')) {
          if (target.endsWith('.tsx')) problems.push(`${relative(SRC, file)} → ${relative(SRC, target)} (Ink)`);
          queue.push(target);
          continue;
        }
        problems.push(`${relative(SRC, file)} → ${relative(SRC, target)}`);
      }
    }
    expect(problems).toEqual([]);
    expect(seen.size).toBeGreaterThan(10);
    for (const name of OUTSIDE_THE_MODULE) {
      expect(existsSync(join(GAME_DIR, name)), name).toBe(true);
      expect(seen.has(join(GAME_DIR, name)), `${name} is reachable from engine.ts`).toBe(false);
    }
    for (const file of seen) expect(file.endsWith('.test.ts'), file).toBe(false);
  });
});
