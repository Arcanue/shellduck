/**
 * The per-terminal probe cache, `$SUDOCADE_HOME/terminals.json` (synthesis §3.2, report 02 §3.1 #3):
 * the next launch in the same terminal paints at the right tier on frame 0 and only confirms in the
 * background. A probe that went unanswered is *not* cached: one slow first answer would otherwise
 * lock the terminal out of every game until the file was deleted by hand. Such a terminal is simply
 * probed again (and a late answer, when it comes, is saved then).
 *
 * What is stored are probe *facts* (probe.ts), never derived caps: they are re-derived on every
 * launch with the current environment, overrides and rules, so a fix to the derivation reaches cached
 * terminals immediately. Each entry can also hold per-terminal overrides (Settings › Display).
 *
 * File rules (DECISIONS.md engineering rules): versioned, written atomically (temp file + rename),
 * mode 0600 in a 0700 directory. Corrupt files and entries are ignored, never fatal: the probe
 * simply runs again. Writes re-read the file first, so two processes only race on the same entry.
 */

import * as nodeFs from 'node:fs';
import { dirname } from 'node:path';
import type { CapsOverrides, ColorDepth, GlyphTier, Size, Tier } from '../contracts/index.js';
import type { Env, EnvFingerprint } from './env.js';
import type { DecrpmValue, ProbeFacts, WidthFacts } from './probe.js';

/** Bumped when the file layout or the meaning of a fact changes; older files are ignored. */
export const CAPS_CACHE_VERSION = 1;

/** Entries kept; the least recently saved go first. */
export const CAPS_CACHE_MAX_ENTRIES = 32;

/** One cached terminal. */
export interface CachedTerminal {
  /** Environment key (see `cacheKey`). */
  readonly key: string;
  /** Wall-clock ms when the facts were saved (for eviction and `sudocade doctor`). */
  readonly savedAt: number;
  readonly facts: ProbeFacts;
  /** Per-terminal overrides from Settings › Display. */
  readonly overrides?: CapsOverrides;
}

/** The cache as the session uses it. */
export interface CapsCache {
  get(key: string): CachedTerminal | undefined;
  /** Saves facts for `key`, keeping its overrides. */
  put(key: string, facts: ProbeFacts): void;
  /** Sets (or with undefined, clears) the per-terminal overrides of `key`. */
  setOverrides(key: string, overrides: CapsOverrides | undefined): void;
  delete(key: string): void;
  /** Every entry, most recently saved first. */
  list(): readonly CachedTerminal[];
}

/** The filesystem calls the file cache needs (a seam for tests). */
export interface CacheFs {
  readFileSync(path: string, encoding: 'utf8'): string;
  writeFileSync(path: string, data: string, options: { mode: number }): void;
  renameSync(from: string, to: string): void;
  mkdirSync(path: string, options: { recursive: true; mode: number }): unknown;
  unlinkSync(path: string): void;
}

/** Options for `createFileCapsCache`. */
export interface FileCapsCacheOptions {
  /** Wall clock for `savedAt` (not simulation time, so Date.now is fine here). */
  readonly now?: () => number;
  readonly maxEntries?: number;
  readonly fs?: CacheFs;
  /** Called with write errors (the cache never throws: a failed save only costs a probe). */
  readonly onError?: (error: unknown) => void;
}

/**
 * Identifies "the same terminal" before anything was asked. XTVERSION is learned only by probing,
 * so the key uses what the environment says: platform, TERM, TERM_PROGRAM and its version, iTerm2's
 * SSH-surviving LC_TERMINAL, the multiplexer stack, local or SSH, and which terminal markers are
 * present (presence only: values such as WT_SESSION are per window).
 */
export function cacheKey(fp: EnvFingerprint, env: Env): string {
  const markers = ['KITTY_WINDOW_ID', 'GHOSTTY_RESOURCES_DIR', 'WT_SESSION', 'ALACRITTY_WINDOW_ID', 'WEZTERM_PANE', 'ITERM_SESSION_ID']
    .filter((name) => (env[name] ?? '') !== '')
    .map((name) => name.toLowerCase());
  const program = env['TERM_PROGRAM'] ?? '';
  const version = env['TERM_PROGRAM_VERSION'] ?? '';
  const parts = [
    fp.caps.platform,
    `term=${fp.term ?? ''}`,
    `program=${program}${version !== '' ? `@${version}` : ''}`,
    ...(env['LC_TERMINAL'] !== undefined ? [`lc=${env['LC_TERMINAL']}@${env['LC_TERMINAL_VERSION'] ?? ''}`] : []),
    ...(env['KONSOLE_VERSION'] !== undefined ? [`konsole=${env['KONSOLE_VERSION']}`] : []),
    ...(env['VTE_VERSION'] !== undefined ? [`vte=${env['VTE_VERSION']}`] : []),
    `mux=${fp.caps.mux.join('>')}`,
    fp.caps.isSsh ? 'ssh' : 'local',
    ...(markers.length > 0 ? [`markers=${markers.join(',')}`] : []),
  ];
  return parts.join('|');
}

// ─── Validation (the file is user-editable and may be from another version) ─────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function intIn(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function intArray(v: unknown): readonly number[] | undefined {
  return Array.isArray(v) && v.length <= 64 && v.every((n) => intIn(n, 0, 1_000_000)) ? (v as number[]) : undefined;
}

function size(v: unknown): Size | undefined {
  return isRecord(v) && intIn(v['width'], 1, 100_000) && intIn(v['height'], 1, 100_000) ? { width: v['width'], height: v['height'] } : undefined;
}

function widths(v: unknown): WidthFacts | undefined {
  if (!isRecord(v)) return undefined;
  const { ambiguous, emoji, vs16, zwj } = v;
  return intIn(ambiguous, 0, 8) && intIn(emoji, 0, 8) && intIn(vs16, 0, 8) && intIn(zwj, 0, 8) ? { ambiguous, emoji, vs16, zwj } : undefined;
}

/** Validates facts read from disk; anything malformed makes the whole entry unusable. */
export function parseFacts(v: unknown): ProbeFacts | undefined {
  if (!isRecord(v)) return undefined;
  if (typeof v['answered'] !== 'boolean' || !intIn(v['durationMs'], 0, 600_000) || !intIn(v['timeoutMs'], 0, 600_000)) return undefined;
  if (!isRecord(v['modes'])) return undefined;
  const modes: Record<string, DecrpmValue> = {};
  for (const [mode, value] of Object.entries(v['modes'])) {
    if (!/^\d{1,5}$/.test(mode) || !intIn(value, 0, 4)) return undefined;
    modes[mode] = value as DecrpmValue;
  }
  const out: { -readonly [K in keyof ProbeFacts]: ProbeFacts[K] } = {
    answered: v['answered'],
    durationMs: v['durationMs'],
    timeoutMs: v['timeoutMs'],
    modes,
  };
  const da1 = intArray(v['da1']);
  if (da1 !== undefined) out.da1 = da1;
  const da2 = intArray(v['da2']);
  if (da2 !== undefined) out.da2 = da2;
  if (typeof v['xtversion'] === 'string' && v['xtversion'].length <= 256) out.xtversion = v['xtversion'];
  if (intIn(v['kittyFlags'], 0, 31)) out.kittyFlags = v['kittyFlags'];
  if (intIn(v['kittyHonoured'], 0, 31)) out.kittyHonoured = v['kittyHonoured'];
  if (intIn(v['fg'], 0, 0xffffff)) out.fg = v['fg'];
  if (intIn(v['bg'], 0, 0xffffff)) out.bg = v['bg'];
  const cellPx = size(v['cellPx']);
  if (cellPx !== undefined) out.cellPx = cellPx;
  const textPx = size(v['textPx']);
  if (textPx !== undefined) out.textPx = textPx;
  if (typeof v['rgb'] === 'boolean') out.rgb = v['rgb'];
  if (typeof v['kittyGraphics'] === 'boolean') out.kittyGraphics = v['kittyGraphics'];
  const w = widths(v['widths']);
  if (w !== undefined) out.widths = w;
  return out;
}

const TIERS: readonly Tier[] = ['A', 'B', 'C', 'D'];
const DEPTHS: readonly ColorDepth[] = ['truecolor', '256', '16', 'mono'];

/** Validates stored overrides; unknown or malformed fields are dropped. */
export function parseOverrides(v: unknown): CapsOverrides | undefined {
  if (!isRecord(v)) return undefined;
  const out: { -readonly [K in keyof CapsOverrides]: CapsOverrides[K] } = {};
  const tier = TIERS.find((t) => t === v['tier']);
  if (tier !== undefined) out.tier = tier;
  const depth = DEPTHS.find((d) => d === v['colorDepth']);
  if (depth !== undefined) out.colorDepth = depth;
  if (intIn(v['glyphTier'], 0, 3)) out.glyphTier = v['glyphTier'] as GlyphTier;
  if (v['keyboard'] === 'auto' || v['keyboard'] === 'legacy') out.keyboard = v['keyboard'];
  if (v['graphics'] === 'auto' || v['graphics'] === 'cells' || v['graphics'] === 'kitty' || v['graphics'] === 'sixel') out.graphics = v['graphics'];
  if (intIn(v['fpsCap'], 1, 240)) out.fpsCap = v['fpsCap'];
  if (typeof v['useTerminalBackground'] === 'boolean') out.useTerminalBackground = v['useTerminalBackground'];
  if (v['repaint'] === 'auto' || v['repaint'] === 'diff' || v['repaint'] === 'full') out.repaint = v['repaint'];
  return Object.keys(out).length > 0 ? out : undefined;
}

interface CacheFile {
  readonly version: number;
  readonly terminals: Record<string, { readonly savedAt: number; readonly facts: ProbeFacts; readonly overrides?: CapsOverrides }>;
}

function parseFile(text: string): Map<string, CachedTerminal> {
  const entries = new Map<string, CachedTerminal>();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return entries;
  }
  if (!isRecord(data) || data['version'] !== CAPS_CACHE_VERSION || !isRecord(data['terminals'])) return entries;
  for (const [key, raw] of Object.entries(data['terminals'])) {
    if (!isRecord(raw) || typeof raw['savedAt'] !== 'number' || !Number.isFinite(raw['savedAt'])) continue;
    const facts = parseFacts(raw['facts']);
    if (facts === undefined) continue;
    const overrides = parseOverrides(raw['overrides']);
    entries.set(key, { key, savedAt: raw['savedAt'], facts, ...(overrides !== undefined ? { overrides } : {}) });
  }
  return entries;
}

function byRecency(entries: Iterable<CachedTerminal>): CachedTerminal[] {
  return [...entries].sort((a, b) => b.savedAt - a.savedAt);
}

/** A cache that lives in memory only (tests, `--no-cache`, read-only homes). */
export function createMemoryCapsCache(now: () => number = Date.now): CapsCache {
  const entries = new Map<string, CachedTerminal>();
  return {
    get: (key) => entries.get(key),
    put(key, facts) {
      const old = entries.get(key);
      entries.set(key, { key, savedAt: now(), facts, ...(old?.overrides !== undefined ? { overrides: old.overrides } : {}) });
    },
    setOverrides(key, overrides) {
      const old = entries.get(key);
      if (old === undefined) return;
      const { overrides: _old, ...rest } = old;
      entries.set(key, overrides === undefined ? rest : { ...rest, overrides });
    },
    delete: (key) => {
      entries.delete(key);
    },
    list: () => byRecency(entries.values()),
  };
}

/** The file-backed cache at `path` (normally `terminalsCachePath(sudocadeHome(…))`). */
export function createFileCapsCache(path: string, options: FileCapsCacheOptions = {}): CapsCache {
  const fs: CacheFs = options.fs ?? nodeFs;
  const now = options.now ?? Date.now;
  const maxEntries = options.maxEntries ?? CAPS_CACHE_MAX_ENTRIES;
  const report = (error: unknown): void => options.onError?.(error);

  const load = (): Map<string, CachedTerminal> => {
    try {
      return parseFile(fs.readFileSync(path, 'utf8'));
    } catch {
      return new Map();
    }
  };

  const save = (entries: Map<string, CachedTerminal>): void => {
    const kept = byRecency(entries.values()).slice(0, maxEntries);
    const file: CacheFile = {
      version: CAPS_CACHE_VERSION,
      terminals: Object.fromEntries(kept.map((e) => [e.key, { savedAt: e.savedAt, facts: e.facts, ...(e.overrides !== undefined ? { overrides: e.overrides } : {}) }])),
    };
    const tmp = `${path}.${process.pid}.${now()}.tmp`;
    try {
      fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, path);
    } catch (error) {
      report(error);
      try {
        fs.unlinkSync(tmp);
      } catch {
        // The temp file was never created.
      }
    }
  };

  const update = (change: (entries: Map<string, CachedTerminal>) => boolean): void => {
    const entries = load();
    if (change(entries)) save(entries);
  };

  return {
    get: (key) => load().get(key),
    put(key, facts) {
      update((entries) => {
        const old = entries.get(key);
        entries.set(key, { key, savedAt: now(), facts, ...(old?.overrides !== undefined ? { overrides: old.overrides } : {}) });
        return true;
      });
    },
    setOverrides(key, overrides) {
      update((entries) => {
        const old = entries.get(key);
        if (old === undefined) return false;
        const { overrides: _old, ...rest } = old;
        entries.set(key, overrides === undefined ? rest : { ...rest, overrides });
        return true;
      });
    },
    delete(key) {
      update((entries) => entries.delete(key));
    },
    list: () => byRecency(load().values()),
  };
}
