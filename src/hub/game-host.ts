/**
 * The hub's game slot (hub.md §8–§9): one game at a time, engine games inside the play screen's game
 * viewport beside the sessions sidebar, classic games on the whole TTY through the hand-over.
 *
 * - **Launch.** The live game (if any) is saved to Continue when it can be, then stopped. A live game
 *   whose progress cannot be saved is never dropped silently: the launch answers `needsConfirm` with a
 *   warning toast, and the same launch again within REPLACE_CONFIRM_MS (or `replace: true`) goes
 *   ahead. An engine game is loaded and its slot reported 'running' at once, so the shell switches to
 *   the play screen; the session itself starts on the first UI paint that places the game slot
 *   (`placed`), so the game's first frame lands exactly in the rect the shell laid out, never over the
 *   sidebar.
 * - **Keys.** The game's own quit key (`q`) opens the hub pause menu (session `quitKey: 'menu'`), whose
 *   Exit game keeps the run. One stray key never ends one.
 * - **Hidden.** When the shell shows a hub section while a game is in the slot, the slot rect goes
 *   away: the game is paused with 'host' and draws into a 1×1 scratch surface until the rect comes
 *   back (no frame of it can land on the hub screens).
 * - **Pause reasons** stay the engine's: 'menu' (the hub pause menu, drawn by the session), 'overlay'
 *   (a dialog over the game), 'session-jump', 'focus', 'too-small', 'host' (hidden). `game.resume`
 *   clears the hub's own reasons; Esc in the pause menu does too, so a game paused for a jump
 *   resumes with one key once the user is back (O3).
 * - **Commands from the pause menu** arrive twice: as the HubCommand on the bus and as the engine's
 *   PauseCommand. Resume and Quit are idempotent; a bus restart is deferred one microtask and skipped
 *   when the engine already restarted.
 * - **Continue.** `serialize()` + `simAbi`/`saveVersion` go to `saves/<id>.json`; launching a game
 *   with a save resumes it unless `fresh`. The save is consumed only once the restored session has
 *   actually started (its first placed paint): a launch that never got on screen (a window below the
 *   minimum size, a quit or another launch first) leaves the run on the Continue shelf. A save from
 *   another `simAbi`/`saveVersion` is set aside with a toast; a save whose restore throws is set aside
 *   with a toast too (`saves/<id>.outdated.json`, `<id>.unreadable.json`: never deleted) and the game
 *   starts fresh, so one bad file never bricks a game. A game whose `serialize()`
 *   returns null (its ready or game-over screen) has nothing to lose: `canSuspend()` is true for it.
 * - **A match with a friend** (`offerMatch`, match.ts) takes the slot like a launch, on both
 *   computers at once. It is never saved, seats no provider and books nothing here (its result comes
 *   from the LAN service). A local game in the slot that is being played, or that cannot be saved,
 *   keeps it: the match then waits, held, until `game.match` (the table's "Back to the game").
 */

import type {
  AnyGameModule,
  Clock,
  DuckFace,
  FenceAck,
  FrameStats,
  GameOpts,
  GameResultEvent,
  PauseReason,
  QualityLadder,
  QualityStep,
  Rect,
  RootSurface,
  Surface,
  TerminalCaps,
  ThemeTokens,
} from '../engine/contracts/index.js';
import { rect as makeRect } from '../engine/contracts/index.js';
import { createActionTracker, createControls, createHeldKeys, createQuickChat, createSurface, defaultSeats, fitPicture, inputCapsOf, randomSeed, startGameSession, tableFor, wantsLook, withControls, type GameDisplay, type GameInputSource, type GameSession, type GameSessionEnd, type PauseOverlay } from '../engine/index.js';
import type { AudioPort, ControlSchemeId, JsonValue, OptionValue } from '../engine/contracts/index.js';
import type { ControlChoice, Controls } from '../engine/index.js';
import { quickSay } from '../engine/util/index.js';
import type { HubAchievements, ProviderRival, RunRecorder } from './achievements/index.js';
import { soloScore } from './duck/rules.js';
import type { ClassicOutcome } from './classic/index.js';
import type { GameSlot, HubBus, HubCatalog, HubCommand, HubGameEntry } from './contracts/index.js';
import { TOAST_TTL_MS } from './contracts/index.js';
import type { ContinueDropReason, ContinueSave, HubGameLibrary, SavedOpponent } from './library.js';
import type { MatchGame } from './match.js';

/** How long a launch may count as under way without its session starting (GameHost.launching). */
export const LAUNCH_HOLD_MS = 1500;

/** Pause reasons in the order the slot reports them (the first one held wins). */
export const SLOT_PAUSE_ORDER: readonly PauseReason[] = Object.freeze(['menu', 'session-jump', 'overlay', 'focus', 'hidden', 'too-small', 'net-wait', 'host']);

/** Reasons `game.resume` (and Esc in the pause menu) clear: everything the hub itself set. */
export const HUB_PAUSE_REASONS: readonly PauseReason[] = Object.freeze(['session-jump', 'overlay', 'focus']);

/** How long a "launching X ends Y, which cannot be saved" warning stands: the same launch again in time confirms it. */
export const REPLACE_CONFIRM_MS = 8_000;

/** The toast for a Continue save that was set aside instead of restored (the file is kept beside the saves). */
export function continueDropText(title: string, why: ContinueDropReason): string {
  return why === 'stale' ? `${title}: your saved run is from an older version and was set aside` : `${title}: the saved run could not be restored and was set aside, starting fresh`;
}

/** A finished run, as the host reports it to `GameHostDeps.onResult`. */
export interface GameRunResult {
  readonly gameId: string;
  readonly result: GameResultEvent;
  /** The player's best score before this run started (a continued run keeps the one from before it began). */
  readonly previousBest?: number;
  /** The game's own rating of the run (`events.xpFor`), when the game has one: 0 means "not really played". */
  readonly rating?: number;
}

/** What the game host needs. */
export interface GameHostDeps {
  readonly catalog: Pick<HubCatalog, 'get' | 'unavailable'>;
  readonly library: HubGameLibrary;
  readonly bus: HubBus;
  /** The engine clock (monotonic). */
  readonly clock: Clock;
  /** Epoch ms. */
  readonly now: () => number;
  /** The root surface now (replaced when width findings change). */
  readonly root: () => RootSurface;
  /** Composes the frame (overlays over slots) and presents it; undefined while the hub cannot draw. */
  readonly present: () => FrameStats | undefined;
  readonly backpressure: () => boolean;
  /** The events routed to the game (routeHubInput 'game' and 'all'). */
  readonly input: GameInputSource;
  readonly caps: () => TerminalCaps;
  readonly theme: () => ThemeTokens;
  readonly reducedMotion: () => boolean;
  /** The hub pause menu (`createHubPauseOverlay(bus)`). */
  readonly overlay: PauseOverlay;
  /**
   * A quality ladder for a new session of the game with this metadata (undefined: fixed 30 fps). The
   * metadata names the pixel modes the game draws with, so the ladder holds no rung it would ignore.
   */
  readonly ladder?: (meta: AnyGameModule['meta']) => QualityLadder | undefined;
  /** The ladder moved: apply pixel mode and colours (fps is applied by the session). */
  readonly onQuality?: (rung: QualityStep, why?: string) => void;
  /** Runs a classic game on the whole terminal (ClassicRunner). */
  readonly runClassic: (entry: HubGameEntry) => Promise<ClassicOutcome>;
  /** Asks for a UI frame (the game slot will be placed on it). */
  readonly requestFrame: () => void;
  readonly log: (message: string) => void;
  /** Match seeds (default `randomSeed`). */
  readonly seed?: () => number;
  /**
   * Who sits where in a new match of `gameId`, and the module to run (the provider service wraps it
   * when Claude, Codex or a plugin's provider plays a seat). `end` is called once when that match's
   * session is over. Default: the game's default seats (you against the Normal bot). A continued run
   * passes the opponent its save was made with (`saved`); the `opponent` returned goes into its next save.
   */
  readonly seating?: (gameId: string, module: AnyGameModule, saved?: SavedOpponent) => { readonly module: AnyGameModule; readonly mode: GameOpts['mode']; readonly seats: GameOpts['seats']; end(): void; readonly opponent?: SavedOpponent; readonly rival?: () => ProviderRival; readonly onSay?: (listener: (text: string) => void) => void };
  /**
   * The provider a match of `gameId` would spend tokens with, when there is one: `saved` is the
   * opponent of the run that would be continued. Every launch asks, wherever it came from (the shell,
   * `/play <game>` in a session, "last game"), so no such match starts before its cost was shown.
   */
  readonly spends?: (gameId: string, saved?: SavedOpponent) => string | undefined;
  /**
   * Whether the opponent talks (Settings › Playing › Opponent talks), asked for every frame: off, a
   * bot is silent and a friend's quick chat is not shown. Left out: nobody sits at the table at all
   * (no pictures, no quick chat). Previews never have any of it.
   */
  readonly talk?: () => boolean;
  /** The player's duck, which sits across from the opponent. */
  readonly duck?: () => DuckFace;
  /** Whether Shellduck listens to the mouse (Settings), asked when a game starts. Left out: it does. */
  readonly mouse?: () => boolean;
  /**
   * A run finished (the duck's progression books it). `note`, when returned, is added to the result
   * toast (`+12 XP`), and what it paid is counted up over a visit of several rounds. A throw is logged
   * and never reaches the game.
   */
  readonly onResult?: (run: GameRunResult) => { readonly note?: string; readonly xp?: number; readonly coins?: number } | void;
  /**
   * Achievements: hears every event of a real session (previews and the attract reel never pass
   * here). Whatever goes wrong there is logged and never reaches the game.
   */
  readonly achievements?: Pick<HubAchievements, 'start'>;
  /**
   * The sound a game in the slot plays through (the hub's game port, src/hub/audio): its cue and
   * music events, the pause and resume cues. Previews never get one (preview.ts), so they are silent.
   * Default: no sound.
   */
  readonly audio?: AudioPort;
  /**
   * The controls of real-time games. `choice` is the player's for a game: the scheme ('auto' follows
   * the terminal; Tier B controls) and mouse look; `chose` hears every switch of the scheme (C during
   * play or in the pause menu) so it persists.
   * Left out: every game starts on what the terminal calls for, with mouse look.
   */
  readonly controls?: {
    readonly choice: (gameId: string) => Partial<ControlChoice>;
    readonly chose?: (gameId: string, scheme: ControlSchemeId) => void;
  };
}

/** The answer to a launch. */
export interface LaunchOutcome {
  readonly ok: boolean;
  /** A new run started (false: the game in the slot was shown and resumed, or nothing happened). */
  readonly started: boolean;
  /** The game that was live before and got saved or stopped. */
  readonly replaced?: string;
  /** Why it did not launch (shown to the user). */
  readonly message?: string;
  /**
   * Not launched: the live game cannot be saved and would be lost. The user was warned (a toast); the
   * same launch again within REPLACE_CONFIRM_MS, or with `replace: true`, goes ahead.
   */
  readonly needsConfirm?: boolean;
  /** Not launched: the match would spend tokens nobody agreed to, so its Opponent page is on screen. */
  readonly asksOpponent?: boolean;
}

/** Options of a launch. */
export interface LaunchOptions {
  /** Start a new run even when the game has a Continue save (the save is dropped). */
  readonly fresh?: boolean;
  /** The user confirmed replacing a live game that cannot be saved. */
  readonly replace?: boolean;
  /** The provider whose cost the player saw before pressing Play (HubCommand 'game.launch'). */
  readonly agreed?: string;
}

/** The game slot service. */
export interface GameHost {
  slot(): GameSlot;
  /** The running engine session, when there is one. */
  session(): GameSession | undefined;
  /** The game draws on screen now (its slot is placed and the session started). */
  readonly visible: boolean;
  /**
   * An engine game was launched and its session has not started yet: the module loads, or the slot
   * is not placed (the launch wipe). True from the launch command on, for at most LAUNCH_HOLD_MS;
   * the display keeps the keys typed meanwhile for the game.
   */
  readonly launching: boolean;
  /** The pointer turns the view of the running game (`wantsLook`). */
  readonly look: boolean;
  /** Handles the `game.*` commands (others are ignored). */
  handle(cmd: HubCommand): void;
  launch(gameId: string, options?: LaunchOptions): Promise<LaunchOutcome>;
  /**
   * A match with a friend began: it comes on screen now, or, answered with the title of the local
   * game that keeps the slot, when the player asks for it (`game.match`).
   */
  offerMatch(match: MatchGame): string | undefined;
  /** Takes the match (over, or left) off the slot. */
  closeMatch(): void;
  /** Pauses for a session jump and opens the pause menu (app.ts `session.jump`). */
  pauseForJump(): void;
  /** After every UI paint: where the game slot is (undefined: not on screen) and whether the UI drew over it. */
  placed(rect: Rect | undefined, damaged: boolean): void;
  fenceAck(ack: FenceAck): void;
  setTheme(theme: ThemeTokens): void;
  setReducedMotion(reduced: boolean): void;
  /** What the pause menu says has changed (a session): it is drawn again if it is up. */
  menuChanged(): void;
  /**
   * A restart would lose nothing: there is no live game, or it can be saved, or it has nothing to
   * lose right now (its `serialize()` returns null: a ready or game-over screen).
   */
  canSuspend(): boolean;
  /**
   * Before the player's own Quit: writes the live game's save, and once more any save that would not
   * write before. Resolves to the titles of the games that would be lost, none when all is on disk. A
   * live game that could not be written is put on Continue, so it can be played on.
   */
  settleSaves(): Promise<readonly string[]>;
  /** Saves the live game to Continue (when it can) and stops it. */
  shutdown(): Promise<{ readonly saved: boolean }>;
}

interface Pending {
  readonly gameId: string;
  readonly module: AnyGameModule;
  readonly restore?: ContinueSave;
  /** The game has never been played here: `GameOpts.options.firstLaunch` (FIRST_LAUNCH_OPTION). */
  readonly firstLaunch?: true;
  readonly match?: MatchGame;
  /** What the launch asked for: the cost that was on screen, and whether a new match was wanted. */
  readonly asked?: LaunchOptions;
}

/** How often a match on screen looks again at what the table says (a countdown), ms. */
const MATCH_BEAT_MS = 250;
/** The quick chat's key as the player's picture shows it (host-keymap.ts `ACTION_CHAT`). */
const CHAT_KEY = '/';

/**
 * The one option the host itself sets in `GameOpts.options`: true on a game's very first launch (its
 * library play count was 0) when no save is being continued, so a game may open its how-to-play.
 * Games that do not read it ignore it, like any unknown option.
 */
export const FIRST_LAUNCH_OPTION = 'firstLaunch';

/**
 * A one-line result for the toast, from `player`'s side. As the contract says (GameResultEvent), a
 * `winner` naming another seat overrides 'win': versus games such as Tic-Tac-Toe report the round
 * neutrally ('win' + the winning seat), so a bot's win must read "you lost". Their scores are the
 * rounds each side has won so far, which the game's own end card shows: only a run of one's own says its score.
 */
export function resultSummary(title: string, result: GameResultEvent, player: number): string {
  const score = soloScore(result, player);
  const count = (n: number): string => n.toLocaleString('en-US').replace(/,/g, ' ');
  const scoreText = score !== undefined ? ` · ${count(score)}` : '';
  switch (result.outcome) {
    case 'win':
      if (result.winner !== undefined && result.winner !== player) return `${title}: you lost${scoreText}`;
      return `${title}: you won${scoreText}`;
    case 'loss':
      return `${title}: you lost${scoreText}`;
    case 'draw':
      return `${title}: a draw${scoreText}`;
    case 'complete':
      return score !== undefined ? `${title}: ${count(score)}` : `${title}: run over`;
    case 'abandoned':
      return `${title}: abandoned`;
  }
}

/** Creates the game host. */
export function createGameHost(deps: GameHostDeps): GameHost {
  let slot: GameSlot = { status: 'idle' };
  let current: { readonly gameId: string; readonly module: AnyGameModule; readonly session: GameSession; restarts: number; over: boolean; readonly run: { bestBefore: number | undefined }; readonly opponent?: SavedOpponent; readonly match?: MatchGame } | undefined;
  /** The match with a friend that began last, until it is over. */
  let offered: MatchGame | undefined;
  /** The match the slot is being cleared for, while the game in it is saved. */
  let opening: MatchGame | undefined;
  let pending: Pending | undefined;
  /** `settleSaves` is putting the live game on Continue. */
  let settling = false;
  let generation = 0;
  let visible = false;
  /** When the launch under way began (deps.clock), until its session starts or it is called off. */
  let launchingSince: number | undefined;
  let viewport: Rect | undefined;
  let hiddenSurface: Surface | undefined;
  let lastSlotKey = '';
  /** The save a restored session consumed, being removed: a new save of that game waits for it. */
  let dropping: Promise<void> = Promise.resolve();
  /**
   * A quit whose Continue save is still being written: the game it stops (still in the slot until
   * the write ends) counts as gone for a launch, which waits for the write before it reads saves.
   */
  let quitting: { readonly gameId: string | undefined; readonly done: Promise<void> } | undefined;
  /** A replacement the user was warned about (see LaunchOutcome.needsConfirm). */
  let confirmReplace: { readonly gameId: string; readonly live: string; readonly until: number } | undefined;
  /** The seating of a session that is being started (`deps.seating`), until it runs. */
  let unstarted: { end(): void } | undefined;

  const toast = (level: 'info' | 'warning' | 'error' | 'success', text: string, id: string, ttlMs = TOAST_TTL_MS): void =>
    deps.bus.notify({ type: 'toast', toast: { id, level, text, createdAt: deps.now(), ttlMs } });
  const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  function setSlot(next: GameSlot): void {
    slot = next;
    const key = JSON.stringify(next);
    if (key === lastSlotKey) return;
    lastSlotKey = key;
    deps.bus.notify({ type: 'game.changed', slot: next });
  }

  /** The slot from the live session's pause state. */
  function syncSlot(): void {
    if (current === undefined) return;
    const s = current.session;
    const base = { gameId: current.gameId, runtime: 'engine' as const, startedAt: slot.status !== 'idle' ? slot.startedAt : deps.now(), ...(viewport !== undefined ? { viewport } : {}), ...(current.over || current.match?.over === true ? { over: true } : {}), ...(current.match !== undefined ? { match: true } : {}) };
    const reason = SLOT_PAUSE_ORDER.find((r) => s.pausedBy.has(r)) ?? [...s.pausedBy][0];
    setSlot(reason === undefined ? { status: 'running', ...base } : { status: 'paused', ...base, pausedBy: reason, menuOpen: s.menuOpen });
  }

  function hidden(): Surface {
    const root = deps.root();
    if (hiddenSurface === undefined || hiddenSurface.caps !== root.caps) hiddenSurface = createSurface({ size: { width: 1, height: 1 }, caps: root.caps, measure: root.measure });
    return hiddenSurface;
  }

  const display: GameDisplay = {
    surface: () => (visible ? deps.root() : hidden()),
    drawn: (rect) => {
      if (visible) fitPicture(deps.root(), rect);
    },
    present: () => (visible ? deps.present() : undefined),
    get backpressure() {
      return deps.backpressure();
    },
  };

  // Esc (or any close) in the pause menu also lifts the hub's own pauses: back from a jump, one key resumes.
  const overlay: PauseOverlay = {
    draw: (view, ctx) => deps.overlay.draw(view, ctx),
    boxRect: () => deps.overlay.boxRect?.(),
    animating: () => deps.overlay.animating?.() === true,
    input: (event) => deps.overlay.input(event),
    back: () => deps.overlay.back?.() === true,
    onOpen: () => deps.overlay.onOpen?.(),
    onClose: () => {
      deps.overlay.onClose?.();
      const live = current;
      queueMicrotask(() => {
        if (live === undefined || live !== current || live.session.ended || live.session.menuOpen) return;
        for (const r of HUB_PAUSE_REASONS) live.session.resume(r);
      });
    },
  };

  /**
   * What suspending the live game would keep: `ok` with its save, `ok` with no save when it has
   * nothing to lose now (`serialize()` returned null), or not `ok` when its progress cannot be saved
   * (no `serialize`, or it threw).
   */
  function snapshot(live: NonNullable<typeof current>): { readonly ok: boolean; readonly save?: ContinueSave } {
    // A match is never saved: its table keeps it.
    if (live.match !== undefined) return { ok: true };
    if (live.module.serialize === undefined) return { ok: false };
    let data: JsonValue | null;
    try {
      data = live.session.serialize();
    } catch (error) {
      deps.log(`continue: ${live.gameId} failed to serialize: ${errorText(error)}`);
      return { ok: false };
    }
    if (data === null) return { ok: true };
    return { ok: true, save: { v: 1, gameId: live.gameId, simAbi: live.module.meta.simAbi, saveVersion: live.module.meta.saveVersion, seed: live.session.seed, frame: live.session.frame, savedAt: deps.now(), data, bestBefore: live.run.bestBefore ?? null, ...(live.opponent !== undefined ? { opponent: live.opponent } : {}) } };
  }

  function save(live: NonNullable<typeof current>): ContinueSave | undefined {
    return snapshot(live).save;
  }

  /** Saves (when asked and possible) and stops the live engine game. Resolves once the save is written. */
  async function stopCurrent(keep: boolean): Promise<boolean> {
    const live = current;
    if (live === undefined) return false;
    const snapshot = keep ? save(live) : undefined;
    current = undefined;
    visible = false;
    viewport = undefined;
    live.session.stop();
    if (snapshot !== undefined) {
      try {
        await dropping;
        await deps.library.saveContinue(snapshot);
        return true;
      } catch (error) {
        deps.log(`continue: could not save ${live.gameId}: ${error instanceof Error ? error.message : String(error)}`);
        // The library keeps the run in memory and tries once more when the hub closes.
        if (!settling) toast('error', `${live.module.meta.title} could not be saved. Is the disk full? You can still continue it until you quit Shellduck.`, `unsaved:${live.gameId}`);
      }
    }
    return false;
  }

  function onEnd(live: NonNullable<typeof current>, end: GameSessionEnd): void {
    if (end.reason === 'error') {
      deps.log(`game ${live.gameId} stopped with an error: ${end.error instanceof Error ? (end.error.stack ?? end.error.message) : String(end.error)}`);
      toast('error', `${live.module.meta.title} stopped with an error. Details are in the hub log.`, `game-error:${live.gameId}`);
    }
    if (current !== live) return;
    current = undefined;
    visible = false;
    viewport = undefined;
    setSlot({ status: 'idle', last: live.gameId });
    deps.requestFrame();
  }

  /**
   * Starts the pending game in `rect`. A Continue save that cannot be restored (its `deserialize`
   * throws) is deleted with a toast and the game starts fresh; a game that cannot start at all leaves
   * the slot idle with an error toast. Returns whether a session runs.
   */
  function begin(p: Pending, rect: Rect): boolean {
    const title = p.module.meta.title;
    launchingSince = undefined;
    // Asked again where the rival sits down: since the launch a provider may have become ready, or the
    // save on disk may name another opponent than the one that was looked up. The save stays where it is.
    if (p.match === undefined && heldBack(p.gameId, p.asked ?? {}, p.restore?.opponent)) {
      setSlot({ status: 'idle', last: p.gameId });
      deps.requestFrame();
      return false;
    }
    try {
      if (p.match !== undefined) startMatch(p.match, rect);
      else startSession(p, rect);
    } catch (error) {
      // A match that never started must not keep what its seats started (a provider's process).
      unstarted?.end();
      unstarted = undefined;
      visible = false;
      viewport = undefined;
      if (p.restore !== undefined) {
        deps.log(`continue: the save of ${p.gameId} could not be restored, starting fresh: ${errorText(error)}`);
        // Kept beside the saves (`<game>.unreadable.json`), never deleted.
        dropping = deps.library.setAsideContinue(p.gameId, 'unreadable').catch((e: unknown) => deps.log(`continue: could not set the save of ${p.gameId} aside: ${errorText(e)}`));
        toast('warning', continueDropText(title, 'unreadable'), `continue:${p.gameId}`);
        // Its opponent went with it: whoever a new match is set to may cost something (asked there).
        return begin({ gameId: p.gameId, module: p.module }, rect);
      }
      deps.log(`game ${p.gameId} could not start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      toast('error', `${title} could not start. Details are in the hub log.`, `game-error:${p.gameId}`);
      setSlot({ status: 'idle', last: p.gameId });
      deps.requestFrame();
      return false;
    }
    if (p.match !== undefined) return true;
    // A play is a run begun (library.ts): a continued run is the play it was when it was saved.
    if (p.restore !== undefined) deps.library.continued(p.restore);
    else deps.library.played(p.gameId);
    // The run is live again: its save is consumed now, not at launch.
    if (p.restore !== undefined) dropping = dropSave(p.gameId);
    return true;
  }

  const dropSave = (gameId: string): Promise<void> =>
    deps.library.dropContinue(gameId).catch((error: unknown) => deps.log(`continue: could not drop the save of ${gameId}: ${errorText(error)}`));

  /** The achievements' ear for a new session, or none: only runs a person plays in seat 0 count. */
  function recorderFor(p: Pending, seed: number, seats: GameOpts['seats'], rival: (() => ProviderRival) | undefined): RunRecorder | undefined {
    if (deps.achievements === undefined || seats[0]?.kind !== 'local') return undefined;
    const other = seats[1];
    const specs = p.module.events?.achievements;
    try {
      return deps.achievements.start({
        gameId: p.gameId,
        seed,
        continued: p.restore !== undefined,
        ...(other?.kind === 'bot' ? { level: other.level ?? 'normal' } : {}),
        ...(rival !== undefined ? { rival } : {}),
        ...(specs !== undefined ? { specs } : {}),
      });
    } catch (error) {
      deps.log(`achievements: ${p.gameId} is not recorded: ${errorText(error)}`);
      return undefined;
    }
  }

  /** One for all matches, so it remembers what was said last. */
  const chat = createQuickChat();

  function startSession(p: Pending, rect: Rect): void {
    const meta = p.module.meta;
    const caps = deps.caps();
    const held = createHeldKeys(!caps.keyboard.releaseEvents);
    const tracker = createActionTracker(p.module.keymap !== undefined ? [p.module.keymap] : [], held);
    const seated = deps.seating?.(p.gameId, p.module, p.restore?.opponent);
    unstarted = seated;
    const seating = seated ?? defaultSeats(meta);
    const best = deps.library.stats(p.gameId)?.best;
    const options: Record<string, OptionValue> = p.firstLaunch === true && p.restore === undefined ? { [FIRST_LAUNCH_OPTION]: true } : {};
    const opts: GameOpts = { mode: seating.mode, seats: seating.seats, viewport: { width: rect.width, height: rect.height }, options, perks: [], ...(best !== undefined ? { best } : {}) };
    const ladder = deps.ladder?.(meta);
    const restore = p.restore;
    // The best to beat for a personal best: the one from before this run began, also when the run
    // was saved and is continued now (its own scores are in the library by then).
    const run: { bestBefore: number | undefined } = { bestBefore: restore !== undefined && restore.bestBefore !== undefined ? (restore.bestBefore ?? undefined) : best };
    visible = true;
    viewport = rect;
    // A game with control schemes gets its runtime for this session only (a preview never shares it).
    // It is made now, from the terminal's caps, so the pause menu can explain the scheme before the
    // first step (a restored game opens paused).
    // Every switch (C during play or in the pause menu) is handed to `chose`, so the choice persists.
    const gameId = p.gameId;
    const choice = deps.controls?.choice(gameId);
    const inputCaps = inputCapsOf(caps, { look: wantsLook(p.module) && choice?.mouseLook !== false, mouse: deps.mouse?.() !== false });
    const controlsOf: Controls | undefined =
      p.module.controls === undefined
        ? undefined
        : createControls(p.module.controls, {
            ...choice,
            caps: inputCaps,
            simHz: meta.simHz,
            onSchemeChange: (scheme) => deps.controls?.chose?.(gameId, scheme),
          });
    // The seated module (an AI provider may wrap it) is the one that gets the controls runtime.
    const seatedModule: AnyGameModule = seated?.module ?? p.module;
    const game: AnyGameModule = controlsOf === undefined ? seatedModule : withControls(seatedModule, controlsOf);
    const seed = restore?.seed ?? (deps.seed ?? randomSeed)();
    const recorder = recorderFor(p, seed, seating.seats, seated?.rival);
    const table = deps.talk === undefined ? undefined : tableFor(opts, { on: deps.talk, resumed: restore !== undefined, key: CHAT_KEY, ...(deps.duck !== undefined ? { duck: deps.duck } : {}) });
    if (table !== undefined) seated?.onSay?.((text) => table.say(text));
    const session = startGameSession({
      game,
      seed,
      opts,
      clock: deps.clock,
      display,
      input: deps.input,
      tracker,
      heldKeys: held,
      inputCaps,
      viewport: rect,
      theme: deps.theme(),
      reducedMotion: deps.reducedMotion(),
      overlay,
      // q in the game opens this menu (whose Exit game keeps the run), never ends the run.
      quitKey: 'menu',
      ...(deps.audio !== undefined ? { audio: deps.audio } : {}),
      ...(ladder !== undefined ? { ladder } : {}),
      ...(restore !== undefined ? { restore: { data: restore.data, frame: restore.frame } } : {}),
      ...(table !== undefined ? { talk: table, chat } : {}),
      hooks: {
        onPauseChange: () => {
          // After a result the player may have started again inside the game, which tells nobody: a
          // run there is something to save in is not over.
          const on = current;
          if (on?.over === true && on.session.pausedBy.size > 0 && save(on) !== undefined) on.over = false;
          syncSlot();
        },
        onEvent: (event) => {
          if (event.type === 'score' && event.player === 0) deps.library.score(p.gameId, event.score);
          recorder?.event(event);
        },
        onResult: (result) => {
          const final = result.scores?.[0];
          if (final !== undefined) deps.library.score(p.gameId, final);
          // The run is over; one that began inside the game (its own "play again") is counted as a play now.
          // A job inside a run that goes on ends nothing.
          if (result.continues !== true) deps.library.finished(p.gameId);
          let paid: { readonly note?: string; readonly xp?: number; readonly coins?: number } | undefined;
          if (deps.onResult !== undefined) {
            try {
              const rating = p.module.events?.xpFor?.(result, 0);
              paid = deps.onResult({ gameId: p.gameId, result, ...(run.bestBefore !== undefined ? { previousBest: run.bestBefore } : {}), ...(rating !== undefined ? { rating } : {}) }) ?? undefined;
            } catch (error) {
              deps.log(`result: ${p.gameId} could not be booked: ${errorText(error)}`);
            }
          }
          // The next result in this session has this one to beat too (a replay inside the game, the
          // running total of a game of rounds): the same best is never paid for twice.
          if (final !== undefined) run.bestBefore = Math.max(run.bestBefore ?? final, final);
          deps.bus.notify({ type: 'game.result', gameId: p.gameId, summary: `${resultSummary(meta.title, result, 0)}${paid?.note !== undefined && paid.note !== '' ? ` · ${paid.note}` : ''}`, ...(final !== undefined ? { score: final } : {}), earned: { title: meta.title, xp: paid?.xp ?? 0, coins: paid?.coins ?? 0 } });
          // The run is over: the slot says so (the header chip reads "ended", not "paused").
          if (live !== undefined && !live.over && result.continues !== true) {
            live.over = true;
            if (current === live) syncSlot();
          }
        },
        onRestart: (next) => {
          recorder?.restart(next);
          // A new run: its best to beat is the best as of now, and it is a play of its own.
          run.bestBefore = deps.library.stats(p.gameId)?.best;
          deps.library.played(p.gameId);
          if (live === undefined) return;
          live.restarts++;
          if (live.over) {
            live.over = false;
            if (current === live) syncSlot();
          }
        },
        ...(deps.onQuality !== undefined ? { onQuality: deps.onQuality } : {}),
      },
    });
    unstarted = undefined;
    const live = { gameId: p.gameId, module: p.module, session, restarts: 0, over: false, run, ...(seated?.opponent !== undefined ? { opponent: seated.opponent } : {}) };
    current = live;
    void session.done.then((end) => {
      seated?.end();
      onEnd(live, end);
    });
    syncSlot();
  }

  /** Puts a match in the slot; it starts on the paint that places it. */
  function openMatch(match: MatchGame): void {
    // One that ends before it was on screen leaves the slot again: its table says how it ended.
    const stop = match.onChange(() => {
      if (pending?.match !== match) stop();
      else if (match.over) {
        stop();
        closeMatch();
      }
    });
    generation++;
    pending = { gameId: match.gameId, module: match.module, match };
    launchingSince = deps.clock.now();
    setSlot({ status: 'running', gameId: match.gameId, runtime: 'engine', startedAt: deps.now(), match: true });
    deps.requestFrame();
  }

  function startMatch(match: MatchGame, rect: Rect): void {
    const { meta, keymap } = match.module;
    const caps = deps.caps();
    const held = createHeldKeys(!caps.keyboard.releaseEvents);
    const ladder = deps.ladder?.(meta);
    const opts: GameOpts = { mode: 'lan', seats: match.seats, viewport: { width: rect.width, height: rect.height }, options: {}, perks: [] };
    const { friend } = match;
    const table = deps.talk === undefined || friend === undefined ? undefined : tableFor(opts, { on: deps.talk, key: CHAT_KEY, friend, ...(deps.duck !== undefined ? { duck: deps.duck } : {}) });
    visible = true;
    viewport = rect;
    const session = startGameSession({
      game: match.module,
      seed: 0,
      opts,
      clock: deps.clock,
      display,
      input: deps.input,
      tracker: createActionTracker(keymap !== undefined ? [keymap] : [], held),
      heldKeys: held,
      inputCaps: inputCapsOf(caps),
      viewport: rect,
      theme: deps.theme(),
      reducedMotion: deps.reducedMotion(),
      overlay,
      quitKey: 'menu',
      onMenuKey: () => match.menuKey(),
      // The friend plays on while this window is not the one in front.
      playUnfocused: true,
      ...(deps.audio !== undefined ? { audio: deps.audio } : {}),
      ...(ladder !== undefined ? { ladder } : {}),
      ...(table !== undefined ? { talk: table, chat } : {}),
      hooks: { onPauseChange: () => syncSlot(), ...(deps.onQuality !== undefined ? { onQuality: deps.onQuality } : {}) },
    });
    const live = { gameId: match.gameId, module: match.module, session, restarts: 0, over: false, run: { bestBefore: undefined }, match };
    current = live;
    let cancelBeat: (() => void) | undefined;
    const beat = (): void => {
      cancelBeat = deps.clock.at(deps.clock.now() + MATCH_BEAT_MS, () => {
        session.wake();
        beat();
      });
    };
    beat();
    const stopChanges = match.onChange(() => {
      session.wake();
      if (current !== live || !match.over) return;
      // The end has its own card on the picture; a player who is elsewhere reads it at the table.
      if (!visible) closeMatch();
      else {
        resume();
        syncSlot();
      }
    });
    const stopHearing = friend?.onSay((id) => {
      if (table?.hear(id, deps.clock.now()) !== true) return;
      if (deps.talk?.() === true) deps.audio?.cue(quickSay(id)?.text === 'Quack!' ? 'duck.quack' : 'alert.toast');
      session.wake();
    });
    void session.done.then((end) => {
      cancelBeat?.();
      stopChanges();
      stopHearing?.();
      onEnd(live, end);
    });
    syncSlot();
  }

  /** Opens `match` once the slot is free for it. When it ended meanwhile, the slot stays empty. */
  async function openWhenFree(match: MatchGame, id = '', what = ''): Promise<void> {
    opening = match;
    const free = await makeRoom(id, what);
    if (opening === match) opening = undefined;
    if (!free) return;
    if (!match.over) return openMatch(match);
    const last = slot.status !== 'idle' ? slot.gameId : slot.last;
    setSlot({ status: 'idle', ...(last !== undefined ? { last } : {}) });
    deps.requestFrame();
  }

  function closeMatch(): void {
    if (pending?.match !== undefined) pending = undefined;
    else if (current?.match === undefined) return;
    const gameId = current?.gameId ?? (slot.status !== 'idle' ? slot.gameId : undefined);
    launchingSince = undefined;
    generation++;
    void stopCurrent(false);
    setSlot({ status: 'idle', ...(gameId !== undefined ? { last: gameId } : {}) });
    deps.requestFrame();
  }

  /** The match that waits for this player, for the table's "Back to the game". */
  function backToMatch(): void {
    const match = offered;
    if (match === undefined || match.over) return;
    if (current?.match === match || pending?.match === match) {
      resume();
      return;
    }
    void openWhenFree(match, `match:${match.gameId}`, 'your match');
  }

  /** Saves and stops the live game for `what`; asks first (a toast, the same again goes ahead) when it cannot be saved. */
  async function makeRoom(id: string, what: string): Promise<boolean> {
    if (slot.status !== 'idle' && slot.runtime === 'classic') return false;
    if (current !== undefined && !snapshot(current).ok && !confirmed(id, current, what)) return false;
    confirmReplace = undefined;
    const gen = ++generation;
    pending = undefined;
    if (current !== undefined) await stopCurrent(true);
    if (quitting !== undefined) await quitting.done;
    return gen === generation;
  }

  function confirmed(id: string, live: NonNullable<typeof current>, what: string): boolean {
    const now = deps.now();
    if (confirmReplace !== undefined && confirmReplace.gameId === id && confirmReplace.live === live.gameId && now <= confirmReplace.until) return true;
    confirmReplace = { gameId: id, live: live.gameId, until: now + REPLACE_CONFIRM_MS };
    toast('warning', `${live.module.meta.title} cannot be saved right now, so going to ${what} ends it. Press again to go ahead.`, `replace:${live.gameId}`, REPLACE_CONFIRM_MS);
    return false;
  }

  /** The match would spend tokens nobody agreed to: the shell is asked for the page that says so. */
  function heldBack(gameId: string, options: LaunchOptions, saved: SavedOpponent | undefined): boolean {
    const provider = deps.spends?.(gameId, saved);
    if (provider === undefined || provider === options.agreed) return false;
    deps.bus.notify({ type: 'game.opponent', gameId, ...(options.fresh === true ? { fresh: true } : {}) });
    return true;
  }

  async function launch(gameId: string, options: LaunchOptions = {}): Promise<LaunchOutcome> {
    const entry = deps.catalog.get(gameId);
    if (entry === undefined) return { ok: false, started: false, message: `There is no game "${gameId}".` };
    const why = deps.catalog.unavailable(gameId);
    if (why !== undefined) {
      toast('warning', why, `unavailable:${gameId}`);
      return { ok: false, started: false, message: why };
    }
    // A game being quit (its save still being written) is no longer in the slot for a launch.
    const inSlot = slot.status !== 'idle' && !(quitting !== undefined && quitting.gameId === slot.gameId && current === undefined && pending === undefined) ? slot : undefined;
    if (inSlot !== undefined && inSlot.gameId === gameId && inSlot.match !== true) {
      resume();
      return { ok: true, started: false };
    }
    if (inSlot !== undefined && inSlot.runtime === 'classic') {
      const message = 'A classic game has the terminal; quit it first.';
      return { ok: false, started: false, message };
    }
    // Before anything in the slot is touched: a match that spends tokens needs its cost shown first.
    if (heldBack(gameId, options, options.fresh === true ? undefined : deps.library.savedOpponent?.(gameId))) return { ok: true, started: false, asksOpponent: true };
    // A live game whose progress cannot be saved is never thrown away without asking.
    if (current !== undefined && !snapshot(current).ok) {
      const live = current;
      const now = deps.now();
      const confirmed = options.replace === true || (confirmReplace !== undefined && confirmReplace.gameId === gameId && confirmReplace.live === live.gameId && now <= confirmReplace.until);
      if (!confirmed) {
        confirmReplace = { gameId, live: live.gameId, until: now + REPLACE_CONFIRM_MS };
        const message = `${live.module.meta.title} cannot be saved right now, so starting ${entry.info.title} ends it. Launch ${entry.info.title} again to go ahead.`;
        toast('warning', message, `replace:${live.gameId}`, REPLACE_CONFIRM_MS);
        return { ok: false, started: false, needsConfirm: true, message };
      }
    }
    confirmReplace = undefined;
    const gen = ++generation;
    const replaced = inSlot?.gameId;
    pending = undefined;
    // From here on the keys are the new game's (set before the first await: a key typed right
    // behind the one that launched it is routed in the same turn).
    launchingSince = entry.runtime.kind === 'engine' ? deps.clock.now() : undefined;
    if (current !== undefined) await stopCurrent(true);
    // A quit's save must be on disk before this launch looks for one.
    if (quitting !== undefined) await quitting.done;
    if (gen !== generation) return { ok: false, started: false };
    // Asked before the launch is booked: a game never played here gets its how-to-play (FIRST_LAUNCH_OPTION).
    const firstLaunch = (deps.library.stats(gameId)?.plays ?? 0) === 0;
    // Recent only: an engine game's play is counted when its run begins on screen (begin), never for a continued run.
    deps.library.launched(gameId);
    if (entry.runtime.kind === 'classic') {
      // The hub sees nothing of a classic game's runs: its launch is the play.
      deps.library.played(gameId);
      setSlot({ status: 'running', gameId, runtime: 'classic', startedAt: deps.now() });
      void runClassic(entry);
      return { ok: true, started: true, ...(replaced !== undefined ? { replaced } : {}) };
    }
    const runtime = entry.runtime;
    setSlot({ status: 'running', gameId, runtime: 'engine', startedAt: deps.now() });
    let module: AnyGameModule;
    try {
      module = await runtime.load();
    } catch (error) {
      deps.log(`game ${gameId} failed to load: ${error instanceof Error ? error.message : String(error)}`);
      if (gen === generation) {
        launchingSince = undefined;
        setSlot({ status: 'idle', last: gameId });
      }
      toast('error', `${entry.info.title} could not load. Details are in the hub log.`, `load:${gameId}`);
      return { ok: false, started: false, message: `${entry.info.title} could not load.` };
    }
    let dropped: ContinueDropReason | undefined;
    const restore = options.fresh === true || module.deserialize === undefined ? undefined : await deps.library.loadContinue(gameId, module.meta, (why) => (dropped = why));
    if (dropped !== undefined) toast('warning', continueDropText(entry.info.title, dropped), `continue:${gameId}`);
    // The saved match is gone, and with it the opponent it named: the one of a new match may cost something.
    if (gen === generation && dropped !== undefined && heldBack(gameId, options, undefined)) {
      launchingSince = undefined;
      setSlot({ status: 'idle', last: gameId });
      return { ok: true, started: false, asksOpponent: true };
    }
    if (options.fresh === true) await deps.library.dropContinue(gameId);
    if (gen !== generation) return { ok: false, started: false };
    // The save stays on disk until the session starts from it (placed): see the file comment.
    pending = { gameId, module, ...(restore !== undefined ? { restore } : {}), ...(firstLaunch ? { firstLaunch: true as const } : {}), asked: options };
    deps.requestFrame();
    return { ok: true, started: true, ...(replaced !== undefined ? { replaced } : {}) };
  }

  async function runClassic(entry: HubGameEntry): Promise<void> {
    let outcome: ClassicOutcome;
    try {
      outcome = await deps.runClassic(entry);
    } catch (error) {
      outcome = { kind: 'spawn-error', message: error instanceof Error ? error.message : String(error) };
    }
    if (slot.status !== 'idle' && slot.gameId === entry.info.id) setSlot({ status: 'idle', last: entry.info.id });
    if (outcome.kind === 'failed') toast('error', `${entry.info.title} stopped: ${outcome.message}`, `classic:${entry.info.id}`);
    else if (outcome.kind === 'spawn-error' || outcome.kind === 'busy') toast('error', `${entry.info.title} could not start: ${outcome.message}`, `classic:${entry.info.id}`);
    deps.requestFrame();
  }

  function resume(): void {
    const s = current?.session;
    if (s === undefined) return;
    s.closeMenu();
    for (const r of HUB_PAUSE_REASONS) s.resume(r);
  }

  function handle(cmd: HubCommand): void {
    const s = current?.session;
    switch (cmd.type) {
      case 'game.launch':
        void launch(cmd.gameId, { ...(cmd.fresh === true ? { fresh: true } : {}), ...(cmd.agreed !== undefined ? { agreed: cmd.agreed } : {}) });
        return;
      case 'game.resume':
        resume();
        return;
      case 'game.menu-back':
        s?.menuBack();
        return;
      case 'game.pause':
        if (s === undefined) return;
        if ((cmd.reason ?? 'menu') === 'menu') s.openMenu();
        else s.pause(cmd.reason);
        return;
      case 'game.match':
        backToMatch();
        return;
      case 'game.quit': {
        // Also when it waits to be placed (a window that is too small): never the local game behind it.
        const match = current?.match ?? pending?.match;
        if (match !== undefined) {
          if (match.over) {
            closeMatch();
            return;
          }
          // Giving up ends the match on both computers; its end card follows.
          match.giveUp();
          // A guest hears from the host first how it ended: that is read on the picture, not behind the menu.
          if (!match.over && current?.match === match && visible) resume();
          return;
        }
        // The game in the slot is being saved to make room for a match: there is nothing to quit any more.
        if (opening !== undefined) return;
        pending = undefined;
        launchingSince = undefined;
        // A launch still loading is called off, and a launch after this one supersedes the quit.
        const gen = ++generation;
        const gameId = slot.status !== 'idle' ? slot.gameId : undefined;
        if (current !== undefined) {
          const done = stopCurrent(cmd.save === true).then(() => {
            if (quitting?.done === done) quitting = undefined;
            // Only if nothing was launched meanwhile: idle on top of a new game would hide it.
            if (gen === generation && current === undefined && pending === undefined) setSlot({ status: 'idle', ...(gameId !== undefined ? { last: gameId } : {}) });
          });
          quitting = { gameId, done };
        } else if (slot.status !== 'idle' && slot.runtime === 'engine') setSlot({ status: 'idle', last: slot.gameId });
        if (cmd.save !== true && gameId !== undefined) void deps.library.dropContinue(gameId);
        return;
      }
      case 'game.restart': {
        const live = current;
        if (live === undefined || live.match !== undefined) return;
        const before = live.restarts;
        // The pause menu's Restart row also answers the engine's own 'restart' right after this.
        queueMicrotask(() => {
          if (current === live && live.restarts === before && !live.session.ended) live.session.restart();
        });
        return;
      }
      case 'game.switch-last': {
        const here = slot.status !== 'idle' ? slot.gameId : undefined;
        const last = deps.library.lastPlayed(here);
        if (last !== undefined) void launch(last);
        else toast('info', 'No other game played yet.', 'switch-last');
        return;
      }
      case 'game.favorite':
        deps.library.setFavorite(cmd.gameId, cmd.on);
        return;
      default:
        return;
    }
  }

  return {
    slot: () => slot,
    session: () => current?.session,
    get visible() {
      return visible && current !== undefined;
    },
    get launching() {
      return launchingSince !== undefined && deps.clock.now() - launchingSince < LAUNCH_HOLD_MS;
    },
    get look() {
      return current !== undefined && wantsLook(current.module);
    },
    handle,
    launch,
    offerMatch(match) {
      offered = match;
      if (slot.status === 'idle' || current?.match !== undefined || pending?.match !== undefined) {
        void stopCurrent(false);
        openMatch(match);
        return undefined;
      }
      // A paused game goes to Continue; one that is being played, or would be lost, keeps the slot.
      const live = current;
      // One that is on its way out (quit, or saved for an earlier match) only has to finish its save.
      const leaving = live === undefined && pending === undefined && ((quitting !== undefined && quitting.gameId === slot.gameId) || opening !== undefined);
      if (leaving || (live !== undefined && slot.status === 'paused' && snapshot(live).ok)) {
        void openWhenFree(match);
        return undefined;
      }
      return deps.catalog.get(slot.gameId)?.info.title ?? slot.gameId;
    },
    closeMatch,
    pauseForJump() {
      const s = current?.session;
      if (s === undefined || s.ended) return;
      s.pause('session-jump');
      s.openMenu();
    },
    placed(rect, damaged) {
      if (pending !== undefined && rect !== undefined && rect.width > 0 && rect.height > 0) {
        const p = pending;
        pending = undefined;
        begin(p, makeRect(rect.x, rect.y, rect.width, rect.height));
        return;
      }
      const live = current;
      if (live === undefined) return;
      if (rect === undefined) {
        if (!visible) return;
        visible = false;
        live.session.pause('host');
        return;
      }
      const moved = viewport === undefined || viewport.x !== rect.x || viewport.y !== rect.y || viewport.width !== rect.width || viewport.height !== rect.height;
      if (!visible) {
        visible = true;
        viewport = rect;
        live.session.setViewport(rect);
        live.session.resume('host');
        syncSlot();
        return;
      }
      if (moved || damaged) {
        viewport = rect;
        live.session.setViewport(rect);
        if (moved) syncSlot();
      }
    },
    fenceAck(ack) {
      current?.session.fenceAck(ack);
    },
    setTheme(theme) {
      current?.session.setTheme(theme);
    },
    setReducedMotion(reduced) {
      current?.session.setReducedMotion(reduced);
    },
    menuChanged() {
      if (visible && viewport !== undefined && current?.session.menuOpen === true) current.session.setViewport(viewport);
    },
    canSuspend() {
      // A friend plays too.
      if (offered !== undefined && !offered.over) return false;
      const live = current;
      if (live === undefined) return slot.status === 'idle' || slot.runtime === 'engine';
      return snapshot(live).ok;
    },
    async settleSaves() {
      const live = current;
      const kept = live === undefined || live.match !== undefined ? undefined : save(live);
      if (kept !== undefined) {
        try {
          await dropping;
          await deps.library.saveContinue(kept);
        } catch {
          // The one who asks says what cannot be saved: no toast beside it.
          settling = true;
          if (current === live) handle({ type: 'game.quit', save: true });
        }
      }
      if (quitting !== undefined) await quitting.done;
      settling = false;
      return (await deps.library.retrySaves()).map((id) => deps.catalog.get(id)?.info.title ?? id);
    },
    async shutdown() {
      pending = undefined;
      generation++;
      const saved = await stopCurrent(true);
      // A quit's save still being written must land before the hub exits.
      if (quitting !== undefined) await quitting.done;
      return { saved };
    },
  };
}
