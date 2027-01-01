/**
 * The hub's game catalog: every game the picker lists, whether it runs on the new engine or is a
 * classic (legacy Ink) game not yet ported (synthesis §4.1, §4.4 and §6.1; DECISIONS.md O9: no
 * Ports shelf).
 *
 * - **engine** games are `GameModule`s (engine contracts/game.ts) run by the game host inside the
 *   hub's game viewport, beside the sessions sidebar; their picker preview is a live attract demo.
 * - **classic** games are the 0.2 Ink games. The hub runs one as a child process
 *   (`sudocade classic <id>`) on the hub's own TTY: it suspends its terminal session
 *   (`TerminalSession.suspend()`, the teardown), lets the child own the terminal until it exits,
 *   then `resume()`s and repaints. While a classic game runs there is no sidebar (the child owns
 *   the whole window) and the preview shows the title card only. A classic entry turns into an
 *   engine entry the day its port lands: same id, so favourites and stats carry over.
 *
 * Entries are data plus a lazy `load`: listing, filtering and sorting never import game code.
 * The list itself lives in `src/games/catalog.ts` (`HUB_GAMES`).
 */

import { hex, type AnyGameModule, type Color, type ControlSchemeId, type GameCatalogEntry, type GameKind, type GameMeta, type Pacing, type PlayMode, type Tier, type TieredGlyph } from '../../engine/contracts/index.js';

/** How a game runs. */
export type GameRuntime = 'engine' | 'classic';

/** The sections of the game library: every game is in exactly one, and Home shows each as a place to open. */
export type CategoryShelf = 'arcade' | 'action' | 'puzzle' | 'board' | 'party';

/** The sections in Home's order. */
export const CATEGORY_SHELVES: readonly CategoryShelf[] = Object.freeze(['arcade', 'action', 'puzzle', 'board', 'party']);

/** Every shelf, in chip order (synthesis §4.1, without Ports: O9). */
export const SHELF_IDS = Object.freeze(['continue', 'favorites', 'recent', 'all', 'arcade', 'action', 'puzzle', 'board', 'party', 'versus'] as const);

/** A picker shelf. */
export type ShelfId = (typeof SHELF_IDS)[number];

/** Shelf chip labels. */
export const SHELF_LABELS: Readonly<Record<ShelfId, string>> = Object.freeze({
  continue: 'Continue',
  favorites: 'Favorites',
  recent: 'Recent',
  all: 'All',
  arcade: 'Arcade',
  action: 'Action',
  puzzle: 'Puzzle',
  board: 'Board',
  party: 'Party',
  versus: 'Versus',
});

/** The category shelf for an engine game kind. */
export function shelfForKind(kind: GameKind): CategoryShelf {
  switch (kind) {
    case 'arcade':
      return 'arcade';
    case 'action':
      return 'action';
    case 'board':
      return 'board';
    case 'puzzle':
    case 'word':
      return 'puzzle';
    case 'party':
    case 'quick':
      return 'party';
  }
}

/** What the picker shows about a game (no code). */
export interface HubGameInfo {
  /** Stable id (engine `meta.id`, legacy `GameDef.id`): CLI argument, save key, favourites key. */
  readonly id: string;
  readonly title: string;
  readonly tagline: string;
  readonly description: string;
  readonly shelf: CategoryShelf;
  readonly pacing: Pacing;
  readonly players: { readonly min: number; readonly max: number };
  readonly modes: readonly PlayMode[];
  /** Claude or Codex can sit in a seat (turn-based or blind-commit games only; synthesis §3.6). */
  readonly vsProviders: boolean;
  /** One line of controls (the play help sheet). */
  readonly controls: string;
  /** The how-to-play page (a game without one shows its controls line there). */
  readonly howTo?: HowTo;
  readonly minTier: Tier;
  readonly minCols: number;
  readonly minRows: number;
  readonly accent: Color;
  /** One or two columns at every tier (engine glyph.ts TieredGlyph). */
  readonly icon: TieredGlyph;
  /** 'new' for the NEW badge; 'fix-pending' while an originality fix (D6) is outstanding. */
  readonly badge?: 'new' | 'fix-pending';
  /**
   * The control schemes the game offers (its module's `controls.schemes`), for games with Tier B
   * controls. Settings lists only schemes some game offers, without loading any game's code.
   */
  readonly schemes?: readonly ControlSchemeId[];
}

/** The how-to-play page of a game: one sentence, a few keys. */
export interface HowTo {
  /** What it is about: at most 52 characters. */
  readonly goal: string;
  /** `[key, what it does]`, at most seven. Arrows as ←↑↓→, ranges as 1–9. */
  readonly keys: readonly (readonly [string, string])[];
}

/** How to run a game. */
export type HubGameRuntimeSpec =
  | {
      readonly kind: 'engine';
      /** The engine metadata (from the game's `meta.ts`). */
      readonly meta: GameMeta;
      /** Loads the module (dynamic import). */
      load(): Promise<AnyGameModule>;
    }
  | {
      readonly kind: 'classic';
      /** The legacy `GameDef.id` (src/games/index.ts), run as `sudocade classic <legacyId>`. */
      readonly legacyId: string;
    };

/** One picker entry. */
export interface HubGameEntry {
  readonly info: HubGameInfo;
  readonly runtime: HubGameRuntimeSpec;
  /** 'live': an attract demo from the module; 'title': a title card only (classic games). */
  readonly preview: 'live' | 'title';
}

/** Facts an engine game's `meta` does not carry. */
export interface EngineEntryExtras {
  readonly controls: string;
  readonly howTo?: HowTo;
  readonly vsProviders?: boolean;
  readonly shelf?: CategoryShelf;
  readonly badge?: HubGameInfo['badge'];
  /** Accent when `meta.accent` is missing. */
  readonly accent?: Color;
  /** The module's `controls.schemes` (a catalog test keeps the two equal). */
  readonly schemes?: readonly ControlSchemeId[];
}

/** Default accent: duck yellow (the duck theme's brand colour). */
export const DEFAULT_GAME_ACCENT: Color = hex('#F6C744');

/** A hub entry for an engine game, from its catalog entry. */
export function engineHubEntry(entry: GameCatalogEntry, extras: EngineEntryExtras): HubGameEntry {
  const m = entry.meta;
  return Object.freeze({
    info: Object.freeze({
      id: m.id,
      title: m.title,
      tagline: m.tagline,
      description: m.description ?? m.tagline,
      shelf: extras.shelf ?? shelfForKind(m.kind),
      pacing: m.pacing,
      players: m.players,
      modes: m.modes,
      vsProviders: extras.vsProviders ?? false,
      controls: extras.controls,
      ...(extras.howTo !== undefined ? { howTo: extras.howTo } : {}),
      minTier: m.minTier,
      minCols: m.minCols,
      minRows: m.minRows,
      accent: m.accent ?? extras.accent ?? DEFAULT_GAME_ACCENT,
      icon: m.icon ?? Object.freeze({ g0: m.title.charAt(0).toUpperCase() }),
      ...(extras.badge !== undefined ? { badge: extras.badge } : {}),
      ...(extras.schemes !== undefined ? { schemes: Object.freeze([...extras.schemes]) } : {}),
    }),
    runtime: Object.freeze({ kind: 'engine' as const, meta: m, load: () => entry.load() }),
    preview: 'live',
  });
}

/** A hub entry for a classic game (legacy id = hub id unless given). */
export function classicHubEntry(info: HubGameInfo, legacyId: string = info.id): HubGameEntry {
  return Object.freeze({ info: Object.freeze({ ...info }), runtime: Object.freeze({ kind: 'classic' as const, legacyId }), preview: 'title' });
}

/** True when the game can be played against Claude, Codex or a bot, or over LAN by two players. */
export function isVersus(info: HubGameInfo): boolean {
  return info.players.max >= 2 && (info.modes.includes('vs-ai') || info.modes.includes('lan'));
}

/** What the per-user shelves need (from the profile store). */
export interface ShelfContext {
  readonly favorites: ReadonlySet<string>;
  /** Most recent first. */
  readonly recent: readonly string[];
  /** Games with a Continue save, most recent first. */
  readonly continue: readonly string[];
}

/** The games on a shelf, in picker order (category shelves A–Z by title; user shelves by recency). */
export function shelfGames(entries: readonly HubGameEntry[], shelf: ShelfId, ctx: ShelfContext): HubGameEntry[] {
  const byId = new Map(entries.map((e) => [e.info.id, e]));
  const pick = (ids: readonly string[]): HubGameEntry[] => ids.map((id) => byId.get(id)).filter((e): e is HubGameEntry => e !== undefined);
  const az = (list: HubGameEntry[]): HubGameEntry[] => list.sort((a, b) => a.info.title.localeCompare(b.info.title));
  switch (shelf) {
    case 'continue':
      return pick(ctx.continue);
    case 'recent':
      return pick(ctx.recent);
    case 'favorites':
      return az(entries.filter((e) => ctx.favorites.has(e.info.id)));
    case 'all':
      return az([...entries]);
    case 'versus':
      return az(entries.filter((e) => isVersus(e.info)));
    default:
      return az(entries.filter((e) => e.info.shelf === shelf));
  }
}

const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * Names of existing games (trademarks and famous titles) that must not appear in a title, tagline or
 * description (O12, D6). Genre words stay allowed ('snake', 'chess', 'sudoku', 'reversi', 'falling
 * blocks'). Extend it when a review finds another; it guards plugins' catalog entries too.
 */
export const BORROWED_NAME_PATTERN =
  /\b(?:connect[ -]?(?:four|4)|tetris|2048|pac-?man|ms\.? pac|minesweeper|bomber-?man|frogger|flappy|wordle|scrabble|boggle|othello|yahtzee|battleship|space invaders|galaga|asteroids|duck hunt|duck game|untitled goose|super mario|mario|zelda|pok[eé]mon|sonic the|street fighter|mortal kombat|wolfenstein|grand theft|gta|tron|lemmings|q\*?bert|dig dug|tamagotchi|candy crush|angry birds|fortnite|minecraft)\b/i;

/** Problems with a catalog (empty when valid): ids, duplicates, engine meta agreement, field sanity. */
export function validateHubCatalog(entries: readonly HubGameEntry[], legacyIds?: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const i = e.info;
    const where = `game "${i.id}"`;
    if (!GAME_ID.test(i.id) || i.id.length > 32) problems.push(`${where}: id must be kebab-case, at most 32 characters`);
    if (seen.has(i.id)) problems.push(`${where}: duplicate id`);
    seen.add(i.id);
    if (i.title.trim() === '' || i.tagline.trim() === '') problems.push(`${where}: title and tagline are required`);
    if (i.players.min < 1 || i.players.max < i.players.min) problems.push(`${where}: bad players range`);
    if (i.modes.length === 0) problems.push(`${where}: no modes`);
    if (i.minCols < 1 || i.minRows < 1) problems.push(`${where}: bad minimum size`);
    if (!/^[\x21-\x7e][\x20-\x7e]?$/.test(i.icon.g0)) problems.push(`${where}: icon.g0 must be one or two printable ASCII characters`);
    if (BORROWED_NAME_PATTERN.test(`${i.title} ${i.tagline} ${i.description} ${i.controls}`)) problems.push(`${where}: names another game (D6, O12)`);
    if (e.runtime.kind === 'engine') {
      if (e.runtime.meta.id !== i.id) problems.push(`${where}: engine meta.id is "${e.runtime.meta.id}"`);
      if (e.preview !== 'live') problems.push(`${where}: engine games preview live`);
    } else {
      if (legacyIds !== undefined && !legacyIds.has(e.runtime.legacyId)) problems.push(`${where}: no legacy game "${e.runtime.legacyId}"`);
      if (e.preview !== 'title') problems.push(`${where}: classic games preview a title card`);
    }
  }
  return problems;
}
