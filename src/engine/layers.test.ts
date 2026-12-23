/**
 * The import rules of docs/architecture/engine.md §2, checked on the source: each layer may import
 * only the layers below it, and an engine game's module graph reaches nothing but contracts, util and
 * its own files. Review enforced these until now; a test catches a stray import the day it lands.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENGINE_GAMES } from '../games/catalog.js';

const ENGINE = import.meta.dirname;
const SRC = resolve(ENGINE, '..');

/** What each engine layer may import besides itself (engine.md §2). */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  contracts: [],
  util: ['contracts'],
  fixed: ['contracts'],
  rollback: ['contracts', 'util'],
  input: ['contracts', 'util'],
  render: ['contracts', 'util'],
  loop: ['contracts', 'util'],
  term: ['contracts', 'util', 'input'],
  game: ['contracts', 'util', 'loop'],
  app: ['contracts', 'util', 'input', 'render', 'loop', 'term', 'game', 'rollback'],
  testing: ['contracts', 'util', 'input', 'render', 'loop', 'term', 'game', 'fixed', 'rollback'],
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** Relative module specifiers of `file` (comments ignored), resolved to absolute .ts/.tsx paths. */
function relativeImports(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specs = [...text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)].map((m) => m[1]!);
  return specs.map((s) => {
    const ts = resolve(dirname(file), s).replace(/\.js$/, '.ts');
    return existsSync(ts) ? ts : ts.replace(/\.ts$/, '.tsx');
  });
}

/** The engine layer a path is in, or undefined outside src/engine/<layer>/. */
function layerOf(path: string): string | undefined {
  const rel = relative(ENGINE, path);
  if (rel.startsWith('..')) return undefined;
  const top = rel.split(/[\\/]/)[0]!;
  return top in ALLOWED ? top : undefined;
}

describe('engine layer imports', () => {
  for (const [layer, allowed] of Object.entries(ALLOWED)) {
    it(`${layer}/ imports only ${allowed.length === 0 ? 'itself' : allowed.join(', ')}`, () => {
      const problems: string[] = [];
      for (const file of sourceFiles(join(ENGINE, layer))) {
        // Test doubles beside a layer may reach further (fakes are built from real parts).
        if (/[\\/]testing[\\/]/.test(relative(join(ENGINE, layer), file)) || file.endsWith('testkit.ts')) continue;
        for (const target of relativeImports(file)) {
          const to = layerOf(target);
          if (to === undefined) {
            problems.push(`${relative(SRC, file)} → ${relative(SRC, target)} (outside the engine layers)`);
          } else if (to !== layer && !allowed.includes(to)) {
            problems.push(`${relative(SRC, file)} → ${to}/`);
          }
        }
      }
      expect(problems).toEqual([]);
    });
  }
});

describe('engine game modules', () => {
  for (const entry of ENGINE_GAMES) {
    it(`${entry.meta.id} reaches only contracts, util, fixed and its own files`, () => {
      const gameDir = join(SRC, 'games', entry.meta.id);
      const seen = new Set<string>();
      const queue = [join(gameDir, 'engine.ts'), join(gameDir, 'meta.ts')];
      const problems: string[] = [];
      while (queue.length > 0) {
        const file = queue.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        for (const target of relativeImports(file)) {
          const layer = layerOf(target);
          if (layer === 'contracts' || layer === 'util' || layer === 'fixed') continue;
          if (!relative(gameDir, target).startsWith('..')) {
            queue.push(target);
            continue;
          }
          problems.push(`${relative(SRC, file)} → ${relative(SRC, target)}`);
        }
      }
      expect(problems).toEqual([]);
      expect(seen.size).toBeGreaterThan(2);
    });
  }
});
