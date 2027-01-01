/**
 * The game host: runs one GameModule in a viewport (synthesis §3.7, engine.md §3).
 *
 * It owns the match (state, frame counter, bot RNGs), a fixed-step loop at `meta.simHz`, the pause
 * menu, the "make it bigger" card and the event drain; everything outside comes in through abstract
 * seams (GameDisplay, InputSource, ActionTracker, AudioPort, Clock), so the same session runs under
 * `sudocade play`, inside the hub beside the sessions sidebar, and in headless tests with fakes.
 *
 * One frame, in order (engine.md §3):
 * 1. Before each step: tick Tier B hold inference (synthesized releases reach the game like real
 *    ones), `sample()` the local seat, `tracker.endStep()`, then step the match (queued inputs, the
 *    sample and the bots) and drain its events: cues and music to audio (muted in attract mode),
 *    everything to `onEvent`, results to `onResult` with their base XP.
 * 2. When a render is due and the presenter has no fence out: draw the game into
 *    `display.surface().view(viewport)` (or the too-small card), the pause overlay on top, then
 *    `display.present()` and feed the frame's numbers to the quality ladder.
 *
 * Pausing (menu, focus loss, hidden window, too small, the embedder) releases every held key, drops
 * queued inputs and stops the loop; nothing pressed while paused reaches the game.
 */

import type {
  ActionId,
  ActionTracker,
  AudioPort,
  Clock,
  DrawCtx,
  FenceAck,
  FixedStepConfig,
  FrameSample,
  FrameStats,
  GameEvent,
  GameModule,
  GameOpts,
  GameResultEvent,
  HeldKeysTracker,
  InputCaps,
  InputCtx,
  InputEvent,
  JsonValue,
  Keymap,
  LoopStats,
  MouseInputEvent,
  OwnTalkView,
  PauseReason,
  QualityLadder,
  QualityStep,
  Rect,
  RenderCtx,
  Size,
  Surface,
  TalkCue,
  TalkView,
  ThemeTokens,
} from '../contracts/index.js';
import { rect, rectIntersect, silentAudio } from '../contracts/index.js';
import { createFixedStepLoop } from '../loop/index.js';
import { drawTooSmallCard } from './cards.js';
import type { GameDisplay, InputSource } from './display.js';
import { baseXpFor, forwardToAudio } from './events.js';
import { ACTION_CHAT, ACTION_PAUSE, ACTION_QUIT, GAME_HOST_KEYMAP, gameHostActionFor, hostActionFor } from './host-keymap.js';
import { quickSay } from '../util/quick-says.js';
import { createMatch, restartSeed, type Match, type MatchRestore } from './match.js';
import type { MatchOptions } from './match.js';
import { defaultPauseOverlay, type PauseCommand, type PauseOverlay, type PauseOverlayCtx } from './overlay.js';

/** Render rate when neither the options nor a ladder name one (synthesis §3.8: 30 fps default). */
export const DEFAULT_RENDER_FPS = 30;

/** How long a finished match keeps running before the session ends, when `endOnResult` is set. */
export const DEFAULT_RESULT_DELAY_MS = 1500;

/**
 * With `quitKey: 'menu'`, presses of the game's quit key this soon after the one before it (the press
 * that opened the menu, or a key held down: legacy terminals send auto-repeat as presses) are
 * swallowed instead of picking the menu's Quit row. A deliberate second press after a pause quits.
 */
export const QUIT_KEY_GUARD_MS = 500;

/** Between two frames of a pause menu that is still moving. */
const OVERLAY_FRAME_MS = 33;

/** Callbacks for what happens inside a session. All optional; errors thrown here end the session. */
export interface GameSessionHooks {
  /** Every event a step drained (cues and music included, after they went to audio), with its frame. */
  onEvent?(event: GameEvent, frame: number): void;
  /** A match result, with the base XP progression should turn into real XP (events.ts `baseXpFor`). */
  onResult?(result: GameResultEvent, baseXp: number, frame: number): void;
  /** The pause state changed (any reason, or the menu opened or closed). */
  onPauseChange?(pausedBy: ReadonlySet<PauseReason>, menuOpen: boolean): void;
  /** The quality ladder moved; fps is already applied, the embedder applies pixel mode and colour depth. */
  onQuality?(rung: QualityStep, why?: string): void;
  /** The match restarted with `seed`. */
  onRestart?(seed: number): void;
}

/** Everything a game session needs from the engine around it. */
export interface GameSessionOptions<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  readonly opts: GameOpts;
  readonly clock: Clock;
  readonly display: GameDisplay;
  /** Key, mouse, focus and visibility events (TerminalSession satisfies this). */
  readonly input: InputSource;
  /**
   * The game's ActionTracker over its keymap chain (`createActionTracker([game.keymap], held)`). The
   * host keymap is not part of it: the host resolves its own keys first.
   */
  readonly tracker: ActionTracker;
  /** The held-key tracker behind `tracker`, ticked before every step so inferred holds time out (Tier B). */
  readonly heldKeys?: HeldKeysTracker;
  readonly inputCaps: InputCaps;
  /** Where the game draws, in the display surface's coordinates (beside the sidebar, or everything). */
  readonly viewport: Rect;
  readonly theme: ThemeTokens;
  readonly reducedMotion?: boolean;
  /** Where cues and music go (default `silentAudio()`); always silent in attract mode. */
  readonly audio?: AudioPort;
  /** The local seat (default: the first 'local' seat, else 0 for rendering with no input). */
  readonly localPlayer?: number;
  /** Pause and quit bindings (default GAME_HOST_KEYMAP, with user remaps applied by the caller). */
  readonly hostKeymap?: Keymap;
  /**
   * What the game's own quit key does (the host action 'game.quit' bound in the game's keymap, `q`):
   * 'end' (default, `sudocade play`) ends the session at once; 'menu' (the hub) opens the pause menu
   * instead, so one stray key never throws a run away, and inside the menu the key is the menu's own
   * (the hub's Exit game row). The host keymap's quit (Ctrl+C) always ends. Renderers see
   * it as `RenderCtx.quitKey`.
   */
  readonly quitKey?: 'end' | 'menu';
  /** The pause menu (default `defaultPauseOverlay()`). */
  readonly overlay?: PauseOverlay;
  /** Asked when a key would open the pause menu: true means the key was taken and no menu opens. */
  readonly onMenuKey?: () => boolean;
  /** Adapts the render rate (and, through `onQuality`, pixel mode and colour depth) to the terminal. */
  readonly ladder?: QualityLadder;
  /** Loop settings; `simHz` always comes from `meta.simHz`. */
  readonly loop?: Partial<Omit<FixedStepConfig, 'simHz'>>;
  /** Open the pause menu when focus is lost (default: real-time games yes, turn-based no). */
  readonly menuOnBlur?: boolean;
  /**
   * Losing the focus only lets go of the held keys; the game goes on (a match with a friend, in a
   * window beside another one). Default: the focus pauses the game.
   */
  readonly playUnfocused?: boolean;
  /** End the session `resultDelayMs` after a result event (default false: the game shows its own end). */
  readonly endOnResult?: boolean;
  readonly resultDelayMs?: number;
  /**
   * Continue from a save instead of `init`. A real-time game (`menuOnBlur`) continued from a save
   * starts in the pause menu, so the player resumes it with a key instead of landing mid-flight; games
   * restore unpaused and leave that pause to the host.
   */
  readonly restore?: MatchRestore;
  /**
   * Builds each match, the first and every restart (default `createMatch`). A LAN host passes a
   * factory around `createRollbackMatch` (engine/rollback): its match runs one rollback tick per
   * step and returns the events that are due, so the loop, input, audio and rendering here do not
   * change. See engine/rollback/index.ts "How a game opts in".
   *
   * The factory is called again on every restart (the pause menu's Restart, `restart()`), and the
   * session does not close the match it replaces: a networked match's links and match id live on, so
   * the factory decides what a restart means. A LAN host must have both computers agree on the new
   * seed first, and close the previous match itself; a restart made on one side alone would leave
   * both waiting for inputs that never come (the lobby owns the rematch handshake).
   */
  readonly createMatch?: (options: MatchOptions<S, I>) => Match<S, I> & Partial<NetMatchHooks>;
  /** Seed for each restart (default `restartSeed`). */
  readonly nextSeed?: (seed: number, restarts: number) => number;
  /**
   * The opts of the match a restart starts, from the default ones: the previous opts with the
   * current viewport and `best` raised to the local seat's best score this session (from its
   * 'score' and 'result' events). A host with its own records (a profile) can adjust them here.
   */
  readonly optsForRestart?: (opts: GameOpts) => GameOpts;
  /** What the opponent says (engine/app/talk.ts). Left out: nobody talks. */
  readonly talk?: SessionTalk;
  /** The card that picks what the player says. Without one there is no quick chat. */
  readonly chat?: ChatCard;
  readonly hooks?: GameSessionHooks;
}

/**
 * The opponent's voice, as the session uses it: it is asked while a frame is drawn, and says when it
 * needs the next one. It only ever causes frames, never steps, so talk cannot change a match.
 */
export interface SessionTalk {
  /** The seat that talks. */
  readonly seat: number;
  view(cue: TalkCue | undefined, now: number, reducedMotion: boolean): TalkView | undefined;
  /** When what it says looks different next, or undefined while nothing moves. */
  nextAt(now: number): number | undefined;
  /** A new match begins. */
  restart(): void;
  /** The player's side of the table, and their voice. Left out: the opponent talks alone. */
  readonly own?: SessionOwnTalk;
}

/** The player's own duck at the table, and what they say with the quick chat. */
export interface SessionOwnTalk {
  readonly seat: number;
  /** What the picture shows as the key of the quick chat. */
  readonly key?: string;
  /** `cue` is the opponent's: a moment is told once, and each side feels its own way about it. */
  view(cue: TalkCue | undefined, now: number, reducedMotion: boolean): TalkView;
  /** Says a `QUICK_SAYS` entry. False: not said (too much was, in a short time). */
  say(id: number, now: number): boolean;
}

/** The quick chat's card (engine/app/quick-chat.ts), as the session uses it. */
export interface ChatCard {
  /** Draws the card over the running game, near `spot` (where the player's picture is). */
  draw(view: Surface, ctx: DrawCtx, spot: Rect, opens?: 'up' | 'down'): void;
  /** Whether the card has room in this view. Where it has none, there is no quick chat. */
  fits(view: Pick<Surface, 'width' | 'height' | 'caps'>): boolean;
  /** One key or mouse event: the number of what was picked, 'close', or undefined (nothing decided). */
  input(event: InputEvent): number | 'close' | undefined;
  onOpen?(): void;
}

/** Why a session ended. */
export type GameSessionEndReason = 'result' | 'quit' | 'stopped' | 'error';

/** How a session ended. */
export interface GameSessionEnd {
  readonly reason: GameSessionEndReason;
  /** The last result the match produced, if any (also on quit after a result). */
  readonly result?: GameResultEvent;
  /** Steps the match had completed. */
  readonly frame: number;
  /** What was thrown, for reason 'error'. */
  readonly error?: unknown;
}

/** A running game. */
export interface GameSession<S = unknown> {
  /** Resolves once when the session ends, for any reason. Never rejects. */
  readonly done: Promise<GameSessionEnd>;
  readonly ended: boolean;
  /** The live state, for thumbnails and debugging. Read only. */
  readonly state: S;
  /** Steps completed in the current match. */
  readonly frame: number;
  /** Seed of the current match. */
  readonly seed: number;
  readonly viewport: Rect;
  readonly menuOpen: boolean;
  readonly pausedBy: ReadonlySet<PauseReason>;
  readonly loopStats: LoopStats;
  /** The ladder's current rung, when there is a ladder. */
  readonly quality: QualityStep | undefined;
  /** Moves the game to a new viewport (sidebar toggled, window resized) and repaints. */
  setViewport(viewport: Rect): void;
  /** Switches theme tokens and repaints. */
  setTheme(theme: ThemeTokens): void;
  setReducedMotion(reducedMotion: boolean): void;
  /** Adds a pause reason (default 'host', e.g. a session jump uses 'session-jump'). */
  pause(reason?: PauseReason): void;
  resume(reason?: PauseReason): void;
  openMenu(): void;
  closeMenu(): void;
  /** What Esc does in the open menu: back from one of its pages, or out of the menu. */
  menuBack(): void;
  /**
   * Starts a fresh match (default seed: `nextSeed`; default opts: see `optsForRestart`, which
   * `opts` replaces when given).
   */
  restart(seed?: number, opts?: GameOpts): void;
  /** What the game shows changed from outside (a friend's move): an idle loop steps and draws again. */
  wake(): void;
  /** Ends the session as the player's choice. */
  quit(): void;
  /** Ends the session from outside (hub shutting down, another game launched). */
  stop(): void;
  /** A fence ack matched by the presenter (see `connectFenceAcks`). */
  fenceAck(ack: FenceAck): void;
  /** A Continue-shelf save of the current match, or null when the game cannot be suspended now. */
  serialize(): JsonValue | null;
}

/** Somebody at the table who says nothing. */
const hushed = <T extends TalkView>(view: T): T => {
  const { emote: _, ...rest } = view;
  return { ...rest, text: '', shown: 0, thinking: false } as T;
};

const within = (r: Rect, x: number, y: number): boolean => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;

const NO_ACTIONS: readonly ActionId[] = Object.freeze([]);

/**
 * What a networked match (engine/rollback `createRollbackMatch`, matched structurally: this layer
 * cannot import that one) adds to `Match`. When a match has `poll`, the session keeps its peers
 * connected on its own: it calls `poll()` at the tick rate while the loop is paused (menu, focus,
 * too small, the embedder) and never lets the loop sleep on `game.idle()`, because a silent session
 * is dropped by its peers after `disconnectAfterMs`. `close()` runs when the session ends, so the
 * peers hear a goodbye instead of waiting for the silence timeout.
 */
export interface NetMatchHooks {
  poll(): void;
  close(): void;
}

/** The local seat: the first 'local' seat, else 0. */
function defaultLocalPlayer(opts: GameOpts): number {
  const i = opts.seats.findIndex((s) => s.kind === 'local');
  return i < 0 ? 0 : i;
}

/** Starts a game session. The loop starts at once; the first frame is drawn on the next turn. */
export function startGameSession<S, I>(options: GameSessionOptions<S, I>): GameSession<S> {
  const { game, clock, display, tracker } = options;
  // The opts of the current match: a restart carries the viewport and the session's best forward.
  let opts: GameOpts = options.opts;
  const meta = game.meta;
  const audio = options.audio ?? silentAudio();
  const muted = opts.mode === 'attract';
  const hostKeymap = options.hostKeymap ?? GAME_HOST_KEYMAP;
  const quitKey = options.quitKey ?? 'end';
  /** Clock time of the last press of the game's quit key that opened or hit the menu (quitKey 'menu'). */
  let quitKeyAt = Number.NEGATIVE_INFINITY;
  const overlay = options.overlay ?? defaultPauseOverlay();
  /** Interruptions so far (`InputCtx.pauses`): each new pause reason counts once. */
  let pauseCount = 0;
  const ladder = options.ladder;
  const localPlayer = options.localPlayer ?? defaultLocalPlayer(opts);
  const hasLocalSeat = opts.seats[localPlayer]?.kind === 'local';
  const menuOnBlur = options.menuOnBlur ?? meta.pacing === 'realtime';
  /** The game went too small mid-play: open the menu when it fits again (see pauseTooSmall). */
  let resumeIntoMenu = false;
  const resultDelayMs = options.resultDelayMs ?? DEFAULT_RESULT_DELAY_MS;
  const nextSeed = options.nextSeed ?? restartSeed;
  const hooks = options.hooks ?? {};

  let seed = options.seed;
  let restarts = 0;
  const newMatch = options.createMatch ?? createMatch;
  let match: Match<S, I> & Partial<NetMatchHooks> = newMatch({ game, seed, opts, ...(options.restore !== undefined ? { restore: options.restore } : {}) });
  let viewport = options.viewport;
  let viewSize: Size = clippedSize();
  let notifiedSize: Size = opts.viewport;
  let menuOpen = false;
  let ended = false;
  let lastResult: GameResultEvent | undefined;
  /** The local seat's best score this session, carried into the next match as `best`. */
  let sessionBest: number | undefined;
  let cancelResultTimer: (() => void) | undefined;
  let musicPlaying = false;
  let renderOwed = false;
  let pendingFenceLatency: number | undefined;
  /** A frame was held back, and the terminal has answered nothing since. */
  let waiting = false;
  let lastPauseKey = '';
  let unsubscribe: () => void = () => {};
  /** The pending keep-alive poll of a networked match while paused (see `armKeepAlive`). */
  let cancelKeepAlive: (() => void) | undefined;
  /** The pending redraw of a pause menu that is still moving. */
  let cancelOverlayFrame: (() => void) | undefined;
  /** The pending frame of a line that is being said (see `armTalkFrame`). */
  let cancelTalkFrame: (() => void) | undefined;
  /**
   * The quick chat's card is open: the game hears no keys. Against a bot it stands still meanwhile, for
   * whoever picks a line in a fight cannot also defend; a match with a friend goes on.
   */
  let chatOpen = false;
  /** Where the game drew the player's picture: there is a quick chat only where there is one. */
  let chatSpot: Rect | undefined;
  /** Whether the left button went down on that picture; undefined when no press is known. */
  let chatPress: boolean | undefined;
  let chatOpens: 'up' | 'down' | undefined;
  const placed = (r: Rect, opens?: 'up' | 'down'): void => {
    chatSpot = r;
    chatOpens = opens;
  };

  const renderCtx: { -readonly [K in keyof RenderCtx]: RenderCtx[K] } = {
    alpha: 0,
    frame: -1,
    player: localPlayer,
    mode: opts.mode,
    seats: opts.seats,
    timeMs: clock.now(),
    theme: options.theme,
    reducedMotion: options.reducedMotion ?? false,
    quitKey,
    menuOpen: false,
  };

  let resolveDone: (end: GameSessionEnd) => void = () => {};
  const done = new Promise<GameSessionEnd>((resolve) => {
    resolveDone = resolve;
  });

  const loop = createFixedStepLoop(
    clock,
    { ...options.loop, simHz: meta.simHz, renderFps: options.loop?.renderFps ?? ladder?.current.fps ?? DEFAULT_RENDER_FPS },
    {
      step: () => guard(runStep),
      render: (alpha, _frame, now) => guard(() => draw(alpha, now)),
      ready: () => {
        if (!display.backpressure) return true;
        heldBack(0);
        return false;
      },
      // A networked match never sleeps: its ticks are what keeps the peers connected (NetMatchHooks).
      idle: () => !ended && match.queued === 0 && match.poll === undefined && game.idle?.(match.state) === true,
      pending: () => match.queued > 0,
    },
  );

  // ─── Helpers ──────────────────────────────────────────────────────────────────────────────────

  function clippedSize(): Size {
    const s = display.surface();
    const r = rectIntersect(viewport, rect(0, 0, s.width, s.height));
    return { width: r.width, height: r.height };
  }

  function tooSmall(size: Size): boolean {
    return size.width < meta.minCols || size.height < meta.minRows;
  }

  function drawCtx(now: number): DrawCtx {
    return { timeMs: now, theme: renderCtx.theme, reducedMotion: renderCtx.reducedMotion };
  }

  function guard(fn: () => void): void {
    if (ended) return;
    try {
      fn();
    } catch (error) {
      end('error', error);
    }
  }

  function notifyPause(): void {
    const key = `${[...loop.pausedBy].sort().join(',')}|${menuOpen}`;
    if (key === lastPauseKey) return;
    lastPauseKey = key;
    audio.pause(loop.pausedBy.size > 0);
    hooks.onPauseChange?.(loop.pausedBy, menuOpen);
  }

  /** Releases everything the game might think is held and drops stale queued inputs. */
  function releaseInputs(): void {
    tracker.releaseAll(clock.now());
    // The releases are not for the game: it is paused, and `released()` latched now would fire on the
    // first step after resuming, long after the fact.
    tracker.endStep();
    match.clearQueue();
  }

  function addPause(reason: PauseReason): void {
    const was = loop.pausedBy.has(reason);
    loop.pause(reason);
    if (!was) {
      pauseCount++;
      releaseInputs();
    }
    armKeepAlive();
    notifyPause();
  }

  function removePause(reason: PauseReason): void {
    loop.resume(reason);
    if (loop.pausedBy.size === 0) stopKeepAlive();
    notifyPause();
  }

  /** While paused, a networked match is polled at the tick rate (NetMatchHooks). */
  function armKeepAlive(): void {
    if (cancelKeepAlive !== undefined || ended || loop.pausedBy.size === 0 || match.poll === undefined) return;
    cancelKeepAlive = clock.at(clock.now() + 1000 / meta.simHz, () => {
      cancelKeepAlive = undefined;
      guard(() => {
        if (loop.pausedBy.size === 0) return;
        match.poll?.();
        armKeepAlive();
      });
    });
  }

  /** The loop stands while the menu is open: a row that glides asks for its frames here. */
  function armOverlayFrame(): void {
    if (cancelOverlayFrame !== undefined) return;
    cancelOverlayFrame = clock.at(clock.now() + OVERLAY_FRAME_MS, () => {
      cancelOverlayFrame = undefined;
      if (!ended && menuOpen) loop.requestRender();
    });
  }

  /** A turn-based game sleeps while a line is typed or a number climbs: those frames are asked for here. */
  function armTalkFrame(now: number): void {
    cancelTalkFrame?.();
    cancelTalkFrame = undefined;
    const at = options.talk?.nextAt(now);
    if (at === undefined) return;
    cancelTalkFrame = clock.at(at, () => {
      cancelTalkFrame = undefined;
      if (!ended && loop.pausedBy.size === 0) loop.requestRender();
    });
  }

  /** The two sides of the table in this frame. Under the pause menu both keep their places and hold their tongues. */
  function tableView(now: number, view: Surface): { readonly talk?: TalkView; readonly me?: OwnTalkView } {
    const table = options.talk;
    if (table === undefined) return {};
    if (menuOpen) {
      const { talk, me } = renderCtx;
      return { ...(talk !== undefined ? { talk: hushed(talk) } : {}), ...(me !== undefined ? { me: hushed(me) } : {}) };
    }
    const cue = game.talk?.(match.state, table.seat);
    const talk = table.view(cue, now, renderCtx.reducedMotion);
    if (talk === undefined) return {};
    const own = table.own?.view(cue, now, renderCtx.reducedMotion);
    if (own === undefined) return { talk };
    // Without the key the picture has no `placed` either: no key and no click opens a card that has no room.
    const key = muted || options.chat?.fits(view) !== true ? undefined : table.own?.key;
    return { talk, me: { ...own, ...(key !== undefined ? { key, placed } : {}) } };
  }

  function stopKeepAlive(): void {
    cancelKeepAlive?.();
    cancelKeepAlive = undefined;
  }

  function inputCtx(now: number, actions: readonly ActionId[]): InputCtx {
    return {
      isHeld: (a) => tracker.isHeld(a),
      pressed: (a) => tracker.pressed(a),
      released: (a) => tracker.released(a),
      player: localPlayer,
      frame: match.frame - 1,
      now,
      view: viewSize,
      actions,
      held: tracker.held,
      pointer: tracker.pointer,
      caps: options.inputCaps,
      pauses: pauseCount,
    };
  }

  /** Mouse events arrive in root cells; the game sees its view's cells (and pixels when known). */
  function toViewCoordinates(event: MouseInputEvent): MouseInputEvent {
    const origin = display.surface().view(viewport).origin;
    if (origin.x === 0 && origin.y === 0) return event;
    const { px, py, ...rest } = event;
    const moved: MouseInputEvent = { ...rest, x: event.x - origin.x, y: event.y - origin.y };
    const cell = options.inputCaps.cellPx;
    if (px === undefined || py === undefined || cell === undefined) return moved;
    return { ...moved, px: px - origin.x * cell.width, py: py - origin.y * cell.height };
  }

  /** Feeds the game's tracker and `input()`; queues the result for the local seat. */
  function deliver(event: InputEvent, now: number): void {
    const actions = tracker.feed(event);
    if (event.type !== 'key' && event.type !== 'mouse' && event.type !== 'paste') return;
    const input = game.input(event, inputCtx(now, actions));
    if (input !== null && hasLocalSeat) match.queue(localPlayer, input);
  }

  /**
   * A frame that had to wait for the terminal. Once is no sign that the terminal is slow: the hub's own
   * frames share the line (a page opening, a toast), and a game frame due just behind one finds it busy
   * for a moment. Still no answer when the next frame is due is.
   */
  function heldBack(encodeMs: number): void {
    renderOwed = true;
    if (waiting) observe({ bytes: 0, encodeMs, skipped: true });
    waiting = true;
  }

  function observe(sample: Omit<FrameSample, 'fenceLatencyMs'>): void {
    if (ladder === undefined) return;
    const full: FrameSample = pendingFenceLatency === undefined ? sample : { ...sample, fenceLatencyMs: pendingFenceLatency };
    pendingFenceLatency = undefined;
    const rung = ladder.observe(full, clock.now());
    if (rung === undefined) return;
    loop.setRenderFps(rung.fps);
    hooks.onQuality?.(rung, ladder.why);
  }

  /** Records the view size and tells the tracker (for `pointer.inside`) when it changed. */
  function setViewSize(size: Size): void {
    if (size.width === viewSize.width && size.height === viewSize.height) return;
    viewSize = size;
    tracker.setView(size);
  }

  /**
   * Pauses for 'too-small'. A real-time game that was already under way (menuOnBlur) comes back in
   * its pause menu rather than at full speed the instant the window is big enough again.
   */
  function pauseTooSmall(): void {
    if (loop.pausedBy.has('too-small')) return;
    if (menuOnBlur && match.frame > 0) resumeIntoMenu = true;
    addPause('too-small');
  }

  function checkSize(): void {
    setViewSize(clippedSize());
    if (tooSmall(viewSize)) {
      pauseTooSmall();
      return;
    }
    if (loop.pausedBy.has('too-small')) {
      // The menu first, so the game is never unpaused in between.
      if (resumeIntoMenu) openMenu();
      resumeIntoMenu = false;
      removePause('too-small');
    }
    if (opts.mode !== 'lan' && game.onViewport !== undefined && (viewSize.width !== notifiedSize.width || viewSize.height !== notifiedSize.height)) {
      notifiedSize = viewSize;
      game.onViewport(match.state, viewSize);
    }
  }

  // ─── Loop hooks ───────────────────────────────────────────────────────────────────────────────

  /**
   * The game waits for the player to pick a line (see `chatOpen`). Never in a match with a friend: the
   * hub runs those as a game of its own, without `poll`, so the mode says it.
   */
  const holding = (): boolean => chatOpen && match.poll === undefined && opts.mode !== 'lan';

  function runStep(): void {
    if (holding()) return;
    const now = clock.now();
    if (options.heldKeys !== undefined) for (const release of options.heldKeys.tick(now)) deliver(release, now);
    const sampled = game.sample?.(inputCtx(now, NO_ACTIONS)) ?? null;
    tracker.endStep();
    const events = match.step(hasLocalSeat ? { sampled: { player: localPlayer, input: sampled } } : undefined);
    const frame = match.frame - 1;
    for (const event of events) {
      if (ended) return;
      dispatch(event, frame);
    }
  }

  function dispatch(event: GameEvent, frame: number): void {
    if (!muted) {
      const track = forwardToAudio(audio, event, game.events?.cueFallbacks);
      if (track !== undefined) musicPlaying = track !== null;
    }
    hooks.onEvent?.(event, frame);
    if (event.type === 'score' && event.player === localPlayer) noteScore(event.score);
    if (event.type !== 'result') return;
    lastResult = event;
    const final = event.scores?.[localPlayer];
    if (final !== undefined) noteScore(final);
    hooks.onResult?.(event, baseXpFor(game, event, localPlayer), frame);
    if (options.endOnResult === true && cancelResultTimer === undefined) {
      cancelResultTimer = clock.at(clock.now() + resultDelayMs, () => guard(() => end('result')));
    }
  }

  function draw(alpha: number, now: number): void {
    const view: Surface = display.surface().view(viewport);
    setViewSize({ width: view.width, height: view.height });
    renderCtx.timeMs = now;
    if (tooSmall(viewSize)) {
      pauseTooSmall();
      drawTooSmallCard(view, { width: meta.minCols, height: meta.minRows }, drawCtx(now));
    } else {
      // (Held, the picture is the last step's: the loop's fraction goes round and round.)
      renderCtx.alpha = holding() ? 1 : alpha;
      renderCtx.frame = match.frame - 1;
      renderCtx.menuOpen = menuOpen;
      const { talk, me } = tableView(now, view);
      if (talk !== undefined) renderCtx.talk = talk;
      else delete renderCtx.talk;
      if (me !== undefined) renderCtx.me = me;
      else delete renderCtx.me;
      if (me?.key === undefined) {
        chatSpot = undefined;
        chatOpen = false;
      }
      // The game says anew where the picture is, and may have a moment without one. (Words in its
      // place say nothing: the player can say more meanwhile, and an open card stays where it is.)
      if (me?.text === '' && !chatOpen) chatSpot = undefined;
      game.render(match.state, view, renderCtx);
      if (talk !== undefined && loop.pausedBy.size === 0) armTalkFrame(now);
      // (An open card nobody sees would hold the game for nothing.)
      if (chatOpen && chatSpot === undefined) chatOpen = false;
      if (chatOpen) options.chat?.draw(view, drawCtx(now), chatSpot!, chatOpens);
      if (meta.scenic === true) display.drawn?.(viewport);
      if (menuOpen) {
        const ctx: PauseOverlayCtx = { ...drawCtx(now), meta };
        overlay.draw(view, ctx);
        // The active control scheme shows under the menu, in `sudocade play` and in the hub alike.
        drawControlsHelp(view, game.controlsHelp?.() ?? [], renderCtx.theme, overlay.boxRect?.());
        if (overlay.animating?.() === true) armOverlayFrame();
      }
    }
    const stats: FrameStats | undefined = display.present();
    if (stats === undefined) return;
    if (stats.skipped) {
      heldBack(stats.encodeMs);
      return;
    }
    waiting = false;
    // A frame held to its byte cap (rows left for the next one) needed more than the target: load
    // for the ladder. The presenter sends the rest itself when the terminal acknowledges the frame.
    const deferred = (stats.deferredRows ?? 0) > 0;
    observe({ bytes: stats.bytes, encodeMs: stats.encodeMs, skipped: false, ...(deferred ? { deferred: true } : {}) });
  }

  // ─── Input ────────────────────────────────────────────────────────────────────────────────────

  function onInput(event: InputEvent): void {
    const now = clock.now();
    switch (event.type) {
      case 'focus':
        audio.focus(event.focused);
        if (event.focused) {
          removePause('focus');
        } else if (options.playUnfocused === true) {
          releaseInputs();
        } else {
          addPause('focus');
          if (menuOnBlur) openMenu();
        }
        return;
      case 'visibility':
        if (event.visible) removePause('hidden');
        else addPause('hidden');
        return;
      case 'resize':
        // The embedder resizes the root and calls setViewport; until then, repaint what we have.
        loop.requestRender();
        return;
    }
    const own = hostActionFor(hostKeymap, event);
    if (chatOpen && own !== ACTION_QUIT) {
      chatInput(event, own, now);
      return;
    }
    const hostAction = own ?? gameHostActionFor(tracker.chain, event);
    if (hostAction === ACTION_QUIT) {
      // The host's own quit (Ctrl+C), or the game's quit key where it means "leave now".
      if (own === ACTION_QUIT || quitKey === 'end') {
        quit();
        return;
      }
      // The game's quit key in the hub: the pause menu, never the end of the run (see `quitKey`).
      const last = quitKeyAt;
      quitKeyAt = now;
      if (!menuOpen) {
        if (options.onMenuKey?.() !== true) openMenu();
        return;
      }
      if (now - last < QUIT_KEY_GUARD_MS) return;
      // Inside the menu the key is the menu's own (its Quit row): handled below like any menu key.
    }
    if (menuOpen) {
      const cycle = game.controls?.actions.cycle;
      if (cycle !== undefined && game.controlsCycle !== undefined && event.type === 'key' && event.action === 'press' && gameActionFor(tracker.chain, event, cycle)) {
        // The menu lists the cycle key ("C switches controls"): it has to do that here too.
        game.controlsCycle();
      } else if (hostAction === ACTION_PAUSE) menuBack();
      else apply(overlay.input(event.type === 'mouse' ? toViewCoordinates(event) : event));
      loop.requestRender();
      return;
    }
    if (hostAction === ACTION_PAUSE) {
      if (options.onMenuKey?.() !== true) openMenu();
      return;
    }
    if (loop.pausedBy.size > 0) return;
    if (own === ACTION_CHAT && canChat()) {
      openChat();
      return;
    }
    if (event.type === 'mouse' && chatPointer(event)) return;
    deliver(event.type === 'mouse' ? toViewCoordinates(event) : event, now);
    loop.wake();
  }

  const canChat = (): boolean => chatSpot !== undefined && options.chat !== undefined && !muted;

  /**
   * A click on the player's picture opens the chat, and none of it is the game's: its press would
   * start the next match on a result card. A press that was the game's stays so to its click, even
   * when the picture has appeared under the pointer since. True when the event is spent here.
   */
  function chatPointer(event: MouseInputEvent): boolean {
    if (event.button !== 'left' || event.action === 'move' || event.action === 'wheel') return false;
    const at = toViewCoordinates(event);
    const over = canChat() && within(chatSpot!, at.x, at.y);
    if (event.action === 'down') chatPress = over;
    const mine = chatPress ?? over;
    if (event.action !== 'click') return mine;
    chatPress = undefined;
    if (mine && over) openChat();
    return mine;
  }

  function openChat(): void {
    chatOpen = true;
    // The keys go to the card from here on: what is held is let go of, as in a pause.
    releaseInputs();
    options.chat?.onOpen?.();
    audio.cue('ui.toggle');
    loop.requestRender();
  }

  function chatInput(event: InputEvent, own: ActionId | undefined, now: number): void {
    const picked = own === ACTION_PAUSE || own === ACTION_CHAT ? 'close' : options.chat?.input(event.type === 'mouse' ? toViewCoordinates(event) : event);
    if (picked !== undefined) chatOpen = false;
    if (typeof picked === 'number') {
      const said = options.talk?.own?.say(picked, now) === true;
      audio.cue(!said ? 'ui.error' : quickSay(picked)?.text === 'Quack!' ? 'duck.quack' : 'ui.confirm');
    } else if (picked === 'close') audio.cue('ui.back');
    loop.requestRender();
  }

  function gameActionFor(chain: readonly Keymap[], event: InputEvent, action: ActionId): boolean {
    const only = new Set([action]);
    return chain.some((keymap) => hostActionFor(keymap, event, only) === action);
  }

  function apply(command: PauseCommand | undefined): void {
    switch (command) {
      case 'resume':
        closeMenu();
        return;
      case 'restart':
        restart();
        return;
      case 'quit':
        quit();
        return;
      case undefined:
        return;
    }
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────────────────────────

  function openMenu(): void {
    if (ended || menuOpen) return;
    menuOpen = true;
    chatOpen = false;
    overlay.onOpen?.();
    addPause('menu');
    if (!muted) audio.cue('game.pause');
    loop.requestRender();
  }

  function closeMenu(): void {
    if (ended || !menuOpen) return;
    menuOpen = false;
    overlay.onClose?.();
    removePause('menu');
    if (!muted) audio.cue('game.resume');
    // Still paused for another reason (unfocused, too small): repaint without the menu anyway.
    loop.requestRender();
  }

  function menuBack(): void {
    if (ended || !menuOpen) return;
    if (overlay.back?.() !== true) closeMenu();
    loop.requestRender();
  }

  function noteScore(score: number): void {
    if (Number.isFinite(score) && (sessionBest === undefined || score > sessionBest)) sessionBest = score;
  }

  /** Default opts for a restart (see `GameSessionOptions.optsForRestart`). */
  function restartOpts(): GameOpts {
    const best = sessionBest === undefined ? opts.best : Math.max(opts.best ?? sessionBest, sessionBest);
    const next: GameOpts = { ...opts, viewport: { width: viewSize.width, height: viewSize.height }, ...(best !== undefined ? { best } : {}) };
    return options.optsForRestart?.(next) ?? next;
  }

  function restart(newSeed?: number, newOpts?: GameOpts): void {
    if (ended) return;
    restarts++;
    seed = newSeed ?? nextSeed(options.seed, restarts);
    cancelResultTimer?.();
    cancelResultTimer = undefined;
    lastResult = undefined;
    opts = newOpts ?? restartOpts();
    match = newMatch({ game, seed, opts });
    options.talk?.restart();
    chatOpen = false;
    chatSpot = undefined;
    renderCtx.seats = opts.seats;
    notifiedSize = opts.viewport;
    releaseInputs();
    if (menuOpen) {
      menuOpen = false;
      overlay.onClose?.();
      loop.resume('menu');
    }
    hooks.onRestart?.(seed);
    checkSize();
    notifyPause();
    loop.requestRender();
  }

  function end(reason: GameSessionEndReason, error?: unknown): void {
    if (ended) return;
    ended = true;
    loop.stop();
    unsubscribe();
    cancelResultTimer?.();
    cancelOverlayFrame?.();
    cancelTalkFrame?.();
    stopKeepAlive();
    try {
      // A networked match says goodbye, so its peers drop this seat now rather than after the timeout.
      match.close?.();
    } catch {
      // The end of a session always resolves.
    }
    if (menuOpen) {
      menuOpen = false;
      try {
        overlay.onClose?.();
      } catch {
        // The session is ending anyway; a failing overlay must not keep `done` from resolving.
      }
    }
    try {
      tracker.releaseAll(clock.now());
      if (musicPlaying && !muted) audio.music(null);
      audio.pause(false);
    } catch {
      // Same: the end of a session always resolves.
    }
    resolveDone({
      reason,
      frame: match.frame,
      ...(lastResult !== undefined ? { result: lastResult } : {}),
      ...(error !== undefined ? { error } : {}),
    });
  }

  function quit(): void {
    end('quit');
  }

  // ─── Start ────────────────────────────────────────────────────────────────────────────────────

  unsubscribe = options.input.onEvent((event) => {
    if (ended || event.type === 'reply') return;
    guard(() => onInput(event));
  });
  if (ended) unsubscribe();
  tracker.setView(viewSize);
  loop.start();
  guard(checkSize);
  if (options.restore !== undefined && menuOnBlur) guard(openMenu);
  if (loop.pausedBy.has('too-small')) loop.requestRender();

  return {
    done,
    get ended() {
      return ended;
    },
    get state() {
      return match.state;
    },
    get frame() {
      return match.frame;
    },
    get seed() {
      return seed;
    },
    get viewport() {
      return viewport;
    },
    get menuOpen() {
      return menuOpen;
    },
    get pausedBy() {
      return loop.pausedBy;
    },
    get loopStats() {
      return loop.stats;
    },
    get quality() {
      return ladder?.current;
    },
    setViewport(next) {
      if (ended) return;
      viewport = next;
      chatSpot = undefined;
      guard(checkSize);
      loop.requestRender();
    },
    setTheme(theme) {
      renderCtx.theme = theme;
      loop.requestRender();
    },
    setReducedMotion(reducedMotion) {
      renderCtx.reducedMotion = reducedMotion;
      loop.requestRender();
    },
    pause(reason = 'host') {
      guard(() => {
        addPause(reason);
        loop.requestRender();
      });
    },
    resume(reason = 'host') {
      guard(() => removePause(reason));
    },
    openMenu: () => guard(openMenu),
    closeMenu: () => guard(closeMenu),
    menuBack: () => guard(menuBack),
    restart: (s, o) => guard(() => restart(s, o)),
    wake() {
      if (ended) return;
      loop.wake();
      loop.requestRender();
    },
    quit,
    stop() {
      end('stopped');
    },
    fenceAck(ack) {
      pendingFenceLatency = ack.latencyMs;
      waiting = false;
      if (!renderOwed || ended) return;
      renderOwed = false;
      loop.requestRender();
    },
    serialize() {
      return game.serialize?.(match.state) ?? null;
    },
  };
}

/** Rows the default pause menu's box takes (overlay.ts: three items plus border and padding). */
const PAUSE_BOX_ROWS = 7;

/**
 * The game's control-scheme lines (`GameModule.controlsHelp`), word-wrapped at the bottom of the view
 * below the pause menu's box (`box`, as the overlay reports it; else the default box, centred). Lines
 * that do not fit below the box are left out, last first, so the help never covers the menu.
 */
function drawControlsHelp(view: Surface, lines: readonly string[], theme: ThemeTokens, box?: Rect): void {
  const w = view.width;
  const below = box !== undefined ? view.height - (box.y + box.height) : Math.floor((view.height - PAUSE_BOX_ROWS) / 2);
  const room = below - 1;
  if (lines.length === 0 || w < 12 || room < 1) return;
  const rows: string[] = [];
  for (const line of lines) {
    let row = '';
    for (const word of line.split(' ')) {
      const next = row === '' ? word : `${row} ${word}`;
      if (row !== '' && view.measure.width(next) > w - 2) {
        rows.push(row);
        row = word;
      } else row = next;
    }
    if (row !== '') rows.push(row);
  }
  const shown = rows.slice(0, room);
  const y0 = view.height - shown.length;
  shown.forEach((row, i) => {
    view.fill(rect(0, y0 + i, w, 1), { bg: theme.surface.overlay, fg: theme.text.primary });
    view.text(1, y0 + i, row, { fg: i === 0 ? theme.text.primary : theme.text.muted, bg: theme.surface.overlay }, w - 2);
  });
}
