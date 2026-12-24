/**
 * The hub's composition root (`ducky hub`, hub.md §14): builds every service, binds the socket (the
 * bind is the singleton check, before the terminal is touched), opens the terminal and runs the
 * shell with the game slot, the preview, the session registry and the IPC server until the user
 * quits, a client asks for a quit or restart, or a signal arrives. The terminal always comes back.
 *
 * Startup: paths → home → log → terminal checks (a TTY that can show the hub: not TERM=dumb, not
 * CI, DEC-22) → runner and window chain → socket (a second hub sends `focus` to the first and exits
 * HUB_DUPLICATE_EXIT_CODE, or 0 in its own window) → signal listeners and housekeeping (temp-file
 * leftovers, expired raise requests) → own window (resolved in the background: `ps`, and osascript
 * on macOS Ghostty, never delay the bind) → settings, library, registries, sessions → terminal →
 * display (presenter + UI) → shell, game host, preview → IPC answers → `--section` / `--game`.
 * Everything after the bind runs inside one try/finally, so a failure anywhere (the terminal cannot
 * go raw, a store cannot open) still answers waiting clients 'shutting-down' and frees the socket.
 *
 * Closing is final. A signal can arrive at any point of the startup: before the terminal is opened
 * (an early listener records it and nothing is opened), while it is probed (its exit hooks restore
 * it), or while the display is built. From then on nothing more is built or drawn: the startup
 * checks `exitReason` after every step that waits, and a presenter attached after the restore is
 * stopped by the session before it writes a byte (Phase 1 audit RT-01).
 *
 * Shutdown: the moment an exit is asked (quit, restart, signal) the server answers new requests
 * 'shutting-down' (the endpoint stays bound, so no second hub starts while this one saves) and a
 * classic child is told to end; then save the live game to Continue, wait for the classic child,
 * stop runners, dispose the presenter, restore the terminal, close the server, stop the registry,
 * flush settings, library and log. A crash writes one synchronous `hub crashed:` line to the log.
 */

import { existsSync } from 'node:fs';

import type { DuckFace, Theme, ThemeTokens } from '../engine/contracts/index.js';
import { frameClock } from '../engine/loop/index.js';
import { signalExitCode } from '../engine/app/index.js';
import { DEFAULT_KEYMAPS, controlsFor, withGameScheme } from '../engine/input/index.js';
import { createNodeTermIO, exitSignals, fingerprintEnvironment, nodeProcess, openTerminal, passiveReason, type DuckyTerminalSession, type ExitSignal, type OpenTerminalOptions, type ProcessLike } from '../engine/term/index.js';
import type { TermIO } from '../engine/contracts/index.js';
import { legacyCliPath } from '../commands/classic.js';
import type { CommandContext } from '../commands/io.js';
import type { HubArgs } from '../commands/router.js';
import { GAME_ACHIEVEMENTS } from '../games/achievements.js';
import { hubBuiltins } from '../games/catalog.js';
import { builtinTheme, h, tokensFor } from '../tui/index.js';
import { createAchievements, type AchievementsFile, type HubAchievements } from './achievements/index.js';
import { HubShell, SHELL_KEYMAPS, createHubPauseOverlay, paidOpponent, type PauseMenuStatus } from './app/index.js';
import { createHubAudio } from './audio/index.js';
import { ClassicRunner, nodeClassicDeps, processStdin, type ClassicDeps, type ClassicHost } from './classic/index.js';
import type { CommandRunner, GameSlot, HubBus, HubRegistries, HubServices, RequestBody, SelfTarget, SessionSummary, SessionView } from './contracts/index.js';
import { HUB_APP_ID, HUB_RESTART_EXIT_CODE, HUB_WINDOW_TITLE, IPC_TIMEOUTS, TOAST_TTL_MS, capSessionSummaries, createHubBus, pickTerminalEnv, projectName, toSessionSummary } from './contracts/index.js';
import { HUB_DUPLICATE_EXIT_CODE } from './contracts/ipc.js';
import { fullTerminalProblem } from './contracts/open.js';
import { createHubCatalog } from './catalog.js';
import { createHubDisplay, type HubDisplay } from './display.js';
import { HUB_EXIT_DRAIN_MS, HUB_EXIT_SLOW_STEP_MS, describeDrain, drainWithin } from './exit-drain.js';
import { runnerForEnv } from './fake-runner.js';
import { createDuckLink, createDuckProgress, type DuckFile, type DuckProgress } from './duck/index.js';
import { createGameHost, type GameHost } from './game-host.js';
import { matchGame } from './match.js';
import { cleanupTempFiles, createAtomicWriter, createLogWriter, currentUid, ensureHome, homeEnvOf, homeWarningOf, openSettingsStore, pathsFor, writeCrashLineSync, type FileSettingsStore } from './home/index.js';
import { createIpcHandler, slotSummary, terminalNameOf } from './ipc-handler.js';
import { HubOpError, callHub, startHubServer, type CallHubOptions, type HubRequestHandler } from './ipc/index.js';
import { openGameLibrary, type HubGameLibrary } from './library.js';
import { lanNoticeListener } from './net/hub-notices.js';
import { createLazyLanService } from './net/lazy.js';
import { createPreviewHost, type PreviewHost } from './preview.js';
import { createQualityLink } from './quality.js';
import { registerBuiltinProviders, stopAllProviderProcesses } from '../providers/index.js';
import { createHubProviders, openUsageStore, usageFilePath, type UsageStore } from './providers/index.js';
import { createHubRegistries } from './registries.js';
import { importLegacyHome, legacyHomeOf, openAchievementsStore, openDuckStore, type LegacyImportResult, type StoreFile } from './store/index.js';
import { attachSessionCommands, createAlertDispatcher, createSessionRegistry, type HubSessionRegistry } from './sessions/index.js';
import { createLinuxNotifier, createNodeRunner, createWindowChain, createWinNotifier, hubTerminalFacts, pruneRaiseRequests, rememberScreen, resolveSelfTarget } from './windows/index.js';

/** What tests may replace. */
export interface HubMainOptions {
  readonly io?: TermIO;
  readonly runner?: CommandRunner;
  /** Presenter writer (default 'worker'). */
  readonly writer?: 'worker' | 'inline';
  /**
   * Where signal, exit and crash hooks go (default: the real process). Tests pass a fake to send
   * signals without touching the test runner's own process.
   */
  readonly process?: ProcessLike;
  /** The plug-in registries (default `createHubRegistries()`: the built-ins). */
  readonly registries?: HubRegistries;
  /**
   * The classic runner's process side: how the child is spawned and guarded, and the stdin it pauses
   * (default: the real process, src/hub/classic/node.ts). Tests pass a fake child.
   */
  readonly classic?: { readonly deps: ClassicDeps; readonly stdin: ClassicHost['stdin'] };
  /**
   * Called once, when the shell is composed and about to draw, with the pieces this function built
   * and wired. Tests drive and watch the real composition through it; nothing else uses it.
   */
  readonly onComposed?: (parts: HubParts) => void;
  /**
   * How long the file work after the terminal restore may take (default HUB_EXIT_DRAIN_MS): the
   * socket, the session registry, the stores, the log. Tests shorten it.
   */
  readonly exitDrainMs?: number;
}

/** The pieces `runHubMain` built and wired (`HubMainOptions.onComposed`). */
export interface HubParts {
  readonly bus: HubBus;
  readonly games: GameHost;
  readonly preview: PreviewHost;
  readonly sessions: HubSessionRegistry;
  readonly settings: FileSettingsStore;
  readonly display: HubDisplay;
  /** What the pause menu shows (the clock, the duck's line, the session that needs you). */
  readonly pauseStatus: () => PauseMenuStatus;
  /** The duck's progression (XP, levels, reactions; its `onEvent` carries the level-up cue). */
  readonly duck: DuckProgress;
  readonly achievements: HubAchievements;
}

type ExitReason = 'quit' | 'restart' | 'signal' | 'error';

/** How long after the first frame the hub says that 0.2 progress came along (the shell must be listening). */
export const IMPORT_NOTICE_DELAY_MS = 600;

/** How long the player's Quit waits for the saves before it goes ahead: a disk that hangs does not keep the hub. */
export const QUIT_SAVE_WAIT_MS = 2_000;

/** How often the hub prunes expired raise requests (`run/raise/`) while it runs. */
export const RAISE_PRUNE_INTERVAL_MS = 5 * 60_000;

/** Directories whose atomic-write leftovers the hub removes at start (`run/` is the server's). */
export const TEMP_CLEANUP_DIRS = ['sessions', 'store', 'saves'] as const;

/**
 * The terminal options the hub opens its session with: the hub's clock, title and log, its signal
 * handler, and the terminal profiles of the registry (built-ins plus any a plug-in registered, O11),
 * so a registered profile names the terminal and its quirks shape the caps.
 */
export function hubTerminalOptions(deps: {
  readonly registries: Pick<HubRegistries, 'terminals'>;
  readonly clock: NonNullable<OpenTerminalOptions['clock']>;
  readonly log: (message: string) => void;
  readonly onSignal: (signal: ExitSignal) => boolean;
  readonly process?: ProcessLike;
}): OpenTerminalOptions {
  return {
    clock: deps.clock,
    title: HUB_WINDOW_TITLE,
    log: deps.log,
    profiles: deps.registries.terminals.list(),
    onSignal: deps.onSignal,
    ...(deps.process !== undefined ? { process: deps.process } : {}),
  };
}

/**
 * Active play time of the game in the slot: it counts only while the game runs (a pause, a session
 * jump or a classic child's menu stops it), and starts again from zero for every new game. Fed
 * every `game.changed` notice.
 */
export interface PlayClock {
  /** The slot after a change. */
  onSlot(slot: GameSlot): void;
  /** Milliseconds played in the current game (0 when idle). */
  playedMs(): number;
}

/** A PlayClock on `now` (epoch ms). */
export function createPlayClock(now: () => number): PlayClock {
  let game = '';
  let played = 0;
  let since: number | undefined;
  return {
    onSlot(slot) {
      const t = now();
      const key = slot.status === 'idle' ? '' : `${slot.gameId}@${slot.startedAt}`;
      if (since !== undefined) played += Math.max(0, t - since);
      since = undefined;
      if (key !== game) {
        game = key;
        played = 0;
      }
      if (slot.status === 'running') since = t;
    },
    playedMs() {
      if (game === '') return 0;
      return played + (since !== undefined ? Math.max(0, now() - since) : 0);
    },
  };
}

/**
 * A second `ducky hub` found one running: asks it to come to the front, with the time a focus may
 * take (osascript, or a first Automation prompt: IPC_TIMEOUTS.focusMs, as `ducky open` allows).
 * 0 when it answered, and also when it took the request but is still busy raising its window (a
 * timeout after a connect: the hub is there, so this window has nothing to show); 1 when it could
 * not be reached or refused.
 */
export async function focusRunningHub(
  body: RequestBody<'focus'>,
  target: Pick<CallHubOptions, 'paths' | 'owner'>,
  err: (line: string) => void,
  timeoutMs: number = IPC_TIMEOUTS.focusMs,
): Promise<number> {
  const call = await callHub('focus', body, { ...target, timeoutMs });
  if (call.kind === 'ok') return 0;
  if (call.kind === 'error' && call.code === 'timeout') {
    err('ducky hub: another hub is running; it is still bringing its window to the front.');
    return 0;
  }
  err(`ducky hub: another hub is running but did not answer (${call.kind === 'error' ? call.message : call.reason}).`);
  return 1;
}

/** Runs the hub; resolves to the process exit code (HUB_RESTART_EXIT_CODE asks the launcher to restart it). */
export async function runHubMain(args: HubArgs, ctx: CommandContext, options: HubMainOptions = {}): Promise<number> {
  const uid = currentUid();
  const platform = ctx.platform;
  const host = { env: ctx.env, platform, ...(uid !== undefined ? { uid } : {}) };
  const paths = pathsFor(host);
  const owner = { platform, ...(uid !== undefined ? { uid } : {}) };
  const homeWarning = homeWarningOf(homeEnvOf(host));
  if (homeWarning !== undefined) ctx.io.err(homeWarning);
  // A terminal that cannot show the hub is refused before anything is created, bound or written:
  // one plain line, no escape sequence (DEC-22).
  const io = options.io ?? createNodeTermIO();
  const passive = passiveReason(fingerprintEnvironment(io));
  if (passive === 'not-a-tty') {
    ctx.io.err('ducky hub needs an interactive terminal (stdin and stdout must be a TTY). Run `ducky open` to open it in a window.');
    return 1;
  }
  const refused = fullTerminalProblem(passive);
  if (refused !== undefined) {
    ctx.io.err(refused);
    return 1;
  }
  const home = await ensureHome(paths, owner);
  if (!home.ok) {
    ctx.io.err(`ducky hub: ${paths.home} is not usable:\n  ${home.problems.join('\n  ')}`);
    return 1;
  }
  const log = createLogWriter({ path: paths.hubLog });
  const logLine = (message: string): void => log.info(message);
  if (homeWarning !== undefined) log.warn(homeWarning);
  const proc = options.process ?? nodeProcess();

  const runner = options.runner ?? runnerForEnv(ctx.env, () => createNodeRunner({ platform }));
  const writer = createAtomicWriter({ platform });
  const registries = options.registries ?? createHubRegistries();
  const chain = createWindowChain({ platform, env: ctx.env, runner, now: Date.now, log: logLine, adapters: registries.windowAdapters, builtins: { raise: { dir: paths.raise, writer } } });
  // The hub's own window before anything is resolved: the bind (the singleton check) must not wait for
  // `ps` or osascript, and a duplicate hub must not run them at all.
  const envSelf: SelfTarget = { agent: 'ducky', id: 'hub', pid: process.pid, windowTitle: HUB_WINDOW_TITLE, appId: HUB_APP_ID, env: pickTerminalEnv(ctx.env), cwd: ctx.cwd };

  // The socket first: binding it is the singleton check, and nothing may touch the terminal before.
  let impl: HubRequestHandler | undefined;
  let markReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  let exitReason: ExitReason | undefined;
  const late = <K extends keyof HubRequestHandler>(key: K): HubRequestHandler[K] =>
    (async (req: never, info: never) => {
      await ready;
      // Asked to exit (or never got going): a client then waits for this hub to go and starts a new one.
      if (impl === undefined || exitReason !== undefined) throw new HubOpError('shutting-down', 'The hub is closing.');
      return (impl[key] as (r: never, i: never) => unknown)(req, info);
    }) as HubRequestHandler[K];
  const handler: HubRequestHandler = { focus: late('focus'), open: late('open'), pause: late('pause'), status: late('status'), sessionsChanged: late('sessionsChanged'), restart: late('restart'), quit: late('quit') };
  // Until the server exists, an exit request is only recorded (the startup then stops at the next step).
  let requestExit: (reason: ExitReason) => void = (reason) => {
    exitReason ??= reason;
  };

  // From here on a signal ends the hub cleanly (socket and hub.json removed, exit 128+n) even before
  // the terminal is opened; the terminal session's own hooks take over once it opens.
  let signal: ExitSignal | undefined;
  const onSignal = (s: ExitSignal): void => {
    signal ??= s;
    requestExit('signal');
  };
  const earlyListeners = exitSignals(proc.platform).map((s) => {
    const listener = (): void => onSignal(s);
    proc.on(s, listener);
    return (): void => void proc.removeListener(s, listener);
  });
  const dropEarlyListeners = (): void => {
    for (const drop of earlyListeners.splice(0)) drop();
  };
  // A crash cannot wait for the log's queue: one synchronous line, so it can be diagnosed.
  const onCrash = (error: unknown): void => writeCrashLineSync(paths.hubLog, error);
  proc.on('uncaughtExceptionMonitor', onCrash);
  const dropHooks = (): void => {
    dropEarlyListeners();
    proc.removeListener('uncaughtExceptionMonitor', onCrash as (...args: unknown[]) => void);
  };

  const start = await startHubServer({
    paths,
    platform,
    version: ctx.version,
    handler,
    writer,
    ...(uid !== undefined ? { uid } : {}),
    identity: { title: HUB_WINDOW_TITLE, appId: HUB_APP_ID, terminal: hubTerminalFacts(envSelf) },
    log: (level, message) => log.log(level, message),
    onShutdownRequested: (reason) => requestExit(reason),
  });
  if (start.kind === 'duplicate') {
    if (signal !== undefined) {
      dropHooks();
      await log.close();
      return signalExitCode(signal);
    }
    const body = { from: args.from ?? 'shell', ...(args.session !== undefined ? { session: args.session } : {}), ...(args.game !== undefined ? { game: args.game } : {}) } as const;
    const status = await focusRunningHub(body, { paths, owner }, (line) => ctx.io.err(line));
    dropHooks();
    await log.close();
    // Handed over: `ducky open` running this hub inline reports "open in another window" for it. A
    // hub window just closes (0).
    return status === 0 && !args.window ? HUB_DUPLICATE_EXIT_CODE : status;
  }
  if (start.kind === 'failed') {
    dropHooks();
    ctx.io.err(`ducky hub: ${start.message}${start.problems !== undefined && start.problems.length > 0 ? `\n  ${start.problems.join('\n  ')}` : ''}`);
    await log.close();
    return 1;
  }
  const server = start.server;
  const startedAt = Date.now();
  log.info('hub started', { version: ctx.version, pid: process.pid, terminal: envSelf.env.TERM_PROGRAM ?? 'unknown' });

  let finish: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  let classic: ClassicRunner | undefined;
  requestExit = (reason) => {
    if (exitReason !== undefined) return;
    exitReason = reason;
    // From now on new requests are answered 'shutting-down' (the client waits for this hub to go, then
    // launches a new one) instead of being dropped mid-save, and a classic child is told to end.
    server.beginClose(reason, reason === 'signal' ? signal : undefined);
    if (classic !== undefined) void classic.close().catch(() => undefined);
    finish();
  };
  /** An exit was asked while the startup waited: build and draw nothing more. */
  const closing = (): boolean => exitReason !== undefined;
  // Asked to exit while the socket was bound: close it like any other exit.
  if (exitReason !== undefined) server.beginClose(exitReason, exitReason === 'signal' ? signal : undefined);
  // Raise requests nobody picked up go now and every few minutes (unref'd: never keeps the process).
  const pruneRaise = (): void => void pruneRaiseRequests(paths.raise, Date.now()).catch(() => undefined);
  const raiseTimer = setInterval(pruneRaise, RAISE_PRUNE_INTERVAL_MS);
  raiseTimer.unref?.();
  if (platform === 'win32') void rememberScreen(chain.context, paths.screen, writer).catch(() => undefined);

  // Resolved in the background; focusSelf waits for it (and copes with a target it could not find).
  const selfTarget: Promise<SelfTarget> = resolveSelfTarget({ pid: process.pid, env: ctx.env, ctx: chain.context, cwd: ctx.cwd }).catch((error: unknown) => {
    log.warn(`could not resolve the hub's own window: ${error instanceof Error ? error.message : String(error)}`);
    return envSelf;
  });
  // On Linux the process tree may name the terminal where the variables do not (windows/self.ts).
  let hubTerminal = terminalNameOf(envSelf);
  void selfTarget.then((self) => {
    const named = terminalNameOf(self);
    if (named === undefined || named === hubTerminal) return;
    hubTerminal = named;
    log.info('hub window', { terminal: named });
  });

  const cleanups: (() => void)[] = [];
  let settings: FileSettingsStore | undefined;
  let library: HubGameLibrary | undefined;
  let sessions: HubSessionRegistry | undefined;
  /** LAN play leaving (set when the shell is torn down): goodbyes sent, the UDP port closed. */
  let lanClosed: Promise<void> | undefined;
  let term: DuckyTerminalSession | undefined;
  let display: HubDisplay | undefined;
  let shutdownGames: (() => Promise<{ readonly saved: boolean }>) | undefined;
  let providerUsage: UsageStore | undefined;
  let duckFile: StoreFile<DuckFile> | undefined;
  let achievementsFile: StoreFile<AchievementsFile> | undefined;
  let stopAudio: (() => Promise<void>) | undefined;
  let code = 0;

  /** Builds the display, the shell and the game slot on the open terminal; runs until an exit. */
  const runShell = async (session: DuckyTerminalSession, settingsStore: FileSettingsStore, gameLibrary: HubGameLibrary, sessionRegistry: HubSessionRegistry, clock: ReturnType<typeof frameClock>, duck: DuckProgress, achievementsStore: StoreFile<AchievementsFile>, imported: LegacyImportResult): Promise<void> => {
    session.enter();
    const theme = (): Theme => registries.themes.get(settingsStore.get().theme) ?? builtinTheme(settingsStore.get().theme);
    const keymaps = new Map([...DEFAULT_KEYMAPS, ...SHELL_KEYMAPS].map((m) => [m.context, m]));
    const d = await createHubDisplay({
      term: session,
      io,
      clock: () => clock.now(),
      now: Date.now,
      tokens: (caps): ThemeTokens => tokensFor(theme(), caps.colorDepth),
      reducedMotion: () => settingsStore.get().reduceMotion,
      mouse: () => settingsStore.get().mouse,
      keymap: (c) => keymaps.get(c),
      writer: options.writer ?? 'worker',
      log: logLine,
    });
    display = d;
    // A signal or a quit while the display was built: the terminal is already back (or going back).
    if (closing()) return;

    const bus = createHubBus({ onError: (error) => log.error(`bus: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`) });
    const classicAvailable = legacyCliPath(ctx.self, existsSync) !== undefined;
    const catalog = createHubCatalog({ builtins: hubBuiltins(ctx.env), games: registries.games, caps: () => d.caps(), classicAvailable });
    const preview = createPreviewHost({
      catalog,
      clock,
      display: { surface: () => d.root(), present: () => d.compose(), get backpressure() { return d.backpressure; } },
      theme: () => d.tokens(),
      reducedMotion: () => settingsStore.get().reduceMotion,
      dwellMs: () => settingsStore.get().preview.dwellMs,
      requestFrame: () => d.request(),
      log: logLine,
    });
    cleanups.push(() => preview.stop());

    // Sound (src/hub/audio): one port for the hub and the game in the slot. Its player opens in the
    // background; whatever fails there, the hub only gets quieter. Previews get no port: silent.
    const audio = createHubAudio({
      env: ctx.env,
      platform,
      isTTY: true,
      sinks: registries.audioSinks,
      settings: settingsStore,
      bus,
      shelfOf: (id) => catalog.get(id)?.info.shelf,
      writeRaw: (bytes) => d.writeRaw(bytes),
      home: paths.home,
      log: logLine,
    });
    stopAudio = () => audio.dispose();
    cleanups.push(() => void audio.dispose());

    const titleOf = (id: string): string => catalog.get(id)?.info.title ?? id;
    // Achievements listen to the game host and the LAN results; what earlier numbers prove is credited here.
    const achievements = createAchievements({
      store: achievementsStore,
      games: () => catalog.entries.map((e) => e.info),
      sets: GAME_ACHIEVEMENTS,
      duck,
      library: gameLibrary,
      onUnlock: (achievement, gameTitle) => bus.notify({ type: 'achievement.unlocked', achievement, gameTitle }),
      now: Date.now,
      log: logLine,
    });
    cleanups.push(() => achievements.dispose());
    const playClock = createPlayClock(Date.now);
    /** How long a match with a friend still waits for this player. */
    const matchPause = (): { readonly leftMs?: number } => {
      const left = lanService.snapshot().table?.seats.find((x) => x.you)?.pauseLeftMs;
      return left !== undefined ? { leftMs: left } : {};
    };
    const status = (): PauseMenuStatus => {
      const slot = games.slot();
      const here = slot.status !== 'idle' ? slot.gameId : undefined;
      const last = gameLibrary.lastPlayed(here);
      return {
        sessions: sessionRegistry.list().map((v) => ({ key: v.key, project: projectName(v.record.cwd), state: v.shown })),
        ...(last !== undefined ? { lastGame: titleOf(last) } : {}),
        // Active time only: the clock stops while the game is paused (this menu is a pause).
        ...(slot.status !== 'idle' ? { playedMs: playClock.playedMs() } : {}),
        muted: settingsStore.get().audio.muted,
        ...(slot.status !== 'idle' && slot.match === true ? { match: matchPause() } : {}),
      };
    };
    const classicRunner = new ClassicRunner(
      {
        terminal: session,
        stdin: options.classic?.stdin ?? processStdin,
        quiesce: async () => {
          preview.stop();
          await d.quiesce();
        },
        afterResume: async () => {
          await d.revive();
        },
        writeRaw: (text) => io.write(text),
      },
      options.classic?.deps ?? nodeClassicDeps(),
    );
    classic = classicRunner;
    // AI opponents (O1, D9): the built-in providers join the registry the way a plugin's would, and
    // one service feeds the Providers section, a game's Options and the seats of a new match. Their
    // CLIs run in the empty `ai/` directory, marked DUCKY_INTERNAL; nothing is started until a
    // screen asks for a check or a match against a provider begins.
    cleanups.push(registerBuiltinProviders(registries.providers, { env: ctx.env, cwd: paths.ai, platform, version: ctx.version, log: logLine }));
    const usage = await openUsageStore({ file: usageFilePath(paths.store, platform), writer, now: Date.now, log: logLine });
    providerUsage = usage;
    const providers = createHubProviders({ registry: registries.providers, settings: settingsStore, bus, usage, now: Date.now, log: logLine });
    cleanups.push(() => {
      providers.dispose();
      stopAllProviderProcesses();
    });
    /** The player's duck as it sits at the table, here and on a friend's screen. */
    const duckFace = (): DuckFace => {
      const { breed, stageId, wear } = duck.view();
      return { breed, stage: stageId, wear };
    };
    const games = createGameHost({
      catalog,
      library: gameLibrary,
      bus,
      clock,
      now: Date.now,
      root: () => d.root(),
      present: () => d.compose(),
      backpressure: () => d.backpressure,
      input: d.gameInput,
      caps: () => d.caps(),
      theme: () => d.tokens(),
      reducedMotion: () => settingsStore.get().reduceMotion,
      talk: () => settingsStore.get().opponents.talk,
      duck: duckFace,
      mouse: () => settingsStore.get().mouse.enabled,
      // Ctrl+K in the pause menu: the menu has the keys then, so it hands the hub-global action over
      // and the shell opens the command palette on top of the paused game (as Ctrl+K does anywhere).
      overlay: createHubPauseOverlay(bus, { status, onHubAction: (action) => void d.ui.fire(action) }),
      // The ladder's pixel-mode and colour rungs act on the hub's screen through the quality link.
      ladder: (meta) => quality.ladder(meta),
      // Logged: a rung change sets the frame cap (64 KiB at 30 fps, more at 20 or 15), so a large
      // frame in a recording can be checked against the cap in force when it was sent.
      onQuality: (rung, why) => {
        quality.onQuality(rung);
        logLine(`quality: ${rung.fps} fps, ${rung.pixelMode}, ${rung.colorDepth}/${rung.rgbBits}${why !== undefined ? ` (${why})` : ''}`);
      },
      runClassic: (entry) => (entry.runtime.kind === 'classic' ? classicRunner.run({ legacyId: entry.runtime.legacyId, self: ctx.self, env: ctx.env, cwd: ctx.cwd, title: entry.info.title }) : Promise.resolve({ kind: 'spawn-error', message: 'not a classic game' })),
      requestFrame: () => d.request(true),
      log: logLine,
      audio: audio.game,
      seating: (gameId, module, saved) => providers.seat(gameId, module, saved),
      spends: (gameId, saved) => paidOpponent(catalog.get(gameId), settingsStore.get().opponents, providers.list(), saved)?.provider,
      achievements,
      // A finished run is booked by the duck's progression; what it earned joins the result toast.
      onResult: (run) => {
        const earned = duck.gameResult(run);
        return { xp: earned.xp, coins: earned.coins, ...(earned.note !== undefined ? { note: earned.note } : {}) };
      },
      // The player's controls per game; a switch in the pause menu is remembered.
      controls: {
        choice: (gameId) => controlsFor(settingsStore.get().controls, gameId),
        chose: (gameId, scheme) => settingsStore.update({ controls: withGameScheme(settingsStore.get().controls, gameId, scheme) }),
      },
    });
    const quality = createQualityLink({ caps: () => d.caps(), apply: (rung) => d.setQuality(rung), slot: () => games.slot(), visible: () => games.visible, current: () => games.session()?.quality });
    shutdownGames = () => games.shutdown();
    cleanups.push(d.onFenceAck((ack) => games.fenceAck(ack)));
    cleanups.push(sessionRegistry.subscribe(() => games.menuChanged()));

    let overlayOpen = false;
    d.routing({
      game: () => {
        const slot = games.slot();
        const onScreen = games.visible;
        const menuOpen = slot.status === 'paused' && slot.menuOpen === true;
        return { onScreen, hasFocus: onScreen && (slot.status === 'running' || menuOpen), rect: onScreen && slot.status !== 'idle' ? slot.viewport : undefined, launching: games.launching, look: onScreen && slot.status === 'running' && games.look && settingsStore.get().controls.mouseLook };
      },
      overlayOpen: () => overlayOpen,
    });
    d.afterPaint((paint) => {
      const gameRect = paint.slots.get('game');
      games.placed(gameRect, gameRect !== undefined && paint.damagedSlots.has('game'));
      // The game came on screen, left it or ended: its rung applies only while it draws.
      quality.sync();
      preview.placed(paint.slots.get('preview'), d.root());
    });

    // LAN play: the one part of the hub that opens a network socket, and only while it is on in
    // Settings (off by default). A jump to a session pauses a LAN match as "away".
    // The network code itself is imported only once LAN play is on (most hubs never load it).
    let matchNote: string | undefined;
    const lanService = createLazyLanService({ paths, settings: settingsStore, clock, version: ctx.version, platform, env: ctx.env, writer, log: logLine, gameCatalog: () => registries.games.list(),
      // Friends see it across the table, as this player sees theirs.
      duck: { face: duckFace, subscribe: (listener) => duck.subscribe(listener) },
      // A match with a friend counts like a local one; its end card says what it earned.
      onResult: (r) => {
        // Without the scores: they are the rounds of this one match, no best to beat.
        const { scores: _scores, ...result } = r.result;
        matchNote = duck.gameResult({ gameId: r.gameId, result, player: r.localSeat, ...(r.rating !== undefined ? { rating: r.rating } : {}) }).note;
        bus.notify({ type: 'game.result', gameId: r.gameId, outcome: r.outcome, quiet: true, summary: `${r.title} with a friend: ${r.outcome === 'win' ? 'you won' : r.outcome === 'loss' ? 'you lost' : 'a draw'}` });
        achievements.lanResult(r);
      },
      // A match opens on the game's own screen, on both computers at once.
      onMatch: (match) => {
        matchNote = undefined;
        const leave = (): void => {
          games.closeMatch();
          bus.command({ type: 'hub.show', section: 'multiplayer' });
        };
        const busy = games.offerMatch(matchGame(match, { giveUp: () => lanService.forfeit(), leave, note: () => matchNote }));
        if (busy !== undefined) lanService.noteLocalGame(busy);
      },
    });
    // Leaving starts with the other cleanups, so friends read "quit" while the files are saved.
    cleanups.push(() => void (lanClosed = lanService.close().catch(() => undefined)));
    // A match that is not on screen, or is paused, is held.
    cleanups.push(bus.onNotice(lanNoticeListener(lanService, titleOf)));
    void lanService.open().catch((error: unknown) => logLine(`lan: ${error instanceof Error ? error.message : String(error)}`));

    const services: HubServices = {
      lan: lanService,
      version: ctx.version,
      platform,
      catalog,
      sessions: sessionRegistry,
      settings: settingsStore,
      bus,
      library: gameLibrary,
      achievements,
      themes: registries.themes,
      windows: chain,
      gameSlot: () => games.slot(),
      preview: () => preview.info(),
      now: Date.now,
    };

    // The player's own Quit loses no game without a word: it waits for the saves, and asks when one
    // cannot be written. A disk that keeps it waiting does not keep the hub (exit-drain.ts has its limit too).
    let settling = false;
    const quit = async (lose: boolean): Promise<void> => {
      if (!lose) {
        if (settling) return;
        settling = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<readonly string[]>((resolve) => (timer = setTimeout(() => resolve([]), QUIT_SAVE_WAIT_MS)));
        const titles = await Promise.race([games.settleSaves().catch(() => []), late]);
        clearTimeout(timer);
        settling = false;
        if (titles.length > 0) {
          bus.notify({ type: 'hub.unsaved', titles });
          return;
        }
      }
      requestExit('quit');
    };

    // ─── Bus: the host's half of the commands, and notices to everyone else ──────────────────────
    cleanups.push(
      bus.onCommand((cmd) => {
        if (cmd.type.startsWith('game.')) games.handle(cmd);
        else if (cmd.type === 'preview.set') preview.set(cmd.gameId);
        else if (cmd.type === 'settings.update') settingsStore.update(cmd.patch);
        else if (cmd.type === 'hub.quit' && cmd.confirmed === true) void quit(cmd.lose === true);
      }),
    );
    cleanups.push(attachSessionCommands({ bus, registry: sessionRegistry, pauseForJump: () => games.pauseForJump(), now: Date.now }));
    // The agent link: the duck reacts to sessions that need you, finish or trip, and a prompt jump
    // back pays its Prompt Return. What the duck has to say reaches the shell as a toast; its
    // level-up cue is on `duck.onEvent` for the audio port.
    const duckLink = createDuckLink({ registry: sessionRegistry, progress: duck, now: Date.now });
    cleanups.push(() => duckLink.dispose());
    cleanups.push(
      duck.onEvent((event) => {
        if (event.type === 'toast') bus.notify({ type: 'toast', toast: { id: event.id, level: event.level, text: event.text, createdAt: Date.now(), ttlMs: TOAST_TTL_MS } });
        else if (event.type === 'cue') audio.levelUp();
      }),
    );
    let focused: boolean | undefined;
    // Over SSH the notification would come up on the wrong computer: the bell reaches the right one.
    const desktop =
      platform === 'win32' ? createWinNotifier(chain.context)
      : platform === 'linux' && !d.caps().env.isSsh ? createLinuxNotifier(chain.context, () => audio.bell())
      : undefined;
    const alerts = createAlertDispatcher({
      ...(desktop !== undefined ? { desktop } : {}),
      registry: sessionRegistry,
      settings: () => settingsStore.get().notifications,
      protocols: () => d.caps().notifications,
      focused: () => focused,
      playing: () => {
        const slot = games.slot();
        return slot.status === 'running' ? slot.runtime : undefined;
      },
      // A bare bell goes through the sound's bell gate (no bell on top of an alert sound that plays).
      writeRaw: (bytes) => (bytes === '\x07' ? audio.bell() : d.writeRaw(bytes)),
      // A classic child owns the TTY and the presenter is stopped: the bell goes to the TTY itself.
      bell: () => io.write('\x07'),
      now: Date.now,
    });
    cleanups.push(() => alerts.dispose());
    cleanups.push(
      settingsStore.subscribe((next, prev) => {
        if (next.theme !== prev.theme || next.reduceMotion !== prev.reduceMotion) {
          d.refreshTheme();
          preview.setTheme(d.tokens());
          preview.setReducedMotion(next.reduceMotion);
          games.setTheme(d.tokens());
          games.setReducedMotion(next.reduceMotion);
        }
        bus.notify({ type: 'settings.changed', settings: next });
        if (next.theme !== prev.theme) bus.notify({ type: 'theme.changed', theme: next.theme });
        d.request();
      }),
    );
    cleanups.push(
      d.onHubEvent((event) => {
        if (event.type === 'focus') {
          focused = event.focused;
          if (event.focused) preview.resume('focus');
          else preview.pause('focus');
          // An unfocused hub stops polling `claude agents --json` (the registry's own policy).
          sessionRegistry.setFocused(event.focused);
          bus.notify({ type: 'focus', focused: event.focused });
        }
      }),
    );
    let lastStatus = '';
    cleanups.push(
      bus.onNotice((n) => {
        if (n.type === 'game.changed') {
          const slot = n.slot;
          playClock.onSlot(slot);
          if (slot.status === 'idle') preview.resume('host');
          else preview.pause('host');
          d.setBudget(slot.status === 'running' && slot.runtime === 'engine');
          quality.sync();
          // Held alerts (notifications.whilePlaying off, a classic game's desktop notice) go out once
          // nothing runs: a pause, the end of a game, or a classic child that exited.
          if (slot.status !== 'running') alerts.releaseHeld();
          const summary = slotSummary(slot);
          const key = JSON.stringify(summary);
          if (key !== lastStatus) {
            lastStatus = key;
            server.publish({ v: 1, event: 'game-changed', game: summary });
          }
          d.request(true);
        } else if (n.type === 'sessions.changed') {
          const list = sessionRegistry.list();
          server.publish({ v: 1, event: 'sessions-changed', counts: sessionRegistry.counts(), ...capped(list) });
        }
      }),
    );

    impl = createIpcHandler({
      version: ctx.version,
      pid: process.pid,
      startedAt,
      bus,
      games,
      catalog,
      sessions: sessionRegistry,
      focusSelf: async () => chain.focusSelf(await selfTarget),
      get terminal() {
        return hubTerminal;
      },
      requestExit: (reason) => requestExit(reason),
      log: logLine,
    });
    markReady();

    // A dialog over the picker (help, options, the palette, a confirm) freezes the live preview:
    // nothing animates under the scrim, and no frame is spent on it (hub.md, Settings text).
    const onOverlayChange = (open: boolean): void => {
      overlayOpen = open;
      if (open) preview.pause('overlay');
      else preview.resume('overlay');
    };
    options.onComposed?.({ bus, games, preview, sessions: sessionRegistry, settings: settingsStore, display: d, pauseStatus: status, duck, achievements });
    d.ui.render(h(HubShell, { services, providers, progress: duck, audio: audio.shell, onOverlayChange, intro: args.game === undefined && ctx.env['DUCKY_INTRO'] !== '0', ...(args.section !== undefined ? { section: args.section } : {}) }));
    d.request(true);
    // What earlier games had already earned: part of the import's summary, or a line of its own.
    const credited = achievements.credited;
    // Said once, on the start that brought the 0.2 progress over. A moment after the first frame:
    // the shell listens for notices only once it is on screen, and a notice sent before that is lost.
    if (imported.status === 'imported') {
      const text = `Your earlier progress came along: level ${imported.level}, ${imported.games} ${imported.games === 1 ? 'game' : 'games'}${credited > 0 ? `, ${credited} ${credited === 1 ? 'achievement' : 'achievements'}.` : '. My Duck shows it.'}`;
      const said = setTimeout(() => bus.notify({ type: 'toast', toast: { id: 'duck:imported', level: 'success', text, createdAt: Date.now(), ttlMs: 2 * TOAST_TTL_MS } }), IMPORT_NOTICE_DELAY_MS);
      said.unref?.();
      cleanups.push(() => clearTimeout(said));
    }
    // (One alone, a duck that hatched before there were achievements, is not worth a notice.)
    if (credited > 1 && imported.status !== 'imported') {
      const text = `${credited} achievements were already yours from earlier games.`;
      const said = setTimeout(() => bus.notify({ type: 'toast', toast: { id: 'achievements:credited', level: 'success', text, createdAt: Date.now(), ttlMs: 2 * TOAST_TTL_MS } }), IMPORT_NOTICE_DELAY_MS);
      said.unref?.();
      cleanups.push(() => clearTimeout(said));
    }
    // Coins for the levels from before there were any: said on the one start that brought them.
    if (duck.welcomePurse > 0) {
      const text = `${duck.welcomePurse} coins for the levels you already have. The shop is in My Duck.`;
      const said = setTimeout(() => bus.notify({ type: 'toast', toast: { id: 'duck:purse', level: 'success', text, createdAt: Date.now(), ttlMs: 2 * TOAST_TTL_MS } }), IMPORT_NOTICE_DELAY_MS);
      said.unref?.();
      cleanups.push(() => clearTimeout(said));
    }
    if (args.session !== undefined) for (const key of [`${args.from ?? 'shell'}-${args.session}`, args.session]) if (sessionRegistry.get(key) !== undefined) sessionRegistry.markSeen(key);
    if (args.game !== undefined && !closing()) {
      const out = await games.launch(args.game);
      if (!out.ok && out.message !== undefined) log.warn(`--game ${args.game}: ${out.message}`);
    }

    await finished;
    bus.notify({ type: 'hub.closing', reason: exitReason === 'restart' ? 'restart' : exitReason === 'error' ? 'error' : 'quit' });
  };

  try {
    await Promise.all(TEMP_CLEANUP_DIRS.map((key) => cleanupTempFiles(paths[key], Date.now(), 60_000, platform)));
    pruneRaise();
    const settingsStore = await openSettingsStore({ path: paths.config, writer, isTheme: (id) => registries.themes.has(id), log: logLine });
    settings = settingsStore;
    const gameLibrary = await openGameLibrary({ paths, writer, now: Date.now, log: logLine });
    library = gameLibrary;
    // The duck: the hub is the only writer of `store/duck.json`. Progress from the 0.2 home comes
    // along once (copied first, never changed there), before anything reads the stores.
    const duckStore = await openDuckStore({ paths, writer, now: Date.now, log: logLine });
    duckFile = duckStore;
    const imported = await importLegacyHome({ legacyDir: legacyHomeOf(ctx.env), paths, duck: duckStore, library: gameLibrary, settings: settingsStore, writer, now: Date.now, log: logLine });
    const duckProgress = createDuckProgress({ store: duckStore, now: Date.now, log: logLine });
    cleanups.push(() => duckProgress.dispose());
    const achievementsStore = await openAchievementsStore({ paths, writer, now: Date.now, log: logLine });
    achievementsFile = achievementsStore;
    const sessionRegistry = createSessionRegistry({ paths, runner, platform, writer, sources: registries.sessionSources, windows: chain, now: Date.now, log: logLine }, { env: ctx.env });
    sessions = sessionRegistry;
    const clock = frameClock(platform);

    // A signal before this point was recorded by the early listeners: the terminal is never touched.
    if (!closing()) {
      // The session's exit hooks replace the early listeners (no await in between: no gap).
      dropEarlyListeners();
      const handled = (s: ExitSignal): boolean => {
        onSignal(s);
        // The session restored the terminal; this hub exits by itself once it has saved.
        return true;
      };
      const session = await openTerminal(io, hubTerminalOptions({ registries, clock, log: logLine, onSignal: handled, process: proc }));
      term = session;
      // A signal while the terminal was probed restored it already: build nothing on top of it.
      if (!closing()) await runShell(session, settingsStore, gameLibrary, sessionRegistry, clock, duckProgress, achievementsStore, imported);
    }
    const { saved } = (await shutdownGames?.()) ?? { saved: false };
    if (saved) log.info('saved the live game to Continue');
    code = signal !== undefined ? signalExitCode(signal) : exitReason === 'restart' ? HUB_RESTART_EXIT_CODE : 0;
  } catch (error) {
    log.error(`hub crashed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    code = 1;
  } finally {
    exitReason ??= 'error';
    server.beginClose(exitReason, exitReason === 'signal' ? signal : undefined);
    // Requests waiting for the hub to get going are answered 'shutting-down' now.
    markReady();
    clearInterval(raiseTimer);
    dropEarlyListeners();
    // A classic child must be gone before the presenter and the terminal are torn down: its runner
    // would otherwise hand the terminal back to a hub that no longer exists.
    await classic?.close().catch(() => undefined);
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        cleanup();
      } catch {
        // Shutdown keeps going: the terminal must come back whatever failed above.
      }
    }
    // Every frame handed to the writer lands before the teardown (dispose, then restore).
    await display?.dispose().catch(() => undefined);
    term?.attachWriter(undefined);
    term?.restore();
    // The terminal is the user's again. What is left is file work, and it has a limit: a disk that
    // keeps an fsync waiting must not keep this process (exit-drain.ts; gate §11 O9). The steps and
    // their order are as before; a slow or unfinished one is named in the log.
    const reason = exitReason;
    const limitMs = options.exitDrainMs ?? HUB_EXIT_DRAIN_MS;
    // The sound stops now, with the screen; the drain's last step waits for the player to be gone.
    const audioStopped = Promise.resolve(stopAudio?.()).catch(() => undefined);
    const drain = await drainWithin(
      [
        { name: 'ipc', run: () => server.close(reason) },
        { name: 'sessions', run: () => sessions?.stop() },
        { name: 'settings', run: () => settings?.close() },
        { name: 'library', run: () => library?.close() },
        { name: 'duck', run: () => duckFile?.close() },
        { name: 'achievements', run: () => achievementsFile?.close() },
        { name: 'providers', run: () => providerUsage?.close() },
        { name: 'audio', run: () => audioStopped },
      ],
      limitMs,
    );
    const waited = describeDrain(drain, limitMs);
    if (waited !== undefined) log.warn(waited);
    // LAN play has had the time above to say goodbye; give it a moment more at most.
    const leaving = lanClosed;
    if (leaving !== undefined) await drainWithin([{ name: 'lan', run: () => leaving }], HUB_EXIT_SLOW_STEP_MS);
    log.info('hub stopped', { code });
    // The log's own last write gets what is left of the limit, and a moment at least.
    await drainWithin([{ name: 'log', run: () => log.close() }], Math.max(HUB_EXIT_SLOW_STEP_MS, limitMs - drain.ms));
    dropHooks();
  }
  if (code === 1) ctx.io.err(`ducky hub stopped with an error. Details are in ${paths.hubLog}.`);
  return code;
}

/** Sessions for a `sessions-changed` event, cut to fit one IPC line. */
function capped(list: readonly SessionView[]): { readonly sessions: readonly SessionSummary[]; readonly truncated?: boolean } {
  const c = capSessionSummaries(list.map(toSessionSummary));
  return { sessions: c.list, ...(c.truncated ? { truncated: true } : {}) };
}
