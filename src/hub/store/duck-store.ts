/**
 * `store/duck.json` on disk: the duck's file (src/hub/duck/model.ts) as one versioned store file
 * (versioned.ts). The hub opens it for writing; `readDuckFile` is the look without a writer for
 * everything else (`sudocade doctor`, a status line).
 */

import { join } from 'node:path';

import type { AtomicWriter, SudocadePaths } from '../contracts/index.js';
import { DUCK_FILE, DUCK_FILE_VERSION, emptyDuckFile, parseDuckFile, serializeDuckFile, type DuckFile } from '../duck/model.js';
import { openStoreFile, readStoreFile, type StoreFile, type StoreRead, type StoreSpec } from './versioned.js';

/** How the duck file is read and written. Version 1 has no older versions to migrate from. */
export const DUCK_SPEC: StoreSpec<DuckFile> = {
  version: DUCK_FILE_VERSION,
  empty: emptyDuckFile,
  parse: parseDuckFile,
  serialize: serializeDuckFile,
  migrations: [],
};

/** `<home>/store/duck.json`. */
export function duckFilePath(paths: Pick<SudocadePaths, 'store'>): string {
  return join(paths.store, DUCK_FILE);
}

/** What opening the duck store needs. */
export interface DuckStoreDeps {
  /** `home`, when given, is the directory every write must stay inside. */
  readonly paths: Pick<SudocadePaths, 'store'> & Partial<Pick<SudocadePaths, 'home'>>;
  readonly writer: AtomicWriter;
  /** Epoch ms. */
  readonly now: () => number;
  readonly log?: (message: string) => void;
  readonly debounceMs?: number;
}

/** Opens the duck file for writing. Never throws (versioned.ts says what each kind of file does). */
export function openDuckStore(deps: DuckStoreDeps): Promise<StoreFile<DuckFile>> {
  return openStoreFile(duckFilePath(deps.paths), DUCK_SPEC, {
    writer: deps.writer,
    now: deps.now,
    ...(deps.log !== undefined ? { log: deps.log } : {}),
    ...(deps.debounceMs !== undefined ? { debounceMs: deps.debounceMs } : {}),
    ...(deps.paths.home !== undefined ? { root: deps.paths.home } : {}),
  });
}

/** Reads the duck file without changing anything on disk. Never throws. */
export function readDuckFile(paths: Pick<SudocadePaths, 'store'>): Promise<StoreRead<DuckFile>> {
  return readStoreFile(duckFilePath(paths), DUCK_SPEC);
}
