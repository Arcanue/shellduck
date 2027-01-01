/**
 * The standalone runner behind `sudocade play <game>` and `sudocade doctor --bench`: one engine game in
 * the real terminal, with every layer wired the way the hub (Phase 1) will wire them.
 *
 *   openTerminal (probe → caps → tier) → enter()            term/
 *   RootSurface + CellPresenter (writer worker owns fd 1)   render/
 *   attachWriter(presenter): mode switches go through it    term/ ↔ render/
 *   held keys + ActionTracker over the game's keymap        input/
 *   startGameSession (fixed-step loop, quality ladder)      game/, loop/
 *   connectFenceAcks: DSR replies pace the presenter        game/ ↔ render/
 *
 * The game draws into a viewport beside the sessions sidebar (standalone, it only points to the hub,
 * where the live sessions are: sidebar.ts); F2 toggles it, which moves the viewport exactly like a
 * window resize does, so that path is exercised from day one.
 *
 * Shutdown is always the same three steps, whatever ended the game (q, Ctrl+C, the pause menu, a
 * signal, an error, a deadline): `presenter.dispose()` (the worker finishes the frame it is writing
 * and exits), `attachWriter(undefined)`, then `restore()` writes the teardown straight to the TTY.
 * On a signal the session has already restored the terminal before we hear about it (term/process.ts),
 * so a SIGTERM never leaves a half-drawn frame or raw mode behind even if the rest is slow.
 */

import type {
  ControlChoice,
  AnyGameModule,
  BotLevel,
  DecodedEvent,
  GameOpts,
  InputDecoder,
  Keymap,
  MouseInputEvent,
  QualityStep,
  Quantizer,
  Rect,
  RootSurface,
  ScreenKey,
  Size,
  TerminalCaps,
  TermIO,
  Theme,
} from '../contracts/index.js';
import { meetsTier, parseChord } from '../contracts/index.js';
import type { Clock } from '../contracts/loop.js';
import { GAME_HOST_KEYMAP, connectFenceAcks, hostActionFor, startGameSession, type GameDisplay, type GameSession, type GameSessionEnd } from '../game/index.js';
import { bindControls, createActionTracker, createClickSynthesizer, createControls, createHeldKeys } from '../input/index.js';
import { createQualityLadder, defaultLadderRungs, frameClock, frameTarget } from '../loop/index.js';
import { createCellPresenter, createGlyphMeasure, createQuantizer, createSurface, fitPicture, type CellFrameStats, type CellPresenter, type CellPresenterTotals } from '../render/index.js';
import { openTerminal, type CapsCache, type SudocadeTerminalSession, type ExitSignal, type ProcessLike } from '../term/index.js';
import { inputCapsOf, measureUnicodeOf, surfaceCapsOf, wantsLook } from './caps.js';
import { playLayout, type PlayLayout, type SidebarSetting } from './layout.js';
import { drawHintBar, playHints } from './hints.js';
import { drawSidebar } from './sidebar.js';
import { DUCK_THEME } from './theme.js';
import { defaultSeats } from './seats.js';
import { createQuickChat } from './quick-chat.js';
import { tableFor } from './talk.js';

/** The app's own keys, resolved before the game's host keymap sees an event. */
export const ACTION_SIDEBAR = 'app.sidebar';

/** F2 toggles the sessions sidebar (function keys never collide with game keys). */
export const APP_KEYMAP: Keymap = Object.freeze({
  context: 'app',
  actions: Object.freeze([
    Object.freeze({ id: ACTION_SIDEBAR, label: 'Sessions', description: 'Show or hide the sessions sidebar', group: 'context' as const, priority: 800 }),
  ]),
  bindings: Object.freeze([Object.freeze({ action: ACTION_SIDEBAR, chords: Object.freeze([parseChord('f2')]) })]),
});

/** What the app does with a terminal event before the game sees it. */
export type AppEventRoute = 'resize' | 'toggle-sidebar' | 'drop' | 'forward';

/**
 * Routes one terminal event: resizes re-split the window (then reach the game as a repaint request),
 * F2 presses toggle the sidebar, F2 repeats and releases and mouse presses on the sidebar are
 * dropped (the game never saw them start), and everything else goes to the game.
 */
export function routeAppEvent(event: DecodedEvent, layout: Pick<PlayLayout, 'sidebar'> & { readonly hints?: Rect | undefined }): AppEventRoute {
  if (event.type === 'resize') return 'resize';
  if (event.type === 'key' && hostActionFor(APP_KEYMAP, { ...event, action: 'press' }) !== undefined) {
    return event.action === 'press' ? 'toggle-sidebar' : 'drop';
  }
  if (event.type === 'mouse' && (pressInside(event, layout.sidebar) || pressInside(event, layout.hints))) return 'drop';
  return 'forward';
}

/** Why `playGame` did not run the game at all. */
export type PlayRefusal = 'not-a-terminal' | 'tier';

/** Options for `playGame`. Only `game` and `io` are required; the rest have production defaults. */
export interface PlayGameOptions {
  readonly game: AnyGameModule;
  readonly io: TermIO;
  /**
   * The player's choice for a game that declares `controls`: its scheme (default 'auto': what the
   * terminal calls for; Tier B controls) and mouse look (default on). A game already wrapped by
   * `bindControls` keeps its own runtime.
   */
  readonly controls?: Partial<ControlChoice>;
  /** Whether the terminal reports the mouse (default true). */
  readonly mouse?: boolean;
  /** Match seed (default: random per launch; the simulation itself never reads the clock). */
  readonly seed?: number;
  readonly theme?: Theme;
  /** Sidebar at start (default 'collapsed': the icon strip beside the game, decision O4). */
  readonly sidebar?: SidebarSetting;
  /** 'worker' (default) owns fd 1 from a worker thread; 'inline' writes on this thread. */
  readonly writer?: 'worker' | 'inline';
  /** Inline sink (tests capture frames here); default writes to `io`. */
  readonly sink?: (bytes: Uint8Array) => void;
  /** Engine clock for the loop and the terminal session (default `frameClock()`). */
  readonly clock?: Clock;
  /** Probe cache (default `$SUDOCADE_HOME/terminals.json`; null disables it). */
  readonly cache?: CapsCache | null;
  /** Exit and signal hooks (default: the real process; null installs none, for tests). */
  readonly process?: ProcessLike | null;
  /** Input decoder (default: the engine's). */
  readonly decoder?: InputDecoder;
  /**
   * Bots fly every seat and sound is off (attract mode), for `sudocade doctor --bench` and soak runs.
   * Keys still quit.
   */
  readonly attract?: boolean;
  /** How well the bot seats play (default 'easy', as in a new hub; attract mode always seats 'hard' bots). */
  readonly botLevel?: BotLevel;
  /** The opponent talks during a match against a bot (default true). */
  readonly talk?: boolean;
  /** Ends the session after this long (bench runs). */
  readonly durationMs?: number;
  /** A fixed render rate: no quality ladder (bench runs measure one configuration). */
  readonly fps?: number;
  /** Every presented frame's stats (bench). */
  readonly onFrame?: (stats: CellFrameStats) => void;
  /** After the terminal is back, when a signal ended the run. */
  readonly onSignal?: (signal: ExitSignal) => void;
  /** Called once the game runs, with a handle tests and the bench use. */
  readonly onStart?: (handle: PlayHandle) => void;
  /** Diagnostics (probe cache errors, worker fallbacks). Never the TTY. */
  readonly log?: (message: string) => void;
}

/** What a running game exposes to tests and the bench. */
export interface PlayHandle {
  readonly term: SudocadeTerminalSession;
  readonly session: GameSession;
  readonly presenter: CellPresenter;
  /** The current root surface (replaced when Unicode width findings change). */
  root(): RootSurface;
  layout(): PlayLayout;
}

/** How a run ended. */
export interface PlayOutcome {
  /** Process exit code: 0 for a normal end, 1 for an error or refusal, 128+n after signal n. */
  readonly exitCode: number;
  /** Set when the game never started. */
  readonly refused?: PlayRefusal;
  /** A one-line reason for the user, with `refused` or an error. */
  readonly message?: string;
  readonly caps?: TerminalCaps;
  readonly end?: GameSessionEnd;
  readonly signal?: ExitSignal;
  readonly totals?: CellPresenterTotals;
}

/** Signal numbers for the 128+n exit status shells expect (POSIX numbering; SIGBREAK is Windows). */
const SIGNAL_NUMBERS: Readonly<Record<ExitSignal, number>> = Object.freeze({ SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGTERM: 15, SIGBREAK: 21 });

/** The exit status a shell reports for a process ended by `signal`. */
export function signalExitCode(signal: ExitSignal): number {
  return 128 + SIGNAL_NUMBERS[signal];
}

/** A random 32-bit match seed. Host-side only: the simulation gets it through `init`. */
export function randomSeed(): number {
  return globalThis.crypto.getRandomValues(new Uint32Array(1))[0]!;
}

/** The quantizer for a quality rung on this terminal (its own 16 colours when it reported them). */
export function quantizerFor(caps: TerminalCaps, rung: Pick<QualityStep, 'colorDepth' | 'rgbBits'> | undefined): Quantizer {
  const depth = rung?.colorDepth ?? caps.colorDepth;
  return createQuantizer(depth, {
    ...(caps.palette.ansi16 !== undefined ? { ansi16: caps.palette.ansi16 } : {}),
    ...(rung !== undefined ? { rgbBits: rung.rgbBits } : {}),
  });
}

/**
 * What a quality-ladder move changes besides the fps (which the game session applies itself): the
 * pixel mode (the game's next draw) and the colours (the presenter's quantizer). An fps-only move
 * touches neither, so it costs no repaint at all.
 */
export function rungChanges(previous: QualityStep | undefined, next: QualityStep): { readonly pixelMode: boolean; readonly colors: boolean } {
  return {
    pixelMode: previous?.pixelMode !== next.pixelMode,
    colors: previous?.colorDepth !== next.colorDepth || previous.rgbBits !== next.rgbBits,
  };
}

/** True for a press inside `r` (releases always reach the game, so a drag that ends there still ends). */
function pressInside(event: MouseInputEvent, r: { x: number; y: number; width: number; height: number } | undefined): boolean {
  if (r === undefined || event.action === 'up' || event.action === 'move') return false;
  return event.x >= r.x && event.x < r.x + r.width && event.y >= r.y && event.y < r.y + r.height;
}

function sameUnicode(a: TerminalCaps, b: TerminalCaps): boolean {
  const x = measureUnicodeOf(a);
  const y = measureUnicodeOf(b);
  return x.ambiguousWide === y.ambiguousWide && x.emojiWide === y.emojiWide && x.vs16Wide === y.vs16Wide && x.zwjJoined === y.zwjJoined;
}

/**
 * Runs `game` in the terminal behind `io` until the player quits, the deadline passes or a signal
 * arrives. Never throws for anything the player or the terminal does: failures come back as an
 * outcome with exit code 1, always after the terminal was restored.
 */
export async function playGame(options: PlayGameOptions): Promise<PlayOutcome> {
  const { io } = options;
  const meta = options.game.meta;
  // A game with control schemes gets its controls runtime here, unless the caller bound one already.
  const game: AnyGameModule =
    options.game.controls !== undefined && options.game.controlsHelp === undefined
      ? bindControls(options.game, (spec, caps) => createControls(spec, { caps, simHz: meta.simHz, ...options.controls }))
      : options.game;
  if (!io.isTTY) {
    return { exitCode: 1, refused: 'not-a-terminal', message: `${meta.title} needs an interactive terminal (stdin and stdout must be a TTY).` };
  }
  const clock = options.clock ?? frameClock(io.platform);
  const theme = options.theme ?? DUCK_THEME;
  // The pointer turns the view: the terminal reports its plain motion, finer than a cell where it can.
  const look = wantsLook(game) && options.mouse !== false && options.controls?.mouseLook !== false;
  let signal: ExitSignal | undefined;
  let session: GameSession | undefined;

  const term = await openTerminal(io, {
    clock,
    title: `${meta.title} · Sudocade`,
    ...(options.mouse === false ? { mouse: 'off' as const } : look ? { mouse: 'motion' as const, pixelMouse: true } : {}),
    ...(options.cache !== undefined ? { cache: options.cache } : {}),
    ...(options.process !== undefined ? { process: options.process } : {}),
    ...(options.decoder !== undefined ? { decoder: options.decoder } : {}),
    ...(options.log !== undefined ? { log: options.log } : {}),
    onSignal: (s) => {
      // The terminal is already restored. Ending the session unwinds the rest (presenter, loop).
      signal = s;
      session?.stop();
      options.onSignal?.(s);
      return true;
    },
  });

  if (signal !== undefined) {
    term.restore();
    return { exitCode: signalExitCode(signal), signal, caps: term.caps };
  }
  const tooWeak = (): boolean => !meetsTier(term.caps.tier, meta.minTier) || (meta.needsReleaseEvents && !term.caps.keyboard.releaseEvents);
  // Caps painted from the cache, or a probe that timed out, are provisional: the confirming replies
  // may still be on the wire. Refuse only on what the terminal actually answered.
  if (tooWeak()) await term.settle();
  if (signal !== undefined) {
    term.restore();
    return { exitCode: signalExitCode(signal), signal, caps: term.caps };
  }
  if (tooWeak()) {
    term.restore();
    const need = meta.needsReleaseEvents ? 'key release events (kitty keyboard protocol)' : `tier ${meta.minTier}`;
    return { exitCode: 1, refused: 'tier', caps: term.caps, message: `${meta.title} needs ${need}; this terminal (${term.caps.terminal.name}) is tier ${term.caps.tier}. Run \`sudocade doctor\` for details.` };
  }

  let presenter: CellPresenter | undefined;
  const cleanups: (() => void)[] = [];
  try {
    term.enter();
    let caps = term.caps;
    let size: Size = term.size;
    let setting: SidebarSetting = options.sidebar ?? 'collapsed';
    const minGame: Size = { width: meta.minCols, height: meta.minRows };
    let layout = playLayout(size, setting, minGame);
    let root = createSurface({ size, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });

    const ladder =
      options.fps === undefined
        ? createQualityLadder(
            caps.budget,
            defaultLadderRungs({ budget: caps.budget, pixelModes: caps.pixelModes, colorDepth: caps.colorDepth, ...(meta.pixelModes !== undefined ? { gamePixelModes: meta.pixelModes } : {}) }),
          )
        : undefined;
    let rung: QualityStep | undefined = ladder?.current;
    if (rung !== undefined) root.setPixelMode(rung.pixelMode);

    const sink = options.sink;
    presenter = await createCellPresenter({
      caps,
      quantizer: quantizerFor(caps, rung),
      budget: caps.budget,
      fd: io.outFd,
      writer: options.writer ?? 'worker',
      ...(sink !== undefined ? { sink } : { sink: (bytes: Uint8Array) => io.write(bytes) }),
      repaint: term.repaint,
      now: () => clock.now(),
      ...(options.log !== undefined ? { onWorkerError: (err: Error) => options.log?.(`writer worker unavailable, writing inline: ${err.message}`) } : {}),
    });
    const live = presenter;
    // No frame carries more than the budget's byte target at the rate in force (the ladder's rung,
    // or the fixed --fps): a larger repaint goes out over two frames (present-cell.ts "Frame cap").
    const capFrames = (): void => live.setFrameCap(frameTarget(caps.budget, rung?.fps ?? options.fps ?? caps.budget.fps));
    capFrames();
    term.attachWriter(live);

    const held = createHeldKeys(!caps.keyboard.releaseEvents);
    const tracker = createActionTracker(game.keymap !== undefined ? [game.keymap] : [], held);
    // The hint bar's chips: the keys of the game's open screen or of play, then the host's pause and
    // quit, then F2. Rebuilt only when that screen or the glyph tier (which picks the legends) changes.
    const hintKeymaps = [...(game.keymap !== undefined ? [game.keymap] : []), GAME_HOST_KEYMAP, APP_KEYMAP];
    let hintTier = root.caps.glyphTier;
    let hintScreen: readonly ScreenKey[] | undefined;
    let hints = playHints(hintKeymaps, hintTier);
    // Not presenterDisplay: the root is replaced when width findings change, so read it per frame.
    const display: GameDisplay = {
      surface: () => root,
      drawn: (rect) => fitPicture(root, rect),
      present: () => {
        if (layout.sidebar !== undefined) drawSidebar(root.view(layout.sidebar), layout.sidebarMode, theme.tokens, root.caps.glyphTier);
        if (layout.hints !== undefined) {
          const screen = session !== undefined ? game.screenKeys?.(session.state) : undefined;
          if (root.caps.glyphTier !== hintTier || screen !== hintScreen) {
            hintTier = root.caps.glyphTier;
            hintScreen = screen;
            hints = playHints(hintKeymaps, hintTier, screen);
          }
          drawHintBar(root.view(layout.hints), hints, theme.tokens);
        }
        const stats = live.present(root, { cursor: null });
        options.onFrame?.(stats);
        return stats;
      },
      get backpressure() {
        return live.backpressure;
      },
    };

    /** Re-splits the window and moves the game (sidebar toggled, window resized). */
    const relayout = (): void => {
      layout = playLayout(size, setting, minGame);
      // The game only repaints its own view: clear the strip the sidebar gave back or took.
      root.clear({ bg: theme.tokens.surface.base });
      session?.setViewport(layout.viewport);
    };

    // The game's event source: the terminal's events after the app took its own (F2, resizes).
    // Terminals report presses and releases only, so a press and its release on the same cell, both
    // sent to the game, are followed by a 'click': what a pause-menu row picks on (the hub's input
    // router does the same). Without it the menu could be driven by keys only.
    const listeners = new Set<(event: DecodedEvent) => void>();
    const clicks = createClickSynthesizer();
    const forward = (event: DecodedEvent): void => {
      for (const l of [...listeners]) l(event);
      if (event.type !== 'mouse') return;
      const click = clicks.feed(event);
      if (click !== undefined) for (const l of [...listeners]) l(click);
    };
    cleanups.push(
      term.onEvent((event) => {
        switch (routeAppEvent(event, layout)) {
          case 'resize':
            if (event.type !== 'resize') return;
            size = { width: event.cols, height: event.rows };
            root.resize(size);
            live.resize(size);
            relayout();
            forward(event);
            return;
          case 'toggle-sidebar':
            setting = setting === 'collapsed' ? 'expanded' : 'collapsed';
            relayout();
            return;
          case 'drop':
            return;
          case 'forward':
            forward(event);
            return;
        }
      }),
    );

    cleanups.push(
      term.onCaps((next) => {
        const previous = caps;
        caps = next;
        if (!sameUnicode(previous, next)) {
          // Width findings changed (measured on enter): every cell's width may differ, so start over.
          root = createSurface({ size, caps: surfaceCapsOf(next), measure: createGlyphMeasure(measureUnicodeOf(next)) });
          if (rung !== undefined) root.setPixelMode(rung.pixelMode);
          live.invalidate();
        } else {
          root.setCaps(surfaceCapsOf(next));
        }
        live.setCaps(next, quantizerFor(next, rung));
        capFrames();
        session?.setViewport(layout.viewport);
      }),
    );

    const seating = defaultSeats(meta, { attract: options.attract === true, level: options.botLevel ?? 'easy' });
    const opts: GameOpts = {
      mode: seating.mode,
      seats: seating.seats,
      viewport: { width: layout.viewport.width, height: layout.viewport.height },
      options: {},
      perks: [],
    };
    const table = options.talk === false ? undefined : tableFor(opts, { key: '/' });
    const started = startGameSession({
      game,
      seed: options.seed ?? randomSeed(),
      opts,
      clock,
      display,
      input: { onEvent: (l) => (listeners.add(l), () => void listeners.delete(l)) },
      tracker,
      heldKeys: held,
      inputCaps: inputCapsOf(caps, { look, mouse: options.mouse !== false }),
      viewport: layout.viewport,
      theme: theme.tokens,
      ...(ladder !== undefined ? { ladder } : {}),
      ...(options.fps !== undefined ? { loop: { renderFps: options.fps } } : {}),
      ...(table !== undefined ? { talk: table, chat: createQuickChat() } : {}),
      hooks: {
        onQuality: (next) => {
          // The session already applied the fps. Pixel mode is the game's next draw; only a colour
          // step touches the presenter, and even that diffs against what is shown (no full repaint).
          const changed = rungChanges(rung, next);
          rung = next;
          if (changed.pixelMode) root.setPixelMode(next.pixelMode);
          if (changed.colors) live.setCaps(caps, quantizerFor(caps, next));
          capFrames();
        },
      },
    });
    session = started;
    cleanups.push(connectFenceAcks(term, live, started, () => clock.now()));
    if (options.durationMs !== undefined) cleanups.push(clock.at(clock.now() + options.durationMs, () => started.stop()));
    options.onStart?.({ term, session: started, presenter: live, root: () => root, layout: () => layout });

    // A signal during startup arrives before `session` was set: honour it now.
    if (signal !== undefined) started.stop();
    const end = await started.done;
    const totals = live.totals;
    return {
      exitCode: signal !== undefined ? signalExitCode(signal) : end.reason === 'error' ? 1 : 0,
      caps,
      end,
      totals,
      ...(signal !== undefined ? { signal } : {}),
      ...(end.reason === 'error' ? { message: `${meta.title} stopped with an error: ${describe(end.error)}` } : {}),
    };
  } catch (error) {
    return { exitCode: 1, caps: term.caps, message: `${meta.title} could not start: ${describe(error)}`, ...(signal !== undefined ? { signal } : {}) };
  } finally {
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        cleanup();
      } catch {
        // Shutdown keeps going: the terminal must come back whatever failed above.
      }
    }
    if (presenter !== undefined) {
      try {
        await presenter.dispose();
      } catch {
        // dispose() only fails when the worker already died; restore() below still runs.
      }
    }
    term.attachWriter(undefined);
    term.restore();
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
