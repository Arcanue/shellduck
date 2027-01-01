/**
 * The one-time import of the 0.2 home (`~/.claude-game`, or CLAUDE_GAME_HOME) into the Sudocade home
 * (DECISIONS D10: "rebasing XP to the new curve and keeping the level").
 *
 * What comes along:
 * - `profile.json` → the duck's XP, moved to the Phase 2 curve with the level kept (rules.ts
 *   `rebaseLegacyXp`); its day streak is stored for the phase that brings streaks.
 * - `scores.json` → plays and best scores (`store/library.json`) and win, loss and draw counts
 *   (`store/duck.json`). The per-difficulty sub-records are bookkeeping and stay behind; the two
 *   games whose "best" is a time (lower is better) bring their plays but not that best, because a
 *   best in the hub is a highest score.
 * - `config.json` → `terminalCommand`, as the hub's terminal setting, when that is still automatic.
 *   The other 0.2 settings have no equivalent here.
 *
 * How it stays safe:
 * - **The old home is only ever read.** Nothing in it is written, moved or deleted, so `sudocade classic`
 *   and an older install keep working.
 * - **A backup first.** The three files are copied byte for byte to `store/claude-game-0.2/` in the
 *   Sudocade home before anything is imported; with no backup there is no import.
 * - **Idempotent.** `duck.json` and `library.json` each record the import under LEGACY_IMPORT_ID and
 *   refuse it a second time, so a second start, or a start after a crash half way, never counts
 *   anything twice: whichever half is missing is completed, the other left alone.
 * - **Never a crash.** Missing, damaged or absurd files import as far as they can be read.
 */

import { mkdir, open } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import type { AtomicWriter, SudocadePaths, HubSettings, SettingsPatch } from '../contracts/index.js';
import { ARGV_PLACEHOLDER } from '../contracts/index.js';
import { applyImport, type DuckFile, type GameRecord } from '../duck/model.js';
import { legacyLevelFor, rebaseLegacyXp } from '../duck/rules.js';
import type { ImportedStats } from '../library.js';
import { isInside } from './versioned.js';

/** The id the import is recorded under. */
export const LEGACY_IMPORT_ID = 'claude-game-0.2';

/** The 0.2 files read. */
export const LEGACY_FILES = Object.freeze(['profile.json', 'scores.json', 'config.json'] as const);

/** Where their copies go, under `store/`. */
export const LEGACY_BACKUP_DIR = 'claude-game-0.2';

/** Largest 0.2 file read. */
export const MAX_LEGACY_BYTES = 1024 * 1024;

/** 0.2 sub-records (`sudoku-easy`): bookkeeping of the game's main record. */
const SUB_RECORD = /^(sudoku|bug-sweeper)-.+/;

/** 0.2 games whose best is a time in seconds (lower is better). */
const BEST_IS_A_TIME = new Set(['sudoku', 'bug-sweeper']);

const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(v)) : 0);

/**
 * The 0.2 home for an environment: CLAUDE_GAME_HOME, else `.claude-game` in the home directory.
 * From the environment only, so a hub given a test environment never looks at the real home.
 * Undefined when neither names an absolute path.
 */
export function legacyHomeOf(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const explicit = env.CLAUDE_GAME_HOME;
  if (explicit !== undefined && explicit !== '') return isAbsolute(explicit) ? explicit : undefined;
  const home = env.HOME ?? env.USERPROFILE;
  return home !== undefined && home !== '' && isAbsolute(home) ? join(home, '.claude-game') : undefined;
}

/** A 0.2 `profile.json`. */
export interface LegacyProfile {
  readonly xp: number;
  readonly streak: number;
  readonly bestStreak: number;
  readonly lastDay?: string;
}

/** A 0.2 game record. */
export interface LegacyRecord {
  readonly best?: number;
  readonly plays: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
}

/** What the 0.2 files held, as far as they could be read. */
export interface LegacyData {
  readonly profile?: LegacyProfile;
  readonly scores: Readonly<Record<string, LegacyRecord>>;
  readonly terminalCommand?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A 0.2 profile from untrusted JSON. */
export function parseLegacyProfile(raw: unknown): LegacyProfile | undefined {
  if (!isRecord(raw)) return undefined;
  const lastDay = typeof raw.lastDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastDay) ? raw.lastDay : undefined;
  return { xp: count(raw.xp), streak: count(raw.streak), bestStreak: Math.max(count(raw.bestStreak), count(raw.streak)), ...(lastDay !== undefined ? { lastDay } : {}) };
}

/** 0.2 scores from untrusted JSON: main records of real game ids only. */
export function parseLegacyScores(raw: unknown): Record<string, LegacyRecord> {
  const out: Record<string, LegacyRecord> = {};
  if (!isRecord(raw)) return out;
  for (const [id, r] of Object.entries(raw).slice(0, 512)) {
    if (id.length > 32 || !GAME_ID.test(id) || SUB_RECORD.test(id) || !isRecord(r)) continue;
    const best = typeof r.best === 'number' && Number.isFinite(r.best) ? r.best : undefined;
    out[id] = { plays: count(r.plays), wins: count(r.wins), losses: count(r.losses), draws: count(r.draws), ...(best !== undefined ? { best } : {}) };
  }
  return out;
}

/** The 0.2 terminal command, when one was set. */
export function parseLegacyTerminal(raw: unknown): string | undefined {
  if (!isRecord(raw) || typeof raw.terminalCommand !== 'string') return undefined;
  const text = raw.terminalCommand.trim();
  // A command line of plain words only: nothing a shell would have to interpret comes along.
  return text !== '' && text.length <= 200 && /^[\w@%+=:,./\- ]+$/.test(text) ? text : undefined;
}

/** What an import of `data` does. */
export interface LegacyPlan {
  /** XP on the Phase 2 curve. */
  readonly xp: number;
  readonly sourceXp: number;
  /** The level, the same before and after. */
  readonly level: number;
  readonly games: Readonly<Record<string, Pick<GameRecord, 'wins' | 'losses' | 'draws'>>>;
  readonly stats: Readonly<Record<string, ImportedStats>>;
  readonly streak?: { readonly current: number; readonly best: number; readonly lastDay?: string };
  /** `hub.terminal` argv for the 0.2 terminal command. */
  readonly terminal?: readonly string[];
}

/** Works out the import (pure). */
export function planLegacyImport(data: LegacyData): LegacyPlan {
  const sourceXp = data.profile?.xp ?? 0;
  const games: Record<string, Pick<GameRecord, 'wins' | 'losses' | 'draws'>> = {};
  const stats: Record<string, ImportedStats> = {};
  for (const [id, r] of Object.entries(data.scores)) {
    if (r.wins + r.losses + r.draws > 0) games[id] = { wins: r.wins, losses: r.losses, draws: r.draws };
    const best = r.best !== undefined && !BEST_IS_A_TIME.has(id) ? r.best : undefined;
    if (r.plays > 0 || best !== undefined) stats[id] = { ...(r.plays > 0 ? { plays: r.plays } : {}), ...(best !== undefined ? { best } : {}) };
  }
  const p = data.profile;
  const streak = p !== undefined && (p.streak > 0 || p.bestStreak > 0) ? { current: p.streak, best: p.bestStreak, ...(p.lastDay !== undefined ? { lastDay: p.lastDay } : {}) } : undefined;
  return {
    xp: rebaseLegacyXp(sourceXp),
    sourceXp,
    level: legacyLevelFor(sourceXp).level,
    games,
    stats,
    ...(streak !== undefined ? { streak } : {}),
    ...(data.terminalCommand !== undefined ? { terminal: [...data.terminalCommand.split(/\s+/), ARGV_PLACEHOLDER] } : {}),
  };
}

/** The bytes of a small regular file, or undefined (missing, a directory, too large, unreadable). Never throws. */
async function readSmall(path: string): Promise<Uint8Array | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_LEGACY_BYTES) return undefined;
    const buf = Buffer.alloc(st.size);
    let size = 0;
    while (size < buf.length) {
      const { bytesRead } = await handle.read(buf, size, buf.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    return buf.subarray(0, size);
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function json(bytes: Uint8Array | undefined): unknown {
  if (bytes === undefined) return undefined;
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** What the import needs. */
export interface LegacyImportDeps {
  /** The 0.2 home (`legacyHomeOf`); undefined: there is none. */
  readonly legacyDir: string | undefined;
  /** `home`, when given, is the directory every write must stay inside. */
  readonly paths: Pick<SudocadePaths, 'store'> & Partial<Pick<SudocadePaths, 'home'>>;
  readonly duck: { get(): DuckFile; update(change: (current: DuckFile) => DuckFile): DuckFile; flush(): Promise<void>; readonly readOnly: string | undefined };
  readonly library: { mergeStats(stats: Readonly<Record<string, ImportedStats>>, importId: string): boolean; imported(importId: string): boolean; flush(): Promise<void>; readonly readOnly: string | undefined };
  /** The settings store, for the terminal command (left out: settings are not imported). */
  readonly settings?: { get(): HubSettings; update(patch: SettingsPatch): readonly string[] };
  readonly writer: AtomicWriter;
  /** Epoch ms. */
  readonly now: () => number;
  readonly log?: (message: string) => void;
}

/** How the import went. */
export type LegacyImportResult =
  /** There is no 0.2 home, or none of its files. */
  | { readonly status: 'none' }
  /** It ran on an earlier start. */
  | { readonly status: 'done-before' }
  /** Not now: the store cannot be written, or the backup could not be made. Nothing was imported. */
  | { readonly status: 'skipped'; readonly why: string }
  | {
      readonly status: 'imported';
      /** The level that came along (1 when the 0.2 profile had no XP). */
      readonly level: number;
      /** XP added, on the Phase 2 curve. */
      readonly xp: number;
      /** Games whose numbers came along. */
      readonly games: number;
      /** Where the copies of the 0.2 files are. */
      readonly backup: string;
      /** The 0.2 files that were there. */
      readonly files: readonly string[];
      /** Settings that were taken over. */
      readonly settings: readonly string[];
    };

/** Imports the 0.2 home once. Never throws, and never writes to the 0.2 home. */
export async function importLegacyHome(deps: LegacyImportDeps): Promise<LegacyImportResult> {
  const log = (message: string): void => {
    try {
      deps.log?.(`import: ${message}`);
    } catch {
      // Logging is best effort.
    }
  };
  try {
    const duckDone = LEGACY_IMPORT_ID in deps.duck.get().imports;
    const libraryDone = deps.library.imported(LEGACY_IMPORT_ID);
    if (duckDone && libraryDone) return { status: 'done-before' };
    if (deps.legacyDir === undefined) return { status: 'none' };
    const backup = join(deps.paths.store, LEGACY_BACKUP_DIR);
    // A 0.2 home that is the backup itself (or holds it) is not a source.
    if (isInside(deps.legacyDir, backup) || isInside(backup, deps.legacyDir)) return { status: 'none' };
    if (deps.paths.home !== undefined && !isInside(deps.paths.home, backup)) return { status: 'skipped', why: 'the store is outside the Sudocade home' };

    const bytes = new Map<string, Uint8Array>();
    for (const name of LEGACY_FILES) {
      const b = await readSmall(join(deps.legacyDir, name));
      if (b !== undefined) bytes.set(name, b);
    }
    if (bytes.size === 0) return { status: 'none' };
    const blocked = (!duckDone ? deps.duck.readOnly : undefined) ?? (!libraryDone ? deps.library.readOnly : undefined);
    if (blocked !== undefined) {
      log(`0.2 progress found in ${deps.legacyDir} but not imported: ${blocked}`);
      return { status: 'skipped', why: blocked };
    }

    // The backup first: the files as they were read, inside the Sudocade home.
    try {
      await mkdir(backup, { recursive: true, mode: 0o700 });
      for (const [name, b] of bytes) await deps.writer.writeFile(join(backup, name), b);
    } catch (error) {
      const why = `the backup of the 0.2 files could not be written (${error instanceof Error ? error.message : String(error)})`;
      log(`${why}; nothing imported`);
      return { status: 'skipped', why };
    }

    const profile = parseLegacyProfile(json(bytes.get('profile.json')));
    const terminalCommand = parseLegacyTerminal(json(bytes.get('config.json')));
    const plan = planLegacyImport({ ...(profile !== undefined ? { profile } : {}), scores: parseLegacyScores(json(bytes.get('scores.json'))), ...(terminalCommand !== undefined ? { terminalCommand } : {}) });

    if (!libraryDone) deps.library.mergeStats(plan.stats, LEGACY_IMPORT_ID);
    const taken: string[] = [];
    if (!duckDone) {
      if (plan.terminal !== undefined && deps.settings !== undefined && deps.settings.get().hub.terminal.kind === 'auto') {
        const problems = deps.settings.update({ hub: { terminal: { kind: 'argv', argv: plan.terminal } } });
        if (problems.length === 0) taken.push('terminalCommand');
        else log(`the 0.2 terminal command was not taken over: ${problems.join('; ')}`);
      }
      deps.duck.update((f) => applyImport(f, { id: LEGACY_IMPORT_ID, at: deps.now(), xp: plan.xp, sourceXp: plan.sourceXp, sourceLevel: plan.level, games: plan.games, ...(plan.streak !== undefined ? { streak: plan.streak } : {}) }));
    }
    // On disk before the hub goes on: a crash from here on finds the import done.
    await deps.duck.flush();
    await deps.library.flush();
    const games = new Set([...Object.keys(plan.games), ...Object.keys(plan.stats)]).size;
    log(`0.2 progress imported from ${deps.legacyDir}: level ${plan.level}, ${plan.xp} XP, ${games} games; copies in ${backup}`);
    return { status: 'imported', level: plan.level, xp: duckDone ? 0 : plan.xp, games, backup: resolve(backup), files: [...bytes.keys()], settings: taken };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    log(`failed (${why})`);
    return { status: 'skipped', why };
  }
}
