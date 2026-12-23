/**
 * What `store/duck.json` holds (version 1) and every change the hub makes to it, as pure functions
 * on plain data. The store (src/hub/store) reads and writes the file; nothing here touches a disk.
 *
 * The shape leaves room for what comes after Phase 2 without a migration: the slots of later
 * systems (traits, skills, achievements, dailies, streaks) are already in the file, empty, and are
 * carried through untouched; so is every key this build does not know (the `breadcrumbs` of earlier
 * builds among them). Nothing in this build reads them or shows a control for them.
 *
 *   { "v": 1,
 *     "duck":  { "name": "Pip", "breed": "mallard", "hatchedAt": 1797000000000 },   // absent: an egg
 *     "xp": 1234,                 // total, on the Phase 2 curve (rules.ts); the level follows from it
 *     "celebrated": 7,            // the last level whose banner was shown
 *     "zen": false,
 *     "today": { "day": "2026-12-20", "plays": { "snake": 3 } },   // the daily soft cap
 *     "games": { "snake": { "wins": 0, "losses": 0, "draws": 0, "finishes": 12, "bests": 2, "xp": 310 } },
 *     "tally": { "games": 310, "returns": 15, "promptReturns": 3, "imported": 0 },
 *     "imports": { "claude-game-0.2": { "at": 1797000000000, "level": 10, "xp": 2100, "games": 9 } },
 *     "coins": 42,                // absent: this duck has had no purse yet (`openPurse`)
 *     "cosmetics": { "owned": ["beanie"], "equipped": { "head": "beanie" } },      // the shop (shop.ts)
 *     "traits": {}, "skills": [], "skillPoints": 0, "achievements": {}, "daily": {}, "streak": {} }
 *
 * What a newer build sells stays owned and worn in the file, though this one cannot show it.
 */

import type { DuckWear, JsonValue, WearSlot } from '../../engine/contracts/index.js';
import { DEFAULT_BREED, LEVEL_COINS, MAX_COINS, cleanName, countPlay, gainXp, isBreed, levelFor, xpAtLevel, MAX_LEVEL, xpToNext, type Award, type BreedId, type DayPlays, type PlayOutcome } from './rules.js';
import { SHOP_SLOTS, shopItem } from './shop.js';

/** The file's name under `store/`. */
export const DUCK_FILE = 'duck.json';

/** The schema version this build writes. */
export const DUCK_FILE_VERSION = 1;

/** Game ids as the catalog writes them. */
const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const isGameId = (v: unknown): v is string => typeof v === 'string' && v.length <= 32 && GAME_ID.test(v);

/** Most games tracked (a damaged file cannot grow the store without bound). */
const MAX_GAMES = 256;

/** The duck, once hatched. */
export interface DuckIdentity {
  readonly name: string;
  readonly breed: BreedId;
  /** Epoch ms. */
  readonly hatchedAt: number;
}

/** How one game went over time. */
export interface GameRecord {
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  /** Runs played to their end (score games). */
  readonly finishes: number;
  /** Personal bests set. */
  readonly bests: number;
  /** XP this game earned. */
  readonly xp: number;
}

/** A one-time import that ran. */
export interface ImportRecord {
  /** Epoch ms. */
  readonly at: number;
  /** The level it brought. */
  readonly level: number;
  /** The XP it had in its own curve. */
  readonly xp: number;
  /** Games whose numbers came along. */
  readonly games: number;
}

/** Where the duck's XP came from. */
export interface XpTally {
  /** From finished games. */
  readonly games: number;
  /** From Prompt Returns. */
  readonly returns: number;
  /** Prompt Returns earned. */
  readonly promptReturns: number;
  /** Brought by an import. */
  readonly imported: number;
}

/** What the duck owns and wears. Ids and places this build does not know are kept as found. */
export interface Cosmetics {
  readonly owned: readonly string[];
  /** Place → id. */
  readonly equipped: Readonly<Record<string, string>>;
}

/** Slots of systems that arrive after Phase 2: kept as found, never read or shown by this build. */
export interface DuckLater {
  readonly traits: Readonly<Record<string, number>>;
  readonly skills: readonly string[];
  readonly skillPoints: number;
  readonly achievements: Readonly<Record<string, JsonValue>>;
  readonly daily: Readonly<Record<string, JsonValue>>;
  readonly streak: Readonly<Record<string, JsonValue>>;
}

/** `store/duck.json`, parsed. */
export interface DuckFile {
  /** Absent until the player hatches the egg. */
  readonly duck?: DuckIdentity;
  /** Total XP on the Phase 2 curve. */
  readonly xp: number;
  /** The last level whose banner was shown (a banner is owed while the level is above it). */
  readonly celebrated: number;
  readonly zen: boolean;
  readonly today: DayPlays;
  readonly games: Readonly<Record<string, GameRecord>>;
  readonly tally: XpTally;
  readonly imports: Readonly<Record<string, ImportRecord>>;
  /** Coins to spend. Absent until the first ones come in: what the levels before were worth is owed then. */
  readonly coins?: number;
  readonly cosmetics: Cosmetics;
  readonly later: DuckLater;
  /** Keys this build does not know, written back untouched. */
  readonly extra: Readonly<Record<string, JsonValue>>;
}

const EMPTY_LATER: DuckLater = Object.freeze({ traits: {}, skills: [], skillPoints: 0, achievements: {}, daily: {}, streak: {} });
const EMPTY_COSMETICS: Cosmetics = Object.freeze({ owned: [], equipped: {} });
const EMPTY_GAME: GameRecord = Object.freeze({ wins: 0, losses: 0, draws: 0, finishes: 0, bests: 0, xp: 0 });
const EMPTY_TALLY: XpTally = Object.freeze({ games: 0, returns: 0, promptReturns: 0, imported: 0 });

/** A fresh install: an egg with nothing earned. */
export function emptyDuckFile(): DuckFile {
  return { xp: 0, celebrated: 1, zen: false, today: { day: '', plays: {} }, games: {}, tally: EMPTY_TALLY, imports: {}, cosmetics: EMPTY_COSMETICS, later: EMPTY_LATER, extra: {} };
}

const KNOWN_KEYS = new Set(['v', 'duck', 'xp', 'celebrated', 'zen', 'today', 'games', 'tally', 'imports', 'traits', 'skills', 'skillPoints', 'coins', 'cosmetics', 'achievements', 'daily', 'streak']);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown, max = Number.MAX_SAFE_INTEGER): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.floor(v)) : 0);
const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 64).slice(0, max) : []);

/** Total XP at the top of the last level: nothing in the file may claim more. */
const MAX_XP = xpAtLevel(MAX_LEVEL) + xpToNext(MAX_LEVEL);

/**
 * A duck file from raw JSON of the current version. Lenient field by field (a bad one falls back to
 * its default, so one damaged number never costs the rest); undefined when `raw` is no duck file.
 */
export function parseDuckFile(raw: Record<string, unknown>): DuckFile | undefined {
  // A file with none of its own keys is something else that happens to carry a `v`.
  if (!('xp' in raw) && !('duck' in raw) && !('games' in raw) && !('today' in raw)) return Object.keys(raw).every((k) => k === 'v') ? emptyDuckFile() : undefined;
  const base = emptyDuckFile();
  const xp = count(raw.xp, MAX_XP);
  const level = levelFor(xp).level;

  let duck: DuckIdentity | undefined;
  if (isRecord(raw.duck)) {
    const name = cleanName(raw.duck.name);
    if (name !== undefined) duck = { name, breed: isBreed(raw.duck.breed) ? raw.duck.breed : DEFAULT_BREED, hatchedAt: count(raw.duck.hatchedAt) };
  }

  let today = base.today;
  if (isRecord(raw.today) && typeof raw.today.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.today.day) && isRecord(raw.today.plays)) {
    const plays: Record<string, number> = {};
    for (const [id, n] of Object.entries(raw.today.plays).slice(0, MAX_GAMES)) if (isGameId(id) && count(n) > 0) plays[id] = count(n, 1_000_000);
    today = { day: raw.today.day, plays };
  }

  const games: Record<string, GameRecord> = {};
  if (isRecord(raw.games)) {
    for (const [id, g] of Object.entries(raw.games).slice(0, MAX_GAMES)) {
      if (!isGameId(id) || !isRecord(g)) continue;
      games[id] = { wins: count(g.wins), losses: count(g.losses), draws: count(g.draws), finishes: count(g.finishes), bests: count(g.bests), xp: count(g.xp) };
    }
  }

  const t = isRecord(raw.tally) ? raw.tally : {};
  const tally: XpTally = { games: count(t.games), returns: count(t.returns), promptReturns: count(t.promptReturns), imported: count(t.imported) };

  const imports: Record<string, ImportRecord> = {};
  if (isRecord(raw.imports)) {
    for (const [id, r] of Object.entries(raw.imports).slice(0, 16)) {
      if (id.length > 64 || !isRecord(r)) continue;
      imports[id] = { at: count(r.at), level: Math.max(1, count(r.level, MAX_LEVEL)), xp: count(r.xp), games: count(r.games) };
    }
  }

  const traits: Record<string, number> = {};
  if (isRecord(raw.traits)) for (const [k, n] of Object.entries(raw.traits).slice(0, 64)) if (typeof n === 'number' && Number.isFinite(n)) traits[k] = n;
  const later: DuckLater = {
    traits,
    skills: strings(raw.skills, 256),
    skillPoints: count(raw.skillPoints),
    achievements: isRecord(raw.achievements) ? (raw.achievements as Record<string, JsonValue>) : {},
    daily: isRecord(raw.daily) ? (raw.daily as Record<string, JsonValue>) : {},
    streak: isRecord(raw.streak) ? (raw.streak as Record<string, JsonValue>) : {},
  };

  const extra: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(raw)) if (!KNOWN_KEYS.has(k) && v !== undefined) extra[k] = v as JsonValue;

  return {
    ...(duck !== undefined ? { duck } : {}),
    xp,
    // Never above the level: a banner cannot be owed for a level the duck is not at.
    celebrated: Math.min(level, Math.max(1, count(raw.celebrated, MAX_LEVEL) || 1)),
    zen: raw.zen === true,
    today,
    games,
    tally,
    imports,
    // A damaged purse is an empty one: the welcome purse is given once.
    ...('coins' in raw ? { coins: count(raw.coins, MAX_COINS) } : {}),
    cosmetics: parseCosmetics(raw.cosmetics),
    later,
    extra,
  };
}

/** What is owned and worn. A known thing is only worn in its own place, and what is worn is owned. */
function parseCosmetics(raw: unknown): Cosmetics {
  if (!isRecord(raw)) return EMPTY_COSMETICS;
  const owned = new Set(strings(raw.owned, 1024));
  const equipped: Record<string, string> = {};
  if (isRecord(raw.equipped)) {
    for (const [slot, id] of Object.entries(raw.equipped).slice(0, 64)) {
      if (typeof id !== 'string' || id.length > 64) continue;
      const known = shopItem(id);
      if (known !== undefined && known.slot !== slot) continue;
      equipped[slot] = id;
      owned.add(id);
    }
  }
  return { owned: [...owned], equipped };
}

/** The JSON written for a duck file (the store adds `v`). Unknown keys first, so a known key always wins. */
export function serializeDuckFile(file: DuckFile): Record<string, unknown> {
  return {
    ...file.extra,
    ...(file.duck !== undefined ? { duck: { name: file.duck.name, breed: file.duck.breed, hatchedAt: file.duck.hatchedAt } } : {}),
    xp: file.xp,
    celebrated: file.celebrated,
    zen: file.zen,
    today: file.today,
    games: file.games,
    tally: file.tally,
    imports: file.imports,
    ...(file.coins !== undefined ? { coins: file.coins } : {}),
    cosmetics: file.cosmetics,
    traits: file.later.traits,
    skills: file.later.skills,
    skillPoints: file.later.skillPoints,
    achievements: file.later.achievements,
    daily: file.later.daily,
    streak: file.later.streak,
  };
}

// ─── Changes ─────────────────────────────────────────────────────────────────────────────────────

/** The level of a file's XP. */
export function levelOf(file: Pick<DuckFile, 'xp'>): number {
  return levelFor(file.xp).level;
}

/** The coins of a file: a duck that never had a purse has what its levels are worth. */
export function coinsOf(file: Pick<DuckFile, 'xp' | 'coins'>): number {
  return file.coins ?? Math.min(MAX_COINS, LEVEL_COINS * (levelOf(file) - 1));
}

/**
 * The welcome purse: coins for the levels a duck reached before there were any. Once and only once,
 * because the coins are in the file from then on (and an older build carries them along).
 */
export function openPurse(file: DuckFile): DuckFile {
  return file.coins !== undefined || levelOf(file) <= 1 ? file : { ...file, coins: coinsOf(file) };
}

/** Adds XP and coins; every level it brings adds its own coins. */
function earn(file: DuckFile, xp: number, coins: number): Pick<DuckFile, 'xp' | 'coins'> {
  const gain = gainXp(file.xp, xp);
  return { xp: gain.xp, coins: Math.min(MAX_COINS, coinsOf(file) + count(coins) + LEVEL_COINS * gain.levels) };
}

/** Buys a thing and puts it on. Nothing changes when it is not sold here, owned already or too dear. */
export function buyItem(file: DuckFile, id: string): DuckFile {
  const item = shopItem(id);
  if (item === undefined || file.cosmetics.owned.includes(id) || coinsOf(file) < item.price) return file;
  const { owned, equipped } = file.cosmetics;
  return { ...file, coins: coinsOf(file) - item.price, cosmetics: { owned: [...owned, id], equipped: { ...equipped, [item.slot]: id } } };
}

/** Puts an owned thing on its place, or (undefined) takes off what is there. */
export function wearItem(file: DuckFile, slot: WearSlot, id: string | undefined): DuckFile {
  const { owned, equipped } = file.cosmetics;
  if (!SHOP_SLOTS.includes(slot) || equipped[slot] === id) return file;
  if (id !== undefined && (shopItem(id)?.slot !== slot || !owned.includes(id))) return file;
  const { [slot]: _off, ...rest } = equipped;
  return { ...file, cosmetics: { owned, equipped: id === undefined ? rest : { ...rest, [slot]: id } } };
}

/** What the duck has on, place by place. */
export function wearOf(file: Pick<DuckFile, 'cosmetics'>): DuckWear {
  return Object.fromEntries(SHOP_SLOTS.flatMap((slot) => (file.cosmetics.equipped[slot] !== undefined ? [[slot, file.cosmetics.equipped[slot]]] : [])));
}

/**
 * Hatches the egg (or does nothing when the name is no name). XP earned while it was an egg comes
 * along; the levels it already covers are not announced one by one (the hatch is the celebration).
 */
export function hatch(file: DuckFile, name: unknown, breed: unknown, now: number): DuckFile {
  const clean = cleanName(name);
  if (clean === undefined || file.duck !== undefined) return file;
  return { ...file, duck: { name: clean, breed: isBreed(breed) ? breed : DEFAULT_BREED, hatchedAt: Math.max(0, Math.floor(now)) }, celebrated: levelOf(file) };
}

/** Renames the duck (nothing changes for an egg, an empty name or the same name). */
export function rename(file: DuckFile, name: unknown): DuckFile {
  const clean = cleanName(name);
  if (clean === undefined || file.duck === undefined || file.duck.name === clean) return file;
  return { ...file, duck: { ...file.duck, name: clean } };
}

/** Picks another breed (a look, nothing else). */
export function setBreed(file: DuckFile, breed: unknown): DuckFile {
  if (!isBreed(breed) || file.duck === undefined || file.duck.breed === breed) return file;
  return { ...file, duck: { ...file.duck, breed } };
}

/** Turns Zen mode on or off. Levels reached before are not announced when it is turned off again. */
export function setZen(file: DuckFile, on: boolean): DuckFile {
  if (file.zen === on) return file;
  return { ...file, zen: on, celebrated: levelOf(file) };
}

/** A finished run for `applyResult`. */
export interface ResultInput {
  readonly gameId: string;
  readonly outcome: PlayOutcome;
  readonly award: Award;
  /** The local day of the result. */
  readonly day: string;
}

/** Books a finished run: the game's record, today's count, the XP and the coins it earned. */
export function applyResult(file: DuckFile, input: ResultInput): DuckFile {
  if (!isGameId(input.gameId) || input.outcome === 'abandoned') return file;
  if (!(input.gameId in file.games) && Object.keys(file.games).length >= MAX_GAMES) return file;
  const prev = file.games[input.gameId] ?? EMPTY_GAME;
  const xp = input.award.xp;
  const record: GameRecord = {
    wins: prev.wins + (input.outcome === 'win' ? 1 : 0),
    losses: prev.losses + (input.outcome === 'loss' ? 1 : 0),
    draws: prev.draws + (input.outcome === 'draw' ? 1 : 0),
    finishes: prev.finishes + (input.outcome === 'finish' ? 1 : 0),
    bests: prev.bests + (input.award.kind === 'best' ? 1 : 0),
    xp: prev.xp + xp,
  };
  return {
    ...file,
    ...earn(file, xp, input.award.coins),
    games: { ...file.games, [input.gameId]: record },
    today: input.award.counts ? countPlay(file.today, input.day, input.gameId) : file.today,
    tally: { ...file.tally, games: file.tally.games + xp },
  };
}

/** Books a Prompt Return of `xp` XP. */
export function applyPromptReturn(file: DuckFile, xp: number): DuckFile {
  if (!(xp > 0)) return file;
  return { ...file, ...earn(file, xp, 0), tally: { ...file.tally, returns: file.tally.returns + xp, promptReturns: file.tally.promptReturns + 1 } };
}

/** Adds XP and coins that are not a game's or a Prompt Return's (an achievement's medal). */
export function applyBonus(file: DuckFile, xp: number, coins = 0): DuckFile {
  if (!(xp > 0) && !(coins > 0)) return file;
  return { ...file, ...earn(file, xp, coins) };
}

/** The level-up banner was seen: nothing is owed up to the current level. */
export function celebrate(file: DuckFile): DuckFile {
  const level = levelOf(file);
  return file.celebrated === level ? file : { ...file, celebrated: level };
}

/** The banner a file owes: the level reached and the one last celebrated. Never for an egg or in Zen mode. */
export function owedLevelUp(file: DuckFile): { readonly from: number; readonly level: number } | undefined {
  if (file.duck === undefined || file.zen) return undefined;
  const level = levelOf(file);
  return level > file.celebrated ? { from: file.celebrated, level } : undefined;
}

/** What an import brings. */
export interface ImportInput {
  readonly id: string;
  /** Epoch ms. */
  readonly at: number;
  /** XP on the Phase 2 curve to add. */
  readonly xp: number;
  /** The XP as the source counted it, and the level it had there. */
  readonly sourceXp: number;
  readonly sourceLevel: number;
  /** Win, loss and draw counts per game. */
  readonly games: Readonly<Record<string, Pick<GameRecord, 'wins' | 'losses' | 'draws'>>>;
  /** A day streak the source kept: stored in the streak slot for the phase that brings streaks, shown nowhere yet. */
  readonly streak?: { readonly current: number; readonly best: number; readonly lastDay?: string };
}

/**
 * Books a one-time import (idempotent: an id that ran before changes nothing). The XP is added to
 * what the duck already has, and levels it brings are not announced.
 */
export function applyImport(file: DuckFile, input: ImportInput): DuckFile {
  if (input.id in file.imports) return file;
  const games: Record<string, GameRecord> = { ...file.games };
  let brought = 0;
  for (const [id, g] of Object.entries(input.games)) {
    if (!isGameId(id) || (!(id in games) && Object.keys(games).length >= MAX_GAMES)) continue;
    const prev = games[id] ?? EMPTY_GAME;
    games[id] = { ...prev, wins: prev.wins + count(g.wins), losses: prev.losses + count(g.losses), draws: prev.draws + count(g.draws) };
    brought++;
  }
  const added = count(input.xp);
  const xp = gainXp(file.xp, added).xp;
  return {
    ...file,
    // Without a purse yet, the welcome purse covers these levels too.
    ...(file.coins !== undefined ? earn(file, added, 0) : { xp }),
    celebrated: levelFor(xp).level,
    games,
    tally: { ...file.tally, imported: file.tally.imported + added },
    // Kept for later, and never over a streak that is already there.
    ...(input.streak !== undefined && Object.keys(file.later.streak).length === 0
      ? { later: { ...file.later, streak: { current: count(input.streak.current), best: count(input.streak.best), ...(input.streak.lastDay !== undefined ? { lastDay: input.streak.lastDay } : {}) } } }
      : {}),
    imports: { ...file.imports, [input.id]: { at: Math.max(0, Math.floor(input.at)), level: Math.max(1, count(input.sourceLevel, MAX_LEVEL)), xp: count(input.sourceXp), games: brought } },
  };
}

/** What a duck store gives the progress service (src/hub/store `StoreFile<DuckFile>` fits). */
export interface DuckFileStore {
  get(): DuckFile;
  update(change: (current: DuckFile) => DuckFile): DuckFile;
  subscribe(listener: (value: DuckFile, previous: DuckFile) => void): () => void;
  /** Why changes are not saved, when they are not. */
  readonly readOnly: string | undefined;
  problems(): readonly string[];
}

/** A duck store in memory (tests, stories, and a hub whose store could not open). */
export function memoryDuckStore(initial: DuckFile = emptyDuckFile(), readOnly?: string): DuckFileStore {
  let value = initial;
  const listeners = new Set<(value: DuckFile, previous: DuckFile) => void>();
  return {
    get: () => value,
    update(change) {
      const previous = value;
      const next = change(previous);
      if (next === previous) return previous;
      value = next;
      for (const l of [...listeners]) l(next, previous);
      return next;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    readOnly,
    problems: () => (readOnly !== undefined ? [readOnly] : []),
  };
}
