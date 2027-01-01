import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CAPS_CACHE_VERSION, cacheKey, createFileCapsCache, createMemoryCapsCache, parseFacts, parseOverrides, type CacheFs } from './cache.js';
import { fingerprintEnvironment, type Env } from './env.js';
import type { ProbeFacts } from './probe.js';

const FACTS: ProbeFacts = {
  answered: true,
  durationMs: 4,
  timeoutMs: 250,
  da1: [62, 22, 52],
  xtversion: 'ghostty 1.4.0',
  kittyFlags: 0,
  kittyHonoured: 31,
  modes: { '2026': 2, '1006': 2 },
  bg: 0x1e1e2e,
  cellPx: { width: 8, height: 17 },
  widths: { ambiguous: 1, emoji: 2, vs16: 2, zwj: 2 },
};

function key(env: Env, platform = 'darwin'): string {
  return cacheKey(fingerprintEnvironment({ env, isTTY: true, platform, vtInput: true }), env);
}

let dir: string;
let path: string;
let clock: number;
const now = (): number => (clock += 1);

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), 'sudocade-term-cache-'));
  path = join(dir, 'state', 'terminals.json');
  clock = 1_000;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('cacheKey', () => {
  it('is stable for the same terminal and differs between terminals', () => {
    const ghostty = { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0', GHOSTTY_RESOURCES_DIR: '/a' };
    expect(key(ghostty)).toBe(key({ ...ghostty, GHOSTTY_RESOURCES_DIR: '/b' }));
    expect(key(ghostty)).not.toBe(key({ ...ghostty, TERM_PROGRAM_VERSION: '1.5.0' }));
    expect(key(ghostty)).not.toBe(key({ ...ghostty, SSH_TTY: '/dev/pts/1' }));
    expect(key(ghostty)).not.toBe(key({ ...ghostty, TMUX: 'x' }));
    expect(key(ghostty)).not.toBe(key(ghostty, 'linux'));
  });

  it('uses marker presence, not per-window values', () => {
    const wt = { WT_SESSION: 'aaaa' };
    expect(key(wt, 'win32')).toBe(key({ WT_SESSION: 'bbbb' }, 'win32'));
    expect(key(wt, 'win32')).toContain('markers=wt_session');
  });
});

describe('createFileCapsCache', () => {
  it('saves, reloads and lists entries', () => {
    const cache = createFileCapsCache(path, { now });
    cache.put('k1', FACTS);
    const again = createFileCapsCache(path, { now });
    expect(again.get('k1')).toMatchObject({ key: 'k1', facts: FACTS });
    expect(again.list().map((e) => e.key)).toEqual(['k1']);
  });

  it('writes a versioned file, mode 0600 in a 0700 directory, and leaves no temp file', () => {
    createFileCapsCache(path, { now }).put('k1', FACTS);
    const data = JSON.parse(fs.readFileSync(path, 'utf8')) as { version: number; terminals: Record<string, unknown> };
    expect(data.version).toBe(CAPS_CACHE_VERSION);
    expect(Object.keys(data.terminals)).toEqual(['k1']);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path).mode & 0o777).toBe(0o600);
      expect(fs.statSync(join(dir, 'state')).mode & 0o777).toBe(0o700);
    }
    expect(fs.readdirSync(join(dir, 'state'))).toEqual(['terminals.json']);
  });

  it('keeps overrides when facts are re-saved, and can clear them', () => {
    const cache = createFileCapsCache(path, { now });
    cache.put('k1', FACTS);
    cache.setOverrides('k1', { tier: 'B', colorDepth: '256' });
    cache.put('k1', { ...FACTS, durationMs: 9 });
    expect(cache.get('k1')).toMatchObject({ overrides: { tier: 'B', colorDepth: '256' }, facts: { durationMs: 9 } });
    cache.setOverrides('k1', undefined);
    expect(cache.get('k1')?.overrides).toBeUndefined();
    cache.setOverrides('missing', { tier: 'C' });
    expect(cache.get('missing')).toBeUndefined();
  });

  it('evicts the least recently saved entries', () => {
    const cache = createFileCapsCache(path, { now, maxEntries: 2 });
    cache.put('a', FACTS);
    cache.put('b', FACTS);
    cache.put('c', FACTS);
    expect(cache.list().map((e) => e.key)).toEqual(['c', 'b']);
    cache.put('a', FACTS);
    expect(cache.list().map((e) => e.key)).toEqual(['a', 'c']);
  });

  it('deletes entries', () => {
    const cache = createFileCapsCache(path, { now });
    cache.put('a', FACTS);
    cache.delete('a');
    expect(cache.get('a')).toBeUndefined();
  });

  it('ignores a corrupt file, a wrong version and malformed entries', () => {
    fs.mkdirSync(join(dir, 'state'), { recursive: true });
    fs.writeFileSync(path, '{ not json');
    expect(createFileCapsCache(path).list()).toEqual([]);
    fs.writeFileSync(path, JSON.stringify({ version: 999, terminals: { a: { savedAt: 1, facts: FACTS } } }));
    expect(createFileCapsCache(path).list()).toEqual([]);
    fs.writeFileSync(
      path,
      JSON.stringify({
        version: CAPS_CACHE_VERSION,
        terminals: {
          good: { savedAt: 1, facts: FACTS },
          badFacts: { savedAt: 1, facts: { answered: 'yes' } },
          badTime: { savedAt: 'x', facts: FACTS },
          badMode: { savedAt: 1, facts: { ...FACTS, modes: { '2026': 9 } } },
        },
      }),
    );
    expect(createFileCapsCache(path).list().map((e) => e.key)).toEqual(['good']);
  });

  it('recovers from a corrupt file on the next save', () => {
    fs.mkdirSync(join(dir, 'state'), { recursive: true });
    fs.writeFileSync(path, 'garbage');
    const cache = createFileCapsCache(path, { now });
    cache.put('a', FACTS);
    expect(createFileCapsCache(path).get('a')?.facts).toEqual(FACTS);
  });

  it('merges with entries another process wrote in between', () => {
    const one = createFileCapsCache(path, { now });
    const two = createFileCapsCache(path, { now });
    one.put('a', FACTS);
    two.put('b', FACTS);
    expect(one.list().map((e) => e.key).sort()).toEqual(['a', 'b']);
  });

  it('never throws on write errors: it reports them and removes the temp file', () => {
    const errors: unknown[] = [];
    const removed: string[] = [];
    const failing: CacheFs = {
      readFileSync: () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      writeFileSync: () => {},
      renameSync: () => {
        throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' });
      },
      mkdirSync: () => undefined,
      unlinkSync: (p) => void removed.push(p),
    };
    const cache = createFileCapsCache('/ro/terminals.json', { fs: failing, onError: (e) => errors.push(e), now });
    expect(() => cache.put('a', FACTS)).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(removed[0]).toMatch(/^\/ro\/terminals\.json\.\d+\.\d+\.tmp$/);
  });
});

describe('createMemoryCapsCache', () => {
  it('behaves like the file cache', () => {
    const cache = createMemoryCapsCache(now);
    cache.put('a', FACTS);
    cache.setOverrides('a', { tier: 'C' });
    cache.put('b', FACTS);
    expect(cache.get('a')?.overrides).toEqual({ tier: 'C' });
    expect(cache.list().map((e) => e.key)).toEqual(['b', 'a']);
    cache.delete('a');
    expect(cache.get('a')).toBeUndefined();
  });
});

describe('validation', () => {
  it('round-trips facts and rejects malformed ones', () => {
    expect(parseFacts(JSON.parse(JSON.stringify(FACTS)))).toEqual(FACTS);
    expect(parseFacts({ ...FACTS, durationMs: -1 })).toBeUndefined();
    expect(parseFacts({ ...FACTS, modes: { abc: 1 } })).toBeUndefined();
    expect(parseFacts(null)).toBeUndefined();
    // Optional fields that are malformed are dropped, not fatal.
    expect(parseFacts({ ...FACTS, kittyHonoured: 99, cellPx: { width: 0, height: 5 } })).not.toHaveProperty('kittyHonoured');
  });

  it('keeps only valid override fields', () => {
    expect(parseOverrides({ tier: 'B', colorDepth: 'rainbow', fpsCap: 30, keyboard: 'legacy', extra: 1 })).toEqual({ tier: 'B', fpsCap: 30, keyboard: 'legacy' });
    expect(parseOverrides({ nothing: true })).toBeUndefined();
  });
});
