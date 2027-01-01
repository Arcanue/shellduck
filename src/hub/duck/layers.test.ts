/**
 * The import rules of the progression code, checked on the source the way
 * src/hub/contracts/layers.test.ts checks the rest of the hub (hub.md §11). That table has no row for
 * the folders added since, so a stray import there failed no test:
 *
 * | Code            | May import                                                                    |
 * | --------------- | ----------------------------------------------------------------------------- |
 * | `src/hub/duck`  | itself, hub contracts, engine contracts; no packages, no Node built-ins, and  |
 * |                 | no `process`, `Date.now`, `Math.random` or `require`: the rules are pure, and |
 * |                 | the clock comes in from outside                                               |
 * | `src/hub/achievements` | the same as the duck, and the duck (its rules, levels and days)        |
 * | `src/hub/store` | itself, hub contracts, engine contracts, the home's entry point               |
 * |                 | (`src/hub/home/index.ts`), `src/hub/duck`, `src/hub/achievements`,            |
 * |                 | `src/hub/library.ts` (the library's types); Node built-ins                    |
 *
 * So the duck never reaches the shell, the tui, a game, the store or a file, and the store never
 * reaches the shell, the tui, the engine's layers or a game. The checker is tested on a made-up tree
 * too, so a rule that could not fail would show.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '..', '..');

interface Rule {
  /** The source directory (relative to src) the rule applies to. */
  readonly dir: string;
  /** Relative-import targets allowed (path prefixes relative to src; a trailing '/' means a directory). */
  readonly allow: readonly string[];
  /** Bare specifiers allowed (exact package names, or 'node:' for the built-ins). */
  readonly packages: readonly string[];
  /** The code must not read the clock, the environment or randomness itself. */
  readonly pure: boolean;
}

const DUCK_RULE: Rule = { dir: 'hub/duck', allow: ['hub/duck/', 'hub/contracts/', 'engine/contracts/'], packages: [], pure: true };
const ACHIEVEMENTS_RULE: Rule = { dir: 'hub/achievements', allow: ['hub/achievements/', 'hub/duck/', 'hub/contracts/', 'engine/contracts/'], packages: [], pure: true };
const STORE_RULE: Rule = { dir: 'hub/store', allow: ['hub/store/', 'hub/contracts/', 'engine/contracts/', 'hub/home/index.ts', 'hub/duck/', 'hub/achievements/', 'hub/library.ts'], packages: ['node:'], pure: false };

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

/** The source without its comments. */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Every import specifier of a file (static, dynamic, re-exports, type-only). */
function specifiers(text: string): string[] {
  const patterns = [/^\s*(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]/gm, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /^\s*import\s*['"]([^'"]+)['"]/gm];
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

/** What breaks `rule` in the tree under `src`: one line per import or call. */
function problemsOf(rule: Rule, src: string): string[] {
  const rel = (path: string): string => relative(src, path).split(sep).join('/');
  const problems: string[] = [];
  for (const file of sourceFiles(join(src, rule.dir))) {
    // Test doubles beside the code may reach further (as in contracts/layers.test.ts).
    if (/[\\/](testing|fixtures)[\\/]/.test(file)) continue;
    const text = code(file);
    for (const spec of specifiers(text)) {
      if (spec.startsWith('.')) {
        const target = rel(resolveRelative(file, spec));
        if (!rule.allow.some((a) => (a.endsWith('/') ? target.startsWith(a) : target === a))) problems.push(`${rel(file)} → ${target}`);
      } else if (!rule.packages.some((p) => (p.endsWith(':') ? spec.startsWith(p) : spec === p))) {
        problems.push(`${rel(file)} → package "${spec}"`);
      }
    }
    if (rule.pure) {
      for (const [what, re] of [
        ['process', /\bprocess\./],
        ['require()', /\brequire\(/],
        ['Date.now()', /\bDate\.now\(/],
        ['Math.random()', /\bMath\.random\(/],
      ] as const) {
        if (re.test(text)) problems.push(`${rel(file)} uses ${what}`);
      }
    }
  }
  return problems;
}

describe('import rules of the progression code', () => {
  it('src/hub/duck is pure: itself, hub contracts and engine contracts; no packages, no Node, no clock of its own', () => {
    // The rule has something to hold: the folder is there with its files.
    expect(sourceFiles(join(SRC, DUCK_RULE.dir)).length).toBeGreaterThanOrEqual(5);
    expect(problemsOf(DUCK_RULE, SRC)).toEqual([]);
  });

  it('src/hub/achievements is pure: itself, the duck, hub contracts and engine contracts; no game, no file, no clock of its own', () => {
    expect(sourceFiles(join(SRC, ACHIEVEMENTS_RULE.dir)).length).toBeGreaterThanOrEqual(4);
    expect(problemsOf(ACHIEVEMENTS_RULE, SRC)).toEqual([]);
  });

  it('src/hub/store is a service: itself, contracts, the home entry point, the duck and achievements models, library.ts; Node built-ins', () => {
    expect(sourceFiles(join(SRC, STORE_RULE.dir)).length).toBeGreaterThanOrEqual(4);
    expect(problemsOf(STORE_RULE, SRC)).toEqual([]);
  });
});

describe('the checker itself', () => {
  let tmp: string | undefined;
  afterEach(() => {
    if (tmp !== undefined) rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  /** A made-up source tree: path (relative to its src) → text. */
  function tree(files: Readonly<Record<string, string>>): string {
    tmp = mkdtempSync(join(tmpdir(), 'sudocade-layers-'));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(tmp, path)), { recursive: true });
      writeFileSync(join(tmp, path), text);
    }
    return tmp;
  }

  const OTHERS = {
    'hub/contracts/index.ts': 'export const A = 1;\n',
    'engine/contracts/index.ts': 'export const B = 1;\n',
    'engine/render/index.ts': 'export const C = 1;\n',
    'hub/home/index.ts': 'export const D = 1;\n',
    'hub/home/atomic.ts': 'export const E = 1;\n',
    'hub/library.ts': 'export const F = 1;\n',
    'hub/app/duck.ts': 'export const G = 1;\n',
    'tui/index.ts': 'export const H = 1;\n',
    'games/snake/meta.ts': 'export const I = 1;\n',
  };

  it('passes a tree that keeps the rules, comments and tests aside', () => {
    const src = tree({
      ...OTHERS,
      'hub/duck/rules.ts': "import type { A } from '../contracts/index.js';\nimport { B } from '../../engine/contracts/index.js';\n// import fs from 'node:fs';\n/* Date.now() would be wrong here */\nexport const x = [A, B, new Date(0).getTime()];\n",
      'hub/duck/model.ts': "export * from './rules.js';\n",
      // A test may reach anything.
      'hub/duck/rules.test.ts': "import { readFileSync } from 'node:fs';\nimport { G } from '../app/duck.js';\nexport const t = [readFileSync, G, Date.now()];\n",
      'hub/store/versioned.ts': "import { rename } from 'node:fs/promises';\nimport { D } from '../home/index.js';\nimport { x } from '../duck/rules.js';\nimport type { F } from '../library.js';\nexport const y = [rename, D, x, Date.now()] as unknown as F;\n",
    });
    expect(problemsOf(DUCK_RULE, src)).toEqual([]);
    expect(problemsOf(STORE_RULE, src)).toEqual([]);
  });

  it('names every import the duck may not have: the shell, the tui, a game, the store, a file, a package', () => {
    const src = tree({
      ...OTHERS,
      'hub/store/index.ts': 'export const S = 1;\n',
      'hub/duck/bad.ts': [
        "import { G } from '../app/duck.js';",
        "import type { H } from '../../tui/index.js';",
        "export { I } from '../../games/snake/meta.js';",
        "import { S } from '../store/index.js';",
        "import { C } from '../../engine/render/index.js';",
        "import { readFileSync } from 'node:fs';",
        "import { useState } from 'react';",
        "const lazy = () => import('../library.js');",
        "import '../home/index.js';",
        'export const z = [G, S, C, readFileSync, useState, lazy];',
      ].join('\n'),
    });
    expect(problemsOf(DUCK_RULE, src)).toEqual([
      'hub/duck/bad.ts → hub/app/duck.ts',
      'hub/duck/bad.ts → tui/index.ts',
      'hub/duck/bad.ts → games/snake/meta.ts',
      'hub/duck/bad.ts → hub/store/index.ts',
      'hub/duck/bad.ts → engine/render/index.ts',
      'hub/duck/bad.ts → package "node:fs"',
      'hub/duck/bad.ts → package "react"',
      'hub/duck/bad.ts → hub/library.ts',
      'hub/duck/bad.ts → hub/home/index.ts',
    ]);
  });

  it('names a clock, the environment or randomness read inside the duck', () => {
    const src = tree({
      ...OTHERS,
      'hub/duck/clock.ts': 'export const now = (): number => Date.now();\n',
      'hub/duck/dice.ts': 'export const roll = (): number => Math.random();\n',
      'hub/duck/env.ts': "export const home = process.env.HOME;\nexport const fs = require('node:fs');\n",
    });
    expect(problemsOf(DUCK_RULE, src).sort()).toEqual(['hub/duck/clock.ts uses Date.now()', 'hub/duck/dice.ts uses Math.random()', 'hub/duck/env.ts uses process', 'hub/duck/env.ts uses require()']);
  });

  it('names every import the store may not have: the shell, the tui, an engine layer, a game, the inside of the home, a package', () => {
    const src = tree({
      ...OTHERS,
      'hub/store/bad.ts': [
        "import { G } from '../app/duck.js';",
        "import { H } from '../../tui/index.js';",
        "import { C } from '../../engine/render/index.js';",
        "import { I } from '../../games/snake/meta.js';",
        "import { E } from '../home/atomic.js';",
        "import React from 'react';",
        "import { join } from 'node:path';",
        'export const z = [G, H, C, I, E, React, join];',
      ].join('\n'),
    });
    expect(problemsOf(STORE_RULE, src)).toEqual([
      'hub/store/bad.ts → hub/app/duck.ts',
      'hub/store/bad.ts → tui/index.ts',
      'hub/store/bad.ts → engine/render/index.ts',
      'hub/store/bad.ts → games/snake/meta.ts',
      'hub/store/bad.ts → hub/home/atomic.ts',
      'hub/store/bad.ts → package "react"',
    ]);
  });
});
