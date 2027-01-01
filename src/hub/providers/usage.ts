/**
 * What each provider used, kept across restarts: `<home>/store/providers.json`.
 *
 *     { "v": 1, "usage": { "claude": { "matches": 3, "moves": 14, "fallbacks": 1, "tokens": 4494, "costUsd": 0.0168, "lastAt": 1790000000000 } } }
 *
 * Counts only: no prompt, no answer, no account. Parsing never throws and never trusts the file
 * (bad entries are dropped, numbers clamped); writes are atomic and debounced, and `close()` writes
 * what is pending. A file from a newer version is read as far as it makes sense and not rewritten.
 */

import { joinPath, type AtomicWriter } from '../contracts/index.js';
import { NO_USAGE, type ProviderUsage } from '../app/rivals.js';
import { readJsonFile } from '../home/index.js';

/** The file's schema version. */
export const USAGE_VERSION = 1;
/** The file name under `store/`. */
export const USAGE_FILE = 'providers.json';
/** Providers kept in the file at most. */
export const USAGE_MAX_PROVIDERS = 64;

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The usage file under the store directory (`SudocadePaths.store`). */
export function usageFilePath(storeDir: string, platform: string): string {
  return joinPath(platform, storeDir, USAGE_FILE);
}

/** A change to one provider's counts. */
export type UsageDelta = Partial<Omit<ProviderUsage, 'lastAt'>>;

/** The usage store. */
export interface UsageStore {
  get(provider: string): ProviderUsage;
  /** Adds to a provider's counts and stamps `lastAt` when a move or tokens are counted. */
  add(provider: string, delta: UsageDelta): void;
  subscribe(listener: () => void): () => void;
  /** Writes what is pending and stops. */
  close(): Promise<void>;
}

function count(v: unknown, max = Number.MAX_SAFE_INTEGER): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(max, v) : 0;
}

/** Reads the file's content (anything). Returns the usable entries and whether the file is from a newer version. */
export function parseUsageFile(input: unknown): { readonly usage: Map<string, ProviderUsage>; readonly newer: boolean } {
  const usage = new Map<string, ProviderUsage>();
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { usage, newer: false };
  const raw = input as Record<string, unknown>;
  const newer = typeof raw.v === 'number' && raw.v > USAGE_VERSION;
  const entries = raw.usage !== null && typeof raw.usage === 'object' && !Array.isArray(raw.usage) ? Object.entries(raw.usage as Record<string, unknown>) : [];
  for (const [id, value] of entries.slice(0, USAGE_MAX_PROVIDERS)) {
    if (!ID.test(id) || value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    const e = value as Record<string, unknown>;
    const lastAt = count(e.lastAt);
    usage.set(id, { matches: Math.floor(count(e.matches)), moves: Math.floor(count(e.moves)), fallbacks: Math.floor(count(e.fallbacks)), tokens: Math.floor(count(e.tokens)), costUsd: count(e.costUsd, 1e9), ...(lastAt > 0 ? { lastAt } : {}) });
  }
  return { usage, newer };
}

/** Options of `openUsageStore`. */
export interface UsageStoreOptions {
  /** The file (`<store>/providers.json`). */
  readonly file: string;
  readonly writer: AtomicWriter;
  readonly now: () => number;
  readonly log?: (message: string) => void;
  /** How long changes wait before they are written (default 800 ms). */
  readonly debounceMs?: number;
}

/** Opens the usage store (reads the file once). */
export async function openUsageStore(options: UsageStoreOptions): Promise<UsageStore> {
  const log = options.log ?? (() => undefined);
  const read = await readJsonFile(options.file);
  if (!read.ok && read.reason !== 'missing') log(`providers: ${USAGE_FILE} could not be read (${read.reason}); usage starts from zero`);
  const parsed = parseUsageFile(read.ok ? read.value : undefined);
  const usage = parsed.usage;
  const readOnly = parsed.newer;
  if (readOnly) log(`providers: ${USAGE_FILE} is from a newer version; usage is shown but not saved`);
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  let dirty = false;
  let closed = false;

  const write = (): void => {
    timer = undefined;
    if (!dirty || readOnly) return;
    dirty = false;
    const snapshot = { v: USAGE_VERSION, usage: Object.fromEntries(usage) };
    writing = writing.then(() => options.writer.writeJson(options.file, snapshot).catch((e: unknown) => log(`providers: ${USAGE_FILE} could not be written: ${e instanceof Error ? e.message : String(e)}`)));
  };

  return {
    get: (provider) => usage.get(provider) ?? NO_USAGE,
    add(provider, delta) {
      if (closed || !ID.test(provider)) return;
      if (!usage.has(provider) && usage.size >= USAGE_MAX_PROVIDERS) return;
      const was = usage.get(provider) ?? NO_USAGE;
      const active = (delta.moves ?? 0) > 0 || (delta.tokens ?? 0) > 0 || (delta.fallbacks ?? 0) > 0;
      const lastAt = active ? options.now() : was.lastAt;
      usage.set(provider, {
        matches: was.matches + Math.floor(count(delta.matches)),
        moves: was.moves + Math.floor(count(delta.moves)),
        fallbacks: was.fallbacks + Math.floor(count(delta.fallbacks)),
        tokens: was.tokens + Math.floor(count(delta.tokens)),
        costUsd: was.costUsd + count(delta.costUsd, 1e6),
        ...(lastAt !== undefined ? { lastAt } : {}),
      });
      dirty = true;
      timer ??= setTimeout(write, options.debounceMs ?? 800);
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      write();
      await writing;
    },
  };
}

/** A usage store in memory (tests, and a hub whose store directory cannot be used). */
export function memoryUsageStore(now: () => number = Date.now): UsageStore {
  const usage = new Map<string, ProviderUsage>();
  const listeners = new Set<() => void>();
  return {
    get: (provider) => usage.get(provider) ?? NO_USAGE,
    add(provider, delta) {
      const was = usage.get(provider) ?? NO_USAGE;
      usage.set(provider, { matches: was.matches + (delta.matches ?? 0), moves: was.moves + (delta.moves ?? 0), fallbacks: was.fallbacks + (delta.fallbacks ?? 0), tokens: was.tokens + (delta.tokens ?? 0), costUsd: was.costUsd + (delta.costUsd ?? 0), lastAt: now() });
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close: async () => undefined,
  };
}
