/**
 * One versioned store file under `<home>/store/` (contracts/home.ts: "hub-written, versioned"): the
 * building block of the single-writer store. Progression data has one writer, the hub, and every
 * file of it goes through here.
 *
 * - **Versioned.** Every file carries a numeric `v`. An older file is taken through the step
 *   migrations (n → n+1) once; the file it came from is kept beside it as `<name>.v<n>.bak` before
 *   the migrated one is written. A file from a newer Shellduck is used read-only: what this build
 *   understands of it is shown, changes stay in memory and the file is never rewritten, so a
 *   downgrade cannot destroy it.
 * - **Atomic.** Writes go through the AtomicWriter (temp file, fsync, rename), debounced and one at
 *   a time, so a reader or a crash sees the old file or the new one.
 * - **Never a crash.** A file that cannot be used (truncated, not JSON, the wrong shape, too large,
 *   a migration that fails) is set aside as `<name>.damaged-<time>.json` and the store starts
 *   fresh; if it cannot even be moved, the store runs in memory and leaves the file alone. Opening
 *   never throws.
 * - **Single writer.** One open writer per file in a process: a second open of the same file is
 *   read-only until the first closes. Across processes the hub's socket bind is the lock (hub.md
 *   §14): only the hub opens a store, and everything else reads with `readStoreFile`.
 * - **Inside the home.** Every path written (the file, a backup, a set-aside copy) is beside the
 *   file itself; with `root` given, a file outside it is refused before anything is touched.
 */

import { rename, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';

import type { AtomicWriter, VersionedFile } from '../contracts/index.js';
import { MAX_JSON_FILE_BYTES, readJsonFile, type JsonReadFailure } from '../home/index.js';

/** How long a store waits after a change before it writes. */
export const STORE_DEBOUNCE_MS = 250;

/** A step migration on raw JSON: from version `from` to `from + 1`. */
export interface StoreMigration {
  readonly from: number;
  migrate(raw: Record<string, unknown>): Record<string, unknown>;
}

/** What a store file holds and how it is read and written. */
export interface StoreSpec<T> {
  /** The schema version this build writes (1 or more). */
  readonly version: number;
  /** What a fresh install starts with. */
  empty(): T;
  /**
   * The value of a file of the current version. Lenient about single fields (a bad one falls back
   * to its default) and never throws; undefined when the JSON is not this kind of file at all.
   */
  parse(raw: Record<string, unknown>): T | undefined;
  /** The JSON written for a value (its `v` is set to `version` by the store). */
  serialize(value: T): Record<string, unknown>;
  /** Migrations, one per older version. */
  readonly migrations?: readonly StoreMigration[];
  /** Largest file read (default 1 MiB). */
  readonly maxBytes?: number;
}

/** How a store file was found. */
export type StoreOrigin =
  /** No file yet. */
  | 'fresh'
  /** Read as it is. */
  | 'current'
  /** An older version, migrated in memory and rewritten on the first flush. */
  | 'migrated'
  /** Unusable: moved aside, started fresh. */
  | 'set-aside'
  /** Unusable and it could not be moved: in memory only, the file is left alone. */
  | 'unusable'
  /** From a newer build: read-only. */
  | 'newer'
  /** Another writer in this process has it open: read-only. */
  | 'locked'
  /** The file is outside the store's root: nothing was read or written. */
  | 'outside';

/** What reading a store file found. */
export interface StoreRead<T> {
  readonly value: T;
  readonly origin: StoreOrigin;
  /** The version found in the file, when it had one. */
  readonly fileVersion?: number;
  /** The text of an older file, kept for the backup. */
  readonly oldText?: string;
  /** Why the file could not be used. */
  readonly failure?: JsonReadFailure | 'bad-shape' | 'migration';
}

/** An open store file. */
export interface StoreFile<T> {
  readonly path: string;
  readonly origin: StoreOrigin;
  /** Why changes are not saved, when they are not (a newer file, an unusable one, a second writer). */
  readonly readOnly: string | undefined;
  /** Where an unusable file was moved to. */
  readonly setAside: string | undefined;
  /** What is wrong now: how the file was found, and the last failed save until one succeeds. */
  problems(): readonly string[];
  get(): T;
  /** Replaces the value (a no-op for the same object) and schedules a write. Returns the new value. */
  update(change: (current: T) => T): T;
  /** Calls `listener` after every change; returns the unsubscribe function. */
  subscribe(listener: (value: T, previous: T) => void): () => void;
  /** Writes a pending change now. */
  flush(): Promise<void>;
  /** Flushes, stops writing and releases the file for another writer. */
  close(): Promise<void>;
}

/** What a store file needs. */
export interface StoreDeps {
  readonly writer: AtomicWriter;
  /** Epoch ms (names the set-aside copy). */
  readonly now: () => number;
  readonly log?: (message: string) => void;
  readonly debounceMs?: number;
  /** The directory every write must stay inside (the Shellduck home). */
  readonly root?: string;
}

/** Paths with an open writer in this process. */
const OPEN_WRITERS = new Set<string>();

/** True when `path` is `root` or inside it. */
export function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** `2026-12-20T155749Z` for a file name. */
function stamp(ms: number): string {
  const iso = new Date(Number.isFinite(ms) ? ms : 0).toISOString();
  return `${iso.slice(0, 10)}T${iso.slice(11, 19).replace(/:/g, '')}Z`;
}

/** `<dir>/<name>.<tag>.<ext>` for `<dir>/<name>.<ext>`. */
function sibling(path: string, tag: string, ext?: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const end = ext ?? (dot > 0 ? name.slice(dot + 1) : 'json');
  return join(dirname(path), `${stem}.${tag}.${end}`);
}

/** The backup of a file of version `v`, written before its migrated form replaces it. */
export function backupPath(path: string, v: number): string {
  return sibling(path, `v${v}`, 'bak');
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Reads a store file without changing anything on disk. Never throws. */
export async function readStoreFile<T>(path: string, spec: StoreSpec<T>): Promise<StoreRead<T>> {
  const read = await readJsonFile(path, spec.maxBytes ?? MAX_JSON_FILE_BYTES);
  if (!read.ok) {
    if (read.reason === 'missing') return { value: spec.empty(), origin: 'fresh' };
    return { value: spec.empty(), origin: 'unusable', failure: read.reason };
  }
  const raw = read.value;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { value: spec.empty(), origin: 'unusable', failure: 'bad-shape' };
  let record = raw as Record<string, unknown>;
  const v = record.v;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return { value: spec.empty(), origin: 'unusable', failure: 'bad-shape' };
  const safeParse = (r: Record<string, unknown>): T | undefined => {
    try {
      return spec.parse(r);
    } catch {
      return undefined;
    }
  };
  if (v > spec.version) {
    // What this build understands of a newer file is shown; it is never written back.
    return { value: safeParse(record) ?? spec.empty(), origin: 'newer', fileVersion: v };
  }
  if (v < spec.version) {
    for (let from = v; from < spec.version; from++) {
      const step = spec.migrations?.find((m) => m.from === from);
      if (step === undefined) return { value: spec.empty(), origin: 'unusable', fileVersion: v, failure: 'migration' };
      try {
        const next = step.migrate(record);
        if (next === null || typeof next !== 'object' || Array.isArray(next)) throw new Error('not an object');
        record = { ...next, v: from + 1 };
      } catch {
        return { value: spec.empty(), origin: 'unusable', fileVersion: v, failure: 'migration' };
      }
    }
    const migrated = safeParse(record);
    if (migrated === undefined) return { value: spec.empty(), origin: 'unusable', fileVersion: v, failure: 'migration' };
    return { value: migrated, origin: 'migrated', fileVersion: v, oldText: read.text };
  }
  const value = safeParse(record);
  if (value === undefined) return { value: spec.empty(), origin: 'unusable', fileVersion: v, failure: 'bad-shape' };
  return { value, origin: 'current', fileVersion: v };
}

const FAILURE_TEXT: Readonly<Record<NonNullable<StoreRead<unknown>['failure']>, string>> = {
  missing: 'is missing',
  'too-large': 'is too large',
  unreadable: 'cannot be read',
  'bad-json': 'is not valid JSON (it may have been cut short)',
  'bad-shape': 'does not look like a Shellduck file',
  migration: 'could not be upgraded to this version',
};

/** Opens a store file for writing. Never throws: see the file comment for what each case does. */
export async function openStoreFile<T>(path: string, spec: StoreSpec<T>, deps: StoreDeps): Promise<StoreFile<T>> {
  const name = basename(path);
  const key = resolve(path);
  const log = (message: string): void => {
    try {
      deps.log?.(`store: ${message}`);
    } catch {
      // Logging is best effort.
    }
  };
  const found: string[] = [];
  let readOnly: string | undefined;
  let setAside: string | undefined;
  let origin: StoreOrigin;
  let value: T;
  let backup: { readonly path: string; readonly text: string } | undefined;
  let owns = false;

  if (deps.root !== undefined && !isInside(deps.root, path)) {
    origin = 'outside';
    value = spec.empty();
    readOnly = `${name} is outside the Shellduck home: nothing is read from it or saved to it`;
    found.push(readOnly);
    log(`${path} is outside ${deps.root}; refusing to use it`);
  } else if (OPEN_WRITERS.has(key)) {
    const read = await readStoreFile(path, spec);
    origin = 'locked';
    value = read.value;
    readOnly = `${name} already has a writer: changes made here are not saved`;
    found.push(readOnly);
    log(`${name} is already open for writing; this copy is read-only`);
  } else {
    OPEN_WRITERS.add(key);
    owns = true;
    const read = await readStoreFile(path, spec);
    origin = read.origin;
    value = read.value;
    if (read.origin === 'newer') {
      readOnly = `${name} was written by a newer Shellduck (v${read.fileVersion}): changes made here are not saved to it`;
      found.push(readOnly);
      log(`${name} is v${read.fileVersion}, this build writes v${spec.version}; using it read-only`);
    } else if (read.origin === 'unusable') {
      const why = FAILURE_TEXT[read.failure ?? 'unreadable'];
      let target = sibling(path, `damaged-${stamp(deps.now())}`);
      for (let n = 2; n < 100 && (await exists(target)); n++) target = sibling(path, `damaged-${stamp(deps.now())}-${n}`);
      try {
        await rename(path, target);
        origin = 'set-aside';
        setAside = target;
        found.push(`${name} ${why}; it was kept as ${basename(target)} and a new one started`);
        log(`${name} ${why}; set aside as ${basename(target)}`);
      } catch (error) {
        readOnly = `${name} ${why} and could not be moved aside: changes made here are not saved, so the file stays as it is`;
        found.push(readOnly);
        log(`${name} ${why} and could not be set aside (${error instanceof Error ? error.message : String(error)}); running in memory`);
      }
    } else if (read.origin === 'migrated' && read.oldText !== undefined && read.fileVersion !== undefined) {
      backup = { path: backupPath(path, read.fileVersion), text: read.oldText };
      log(`${name} upgraded from v${read.fileVersion} to v${spec.version}`);
    }
  }

  const listeners = new Set<(value: T, previous: T) => void>();
  const debounceMs = deps.debounceMs ?? STORE_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let closed = false;
  let writing: Promise<void> = Promise.resolve();
  let saveError: string | undefined;

  const write = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!dirty || readOnly !== undefined) return writing;
    dirty = false;
    const snapshot = value;
    writing = writing
      .then(async () => {
        if (backup !== undefined) {
          // The file as it was before the upgrade, once; an existing backup is never replaced.
          if (!(await exists(backup.path))) await deps.writer.writeFile(backup.path, backup.text);
          backup = undefined;
        }
        await deps.writer.writeJson(path, { ...spec.serialize(snapshot), v: spec.version } as VersionedFile);
        saveError = undefined;
      })
      .catch((error: unknown) => {
        const why = error instanceof Error ? error.message : String(error);
        saveError = `could not save ${name} (${why})`;
        // Still owed: the next change, flush or close tries again.
        dirty = true;
        log(`could not write ${name} (${why})`);
      });
    return writing;
  };

  const schedule = (): void => {
    if (readOnly !== undefined || closed) return;
    dirty = true;
    if (timer !== undefined) return;
    timer = setTimeout(() => void write(), debounceMs);
    // A pending write must not keep a finished process alive; close() flushes it.
    (timer as { unref?: () => void }).unref?.();
  };

  // An upgraded file is written once, so the next start reads the current version.
  if (origin === 'migrated') schedule();

  return {
    path,
    origin,
    get readOnly() {
      return readOnly;
    },
    setAside,
    problems: () => [...found, ...(saveError !== undefined ? [saveError] : [])],
    get: () => value,
    update(change) {
      const previous = value;
      const next = change(previous);
      if (next === previous) return previous;
      value = next;
      schedule();
      for (const listener of [...listeners]) {
        try {
          listener(next, previous);
        } catch (error) {
          log(`a listener of ${name} threw (${error instanceof Error ? error.message : String(error)})`);
        }
      }
      return next;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    flush: () => write(),
    async close() {
      if (closed) return;
      await write();
      closed = true;
      if (owns) OPEN_WRITERS.delete(key);
    },
  };
}
