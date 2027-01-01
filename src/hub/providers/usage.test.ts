// The usage file: counts only, never trusted when read, written atomically and flushed on close.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { NO_USAGE } from '../app/rivals.js';
import { createAtomicWriter } from '../home/index.js';
import { USAGE_MAX_PROVIDERS, openUsageStore, parseUsageFile, usageFilePath } from './usage.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function store(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'sudocade-usage-'));
  dirs.push(dir);
  return { dir, file: usageFilePath(dir, process.platform) };
}
const open = (file: string, log: string[] = [], now = () => 1_790_000_000_000) => openUsageStore({ file, writer: createAtomicWriter(), now, log: (m) => log.push(m), debounceMs: 5 });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('parsing the usage file', () => {
  it('keeps what makes sense and drops the rest', () => {
    const { usage, newer } = parseUsageFile({
      v: 1,
      usage: {
        claude: { matches: 3, moves: 14.9, fallbacks: 1, tokens: 8694, costUsd: 0.0168, lastAt: 1_790_000_000_000, prompt: 'never kept' },
        codex: { matches: -4, moves: 'many', tokens: Number.NaN, costUsd: Number.POSITIVE_INFINITY },
        'Bad Id': { matches: 1 },
        '../x': { matches: 1 },
        list: [1, 2],
        nothing: null,
      },
    });
    expect(newer).toBe(false);
    expect(Object.fromEntries(usage)).toEqual({
      claude: { matches: 3, moves: 14, fallbacks: 1, tokens: 8694, costUsd: 0.0168, lastAt: 1_790_000_000_000 },
      codex: { matches: 0, moves: 0, fallbacks: 0, tokens: 0, costUsd: 0 },
    });
  });

  it.each([undefined, null, 7, 'x', [], { v: 1 }, { v: 1, usage: [] }, { v: 1, usage: 'x' }])('reads %j as no usage', (input) => {
    expect(parseUsageFile(input).usage.size).toBe(0);
  });

  it('caps the number of providers and marks a file from a newer version', () => {
    const many = Object.fromEntries(Array.from({ length: USAGE_MAX_PROVIDERS + 20 }, (_, i) => [`p${i}`, { matches: 1 }]));
    expect(parseUsageFile({ v: 1, usage: many }).usage.size).toBe(USAGE_MAX_PROVIDERS);
    expect(parseUsageFile({ v: 2, usage: { claude: { matches: 1 } } })).toMatchObject({ newer: true });
  });
});

describe('the usage store', () => {
  it('counts, writes after a moment, and reads the same back', async () => {
    const { dir, file } = store();
    const a = await open(file);
    expect(a.get('claude')).toBe(NO_USAGE);
    let changes = 0;
    a.subscribe(() => changes++);
    a.add('claude', { matches: 1 });
    a.add('claude', { moves: 1, tokens: 321, costUsd: 0.0012 });
    a.add('claude', { fallbacks: 1 });
    a.add('codex', { matches: 1, moves: 2, tokens: 900 });
    expect(changes).toBe(4);
    expect(a.get('claude')).toEqual({ matches: 1, moves: 1, fallbacks: 1, tokens: 321, costUsd: 0.0012, lastAt: 1_790_000_000_000 });
    for (let i = 0; i < 50 && !existsSync(file); i++) await sleep(60);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      v: 1,
      usage: { claude: { matches: 1, moves: 1, fallbacks: 1, tokens: 321, costUsd: 0.0012, lastAt: 1_790_000_000_000 }, codex: { matches: 1, moves: 2, fallbacks: 0, tokens: 900, costUsd: 0, lastAt: 1_790_000_000_000 } },
    });
    await a.close();
    const b = await open(file);
    expect(b.get('claude')).toEqual(a.get('claude'));
    expect(b.get('codex').tokens).toBe(900);
    await b.close();
    // Nothing but the file itself is left behind (no temp files).
    expect(readdirSync(dir)).toEqual(['providers.json']);
  });

  it('writes what is pending when it closes, and counts nothing after', async () => {
    const { file } = store();
    const a = await openUsageStore({ file, writer: createAtomicWriter(), now: () => 5, debounceMs: 60_000 });
    a.add('claude', { matches: 1, moves: 3, tokens: 40 });
    await a.close();
    expect(JSON.parse(readFileSync(file, 'utf8')).usage.claude).toMatchObject({ matches: 1, moves: 3, tokens: 40 });
    a.add('claude', { moves: 1 });
    expect(a.get('claude').moves).toBe(3);
  });

  it('starts from zero on a file it cannot read, and says so in the log', async () => {
    const { file } = store();
    writeFileSync(file, '{ not json');
    const log: string[] = [];
    const a = await open(file, log);
    expect(a.get('claude')).toBe(NO_USAGE);
    expect(log.join('\n')).toContain('could not be read (bad-json)');
    a.add('claude', { matches: 1 });
    await a.close();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ v: 1, usage: { claude: { matches: 1, moves: 0, fallbacks: 0, tokens: 0, costUsd: 0 } } });
  });

  it('shows a file from a newer version and never rewrites it', async () => {
    const { file } = store();
    const text = JSON.stringify({ v: 9, usage: { claude: { matches: 2, moves: 5, tokens: 77 } }, later: 'field' });
    writeFileSync(file, text);
    const log: string[] = [];
    const a = await open(file, log);
    expect(a.get('claude')).toMatchObject({ matches: 2, moves: 5, tokens: 77 });
    a.add('claude', { moves: 1 });
    await a.close();
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(log.join('\n')).toContain('newer version');
  });

  it('ignores ids that are not provider ids and negative or broken numbers', async () => {
    const { file } = store();
    const a = await open(file);
    a.add('../evil', { matches: 1 });
    a.add('claude', { matches: -3, tokens: Number.NaN, moves: 2.7 });
    expect(a.get('../evil')).toBe(NO_USAGE);
    expect(a.get('claude')).toMatchObject({ matches: 0, tokens: 0, moves: 2 });
    await a.close();
  });
});
