import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AtomicWriter } from '../contracts/index.js';
import { createAtomicWriter } from '../home/index.js';
import { backupPath, isInside, openStoreFile, readStoreFile, type StoreFile, type StoreSpec } from './versioned.js';

interface Counter {
  readonly count: number;
  readonly label: string;
}

/** A small v2 file with a v0 → v1 → v2 history. */
const SPEC: StoreSpec<Counter> = {
  version: 2,
  empty: () => ({ count: 0, label: 'new' }),
  parse(raw) {
    if (!('count' in raw)) return undefined;
    return { count: typeof raw.count === 'number' && Number.isFinite(raw.count) ? raw.count : 0, label: typeof raw.label === 'string' ? raw.label : 'new' };
  },
  serialize: (value) => ({ count: value.count, label: value.label }),
  migrations: [
    { from: 0, migrate: (raw) => ({ count: raw.n }) },
    { from: 1, migrate: (raw) => ({ ...raw, label: 'migrated' }) },
  ],
};

let dir: string;
let home: string;
let file: string;
const open: StoreFile<unknown>[] = [];
const NOW = Date.UTC(2026, 11, 20, 15, 57, 49);

/** A real atomic writer that also records every target it was asked to write. */
function recordingWriter(): AtomicWriter & { readonly targets: string[] } {
  const real = createAtomicWriter();
  const targets: string[] = [];
  return {
    targets,
    writeFile: (target, data, opts) => {
      targets.push(target);
      return real.writeFile(target, data, opts);
    },
    writeJson: (target, value, opts) => {
      targets.push(target);
      return real.writeJson(target, value, opts);
    },
  };
}

async function openCounter(options: { writer?: AtomicWriter; path?: string; spec?: StoreSpec<Counter>; now?: number; root?: string; log?: (m: string) => void } = {}): Promise<StoreFile<Counter>> {
  const store = await openStoreFile(options.path ?? file, options.spec ?? SPEC, {
    writer: options.writer ?? createAtomicWriter(),
    now: () => options.now ?? NOW,
    debounceMs: 5,
    root: options.root ?? home,
    ...(options.log !== undefined ? { log: options.log } : {}),
  });
  open.push(store as StoreFile<unknown>);
  return store;
}

const names = (d: string = join(home, 'store')): string[] => readdirSync(d).sort();
const read = (path: string = file): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sudocade-store-'));
  home = join(dir, 'sudocade');
  mkdirSync(join(home, 'store'), { recursive: true });
  file = join(home, 'store', 'counter.json');
});

afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
  try {
    chmodSync(join(home, 'store'), 0o700);
  } catch {
    // Already gone.
  }
  rmSync(dir, { recursive: true, force: true });
});

describe('a fresh store file', () => {
  it('starts from the empty value and writes nothing until something changes', async () => {
    const store = await openCounter();
    expect(store.origin).toBe('fresh');
    expect(store.get()).toEqual({ count: 0, label: 'new' });
    expect(store.readOnly).toBeUndefined();
    expect(store.problems()).toEqual([]);
    await store.flush();
    expect(names()).toEqual([]);
  });

  it('writes the value with its version, atomically and private to the user', async () => {
    const store = await openCounter();
    store.update((c) => ({ ...c, count: 3 }));
    await store.flush();
    expect(read()).toEqual({ v: 2, count: 3, label: 'new' });
    // No temp file is left behind, and the file ends with a newline like every Sudocade file.
    expect(names()).toEqual(['counter.json']);
    expect(readFileSync(file, 'utf8').endsWith('\n')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('debounces: a burst of changes is one write of the last value', async () => {
    const writer = recordingWriter();
    const store = await openCounter({ writer });
    for (let i = 1; i <= 25; i++) store.update((c) => ({ ...c, count: i }));
    await new Promise((r) => setTimeout(r, 60));
    await store.flush();
    expect(writer.targets).toEqual([file]);
    expect(read()).toEqual({ v: 2, count: 25, label: 'new' });
  });

  it('tells listeners, and an unchanged value is no change at all', async () => {
    const writer = recordingWriter();
    const store = await openCounter({ writer });
    const seen: [number, number][] = [];
    const off = store.subscribe((value, previous) => seen.push([previous.count, value.count]));
    store.update((c) => c);
    store.update((c) => ({ ...c, count: 1 }));
    off();
    store.update((c) => ({ ...c, count: 2 }));
    await store.flush();
    expect(seen).toEqual([[0, 1]]);
    expect(writer.targets).toHaveLength(1);
  });

  it('a listener that throws stops nothing', async () => {
    const lines: string[] = [];
    const store = await openCounter({ log: (m) => lines.push(m) });
    store.subscribe(() => {
      throw new Error('boom');
    });
    let later = 0;
    store.subscribe((v) => (later = v.count));
    store.update((c) => ({ ...c, count: 9 }));
    expect(later).toBe(9);
    expect(lines.join('\n')).toContain('a listener of counter.json threw (boom)');
  });

  it('close flushes what is pending and later changes are not written', async () => {
    const store = await openCounter();
    store.update((c) => ({ ...c, count: 4 }));
    await store.close();
    expect(read()).toEqual({ v: 2, count: 4, label: 'new' });
    store.update((c) => ({ ...c, count: 5 }));
    await store.flush();
    await new Promise((r) => setTimeout(r, 30));
    expect(read()).toEqual({ v: 2, count: 4, label: 'new' });
  });

  it('reads back what it wrote', async () => {
    const first = await openCounter();
    first.update(() => ({ count: 41, label: 'kept' }));
    await first.close();
    const second = await openCounter();
    expect(second.origin).toBe('current');
    expect(second.get()).toEqual({ count: 41, label: 'kept' });
  });
});

describe('a file that cannot be used is set aside, never a crash', () => {
  const good = JSON.stringify({ v: 2, count: 77, label: 'precious' });
  const damaged: [string, string | Buffer][] = [
    ['not JSON at all', 'quack quack'],
    ['truncated in the middle', good.slice(0, Math.floor(good.length / 2))],
    ['truncated to nothing', ''],
    ['cut one byte short', good.slice(0, -1)],
    ['a JSON array', '[1,2,3]'],
    ['JSON null', 'null'],
    ['a bare number', '42'],
    ['no version', '{"count":5}'],
    ['a version that is no number', '{"v":"2","count":5}'],
    ['a negative version', '{"v":-1,"count":5}'],
    ['the wrong kind of file', '{"v":2,"favorites":["snake"]}'],
    ['binary junk', Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x80, 0x9c])],
    ['too large', `{"v":2,"count":1,"pad":"${'x'.repeat(2 * 1024 * 1024)}"}`],
  ];

  it.each(damaged)('%s', async (_what, content) => {
    writeFileSync(file, content);
    const lines: string[] = [];
    const store = await openCounter({ log: (m) => lines.push(m) });
    expect(store.origin).toBe('set-aside');
    expect(store.get()).toEqual({ count: 0, label: 'new' });
    expect(store.readOnly).toBeUndefined();
    // The damaged file is kept, byte for byte, under a name that says when.
    expect(names()).toEqual(['counter.damaged-2026-12-20T155749Z.json']);
    expect(store.setAside).toBe(join(home, 'store', 'counter.damaged-2026-12-20T155749Z.json'));
    expect(readFileSync(store.setAside!).equals(Buffer.from(content))).toBe(true);
    expect(store.problems()).toHaveLength(1);
    expect(store.problems()[0]).toMatch(/^counter\.json .*; it was kept as counter\.damaged-2026-12-20T155749Z\.json and a new one started$/);
    expect(lines.join('\n')).toContain('set aside as counter.damaged-2026-12-20T155749Z.json');
    // And the store works: the next change makes a new file.
    store.update((c) => ({ ...c, count: 1 }));
    await store.flush();
    expect(read()).toEqual({ v: 2, count: 1, label: 'new' });
    expect(names()).toEqual(['counter.damaged-2026-12-20T155749Z.json', 'counter.json']);
  });

  it('a directory where the file should be is moved aside too', async () => {
    mkdirSync(file);
    writeFileSync(join(file, 'inside.txt'), 'x');
    const store = await openCounter();
    expect(store.origin).toBe('set-aside');
    store.update((c) => ({ ...c, count: 2 }));
    await store.flush();
    expect(read()).toEqual({ v: 2, count: 2, label: 'new' });
    expect(readFileSync(join(store.setAside!, 'inside.txt'), 'utf8')).toBe('x');
  });

  it('a second damaged file in the same second gets its own name', async () => {
    writeFileSync(file, 'first');
    await (await openCounter()).close();
    writeFileSync(file, 'second');
    await (await openCounter()).close();
    expect(names()).toEqual(['counter.damaged-2026-12-20T155749Z-2.json', 'counter.damaged-2026-12-20T155749Z.json']);
    expect(readFileSync(join(home, 'store', 'counter.damaged-2026-12-20T155749Z.json'), 'utf8')).toBe('first');
    expect(readFileSync(join(home, 'store', 'counter.damaged-2026-12-20T155749Z-2.json'), 'utf8')).toBe('second');
  });

  it('a parser that throws is a damaged file, not a crash', async () => {
    writeFileSync(file, '{"v":2,"count":5}');
    const store = await openCounter({
      spec: {
        ...SPEC,
        parse() {
          throw new Error('parser bug');
        },
      },
    });
    expect(store.origin).toBe('set-aside');
    expect(store.get()).toEqual({ count: 0, label: 'new' });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('when it cannot even be moved, the store runs in memory and leaves the file alone', async () => {
    writeFileSync(file, 'quack quack');
    chmodSync(join(home, 'store'), 0o500);
    const writer = recordingWriter();
    const store = await openCounter({ writer });
    expect(store.origin).toBe('unusable');
    expect(store.readOnly).toMatch(/could not be moved aside: changes made here are not saved/);
    expect(store.get()).toEqual({ count: 0, label: 'new' });
    store.update((c) => ({ ...c, count: 6 }));
    await store.flush();
    await store.close();
    expect(store.get().count).toBe(6);
    expect(writer.targets).toEqual([]);
    chmodSync(join(home, 'store'), 0o700);
    expect(readFileSync(file, 'utf8')).toBe('quack quack');
    expect(names()).toEqual(['counter.json']);
  });
});

describe('a file from a newer Sudocade', () => {
  const newer = `${JSON.stringify({ v: 7, count: 500, label: 'from the future', invented: { later: true } })}\n`;

  it('is shown as far as this build understands it, and is never rewritten', async () => {
    writeFileSync(file, newer);
    const writer = recordingWriter();
    const store = await openCounter({ writer });
    expect(store.origin).toBe('newer');
    expect(store.get()).toEqual({ count: 500, label: 'from the future' });
    expect(store.readOnly).toBe('counter.json was written by a newer Sudocade (v7): changes made here are not saved to it');
    expect(store.problems()).toEqual([store.readOnly]);
    // Changes work in memory for this run.
    const seen: number[] = [];
    store.subscribe((v) => seen.push(v.count));
    store.update((c) => ({ ...c, count: 501 }));
    expect(store.get().count).toBe(501);
    expect(seen).toEqual([501]);
    await store.flush();
    await store.close();
    expect(writer.targets).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe(newer);
    expect(names()).toEqual(['counter.json']);
  });

  it('whose shape this build cannot read at all starts empty, still read-only, still untouched', async () => {
    const alien = '{"v":9,"everything":"moved"}';
    writeFileSync(file, alien);
    const store = await openCounter();
    expect(store.origin).toBe('newer');
    expect(store.get()).toEqual({ count: 0, label: 'new' });
    store.update((c) => ({ ...c, count: 1 }));
    await store.close();
    expect(readFileSync(file, 'utf8')).toBe(alien);
  });
});

describe('a file from an older version: the upgrade path', () => {
  it('runs every step in order, keeps the old file as a backup, and rewrites once', async () => {
    const old = '{"v":0,"n":12}\n';
    writeFileSync(file, old);
    const writer = recordingWriter();
    const store = await openCounter({ writer });
    expect(store.origin).toBe('migrated');
    expect(store.get()).toEqual({ count: 12, label: 'migrated' });
    expect(store.readOnly).toBeUndefined();
    expect(store.problems()).toEqual([]);
    await store.flush();
    // The backup lands before the new file replaces the old one.
    expect(writer.targets).toEqual([backupPath(file, 0), file]);
    expect(readFileSync(backupPath(file, 0), 'utf8')).toBe(old);
    expect(read()).toEqual({ v: 2, count: 12, label: 'migrated' });
    expect(names()).toEqual(['counter.json', 'counter.v0.bak']);
    await store.close();
    // The next start reads the current version: no second migration, no second backup.
    const again = await openCounter({ writer });
    expect(again.origin).toBe('current');
    expect(writer.targets).toHaveLength(2);
  });

  it('migrates from the middle of the history', async () => {
    writeFileSync(file, '{"v":1,"count":8}');
    const store = await openCounter();
    expect(store.get()).toEqual({ count: 8, label: 'migrated' });
    await store.flush();
    expect(names()).toEqual(['counter.json', 'counter.v1.bak']);
  });

  it('never replaces a backup that is already there', async () => {
    writeFileSync(backupPath(file, 0), 'the first backup');
    writeFileSync(file, '{"v":0,"n":3}');
    const store = await openCounter();
    await store.flush();
    expect(readFileSync(backupPath(file, 0), 'utf8')).toBe('the first backup');
    expect(read()).toEqual({ v: 2, count: 3, label: 'migrated' });
  });

  it('a version with no migration, or a migration that throws, sets the file aside', async () => {
    writeFileSync(file, '{"v":0,"n":3}');
    const noSteps = await openCounter({ spec: { ...SPEC, migrations: [] } });
    expect(noSteps.origin).toBe('set-aside');
    expect(noSteps.problems()[0]).toContain('could not be upgraded to this version');
    await noSteps.close();
    writeFileSync(file, '{"v":1,"count":3}');
    const throwing = await openCounter({
      now: NOW + 1000,
      spec: {
        ...SPEC,
        migrations: [
          SPEC.migrations![0]!,
          {
            from: 1,
            migrate() {
              throw new Error('migration bug');
            },
          },
        ],
      },
    });
    expect(throwing.origin).toBe('set-aside');
    expect(throwing.get()).toEqual({ count: 0, label: 'new' });
  });
});

describe('single writer', () => {
  it('a second open of the same file is read-only until the first closes', async () => {
    const first = await openCounter();
    first.update(() => ({ count: 10, label: 'first' }));
    await first.flush();
    const writer = recordingWriter();
    const second = await openCounter({ writer });
    expect(second.origin).toBe('locked');
    expect(second.readOnly).toBe('counter.json already has a writer: changes made here are not saved');
    expect(second.get()).toEqual({ count: 10, label: 'first' });
    second.update(() => ({ count: 99, label: 'second' }));
    await second.close();
    expect(writer.targets).toEqual([]);
    expect(read()).toEqual({ v: 2, count: 10, label: 'first' });
    // Closing the read-only copy does not free the writer's lock.
    const third = await openCounter();
    expect(third.origin).toBe('locked');
    await third.close();
    await first.close();
    const fourth = await openCounter();
    expect(fourth.origin).toBe('current');
    expect(fourth.readOnly).toBeUndefined();
  });

  it('the same file through another spelling of its path is still one file', async () => {
    const first = await openCounter();
    const second = await openCounter({ path: join(home, 'store', '..', 'store', 'counter.json') });
    expect(first.origin).toBe('fresh');
    expect(second.origin).toBe('locked');
  });

  it('writes land one at a time and in order, however slow the disk is', async () => {
    const real = createAtomicWriter();
    const log: string[] = [];
    let running = 0;
    let overlapped = false;
    const slow: AtomicWriter = {
      writeFile: real.writeFile,
      async writeJson(target, value, opts) {
        running++;
        if (running > 1) overlapped = true;
        log.push(`start ${(value as unknown as Counter).count}`);
        await new Promise((r) => setTimeout(r, 15));
        await real.writeJson(target, value, opts);
        log.push(`end ${(value as unknown as Counter).count}`);
        running--;
      },
    };
    const store = await openCounter({ writer: slow });
    store.update((c) => ({ ...c, count: 1 }));
    const a = store.flush();
    store.update((c) => ({ ...c, count: 2 }));
    const b = store.flush();
    store.update((c) => ({ ...c, count: 3 }));
    await Promise.all([a, b, store.flush()]);
    expect(overlapped).toBe(false);
    expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
    expect(read()).toEqual({ v: 2, count: 3, label: 'new' });
  });

  it('a failed write is reported, kept owed and retried', async () => {
    const real = createAtomicWriter();
    let fail = true;
    const flaky: AtomicWriter = {
      writeFile: real.writeFile,
      writeJson(target, value, opts) {
        if (fail) return Promise.reject(new Error('disk full'));
        return real.writeJson(target, value, opts);
      },
    };
    const store = await openCounter({ writer: flaky });
    store.update((c) => ({ ...c, count: 5 }));
    await store.flush();
    expect(store.problems()).toEqual(['could not save counter.json (disk full)']);
    expect(names()).toEqual([]);
    fail = false;
    await store.flush();
    expect(store.problems()).toEqual([]);
    expect(read()).toEqual({ v: 2, count: 5, label: 'new' });
  });
});

describe('nothing is written outside the Sudocade home', () => {
  it('refuses a file outside the root before touching anything', async () => {
    const outside = join(dir, 'elsewhere');
    mkdirSync(outside);
    const stray = join(outside, 'counter.json');
    writeFileSync(stray, 'not ours');
    const writer = recordingWriter();
    for (const path of [stray, join(home, 'store', '..', '..', 'elsewhere', 'counter.json')]) {
      const store = await openCounter({ writer, path });
      expect(store.origin).toBe('outside');
      expect(store.readOnly).toContain('outside the Sudocade home');
      store.update((c) => ({ ...c, count: 1 }));
      await store.close();
    }
    expect(writer.targets).toEqual([]);
    expect(readFileSync(stray, 'utf8')).toBe('not ours');
    expect(readdirSync(outside)).toEqual(['counter.json']);
  });

  it('every path a store writes or moves to is beside its file, inside the home', async () => {
    const before = readdirSync(dir).sort();
    const writer = recordingWriter();
    // Damaged, then upgraded, then changed: every kind of write the store makes.
    writeFileSync(file, 'broken');
    const a = await openCounter({ writer });
    a.update((c) => ({ ...c, count: 1 }));
    await a.close();
    writeFileSync(file, '{"v":0,"n":4}');
    const b = await openCounter({ writer, now: NOW + 5000 });
    b.update((c) => ({ ...c, count: 2 }));
    await b.close();
    expect(writer.targets.length).toBeGreaterThan(0);
    for (const target of [...writer.targets, a.setAside!]) expect(isInside(join(home, 'store'), target), target).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(before);
    expect(readdirSync(home)).toEqual(['store']);
  });

  it('isInside', () => {
    expect(isInside('/a/b', '/a/b')).toBe(true);
    expect(isInside('/a/b', '/a/b/c/d.json')).toBe(true);
    expect(isInside('/a/b', '/a/bc/d.json')).toBe(false);
    expect(isInside('/a/b', '/a/b/../c')).toBe(false);
    expect(isInside('/a/b', '/a')).toBe(false);
  });
});

describe('readStoreFile: a look without a writer', () => {
  it('changes nothing on disk, whatever it finds', async () => {
    for (const content of ['quack', '{"v":0,"n":4}', '{"v":7,"count":1}', '{"v":2,"count":6,"label":"x"}']) {
      writeFileSync(file, content);
      const r = await readStoreFile(file, SPEC);
      expect(readFileSync(file, 'utf8')).toBe(content);
      expect(names()).toEqual(['counter.json']);
      expect(typeof r.value.count).toBe('number');
    }
    expect((await readStoreFile(file, SPEC)).origin).toBe('current');
    expect((await readStoreFile(join(home, 'store', 'missing.json'), SPEC)).origin).toBe('fresh');
  });

  it('says what it found', async () => {
    writeFileSync(file, 'quack');
    expect(await readStoreFile(file, SPEC)).toMatchObject({ origin: 'unusable', failure: 'bad-json' });
    writeFileSync(file, '{"v":0,"n":4}');
    expect(await readStoreFile(file, SPEC)).toMatchObject({ origin: 'migrated', fileVersion: 0, value: { count: 4, label: 'migrated' } });
    writeFileSync(file, '{"v":7,"count":1}');
    expect(await readStoreFile(file, SPEC)).toMatchObject({ origin: 'newer', fileVersion: 7, value: { count: 1 } });
  });
});
