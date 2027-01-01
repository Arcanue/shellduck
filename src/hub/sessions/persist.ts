/**
 * Writes the registry's records to `sessions/<agent>-<id>.json` through the injected AtomicWriter,
 * and deletes the files of sessions the registry dropped. One write per key at a time; a record that
 * changes during a write is written once more afterwards (the latest wins, nothing in between is
 * kept). A delete waits for that key's write and happens only if the session is still dropped.
 */

import { promises as fsp } from 'node:fs';
import { joinPath, type AtomicWriter, type SudocadePaths } from '../contracts/home.js';
import { sessionFileName, sessionKey, type SessionRecord } from '../contracts/sessions.js';
import { unlinkQuiet } from './fsutil.js';

/** What the persister needs. */
export interface RecordPersisterDeps {
  readonly paths: SudocadePaths;
  readonly platform: string;
  readonly writer: AtomicWriter;
  /** The record the registry holds now for `key` (undefined: dropped). */
  current(key: string): SessionRecord | undefined;
  log(message: string): void;
}

/** Queued record writes and deletes. */
export interface RecordPersister {
  /** Writes the current record of `key` (coalesced). */
  persist(key: string): void;
  /** Deletes the file of a dropped session. */
  remove(record: SessionRecord): void;
  /** Resolves when every queued write and delete is done. */
  settled(): Promise<void>;
}

const errText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createRecordPersister(deps: RecordPersisterDeps): RecordPersister {
  const writing = new Map<string, Promise<void>>();
  const deleting = new Set<Promise<void>>();
  const dirty = new Set<string>();
  let dirReady = false;

  const fileOf = (record: SessionRecord): string | undefined => {
    const name = sessionFileName(record.agent, record.id);
    return name !== undefined ? joinPath(deps.platform, deps.paths.sessions, name) : undefined;
  };

  return {
    persist(key) {
      if (writing.has(key)) {
        dirty.add(key);
        return;
      }
      const run = async (): Promise<void> => {
        for (;;) {
          dirty.delete(key);
          const record = deps.current(key);
          const file = record !== undefined ? fileOf(record) : undefined;
          if (record === undefined || file === undefined) return;
          try {
            if (!dirReady) {
              await fsp.mkdir(deps.paths.sessions, { recursive: true, mode: 0o700 });
              dirReady = true;
            }
            await deps.writer.writeJson(file, record);
          } catch (error) {
            deps.log(`sessions: could not write ${key}: ${errText(error)}`);
          }
          if (!dirty.has(key)) return;
        }
      };
      const p = run().finally(() => writing.delete(key));
      writing.set(key, p);
    },
    remove(record) {
      const key = sessionKey(record.agent, record.id);
      const p: Promise<void> = (async () => {
        await writing.get(key);
        const file = fileOf(record);
        if (file !== undefined && deps.current(key) === undefined) await unlinkQuiet(file);
      })()
        .catch((error: unknown) => deps.log(`sessions: could not delete ${key}: ${errText(error)}`))
        .finally(() => deleting.delete(p));
      deleting.add(p);
    },
    async settled() {
      while (writing.size > 0 || deleting.size > 0) await Promise.all([...writing.values(), ...deleting]);
    },
  };
}
