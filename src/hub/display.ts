/**
 * The hub's screen: one root surface, one presenter and one UI root on the hub's terminal session,
 * shared by the shell (React), the game in the game slot and the picker's preview (hub.md §8).
 *
 * - **Frames.** The UI paints on the frame scheduler (state changes, animations). After each UI
 *   paint the slot owners hear where their slots are (`afterPaint`), then overlays (toasts, dialogs)
 *   are painted over the slots and the frame is presented. A game or a demo presents on its own
 *   clock through `compose()`, which repaints the overlays over its frame first.
 * - **Pacing.** One DSR listener acknowledges fences for everyone (`onFenceAck` passes the matched
 *   ack on to the game session); a UI frame skipped for backpressure is owed and goes out on the
 *   next ack, or HUB_OWED_RETRY_MS later when no ack comes (a terminal that never answers).
 * - **Frame cap.** While a game's quality rung is in force (`setQuality`), no frame carries more than
 *   the rung's byte target: the presenter spreads a larger repaint over frames and sends the rest on
 *   the fence reply (engine.md §8). A frame that held rows back is owed like a skipped one, so the
 *   rest also goes out when the reply is lost. The hub's own screens are never capped.
 * - **Input** goes through `routeHubInput` (hub-global keys, then the game while it has focus,
 *   else the UI); Ctrl+C always reaches the shell, which asks before quitting.
 * - **Classic hand-over.** `quiesce()` stops frames and disposes the presenter (its writer worker
 *   owns fd 1); `revive()` makes a new one and repaints everything.
 */

import type { ActionId, DecodedEvent, FenceAck, FrameBudget, FrameStats, InputEvent, Keymap, MouseTracking, PixelMode, QualityStep, Rect, RootSurface, Size, TerminalCaps, TermIO, ThemeTokens } from '../engine/contracts/index.js';
import { FRAME_BUDGETS, MULTI_CLICK_MS, Mod, PIXEL_MODES } from '../engine/contracts/index.js';
import { measureUnicodeOf, quantizerFor, surfaceCapsOf } from '../engine/app/index.js';
import { compileChain, createClickSynthesizer, resolveKey } from '../engine/input/index.js';
import { frameTarget } from '../engine/loop/index.js';
import { createCellPresenter, createGlyphMeasure, createSurface, type CellPresenter, type GameInputSource } from '../engine/index.js';
import type { SudocadeTerminalSession } from '../engine/term/index.js';
import { createFrameScheduler, createUiRoot, type SudocadePaintResult, type SudocadeUiRoot, type FrameScheduler } from '../tui/index.js';
import { HUB_GLOBAL_KEYMAP, SLOT_GAME, routeHubInput } from './contracts/index.js';

/** Minimum time between UI frames (30 fps for tweens; the hub is idle most of the time). */
export const HUB_UI_MIN_FRAME_MS = 33;

/**
 * A frame the hub owes (its present was skipped: a fence unanswered, a busy writer) is tried again
 * this often until it goes out. The fence reply sends it sooner; a terminal or multiplexer that
 * never answers `CSI 5 n` gets it from this timer, not from the next key.
 */
export const HUB_OWED_RETRY_MS = 100;

/** What the display needs. */
export interface HubDisplayOptions {
  readonly term: SudocadeTerminalSession;
  readonly io: TermIO;
  /** Monotonic ms (the engine clock). */
  readonly clock: () => number;
  /** Epoch ms. */
  readonly now: () => number;
  readonly tokens: (caps: TerminalCaps) => ThemeTokens;
  readonly reducedMotion: () => boolean;
  readonly mouse: () => { readonly enabled: boolean; readonly hover: boolean };
  readonly keymap: (context: string) => Keymap | undefined;
  /** 'worker' (default) or 'inline' (tests, runtimes without workers). */
  readonly writer?: 'worker' | 'inline';
  readonly log: (message: string) => void;
  readonly onUnhandledAction?: (action: ActionId) => void;
}

/** What the game slot looks like to routing. */
export interface GameFocus {
  /** The game draws in its slot now. */
  readonly onScreen: boolean;
  /** It takes keys: running, or paused with its own menu open. */
  readonly hasFocus: boolean;
  readonly rect: Rect | undefined;
  /**
   * An engine game was just launched and does not draw yet (it loads, or the launch wipe runs): the
   * keys typed now are the game's, and the router keeps them for it (LAUNCH_KEY_HOLD_MS).
   */
  readonly launching?: boolean;
  /** The pointer turns the game's view now: its plain motion is reported, in pixels where possible. */
  readonly look?: boolean;
}

/** The hub's screen. */
export interface HubDisplay {
  readonly ui: SudocadeUiRoot;
  root(): RootSurface;
  caps(): TerminalCaps;
  size(): Size;
  tokens(): ThemeTokens;
  /** Overlays over the slots, then present (what a game's or a demo's `present()` calls). */
  compose(): FrameStats | undefined;
  readonly backpressure: boolean;
  /** Asks for a UI frame. */
  request(urgent?: boolean): void;
  /** Called after every UI paint (slot owners place and draw their slots). */
  afterPaint(hook: (paint: SudocadePaintResult) => void): void;
  /** Where routing reads the game slot's state and whether a UI overlay is open. */
  routing(hooks: { readonly game: () => GameFocus; readonly overlayOpen: () => boolean }): void;
  /** Events for the game session (routeHubInput 'game' and 'all'). */
  readonly gameInput: GameInputSource;
  /** Everything the terminal reports that is not input (focus and visibility go to the hub too). */
  onHubEvent(listener: (event: InputEvent) => void): () => void;
  onFenceAck(listener: (ack: FenceAck) => void): () => void;
  /** Applies a theme or reduced-motion change to the UI. */
  refreshTheme(): void;
  setBudget(playing: boolean): void;
  /**
   * The quality rung of the game on screen: its pixel mode becomes the root's and its colours
   * (5-bit RGB, the 256-colour cube) the presenter's. `undefined` is the terminal's best, for the
   * hub's own screens. Applying the rung already in force does nothing. A rung with its `fps` also
   * sets the frame cap: no frame carries more than the budget's byte target at that rate
   * (`frameTarget`); without a rung, or without `fps`, frames are not capped.
   */
  setQuality(rung: (Pick<QualityStep, 'pixelMode' | 'colorDepth' | 'rgbBits'> & { readonly fps?: number }) | undefined): void;
  writeRaw(bytes: string): void;
  /** Stops frames and disposes the presenter (classic hand-over). */
  quiesce(): Promise<void>;
  /** A new presenter and a full repaint after the hand-over. */
  revive(): Promise<void>;
  /** Stops frames, disposes the presenter, detaches it from the terminal (does not restore). */
  dispose(): Promise<void>;
}

/** Opens the display on an entered terminal session. */
export async function createHubDisplay(o: HubDisplayOptions): Promise<HubDisplay> {
  const term = o.term;
  let caps = term.caps;
  let size: Size = term.size;
  let root = createSurface({ size, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
  let tokens = o.tokens(caps);
  let presenter: CellPresenter | undefined;
  let budget: FrameBudget = FRAME_BUDGETS.hubIdle;
  let stopped = false;
  /** dispose() ran: nothing may build a presenter again (a late classic hand-back). */
  let disposed = false;
  let owed = false;
  let owedTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelOwedRetry = (): void => {
    if (owedTimer !== undefined) clearTimeout(owedTimer);
    owedTimer = undefined;
  };
  /** The owed frame goes out on the fence reply or on this timer, whichever comes first. */
  const armOwedRetry = (): void => {
    if (owedTimer !== undefined || stopped) return;
    owedTimer = setTimeout(() => {
      owedTimer = undefined;
      if (!owed || stopped) return;
      owed = false;
      // Still held back (the fence has not timed out yet): the present is skipped and owed again.
      scheduler.request();
    }, HUB_OWED_RETRY_MS);
    owedTimer.unref?.();
  };
  let after: (paint: SudocadePaintResult) => void = () => undefined;
  let gameFocus: () => GameFocus = () => ({ onScreen: false, hasFocus: false, rect: undefined });
  let overlayOpen: () => boolean = () => false;
  let tracking: MouseTracking | undefined;
  /** The mouse reports pixels (only for a game whose view it turns). */
  let pixels = false;
  let keyboard: string | undefined;
  /** The game's quality rung in force (`setQuality`); undefined: the terminal's best. */
  let quality: (Pick<QualityStep, 'pixelMode' | 'colorDepth' | 'rgbBits'> & { readonly fps?: number }) | undefined;
  /** The most bytes a frame may carry while that rung is in force: the game budget's target at its fps. */
  const frameCap = (): number | undefined => (quality?.fps === undefined ? undefined : frameTarget(caps.budget, quality.fps));
  /** The finest pixel mode this terminal draws (what the root uses when no rung is in force). */
  const bestPixelMode = (): PixelMode => [...PIXEL_MODES].reverse().find((m) => caps.pixelModes.includes(m)) ?? 'cell';
  const gameListeners = new Set<(event: DecodedEvent) => void>();
  const hubListeners = new Set<(event: InputEvent) => void>();
  const ackListeners = new Set<(ack: FenceAck) => void>();

  const makePresenter = async (): Promise<CellPresenter> => {
    const p = await createCellPresenter({
      caps,
      quantizer: quantizerFor(caps, quality),
      budget,
      fd: o.io.outFd,
      writer: o.writer ?? 'worker',
      sink: (bytes: Uint8Array) => o.io.write(bytes),
      repaint: term.repaint,
      now: o.clock,
      onWorkerError: (err: Error) => o.log(`writer worker unavailable, writing inline: ${err.message}`),
    });
    p.setFrameCap(frameCap());
    term.attachWriter(p);
    return p;
  };
  presenter = await makePresenter();

  const ui = createUiRoot({
    size,
    theme: tokens,
    glyphTier: root.caps.glyphTier,
    colorDepth: root.caps.colorDepth,
    measure: root.measure,
    reducedMotion: o.reducedMotion(),
    keymap: (ctx) => o.keymap(ctx),
    requestPaint: () => scheduler.request(),
    ...(o.onUnhandledAction !== undefined ? { onUnhandledAction: o.onUnhandledAction } : {}),
    now: o.now,
  });

  const present = (cursor: Parameters<CellPresenter['present']>[1]): FrameStats | undefined => {
    if (stopped || presenter === undefined) return undefined;
    const p = presenter;
    const stats = ui.presentThrough(root, () => p.present(root, cursor));
    // A frame that held rows back for its cap owes them: the presenter sends them on the fence
    // reply; this covers the reply that never comes while nothing else draws.
    if (stats.skipped || (stats.deferredRows ?? 0) > 0) {
      owed = true;
      armOwedRetry();
    }
    return stats;
  };
  /**
   * The cursor the last UI frame asked for. A slot owner's frame (`compose`) keeps it: a demo frame
   * under the command palette, or next to the picker's search field, must not hide the text cursor.
   */
  let uiCursor: Parameters<CellPresenter['present']>[1] = { cursor: null };

  function frame(): boolean | number {
    if (stopped || presenter === undefined) return false;
    router.flushMove();
    const paint = ui.paint(root);
    try {
      after(paint);
    } catch (error) {
      o.log(`frame: a slot owner failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
    // A game whose session just started in its slot gets the keys typed while it launched.
    router.settle();
    ui.paintOverlays(root);
    const g = gameFocus();
    const textFocused = ui.textInputFocused();
    uiCursor = { cursor: g.onScreen && !textFocused ? null : paint.cursor };
    present(uiCursor);
    const m = o.mouse();
    const look = m.enabled && g.look === true;
    const nextTracking: MouseTracking = !m.enabled ? 'off' : look || (m.hover && ui.wantsHover()) ? 'motion' : 'drag';
    if (nextTracking !== tracking || look !== pixels) {
      tracking = nextTracking;
      pixels = look;
      term.setMouseTracking(nextTracking, look);
    }
    const nextKeyboard = textFocused ? 'text' : 'game';
    if (nextKeyboard !== keyboard) {
      keyboard = nextKeyboard;
      term.setKeyboardMode(nextKeyboard);
    }
    return paint.animating ? (paint.nextFrameMs ?? true) : false;
  }
  const scheduler: FrameScheduler = createFrameScheduler({ frame, minFrameMs: HUB_UI_MIN_FRAME_MS });

  const emitGame = (event: DecodedEvent): void => {
    for (const l of [...gameListeners]) l(event);
  };
  const emitHub = (event: InputEvent): void => {
    for (const l of [...hubListeners]) l(event);
  };

  const router = createHubInputRouter({ ui, clock: o.clock, game: () => gameFocus(), overlayOpen: () => overlayOpen(), toGame: (event) => emitGame(event) });

  const offEvents = term.onEvent((event: DecodedEvent) => {
    // A resize during a classic hand-over still moves the root (revive() repaints at the new size).
    if (stopped && event.type !== 'resize') return;
    if (event.type === 'reply') {
      if (event.kind !== 'dsr' || event.status !== 0 || presenter === undefined) return;
      const ack = presenter.acknowledge(o.clock());
      if (ack !== undefined) for (const l of [...ackListeners]) l(ack);
      if (owed) {
        owed = false;
        cancelOwedRetry();
        scheduler.request();
      }
      return;
    }
    if (event.type === 'resize') {
      size = { width: event.cols, height: event.rows };
      root.resize(size);
      presenter?.resize(size);
      ui.resize(size);
      if (stopped) return;
      emitGame(event);
      emitHub(event);
      scheduler.request(true);
      return;
    }
    if (event.type === 'focus' || event.type === 'visibility') {
      emitGame(event);
      emitHub(event);
      if (event.type === 'visibility' && event.visible) presenter?.invalidate();
      scheduler.request();
      return;
    }
    if (event.type !== 'key' && event.type !== 'mouse' && event.type !== 'paste') return;
    router.route(event);
    // Keys, clicks and the wheel are on screen in the same turn; pointer motion waits for the next
    // paced frame (≤ 1 per HUB_UI_MIN_FRAME_MS), so a fast mouse cannot drive the frame rate.
    scheduler.request(frameIsUrgent(event));
  });

  const offCaps = term.onCaps((next) => {
    const previous = caps;
    caps = next;
    const a = measureUnicodeOf(previous);
    const b = measureUnicodeOf(next);
    if (a.ambiguousWide !== b.ambiguousWide || a.emojiWide !== b.emojiWide || a.vs16Wide !== b.vs16Wide || a.zwjJoined !== b.zwjJoined) {
      root = createSurface({ size, caps: surfaceCapsOf(next), measure: createGlyphMeasure(measureUnicodeOf(next)) });
      presenter?.invalidate();
    } else root.setCaps(surfaceCapsOf(next));
    // New caps may bring finer pixel modes or another colour depth: the rung in force is re-applied.
    root.setPixelMode(quality?.pixelMode ?? bestPixelMode());
    presenter?.setCaps(next, quantizerFor(next, quality));
    presenter?.setFrameCap(frameCap());
    tokens = o.tokens(next);
    ui.setTheme(tokens);
    ui.setGlyphTier(root.caps.glyphTier);
    ui.setColorDepth(root.caps.colorDepth);
    emitGame({ type: 'resize', cols: size.width, rows: size.height, time: o.clock() } as DecodedEvent);
    scheduler.request(true);
  });

  return {
    ui,
    root: () => root,
    caps: () => caps,
    size: () => size,
    tokens: () => tokens,
    compose() {
      if (stopped) return undefined;
      // First of all: the UI's next paint keeps what it finds in an overlay's place as the overlay.
      if (ui.overlaysOverSlots()) ui.paintOverlays(root);
      // The ripple's next frame takes the slot's picture along: two clocks would send twice the frames
      // just when each is large (a game that starts while its page opens).
      if (ui.transitioning && scheduler.pending) return undefined;
      return present(uiCursor);
    },
    get backpressure() {
      return presenter?.backpressure ?? true;
    },
    request: (urgent) => {
      if (!stopped) scheduler.request(urgent);
    },
    afterPaint(hook) {
      after = hook;
    },
    routing(hooks) {
      gameFocus = hooks.game;
      overlayOpen = hooks.overlayOpen;
    },
    gameInput: {
      onEvent(listener) {
        gameListeners.add(listener);
        return () => void gameListeners.delete(listener);
      },
    },
    onHubEvent(listener) {
      hubListeners.add(listener);
      return () => void hubListeners.delete(listener);
    },
    onFenceAck(listener) {
      ackListeners.add(listener);
      return () => void ackListeners.delete(listener);
    },
    refreshTheme() {
      tokens = o.tokens(caps);
      ui.setTheme(tokens);
      ui.setReducedMotion(o.reducedMotion());
      presenter?.invalidate();
      scheduler.request(true);
    },
    setBudget(playing) {
      const next = playing ? caps.budget : FRAME_BUDGETS.hubIdle;
      if (next === budget) return;
      budget = next;
      presenter?.setBudget(next);
    },
    setQuality(rung) {
      const previous = quality;
      quality = rung;
      const mode = rung?.pixelMode ?? bestPixelMode();
      if (root.pixelMode !== mode) root.setPixelMode(mode);
      // Colours: only when what the quantizer would do really changes (a rung at the terminal's own
      // depth with 8 bits is the default quantizer), and then the presenter diffs against what is
      // shown, so nothing repaints that keeps its colour.
      const depth = (r: typeof rung): string => `${r?.colorDepth ?? caps.colorDepth}/${r?.rgbBits ?? 8}`;
      if (depth(previous) !== depth(rung)) presenter?.setCaps(caps, quantizerFor(caps, rung));
      presenter?.setFrameCap(frameCap());
    },
    writeRaw(bytes) {
      if (presenter !== undefined) presenter.writeRaw(bytes);
      else o.io.write(bytes);
    },
    async quiesce() {
      stopped = true;
      cancelOwedRetry();
      const p = presenter;
      presenter = undefined;
      if (p !== undefined) {
        try {
          await p.dispose();
        } catch {
          // The worker is gone already; the terminal is restored by the hand-over regardless.
        }
      }
      term.attachWriter(undefined);
    },
    async revive() {
      if (disposed || presenter !== undefined) return;
      presenter = await makePresenter();
      if (disposed) {
        // Disposed while the presenter was being made: it never draws.
        const late = presenter;
        presenter = undefined;
        await late.dispose().catch(() => undefined);
        return;
      }
      presenter.resize(size);
      stopped = false;
      tracking = undefined;
      keyboard = undefined;
      scheduler.request(true);
    },
    async dispose() {
      disposed = true;
      stopped = true;
      cancelOwedRetry();
      scheduler.dispose();
      offEvents();
      offCaps();
      try {
        ui.unmount();
      } catch {
        // Unmounting must not stop the shutdown.
      }
      const p = presenter;
      presenter = undefined;
      if (p !== undefined) {
        try {
          await p.dispose();
        } catch {
          // restore() below still runs.
        }
      }
      term.attachWriter(undefined);
    },
  };
}

/** Whether a key event is Ctrl+C (the hub's quit question). */
export function isCtrlC(event: InputEvent): boolean {
  return event.type === 'key' && event.key === 'c' && (event.mods & Mod.Ctrl) !== 0;
}

/**
 * Whether an input event asks for a frame at once: everything but pointer motion and the release of a
 * key, which would double the frames of a key press where nothing shows it.
 */
export function frameIsUrgent(event: InputEvent): boolean {
  if (event.type === 'key') return event.action !== 'release';
  return !(event.type === 'mouse' && (event.action === 'move' || event.action === 'drag'));
}

/**
 * How long a key typed while a game launches is kept for it. The launch wipe takes 240 ms and a
 * module loads in a few ms; a key older than this when the game appears is dropped, not replayed.
 */
export const LAUNCH_KEY_HOLD_MS = 1500;

/** Most keys kept for a launching game (a hand resting on a key must not grow a queue). */
export const LAUNCH_KEY_HOLD_MAX = 32;

/** What the input router needs (the display's, and the shell harness's `demo-main.ts`). */
export interface HubInputRouterOptions {
  readonly ui: Pick<SudocadeUiRoot, 'dispatch' | 'fire' | 'hitTest'>;
  /** Monotonic ms. */
  readonly clock: () => number;
  readonly game: () => GameFocus;
  readonly overlayOpen: () => boolean;
  /** An event for the game while it is on screen. */
  readonly toGame: (event: InputEvent) => void;
}

/** The hub's input routing (hub.md §9.2), shared by the display and the shell harness. */
export interface HubInputRouter {
  route(event: InputEvent): void;
  /** Hands the UI the pointer move held back since the last frame (call before painting). */
  flushMove(): void;
  /**
   * Hands the game the keys kept for it while it launched, once it has focus; drops them when the
   * launch came to nothing. Call after the slot owners heard where their slots are (the game's
   * session starts there), and it also runs before every routed event.
   */
  settle(): void;
}

/**
 * Routes input like the hub: Ctrl+C to the shell; hub-global keys (F1, F2, F3, Ctrl+K) through
 * `routeHubInput`; then the game while it has focus, else the UI. Mouse rules on top:
 * - Pointer capture: a press's drags and release go where the press went.
 * - The press that launched a game (the second press of a double click on the picker) never
 *   reaches it: a press on the game within MULTI_CLICK_MS of a UI press in the same place (the cell
 *   or one next to it, for a hand that slips) is dropped with its release. A press somewhere else is
 *   a new click and goes through (the Pause chip, then a row of the pause menu).
 * - UI drawn over the game slot (a toast) takes presses, the wheel and pointer motion on it; the
 *   game only gets the cells where its own slot is the top element. Leaving that UI tells it too.
 * - Pointer moves for the UI are coalesced: only the last one before a frame is dispatched.
 * - The game gets clicks like the UI does: a terminal reports presses and releases only, so a
 *   press and its release on the same cell, both sent to the game, are followed by a 'click' (what
 *   a pause-menu row picks on; the engine's own router does the same for `InputReceiver`s).
 * - Launching (`GameFocus.launching`): from the launch until the game draws (it loads, the launch
 *   wipe runs) the play screen is up but no game takes keys yet. A key typed then is the game's: it
 *   is kept and replayed in order once the game has focus, never given to the shell, where a digit
 *   would switch sections and leave the new game paused behind one (Tic-Tac-Toe is played with
 *   digits). Hub-global keys and Ctrl+C work as always. The release or repeat of a key that went down
 *   before the launch (the Enter that launched it) is dropped, and so is any key older than
 *   LAUNCH_KEY_HOLD_MS when the game appears.
 */
export function createHubInputRouter(o: HubInputRouterOptions): HubInputRouter {
  const hubChain = compileChain([HUB_GLOBAL_KEYMAP]);
  const ui = o.ui;
  let capture: 'game' | 'ui' | undefined;
  /** When and where the UI last took a mouse press (clock ms, root cell). */
  let uiPressAt = Number.NEGATIVE_INFINITY;
  let uiPressX = -1;
  let uiPressY = -1;
  const uiPressed = (event: { readonly x: number; readonly y: number }, now: number): void => {
    uiPressAt = now;
    uiPressX = event.x;
    uiPressY = event.y;
  };
  /** A press that was kept from the game: its drags and release are dropped too. */
  let swallowing = false;
  /** The last pointer move for the UI, not dispatched yet. */
  let pendingMove: InputEvent | undefined;
  /** The pointer is over UI drawn on the game slot (its leaving must reach the UI). */
  let overGameUi = false;
  /** Clicks for the game, from the presses and releases it was sent. */
  const gameClicks = createClickSynthesizer();
  const toGame = (event: InputEvent): void => {
    o.toGame(event);
    if (event.type !== 'mouse') return;
    const click = gameClicks.feed(event);
    if (click !== undefined) o.toGame(click);
  };

  /** Keys (and pastes) typed while a game launches, kept for it. */
  let held: { readonly event: InputEvent; readonly at: number }[] = [];
  /** Keys whose press is in `held` (their repeats and releases follow them). */
  const heldDown = new Set<string>();
  const dropHeld = (): void => {
    held = [];
    heldDown.clear();
  };
  const hold = (event: InputEvent): void => {
    if (event.type === 'key') {
      if (event.action === 'press') heldDown.add(event.code);
      // The repeat or release of a key that went down before the launch belongs to the UI's press.
      else if (!heldDown.has(event.code)) return;
    }
    if (held.length < LAUNCH_KEY_HOLD_MAX) held.push({ event, at: o.clock() });
  };
  const settle = (): void => {
    if (held.length === 0) return;
    const g = o.game();
    if (g.onScreen && g.hasFocus && !o.overlayOpen()) {
      const now = o.clock();
      const keep = held.filter((h) => now - h.at <= LAUNCH_KEY_HOLD_MS);
      dropHeld();
      for (const h of keep) toGame(h.event);
    } else if (g.launching !== true) dropHeld();
  };

  const flushMove = (): void => {
    const m = pendingMove;
    if (m === undefined) return;
    pendingMove = undefined;
    ui.dispatch(m);
  };
  const toUi = (event: InputEvent): void => {
    if (event.type === 'mouse' && event.action === 'move') {
      pendingMove = event;
      return;
    }
    flushMove();
    ui.dispatch(event);
  };

  function route(event: InputEvent): void {
    // Keys kept for a launching game go first (or are dropped): the order typed is the order played.
    settle();
    const g = o.game();
    const overlay = o.overlayOpen();
    // Ctrl+C is the shell's (it asks before quitting the hub, and a second one confirms).
    if (isCtrlC(event)) {
      toUi(event);
      return;
    }
    const hubAction = event.type === 'key' ? resolveKey(hubChain, event)[0]?.action : undefined;
    if (event.type === 'mouse' && swallowing) {
      if (event.action === 'up') swallowing = false;
      return;
    }
    // A view the pointer turns goes on turning over the list beside it: the game hears motion everywhere.
    const looks = event.type === 'mouse' && event.action === 'move' && g.look === true && g.onScreen && g.hasFocus && !overlay;
    const to = routeHubInput(event, hubAction, { gameOnScreen: g.onScreen, gameHasFocus: g.hasFocus, overlayOpen: overlay, ...(g.rect !== undefined ? { gameRect: g.rect } : {}), ...(capture !== undefined ? { pointerCapture: capture } : {}) });
    if (event.type === 'mouse') {
      const now = o.clock();
      if (event.action === 'down' && to.to === 'game' && capture === undefined && now - uiPressAt < MULTI_CLICK_MS && Math.abs(event.x - uiPressX) <= 1 && Math.abs(event.y - uiPressY) <= 1) {
        swallowing = true;
        return;
      }
      if (to.to === 'game' && capture === undefined && (event.action === 'down' || event.action === 'wheel' || event.action === 'move')) {
        if (ui.hitTest(event.x, event.y)?.slot !== SLOT_GAME) {
          if (event.action === 'down') {
            capture = 'ui';
            uiPressed(event, now);
          }
          if (event.action === 'move') overGameUi = true;
          toUi(event);
          if (looks) toGame(event);
          return;
        }
        // Back over the game from UI drawn on it: the UI hears the pointer leave.
        if (event.action === 'move' && overGameUi) {
          overGameUi = false;
          toUi(event);
        }
      }
      if (event.action === 'down') {
        capture = to.to === 'game' ? 'game' : 'ui';
        if (to.to !== 'game') uiPressed(event, now);
      }
      if (event.action === 'up') capture = undefined;
    }
    switch (to.to) {
      case 'hub':
        flushMove();
        ui.fire(to.action);
        return;
      case 'game':
        if (g.onScreen) toGame(event);
        else toUi(event);
        return;
      case 'ui':
        // The game that is being launched owns the keys already; an open dialog still takes them.
        if ((event.type === 'key' || event.type === 'paste') && g.launching === true && !g.hasFocus && !overlay) hold(event);
        else toUi(event);
        if (looks) toGame(event);
        return;
      case 'all':
        return;
    }
  }

  return { route, flushMove, settle };
}
