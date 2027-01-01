/**
 * `config.json` on disk (contracts/settings.ts): the one-shot reader `sudocade open` uses for
 * `hub.terminal`, and the file-backed `SettingsStore` the hub gives the shell.
 *
 * - Reading never throws and never loses the file: parse problems fall back to defaults
 *   (`parseSettings`), unknown keys are kept and written back.
 * - A file from a newer build is used read-only: the store applies changes in memory but never
 *   writes, so a downgrade cannot destroy the newer file.
 * - A file from an older version is rewritten once, migrated.
 * - Writes are debounced (DEFAULT_SETTINGS_DEBOUNCE_MS) and atomic (AtomicWriter).
 */

import { parseSettings, serializeSettings, type HubSettings, type SettingsParse, type SettingsPatch, type SettingsStore } from '../contracts/settings.js';
import { applySettingsPatch } from '../contracts/settings.js';
import type { AtomicWriter, VersionedFile } from '../contracts/home.js';
import { readJsonFile, type JsonReadFailure } from './atomic.js';

/** How long the store waits after a change before writing. */
export const DEFAULT_SETTINGS_DEBOUNCE_MS = 250;

/** The outcome of reading `config.json` once. */
export interface SettingsRead extends SettingsParse {
  /** The file exists and was parsed (it may still have had problems). */
  readonly exists: boolean;
  /** Why the file could not be used at all ('missing' is normal on a fresh install). */
  readonly failure?: JsonReadFailure;
}

/** Reads `config.json` once (no store, no watch). Never throws. */
export async function readSettingsOnce(path: string, isTheme?: (id: string) => boolean): Promise<SettingsRead> {
  const read = await readJsonFile(path);
  if (!read.ok) {
    const parsed = parseSettings(undefined, isTheme);
    const problems = read.reason === 'missing' ? [] : [`config.json ${read.reason === 'bad-json' ? 'is not valid JSON' : read.reason === 'too-large' ? 'is too large' : 'cannot be read'}; using defaults`];
    // A file that exists but cannot be parsed is never overwritten by the defaults.
    return { ...parsed, problems, readOnly: read.reason !== 'missing', exists: read.reason !== 'missing', failure: read.reason };
  }
  return { ...parseSettings(read.value, isTheme), exists: true };
}

/** A SettingsStore backed by a file. */
export interface FileSettingsStore extends SettingsStore {
  /**
   * What is wrong with the file now: the problems found when it was read, why changes are not saved
   * (a newer or unreadable file), and the last failed save until a save succeeds.
   */
  problems(): readonly string[];
  /** `SudocadePaths.config`. */
  readonly file: string;
  /** The file is from a newer build (or unreadable): changes stay in memory. */
  readonly readOnly: boolean;
  /** Writes a pending change now. */
  flush(): Promise<void>;
  /** Flushes and stops writing. */
  close(): Promise<void>;
}

/** Options of `createSettingsStore`. */
export interface SettingsStoreOptions {
  /** `SudocadePaths.config`. */
  readonly path: string;
  readonly writer: AtomicWriter;
  /** What `readSettingsOnce` returned (or parseSettings of nothing for a fresh install). */
  readonly initial: SettingsParse;
  readonly isTheme?: (id: string) => boolean;
  readonly debounceMs?: number;
  readonly log?: (message: string) => void;
}

/** A store over an already-read file. */
export function createSettingsStore(options: SettingsStoreOptions): FileSettingsStore {
  const debounceMs = options.debounceMs ?? DEFAULT_SETTINGS_DEBOUNCE_MS;
  const readOnly = options.initial.readOnly;
  const extra = options.initial.extra;
  const listeners = new Set<(settings: HubSettings, previous: HubSettings) => void>();
  let current = options.initial.settings;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let closed = false;
  let writing: Promise<void> = Promise.resolve();
  /** Why the last save failed, until one succeeds. */
  let saveError: string | undefined;
  // Why changes are not saved, said once next to the read problems.
  const failure = (options.initial as Partial<SettingsRead>).failure;
  const notSaved = !readOnly
    ? undefined
    : options.initial.newerVersion !== undefined
      ? `config.json was written by a newer Sudocade (settings v${options.initial.newerVersion}): changes made here are not saved to it`
      : failure !== undefined && failure !== 'missing'
        ? 'changes made here are not saved, so config.json stays as it is'
        : 'config.json cannot be rewritten: changes made here are not saved';

  const write = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!dirty || readOnly) return writing;
    dirty = false;
    const value = serializeSettings(current, extra) as unknown as VersionedFile;
    writing = writing
      .then(() => options.writer.writeJson(options.path, value))
      .then(() => {
        saveError = undefined;
      })
      .catch((error: unknown) => {
        const why = error instanceof Error ? error.message : 'error';
        saveError = `could not save config.json (${why})`;
        options.log?.(`settings: could not write config.json (${why})`);
      });
    return writing;
  };

  const schedule = (): void => {
    if (readOnly || closed) return;
    dirty = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void write(), debounceMs);
    // A pending settings write must not keep a finished process alive; close() flushes it.
    (timer as { unref?: () => void }).unref?.();
  };

  // An older file is rewritten once, migrated.
  if (options.initial.migratedFrom !== undefined) schedule();

  return {
    problems: () => [...options.initial.problems, ...(notSaved !== undefined ? [notSaved] : []), ...(saveError !== undefined ? [saveError] : [])],
    file: options.path,
    readOnly,
    get: () => current,
    update(patch: SettingsPatch) {
      const { settings, problems } = applySettingsPatch(current, patch, options.isTheme);
      if (problems.length > 0 || settings === current) return problems;
      const previous = current;
      current = settings;
      schedule();
      for (const listener of [...listeners]) {
        try {
          listener(current, previous);
        } catch (error) {
          options.log?.(`settings: a listener threw (${error instanceof Error ? error.message : 'error'})`);
        }
      }
      return [];
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    flush: () => write(),
    async close() {
      await write();
      closed = true;
    },
  };
}

/** Reads `config.json` and returns a store over it. */
export async function openSettingsStore(options: Omit<SettingsStoreOptions, 'initial'>): Promise<FileSettingsStore> {
  const initial = await readSettingsOnce(options.path, options.isTheme);
  return createSettingsStore({ ...options, initial });
}
