/**
 * `store/achievements.json` on disk: the achievements file (src/hub/achievements/model.ts) as one
 * versioned store file (versioned.ts). The hub opens it for writing; `readAchievementsFile` is the
 * look without a writer (`sudocade achievements`).
 */

import { join } from 'node:path';

import { ACHIEVEMENTS_FILE, ACHIEVEMENTS_FILE_VERSION, emptyAchievementsFile, parseAchievementsFile, serializeAchievementsFile, type AchievementsFile } from '../achievements/model.js';
import type { SudocadePaths } from '../contracts/index.js';
import type { DuckStoreDeps } from './duck-store.js';
import { openStoreFile, readStoreFile, type StoreFile, type StoreRead, type StoreSpec } from './versioned.js';

/** Counters move many times a second in some games; an unlock is flushed at once (service.ts). */
export const ACHIEVEMENTS_DEBOUNCE_MS = 2_000;

export const ACHIEVEMENTS_SPEC: StoreSpec<AchievementsFile> = {
  version: ACHIEVEMENTS_FILE_VERSION,
  empty: emptyAchievementsFile,
  parse: parseAchievementsFile,
  serialize: serializeAchievementsFile,
  migrations: [],
};

/** `<home>/store/achievements.json`. */
export function achievementsFilePath(paths: Pick<SudocadePaths, 'store'>): string {
  return join(paths.store, ACHIEVEMENTS_FILE);
}

/** Opens the achievements file for writing. Never throws (versioned.ts says what each kind of file does). */
export function openAchievementsStore(deps: DuckStoreDeps): Promise<StoreFile<AchievementsFile>> {
  return openStoreFile(achievementsFilePath(deps.paths), ACHIEVEMENTS_SPEC, {
    writer: deps.writer,
    now: deps.now,
    debounceMs: deps.debounceMs ?? ACHIEVEMENTS_DEBOUNCE_MS,
    ...(deps.log !== undefined ? { log: deps.log } : {}),
    ...(deps.paths.home !== undefined ? { root: deps.paths.home } : {}),
  });
}

/** Reads the achievements file without changing anything on disk. Never throws. */
export function readAchievementsFile(paths: Pick<SudocadePaths, 'store'>): Promise<StoreRead<AchievementsFile>> {
  return readStoreFile(achievementsFilePath(paths), ACHIEVEMENTS_SPEC);
}
