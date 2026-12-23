/**
 * The hub's import rules (docs/architecture/hub.md, "Import rules"), checked on the source like the
 * engine's own layers.test.ts. Directories that do not exist yet are skipped, so the rules hold from
 * the first file a builder adds.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '..', '..');

interface Rule {
  /** Source directories (relative to src) the rule applies to. */
  readonly dirs: readonly string[];
  /** Relative-import targets allowed (path prefixes relative to src; a trailing '/' means a directory). */
  readonly allow: readonly string[];
  /** Bare specifiers allowed (exact package names or 'node:'). */
  readonly packages: readonly string[];
}

/** Engine entry points usable from outside the engine (engine.md: the public API and the contracts). */
const ENGINE_PUBLIC = ['engine/index.ts', 'engine/contracts/', ...['util', 'input', 'render', 'loop', 'term', 'game', 'app', 'testing'].map((l) => `engine/${l}/index.ts`)];

const RULES: Readonly<Record<string, Rule>> = {
  contracts: { dirs: ['hub/contracts'], allow: ['hub/contracts/', 'engine/contracts/'], packages: [] },
  tui: { dirs: ['tui'], allow: ['tui/', 'hub/contracts/', ...ENGINE_PUBLIC], packages: ['react', 'react-reconciler', 'react-reconciler/constants', 'yoga-layout', 'yoga-layout/load', 'scheduler'] },
  shell: { dirs: ['hub/app'], allow: ['hub/app/', 'tui/index.ts', 'tui/pixel/index.ts', 'hub/contracts/', 'games/catalog.ts', ...ENGINE_PUBLIC], packages: ['react'] },
  services: {
    dirs: ['hub/ipc', 'hub/home', 'hub/windows', 'hub/sessions'],
    allow: ['hub/ipc/', 'hub/home/', 'hub/windows/', 'hub/sessions/', 'hub/contracts/', ...ENGINE_PUBLIC],
    packages: ['node:'],
  },
  // LAN play: the service the shell draws (src/hub/net) reaches the network layers and the hub's
  // contracts and home paths, never the shell or the TUI (the section reads a LanService snapshot).
  lan: {
    dirs: ['hub/net'],
    // Game folders import only engine contracts: LAN play reads any game's module and net spec, so a new LAN game needs no entry here.
    allow: ['hub/net/', 'hub/home/', 'hub/contracts/', 'net/', 'games/', ...ENGINE_PUBLIC],
    packages: ['node:'],
  },
};

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) out.push(path);
  }
  return out;
}

/**
 * Every import specifier of a file (static, dynamic, re-exports, type-only), comments removed. A method
 * called `import` is not one (`ObjC.import('AppKit')` inside an osascript script).
 */
function specifiers(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const patterns = [/^\s*(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]/gm, /(?<!\.)\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /^\s*import\s*['"]([^'"]+)['"]/gm];
  return patterns.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!));
}

function resolveRelative(file: string, spec: string): string {
  const abs = resolve(dirname(file), spec);
  const ts = abs.replace(/\.js$/, '.ts');
  if (existsSync(ts)) return ts;
  if (existsSync(ts.replace(/\.ts$/, '.tsx'))) return ts.replace(/\.ts$/, '.tsx');
  if (existsSync(join(abs, 'index.ts'))) return join(abs, 'index.ts');
  return ts;
}

function allowed(target: string, allow: readonly string[]): boolean {
  const rel = relative(SRC, target).split(sep).join('/');
  return allow.some((a) => (a.endsWith('/') ? rel.startsWith(a) : rel === a));
}

describe('hub import rules', () => {
  for (const [name, rule] of Object.entries(RULES)) {
    it(`${name} (${rule.dirs.join(', ')}) imports only what hub.md allows`, () => {
      const problems: string[] = [];
      for (const dir of rule.dirs) {
        for (const file of sourceFiles(join(SRC, dir))) {
          // Test doubles beside a builder's code may reach further.
          if (/[\\/](testing|fixtures)[\\/]/.test(file) || /testkit\.tsx?$/.test(file)) continue;
          for (const spec of specifiers(file)) {
            const where = relative(SRC, file);
            if (spec.startsWith('.')) {
              const target = resolveRelative(file, spec);
              if (!allowed(target, rule.allow)) problems.push(`${where} → ${relative(SRC, target)}`);
            } else if (!rule.packages.some((p) => (p.endsWith(':') ? spec.startsWith(p) : spec === p))) {
              problems.push(`${where} → package "${spec}"`);
            }
          }
        }
      }
      expect(problems).toEqual([]);
    });
  }

  it('contracts stay free of I/O (no node: imports, no process or require)', () => {
    const problems: string[] = [];
    for (const file of sourceFiles(join(SRC, 'hub', 'contracts'))) {
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/^\s*\*.*$/gm, '');
      if (/\bprocess\.|\brequire\(|\bDate\.now\(|\bMath\.random\(/.test(text)) problems.push(relative(SRC, file));
    }
    expect(problems).toEqual([]);
  });
});
