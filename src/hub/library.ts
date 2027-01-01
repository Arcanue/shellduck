/**
 * The game library (app.ts `GameLibrary`) over `<home>/store/library.json` and `<home>/saves/`:
 * favourites, recently played, play counts, best scores and the Continue shelf. Part of the
 * single-writer store (src/hub/store): the hub is the only writer of both places (DECISIONS.md).
 *
 * - `store/library.json` (v1): `{ v, favorites, recent, stats: { [id]: { plays, best?, lastPlayed? } } }`,
 *   one versioned store file (store/versioned.ts): written atomically and debounced, a damaged file
 *   set aside and started fresh, a file from a newer build used read-only and never rewritten. Keys
 *   this build does not know are written back as found.
 * - `saves/<id>.json` (v1): one Continue snapshot per game (`ContinueSave`), of every game: a
 *   run is never dropped to make room for another. Every engine game with `serialize` can be saved,
 *   so switching games keeps each run. One that cannot be written (a full disk) is kept in memory,
 *   can be continued like any other, and is written when the library closes. A save from another `simAbi` or `saveVersion` is outdated: the game could not restore
 *   it, so it is set aside as `saves/<id>.outdated.json` when its game launches, and so is one that
 *   cannot be read (`saves/<id>.unreadable.json`); neither is deleted. A name that an earlier
 *   set-aside save of the game already has is never reused: the later one gets the time in its name
 *   (`<id>.outdated-<time>.json`), so every save set aside stays on disk. The caller hears why
 *   (`loadContinue`'s `onDrop`) and tells the player (game-host.ts toasts).
 *
 * **Plays are runs, not launches.** `plays` counts the runs of a game the player began, each once:
 * - a run the hub sees begin (a fresh start, a restart from the pause menu, a classic game's launch)
 *   is counted there and then (`played`);
 * - a run that is saved and continued is the play it already was (`continued`), however often it is
 *   saved and whichever hub start continues it;
 * - a run that began inside the game (its own "play again" after a result), which the hub cannot
 *   see begin, is counted when it ends (`finished`). Whether the run in a save is counted yet
 *   travels in the save (`ContinueSave.counted`), so it is neither lost nor doubled.
 * Launching alone counts nothing (`launched`: Recent and the time only).
 */

import { readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { JsonValue } from '../engine/contracts/index.js';
import type { AtomicWriter, SudocadePaths, GameLibrary, SavedOpponent, ShelfContext } from './contracts/index.js';
import { readJsonFile } from './home/index.js';
import { openStoreFile, type StoreSpec } from './store/versioned.js';

export type { SavedOpponent } from './contracts/index.js';

/** The library file's name under `store/`. */
export const LIBRARY_FILE = 'library.json';
/** Most recent games kept. */
export const RECENT_MAX = 20;
/** Most favourites kept. */
export const FAVORITES_MAX = 64;
/** Largest save file read. */
export const MAX_SAVE_BYTES = 256 * 1024;
/** Debounce for library writes. */
export const LIBRARY_DEBOUNCE_MS = 250;

const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const isGameId = (v: unknown): v is string => typeof v === 'string' && v.length <= 32 && GAME_ID.test(v);

/** Per-game numbers. */
export interface GameStats {
  /** Runs of the game the player began, each counted once (see the file comment); imported plays are added. */
  readonly plays: number;
  readonly best?: number;
  /** Epoch ms of the last launch. */
  readonly lastPlayed?: number;
}

/** `store/library.json`. */
export interface LibraryFile {
  readonly v: 1;
  readonly favorites: readonly string[];
  readonly recent: readonly string[];
  readonly stats: Readonly<Record<string, GameStats>>;
  /** One-time imports whose numbers are already in `stats` (store/legacy.ts). */
  readonly imports?: readonly string[];
  /** Keys this build does not know, written back untouched. */
  readonly extra?: Readonly<Record<string, JsonValue>>;
}

/** `saves/<id>.json`: a Continue snapshot (engine `GameSession.serialize`). */
export interface ContinueSave {
  readonly v: 1;
  readonly gameId: string;
  readonly simAbi: string;
  readonly saveVersion: number;
  readonly seed: number;
  /** Steps the match had completed. */
  readonly frame: number;
  readonly savedAt: number;
  readonly data: JsonValue;
  /**
   * The player's best score before this run started (null: there was none). A run counts as a
   * personal best against this, however often it is saved and continued. Absent in older saves.
   */
  readonly bestBefore?: number | null;
  /**
   * False when the run in this save is not in the play count yet: it began inside the game after an
   * earlier run had ended, and is counted when it ends. Set by the library when it writes the save;
   * absent for a run that is counted already (and in older saves).
   */
  readonly counted?: false;
  /**
   * Who held the opponent's seat when the run was saved (a game that seats an AI): the run continues
   * against the same one, whatever the opponent settings say by then. Absent: the settings decide
   * (a game without such a seat, and older saves).
   */
  readonly opponent?: SavedOpponent;
}

/** A saved opponent from untrusted JSON, or undefined. */
function parseSavedOpponent(value: unknown): SavedOpponent | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  // The same ids as the opponent settings (src/hub/contracts/settings.ts).
  if (typeof o.provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(o.provider)) return undefined;
  if (o.level !== 'easy' && o.level !== 'normal' && o.level !== 'hard') return undefined;
  if (o.model !== undefined && (typeof o.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(o.model))) return undefined;
  return { provider: o.provider, level: o.level, ...(typeof o.model === 'string' ? { model: o.model } : {}) };
}

/** Why `loadContinue` set a save aside instead of returning it: from another game version, or unreadable. */
export type ContinueDropReason = 'stale' | 'unreadable';

/** How many names are tried for a save set aside within the same second (`…-2`, `…-3`). */
const ASIDE_NAME_TRIES = 100;

/** `2026-12-20T155749Z` for a file name (as store/versioned.ts names a damaged file). */
function asideStamp(ms: number): string {
  const iso = new Date(Number.isFinite(ms) ? ms : 0).toISOString();
  return `${iso.slice(0, 10)}T${iso.slice(11, 19).replace(/:/g, '')}Z`;
}

/**
 * The file a save is set aside as, beside the saves (never picked up as a save: its name is no game
 * id). With `at` (epoch ms) the name carries the time, for a game that has a set-aside save under
 * the plain name already; `n` (2 or more) tells two of the same second apart.
 */
export function asideSaveName(gameId: string, why: ContinueDropReason, at?: number, n?: number): string {
  const word = why === 'stale' ? 'outdated' : 'unreadable';
  return at === undefined ? `${gameId}.${word}.json` : `${gameId}.${word}-${asideStamp(at)}${n !== undefined && n > 1 ? `-${n}` : ''}.json`;
}

/** Numbers of a game brought in by an import (`mergeStats`). */
export interface ImportedStats {
  readonly plays?: number;
  readonly best?: number;
}

/** The library the host uses: the shell's view plus the writes. */
export interface HubGameLibrary extends GameLibrary {
  setFavorite(gameId: string, on: boolean): void;
  /** A game was launched: it moves to the front of Recent. Counts no play: a launch may continue a saved run. */
  launched(gameId: string): void;
  /**
   * A new run of the game began where the hub can see it (a fresh start, a restart from the pause
   * menu, a classic game's launch): counts a play and moves the game to the front of Recent.
   */
  played(gameId: string): void;
  /** The run in `save` is on again: the play it was when it was saved, so nothing is counted. */
  continued(save: Pick<ContinueSave, 'gameId' | 'counted'>): void;
  /**
   * The run of the game that is on ended with a result. A run that began inside the game (its own
   * "play again"), which nobody counted yet, is counted now; what follows is a new run.
   */
  finished(gameId: string): void;
  /** A score the local player reached (keeps the best). */
  score(gameId: string, score: number): void;
  /** The most recently played game other than `except`. */
  lastPlayed(except?: string): string | undefined;
  /**
   * Writes a Continue snapshot (replacing this game's previous one). Whether its run is in the play
   * count yet is written with it (`ContinueSave.counted`). Rejects when it could not be written: the
   * run is then kept in memory (it can be continued while the hub is open) and written by `close`.
   */
  saveContinue(save: ContinueSave): Promise<void>;
  /** Tries again for every run kept in memory because it could not be written; the games still not on disk. */
  retrySaves(): Promise<readonly string[]>;
  /**
   * The game's snapshot if it still fits `meta` (`simAbi`, `saveVersion`). An outdated one (another
   * version) or an unreadable one is set aside (`asideSaveName`; no earlier set-aside save is ever
   * replaced), and `onDrop` hears why.
   */
  loadContinue(gameId: string, meta: { readonly simAbi: string; readonly saveVersion: number }, onDrop?: (why: ContinueDropReason) => void): Promise<ContinueSave | undefined>;
  /** Removes the game's snapshot: it was restored, or the player chose to start fresh or quit without saving. */
  dropContinue(gameId: string): Promise<void>;
  /** Sets the game's snapshot aside instead of removing it (the game could not restore it). */
  setAsideContinue(gameId: string, why: ContinueDropReason): Promise<void>;
  /**
   * Adds imported numbers, once per `importId`: plays are added, the best is kept when it is higher.
   * Recent and favourites stay. False when that import was merged before (nothing changes).
   */
  mergeStats(stats: Readonly<Record<string, ImportedStats>>, importId: string): boolean;
  /** Whether the import `importId` is already in the numbers. */
  imported(importId: string): boolean;
  /** Why changes to the library are not saved, when they are not (a newer or unusable file). */
  readonly readOnly: string | undefined;
  /** What is wrong with the library file now. */
  problems(): readonly string[];
  /** Writes pending changes now. */
  flush(): Promise<void>;
  /** Flushes and stops writing. */
  close(): Promise<void>;
}

/** What the library needs. */
export interface LibraryDeps {
  /** `home`, when given, is the directory every write must stay inside. */
  readonly paths: Pick<SudocadePaths, 'store' | 'saves'> & Partial<Pick<SudocadePaths, 'home'>>;
  readonly writer: AtomicWriter;
  readonly now: () => number;
  readonly log?: (message: string) => void;
  readonly debounceMs?: number;
}

const LIBRARY_KEYS = new Set(['v', 'favorites', 'recent', 'stats', 'imports']);

/** A library file from untrusted JSON (anything unreadable becomes empty). */
export function parseLibraryFile(value: unknown): LibraryFile {
  const empty: LibraryFile = { v: 1, favorites: [], recent: [], stats: {} };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return empty;
  const o = value as Record<string, unknown>;
  if (o.v !== 1) return empty;
  const ids = (list: unknown, max: number): string[] => (Array.isArray(list) ? [...new Set(list.filter(isGameId))].slice(0, max) : []);
  const stats: Record<string, GameStats> = {};
  if (o.stats !== null && typeof o.stats === 'object' && !Array.isArray(o.stats)) {
    for (const [id, raw] of Object.entries(o.stats as Record<string, unknown>).slice(0, 256)) {
      if (!isGameId(id) || raw === null || typeof raw !== 'object') continue;
      const s = raw as Record<string, unknown>;
      const plays = typeof s.plays === 'number' && Number.isSafeInteger(s.plays) && s.plays >= 0 ? s.plays : 0;
      stats[id] = {
        plays,
        ...(typeof s.best === 'number' && Number.isFinite(s.best) ? { best: s.best } : {}),
        ...(typeof s.lastPlayed === 'number' && Number.isFinite(s.lastPlayed) ? { lastPlayed: s.lastPlayed } : {}),
      };
    }
  }
  const extra: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(o)) if (!LIBRARY_KEYS.has(k) && v !== undefined) extra[k] = v as JsonValue;
  const imports = Array.isArray(o.imports) ? [...new Set(o.imports.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64))].slice(0, 16) : [];
  return { v: 1, favorites: ids(o.favorites, FAVORITES_MAX), recent: ids(o.recent, RECENT_MAX), stats, ...(imports.length > 0 ? { imports } : {}), ...(Object.keys(extra).length > 0 ? { extra } : {}) };
}

/** How `store/library.json` is read and written (store/versioned.ts). */
export const LIBRARY_SPEC: StoreSpec<LibraryFile> = {
  version: 1,
  empty: () => ({ v: 1, favorites: [], recent: [], stats: {} }),
  // A file with a `v` and none of the library's keys beside others is some other file.
  parse: (raw) => (Object.keys(raw).some((k) => k !== 'v') && !('favorites' in raw) && !('recent' in raw) && !('stats' in raw) ? undefined : parseLibraryFile({ ...raw, v: 1 })),
  serialize: (file) => ({ ...file.extra, favorites: file.favorites, recent: file.recent, stats: file.stats, ...(file.imports !== undefined && file.imports.length > 0 ? { imports: file.imports } : {}) }),
};

/** A Continue save from untrusted JSON, or undefined. */
export function parseContinueSave(value: unknown, gameId: string): ContinueSave | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (o.v !== 1 || o.gameId !== gameId || typeof o.simAbi !== 'string' || typeof o.saveVersion !== 'number') return undefined;
  if (typeof o.seed !== 'number' || !Number.isSafeInteger(o.seed) || typeof o.frame !== 'number' || !Number.isSafeInteger(o.frame) || o.frame < 0) return undefined;
  if (typeof o.savedAt !== 'number' || !Number.isFinite(o.savedAt) || !('data' in o) || o.data === undefined) return undefined;
  const bestBefore = o.bestBefore === null ? null : typeof o.bestBefore === 'number' && Number.isFinite(o.bestBefore) ? o.bestBefore : undefined;
  const opponent = parseSavedOpponent(o.opponent);
  return { v: 1, gameId, simAbi: o.simAbi, saveVersion: o.saveVersion, seed: o.seed, frame: o.frame, savedAt: o.savedAt, data: o.data as JsonValue, ...(bestBefore !== undefined ? { bestBefore } : {}), ...(o.counted === false ? { counted: false as const } : {}), ...(opponent !== undefined ? { opponent } : {}) };
}

/** Opens the library (reads the file and lists the saves). Never throws. */
export async function openGameLibrary(deps: LibraryDeps): Promise<HubGameLibrary> {
  const log = (m: string): void => {
    try {
      deps.log?.(m);
    } catch {
      // Logging is best effort.
    }
  };
  const store = await openStoreFile(join(deps.paths.store, LIBRARY_FILE), LIBRARY_SPEC, {
    writer: deps.writer,
    now: deps.now,
    log,
    ...(deps.debounceMs !== undefined ? { debounceMs: deps.debounceMs } : { debounceMs: LIBRARY_DEBOUNCE_MS }),
    ...(deps.paths.home !== undefined ? { root: deps.paths.home } : {}),
  });
  const data = (): LibraryFile => store.get();

  /** The games with a Continue save, most recent first, and the opponent each run is played against. */
  const saves = new Map<string, SavedOpponent | undefined>();
  /** Saves that could not be written: the only copy of their runs until `close` tries again. */
  const unwritten = new Map<string, ContinueSave>();
  /**
   * Save files that are there but cannot be read (truncated, hand-edited, another format). They are
   * not on the shelf; launching the game sets the file aside and tells the player (loadContinue).
   */
  const unreadable = new Set<string>();
  try {
    const names = await readdir(deps.paths.saves);
    const found: ContinueSave[] = [];
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (!isGameId(id)) continue;
      const r = await readJsonFile(join(deps.paths.saves, name), MAX_SAVE_BYTES);
      const save = r.ok ? parseContinueSave(r.value, id) : undefined;
      if (save !== undefined) found.push(save);
      else if (r.ok || r.reason !== 'missing') unreadable.add(id);
    }
    found.sort((a, b) => b.savedAt - a.savedAt);
    for (const save of found) saves.set(save.gameId, save.opponent);
  } catch {
    // No saves directory yet.
  }

  const listeners = new Set<() => void>();
  let ctx: ShelfContext = shelf();

  function shelf(): ShelfContext {
    const d = data();
    return { favorites: new Set(d.favorites), recent: [...d.recent], continue: [...saves.keys()] };
  }
  /** Tells the shell (the store has scheduled the write when the file changed). */
  function changed(): void {
    ctx = shelf();
    for (const l of [...listeners]) {
      try {
        l();
      } catch {
        // A broken listener must not stop the others.
      }
    }
  }
  /**
   * Whether the run now on in a game is in its play count (see the file comment): true once `played`
   * or a counted save's `continued` said so, false from a result on until the next run is counted.
   */
  const counted = new Map<string, boolean>();
  /** The game goes to the front of Recent, with the time; `plays` more plays are counted. */
  function touch(gameId: string, plays: 0 | 1): void {
    store.update((f) => {
      const prev = f.stats[gameId];
      return {
        ...f,
        recent: [gameId, ...f.recent.filter((r) => r !== gameId)].slice(0, RECENT_MAX),
        stats: { ...f.stats, [gameId]: { ...prev, plays: (prev?.plays ?? 0) + plays, lastPlayed: deps.now() } },
      };
    });
    changed();
  }
  const savePath = (id: string): string => join(deps.paths.saves, `${id}.json`);
  const exists = (path: string): Promise<boolean> =>
    stat(path).then(
      () => true,
      () => false,
    );
  /**
   * The name a save is set aside under: the plain one, or, when an earlier set-aside save of the game
   * has that, one with the time in it. A rename replaces what is there, so a name in use is never
   * picked (the hub is the only writer of this folder). Undefined when every name tried is taken.
   */
  async function asideName(gameId: string, why: ContinueDropReason): Promise<string | undefined> {
    const plain = asideSaveName(gameId, why);
    if (!(await exists(join(deps.paths.saves, plain)))) return plain;
    const at = deps.now();
    for (let n = 1; n < ASIDE_NAME_TRIES; n++) {
      const name = asideSaveName(gameId, why, at, n);
      if (!(await exists(join(deps.paths.saves, name)))) return name;
    }
    return undefined;
  }
  /** Moves a save out of the way, keeping it; when it cannot be moved it is removed, so the game can start. */
  async function setAside(gameId: string, why: ContinueDropReason): Promise<void> {
    try {
      if (!(await exists(savePath(gameId)))) return;
      const name = await asideName(gameId, why);
      if (name === undefined) {
        // Never at the cost of a save set aside before: the file stays, and the game starts fresh without it.
        log(`library: no free name to set the save of ${gameId} aside under; it stays where it is`);
        return;
      }
      await rename(savePath(gameId), join(deps.paths.saves, name));
      log(`library: the ${why === 'stale' ? 'outdated' : 'unreadable'} save of ${gameId} was set aside as ${name}`);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'ENOENT') return;
      log(`library: could not set the save of ${gameId} aside (${error instanceof Error ? error.message : String(error)}); removing it`);
      await rm(savePath(gameId), { force: true, recursive: true }).catch(() => undefined);
    }
  }

  async function retrySaves(): Promise<readonly string[]> {
    for (const [id, save] of [...unwritten]) {
      try {
        await deps.writer.writeJson(savePath(id), save);
        if (unwritten.get(id) === save) unwritten.delete(id);
      } catch (error) {
        log(`the save of ${id} is not on disk: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return [...unwritten.keys()];
  }

  return {
    shelfContext: () => ctx,
    savedOpponent: (gameId) => saves.get(gameId),
    stats(gameId) {
      const s = data().stats[gameId];
      // Launched and never played (the launch did not get as far as a run): no numbers yet.
      if (s === undefined || (s.plays === 0 && s.best === undefined)) return undefined;
      return { plays: s.plays, ...(s.best !== undefined ? { best: s.best } : {}) };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setFavorite(gameId, on) {
      if (!isGameId(gameId)) return;
      const d = data();
      const has = d.favorites.includes(gameId);
      if (has === on) return;
      store.update((f) => ({ ...f, favorites: on ? [...f.favorites, gameId].slice(-FAVORITES_MAX) : f.favorites.filter((x) => x !== gameId) }));
      changed();
    },
    launched(gameId) {
      if (!isGameId(gameId)) return;
      touch(gameId, 0);
    },
    played(gameId) {
      if (!isGameId(gameId)) return;
      counted.set(gameId, true);
      touch(gameId, 1);
    },
    continued(save) {
      if (!isGameId(save.gameId)) return;
      counted.set(save.gameId, save.counted !== false);
    },
    finished(gameId) {
      if (!isGameId(gameId)) return;
      const was = counted.get(gameId);
      // Whatever the game runs next is a new run, and nobody has counted that one.
      counted.set(gameId, false);
      if (was === true) return;
      store.update((f) => ({ ...f, stats: { ...f.stats, [gameId]: { ...f.stats[gameId], plays: (f.stats[gameId]?.plays ?? 0) + 1 } } }));
      changed();
    },
    score(gameId, score) {
      if (!isGameId(gameId) || !Number.isFinite(score)) return;
      const prev = data().stats[gameId] ?? { plays: 0 };
      if (prev.best !== undefined && prev.best >= score) return;
      store.update((f) => ({ ...f, stats: { ...f.stats, [gameId]: { ...(f.stats[gameId] ?? { plays: 0 }), best: score } } }));
      changed();
    },
    lastPlayed(except) {
      return data().recent.find((id) => id !== except);
    },
    mergeStats(stats, importId) {
      if (importId === '' || importId.length > 64 || (data().imports ?? []).includes(importId)) return false;
      store.update((f) => {
        const next: Record<string, GameStats> = { ...f.stats };
        for (const [id, add] of Object.entries(stats).slice(0, 256)) {
          if (!isGameId(id)) continue;
          const prev = next[id] ?? { plays: 0 };
          const plays = typeof add.plays === 'number' && Number.isSafeInteger(add.plays) && add.plays > 0 ? add.plays : 0;
          const best = typeof add.best === 'number' && Number.isFinite(add.best) && (prev.best === undefined || add.best > prev.best) ? add.best : prev.best;
          if (plays === 0 && best === prev.best) continue;
          next[id] = { ...prev, plays: prev.plays + plays, ...(best !== undefined ? { best } : {}) };
        }
        return { ...f, stats: next, imports: [...(f.imports ?? []), importId] };
      });
      changed();
      return true;
    },
    imported: (importId) => (data().imports ?? []).includes(importId),
    async saveContinue(save) {
      if (!isGameId(save.gameId)) return;
      // What the library knows of the run goes first; without it (no run was reported) the save says.
      const run = counted.get(save.gameId);
      const { counted: said, ...rest } = save;
      const file: ContinueSave = (run ?? (said !== false)) ? rest : { ...rest, counted: false };
      let failed: { readonly error: unknown } | undefined;
      try {
        await deps.writer.writeJson(savePath(save.gameId), file);
        unwritten.delete(save.gameId);
        unreadable.delete(save.gameId);
      } catch (error) {
        failed = { error };
        unwritten.set(save.gameId, file);
      }
      saves.delete(save.gameId);
      const ordered = [...saves];
      saves.clear();
      saves.set(save.gameId, save.opponent);
      for (const [id, opponent] of ordered) saves.set(id, opponent);
      changed();
      if (failed !== undefined) throw failed.error;
    },
    retrySaves,
    async loadContinue(gameId, meta, onDrop) {
      if (!isGameId(gameId)) return undefined;
      const tell = (why: ContinueDropReason): void => {
        try {
          onDrop?.(why);
        } catch {
          // The caller's notice is best effort.
        }
      };
      if (!saves.has(gameId)) {
        if (!unreadable.delete(gameId)) return undefined;
        await setAside(gameId, 'unreadable');
        tell('unreadable');
        return undefined;
      }
      const kept = unwritten.get(gameId);
      const r = kept === undefined ? await readJsonFile(savePath(gameId), MAX_SAVE_BYTES) : undefined;
      const save = kept ?? (r?.ok === true ? parseContinueSave(r.value, gameId) : undefined);
      if (save !== undefined && save.simAbi === meta.simAbi && save.saveVersion === meta.saveVersion) return save;
      const why: ContinueDropReason = save === undefined ? 'unreadable' : 'stale';
      saves.delete(gameId);
      changed();
      await setAside(gameId, why);
      tell(why);
      return undefined;
    },
    async dropContinue(gameId) {
      if (!isGameId(gameId)) return;
      if (unreadable.delete(gameId)) await rm(savePath(gameId), { force: true }).catch(() => undefined);
      if (!saves.has(gameId)) return;
      saves.delete(gameId);
      unwritten.delete(gameId);
      await rm(savePath(gameId), { force: true }).catch(() => undefined);
      changed();
    },
    async setAsideContinue(gameId, why) {
      if (!isGameId(gameId)) return;
      const had = saves.delete(gameId);
      unreadable.delete(gameId);
      unwritten.delete(gameId);
      // The shelf forgets the save at once; the file moves behind it.
      if (had) changed();
      await setAside(gameId, why);
    },
    get readOnly() {
      return store.readOnly;
    },
    problems: () => store.problems(),
    flush: () => store.flush(),
    async close() {
      // The last chance for a run that could not be written before.
      for (const id of await retrySaves()) log(`the save of ${id} is lost`);
      await store.close();
    },
  };
}
