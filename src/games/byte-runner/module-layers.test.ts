// The engine-game layer rule (src/engine/layers.test.ts checks it for catalog entries) applied to the
// Byte Runner port before the catalog lists it: from engine.ts and meta.ts, the game module reaches
// only src/engine/contracts, src/engine/util and its own directory, never the legacy Ink files and
// never the legacy flow (scene.ts, render.ts, reach.ts), which keep the old game running.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE = join(SRC, 'engine');

function relativeImports(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specs = [...text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)].map((m) => m[1]!);
  return specs.map((s) => {
    const ts = resolve(dirname(file), s).replace(/\.js$/, '.ts');
    return existsSync(ts) ? ts : ts.replace(/\.ts$/, '.tsx');
  });
}

describe('byte-runner stays inside its layer', () => {
  for (const id of ['byte-runner']) {
    it(`${id} reaches only contracts, util and its own files`, () => {
      const gameDir = join(SRC, 'games', id);
      const seen = new Set<string>();
      const queue = [join(gameDir, 'engine.ts'), join(gameDir, 'meta.ts')];
      const problems: string[] = [];
      while (queue.length > 0) {
        const file = queue.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        for (const target of relativeImports(file)) {
          const rel = relative(ENGINE, target);
          if (rel.startsWith('contracts') || rel.startsWith('util')) continue;
          if (!relative(gameDir, target).startsWith('..')) {
            // Never the legacy Ink files (they would pull React into the engine graph).
            if (target.endsWith('.tsx')) problems.push(`${relative(SRC, file)} → ${relative(SRC, target)} (Ink)`);
            queue.push(target);
            continue;
          }
          problems.push(`${relative(SRC, file)} → ${relative(SRC, target)}`);
        }
      }
      expect(problems).toEqual([]);
      expect(seen.size).toBeGreaterThan(5);
      for (const f of seen) expect(relative(gameDir, f), 'legacy flow').not.toMatch(/^(scene|render|index|reach)\.tsx?$/);
    });
  }
});
