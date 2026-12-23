import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AtomicWriter, HubSettings, SettingsPatch } from '../contracts/index.js';
import { DEFAULT_SETTINGS, applySettingsPatch, duckyPaths } from '../contracts/index.js';
import { applyResult, hatch, levelOf } from '../duck/model.js';
import { createDuckProgress } from '../duck/progress.js';
import { awardFor, levelFor } from '../duck/rules.js';
import { createAtomicWriter, ensureHome } from '../home/index.js';
import { openGameLibrary, type HubGameLibrary } from '../library.js';
import { openDuckStore } from './duck-store.js';
import { LEGACY_IMPORT_ID, importLegacyHome, legacyHomeOf, parseLegacyProfile, parseLegacyScores, parseLegacyTerminal, planLegacyImport, type LegacyImportResult } from './legacy.js';
import { isInside, type StoreFile } from './versioned.js';
import type { DuckFile } from '../duck/model.js';

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

let root: string;
/** The temporary HOME: the 0.2 home is `<home>/.claude-game`, the Shellduck home `<home>/.ducky`. */
let home: string;
let legacy: string;
let paths: ReturnType<typeof duckyPaths>;
const closers: (() => Promise<void>)[] = [];

/** A 0.2 home as the old CLI left it: level 25 with some XP into it, five games, a terminal command. */
function seedLegacy(dir: string = legacy): void {
  mkdirSync(dir, { recursive: true });
  // 12 480 XP is level 25 on the 0.2 curve; 510 more is half way through its 1020.
  writeFileSync(join(dir, 'profile.json'), JSON.stringify({ xp: 12_990, lastDay: '2026-12-18', streak: 4, bestStreak: 11 }, null, 2));
  writeFileSync(
    join(dir, 'scores.json'),
    JSON.stringify(
      {
        snake: { best: 412, plays: 31, wins: 0, losses: 0, draws: 0 },
        'cloud-hopper': { best: 18, plays: 9, wins: 0, losses: 0, draws: 0 },
        chess: { plays: 8, wins: 3, losses: 4, draws: 1 },
        sudoku: { best: 95, plays: 4, wins: 0, losses: 0, draws: 0 },
        'sudoku-easy': { best: 95, plays: 4, wins: 0, losses: 0, draws: 0 },
        'bug-sweeper-hard': { best: 40, plays: 1, wins: 0, losses: 0, draws: 0 },
        'Not A Game': { plays: 99, wins: 99, losses: 0, draws: 0 },
      },
      null,
      2,
    ),
  );
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ terminalCommand: 'alacritty -e', bell: true, desktopNotify: false, realClaudeModel: 'sonnet', fontSize: 14 }, null, 2));
  // Things the 0.2 CLI also keeps there, which are none of the import's business.
  mkdirSync(join(dir, 'sessions'), { recursive: true });
  writeFileSync(join(dir, 'sessions', 'abc.json'), '{}');
}

/** Every file under `dir` with its bytes and mtime, to prove nothing in it changed. */
function fingerprint(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) {
        out[`${rel}${name}/`] = `dir ${st.mode & 0o777}`;
        walk(p, `${rel}${name}/`);
      } else out[`${rel}${name}`] = `${st.size} ${st.mtimeMs} ${st.mode & 0o777} ${readFileSync(p).toString('base64')}`;
    }
  };
  if (existsSync(dir)) walk(dir, '');
  return out;
}

function fakeSettings(initial: HubSettings = DEFAULT_SETTINGS) {
  let current = initial;
  return {
    get: () => current,
    update(patch: SettingsPatch) {
      const r = applySettingsPatch(current, patch);
      if (r.problems.length === 0) current = r.settings;
      return r.problems;
    },
  };
}

interface Opened {
  readonly duck: StoreFile<DuckFile>;
  readonly library: HubGameLibrary;
  readonly settings: ReturnType<typeof fakeSettings>;
  readonly targets: string[];
  run(env?: Record<string, string | undefined>): Promise<LegacyImportResult>;
  close(): Promise<void>;
}

/** Opens the stores of the temporary Shellduck home the way the hub does. */
async function openStores(settings = fakeSettings()): Promise<Opened> {
  const real = createAtomicWriter();
  const targets: string[] = [];
  const writer: AtomicWriter = {
    writeFile: (t, d, o) => (targets.push(t), real.writeFile(t, d, o)),
    writeJson: (t, v, o) => (targets.push(t), real.writeJson(t, v, o)),
  };
  const duck = await openDuckStore({ paths, writer, now: () => NOW, debounceMs: 5 });
  const library = await openGameLibrary({ paths, writer, now: () => NOW, debounceMs: 5 });
  const close = async (): Promise<void> => {
    await duck.close();
    await library.close();
  };
  closers.push(close);
  return {
    duck,
    library,
    settings,
    targets,
    run: (env = { HOME: home }) => importLegacyHome({ legacyDir: legacyHomeOf(env), paths, duck, library, settings, writer, now: () => NOW }),
    close,
  };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ducky-legacy-'));
  home = join(root, 'home');
  legacy = join(home, '.claude-game');
  mkdirSync(home, { recursive: true });
  // Named outright: Linux and Windows keep the Shellduck home elsewhere.
  paths = duckyPaths({ env: { HOME: home, DUCKY_HOME: join(home, '.ducky') }, platform: process.platform, homedir: home });
  expect((await ensureHome(paths, { platform: process.platform, ...(process.getuid !== undefined ? { uid: process.getuid() } : {}) })).ok).toBe(true);
});

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  rmSync(root, { recursive: true, force: true });
});

describe('where the 0.2 home is', () => {
  it('CLAUDE_GAME_HOME, else .claude-game in HOME; from the environment only', () => {
    expect(legacyHomeOf({ HOME: '/home/pip' })).toBe(join('/home/pip', '.claude-game'));
    expect(legacyHomeOf({ HOME: '/home/pip', CLAUDE_GAME_HOME: '/data/cg' })).toBe('/data/cg');
    expect(legacyHomeOf({ USERPROFILE: '/users/pip' })).toBe(join('/users/pip', '.claude-game'));
    // Nothing usable in the environment: no 0.2 home (never the real one by accident).
    expect(legacyHomeOf({})).toBeUndefined();
    expect(legacyHomeOf({ HOME: 'relative/home' })).toBeUndefined();
    expect(legacyHomeOf({ HOME: '/home/pip', CLAUDE_GAME_HOME: 'relative' })).toBeUndefined();
    expect(legacyHomeOf({ HOME: '' })).toBeUndefined();
  });

  it('the temporary home of this test is not the real one', () => {
    expect(paths.home).toBe(process.platform === 'win32' ? join(home, 'AppData', 'Local', 'ducky') : join(home, '.ducky'));
    expect(isInside(root, paths.home)).toBe(true);
    expect(isInside(root, legacy)).toBe(true);
  });
});

describe('reading the 0.2 files', () => {
  it('profile: numbers only, never negative', () => {
    expect(parseLegacyProfile({ xp: 2100, streak: 3, bestStreak: 9, lastDay: '2026-12-01' })).toEqual({ xp: 2100, streak: 3, bestStreak: 9, lastDay: '2026-12-01' });
    expect(parseLegacyProfile({ xp: -5, streak: 'x', bestStreak: null, lastDay: 'yesterday' })).toEqual({ xp: 0, streak: 0, bestStreak: 0 });
    expect(parseLegacyProfile({ xp: 10.9, streak: 7, bestStreak: 2 })).toEqual({ xp: 10, streak: 7, bestStreak: 7 });
    expect(parseLegacyProfile([1, 2])).toBeUndefined();
    expect(parseLegacyProfile(null)).toBeUndefined();
  });

  it('scores: main records of real game ids', () => {
    expect(
      parseLegacyScores({
        snake: { best: 412, plays: 31, wins: 0, losses: 0, draws: 0 },
        chess: { plays: '8', wins: 3.7, losses: -4, draws: Number.NaN },
        'sudoku-easy': { best: 95, plays: 4 },
        '../evil': { plays: 5 },
        merge: 12,
      }),
    ).toEqual({ snake: { best: 412, plays: 31, wins: 0, losses: 0, draws: 0 }, chess: { plays: 0, wins: 3, losses: 0, draws: 0 } });
    expect(parseLegacyScores('nope')).toEqual({});
  });

  it('the terminal command: plain words only', () => {
    expect(parseLegacyTerminal({ terminalCommand: '  alacritty -e ' })).toBe('alacritty -e');
    expect(parseLegacyTerminal({ terminalCommand: 'wezterm start --' })).toBe('wezterm start --');
    expect(parseLegacyTerminal({ terminalCommand: '' })).toBeUndefined();
    expect(parseLegacyTerminal({ terminalCommand: 'xterm -e; rm -rf ~' })).toBeUndefined();
    expect(parseLegacyTerminal({ terminalCommand: '$(curl evil)' })).toBeUndefined();
    expect(parseLegacyTerminal({ terminalCommand: 7 })).toBeUndefined();
    expect(parseLegacyTerminal(undefined)).toBeUndefined();
  });

  it('the plan keeps the level and moves the XP to the new curve', () => {
    const plan = planLegacyImport({ profile: { xp: 12_990, streak: 4, bestStreak: 11, lastDay: '2026-12-18' }, scores: parseLegacyScores({ snake: { best: 412, plays: 31 }, chess: { plays: 8, wins: 3, losses: 4, draws: 1 }, sudoku: { best: 95, plays: 4 } }), terminalCommand: 'alacritty -e' });
    expect(plan.level).toBe(25);
    expect(plan.sourceXp).toBe(12_990);
    // Half way through level 25 stays half way: 10 480 + 300.
    expect(plan.xp).toBe(10_780);
    expect(levelFor(plan.xp)).toEqual({ level: 25, into: 300, need: 600 });
    expect(plan.games).toEqual({ chess: { wins: 3, losses: 4, draws: 1 } });
    // A best that is a time (lower is better) stays behind; the plays come along.
    expect(plan.stats).toEqual({ snake: { plays: 31, best: 412 }, chess: { plays: 8 }, sudoku: { plays: 4 } });
    expect(plan.streak).toEqual({ current: 4, best: 11, lastDay: '2026-12-18' });
    expect(plan.terminal).toEqual(['alacritty', '-e', '{}']);
    expect(planLegacyImport({ scores: {} })).toEqual({ xp: 0, sourceXp: 0, level: 1, games: {}, stats: {} });
  });
});

describe('migrating a seeded 0.2 home', () => {
  it('imports once, with a backup, and leaves the old home exactly as it was', async () => {
    seedLegacy();
    const before = fingerprint(legacy);
    const s = await openStores();
    const result = await s.run();
    expect(result).toEqual({
      status: 'imported',
      level: 25,
      xp: 10_780,
      games: 4,
      backup: join(paths.store, 'claude-game-0.2'),
      files: ['profile.json', 'scores.json', 'config.json'],
      settings: ['terminalCommand'],
    });

    // The duck: level 25 kept, XP on the new curve, still an egg (the player names it), no banner owed.
    const duck = s.duck.get();
    expect(duck.xp).toBe(10_780);
    expect(levelOf(duck)).toBe(25);
    expect(duck.duck).toBeUndefined();
    expect(duck.celebrated).toBe(25);
    expect(duck.games).toEqual({ chess: { wins: 3, losses: 4, draws: 1, finishes: 0, bests: 0, xp: 0 } });
    expect(duck.imports).toEqual({ [LEGACY_IMPORT_ID]: { at: NOW, level: 25, xp: 12_990, games: 1 } });
    expect(duck.tally.imported).toBe(10_780);
    expect(duck.later.streak).toEqual({ current: 4, best: 11, lastDay: '2026-12-18' });

    // The library: plays and bests per game, sub-records and junk ids left behind.
    expect(s.library.stats('snake')).toEqual({ plays: 31, best: 412 });
    expect(s.library.stats('cloud-hopper')).toEqual({ plays: 9, best: 18 });
    expect(s.library.stats('chess')).toEqual({ plays: 8 });
    expect(s.library.stats('sudoku')).toEqual({ plays: 4 });
    expect(s.library.stats('sudoku-easy')).toBeUndefined();
    expect(s.library.shelfContext().recent).toEqual([]);

    // The terminal command became the hub's terminal setting.
    expect(s.settings.get().hub.terminal).toEqual({ kind: 'argv', argv: ['alacritty', '-e', '{}'] });

    // The backup: the three files byte for byte, private, inside the Shellduck home.
    const backup = join(paths.store, 'claude-game-0.2');
    expect(readdirSync(backup).sort()).toEqual(['config.json', 'profile.json', 'scores.json']);
    for (const name of ['profile.json', 'scores.json', 'config.json']) {
      expect(readFileSync(join(backup, name)).equals(readFileSync(join(legacy, name)))).toBe(true);
      if (process.platform !== 'win32') expect(statSync(join(backup, name)).mode & 0o777).toBe(0o600);
    }
    if (process.platform !== 'win32') expect(statSync(backup).mode & 0o777).toBe(0o700);

    // It is on disk already (the hub does not wait for a debounce to call the import done).
    expect(JSON.parse(readFileSync(join(paths.store, 'duck.json'), 'utf8'))).toMatchObject({ v: 1, xp: 10_780, imports: { [LEGACY_IMPORT_ID]: { level: 25 } } });
    expect(JSON.parse(readFileSync(join(paths.store, 'library.json'), 'utf8'))).toMatchObject({ v: 1, imports: [LEGACY_IMPORT_ID], stats: { snake: { plays: 31, best: 412 } } });

    // The old home: not one byte, name or timestamp changed.
    expect(fingerprint(legacy)).toEqual(before);
    // And nothing was written anywhere but the Shellduck home.
    for (const target of s.targets) expect(isInside(paths.home, target), target).toBe(true);
    expect(readdirSync(home).sort()).toEqual(['.claude-game', process.platform === 'win32' ? 'AppData' : '.ducky']);
    expect(readdirSync(root)).toEqual(['home']);
  });

  it('is idempotent: a second run, and a run after a hub restart, change nothing', async () => {
    seedLegacy();
    const first = await openStores();
    expect((await first.run()).status).toBe('imported');
    const duckBytes = readFileSync(join(paths.store, 'duck.json'), 'utf8');
    const libraryBytes = readFileSync(join(paths.store, 'library.json'), 'utf8');
    const written = first.targets.length;
    expect(await first.run()).toEqual({ status: 'done-before' });
    expect(await first.run()).toEqual({ status: 'done-before' });
    expect(first.targets).toHaveLength(written);
    await first.close();

    // The old home moved on meanwhile (a classic game was played): the import still ran once.
    writeFileSync(join(legacy, 'profile.json'), JSON.stringify({ xp: 99_999, streak: 9, bestStreak: 9 }));
    const second = await openStores();
    expect(await second.run()).toEqual({ status: 'done-before' });
    expect(second.targets).toEqual([]);
    expect(second.duck.get().xp).toBe(10_780);
    expect(second.library.stats('snake')).toEqual({ plays: 31, best: 412 });
    await second.close();
    expect(readFileSync(join(paths.store, 'duck.json'), 'utf8')).toBe(duckBytes);
    expect(readFileSync(join(paths.store, 'library.json'), 'utf8')).toBe(libraryBytes);
    // The backup still holds what was imported, not what the old home says now.
    expect(JSON.parse(readFileSync(join(paths.store, 'claude-game-0.2', 'profile.json'), 'utf8'))).toMatchObject({ xp: 12_990 });
  });

  it('the result shows in Profile: the view of the migrated duck', async () => {
    seedLegacy();
    const s = await openStores();
    await s.run();
    const progress = createDuckProgress({ store: s.duck, now: () => NOW, day: () => '2026-12-20' });
    expect(progress.view()).toMatchObject({ hatched: false, level: 25, xp: 300, xpToNext: 600, totalXp: 10_780, imported: { level: 25, games: 1 } });
    expect(progress.view().levelUp).toBeUndefined();
    // Hatching keeps the imported level: a Grown duck from its first day here.
    expect(progress.hatch('Pip', 'mallard')).toBe(true);
    expect(progress.view()).toMatchObject({ hatched: true, name: 'Pip', level: 25, stage: 'Grown', stageId: 'grown' });
    expect(progress.view().levelUp).toBeUndefined();
    expect(progress.view().games.chess).toMatchObject({ wins: 3, losses: 4, draws: 1 });
    progress.dispose();
  });

  it('adds to what was already earned in the hub instead of replacing it', async () => {
    seedLegacy();
    const s = await openStores();
    s.duck.update((f) => applyResult(hatch(f, 'Waddles', 'cayuga', NOW), { gameId: 'chess', outcome: 'win', award: awardFor({ outcome: 'win', playsToday: 0 }), day: '2026-12-20' }));
    s.library.played('snake');
    s.library.score('snake', 500);
    s.library.played('chess');
    await s.run();
    expect(s.duck.get().duck?.name).toBe('Waddles');
    expect(s.duck.get().xp).toBe(10_780 + 30);
    expect(s.duck.get().games.chess).toEqual({ wins: 4, losses: 4, draws: 1, finishes: 0, bests: 0, xp: 30 });
    // Plays add up; the higher best wins.
    expect(s.library.stats('snake')).toEqual({ plays: 32, best: 500 });
    expect(s.library.stats('chess')).toEqual({ plays: 9 });
    expect(s.library.shelfContext().recent).toEqual(['chess', 'snake']);
    // Levels the import brought are not announced one by one.
    expect(createDuckProgress({ store: s.duck, now: () => NOW }).view().levelUp).toBeUndefined();
  });

  it('a terminal the player already chose in the hub is not replaced', async () => {
    seedLegacy();
    const settings = fakeSettings(applySettingsPatch(DEFAULT_SETTINGS, { hub: { terminal: { kind: 'adapter', id: 'ghostty' } } }).settings);
    const s = await openStores(settings);
    const result = await s.run();
    expect(result).toMatchObject({ status: 'imported', settings: [] });
    expect(s.settings.get().hub.terminal).toEqual({ kind: 'adapter', id: 'ghostty' });
  });

  it('reads CLAUDE_GAME_HOME when the 0.2 home was somewhere else', async () => {
    const elsewhere = join(root, 'home', 'games-data');
    seedLegacy(elsewhere);
    const s = await openStores();
    expect((await s.run({ HOME: home, CLAUDE_GAME_HOME: elsewhere })).status).toBe('imported');
    expect(s.duck.get().xp).toBe(10_780);
  });

  it('after a crash half way, the missing half is completed and nothing counts twice', async () => {
    seedLegacy();
    // The library half landed, the duck half did not (the hub died between the two writes).
    const first = await openStores();
    first.library.mergeStats({ snake: { plays: 31, best: 412 } }, LEGACY_IMPORT_ID);
    await first.close();
    const second = await openStores();
    const result = await second.run();
    expect(result).toMatchObject({ status: 'imported', level: 25, xp: 10_780 });
    expect(second.library.stats('snake')).toEqual({ plays: 31, best: 412 });
    expect(second.duck.get().xp).toBe(10_780);
    expect(await second.run()).toEqual({ status: 'done-before' });
    await second.close();

    // The other way round: the duck half landed, the library half did not.
    rmSync(join(paths.store, 'library.json'));
    const third = await openStores();
    expect(third.library.imported(LEGACY_IMPORT_ID)).toBe(false);
    const healed = await third.run();
    expect(healed).toMatchObject({ status: 'imported', xp: 0 });
    expect(third.duck.get().xp).toBe(10_780);
    expect(third.library.stats('snake')).toEqual({ plays: 31, best: 412 });
    expect(third.library.stats('chess')).toEqual({ plays: 8 });
  });
});

describe('when there is nothing to import, or it cannot be done safely', () => {
  it('no 0.2 home: nothing happens and nothing is written', async () => {
    const s = await openStores();
    expect(await s.run()).toEqual({ status: 'none' });
    expect(await s.run({})).toEqual({ status: 'none' });
    expect(s.targets).toEqual([]);
    expect(readdirSync(paths.store)).toEqual([]);
    expect(existsSync(legacy)).toBe(false);
  });

  it('a 0.2 home with none of the three files: nothing happens, and it is looked at again next time', async () => {
    mkdirSync(join(legacy, 'sessions'), { recursive: true });
    const s = await openStores();
    expect(await s.run()).toEqual({ status: 'none' });
    expect(s.duck.get().imports).toEqual({});
    seedLegacy();
    expect((await s.run()).status).toBe('imported');
  });

  it('damaged 0.2 files import as far as they can be read, and are backed up as they are', async () => {
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'profile.json'), '{"xp": 21');
    writeFileSync(join(legacy, 'scores.json'), JSON.stringify({ snake: { best: 7, plays: 2 } }));
    mkdirSync(join(legacy, 'config.json'));
    const before = fingerprint(legacy);
    const s = await openStores();
    const result = await s.run();
    expect(result).toMatchObject({ status: 'imported', level: 1, xp: 0, games: 1, files: ['profile.json', 'scores.json'], settings: [] });
    expect(s.library.stats('snake')).toEqual({ plays: 2, best: 7 });
    expect(readFileSync(join(paths.store, 'claude-game-0.2', 'profile.json'), 'utf8')).toBe('{"xp": 21');
    expect(s.settings.get().hub.terminal).toEqual({ kind: 'auto' });
    expect(fingerprint(legacy)).toEqual(before);
  });

  it('absurd numbers never break the duck', async () => {
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'profile.json'), JSON.stringify({ xp: 1e308, streak: -4, bestStreak: 'many' }));
    writeFileSync(join(legacy, 'scores.json'), JSON.stringify({ snake: { best: 1e308, plays: 1e30, wins: -1 } }));
    const s = await openStores();
    expect((await s.run()).status).toBe('imported');
    expect(levelOf(s.duck.get())).toBe(999);
    expect(Number.isSafeInteger(s.duck.get().xp)).toBe(true);
    expect(Number.isFinite(s.library.stats('snake')!.plays)).toBe(true);
  });

  it('a duck file from a newer build is not imported into: skipped, nothing written, nothing lost', async () => {
    seedLegacy();
    const newer = JSON.stringify({ v: 9, xp: 500, duck: { name: 'Future', breed: 'pekin', hatchedAt: 1 } });
    writeFileSync(join(paths.store, 'duck.json'), newer);
    const before = fingerprint(legacy);
    const s = await openStores();
    const result = await s.run();
    expect(result.status).toBe('skipped');
    expect((result as { why: string }).why).toContain('written by a newer Shellduck (v9)');
    expect(s.targets).toEqual([]);
    expect(s.library.imported(LEGACY_IMPORT_ID)).toBe(false);
    await s.close();
    expect(readFileSync(join(paths.store, 'duck.json'), 'utf8')).toBe(newer);
    expect(existsSync(join(paths.store, 'claude-game-0.2'))).toBe(false);
    expect(fingerprint(legacy)).toEqual(before);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('no backup, no import: a store that cannot take the copies is left alone', async () => {
    seedLegacy();
    const s = await openStores();
    chmodSync(paths.store, 0o500);
    try {
      const result = await s.run();
      expect(result.status).toBe('skipped');
      expect((result as { why: string }).why).toContain('the backup of the 0.2 files could not be written');
      expect(s.duck.get().xp).toBe(0);
      expect(s.duck.get().imports).toEqual({});
      expect(s.library.imported(LEGACY_IMPORT_ID)).toBe(false);
    } finally {
      chmodSync(paths.store, 0o700);
    }
    // Once the store is writable again the import runs.
    expect((await s.run()).status).toBe('imported');
  });

  it('a 0.2 home that points into the backup itself is no source', async () => {
    seedLegacy();
    const s = await openStores();
    await s.run();
    const fresh = await importLegacyHome({ legacyDir: join(paths.store, 'claude-game-0.2'), paths, duck: { ...s.duck, get: () => ({ ...s.duck.get(), imports: {} }), readOnly: undefined }, library: s.library, writer: createAtomicWriter(), now: () => NOW });
    expect(fresh).toEqual({ status: 'none' });
  });

  it('never throws, whatever the stores do', async () => {
    seedLegacy();
    const s = await openStores();
    const result = await importLegacyHome({
      legacyDir: legacy,
      paths,
      duck: {
        get: () => s.duck.get(),
        update() {
          throw new Error('store exploded');
        },
        flush: () => Promise.resolve(),
        readOnly: undefined,
      },
      library: s.library,
      writer: createAtomicWriter(),
      now: () => NOW,
    });
    expect(result).toEqual({ status: 'skipped', why: 'store exploded' });
  });
});
