/**
 * What `store/achievements.json` holds (version 1) and every change the hub makes to it, as pure
 * functions on plain data. The store (src/hub/store) reads and writes the file; service.ts decides
 * when; nothing here touches a disk or a clock.
 *
 *   { "v": 1,
 *     "since": 1797000000000,                       // when earlier progress was credited (once)
 *     "unlocked": { "snake/appetizer": 1797000000000 },
 *     "games": { "snake": {
 *       "score": 740, "streak": 0, "days": 2, "lastDay": "2026-12-22",
 *       "totals": { "apples": 61 },                 // lifetime sums of the game's `stat` events
 *       "best": { "apples": 19 },                   // the most in a single run
 *       "counts": { "retry-loop": 4 },              // runs that met an 'ends' rule, by achievement id
 *       "shares": {},                               // progress (0..1) a game reported itself
 *       "run": { "seed": 7, "stats": { "apples": 3 } } } },   // the run under way, kept for Continue
 *     "hub": { "days": 2, "lastDay": "2026-12-22", "lan": 0, "beaten": { "claude": 1 } } }
 */

import type { AchievementSpec, BotLevel, JsonValue } from '../../engine/contracts/index.js';
import { RESULT_AGAINST, RESULT_SCORE } from '../../engine/contracts/index.js';
import type { PlayOutcome } from '../duck/index.js';

/** The file's name under `store/`. */
export const ACHIEVEMENTS_FILE = 'achievements.json';

/** The schema version this build writes. */
export const ACHIEVEMENTS_FILE_VERSION = 1;

/** Limits, so a damaged file or a chatty game cannot grow the store without bound. */
const MAX_GAMES = 256;
const MAX_KEYS = 128;
const MAX_UNLOCKED = 8192;

type Numbers = Readonly<Record<string, number>>;

/** What one game's rules are measured on. */
export interface GameProgress {
  /** The best score the player reached. */
  readonly score?: number;
  /** Wins in a row up to now. */
  readonly streak: number;
  /** Different days with a finished run, and the last of them. */
  readonly days: number;
  readonly lastDay?: string;
  readonly totals: Numbers;
  readonly best: Numbers;
  readonly counts: Numbers;
  readonly shares: Numbers;
  readonly run?: { readonly seed: number; readonly stats: Numbers };
}

/** What only the hub-wide achievements are measured on. */
export interface HubProgress {
  readonly days: number;
  readonly lastDay?: string;
  /** LAN matches finished. */
  readonly lan: number;
  /** Wins against each AI provider that really played, by provider id. */
  readonly beaten: Numbers;
}

export interface AchievementsFile {
  /** Epoch ms: when earlier progress was credited. Absent until that has happened. */
  readonly since?: number;
  /** Key to epoch ms, oldest first. */
  readonly unlocked: Numbers;
  readonly games: Readonly<Record<string, GameProgress>>;
  readonly hub: HubProgress;
  /** Keys this build does not know, written back untouched. */
  readonly extra: Readonly<Record<string, JsonValue>>;
}

export const EMPTY_PROGRESS: GameProgress = Object.freeze({ streak: 0, days: 0, totals: {}, best: {}, counts: {}, shares: {} });
const EMPTY_HUB: HubProgress = Object.freeze({ days: 0, lan: 0, beaten: {} });

export function emptyAchievementsFile(): AchievementsFile {
  return { unlocked: {}, games: {}, hub: EMPTY_HUB, extra: {} };
}

// ─── Reading and writing ─────────────────────────────────────────────────────────────────────────

const KNOWN_KEYS = new Set(['v', 'since', 'unlocked', 'games', 'hub']);
const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const UNLOCK_KEY = /^[a-z0-9-]+(?:\/[a-z0-9-]+)+$/;
const NAME = /^[A-Za-z0-9@][A-Za-z0-9@/._-]{0,63}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const count = (v: unknown): number => Math.min(Number.MAX_SAFE_INTEGER, Math.floor(amount(v)));
const dayOf = (v: unknown): { lastDay?: string } => (typeof v === 'string' && DAY.test(v) ? { lastDay: v } : {});

function numbers(v: unknown, name: RegExp = NAME, max = MAX_KEYS): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(v)) return out;
  for (const [k, n] of Object.entries(v).slice(0, max)) if (name.test(k) && typeof n === 'number' && Number.isFinite(n) && n >= 0) out[k] = n;
  return out;
}

/** A file from raw JSON of the current version: lenient field by field, undefined when it is something else. */
export function parseAchievementsFile(raw: Record<string, unknown>): AchievementsFile | undefined {
  if (!('unlocked' in raw) && !('games' in raw) && !('hub' in raw)) return Object.keys(raw).every((k) => k === 'v') ? emptyAchievementsFile() : undefined;
  const games: Record<string, GameProgress> = {};
  if (isRecord(raw.games)) {
    for (const [id, g] of Object.entries(raw.games).slice(0, MAX_GAMES)) {
      if (!GAME_ID.test(id) || !isRecord(g)) continue;
      games[id] = {
        ...(typeof g.score === 'number' && Number.isFinite(g.score) ? { score: g.score } : {}),
        streak: count(g.streak),
        days: count(g.days),
        ...dayOf(g.lastDay),
        totals: numbers(g.totals),
        best: numbers(g.best),
        counts: numbers(g.counts),
        shares: numbers(g.shares),
        ...(isRecord(g.run) && typeof g.run.seed === 'number' && Number.isFinite(g.run.seed) ? { run: { seed: g.run.seed, stats: numbers(g.run.stats) } } : {}),
      };
    }
  }
  const h = isRecord(raw.hub) ? raw.hub : {};
  const extra: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(raw)) if (!KNOWN_KEYS.has(k) && v !== undefined) extra[k] = v as JsonValue;
  return {
    ...(typeof raw.since === 'number' && Number.isFinite(raw.since) ? { since: count(raw.since) } : {}),
    unlocked: numbers(raw.unlocked, UNLOCK_KEY, MAX_UNLOCKED),
    games,
    hub: { days: count(h.days), ...dayOf(h.lastDay), lan: count(h.lan), beaten: numbers(h.beaten) },
    extra,
  };
}

/** The JSON written for a file (the store adds `v`). Unknown keys first, so a known key always wins. */
export function serializeAchievementsFile(file: AchievementsFile): Record<string, unknown> {
  return { ...file.extra, ...(file.since !== undefined ? { since: file.since } : {}), unlocked: file.unlocked, games: file.games, hub: file.hub };
}

// ─── Names and measures ──────────────────────────────────────────────────────────────────────────

/** An achievement id without the game's own prefix (Featherstorm's events carry one). */
export function localId(gameId: string, id: string): string {
  return id.startsWith(`${gameId}/`) ? id.slice(gameId.length + 1) : id;
}

/** `<gameId>/<id>`, as achievements are stored. */
export function keyOf(gameId: string, id: string): string {
  return `${gameId}/${localId(gameId, id)}`;
}

const at = (map: Numbers, key: string): number => {
  const v = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  return typeof v === 'number' ? v : 0;
};

/** How far a game's rule is, unclamped; undefined for an achievement only the game itself can award. */
export function measure(spec: AchievementSpec, gameId: string, p: GameProgress): { readonly have: number; readonly goal: number } | undefined {
  const rule = spec.rule;
  const id = localId(gameId, spec.id);
  if (rule === undefined) {
    const share = at(p.shares, id);
    return share > 0 ? { have: Math.floor(share * 100), goal: 100 } : undefined;
  }
  switch (rule.kind) {
    case 'total':
      return { have: at(p.totals, rule.stat), goal: rule.goal };
    case 'run':
      return { have: at(p.best, rule.stat), goal: rule.goal };
    case 'score':
      return { have: Math.max(0, p.score ?? 0), goal: rule.goal };
    case 'ends':
      return { have: at(p.counts, id), goal: rule.goal };
    case 'streak':
      return { have: p.streak, goal: rule.goal };
    case 'days':
      return { have: p.days, goal: rule.goal };
  }
}

/** The rule of `spec` is met. */
export function isMet(spec: AchievementSpec, gameId: string, p: GameProgress): boolean {
  const m = measure(spec, gameId, p);
  return m !== undefined && m.have >= m.goal;
}

// ─── Changes ─────────────────────────────────────────────────────────────────────────────────────

export function progressOf(file: AchievementsFile, gameId: string): GameProgress {
  return Object.prototype.hasOwnProperty.call(file.games, gameId) ? file.games[gameId]! : EMPTY_PROGRESS;
}

function withGame(file: AchievementsFile, gameId: string, change: (p: GameProgress) => GameProgress): AchievementsFile {
  const known = Object.prototype.hasOwnProperty.call(file.games, gameId);
  if (!GAME_ID.test(gameId) || (!known && Object.keys(file.games).length >= MAX_GAMES)) return file;
  const before = progressOf(file, gameId);
  const after = change(before);
  return after === before ? file : { ...file, games: { ...file.games, [gameId]: after } };
}

/** `map` with `key` set, unless that would grow it past its limit. */
function put(map: Numbers, key: string, value: number): Numbers {
  if (at(map, key) === value) return map;
  if (!NAME.test(key) || (!(key in map) && Object.keys(map).length >= MAX_KEYS)) return map;
  return { ...map, [key]: value };
}

/** A run begins: a continued one (the same seed) keeps its counters, any other starts from nothing. */
export function beginRun(file: AchievementsFile, gameId: string, seed: number, continued: boolean): AchievementsFile {
  return withGame(file, gameId, (p) => (continued && p.run?.seed === seed ? p : { ...p, run: { seed, stats: {} } }));
}

/** A `stat` event of the local player's run. */
export function bookStat(file: AchievementsFile, gameId: string, stat: string, delta: number): AchievementsFile {
  if (!(delta > 0) || !Number.isFinite(delta)) return file;
  return withGame(file, gameId, (p) => {
    const run = p.run ?? { seed: 0, stats: {} };
    const now = at(run.stats, stat) + delta;
    return { ...p, totals: put(p.totals, stat, at(p.totals, stat) + delta), run: { ...run, stats: put(run.stats, stat, now) }, best: put(p.best, stat, Math.max(now, at(p.best, stat))) };
  });
}

/** A score the local player reached. */
export function bookScore(file: AchievementsFile, gameId: string, score: number): AchievementsFile {
  if (!Number.isFinite(score)) return file;
  return withGame(file, gameId, (p) => (p.score !== undefined && p.score >= score ? p : { ...p, score }));
}

/** Progress (0..1) the game itself reported for one of its achievements. */
export function bookShare(file: AchievementsFile, gameId: string, id: string, share: number): AchievementsFile {
  if (!(share > 0)) return file;
  return withGame(file, gameId, (p) => ({ ...p, shares: put(p.shares, localId(gameId, id), Math.max(at(p.shares, localId(gameId, id)), Math.min(1, share))) }));
}

/** The end of a run, from the local player's side. */
export interface RunEnd {
  readonly outcome: PlayOutcome;
  readonly day: string;
  /** The built-in bot's level, when a bot held the other seat. */
  readonly level?: BotLevel;
  /** The result's `stats`. */
  readonly stats?: Numbers;
  /** The local player's final score, and the best of the others. */
  readonly score?: number;
  readonly against?: number;
  /** Only the outcome is certain (a LAN match: the numbers may be the other computer's). */
  readonly outcomeOnly?: boolean;
}

function nextDay<T extends { readonly days: number; readonly lastDay?: string }>(p: T, day: string): T {
  if (p.lastDay === undefined || day > p.lastDay) return { ...p, days: p.days + 1, lastDay: day };
  // Days behind: the clock was ahead once, so counting starts again from today. One day is a time zone.
  return Date.parse(p.lastDay) - Date.parse(day) > 86_400_000 ? { ...p, lastDay: day } : p;
}

/** An 'ends' rule holds for a run that ended so. */
function endMatches(rule: Extract<NonNullable<AchievementSpec['rule']>, { kind: 'ends' }>, end: RunEnd): boolean {
  if (rule.outcome !== undefined && rule.outcome !== end.outcome) return false;
  if (rule.level !== undefined && (end.outcomeOnly === true || rule.level !== end.level)) return false;
  if (rule.where === undefined) return true;
  if (end.outcomeOnly === true) return false;
  return rule.where.every((b) => {
    const v = b.stat === RESULT_SCORE ? end.score : b.stat === RESULT_AGAINST ? end.against : end.stats !== undefined && Object.prototype.hasOwnProperty.call(end.stats, b.stat) ? end.stats[b.stat] : undefined;
    return v !== undefined && (b.min === undefined || v >= b.min) && (b.max === undefined || v <= b.max);
  });
}

/**
 * Books the end of a run and clears its counters. An abandoned run keeps what it reached (bests,
 * totals) and counts as nothing else: no end, no day, and it does not break a streak.
 */
export function bookEnd(file: AchievementsFile, gameId: string, specs: readonly AchievementSpec[], end: RunEnd): AchievementsFile {
  const played = end.outcome !== 'abandoned';
  const booked = withGame(file, gameId, (p) => {
    let best = p.best;
    if (end.outcomeOnly !== true) for (const [k, v] of Object.entries(end.stats ?? {})) if (Number.isFinite(v) && v > at(best, k)) best = put(best, k, v);
    const seed = p.run?.seed;
    const base: GameProgress = { ...p, best, ...(seed !== undefined ? { run: { seed, stats: {} } } : {}) };
    if (!played) return base;
    let counts = p.counts;
    for (const spec of specs) {
      if (spec.rule?.kind !== 'ends' || !endMatches(spec.rule, end)) continue;
      const id = localId(gameId, spec.id);
      counts = put(counts, id, at(counts, id) + 1);
    }
    return nextDay({ ...base, counts, streak: end.outcome === 'win' ? p.streak + 1 : 0 }, end.day);
  });
  return played ? { ...booked, hub: nextDay(booked.hub, end.day) } : booked;
}

/** A win against an AI provider that really played the match. */
export function bookProviderWin(file: AchievementsFile, provider: string): AchievementsFile {
  return { ...file, hub: { ...file.hub, beaten: put(file.hub.beaten, provider, at(file.hub.beaten, provider) + 1) } };
}

/** A finished LAN match. */
export function bookLan(file: AchievementsFile): AchievementsFile {
  return { ...file, hub: { ...file.hub, lan: file.hub.lan + 1 } };
}

/** Unlocks `keys` at `now`; ones unlocked before keep their time. */
export function unlock(file: AchievementsFile, keys: readonly string[], now: number): AchievementsFile {
  const fresh = keys.filter((k) => !isUnlocked(file, k));
  if (fresh.length === 0) return file;
  const unlocked: Record<string, number> = { ...file.unlocked };
  for (const k of fresh) unlocked[k] = Math.max(0, Math.floor(now));
  return { ...file, unlocked };
}

export function isUnlocked(file: AchievementsFile, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(file.unlocked, key);
}

/** What the library and the duck's records say about one game played before achievements were kept. */
export interface PastPlay {
  readonly plays: number;
  readonly best?: number;
  readonly wins: number;
  readonly draws: number;
}

/**
 * Credits what earlier numbers prove, once per file: best scores, and runs, wins and draws for the
 * rules that ask for nothing more. Which level, which numbers or which days is not on record.
 */
export function creditPast(file: AchievementsFile, sets: Readonly<Record<string, readonly AchievementSpec[]>>, past: (gameId: string) => PastPlay | undefined, now: number): AchievementsFile {
  if (file.since !== undefined) return file;
  let next = file;
  for (const [gameId, specs] of Object.entries(sets)) {
    const p = past(gameId);
    if (p === undefined) continue;
    if (p.best !== undefined) next = bookScore(next, gameId, p.best);
    next = withGame(next, gameId, (g) => {
      let counts = g.counts;
      for (const spec of specs) {
        const rule = spec.rule;
        if (rule?.kind !== 'ends' || rule.level !== undefined || rule.where !== undefined) continue;
        const n = rule.outcome === 'win' ? p.wins : rule.outcome === 'draw' ? p.draws : p.plays;
        const id = localId(gameId, spec.id);
        if (n > at(counts, id)) counts = put(counts, id, n);
      }
      return counts === g.counts ? g : { ...g, counts };
    });
  }
  return { ...next, since: Math.max(0, Math.floor(now)) };
}

/** What an achievements store gives the service (src/hub/store `StoreFile<AchievementsFile>` fits). */
export interface AchievementsFileStore {
  get(): AchievementsFile;
  update(change: (current: AchievementsFile) => AchievementsFile): AchievementsFile;
  subscribe(listener: (value: AchievementsFile, previous: AchievementsFile) => void): () => void;
  /** Why changes are not saved, when they are not. */
  readonly readOnly: string | undefined;
  flush(): Promise<void>;
}

/** A store in memory (tests, and a hub whose store could not open). */
export function memoryAchievementsStore(initial: AchievementsFile = emptyAchievementsFile(), readOnly?: string): AchievementsFileStore {
  let value = initial;
  const listeners = new Set<(value: AchievementsFile, previous: AchievementsFile) => void>();
  return {
    get: () => value,
    update(change) {
      const previous = value;
      value = change(previous);
      if (value !== previous) for (const l of [...listeners]) l(value, previous);
      return value;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    readOnly,
    flush: () => Promise.resolve(),
  };
}
