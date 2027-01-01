/**
 * The Sudocade mod for Claude Code: `/play` (alias `/sudocade`), session status for the hub, and
 * raise requests. Bundled into plugin/hooks/register.js by plugin/scripts/build-mod.mjs.
 *
 * - Nothing runs when SUDOCADE_INTERNAL is set: Sudocade's own AI opponents are Claude sessions too, and
 *   must neither show up in the hub nor offer /play.
 * - At start the mod sets SUDOCADE_CLAUDE_MOD to this session's CLAUDE_PID. The plugin's fallback
 *   settings hooks (hooks/hooks.json → libexec/sudocade-report) see it and exit at once, so a session
 *   is reported by the mod alone, and by the hooks only where mods do not run.
 * - Status is reported for interactive sessions on the person's own machine only.
 * - SUDOCADE_COMMAND (read at session start) overrides which sudocade `/play` runs (play.ts).
 * - Every hook passes its event on unchanged and swallows its own failures.
 *
 * `claude plugin validate` requires `$` to be spelled `$.noun.method(...)` where it is called and
 * never passed on, so `session.start` builds a ModIo of closures over its `$` for the helpers.
 */

import type { CaughtNext, CommandRunEvent, ModApi, ModIo, On, PluginOptions, SessionEndEvent, SessionStartEvent, SessionStateEvent, Timer, ToolCallEvent, TurnCompleteEvent, TurnStartEvent } from './api.js';
import { isInternalAgentEnv, isSafeSessionId } from './contracts.js';
import { resolveModHome } from './home.js';
import { runPlay } from './play.js';
import { startRaiseWatcher } from './raise.js';
import { StatusReporter } from './status.js';
import { readTerminalEnv } from './terminal-env.js';

/** The command with its alias. */
const PLAY_WITH_ALIAS = { name: 'play', aliases: ['sudocade'], description: 'Open Sudocade (uses no tokens)', argumentHint: '[game]', immediate: true, isTerminalOnly: true } as const;
/** The command alone, when another command holds the alias (a taken alias refuses the registration). */
const PLAY_ALONE = { name: 'play', description: 'Open Sudocade (uses no tokens)', argumentHint: '[game]', immediate: true, isTerminalOnly: true } as const;
/** The alias alone, when another plugin holds `/play` (the legacy arcade plugin does). */
const SUDOCADE_ALONE = { name: 'sudocade', description: 'Open Sudocade (uses no tokens)', argumentHint: '[game]', immediate: true, isTerminalOnly: true } as const;

/** How long after a /clear the new session id is looked up. */
export const CLEAR_REFRESH_MS = 500;

/** A random lowercase suffix for temp and result file names. */
export function nonce(): string {
  return Math.random().toString(36).slice(2, 10) || '0';
}

/** The session id: CLAUDE_CODE_SESSION_ID (what hooks and `claude agents` use), else `$.session.id()`. */
export async function currentSessionId(io: ModIo): Promise<string | undefined> {
  let id: string | undefined = (await io.hookEnv().catch((): Record<string, string> => ({}))).CLAUDE_CODE_SESSION_ID;
  if (id === undefined || id === '') id = await io.sessionId().catch(() => undefined);
  id = id?.replace(/\.jsonl$/, '');
  return id !== undefined && isSafeSessionId(id) ? id : undefined;
}

/** What one session of the mod holds. */
interface ModState {
  readonly io: ModIo;
  readonly reporter?: StatusReporter;
  readonly raise?: Timer;
  readonly hosted: boolean;
  /** The command name Claude Code accepted (`play` or `sudocade`), if any. */
  readonly command?: string;
}

/** The session's mod state; module variables start over on every reload, as `register` does. */
let state: Promise<ModState | undefined> = Promise.resolve(undefined);
/** SUDOCADE_COMMAND, read at session start (play.ts sudocadeCommand). */
let commandOverride = '';
/** The id a /clear ended; the next event (or a timer) looks up the new one. */
let clearedFrom: string | undefined;

/** Everything `session.start` does once the command is registered and `io` is built. */
export async function setup(io: ModIo, command: string | undefined, isInteractive: boolean, setMarker: (pid: string) => Promise<unknown>): Promise<ModState> {
  const [info, hookEnv] = await Promise.all([io.info().catch(() => undefined), io.hookEnv().catch((): Record<string, string> => ({}))]);
  const pid = /^\d{1,10}$/.test(hookEnv.CLAUDE_PID ?? '') ? Number(hookEnv.CLAUDE_PID) : undefined;
  if (pid !== undefined) await setMarker(String(pid)).catch(() => undefined);
  const hosted = info?.isHosted === true;
  const base = { io, hosted, ...(command !== undefined ? { command } : {}) };
  if (!isInteractive || hosted) return base;
  try {
    const home = await resolveModHome(io);
    if (home === undefined) return base;
    const env = await readTerminalEnv(io);
    const reporter = new StatusReporter(io, { home, env, nonce, ...(pid !== undefined ? { agentPid: pid } : {}) });
    await reporter.start(await currentSessionId(io));
    let raise: Timer | undefined;
    try {
      raise = startRaiseWatcher(io, home, () => reporter.sessionId());
    } catch {
      // A hook refused the timer: status still works, raise requests do not.
    }
    return { ...base, reporter, ...(raise !== undefined ? { raise } : {}) };
  } catch {
    // Status is best effort; /play keeps working without it.
    return base;
  }
}

function withReporter(fn: (r: StatusReporter) => void): void {
  void state.then((s) => (s?.reporter !== undefined ? fn(s.reporter) : undefined)).catch(() => undefined);
}

async function refreshAfterClear(): Promise<void> {
  const ended = clearedFrom;
  const s = await state;
  if (ended === undefined || s?.reporter === undefined) return;
  const id = await currentSessionId(s.io);
  if (id === undefined || id === ended || clearedFrom !== ended) return;
  clearedFrom = undefined;
  await s.reporter.rebind(id);
}

async function onSessionStart($: ModApi, e: SessionStartEvent, next: (e: SessionStartEvent) => Promise<unknown>): Promise<unknown> {
  state = (async (): Promise<ModState | undefined> => {
    if (isInternalAgentEnv({ SUDOCADE_INTERNAL: await $.env.get('SUDOCADE_INTERNAL'), CLAUDE_GAME_INTERNAL: await $.env.get('CLAUDE_GAME_INTERNAL') })) return undefined;
    commandOverride = (await $.env.get('SUDOCADE_COMMAND').catch(() => undefined)) ?? '';
    let command: string | undefined;
    try {
      await $.command.register(PLAY_WITH_ALIAS);
      command = 'play';
    } catch {
      try {
        await $.command.register(PLAY_ALONE);
        command = 'play';
      } catch {
        try {
          await $.command.register(SUDOCADE_ALONE);
          command = 'sudocade';
        } catch {
          command = undefined;
        }
      }
    }
    const io: ModIo = {
      pluginRoot: $.plugin.root,
      exists: (path) => $.fs.exists(path),
      read: (path) => $.fs.read(path),
      write: (path, data) => $.fs.write(path, data),
      rename: (from, to) => $.fs.rename(from, to),
      remove: (path) => $.fs.remove(path),
      now: () => $.clock.now(),
      after: (ms, fn) => $.clock.after(ms, fn),
      every: (ms, fn) => $.clock.every(ms, fn),
      toast: (text, timeoutMs) => $.ui.toast(text, { timeoutMs: timeoutMs ?? 4000 }),
      notify: (text, title) => $.ui.notify(text, { title }),
      run: (argv, env, timeoutMs) => $.process.run(argv, { env, timeoutMs }),
      hookEnv: () => $.process.hookEnv(),
      sessionId: () => $.session.id(),
      cwd: () => $.session.cwd(),
      info: () => $.session.info(),
      homeVars: async () => ({
        SUDOCADE_HOME: await $.env.get('SUDOCADE_HOME'),
        DUCKY_HOME: await $.env.get('DUCKY_HOME'),
        HOME: await $.env.get('HOME'),
        USERPROFILE: await $.env.get('USERPROFILE'),
        LOCALAPPDATA: await $.env.get('LOCALAPPDATA'),
        XDG_STATE_HOME: await $.env.get('XDG_STATE_HOME'),
      }),
      // In the order of terminal-env.ts MOD_TERMINAL_ENV_NAMES (a test checks it).
      terminalVars: () =>
        Promise.all([
          $.env.get('TERM'),
          $.env.get('TERM_PROGRAM'),
          $.env.get('TERM_PROGRAM_VERSION'),
          $.env.get('LC_TERMINAL'),
          $.env.get('__CFBundleIdentifier'),
          $.env.get('GHOSTTY_SURFACE_ID'),
          $.env.get('ITERM_SESSION_ID'),
          $.env.get('TERM_SESSION_ID'),
          $.env.get('KITTY_WINDOW_ID'),
          $.env.get('KITTY_LISTEN_ON'),
          $.env.get('KITTY_PID'),
          $.env.get('WEZTERM_PANE'),
          $.env.get('WEZTERM_UNIX_SOCKET'),
          $.env.get('ALACRITTY_WINDOW_ID'),
          $.env.get('ALACRITTY_SOCKET'),
          $.env.get('KONSOLE_DBUS_SERVICE'),
          $.env.get('KONSOLE_DBUS_WINDOW'),
          $.env.get('KONSOLE_DBUS_SESSION'),
          $.env.get('GNOME_TERMINAL_SCREEN'),
          $.env.get('WINDOWID'),
          $.env.get('WT_SESSION'),
          $.env.get('WARP_FOCUS_URL'),
          $.env.get('TERMINAL_EMULATOR'),
          $.env.get('TMUX'),
          $.env.get('TMUX_PANE'),
          $.env.get('SSH_CONNECTION'),
          $.env.get('HYPRLAND_INSTANCE_SIGNATURE'),
          $.env.get('WAYLAND_DISPLAY'),
          $.env.get('DISPLAY'),
        ]),
    };
    return setup(io, command, e.isInteractive, (pid) => $.env.set('SUDOCADE_CLAUDE_MOD', pid));
  })().catch(() => undefined);
  await state;
  return next(e);
}

function onSessionState(_$: ModApi, e: SessionStateEvent, next: (e: SessionStateEvent) => Promise<unknown>): Promise<unknown> {
  if (clearedFrom !== undefined) void refreshAfterClear().catch(() => undefined);
  withReporter((r) => r.onState(e));
  return next(e);
}

function onTurnStart(_$: ModApi, e: TurnStartEvent, next: (e: TurnStartEvent) => Promise<unknown>): Promise<unknown> {
  if (clearedFrom !== undefined) void refreshAfterClear().catch(() => undefined);
  withReporter((r) => r.onTurnStart(e));
  return next(e);
}

function onTurnComplete(_$: ModApi, e: TurnCompleteEvent, next: (e: TurnCompleteEvent) => Promise<unknown>): Promise<unknown> {
  withReporter((r) => r.onTurnComplete(e));
  return next(e);
}

function onToolCall(_$: ModApi, e: ToolCallEvent, next: (e: ToolCallEvent) => Promise<unknown>): Promise<unknown> {
  withReporter((r) => r.onTool(e.tool));
  return next(e);
}

async function onSessionEnd($: ModApi, e: SessionEndEvent, next: (e: SessionEndEvent) => Promise<unknown>): Promise<unknown> {
  try {
    const s = await state;
    const ended = isSafeSessionId(e.sessionId) ? e.sessionId : undefined;
    if (s !== undefined && e.reason === 'clear') {
      await s.reporter?.end('clear', ended);
      clearedFrom = ended ?? '';
      s.io.after(CLEAR_REFRESH_MS, () => void refreshAfterClear().catch(() => undefined));
    } else if (s !== undefined) {
      s.raise?.cancel();
      if (e.reason === 'unload') await $.env.set('SUDOCADE_CLAUDE_MOD', undefined).catch(() => undefined);
      await s.reporter?.end(e.reason, ended);
    }
  } catch {
    // Never disturb Claude.
  }
  return next(e);
}

/** `/play` and `/sudocade`: answered only under the name this mod registered (another plugin may own the other). */
async function onPlay(_$: ModApi, e: CommandRunEvent, next: (e: CommandRunEvent) => Promise<unknown>): Promise<unknown> {
  const s = await state;
  if (s === undefined || s.command !== e.command) return next(e);
  const sessionId = s.reporter?.sessionId() ?? (await currentSessionId(s.io));
  // `sudocade open` may be what creates the Sudocade home: show this session as soon as it exists.
  if (await runPlay(s.io, e.args, { command: commandOverride, sessionId, nonce, hosted: s.hosted })) s.reporter?.watchHome();
  return {};
}

/** A failed observer passes the event on. */
function passOn(_$: ModApi, e: ToolCallEvent, next: (e: ToolCallEvent) => Promise<unknown>): Promise<unknown> {
  return next(e);
}

/** A failed `/play` shows nothing (and lets a command that is not ours run). */
function answerPlay(_$: ModApi, e: CommandRunEvent, next: CaughtNext<CommandRunEvent>): unknown {
  return next.called === true ? next(e) : {};
}

/** The mod's entry point (Claude Code calls it with `on`; the plugin declares no options). */
export function register(on: On, _options: PluginOptions): void {
  state = Promise.resolve(undefined);
  clearedFrom = undefined;
  commandOverride = '';
  on('session.start', onSessionStart);
  on('session.state', onSessionState);
  on('turn.start', onTurnStart);
  on('turn.complete', onTurnComplete);
  on('tool.call', onToolCall).catch(passOn);
  on('session.end', onSessionEnd);
  on('command.run', { command: 'play' }, onPlay).catch(answerPlay);
  on('command.run', { command: 'sudocade' }, onPlay).catch(answerPlay);
}
