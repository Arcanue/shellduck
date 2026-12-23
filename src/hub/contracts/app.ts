/**
 * The hub app model: sections, router, overlays, toasts, the game slot and the sidebar,
 * plus the commands and notices that flow between the shell (src/hub/app), the hub
 * host (src/hub/main.ts) and the services (sessions, IPC, windows). Synthesis §4.1–§4.7.
 *
 * Everything here is data and pure reducers, so the shell's behaviour is testable without a
 * terminal. The React components (src/hub/app) render this state; the host owns the side effects.
 *
 * One game at a time (DECISIONS.md, owner's words): launching a game while another is live saves
 * the live one to the Continue shelf first (`reduceGameSlot` reports it as `displaced`).
 */

import type { Color, GameMeta, PauseReason, Rect, Registries, Registry, Size, Theme, ThemeId } from '../../engine/contracts/index.js';
import type { AchievementView, AchievementsService } from './achievements.js';
import type { GameRuntime, HubGameEntry, ShelfContext, ShelfId } from './catalog.js';
import type { LanService } from './lan.js';
import type { SessionRegistry, SessionSource } from './session-registry.js';
import type { SessionCounts } from './sessions.js';
import type { HubSettings, SettingsPatch, SettingsStore, SidebarDefault } from './settings.js';
import type { JumpResult, WindowAdapter, WindowChain } from './windows.js';

// ─── Sections and router ─────────────────────────────────────────────────────────────────────────

/** Top-level sections. What the player sees as places are the tabs (`HUB_TABS`): My Duck and Trophies share one section. */
export const SECTION_IDS = Object.freeze(['games', 'sessions', 'multiplayer', 'profile', 'providers', 'settings'] as const);

/** A top-level section. */
export type SectionId = (typeof SECTION_IDS)[number];

/** Where the shell is. `path` is section-specific (`['display']` in Settings, `['lan', 'join']`). */
export interface Route {
  readonly section: SectionId;
  readonly path: readonly string[];
  /** Games only: the selected shelf and game. */
  readonly shelf?: ShelfId;
  readonly gameId?: string;
  /** Sessions only: the selected session key. */
  readonly sessionKey?: string;
}

/** The tabs at the top of the hub, in order (keys 1–7). */
export type TabId = 'games' | 'sessions' | 'friends' | 'duck' | 'trophies' | 'rivals' | 'settings';

export interface HubTab {
  readonly id: TabId;
  readonly label: string;
  /** For a window with no room for `label`. */
  readonly short: string;
  /** Its first page. */
  readonly route: Route;
}

const tab = (id: TabId, label: string, section: SectionId, path: readonly string[] = [], short = label): HubTab => Object.freeze({ id, label, short, route: Object.freeze({ section, path: Object.freeze([...path]) }) });

export const HUB_TABS: readonly HubTab[] = Object.freeze([
  tab('games', 'Games', 'games'),
  tab('sessions', 'Sessions', 'sessions'),
  tab('friends', 'Friends', 'multiplayer'),
  tab('duck', 'My Duck', 'profile', [], 'Duck'),
  tab('trophies', 'Trophies', 'profile', ['trophies']),
  tab('rivals', 'Rivals', 'providers'),
  tab('settings', 'Settings', 'settings'),
]);

/** The tab a screen belongs to. */
export function tabOf(route: Pick<Route, 'section' | 'path'>): HubTab {
  if (route.section === 'profile' && route.path[0] === 'trophies') return HUB_TABS.find((t) => t.id === 'trophies')!;
  return HUB_TABS.find((t) => t.route.section === route.section)!;
}

/** The screen is a tab's first page, not one inside it. */
export const atTabRoot = (route: Pick<Route, 'section' | 'path'>): boolean => tabOf(route).route.path.length === route.path.length;

/** The tab after (`step` 1) or before (-1) the one `route` is in, wrapping around. */
export function stepTab(route: Pick<Route, 'section' | 'path'>, step: 1 | -1): HubTab {
  const i = HUB_TABS.indexOf(tabOf(route));
  return HUB_TABS[(i + step + HUB_TABS.length) % HUB_TABS.length]!;
}

/** The router: the current route plus a bounded back stack. */
export interface RouterState {
  readonly route: Route;
  readonly back: readonly Route[];
}

/** Longest back stack kept. */
export const MAX_BACK_STACK = 32;

/** The router at start. */
export function initialRouter(section: SectionId = 'games'): RouterState {
  return { route: { section, path: [], ...(section === 'games' ? { shelf: 'all' as const } : {}) }, back: [] };
}

/** Goes to `route`, pushing the current one (unless equal). */
export function navigate(state: RouterState, route: Route): RouterState {
  if (sameRoute(state.route, route)) return state;
  const back = [...state.back, state.route];
  return { route, back: back.length > MAX_BACK_STACK ? back.slice(back.length - MAX_BACK_STACK) : back };
}

/** Changes the selection inside the current route without a back-stack entry. */
export function replaceRoute(state: RouterState, patch: Partial<Route>): RouterState {
  return { ...state, route: { ...state.route, ...patch } };
}

/** Goes back; at the root of a section it returns undefined (Esc then leaves the hub: confirm quit). */
export function goBack(state: RouterState): RouterState | undefined {
  const prev = state.back[state.back.length - 1];
  return prev === undefined ? undefined : { route: prev, back: state.back.slice(0, -1) };
}

function sameRoute(a: Route, b: Route): boolean {
  return a.section === b.section && a.path.join('/') === b.path.join('/') && a.shelf === b.shelf && a.gameId === b.gameId && a.sessionKey === b.sessionKey;
}

// ─── Overlays and toasts ─────────────────────────────────────────────────────────────────────────

/**
 * Modal layers over the shell, topmost last. The game's pause menu is not one of them: the engine
 * game host draws it inside the game viewport (engine game/session.ts PauseOverlay).
 */
export type Overlay =
  | { readonly kind: 'help' }
  | { readonly kind: 'palette'; readonly query: string }
  | {
      readonly kind: 'confirm';
      /** What answering does, as a command id (`hub.quit`, `game.quit`, …). */
      readonly id: string;
      readonly title: string;
      readonly body: string;
      readonly confirmLabel: string;
      readonly cancelLabel: string;
      readonly danger?: boolean;
    };

/** How a toast looks ('neutral': a plain note with no verdict, such as a lost game). */
export type ToastLevel = 'info' | 'neutral' | 'success' | 'warning' | 'error' | 'needs-you';

/** A transient note in the top-right corner (synthesis §4.6). */
export interface Toast {
  readonly id: string;
  readonly level: ToastLevel;
  readonly text: string;
  readonly createdAt: number;
  readonly ttlMs: number;
  /** A session the toast is about: clicking it (or `J`) jumps there. */
  readonly sessionKey?: string;
}

/** Default toast lifetime. */
export const TOAST_TTL_MS = 4_000;
/** Toasts shown at once (the toast layer groups needs-you toasts, so they count as one). */
export const MAX_TOASTS = 3;

/** Which toast goes first when there are too many: the lowest rank, oldest first. */
const TOAST_RANK: Readonly<Record<ToastLevel, number>> = Object.freeze({ info: 0, neutral: 0, success: 1, warning: 2, error: 3, 'needs-you': 4 });

/**
 * Adds a toast (a toast with the same id replaces the old one). Over MAX_TOASTS the lowest level
 * drops first, oldest first among equals; a needs-you toast is never dropped to make room (there is
 * at most one per session, and the toast layer shows them as one).
 */
export function pushToast(toasts: readonly Toast[], toast: Toast): Toast[] {
  const next = [...toasts.filter((t) => t.id !== toast.id), toast];
  while (next.length > MAX_TOASTS) {
    let drop = -1;
    for (let i = 0; i < next.length; i++) if (next[i]!.level !== 'needs-you' && (drop < 0 || TOAST_RANK[next[i]!.level] < TOAST_RANK[next[drop]!.level])) drop = i;
    if (drop < 0) break;
    next.splice(drop, 1);
  }
  return next;
}

/** Drops expired toasts (needs-you toasts stay while `keepNeedsYou`). */
export function expireToasts(toasts: readonly Toast[], now: number, keepNeedsYou = false): Toast[] {
  return toasts.filter((t) => (keepNeedsYou && t.level === 'needs-you') || now - t.createdAt < t.ttlMs);
}

// ─── The game slot ───────────────────────────────────────────────────────────────────────────────

/** The one game the hub can hold. */
export type GameSlot =
  | { readonly status: 'idle'; readonly last?: string }
  | {
      readonly status: 'running' | 'paused';
      readonly gameId: string;
      readonly runtime: GameRuntime;
      readonly startedAt: number;
      /** The game viewport in root cells (engine games only; classic games own the whole TTY). */
      readonly viewport?: Rect;
      /** Why it is paused (the engine reasons). */
      readonly pausedBy?: PauseReason;
      /** The pause menu is open (as opposed to an automatic pause such as focus loss). */
      readonly menuOpen?: boolean;
      /**
       * The run has ended and the game shows its own result card (engine games; cleared when the
       * player restarts). The header chip then says the game ended instead of "paused".
       */
      readonly over?: boolean;
      /** A match with a friend: it is not saved, and its table (Friends) stays open behind it. */
      readonly match?: boolean;
    };

/** What happens to the slot. */
export type GameSlotEvent =
  | { readonly type: 'launch'; readonly gameId: string; readonly runtime: GameRuntime; readonly now: number }
  | { readonly type: 'pause'; readonly reason: PauseReason; readonly menu?: boolean }
  | { readonly type: 'resume' }
  | { readonly type: 'viewport'; readonly rect: Rect | undefined }
  | { readonly type: 'ended' };

/** The slot after an event, and the game that was pushed out (to save to Continue). */
export interface GameSlotStep {
  readonly slot: GameSlot;
  readonly displaced?: string;
}

/** The game slot reducer. Events that do not apply leave the slot unchanged. */
export function reduceGameSlot(slot: GameSlot, ev: GameSlotEvent): GameSlotStep {
  switch (ev.type) {
    case 'launch': {
      const next: GameSlot = { status: 'running', gameId: ev.gameId, runtime: ev.runtime, startedAt: ev.now };
      if (slot.status === 'idle') return { slot: next };
      if (slot.gameId === ev.gameId) {
        const { pausedBy: _p, menuOpen: _m, ...rest } = slot;
        return { slot: { ...rest, status: 'running' } };
      }
      return { slot: next, displaced: slot.gameId };
    }
    case 'pause':
      if (slot.status === 'idle') return { slot };
      return { slot: { ...slot, status: 'paused', pausedBy: ev.reason, menuOpen: ev.menu === true } };
    case 'resume': {
      if (slot.status !== 'paused') return { slot };
      const { pausedBy: _p, menuOpen: _m, ...rest } = slot;
      return { slot: { ...rest, status: 'running' } };
    }
    case 'viewport': {
      if (slot.status === 'idle') return { slot };
      const { viewport: _v, ...rest } = slot;
      return { slot: ev.rect !== undefined ? { ...rest, viewport: ev.rect } : rest };
    }
    case 'ended':
      return { slot: slot.status === 'idle' ? slot : { status: 'idle', last: slot.gameId } };
  }
}

// ─── The sidebar, and the smallest window ─────────────────────────────────────────────────────────────────────

/** The user's sidebar choice while a game runs (F2 cycles it). */
export type SidebarPreference = SidebarDefault;

/** F2: strip → panel → hidden → strip. */
export function nextSidebarPreference(pref: SidebarPreference): SidebarPreference {
  return pref === 'strip' ? 'panel' : pref === 'panel' ? 'hidden' : 'strip';
}

/**
 * The engine's `playLayout` sidebar setting for a preference, or undefined for 'hidden' (the shell
 * gives the game the whole play area then). The layout may still drop the sidebar when the window is
 * too small for it beside the game's minimum size.
 *
 * One authority for the play screen (O4): the shell computes the split with the engine's
 * `playLayout(size, setting, minGame)` (src/engine/app/layout.ts: strip 3 columns, panel 20–32, the
 * sidebar hides before it would force the "make it bigger" card) and places the game slot, the
 * sidebar and the hint row at exactly those rects (absolute boxes). Yoga then reports the same slot
 * rect in `UiPaintResult.slots`, which the host passes to `GameSession.setViewport`. The shell never
 * invents its own split for the play screen.
 */
export function engineSidebarSetting(pref: SidebarPreference): 'collapsed' | 'expanded' | undefined {
  return pref === 'strip' ? 'collapsed' : pref === 'panel' ? 'expanded' : undefined;
}

/** Smallest window the hub draws in; below it a "make the window bigger" card. */
export const MIN_HUB_SIZE: Size = Object.freeze({ width: 60, height: 20 });

// ─── Commands and notices ────────────────────────────────────────────────────────────────────────

/**
 * What the shell (or IPC, the palette, the pause menu) asks the host to do. Commands are handled by
 * the host except `hub.show`, which the shell's own router handles (any part of the hub may send it).
 *
 * - `session.jump`: the host pauses the live game with 'session-jump' **and opens its pause menu**,
 *   notifies `jump.started`, runs `SessionRegistry.jump`, then notifies `jump.result`. So when the
 *   user comes back (a click, `/play` from any session: O3) the same game is there, paused, on
 *   Resume. A sidebar click while playing sends this directly (O4).
 * - `game.resume` clears every pause reason the hub set ('session-jump', 'overlay', 'menu').
 * - `game.quit`: `save: true` saves to Continue first (when the game can suspend), `false` drops it.
 * - `game.switch-last`: saves the live game to Continue and launches the previously played one.
 * - `game.match`: back to the running match with a friend (the table's "Back to the game").
 */
export type HubCommand =
  /**
   * `agreed`: the provider whose cost was on screen when the player pressed Play. A match that would
   * spend another one's tokens does not start; its Opponent page is asked for (`game.opponent`).
   */
  | { readonly type: 'game.launch'; readonly gameId: string; readonly mode?: string; readonly fresh?: boolean; readonly agreed?: string }
  | { readonly type: 'game.resume' }
  /** What Esc does in the pause menu: back from one of its pages, else back to the game. */
  | { readonly type: 'game.menu-back' }
  | { readonly type: 'game.pause'; readonly reason?: PauseReason }
  | { readonly type: 'game.quit'; readonly save?: boolean }
  | { readonly type: 'game.restart' }
  | { readonly type: 'game.switch-last' }
  | { readonly type: 'game.match' }
  | { readonly type: 'game.favorite'; readonly gameId: string; readonly on: boolean }
  | { readonly type: 'session.jump'; readonly key: string }
  | { readonly type: 'session.jump-urgent' }
  | { readonly type: 'session.seen'; readonly key: string }
  | { readonly type: 'session.hide'; readonly key: string }
  | { readonly type: 'session.unhide'; readonly key: string }
  | { readonly type: 'preview.set'; readonly gameId: string | undefined; readonly rect?: Rect }
  | { readonly type: 'settings.update'; readonly patch: SettingsPatch }
  | { readonly type: 'sidebar.cycle' }
  | { readonly type: 'toast.dismiss'; readonly id: string }
  /** Show a tab (its section, and `path` for Trophies); a live game stays paused behind it (`G` / the paused chip returns to it). */
  | { readonly type: 'hub.show'; readonly section: SectionId; readonly path?: readonly string[] }
  /** Open the help sheet (the keys of the screen; over a paused game from its pause menu: `?` / F1). */
  | { readonly type: 'hub.help' }
  /** `lose`: the player was told which games are not saved (`hub.unsaved`) and quits all the same. */
  | { readonly type: 'hub.quit'; readonly confirmed?: boolean; readonly lose?: boolean };

/** What a result paid, and the title of its game. */
export interface Earned {
  readonly title: string;
  readonly xp: number;
  readonly coins: number;
}

/** What the host tells the shell. */
export type HubNotice =
  | { readonly type: 'sessions.changed'; readonly counts: SessionCounts; readonly alerts: readonly string[] }
  | { readonly type: 'game.changed'; readonly slot: GameSlot }
  /**
   * A game ended with a result. `outcome` (the engine's GameResultEvent outcome, from the player's
   * side: a versus win by another seat is 'loss') picks the toast's look; without it the shell reads
   * the summary's wording. `quiet`: the player has read it already (a match's own end), no toast.
   * `earned`: several results of one visit to a game are told as one, with what they paid together.
   */
  | { readonly type: 'game.result'; readonly gameId: string; readonly summary: string; readonly quiet?: boolean; readonly score?: number; readonly outcome?: 'win' | 'loss' | 'draw' | 'complete' | 'abandoned'; readonly earned?: Earned }
  /**
   * A launch was held back because its match would spend tokens nobody agreed to: the shell shows the
   * game's Opponent page, which says what it costs. `fresh`: a new match was asked for.
   */
  | { readonly type: 'game.opponent'; readonly gameId: string; readonly fresh?: boolean }
  /** Quit was held back: these games (titles) could not be written, so quitting would lose them. */
  | { readonly type: 'hub.unsaved'; readonly titles: readonly string[] }
  /** An achievement was unlocked just now: sent once per unlock (never for ones earned before the hub kept them). */
  | { readonly type: 'achievement.unlocked'; readonly achievement: AchievementView; readonly gameTitle: string }
  /** A jump began (the game is already paused): the sidebar row shows it is switching. */
  | { readonly type: 'jump.started'; readonly key: string }
  | { readonly type: 'jump.result'; readonly key: string; readonly result: JumpResult }
  /**
   * An IPC client asked for the window (and maybe a game). With a live or paused game the shell shows
   * the play screen (O3: `/play` from any session returns to the same paused game); otherwise it keeps
   * its route. `session` is the asking agent session, when known.
   */
  | { readonly type: 'ipc.focus'; readonly from: string; readonly gameId?: string; readonly session?: string }
  /** The hub is about to exit (quit, or restart for an upgrade): the shell shows a one-line card. */
  | { readonly type: 'hub.closing'; readonly reason: 'quit' | 'restart' | 'error' }
  | { readonly type: 'toast'; readonly toast: Toast }
  | { readonly type: 'settings.changed'; readonly settings: HubSettings }
  | { readonly type: 'theme.changed'; readonly theme: ThemeId }
  /** The terminal window gained or lost focus (DECSET 1004). */
  | { readonly type: 'focus'; readonly focused: boolean };

/** The command/notice bus between shell and host (bus.ts `createHubBus`). */
export interface HubBus {
  /** Shell → host. Handlers run synchronously in registration order. */
  command(cmd: HubCommand): void;
  onCommand(handler: (cmd: HubCommand) => void): () => void;
  /** Host → shell. */
  notify(notice: HubNotice): void;
  onNotice(listener: (notice: HubNotice) => void): () => void;
}

// ─── What the shell gets ─────────────────────────────────────────────────────────────────────────

/** The game list as the shell sees it. */
export interface HubCatalog {
  readonly entries: readonly HubGameEntry[];
  get(id: string): HubGameEntry | undefined;
  /** Why a game cannot run on this terminal (tier, release events, size), or undefined. */
  unavailable(id: string): string | undefined;
}

/** A live preview the host renders into a slot rect (the attract demo of an engine game). */
export interface PreviewInfo {
  readonly gameId: string;
  readonly meta?: GameMeta;
  readonly accent: Color;
  readonly status: 'loading' | 'demo' | 'title' | 'unavailable';
}

/**
 * The player's per-game lists and numbers (favourites, recent, Continue, bests). The shell cannot do
 * file I/O, so the host implements it over `store/` and `saves/` (Phase 1: favourites, recent and
 * Continue; Phase 2 turns it into the full single-writer profile store).
 */
export interface GameLibrary {
  /** What the user shelves need (catalog.ts `shelfGames`). */
  shelfContext(): ShelfContext;
  /** Best score and play count for the details pane, or undefined when never played. */
  stats(gameId: string): { readonly best?: number; readonly plays: number } | undefined;
  /**
   * Who a game's Continue save is played against: undefined when there is no save, or when it names
   * nobody (a game without such a seat, an older save: the opponent settings decide).
   */
  savedOpponent?(gameId: string): SavedOpponent | undefined;
  /** Calls `listener` after every change (a favourite toggled, a game played or saved). */
  subscribe(listener: () => void): () => void;
}

/** The opponent of a saved run: the built-in bot at a strength, or a provider (and its model). */
export interface SavedOpponent {
  /** 'local' (the built-in bot) or a provider id. */
  readonly provider: string;
  readonly level: 'easy' | 'normal' | 'hard';
  readonly model?: string;
}

/** Everything the shell needs, injected by the host (fakes in tests). */
export interface HubServices {
  readonly version: string;
  readonly platform: string;
  readonly catalog: HubCatalog;
  readonly sessions: SessionRegistry;
  readonly settings: SettingsStore;
  readonly bus: HubBus;
  /** Favourites, recent, Continue (`game.favorite` changes it through the host). */
  readonly library: GameLibrary;
  /** Installed themes (built-ins and plugins; Settings › Display lists them, O10). */
  readonly themes: Registry<Theme>;
  /** Window adapters and their detection (Settings › Window & startup, the `hub.terminal` picker). */
  readonly windows: Pick<WindowChain, 'adapters' | 'detectAll'>;
  /**
   * LAN play: one snapshot to draw and a few commands (the Friends pages).
   * A host without it (stories, tests of other parts) has no friends to show.
   */
  readonly lan?: LanService;
  /** Achievements of every game and the hub-wide ones. A host without it (stories, tests of other parts) has none to show. */
  readonly achievements?: AchievementsService;
  /** The game slot now. */
  gameSlot(): GameSlot;
  /** The preview now, if one is set. */
  preview(): PreviewInfo | undefined;
  /** Epoch ms (injectable for tests). */
  now(): number;
}

/**
 * Every plug-in registry of the hub (O11): the engine's (games, themes, terminal profiles, audio
 * sinks, AI providers) plus the hub's window adapters and session sources. The composition root
 * (src/hub/main.ts) creates them with the engine's `createRegistry`, registers the built-ins exactly
 * as a plugin would, and hands this object to plugins.
 */
export interface HubRegistries extends Registries {
  /** Keyed by `id` (windows.ts WindowAdapter); the WindowChain reads it. */
  readonly windowAdapters: Registry<WindowAdapter>;
  /** Keyed by `id` (session-registry.ts SessionSource); the SessionRegistry reads it. */
  readonly sessionSources: Registry<SessionSource>;
}
