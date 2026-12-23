/**
 * The shell's own state and its reducer: where the user is (the router: Home at the bottom, every
 * other screen on top of it), hub or play screen, open overlays, toasts (shown, held back, and game results waiting
 * for the hub), the sidebar preference, the game slot as the host last reported it, and jumps in
 * flight. Side effects (bus commands) happen in the components; this file is pure so every
 * transition is unit-tested.
 */

import type { HubCueId } from '../../engine/contracts/index.js';
import type { Earned, GameSlot, JumpResult, Overlay, Route, RouterState, SectionId, SidebarPreference, Toast } from '../contracts/index.js';
import { expireToasts, goBack, navigate, nextSidebarPreference, pushToast, replaceRoute, atTabRoot, tabOf, stepTab } from '../contracts/index.js';
import { holdToasts } from './alerts.js';

/** Overlays the shell draws. */
export type ShellOverlay = Overlay;

/** Which screen fills the window: the hub sections, or the game with its sidebar. */
export type ShellView = 'hub' | 'play';

/** Everything the shell remembers. */
export interface ShellState {
  readonly router: RouterState;
  readonly view: ShellView;
  /** Topmost last. */
  readonly overlays: readonly ShellOverlay[];
  readonly toasts: readonly Toast[];
  /** The sessions beside the game, as they show now. */
  readonly sidebar: SidebarPreference;
  /** What the player asked for: the setting, then the last F2. */
  readonly sidebarWish: SidebarPreference;
  readonly slot: GameSlot;
  /** Session keys with a jump in flight. */
  readonly jumping: readonly string[];
  /** The last jump result per session key. */
  readonly jumps: Readonly<Record<string, JumpResult>>;
  /** The terminal window has focus (DECSET 1004). */
  readonly focused: boolean;
  /** The hub is exiting: a one-line card replaces everything. */
  readonly closing?: 'quit' | 'restart' | 'error';
  /**
   * Toasts kept back while nobody could see them (a classic game owns the terminal, or a game runs
   * with `notifications.whilePlaying` off); one per id. Released when the player is back (alerts.ts).
   */
  readonly held: readonly Toast[];
  /** Game results waiting for the player to leave the game that drew its own result card. */
  readonly results: readonly HeldResult[];
  /**
   * The page opened from the pause menu (`section/path`): Esc there leads back to the game, not Home.
   * `under` is where the player was before, which is what leaving the game shows again.
   */
  readonly overGame?: { readonly at: string; readonly under: RouterState };
}

/** The results of one game that wait: the last one's toast, how many there were, and what they paid together. */
export interface HeldResult {
  readonly toast: Toast;
  readonly rounds: number;
  readonly earned?: Earned;
}

/** What the toast says when the game is left: the one result as it was told, or a visit of several rounds in one line. */
export function resultText(r: HeldResult): string {
  if (r.rounds < 2 || r.earned === undefined) return r.toast.text;
  const { title, xp, coins } = r.earned;
  return [`${title}: ${r.rounds} rounds`, ...(xp > 0 ? [`+${xp} XP`] : []), ...(coins > 0 ? [`+${coins} ${coins === 1 ? 'coin' : 'coins'}`] : [])].join(' · ');
}

/** What can happen to the shell. */
export type ShellAction =
  /** Opens a screen on top of this one. */
  | { readonly type: 'go'; readonly route: Route; /** Opened over the game on screen (its pause menu's Options). */ readonly fromGame?: boolean }
  /** Goes to a tab's first screen (`path`: Trophies is inside the profile section); Esc there leads Home. */
  | { readonly type: 'section'; readonly section: SectionId; readonly path?: readonly string[]; /** Opened from the pause menu of the game on screen. */ readonly fromGame?: boolean }
  | { readonly type: 'step-tab'; readonly step: 1 | -1 }
  | { readonly type: 'route'; readonly patch: Partial<Route> }
  | { readonly type: 'back' }
  | { readonly type: 'open'; readonly overlay: ShellOverlay }
  | { readonly type: 'close'; readonly kind?: ShellOverlay['kind'] }
  | { readonly type: 'toast'; readonly toast: Toast }
  | { readonly type: 'dismiss'; readonly id: string }
  | { readonly type: 'expire'; readonly now: number; readonly keepNeedsYou: boolean }
  /** The last dialog closed: the toasts it covered get their full time on screen from `now`. */
  | { readonly type: 'toasts-uncovered'; readonly now: number }
  | { readonly type: 'sidebar'; readonly pref?: SidebarPreference }
  /** `alone`: no session runs, so a game that comes on screen gets the panel's room (`sidebarFor`). */
  | { readonly type: 'slot'; readonly slot: GameSlot; readonly alone?: boolean }
  | { readonly type: 'view'; readonly view: ShellView; readonly alone?: boolean }
  | { readonly type: 'jump-start'; readonly key: string }
  | { readonly type: 'jump-result'; readonly key: string; readonly result: JumpResult }
  | { readonly type: 'focus'; readonly focused: boolean }
  | { readonly type: 'closing'; readonly reason: 'quit' | 'restart' | 'error' }
  /** Keeps a toast back (it replaces a held toast with the same id). */
  | { readonly type: 'hold'; readonly toast: Toast }
  /** Shows `toasts` (what of `held` still matters, made fresh) and empties `held`. */
  | { readonly type: 'release'; readonly toasts: readonly Toast[] }
  /** A game result to show once the player is back in the hub. */
  | { readonly type: 'hold-result'; readonly toast: Toast; readonly earned?: Earned }
  /** Shows the waiting results with a fresh `createdAt`. */
  | { readonly type: 'release-results'; readonly now: number }
  /** A toast to show now, or to hold while nobody could see it (alerts.ts `holdToasts`). */
  | { readonly type: 'raise'; readonly toast: Toast; readonly whilePlaying: boolean }
  /** A game's result: held while that engine game (with its own result card) is on screen, else raised. */
  | { readonly type: 'result'; readonly toast: Toast; readonly gameId: string; readonly whilePlaying: boolean; readonly earned?: Earned };

/**
 * How the sessions show when a game comes on screen: as asked, but an empty panel is only the strip.
 * Settled on the way in, never while the game runs: a session that starts then must not resize it.
 */
export function sidebarFor(wish: SidebarPreference, alone: boolean): SidebarPreference {
  return alone && wish === 'panel' ? 'strip' : wish;
}

/** The state at start. */
export function initialShellState(options: { readonly section?: SectionId; readonly path?: readonly string[]; readonly sidebar: SidebarPreference; readonly slot: GameSlot; readonly alone?: boolean }): ShellState {
  const slot = options.slot;
  return {
    router: options.path !== undefined && options.path.length > 0 ? { route: { section: options.section ?? 'games', path: options.path }, back: [HOME_ROUTE] } : sectionRouter(options.section ?? 'games'),
    view: slotOnScreen(slot) ? 'play' : 'hub',
    overlays: [],
    toasts: [],
    sidebar: sidebarFor(options.sidebar, options.alone === true),
    sidebarWish: options.sidebar,
    slot,
    jumping: [],
    jumps: {},
    focused: true,
    held: [],
    results: [],
  };
}

/** A game is live or paused in the slot and runs inside the hub window (engine games only). */
export function slotOnScreen(slot: GameSlot): slot is Extract<GameSlot, { status: 'running' | 'paused' }> {
  return slot.status !== 'idle' && slot.runtime === 'engine';
}

/** Home: the first screen of the Games section, and what is under every other screen. */
export const HOME_ROUTE: Route = Object.freeze({ section: 'games', path: Object.freeze([]) });

/** A section's first screen with Home under it (Home itself: nothing under it, so Esc asks to quit). */
export function sectionRouter(section: SectionId, path: readonly string[] = []): RouterState {
  return section === 'games' ? { route: HOME_ROUTE, back: [] } : { route: { section, path }, back: [HOME_ROUTE] };
}

/** One string per screen: when it changes, the player is somewhere else. */
export function screenKey(state: Pick<ShellState, 'router' | 'view' | 'slot' | 'closing'>): string {
  if (state.closing !== undefined) return 'closing';
  if (state.view === 'play' && slotOnScreen(state.slot)) return 'play';
  return routeKey(state.router.route);
}

const routeKey = (route: Route): string => [route.section, ...route.path].join('/');

/** The page over the paused game is done with: what was under the game is under it again. */
function overGameClosed(state: ShellState, view: ShellView): ShellState {
  const { overGame, ...rest } = state;
  return { ...rest, view, ...(overGame !== undefined ? { router: overGame.under } : {}) };
}

/** The shell reducer. */
export function shellReducer(state: ShellState, action: ShellAction): ShellState {
  switch (action.type) {
    case 'section': {
      const here = state.router.route;
      const path = action.path ?? [];
      const moved = here.section === action.section && here.path.join('/') === path.join('/') ? state : { ...state, router: sectionRouter(action.section, path) };
      const { overGame: _left, ...rest } = moved;
      return { ...rest, view: 'hub', ...(action.fromGame === true ? { overGame: { at: routeKey(moved.router.route), under: state.router } } : {}) };
    }
    case 'go': {
      const moved = { ...state, router: navigate(state.router, action.route) };
      if (moved.view === 'hub') return moved;
      return { ...moved, view: 'hub', ...(action.fromGame === true ? { overGame: { at: routeKey(action.route), under: state.router } } : {}) };
    }
    case 'step-tab':
      return shellReducer(state, { type: 'section', ...stepTab(state.router.route, action.step).route });
    case 'route':
      return { ...state, router: replaceRoute(state.router, action.patch) };
    case 'back': {
      if (state.view === 'hub' && state.overGame?.at === routeKey(state.router.route) && slotOnScreen(state.slot)) return overGameClosed(state, 'play');
      const prev = goBack(state.router);
      return prev === undefined ? state : { ...state, router: prev };
    }
    case 'open': {
      const rest = state.overlays.filter((o) => o.kind !== action.overlay.kind);
      return { ...state, overlays: [...rest, action.overlay] };
    }
    case 'close': {
      if (state.overlays.length === 0) return state;
      if (action.kind === undefined) return { ...state, overlays: state.overlays.slice(0, -1) };
      const next = state.overlays.filter((o) => o.kind !== action.kind);
      return next.length === state.overlays.length ? state : { ...state, overlays: next };
    }
    case 'toast':
      return { ...state, toasts: pushToast(state.toasts, action.toast) };
    case 'dismiss': {
      const next = state.toasts.filter((t) => t.id !== action.id);
      const held = state.held.filter((t) => t.id !== action.id);
      const results = state.results.filter((r) => r.toast.id !== action.id);
      return next.length === state.toasts.length && held.length === state.held.length && results.length === state.results.length ? state : { ...state, toasts: next, held, results };
    }
    case 'expire': {
      const next = expireToasts(state.toasts, action.now, action.keepNeedsYou);
      return next.length === state.toasts.length ? state : { ...state, toasts: next };
    }
    case 'toasts-uncovered':
      return state.toasts.length === 0 ? state : { ...state, toasts: state.toasts.map((t) => ({ ...t, createdAt: action.now })) };
    case 'sidebar': {
      const pref = action.pref ?? nextSidebarPreference(state.sidebar);
      return pref === state.sidebar && pref === state.sidebarWish ? state : { ...state, sidebar: pref, sidebarWish: pref };
    }
    case 'slot': {
      const prev = state.slot;
      const slot = action.slot;
      if (!slotOnScreen(slot)) return { ...state, slot, view: 'hub' };
      // A fresh run of the game that waited counts too: the host reports no idle slot in between.
      const opens = !slotOnScreen(prev) || prev.gameId !== slot.gameId || (slot.status === 'running' && prev.startedAt !== slot.startedAt);
      if (!opens) return { ...state, slot };
      const { overGame: _left, ...rest } = state;
      return { ...rest, slot, view: 'play', sidebar: sidebarFor(state.sidebarWish, action.alone === true) };
    }
    case 'view':
      if (action.view === 'play' && !slotOnScreen(state.slot)) return state;
      if (action.view === state.view) return state;
      if (action.view === 'play') return { ...overGameClosed(state, 'play'), sidebar: sidebarFor(state.sidebarWish, action.alone === true) };
      return { ...state, view: action.view };
    case 'jump-start':
      return state.jumping.includes(action.key) ? state : { ...state, jumping: [...state.jumping, action.key] };
    case 'jump-result':
      return { ...state, jumping: state.jumping.filter((k) => k !== action.key), jumps: { ...state.jumps, [action.key]: action.result } };
    case 'focus':
      return action.focused === state.focused ? state : { ...state, focused: action.focused };
    case 'closing':
      return { ...state, closing: action.reason, overlays: [] };
    case 'hold':
      return { ...state, held: [...state.held.filter((t) => t.id !== action.toast.id), action.toast] };
    case 'release': {
      if (state.held.length === 0 && action.toasts.length === 0) return state;
      let toasts = state.toasts;
      for (const t of action.toasts) toasts = pushToast(toasts, t);
      return { ...state, held: [], toasts };
    }
    case 'hold-result':
      const before = state.results.find((r) => r.toast.id === action.toast.id);
      const { earned } = action;
      const held: HeldResult = {
        toast: action.toast,
        rounds: (before?.rounds ?? 0) + 1,
        ...(earned !== undefined ? { earned: { title: earned.title, xp: earned.xp + (before?.earned?.xp ?? 0), coins: earned.coins + (before?.earned?.coins ?? 0) } } : {}),
      };
      return { ...state, results: [...state.results.filter((r) => r !== before), held] };
    case 'raise':
      return shellReducer(state, holdToasts({ slot: state.slot, view: state.view, whilePlaying: action.whilePlaying }) ? { type: 'hold', toast: action.toast } : { type: 'toast', toast: action.toast });
    case 'result': {
      const s = state.slot;
      if (state.view === 'play' && slotOnScreen(s) && s.gameId === action.gameId && s.runtime === 'engine') return shellReducer(state, { type: 'hold-result', toast: action.toast, ...(action.earned !== undefined ? { earned: action.earned } : {}) });
      return shellReducer(state, { type: 'raise', toast: action.toast, whilePlaying: action.whilePlaying });
    }
    case 'release-results': {
      if (state.results.length === 0) return state;
      let toasts = state.toasts;
      for (const r of state.results) toasts = pushToast(toasts, { ...r.toast, text: resultText(r), createdAt: action.now });
      return { ...state, results: [], toasts };
    }
  }
}

/** The topmost overlay, if any. */
export function topOverlay(state: ShellState): ShellOverlay | undefined {
  return state.overlays[state.overlays.length - 1];
}

/** The sound of a toast that has just come on screen (a game's result has its own: none here). */
function toastCue(t: Toast): HubCueId | undefined {
  if (t.id.startsWith('result:')) return undefined;
  if (t.sessionKey !== undefined) return t.level === 'needs-you' ? 'alert.attention' : t.level === 'error' ? 'alert.error' : t.level === 'success' ? 'alert.done' : 'alert.toast';
  return t.level === 'error' || t.level === 'warning' ? 'ui.error' : 'alert.toast';
}

/** Which toast cue wins when several toasts arrive at once (one sound, the most important). */
const TOAST_CUE_RANK: readonly HubCueId[] = ['alert.attention', 'alert.error', 'alert.done', 'ui.error', 'alert.toast'];

/**
 * What a change of the shell's state sounds like (pure; the shell plays it once the change is on
 * screen). At most one cue for where the player is (a section, an overlay, the list) and one for a
 * toast: a sound says that something visible happened, never more than that.
 */
export function shellCues(prev: ShellState, next: ShellState): HubCueId[] {
  if (prev === next || next.closing !== undefined) return [];
  const out: HubCueId[] = [];
  const a = prev.router.route;
  const b = next.router.route;
  if (prev.overlays.length !== next.overlays.length) out.push(next.overlays.length > prev.overlays.length ? 'nav.page' : 'ui.back');
  else if (prev.view !== next.view) {
    // Into a game: its launch or resume cue says it. Out of one that is still there: a step back.
    if (next.view === 'hub' && next.slot.status !== 'idle') out.push('ui.back');
  } else if (screenKey(prev) !== screenKey(next) && atTabRoot(b) && (atTabRoot(a) || tabOf(a) !== tabOf(b))) out.push('nav.section');
  else if (screenKey(prev) !== screenKey(next)) out.push(next.router.back.length > prev.router.back.length ? 'ui.confirm' : next.router.back.length < prev.router.back.length ? 'ui.back' : 'nav.section');
  else if (a !== b) {
    if (a.shelf !== b.shelf) out.push('nav.category');
    else if (a.gameId !== b.gameId) out.push('nav.move');
  }
  if (next.toasts !== prev.toasts) {
    const before = new Set(prev.toasts.map((t) => t.id));
    const cues = next.toasts.filter((t) => !before.has(t.id)).map(toastCue);
    const cue = TOAST_CUE_RANK.find((c) => cues.includes(c));
    if (cue !== undefined) out.push(cue);
  }
  return out;
}
