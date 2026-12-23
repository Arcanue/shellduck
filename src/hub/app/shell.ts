/**
 * HubShell: the hub's whole UI (synthesis §4), one React tree on the `src/tui` host. It reads the
 * injected services (`HubServices`), talks to the host only through the bus (commands out,
 * notices in), and owns just the UI state (`state.ts`): route, overlays, toasts, sidebar.
 *
 * Integration (hub.md §8–9):
 * - Render `h(HubShell, { services })` into the UI root. Register SHELL_KEYMAPS with the root's
 *   `keymap(context)` lookup (their parents are the engine's `hub` and `picker`).
 * - Hub-global keys (F1, F2, F3, Ctrl+K): when `routeHubInput` says `{ to: 'hub' }`, call
 *   `ui.fire(action)`; the shell handles them (also bound in its tree).
 * - The game viewport is the `SLOT_GAME` rect of `paint().slots` (the shell computes it with the
 *   engine's `playLayout`); the preview rect comes as `preview.set` and as `SLOT_PREVIEW`.
 * - The shell owns the sidebar preference: it handles `sidebar.cycle` from anyone on the bus.
 * - Pause menu: `createHubPauseOverlay(bus, …)` from this directory.
 *
 * Toast policy (alerts.ts): toasts nobody could see are held (a classic game owns the terminal, or
 * an engine game runs with `notifications.whilePlaying` off) and shown once the player is back; a
 * game's result waits until its own result card is off screen; over a running game every needs-you
 * alert folds into one compact row placed from the resolved play layout.
 */

import { useEffect, useMemo, useReducer, useRef, useState, type ReactElement, type ReactNode } from 'react';

import type { InputEvent, Keymap, Size } from '../../engine/contracts/index.js';
import { MULTI_CLICK_MS } from '../../engine/contracts/index.js';
import type { HubCommand, HubNotice, HubServices, SectionId, ShellAudio, Toast } from '../contracts/index.js';
import { HUB_ACTIONS, HUB_GLOBAL_KEYMAP, MIN_HUB_SIZE, projectName, HUB_TABS, stepTab, tabOf, TOAST_TTL_MS, type HubTab, type Route } from '../contracts/index.js';
import { Box, Column, Text, h, useGlyphTier, useInputListener, usePictures, useReducedMotion, useUiEnv, useUiSize } from '../../tui/index.js';
import { alertToasts, holdToasts, releasable, resultLevel, resultOutcome, shownStates, staleAlerts } from './alerts.js';
import { attractEligible, attractGames, AttractReel, attractStart, attractStep, attractCurrent, ATTRACT_CYCLE_MS, type AttractState } from './attract.js';
import { memoryDuckPort, PLACEHOLDER_DUCK, useDuck, type DuckInfo, type DuckPort } from './duck.js';
import { soundChip } from './sound.js';
import { ServicesContext, useLatest, useSessions, useSettings } from './hooks.js';
import { chainFor, GAME_KEYMAP, PICKER_KEYMAP, PLAY_KEYMAP, SESSIONS_KEYMAP, SETTINGS_KEYMAP, SHELL_ACTIONS, SHELL_KEYMAP, shellKeymap } from './keymaps.js';
import { DEFAULT_MIN_GAME, playViewLayout } from './layout.js';
import { helpLayout, HelpOverlay, hubHelp, overlayChips, playHelp, ToastLayer, TooSmallCard, type HelpKeys } from './overlays.js';
import { CommandPalette, paletteCommands, parsePaletteId } from './palette.js';
import { PlayScreen } from './play.js';
import { QuitConfirm } from './quit.js';
import { paidOpponent, type ProvidersService } from './rivals.js';
import { DuckScreen } from './screens/duck.js';
import { FRIENDS_KEYMAP, FriendsScreen } from './screens/friends.js';
import { GameScreen } from './screens/game.js';
import { HOME_KEYMAP, HomeScreen } from './screens/home.js';
import { ONBOARDING_KEYMAP, OnboardingScreen } from './screens/onboarding.js';
import { hasOpponentPage, OPPONENT_KEYMAP, OpponentScreen } from './screens/opponent.js';
import { RIVALS_KEYMAP, RivalsScreen } from './screens/rivals.js';
import { SessionsScreen } from './screens/sessions.js';
import { SettingsScreen } from './screens/settings.js';
import { ShelfScreen } from './screens/shelf.js';
import { SplashScreen } from './screens/splash.js';
import { TABLE_KEYMAP } from './screens/table.js';
import { TrophiesScreen } from './screens/trophies.js';
import { heldOrder, type SidebarHold } from './sessions/sidebar.js';
import { initialShellState, screenKey, shellCues, shellReducer, slotOnScreen, topOverlay, type ShellAction, type ShellOverlay, type ShellState, type ShellView } from './state.js';
import { AchievementBanner, type Unlock } from './ui/achievement-banner.js';
import { BANNER_ROWS } from './ui/card.js';
import { HubUiContext, TABS_FOCUS, type HubUi } from './ui/context.js';
import { TabBar, tabPlaces } from './ui/tab-bar.js';
import { LevelUpBanner } from './ui/level-up-banner.js';

/** Every keymap the shell mounts, for the UI root's `keymap(context)` lookup. */
export const SHELL_KEYMAPS: readonly Keymap[] = Object.freeze([SHELL_KEYMAP, PICKER_KEYMAP, GAME_KEYMAP, SESSIONS_KEYMAP, PLAY_KEYMAP, SETTINGS_KEYMAP, HOME_KEYMAP, ONBOARDING_KEYMAP, OPPONENT_KEYMAP, RIVALS_KEYMAP, FRIENDS_KEYMAP, TABLE_KEYMAP, HUB_GLOBAL_KEYMAP]);

/** Two launches of the same game closer than this are one (a double click also clicks once). */
export const LAUNCH_DEDUPE_MS = 500;

const routeKey = (r: Route): string => `${r.section}/${r.path.join('/')}`;

/** How long the shell waits after a section change before it saves `hub.lastSection`. */
export const LAST_SECTION_SAVE_MS = 1_000;

/** A tab is a shorter step than a screen that opens. */
const TAB_RIPPLE_MS = 240;

/** What F3 / J say when nobody waits. */
export const NOBODY_WAITS = 'No session needs you right now.';

export interface HubShellProps {
  readonly services: HubServices;
  /** The duck in the header (the profile store fills it in Phase 2). */
  readonly duck?: DuckInfo;
  /** [0, 1) for `r` (default Math.random; tests inject a sequence). */
  readonly random?: () => number;
  /** Start here instead of the settings' start section (stories, `ducky open --section`). */
  readonly section?: SectionId;
  /** The page inside `section` to start on (stories, tests). */
  readonly path?: readonly string[];
  /** Open with an overlay (stories). */
  readonly overlay?: ShellOverlay;
  /** Start on the hub screens even when a game is in the slot (stories; default: the game if one is on screen). */
  readonly view?: ShellView;
  /**
   * A UI overlay (help, palette, confirm) opened or the last one closed: the host's
   * `HubInputState.overlayOpen` (it then sends every key and click to the UI, not the game).
   */
  readonly onOverlayChange?: (open: boolean) => void;
  /**
   * The provider layer (AI opponents): Rivals and a game's Opponent page read it. Without it
   * (stories, tests of other screens) there is nobody to choose.
   */
  readonly providers?: ProvidersService;
  /**
   * The duck's progression (hatching, levels, stages, reactions): the header, the Profile section
   * and the level-up banner read it. Without it (stories, tests of other screens) the shell keeps
   * `duck` in memory: nothing is counted, and the header shows the name only.
   */
  readonly progress?: DuckPort;
  /**
   * The hub's sound (src/hub/audio): the shell plays its cues through it, shows the sound chip and
   * binds `m`. Without it (stories, tests of other screens) there is no sound control anywhere.
   */
  readonly audio?: ShellAudio;
  /** Open with the splash (the real hub; tests and stories start on the screen itself). */
  readonly intro?: boolean;
}

/** What is up before the hub's own screens: the opening, then on a first run the egg. */
type Opening = 'splash' | 'onboarding' | 'none';

/** The section the hub opens on: a prop, else the start setting ('last': the one shown last). */
export function startSection(prop: SectionId | undefined, hub: { readonly startSection: 'games' | 'sessions' | 'last'; readonly lastSection?: SectionId }): SectionId {
  if (prop !== undefined) return prop;
  if (hub.startSection === 'sessions') return 'sessions';
  if (hub.startSection === 'last') return hub.lastSection ?? 'games';
  return 'games';
}

/** The hub UI. */
export function HubShell(props: HubShellProps): ReactElement {
  return h(ServicesContext.Provider, { value: props.services }, h(Shell, props));
}

/** No session to show beside a game. */
const nobodyWorks = (reg: HubServices['sessions']): boolean => reg.list().length === 0;

function Shell(props: HubShellProps): ReactElement {
  const services = props.services;
  const { bus, sessions: reg, catalog } = services;
  const settings = useSettings(services);
  const sessions = useSessions(services);
  const size = useUiSize();
  const tier = useGlyphTier();
  const reducedMotion = useReducedMotion();
  const pictures = usePictures();
  const env = useUiEnv();
  const [state, dispatchNow] = useReducer(shellReducer, undefined, () => {
    const start = initialShellState({ section: startSection(props.section, settings.hub), ...(props.path !== undefined ? { path: props.path } : {}), sidebar: settings.sidebar.default, slot: services.gameSlot(), alone: nobodyWorks(reg) });
    const base = props.view !== undefined ? shellReducer(start, { type: 'view', view: props.view, alone: nobodyWorks(reg) }) : start;
    return props.overlay !== undefined ? shellReducer(base, { type: 'open', overlay: props.overlay }) : base;
  });
  const latest = useLatest({ state, settings });
  /**
   * Every change of the shell goes through here. One that leads to another screen ripples: out of
   * whatever has focus when it opens something, back into the same place when it returns.
   */
  const origins = useRef<{ x: number; y: number }[]>([]);
  const dispatch = useMemo(
    () =>
      (action: ShellAction): void => {
        const now = latest.current.state;
        const next = shellReducer(now, action);
        if (screenKey(now) !== screenKey(next)) {
          const tabs = action.type === 'section' && now.view === 'hub';
          // The tabs stand still, unless one of the two screens has none.
          const keep = now.view === 'hub' && next.view === 'hub' ? { keep: 1 } : {};
          const deeper = next.router.back.length > now.router.back.length || (next.view === 'play' && now.view === 'hub');
          if (tabs) {
            // Another tab: the ripple comes out of it, and Esc goes back into it.
            const p = tabPlaces(size.width).find((t) => t.tab === tabOf(next.router.route))!;
            const origin = { x: Math.round(p.x + p.width / 2), y: 0 };
            origins.current = next.router.back.length > 0 ? [origin] : [];
            env.transition({ ...keep, kind: 'open', origin, ms: TAB_RIPPLE_MS });
          } else if (deeper) {
            const f = env.focusRect();
            const origin = f === undefined ? undefined : { x: Math.round(f.x + f.width / 2), y: Math.round(f.y + f.height / 2) };
            origins.current.push(origin ?? { x: size.width >> 1, y: size.height >> 1 });
            env.transition({ ...keep, kind: 'open', ...(origin !== undefined ? { origin } : {}) });
          } else {
            const origin = origins.current.pop();
            if (next.router.back.length === 0 && next.view === 'hub') origins.current = [];
            env.transition({ ...keep, kind: 'close', ...(origin !== undefined ? { origin } : {}) });
          }
        }
        dispatchNow(action);
      },
    [env, latest, size.width, size.height],
  );
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const duckSeed = props.duck ?? PLACEHOLDER_DUCK;
  const duckPort = useMemo(() => props.progress ?? memoryDuckPort(duckSeed), [props.progress, duckSeed]);
  const duckView = useDuck(duckPort);
  const random = props.random ?? Math.random;
  const toast = (t: Omit<Toast, 'createdAt' | 'ttlMs'> & { ttlMs?: number }): void => dispatch({ type: 'toast', toast: { ttlMs: TOAST_TTL_MS, ...t, createdAt: services.now() } });
  /**
   * Shows a toast now, or keeps it back while nobody could see it (alerts.ts `holdToasts`). The
   * reducer decides, so the call sees the slot as of the last notice even before a re-render.
   */
  const raise = (t: Toast): void => dispatch({ type: 'raise', toast: t, whilePlaying: latest.current.settings.notifications.whilePlaying });
  const raiseRef = useRef(raise);
  /** Opens a game's Opponent page, for a launch the host held back (set below, on every render). */
  const openOpponentRef = useRef<(gameId: string, fresh?: boolean) => void>(() => undefined);
  raiseRef.current = raise;
  // The toast column's width as last laid out (a jump's result is worded for it: `jumpToastText`).
  const toastWidth = useRef<number | undefined>(undefined);
  // PermissionHints already shown this hub run, by app (one toast each, even when the jump worked).
  const permissionsShown = useRef(new Set<string>());
  // Achievements unlocked and not shown yet, oldest first (ui/achievement-banner.ts).
  const [unlocks, setUnlocks] = useState<readonly Unlock[]>([]);

  // Sound: the cue of each state change, once it is on screen; the chip follows the port's status.
  const audio = props.audio;
  const [, soundChanged] = useReducer((n: number) => n + 1, 0);
  useEffect(() => audio?.onStatus(soundChanged), [audio]);
  const cuedState = useRef(state);
  useEffect(() => {
    const before = cuedState.current;
    cuedState.current = state;
    if (audio === undefined) return;
    for (const cue of shellCues(before, state)) {
      if (cue === 'alert.attention') audio.alert('attention');
      else if (cue === 'alert.done') audio.alert('done');
      else if (cue === 'alert.error') audio.alert('error');
      else audio.cue(cue);
    }
  }, [state, audio]);
  // A key that moves the light from button to button ticks. Lists tick themselves (there the focus
  // stays where it is), and a key that leads to another screen has that screen's sound.
  useInputListener((ev) => {
    if (audio === undefined || ev.type !== 'key' || ev.action === 'release') return;
    const where = (): string => `${screenKey(latest.current.state)}/${latest.current.state.overlays.length}`;
    const before = { at: where(), lit: env.focusedId.get() };
    queueMicrotask(() => {
      if (where() === before.at && env.focusedId.get() !== before.lit) audio.cue('nav.move');
    });
  });

  // Bus: notices from the host, and the commands the shell itself answers.
  useEffect(() => {
    const offNotice = bus.onNotice((n: HubNotice) => {
      const dispatch = dispatchRef.current;
      switch (n.type) {
        case 'game.changed':
          dispatch({ type: 'slot', slot: n.slot, alone: nobodyWorks(reg) });
          return;
        case 'jump.started':
          dispatch({ type: 'jump-start', key: n.key });
          return;
        case 'jump.result': {
          dispatch({ type: 'jump-result', key: n.key, result: n.result });
          const v = reg.get(n.key);
          const name = v === undefined ? 'the session' : projectName(v.record.cwd);
          const r = n.result;
          const hint = r.permission;
          const freshHint = hint !== undefined && !permissionsShown.current.has(hint.app);
          if (hint !== undefined) permissionsShown.current.add(hint.app);
          if (!r.ok) {
            toast({ id: `jump:${n.key}`, level: 'error', text: hint !== undefined ? `${hint.message} ${hint.fix}` : (r.directions ?? `Could not reach ${name}.`), ttlMs: hint !== undefined ? 10_000 : TOAST_TTL_MS });
            return;
          }
          const text = jumpToastText(r.directions, r.notified === true ? (v?.record.agent === 'codex' ? 'Codex' : 'Claude') : undefined, toastWidth.current);
          if (text !== '') toast({ id: `jump:${n.key}`, level: 'info', text, ttlMs: 10_000 });
          // The jump worked through a lower layer: say once how to allow the better one.
          if (freshHint) toast({ id: `permission:${hint.app}`, level: 'warning', text: `${hint.message} ${hint.fix}`, ttlMs: 10_000 });
          return;
        }
        case 'game.opponent':
          // The page is what the player has to see now: never behind a demo.
          setAttract(undefined);
          openOpponentRef.current(n.gameId, n.fresh);
          return;
        case 'hub.unsaved':
          dispatch({
            type: 'open',
            overlay: {
              kind: 'confirm',
              id: 'hub.quit.lose',
              title: n.titles.length === 1 ? `${n.titles[0]} could not be saved` : `${n.titles.length} games could not be saved`,
              body: 'Is the disk full? Quit now and it is lost.',
              confirmLabel: 'Quit anyway',
              cancelLabel: 'Stay',
              danger: true,
            },
          });
          return;
        case 'ipc.focus':
          if (slotOnScreen(latest.current.state.slot)) dispatch({ type: 'view', view: 'play', alone: nobodyWorks(reg) });
          return;
        case 'hub.closing':
          flushLastSection.current();
          dispatch({ type: 'closing', reason: n.reason });
          return;
        case 'toast':
          // A provider's toast is about the game on screen (the bot moved in Claude's place, this
          // match spends tokens): it shows even when alerts are kept back while playing.
          if (n.toast.id.startsWith('provider:')) dispatch({ type: 'toast', toast: n.toast });
          else raiseRef.current(n.toast);
          return;
        case 'focus':
          dispatch({ type: 'focus', focused: n.focused });
          return;
        case 'game.result': {
          if (n.quiet === true) return;
          // The game drew its own result card: the toast waits until that is off screen (state.ts 'result').
          const t: Toast = { id: `result:${n.gameId}`, level: resultLevel(resultOutcome(n)), text: n.summary, createdAt: services.now(), ttlMs: TOAST_TTL_MS };
          dispatch({ type: 'result', toast: t, gameId: n.gameId, whilePlaying: latest.current.settings.notifications.whilePlaying, ...(n.earned !== undefined ? { earned: n.earned } : {}) });
          return;
        }
        case 'achievement.unlocked':
          setUnlocks((q) => (q.some((u) => u.achievement.key === n.achievement.key) ? q : [...q, { achievement: n.achievement, gameTitle: n.gameTitle }]));
          return;
        default:
          return;
      }
    });
    const offCommand = bus.onCommand((c: HubCommand) => {
      const dispatch = dispatchRef.current;
      if (c.type === 'hub.show') {
        setAttract(undefined);
        dispatch({ type: 'section', section: c.section, ...(c.path !== undefined ? { path: c.path } : {}), ...(latest.current.state.view === 'play' ? { fromGame: true } : {}) });
      }
      // A match that waits in the slot is shown again; one that waits at its table comes on screen by itself.
      else if (c.type === 'game.match' && latest.current.state.slot.status !== 'idle' && latest.current.state.slot.match === true) dispatch({ type: 'view', view: 'play', alone: nobodyWorks(reg) });
      else if (c.type === 'hub.help') dispatch({ type: 'open', overlay: { kind: 'help' } });
      else if (c.type === 'sidebar.cycle') dispatch({ type: 'sidebar' });
      else if (c.type === 'toast.dismiss') dispatch({ type: 'dismiss', id: c.id });
    });
    return () => {
      offNotice();
      offCommand();
    };
  }, [bus, reg]);

  // Alerts: registry changes become toasts per the notification settings.
  const prevStates = useRef(shownStates(reg.list()));
  useEffect(
    () =>
      reg.subscribe((change) => {
        const views = reg.list();
        const { state: st, settings: cfg } = latest.current;
        for (const t of alertToasts({ alerts: change.alerts, views, previous: prevStates.current, settings: cfg, now: services.now() })) raiseRef.current(t);
        for (const id of staleAlerts([...st.toasts, ...st.held], views)) dispatch({ type: 'dismiss', id });
        prevStates.current = shownStates(views);
      }),
    [reg, services],
  );

  // Held toasts come out once the player can see them again, if they still apply.
  const holding = holdToasts({ slot: state.slot, view: state.view, whilePlaying: settings.notifications.whilePlaying });
  useEffect(() => {
    if (holding || latest.current.state.held.length === 0) return;
    dispatch({ type: 'release', toasts: releasable(latest.current.state.held, reg.list(), services.now()) });
  }, [holding, state.held.length, reg, services]);
  // A game's result shows once its own result card is off screen, and once the new level it brought
  // has been celebrated: the banner covers the row where the toasts are.
  const resultOnScreen = (state.view === 'play' && slotOnScreen(state.slot)) || duckView.levelUp !== undefined;
  useEffect(() => {
    if (!resultOnScreen && state.results.length > 0) dispatch({ type: 'release-results', now: services.now() });
  }, [resultOnScreen, state.results.length, services]);

  // The splash, then the egg on a first run.
  const firstRun = props.progress !== undefined && !duckView.hatched;
  const [opening, setOpening] = useState<Opening>(() => (props.intro !== true || slotOnScreen(state.slot) || props.section !== undefined ? 'none' : 'splash'));

  // Toast expiry. Dialogs paint over the toasts, and the opening has the screen to itself: they wait,
  // and get their full time once they can be seen (one raised under the help sheet is not lost).
  const keepNeedsYou = state.view === 'play' && state.slot.status === 'running';
  const dialogOpen = state.overlays.length > 0;
  const covered = dialogOpen || opening !== 'none';
  useEffect(() => {
    if (state.toasts.length === 0 || covered) return undefined;
    const id = setInterval(() => dispatch({ type: 'expire', now: services.now(), keepNeedsYou }), 250);
    return () => clearInterval(id);
  }, [state.toasts.length, keepNeedsYou, covered, services]);
  // A jump's directions are read while the game waits in its pause menu. Once the player is back in
  // the game they are done with: the toast goes, whatever is left of its ten seconds.
  const backInGame = state.view === 'play' && state.slot.status === 'running';
  useEffect(() => {
    if (!backInGame) return;
    for (const t of latest.current.state.toasts) if (t.level === 'info' && t.id.startsWith('jump:')) dispatch({ type: 'dismiss', id: t.id });
  }, [backInGame]);
  const wasCovered = useRef(covered);
  useEffect(() => {
    if (wasCovered.current && !covered) dispatch({ type: 'toasts-uncovered', now: services.now() });
    wasCovered.current = covered;
  }, [covered, services]);

  // `hub.lastSection` (DEC-18): saved shortly after a section change while the start setting is 'last'.
  const section = state.router.route.section;
  const saveLast = settings.hub.startSection === 'last' && settings.hub.lastSection !== section ? section : undefined;
  const pendingLast = useRef<{ section: SectionId; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const flushLastSection = useRef((): void => undefined);
  flushLastSection.current = () => {
    const p = pendingLast.current;
    if (p === undefined) return;
    clearTimeout(p.timer);
    pendingLast.current = undefined;
    bus.command({ type: 'settings.update', patch: { hub: { lastSection: p.section } } });
  };
  useEffect(() => {
    if (pendingLast.current !== undefined) clearTimeout(pendingLast.current.timer);
    pendingLast.current = undefined;
    if (saveLast === undefined) return;
    pendingLast.current = { section: saveLast, timer: setTimeout(() => flushLastSection.current(), LAST_SECTION_SAVE_MS) };
  }, [saveLast]);
  useEffect(() => () => flushLastSection.current(), []);

  // Overlays over a running game pause it. When the last one closes the game stays paused with its
  // pause menu open (a real-time game must not restart under the player's hands).
  const overlayOpen = state.overlays.length > 0;
  const pausedForOverlay = useRef(false);
  const onOverlayChange = props.onOverlayChange;
  useEffect(() => {
    onOverlayChange?.(overlayOpen);
    const { state: st } = latest.current;
    if (overlayOpen && st.view === 'play' && st.slot.status === 'running') {
      pausedForOverlay.current = true;
      bus.command({ type: 'game.pause', reason: 'overlay' });
    } else if (!overlayOpen && pausedForOverlay.current) {
      pausedForOverlay.current = false;
      const s = latest.current.state;
      if (s.view === 'play' && s.slot.status === 'paused' && s.slot.menuOpen !== true) bus.command({ type: 'game.pause', reason: 'menu' });
    }
  }, [overlayOpen, onOverlayChange, bus]);

  // ─── Commands ──────────────────────────────────────────────────────────────────────────────────
  const send = (cmd: HubCommand): void => bus.command(cmd);
  const lastLaunch = useRef({ id: '', at: -Infinity });
  /** The game whose Opponent page was opened for a new match (New game), not for the one that waits. */
  const [newMatchOf, setNewMatchOf] = useState<string | undefined>(undefined);
  // The repeat guard is for a doubled press while a launch is under way. Once a game has run and
  // the slot is idle again (Exit game), the next launch is a new wish, however soon.
  useEffect(() => {
    if (state.slot.status === 'idle') lastLaunch.current = { id: '', at: -Infinity };
  }, [state.slot.status]);
  /** The press is a held or doubled one: every press counts from the one before it, so a held Enter never gets through. */
  const repeated = (gameId: string): boolean => {
    const now = services.now();
    const again = lastLaunch.current.id === gameId && now - lastLaunch.current.at < LAUNCH_DEDUPE_MS;
    lastLaunch.current = { id: gameId, at: now };
    return again;
  };
  /** The provider a match of `gameId` would spend tokens with: the saved match's own, unless it is a new one. */
  const spends = (gameId: string, fresh: boolean): string | undefined =>
    props.providers === undefined ? undefined : paidOpponent(catalog.get(gameId), services.settings.get().opponents, props.providers.list(), fresh ? undefined : services.library.savedOpponent?.(gameId))?.provider;
  /** `agreed`: the provider whose cost is on screen (the Opponent page says it). */
  const play = (gameId: string, agreed?: string): void => {
    if (repeated(gameId)) return;
    const why = catalog.unavailable(gameId);
    if (why !== undefined) {
      toast({ id: `unavailable:${gameId}`, level: 'warning', text: why });
      return;
    }
    const slot = state.slot;
    if (slot.status !== 'idle' && slot.gameId === gameId) {
      resume();
      return;
    }
    // A match that spends tokens starts only from the game's Opponent page, where its cost is stated:
    // from anywhere else, Play opens that page instead. The repeat guard above then also holds the
    // page's own button back, so a doubled or held Enter cannot run through it.
    const spender = spends(gameId, false);
    if (spender !== undefined && spender !== agreed) {
      openOpponent(gameId);
      return;
    }
    send({ type: 'game.launch', gameId, ...(agreed !== undefined ? { agreed } : {}) });
  };
  /** The game's Opponent page (its own page when it has no opponents to choose from). `fresh`: a new match was asked for, not the one that waits. */
  const openOpponent = (gameId: string, fresh = false): void => {
    setNewMatchOf(fresh ? gameId : undefined);
    lastLaunch.current = { id: gameId, at: services.now() };
    const path = hasOpponentPage(catalog.get(gameId), props.providers) ? ['game', gameId, 'opponent'] : ['game', gameId];
    if (state.view === 'hub' && [route.section, ...route.path].join('/') === ['games', ...path].join('/')) return;
    dispatch({ type: 'go', route: { section: 'games', path, gameId }, ...(state.view === 'play' ? { fromGame: true } : {}) });
  };
  openOpponentRef.current = openOpponent;
  /** `gameId` is being played with a friend: only that match's own menu gives it up. */
  const withFriend = (gameId: string): boolean => state.slot.status !== 'idle' && state.slot.gameId === gameId && state.slot.match === true && state.slot.over !== true;
  /** From the start, whatever waits. A match that spends tokens still goes past the page that says so. */
  const playNew = (gameId: string): void => {
    if (withFriend(gameId)) return resume();
    if (spends(gameId, true) !== undefined) {
      openOpponent(gameId, true);
      return;
    }
    if (catalog.unavailable(gameId) !== undefined) {
      play(gameId);
      return;
    }
    if (state.slot.status !== 'idle' && state.slot.gameId === gameId) send({ type: 'game.quit' });
    send({ type: 'game.launch', gameId, fresh: true });
  };
  /** A new match instead of the one that waits (live or saved): that one ends (unsaved) and a fresh one starts. */
  const newMatch = (gameId: string, agreed?: string): void => {
    if (withFriend(gameId)) return resume();
    if (repeated(gameId)) return;
    if (state.slot.status !== 'idle' && state.slot.gameId === gameId) send({ type: 'game.quit' });
    send({ type: 'game.launch', gameId, fresh: true, ...(agreed !== undefined ? { agreed } : {}) });
  };
  const resume = (): void => {
    if (state.slot.status === 'idle') return;
    dispatch({ type: 'view', view: 'play', alone: nobodyWorks(reg) });
    if (state.slot.status === 'paused') send({ type: 'game.resume' });
  };
  const jump = (key: string): void => {
    dispatch({ type: 'jump-start', key });
    send({ type: 'session.jump', key });
  };
  // The setting counts at once, not from the next start.
  const sidebarSetting = useRef(settings.sidebar.default);
  useEffect(() => {
    if (sidebarSetting.current === settings.sidebar.default) return;
    sidebarSetting.current = settings.sidebar.default;
    dispatchRef.current({ type: 'sidebar', pref: settings.sidebar.default });
  }, [settings.sidebar.default]);
  // The sidebar: one jump per click burst, and its order held for a moment after the click (sidebar.ts).
  const sidebarHold = useRef<SidebarHold | undefined>(undefined);
  const jumpFromSidebar = (key: string): void => {
    const now = services.now();
    const last = sidebarHold.current;
    if (last !== undefined && now >= last.at && now - last.at < MULTI_CLICK_MS) return;
    sidebarHold.current = { at: now, order: heldOrder(sessions.views, last, now).map((v) => v.key) };
    jump(key);
  };
  /** J, F3, the header chip, a toast: the session that needs you most, or an honest "nobody". */
  const jumpUrgent = (): void => {
    if (sessions.urgent !== undefined) jump(sessions.urgent.key);
    else toast({ id: 'jump:nobody', level: 'info', text: NOBODY_WAITS });
  };
  /**
   * To a tab's first page. The light goes into the page, or stays on the tabs when it was the arrows
   * there that switched (`stay`).
   */
  const openTab = (to: HubTab, stay = false): void => {
    if (stay) leftOn.current.set(routeKey(to.route), TABS_FOCUS);
    else leftOn.current.delete(routeKey(to.route));
    dispatch({ type: 'section', section: to.route.section, path: to.route.path });
  };
  const quit = (fromCtrlC: boolean, ask = false): void => {
    const top = topOverlay(state);
    if (top?.kind === 'confirm') {
      send({ type: 'hub.quit', confirmed: true, ...(top.id === 'hub.quit.lose' ? { lose: true } : {}) });
      return;
    }
    if (state.slot.status !== 'idle' || fromCtrlC || ask) {
      dispatch({
        type: 'open',
        overlay: {
          kind: 'confirm',
          id: 'hub.quit',
          title: 'Quit Ducky Games?',
          // Honest about saving: the host keeps a game on Continue only when that game can save.
          body: state.slot.status === 'idle' || state.slot.over === true ? 'Your sessions keep running.' : state.slot.match === true ? 'You give up the match.' : 'Your place is kept if the game can save.',
          confirmLabel: 'Quit',
          cancelLabel: 'Stay',
        },
      });
      return;
    }
    send({ type: 'hub.quit', confirmed: true });
  };

  // ─── The opening (splash, then the egg on a first run) ─────────────────────────────────────────
  const memory = useRef(new Map<string, unknown>());
  const fields = useRef(0);
  // What was lit on each screen the player went on from (`HubUi.leftOn`).
  const leftOn = useRef(new Map<string, string | undefined>());
  const pageFocus = useRef<string | undefined>(undefined);
  const leaveOpening = (from: Opening): void => {
    env.transition({ kind: 'open' });
    setOpening((now) => (now !== from ? now : from === 'splash' && firstRun ? 'onboarding' : 'none'));
  };

  // ─── The attract reel (attract.ts) ─────────────────────────────────────────────────────────────
  const tooSmall = size.width < MIN_HUB_SIZE.width || size.height < MIN_HUB_SIZE.height;
  const [attract, setAttract] = useState<AttractState | undefined>(undefined);
  const attractConditions = {
    section: state.router.route.section,
    view: state.view,
    overlays: state.overlays.length,
    focused: state.focused,
    reducedMotion,
    slot: state.slot,
    tooSmall,
    afterMs: settings.preview.attractAfterMs,
  };
  const canAttract = attractEligible(attractConditions) && opening === 'none' && state.closing === undefined;
  // It keeps showing while the window is unfocused (the host pauses the demo then); anything else ends it.
  const attractStays = attractEligible({ ...attractConditions, focused: true }) && state.closing === undefined;
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startIdleTimer = useRef((): void => undefined);
  startIdleTimer.current = () => {
    if (idleTimer.current !== undefined) clearTimeout(idleTimer.current);
    idleTimer.current = undefined;
    if (!canAttract || attract !== undefined) return;
    idleTimer.current = setTimeout(() => {
      idleTimer.current = undefined;
      const games = attractGames({ entries: catalog.entries, favorites: services.library.shelfContext().favorites, unavailable: (id) => catalog.unavailable(id), random });
      setAttract(attractStart(games, services.now()));
    }, settings.preview.attractAfterMs);
  };
  useEffect(() => {
    startIdleTimer.current();
    return () => {
      if (idleTimer.current !== undefined) clearTimeout(idleTimer.current);
      idleTimer.current = undefined;
    };
  }, [canAttract, attract === undefined, settings.preview.attractAfterMs]);
  // News ends it too: a session that needs you is not kept from you by a demo.
  const news = state.toasts.length > 0;
  useEffect(() => {
    if (attract !== undefined && (!attractStays || news)) setAttract(undefined);
  }, [attract, attractStays, news]);
  // The next demo every ATTRACT_CYCLE_MS.
  useEffect(() => {
    if (attract === undefined || attract.games.length < 2) return undefined;
    const id = setTimeout(() => setAttract((a) => (a === undefined ? a : attractStep(a, 1, services.now()))), ATTRACT_CYCLE_MS);
    return () => clearTimeout(id);
  }, [attract, services]);
  const attractRef = useRef(attract);
  attractRef.current = attract;
  useInputListener((ev: InputEvent) => {
    // Pointer motion ends the reel (clicks and keys are the reel's own to answer).
    if (attractRef.current !== undefined) {
      if (ev.type === 'mouse' && (ev.action === 'move' || ev.action === 'drag')) setAttract(undefined);
      return;
    }
    startIdleTimer.current();
  });

  /** `m`, the sound chip, the pause menu's M: sound on or off (the setting; the port follows it). */
  const toggleMute = (): void => send({ type: 'settings.update', patch: { audio: { muted: !latest.current.settings.audio.muted } } });

  const onAction = (action: string): boolean => {
    // Beside a text field Tab goes to the page's next button (a name half typed was thrown away for the next tab).
    if ((action === 'hub.nextSection' || action === 'hub.prevSection') && (fields.current > 0 || opening !== 'none')) return false;
    // Sound on or off works everywhere, also over the reel and from the pause menu.
    if (action === SHELL_ACTIONS.mute) {
      if (audio === undefined) return false;
      toggleMute();
      return true;
    }
    // The opening has the keys to itself: only quitting is left, and it asks.
    if (opening !== 'none') {
      if (action === 'hub.quit' || action === 'app.quit') quit(action === 'app.quit', true);
      // The rest is the interface's own: moving, pressing buttons, the name's field.
      return action === 'nav.back' || /^(hub|app)\./.test(action);
    }
    // Hub-global keys fired by the host (F1, F2, F3, Ctrl+K) end the reel and do nothing else.
    if (attract !== undefined) {
      setAttract(undefined);
      return true;
    }
    startIdleTimer.current();
    const n = /^hub\.section([1-7])$/.exec(action);
    if (n !== null) {
      openTab(HUB_TABS[Number(n[1]) - 1]!);
      return true;
    }
    switch (action) {
      case 'hub.nextSection':
        openTab(stepTab(route, 1));
        return true;
      case 'hub.prevSection':
        openTab(stepTab(route, -1));
        return true;
      case 'hub.urgent':
      case HUB_ACTIONS.jumpAnywhere:
        jumpUrgent();
        return true;
      case 'hub.resume':
        resume();
        return state.slot.status !== 'idle';
      case 'hub.quit':
        quit(false);
        return true;
      case 'app.quit':
        quit(true);
        return true;
      case 'app.help':
      case HUB_ACTIONS.helpAnywhere:
        dispatch({ type: 'open', overlay: { kind: 'help' } });
        return true;
      case HUB_ACTIONS.palette:
        dispatch({ type: 'open', overlay: { kind: 'palette', query: '' } });
        return true;
      case HUB_ACTIONS.sidebar:
        // It stands beside a game: nowhere else would the key show anything.
        if (state.view === 'play') send({ type: 'sidebar.cycle' });
        return true;
      case 'nav.back':
        if (state.router.back.length > 0) {
          dispatch({ type: 'back' });
          return true;
        }
        // Esc at a section root asks to quit (hub.md §8); never while a game is on screen.
        if (state.overlays.length === 0 && state.view === 'hub') {
          quit(false, true);
          return true;
        }
        return false;
      default:
        return false;
    }
  };

  const runPalette = (id: string): void => {
    dispatch({ type: 'close', kind: 'palette' });
    const a = parsePaletteId(id);
    if (a === undefined) return;
    switch (a.kind) {
      case 'play':
        play(a.gameId);
        return;
      case 'section':
        openTab(HUB_TABS.find((t) => t.id === a.tab)!);
        return;
      case 'shop':
        // Over My Duck, so Esc leads there.
        openTab(HUB_TABS.find((t) => t.id === 'duck')!);
        dispatch({ type: 'go', route: { section: 'profile', path: ['shop'] } });
        return;
      case 'session':
        jump(a.key);
        return;
      case 'urgent':
        jumpUrgent();
        return;
      case 'theme':
        send({ type: 'settings.update', patch: { theme: a.id } });
        return;
      case 'game':
        if (a.what === 'resume') resume();
        else send({ type: 'game.quit', save: a.what === 'save-quit' });
        return;
      case 'shell':
        if (a.what === 'sidebar') send({ type: 'sidebar.cycle' });
        else if (a.what === 'help') dispatch({ type: 'open', overlay: { kind: 'help' } });
        else if (a.what === 'mute') toggleMute();
        else quit(false);
        return;
    }
  };

  // ─── What to show ──────────────────────────────────────────────────────────────────────────────
  const route = state.router.route;
  const slot = state.slot;
  const slotEntry = slot.status === 'idle' ? undefined : catalog.get(slot.gameId);
  const pausedTitle = slot.status !== 'idle' ? (slotEntry?.info.title ?? slot.gameId) : undefined;
  const urgent = sessions.urgent;
  const playing = state.view === 'play' && slotOnScreen(slot);
  const minGame: Size = slotEntry !== undefined ? { width: slotEntry.info.minCols, height: slotEntry.info.minRows } : DEFAULT_MIN_GAME;

  // The play help sheet: the running game's own keys (its module's keymap) and the hub keys that
  // work while playing.
  const [gameKeymap, setGameKeymap] = useState<{ readonly id: string; readonly keymap: Keymap | undefined } | undefined>(undefined);
  const slotGameId = slot.status === 'idle' ? undefined : slot.gameId;
  useEffect(() => {
    if (slotGameId === undefined || slotEntry === undefined || slotEntry.runtime.kind !== 'engine') return undefined;
    let live = true;
    slotEntry.runtime.load().then(
      (m) => live && setGameKeymap({ id: slotGameId, keymap: m.keymap }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [slotGameId, slotEntry]);

  const atHome = route.section === 'games' && route.path.length === 0;
  const opponentEntry = route.section === 'games' && route.path[0] === 'game' && route.path[2] === 'opponent' && hasOpponentPage(catalog.get(route.path[1] ?? ''), props.providers) ? catalog.get(route.path[1]!) : undefined;
  // The Opponent page has done its part once the game is on screen: what was there before it waits behind the game.
  const asked = playing && opponentEntry !== undefined;
  useEffect(() => {
    if (!asked) return;
    origins.current.splice(-2, 1);
    dispatchNow({ type: 'back' });
  }, [asked]);
  const screenKeymap: Keymap | undefined = playing ? PLAY_KEYMAP : atHome ? HOME_KEYMAP : opponentEntry !== undefined ? OPPONENT_KEYMAP : route.section === 'providers' && route.path.length === 0 ? RIVALS_KEYMAP : route.section === 'games' ? (route.path[0] === 'game' ? GAME_KEYMAP : PICKER_KEYMAP) : route.section === 'sessions' ? SESSIONS_KEYMAP : route.section === 'multiplayer' ? FRIENDS_KEYMAP : SETTINGS_KEYMAP;
  // The palette offers Mute/Unmute exactly while there is sound to mute: not while this window has
  // none at all (off, bell only, still starting), where the toggle would change nothing heard.
  const paletteSound = audio === undefined || !soundChip(audio.status(), settings.audio).key ? undefined : settings.audio.muted ? ('muted' as const) : ('on' as const);
  const commands = useMemo(
    () => paletteCommands({ games: catalog.entries, sessions: sessions.views, themes: services.themes.list(), slot, ...(pausedTitle !== undefined ? { gameTitle: pausedTitle } : {}), ...(paletteSound !== undefined ? { sound: paletteSound } : {}) }),
    [catalog, sessions.views, services.themes, slot, pausedTitle, paletteSound],
  );
  const atRoot = state.router.back.length === 0;
  const onGamePage = route.section === 'games' && route.path[0] === 'game';
  const help: { readonly place: string; readonly keys: HelpKeys } = playing
    ? { place: pausedTitle ?? 'This game', keys: playHelp(gameKeymap !== undefined && gameKeymap.id === slotGameId ? gameKeymap.keymap : undefined, tier) }
    : {
        place: onGamePage ? (catalog.get(route.path[1] ?? '')?.info.title ?? 'Game') : tabOf(route).label,
        keys: hubHelp(chainFor(screenKeymap, slot.status !== 'idle', atRoot, audio !== undefined), tier, { paused: slot.status !== 'idle', atRoot }),
      };
  // Over a game the hint row shows an open overlay's keys (it has them, not the game under it).
  const top = topOverlay(state);
  const sheet = top?.kind === 'help' ? helpLayout(size, help.keys, pictures) : undefined;
  const chips = top === undefined ? undefined : overlayChips(top, { tier, scrolls: sheet !== undefined && sheet.total > sheet.rows });

  // The level-up banner shows on the hub screens only (never over a game, the attract reel or a
  // dialog); until it has been seen the level-up stays owed. The duck cheers while it is up.
  const bannerUp = duckView.levelUp !== undefined && !playing && opening === 'none' && attract === undefined && state.overlays.length === 0;
  const remembered = leftOn.current.get(routeKey(route));
  // The tabs keep the light only while they have it: a screen that comes back without it lights its own.
  const lit = remembered === TABS_FOCUS && env.focusedId.get() !== TABS_FOCUS ? undefined : remembered;
  // An achievement shows after it, one at a time: a banner on the hub screens, two flat rows at the
  // side of a game. While alerts are kept back (a classic game, "while playing" off) it waits too.
  const unlock = opening === 'none' && attract === undefined && state.closing === undefined && !dialogOpen && !holding && !bannerUp && !tooSmall ? unlocks[0] : undefined;
  const unlockProps = unlock === undefined ? undefined : { ...unlock, queued: unlocks.length > 1, onDone: () => setUnlocks((q) => q.filter((u) => u.achievement.key !== unlock.achievement.key)) };
  const hubUi: HubUi = {
    size,
    live: state.focused && state.overlays.length === 0,
    tab: (id) => openTab(HUB_TABS.find((t) => t.id === id)!),
    stepTab: (by) => openTab(stepTab(route, by), true),
    enterPage: () => pageFocus.current !== undefined && env.focus(pageFocus.current),
    pageFocus,
    hour: new Date(services.now()).getHours(),
    duck: duckPort,
    cheering: bannerUp,
    go: (to: Route) => {
      leftOn.current.set(routeKey(route), env.focusedId.get());
      leftOn.current.delete(routeKey(to));
      dispatch({ type: 'go', route: to });
    },
    back: () => dispatch({ type: 'back' }),
    play,
    playNew,
    options: openOpponent,
    jump,
    help: () => dispatch({ type: 'open', overlay: { kind: 'help' } }),
    hatch: () => setOpening('onboarding'),
    quit: () => quit(false, true),
    cue: (id) => audio?.cue(id),
    ...(slot.status !== 'idle' ? { paused: { gameId: slot.gameId, title: pausedTitle ?? slot.gameId, over: slot.over === true, match: slot.match === true && slot.over !== true } } : {}),
    resume,
    jumpUrgent,
    ...(audio !== undefined ? { muted: settings.audio.muted } : {}),
    toggleMute,
    memory: memory.current,
    fields,
    ...(lit !== undefined ? { leftOn: lit } : {}),
  };

  const attractEntry = attract !== undefined ? catalog.get(attractCurrent(attract)) : undefined;
  const hubView = state.closing === undefined && !tooSmall && !playing && opening === 'none' && attractEntry === undefined;
  let body: ReactNode;
  if (state.closing !== undefined) body = h(Column, { flexGrow: 1, justifyContent: 'center', alignItems: 'center' }, h(Text, { fg: 'text.secondary' }, state.closing === 'restart' ? 'Restarting the hub…' : 'Bye! Your sessions keep running.'));
  else if (tooSmall) body = h(TooSmallCard, null);
  else if (playing)
    body = h(PlayScreen, {
      size,
      slot,
      title: pausedTitle ?? slot.gameId,
      ...(slotEntry !== undefined ? { minGame } : {}),
      sidebar: state.sidebar,
      views: heldOrder(sessions.views, sidebarHold.current, services.now()),
      jumping: state.jumping,
      now: services.now(),
      urgent: urgent !== undefined,
      ...(chips !== undefined ? { overlayChips: chips } : {}),
      onJump: jumpFromSidebar,
      onUrgent: jumpUrgent,
      onHelp: () => dispatch({ type: 'open', overlay: { kind: 'help' } }),
      onCycleSidebar: () => send({ type: 'sidebar.cycle' }),
      onPause: () => send({ type: 'game.pause', reason: 'menu' }),
      onResume: resume,
      onMenuBack: () => send({ type: 'game.menu-back' }),
    });
  else if (opening === 'splash') body = h(SplashScreen, { onDone: () => leaveOpening('splash') });
  else if (opening === 'onboarding') body = h(OnboardingScreen, { random, onDone: () => leaveOpening('onboarding') });
  else if (attract !== undefined && attractEntry !== undefined)
    body = h(AttractReel, {
      entry: attractEntry,
      onPlay: () => {
        setAttract(undefined);
        play(attractEntry.info.id);
      },
      onPick: () => {
        setAttract(undefined);
        dispatch({ type: 'go', route: { section: 'games', path: ['game', attractEntry.info.id] } });
      },
      onStep: (step) => setAttract((a) => (a === undefined ? a : attractStep(a, step, services.now()))),
      onExit: () => setAttract(undefined),
      onQuit: () => {
        setAttract(undefined);
        quit(true);
      },
    });
  else body = [h(Column, { key: screenKey(state), flexGrow: 1, overflow: 'hidden' }, screenFor()), h(TabBar, { key: 'tabs', route })];

  /** The one screen of the current route. */
  function screenFor(): ReactNode {
    switch (route.section) {
      case 'games':
        if (route.path[0] === 'shelf') return h(ShelfScreen, { route, random });
        if (route.path[2] === 'opponent' && opponentEntry !== undefined && props.providers !== undefined) {
          const id = opponentEntry.info.id;
          return h(OpponentScreen, { entry: opponentEntry, providers: props.providers, fresh: newMatchOf === id, onPlay: (agreed) => play(id, agreed), onNewMatch: (agreed) => newMatch(id, agreed) });
        }
        if (route.path[0] === 'game' && route.path[1] !== undefined) return h(GameScreen, { gameId: route.path[1], ...(route.path[2] !== undefined ? { page: route.path[2] } : {}) });
        return h(HomeScreen, null);
      case 'sessions':
        return h(SessionsScreen, { jumping: state.jumping });
      case 'multiplayer':
        return h(FriendsScreen, { path: route.path });
      case 'profile':
        return route.path[0] === 'trophies' ? h(TrophiesScreen, route.path[1] !== undefined ? { gameId: route.path[1] } : {}) : h(DuckScreen, { page: route.path[0] ?? '' });
      case 'providers':
        return h(RivalsScreen, { page: route.path[0] ?? '', ...(props.providers !== undefined ? { providers: props.providers } : {}) });
      case 'settings':
        return h(SettingsScreen, { path: route.path, ...(audio !== undefined ? { audio } : {}) });
    }
  }

  // Overlays, topmost last.
  const overlays: ReactNode[] = state.overlays.map((o) => {
    const close = (): void => dispatch({ type: 'close', kind: o.kind });
    switch (o.kind) {
      case 'help':
        return h(HelpOverlay, { key: 'help', ...help, onClose: close });
      case 'palette':
        return h(CommandPalette, { key: 'palette', commands, onRun: runPalette, onClose: close });
      case 'confirm':
        return h(QuitConfirm, {
          key: 'confirm',
          overlay: o,
          onConfirm: () => {
            close();
            send({ type: 'hub.quit', confirmed: true, ...(o.id === 'hub.quit.lose' ? { lose: true } : {}) });
          },
          onCancel: close,
        });
    }
  });

  const levelUp = hubView && bannerUp ? duckView.levelUp : undefined;
  const banner = levelUp !== undefined || (hubView && unlockProps !== undefined);
  // In a narrow window the toasts go under a banner, which hangs in the middle of the same rows.
  const place = toastPlacement({ sidebar: state.sidebar, section: route.section }, size, banner && size.width < 150 ? BANNER_ROWS : 0, playing, minGame, 2);
  toastWidth.current = place.width;
  return h(
    HubUiContext.Provider,
    { value: hubUi },
    h(
      Box,
      { keymap: HUB_GLOBAL_KEYMAP, width: '100%', height: '100%', onAction },
      h(
        Column,
        { keymap: shellKeymap(slot.status !== 'idle', audio !== undefined), flexGrow: 1, bg: 'surface.base', fg: 'text.primary', overflow: 'hidden' },
        body,
      ),
      attract === undefined && opening === 'none'
        ? h(ToastLayer, {
            toasts: state.toasts,
            ...place,
            // Over a game every needs-you alert folds into one compact row.
            collapse: playing,
            // While a game runs and has the keyboard, J is the game's: the toast offers its click instead.
            keyHint: !(playing && slot.status === 'running'),
            ...(playing && unlockProps !== undefined ? { banner: h(AchievementBanner, { key: unlockProps.achievement.key, ...unlockProps, compact: true }) } : {}),
            onOpen: (keys) => {
              if (keys.length === 1) jump(keys[0]!);
              else jumpUrgent();
            },
            onDismiss: (ids) => {
              for (const id of ids) dispatch({ type: 'dismiss', id });
            },
          })
        : null,
      levelUp !== undefined ? h(LevelUpBanner, { key: 'level-up', name: duckView.name, levelUp, look: duckView, onShown: () => duckPort.levelUpShown(), onDone: () => duckPort.ackLevelUp() }) : null,
      hubView && unlockProps !== undefined ? h(AchievementBanner, { key: unlockProps.achievement.key, ...unlockProps }) : null,
      // Dialogs after the toasts: they paint over them (ToastLayer stays mounted to keep that order).
      ...overlays,
    ),
  );
}

/** Where the toast column goes: from the top, or (`bottom`) growing upwards from rows kept free below it. */
export interface ToastPlace {
  readonly top?: number;
  readonly bottom?: number;
  readonly right: number;
  readonly width?: number;
}

/** A toast column narrower than this gets the short wording of a jump's result (`jumpToastText`). */
export const NARROW_TOAST_WIDTH = 26;

/**
 * Where the toast column goes. In the hub: under the header, at the right edge. Over a game: from
 * the resolved play layout (the authority display.ts uses), never from the sidebar preference
 * alone: in the viewport's top-right corner, or, when the sidebar panel shows, in that column.
 *
 * Never over the sessions that matter most: the sidebar panel and the Sessions section list the
 * sessions most urgent first, from the top. Over the panel the one-row needs-you toast takes the
 * panel's heading row (`top`) and every box goes to the bottom, growing upwards from the row above
 * the panel's footer (`bottom`); on the Sessions section the whole column sits at the bottom. A
 * jump's directions, ten seconds of text, then leave the session that needs the player next in view.
 */
export function toastPlacement(state: Pick<ShellState, 'sidebar'> & { readonly section?: SectionId }, size: Size, headerRows: number, playing: boolean, minGame: Size = DEFAULT_MIN_GAME, footerRows = 2): ToastPlace {
  if (!playing) return state.section === 'sessions' ? { bottom: footerRows, right: 0 } : { top: headerRows + 1, right: 0 };
  const l = playViewLayout(size, state.sidebar, minGame);
  if (l.sidebarMode === 'panel' && l.sidebar !== undefined) return { top: l.sidebar.y, bottom: Math.max(0, size.height - (l.sidebar.y + l.sidebar.height)) + 1, right: Math.max(0, size.width - (l.sidebar.x + l.sidebar.width)), width: l.sidebar.width };
  const v = l.viewport;
  return { top: v.y, right: Math.max(0, size.width - (v.x + v.width)) + 1, width: Math.max(16, Math.min(46, v.width - 4)) };
}

/**
 * What a jump that worked says: the written directions and, when the agent posted one, the note
 * about the notification in its tab. In a narrow column (the sidebar panel of a small window) the
 * directions keep their first sentence, where the session is, and the note is said shorter: the
 * whole text there took a dozen rows.
 */
export function jumpToastText(directions: string | undefined, notifiedBy: string | undefined, width: number | undefined): string {
  const narrow = width !== undefined && width < NARROW_TOAST_WIDTH;
  const where = directions === undefined ? undefined : narrow ? (/^.*?[.!?](?=\s|$)/.exec(directions)?.[0] ?? directions) : directions;
  const note = notifiedBy === undefined ? undefined : narrow ? 'Notified in its tab.' : `${notifiedBy} posted a notification in its tab.`;
  return [where, note].filter((x): x is string => x !== undefined).join(' ');
}
