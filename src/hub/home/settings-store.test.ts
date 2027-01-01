import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseSettings } from '../contracts/settings.js';
import { makeTempHome, waitFor, type TempHome } from '../ipc/testing/helpers.js';
import { createAtomicWriter } from './atomic.js';
import { createSettingsStore, openSettingsStore, readSettingsOnce } from './settings-store.js';

let homes: TempHome[] = [];

afterEach(async () => {
  for (const h of homes) await h.cleanup();
  homes = [];
});

async function setup(content?: unknown): Promise<TempHome> {
  const home = await makeTempHome('sudocade-settings-');
  homes.push(home);
  await mkdir(home.paths.home, { recursive: true });
  if (content !== undefined) await writeFile(home.paths.config, typeof content === 'string' ? content : JSON.stringify(content));
  return home;
}

const read = async (path: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;

describe('readSettingsOnce', () => {
  it('gives defaults for a fresh install', async () => {
    const h = await setup();
    const r = await readSettingsOnce(h.paths.config);
    expect(r).toMatchObject({ exists: false, readOnly: false, problems: [], failure: 'missing' });
    expect(r.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('reads hub.terminal for sudocade open', async () => {
    const h = await setup({ v: 1, hub: { terminal: { kind: 'adapter', id: 'kitty' } } });
    expect((await readSettingsOnce(h.paths.config)).settings.hub.terminal).toEqual({ kind: 'adapter', id: 'kitty' });
  });

  it('never treats an unreadable file as writable', async () => {
    const h = await setup('{not json');
    const r = await readSettingsOnce(h.paths.config);
    expect(r).toMatchObject({ exists: true, readOnly: true, failure: 'bad-json' });
    expect(r.problems[0]).toMatch(/not valid JSON/);
  });
});

describe('the file-backed store', () => {
  it('applies a patch, notifies, and writes once after the debounce, keeping unknown keys', async () => {
    const h = await setup({ v: 1, theme: 'duck', futureKey: { a: 1 } });
    const store = await openSettingsStore({ path: h.paths.config, writer: createAtomicWriter(), debounceMs: 10 });
    const seen: string[] = [];
    const off = store.subscribe((s, prev) => seen.push(`${prev.reduceMotion}->${s.reduceMotion}`));
    expect(store.update({ reduceMotion: true })).toEqual([]);
    expect(store.update({ preview: { dwellMs: 300 } })).toEqual([]);
    off();
    expect(seen).toEqual(['false->true', 'true->true']);
    expect(store.get().preview.dwellMs).toBe(300);
    const written = await waitFor(async () => {
      const v = await read(h.paths.config);
      return v.reduceMotion === true && (v.preview as { dwellMs: number }).dwellMs === 300 ? v : undefined;
    });
    expect(written.futureKey).toEqual({ a: 1 });
    expect(written.v).toBe(1);
    await store.close();
  });

  it('refuses a bad patch whole', async () => {
    const h = await setup();
    const store = await openSettingsStore({ path: h.paths.config, writer: createAtomicWriter(), debounceMs: 10 });
    const problems = store.update({ preview: { dwellMs: -5 }, reduceMotion: true });
    expect(problems.length).toBeGreaterThan(0);
    expect(store.get().reduceMotion).toBe(false);
    await store.close();
  });

  it('never writes a file from a newer build', async () => {
    const original = JSON.stringify({ v: 9, theme: 'duck', fromTheFuture: true });
    const h = await setup(original);
    const store = await openSettingsStore({ path: h.paths.config, writer: createAtomicWriter(), debounceMs: 1 });
    expect(store.readOnly).toBe(true);
    store.update({ reduceMotion: true });
    expect(store.get().reduceMotion).toBe(true);
    await store.flush();
    await store.close();
    expect(await readFile(h.paths.config, 'utf8')).toBe(original);
  });

  // IF-4: the shell stores the section it showed last; the next hub reads it back.
  it('persists hub.lastSection across a restart and keeps it when other settings change', async () => {
    const h = await setup({ v: 1, hub: { startSection: 'last' } });
    const first = await openSettingsStore({ path: h.paths.config, writer: createAtomicWriter(), debounceMs: 1 });
    expect(first.get().hub.lastSection).toBeUndefined();
    expect(first.update({ hub: { lastSection: 'profile' } })).toEqual([]);
    expect(first.update({ reduceMotion: true })).toEqual([]);
    await first.close();
    expect(((await read(h.paths.config)).hub as { lastSection?: string }).lastSection).toBe('profile');
    const second = await openSettingsStore({ path: h.paths.config, writer: createAtomicWriter(), debounceMs: 1 });
    expect(second.get().hub).toMatchObject({ startSection: 'last', lastSection: 'profile' });
    expect(second.problems()).toEqual([]);
    await second.close();
  });

  // PK-11: what Settings › About lists.
  it('reports the read problems, why a file is not saved, and a failed save (until a save works)', async () => {
    const h = await setup({ v: 1, theme: 'neon', hub: { lastSection: 'lobby' } });
    const store = await openSettingsStore({ path: h.paths.config, writer: createAtomicWriter(), debounceMs: 1 });
    expect(store.file).toBe(h.paths.config);
    expect(store.problems()).toEqual(['theme "neon" is not installed; using duck', 'hub.lastSection has a bad value; using the default']);
    await store.close();

    const newer = await setup({ v: 3, theme: 'duck' });
    const ro = await openSettingsStore({ path: newer.paths.config, writer: createAtomicWriter(), debounceMs: 1 });
    expect(ro.problems()).toEqual(['config.json was written by a newer Sudocade (settings v3): changes made here are not saved to it']);
    await ro.close();

    const broken = await setup('{not json');
    const bad = await openSettingsStore({ path: broken.paths.config, writer: createAtomicWriter(), debounceMs: 1 });
    expect(bad.problems()).toEqual(['config.json is not valid JSON; using defaults', 'changes made here are not saved, so config.json stays as it is']);
    await bad.close();

    let fail = true;
    const writer = { writeFile: async () => undefined, writeJson: async () => (fail ? Promise.reject(new Error('disk full')) : undefined) };
    const flaky = createSettingsStore({ path: '/nowhere/config.json', writer, initial: parseSettings(undefined), debounceMs: 1 });
    flaky.update({ reduceMotion: true });
    await flaky.flush();
    expect(flaky.problems()).toEqual(['could not save config.json (disk full)']);
    fail = false;
    flaky.update({ reduceMotion: false });
    await flaky.flush();
    expect(flaky.problems()).toEqual([]);
    await flaky.close();
  });

  it('rewrites an older (0.2) file once, migrated', async () => {
    const h = await setup({ theme: 'duck', mouse: false, legacyThing: 1 });
    const store = await openSettingsStore({ path: h.paths.config, writer: createAtomicWriter(), debounceMs: 1 });
    await store.close();
    const v = await read(h.paths.config);
    expect(v.v).toBe(1);
    expect((v.mouse as { enabled: boolean }).enabled).toBe(false);
  });
});
