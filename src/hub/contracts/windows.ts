/**
 * Window adapters: how the hub opens its own window and jumps to a session's terminal
 * (synthesis §3.1 and §3.4, research 07 §3–§6, DECISIONS.md O2–O4 and O6).
 *
 * Every terminal, multiplexer and compositor is a plug-in `WindowAdapter` in a registry (O11), built
 * in or added by a plugin the same way. A jump runs the adapters in layer order:
 *
 *   multiplexer (tmux pane) → terminal (Ghostty AppleScript / D-Bus, iTerm2, Terminal.app, kitty,
 *   WezTerm, Windows Terminal) → compositor (Hyprland, sway, niri, KWin, GNOME, X11) → app
 *   activation (`open -b`, `wt -w`) → ask the session to raise itself (Claude mod `$.ui.notify`) →
 *   written directions in the hub
 *
 * and reports how precisely it landed: ◉ exact (the pane) · ◎ tab · ○ window · △ app only.
 *
 * Rules every adapter keeps (research 07 §1 and §5):
 * - It acts **only on a user action** in the hub (a click, a key, `/play`). Never from a hook, never
 *   because a session changed state.
 * - It runs programs through the injected CommandRunner (argv, timeout), never a shell string, and
 *   passes every value to AppleScript through `on run argv`, never by splicing it into the script.
 *   PowerShell scripts are constants too: values travel in environment variables (`RunOptions.env`,
 *   read as `$env:DUCKY_ARG_…`), never inside `-Command` text. `wt` splits its own command line at
 *   `;` whatever the shell, so every argument after `wt` goes through `escapeWtArgs`.
 * - Every value taken from a session record is untrusted (any process of the user can write
 *   `sessions/`): terminal variables go through `terminalEnvArg`, ttys through `isSafeTtyPath`,
 *   anything matched as a regex through `escapeRegex` (sessions.ts, text.ts). A value that fails is
 *   skipped, never passed.
 * - It never starts an app by accident: check the app is running (`pgrep -a -x` on macOS, `ps`) before any
 *   `tell application`. osascript calls are async with OSASCRIPT_TIMEOUT_MS; a timeout usually means
 *   a macOS consent dialog is up, which the adapter reports as a PermissionHint.
 * - It never writes escape sequences to another session's TTY (that races the agent's own output).
 */

import type { Registry, TieredGlyph } from '../../engine/contracts/index.js';
import type { CommandRunner } from './runner.js';
import { DUCKY_INTERNAL_ENV, LEGACY_INTERNAL_ENV, TERMINAL_ENV_KEYS, type TerminalEnv } from './sessions.js';

/** How precisely a focus landed, best first (synthesis §3.4). */
export type Precision = 'exact' | 'tab' | 'window' | 'app' | 'none';

/** Precision levels, best first. */
export const PRECISIONS: readonly Precision[] = Object.freeze(['exact', 'tab', 'window', 'app', 'none']);

/** Negative when `a` is more precise than `b`. */
export function comparePrecision(a: Precision, b: Precision): number {
  return PRECISIONS.indexOf(a) - PRECISIONS.indexOf(b);
}

/** The more precise of two levels. */
export function betterPrecision(a: Precision, b: Precision): Precision {
  return comparePrecision(a, b) <= 0 ? a : b;
}

/** Markers shown next to a session (G1 shapes; ASCII on G0 terminals). */
export const PRECISION_GLYPHS: Readonly<Record<Precision, TieredGlyph>> = Object.freeze({
  exact: Object.freeze({ g0: '@', g1: '◉' }),
  tab: Object.freeze({ g0: 'o', g1: '◎' }),
  window: Object.freeze({ g0: '+', g1: '○' }),
  app: Object.freeze({ g0: '^', g1: '△' }),
  none: Object.freeze({ g0: '?' }),
});

/** Words for the same levels (help, tooltips, `ducky doctor windows`). */
export const PRECISION_LABELS: Readonly<Record<Precision, string>> = Object.freeze({
  exact: 'exact pane',
  tab: 'tab',
  window: 'window',
  app: 'app only',
  none: 'cannot switch',
});

/** The hub window's forced title: compositors and AppleScript find the hub by it. */
export const HUB_WINDOW_TITLE = 'Shellduck';
/**
 * The size a new hub window asks for where its terminal takes one: the hub's widest layout. The macOS
 * adapters ask for less when the screen is smaller (windows/mac-open.ts).
 */
export const HUB_WINDOW_CELLS = Object.freeze({ columns: 160, rows: 48 });
/** The hub window's app id / class where the terminal sets one per window. */
export const HUB_APP_ID = 'dev.ducky.hub';
/** The Windows Terminal window name (`wt -w shellduck`); dispatching to it summons it. */
export const WT_WINDOW_NAME = 'shellduck';
/** Timeout for one osascript call (a longer wait means a consent dialog is up). */
export const OSASCRIPT_TIMEOUT_MS = 5_000;
/** The whole focus chain gives up after this long and shows directions. */
export const FOCUS_CHAIN_BUDGET_MS = 6_000;

/** Which kind of handle a target is ('ghostty-mac' focuses by tty, 'hyprland' by window address, …). */
export type TargetKind =
  | 'tmux'
  | 'ghostty-mac'
  | 'ghostty-gtk'
  | 'iterm2'
  | 'terminal-app'
  | 'kitty'
  | 'wezterm'
  | 'alacritty'
  | 'foot'
  | 'konsole'
  | 'wt'
  | 'hyprland'
  | 'sway'
  | 'niri'
  | 'x11'
  | 'gnome'
  | 'kde'
  | 'app'
  | 'session'
  | 'none'
  | (string & {});

/**
 * A resolved, cacheable handle on a window: what the hub learned the first time a chain worked for a
 * session, stored on its record and re-validated (pid start time, tty) before every reuse.
 */
export interface WindowTarget {
  readonly kind: TargetKind;
  /** The handle in that kind's terms: a tty path, a window address, a pane id, a bundle id. */
  readonly id: string;
  readonly precision: Precision;
  /** The adapter that resolved it. */
  readonly adapter?: string;
  /** macOS bundle id or Linux app id of the terminal, for app-level activation. */
  readonly app?: string;
  /** Epoch ms when it was resolved. */
  readonly resolvedAt?: number;
}

/** Where an adapter sits in the chain; layers run in this order. */
export type AdapterLayer = 'multiplexer' | 'terminal' | 'compositor' | 'app' | 'session' | 'directions';

/** The chain order. */
export const ADAPTER_LAYERS: readonly AdapterLayer[] = Object.freeze(['multiplexer', 'terminal', 'compositor', 'app', 'session', 'directions']);

/** What adapters get from the hub. */
export interface AdapterContext {
  readonly platform: string;
  /**
   * The hub's own environment (whitelisted): compositor detection reads HYPRLAND_INSTANCE_SIGNATURE,
   * SWAYSOCK, NIRI_SOCKET, WAYLAND_DISPLAY, DISPLAY, XDG_CURRENT_DESKTOP here.
   */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly runner: CommandRunner;
  /** Epoch ms. */
  now(): number;
  /** Debug log (lands in `log/hub.log`, redacted). */
  log?(message: string): void;
}

/** Whether an adapter can work on this machine at all. */
export interface AdapterDetection {
  readonly available: boolean;
  /** Why not, or what is missing for full precision ("kitty remote control is off"). */
  readonly reason?: string;
  readonly version?: string;
}

/**
 * Facts a FocusTarget may carry between adapters of one chain run (they ride along on
 * `FocusResult.next`), or from the registry. Every field is optional: an adapter that sets none works.
 */
export interface FocusTargetExtras {
  /** Who wrote the session record; the session layer only asks sessions whose record came from a mod. */
  readonly source?: string;
  /**
   * A terminal just asked for its surface to be presented (Ghostty `present-surface`, kitty RC on
   * Wayland). The compositor may only have marked the window urgent, so it focuses the urgent window.
   */
  readonly urgent?: boolean;
  /** The title of the OS window holding the surface, when the terminal told us (WezTerm). */
  readonly windowTitle?: string;
  /** How many OS windows the terminal has (1 makes app activation as good as a window focus). */
  readonly appWindows?: number;
}

/** What a focus attempt knows about the session it jumps to (a SessionRecord subset, plus FocusTargetExtras). */
export interface FocusTarget extends FocusTargetExtras {
  readonly agent: string;
  readonly id: string;
  readonly title?: string;
  readonly cwd?: string;
  /** The agent's controlling tty (`/dev/ttys004`), resolved by the hub. */
  readonly tty?: string;
  readonly agentPid?: number;
  /** The terminal emulator's pid from the parent walk, when known. */
  readonly emulatorPid?: number;
  readonly env: TerminalEnv;
  /** A cached target from an earlier jump. */
  readonly target?: WindowTarget;
}

/** The hub's own identity, for focusing itself when `/play` arrives. */
export interface SelfTarget extends FocusTarget {
  readonly pid: number;
  /** HUB_WINDOW_TITLE (set by OSC 2 as well as by the opener). */
  readonly windowTitle: string;
  readonly appId: string;
}

/** A hint shown when the OS needs the user's permission (macOS Automation, kitty remote control). */
export interface PermissionHint {
  /** The app that must be allowed ("Ghostty → iTerm2"). */
  readonly app: string;
  /** What happened, one line. */
  readonly message: string;
  /** Exactly how to fix it, one or two lines. */
  readonly fix: string;
}

/** The outcome of one adapter's focus attempt. */
export interface FocusResult {
  readonly ok: boolean;
  /** What this attempt achieved ('none' when it failed). */
  readonly precision: Precision;
  /** Short reason or detail for the attempt log. */
  readonly detail?: string;
  readonly permission?: PermissionHint;
  /**
   * Stop the chain here. Default: true after an ok attempt on the terminal, compositor and app
   * layers; false after a multiplexer (tmux selected the pane, the outer terminal still needs
   * raising) and after a failure.
   */
  readonly stop?: boolean;
  /**
   * The target for the rest of the chain, when this attempt narrowed it: tmux returns the tmux
   * client's tty and terminal env, so the terminal layer raises the window that shows the pane.
   */
  readonly next?: FocusTarget;
  /** A target worth caching on the session for next time. */
  readonly resolved?: WindowTarget;
  /**
   * The 'session' layer asked the agent to post a notification from its own terminal surface
   * (raise.ts): nothing was focused yet, but clicking that notification focuses the exact tab.
   * Reported with `ok: true`, `precision: 'none'`, so the chain goes on to the directions.
   */
  readonly notified?: boolean;
}

/** What opening the hub window needs. */
export interface OpenWindowSpec {
  /** The command the new window runs: `[<home>/bin/ducky-hub, 'hub', '--window', …]`. */
  readonly argv: readonly string[];
  /** HUB_WINDOW_TITLE. */
  readonly title: string;
  /** HUB_APP_ID. */
  readonly appId: string;
  readonly cwd: string;
  /**
   * The hub window's environment, built with `hubWindowEnv` (agent and invoking-window variables
   * removed, DUCKY_HUB=1, DUCKY_HOME kept when overridden). Adapters whose terminal takes an
   * environment (`spawnDetached`, Ghostty's `environment variables`) pass it whole; the rest pass at
   * least DUCKY_HOME and DUCKY_HUB.
   */
  readonly env: Readonly<Record<string, string>>;
  /** The terminal `ducky open` was typed in (whitelisted env), so the window opens in the same app. */
  readonly invoking: TerminalEnv;
}

/** The outcome of opening a window. */
export interface OpenWindowResult {
  readonly ok: boolean;
  readonly detail?: string;
  readonly permission?: PermissionHint;
  /** The terminal started and ended with an error at once, so that a window may have been seen. */
  readonly exited?: boolean;
}

/** What 'auto' opening needs to use an adapter when `ducky open` ran in some other terminal. */
export interface DefaultOpener {
  /** Lower runs first among the platform defaults. */
  readonly order: number;
  /**
   * Whether it should be tried here: true, or 'installed' for a terminal that is not running and
   * would have to be started, which is tried after every one that answered true.
   */
  usable(ctx: AdapterContext): Promise<boolean | 'installed'>;
}

/**
 * A terminal, multiplexer, compositor or OS integration. Every method is optional except `detect`;
 * the chain skips adapters that lack the method it needs or do not `match` the target. The optional
 * facts `promises`, `raises` and `defaultOpen` are part of the contract, so a plugin adapter can
 * declare them the way the built-ins do.
 */
export interface WindowAdapter {
  /** Unique id: 'ghostty-mac', 'hyprland', a plugin's 'acme.kitty-plus'. */
  readonly id: string;
  /** Display name ("Ghostty (AppleScript)"). */
  readonly label: string;
  readonly layer: AdapterLayer;
  /** Order inside the layer, lowest first (default 100). */
  readonly order?: number;
  /** `process.platform` values it works on; undefined means every platform. */
  readonly platforms?: readonly string[];
  /** Whether it works here (binary present, compositor socket present, app version new enough). */
  detect(ctx: AdapterContext): Promise<AdapterDetection>;
  /** Cheap, pure check by environment that this adapter is the one for `target`'s terminal. */
  matches?(target: FocusTarget): boolean;
  /** Opens a new window running `spec.argv` (only terminal and app layers). */
  openWindow?(spec: OpenWindowSpec, ctx: AdapterContext): Promise<OpenWindowResult>;
  /** Raises the hub's own window (on `/play`; self-targeted, so no macOS consent prompt). */
  focusSelf?(self: SelfTarget, ctx: AdapterContext): Promise<FocusResult>;
  /** Raises a session's window, tab or pane. */
  focusTarget?(target: FocusTarget, ctx: AdapterContext): Promise<FocusResult>;
  /** Written directions when nothing can switch ("It is in Alacritty, window "api-server"…"). */
  directions?(target: FocusTarget): string | undefined;
  /**
   * The best precision `focusTarget` reaches on a matching target. A declared fact for listings
   * (whoever reads `detectAll()`); the chain itself never predicts from it: what a jump is expected
   * to reach has one predictor, sessions/precision.ts `expectedPrecision`, and what it did reach is
   * the JumpResult.
   */
  readonly promises?: Precision;
  /**
   * Its `focusTarget` raises the OS window itself (no compositor or app step needed after it). A
   * declared fact like `promises`: at run time the adapter says so through `FocusResult.stop`.
   */
  readonly raises?: boolean;
  /** A platform default for opening the hub window (research 07 §6.2 steps 4–5). */
  readonly defaultOpen?: DefaultOpener;
}

/** One step of a chain run, for the Sessions screen and `ducky doctor windows`. */
export interface FocusAttempt {
  readonly adapter: string;
  readonly layer: AdapterLayer;
  readonly ok: boolean;
  readonly precision: Precision;
  readonly detail?: string;
  readonly ms: number;
}

/** The result of a whole jump (or a hub self-focus). */
export interface JumpResult {
  /** Some attempt succeeded. */
  readonly ok: boolean;
  /** The best precision any successful attempt reached ('none' when none did). */
  readonly precision: Precision;
  readonly attempts: readonly FocusAttempt[];
  /** Directions to show when precision is worse than 'window'. */
  readonly directions?: string;
  /** The first permission problem met on the way. */
  readonly permission?: PermissionHint;
  /** The target that worked, for caching. */
  readonly resolved?: WindowTarget;
  /** The session was asked to post a notification from its own surface (FocusResult.notified). */
  readonly notified?: boolean;
}

/**
 * The window service the hub runs (implemented in `src/hub/windows`): the adapter registry plus the
 * chain runner. The session registry calls `focus` for jumps, the hub host calls `focusSelf` when an
 * IPC `focus` arrives, `ducky open` calls `openWindow`, and Settings / `ducky doctor windows` show
 * `detectAll`. Every method resolves (never rejects) and stays inside FOCUS_CHAIN_BUDGET_MS.
 */
export interface WindowChain {
  /** Built-in and plugin adapters (O11); plugins register here the way built-ins do. */
  readonly adapters: Registry<WindowAdapter>;
  /** Detection for every adapter on this platform, in chain order (cached; `fresh` re-runs). */
  detectAll(options?: { readonly fresh?: boolean }): Promise<readonly { readonly adapter: WindowAdapter; readonly detection: AdapterDetection }[]>;
  /**
   * Focuses a session: revalidates and tries `target.target` first unless `fresh`, then runs the
   * chain (chainStops / summarizeJump). Never throws.
   */
  focus(target: FocusTarget, options?: { readonly fresh?: boolean }): Promise<JumpResult>;
  /** Raises the hub's own window (terminal and app layers' `focusSelf`). */
  focusSelf(self: SelfTarget): Promise<JumpResult>;
  /**
   * Opens a new hub window: the `hub.terminal` setting first ('adapter' or 'argv'), then, for 'auto',
   * the adapters matching `spec.invoking`, then the platform defaults (research 07 §6.2).
   */
  openWindow(spec: OpenWindowSpec, setting: HubTerminalSetting): Promise<OpenWindowResult & { readonly adapter?: string }>;
}

/** Sorts adapters into chain order: layer, then `order`, then id. */
export function orderAdapters<A extends Pick<WindowAdapter, 'id' | 'layer' | 'order'>>(adapters: readonly A[]): A[] {
  return [...adapters].sort(
    (a, b) => ADAPTER_LAYERS.indexOf(a.layer) - ADAPTER_LAYERS.indexOf(b.layer) || (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
  );
}

/** The adapters that may run on `platform`, in chain order. */
export function adaptersFor<A extends Pick<WindowAdapter, 'id' | 'layer' | 'order' | 'platforms'>>(adapters: readonly A[], platform: string): A[] {
  return orderAdapters(adapters.filter((a) => a.platforms === undefined || a.platforms.includes(platform)));
}

/** Whether the chain should stop after `result` from an adapter on `layer` (see FocusResult.stop). */
export function chainStops(layer: AdapterLayer, result: FocusResult): boolean {
  if (result.stop !== undefined) return result.stop;
  return result.ok && layer !== 'multiplexer';
}

/** Folds a chain's attempts into its JumpResult. */
export function summarizeJump(
  attempts: readonly FocusAttempt[],
  extra: { readonly directions?: string; readonly permission?: PermissionHint; readonly resolved?: WindowTarget; readonly notified?: boolean } = {},
): JumpResult {
  let precision: Precision = 'none';
  for (const a of attempts) if (a.ok) precision = betterPrecision(precision, a.precision);
  const ok = attempts.some((a) => a.ok);
  return {
    ok,
    precision,
    attempts,
    ...(extra.directions !== undefined && comparePrecision(precision, 'window') > 0 ? { directions: extra.directions } : {}),
    ...(extra.permission !== undefined ? { permission: extra.permission } : {}),
    ...(extra.resolved !== undefined && ok ? { resolved: extra.resolved } : {}),
    ...(extra.notified === true ? { notified: true } : {}),
  };
}

/**
 * The `hub.terminal` setting (DECISIONS.md D3): which terminal a new hub window opens in.
 * - 'auto': the terminal `ducky open` was typed in, then the platform's defaults (research 07 §6.2).
 * - 'adapter': a specific adapter's `openWindow` ('ghostty-mac', 'kitty', …).
 * - 'argv': a command template; the single element '{}' is replaced by the launcher argv, spread:
 *   `["alacritty", "--class", "dev.ducky.hub", "-e", "{}"]`.
 */
export type HubTerminalSetting =
  | { readonly kind: 'auto' }
  | { readonly kind: 'adapter'; readonly id: string }
  | { readonly kind: 'argv'; readonly argv: readonly string[] };

/** The placeholder element in an 'argv' template. */
export const ARGV_PLACEHOLDER = '{}';

/**
 * Expands an argv template: the element equal to ARGV_PLACEHOLDER becomes `command` (spread); with
 * no placeholder the command is appended. Returns undefined for an empty template.
 */
export function expandTerminalArgv(template: readonly string[], command: readonly string[]): string[] | undefined {
  if (template.length === 0 || template[0]!.trim() === '') return undefined;
  const i = template.indexOf(ARGV_PLACEHOLDER);
  return i < 0 ? [...template, ...command] : [...template.slice(0, i), ...command, ...template.slice(i + 1)];
}

// ─── Launching the hub window ────────────────────────────────────────────────────────────────────

/** Set to '1' in the hub window's environment (OpenWindowSpec.env): "this process is the hub's window". */
export const DUCKY_HUB_ENV = 'DUCKY_HUB';

/**
 * Variables that describe the agent session or terminal that ran `/play`, not the new hub window
 * (DEC-24). A window opened by `spawnDetached` inherits them unless removed: the hub would then think
 * it runs in that session's tmux pane or kitty window (wrong self-focus), its own children would look
 * like part of the agent session, and it would hold that session's messaging token and socket.
 * Besides these names, every name starting with one of HUB_ENV_SCRUB_PREFIXES goes too, except
 * HUB_ENV_KEEP.
 */
export const HUB_ENV_SCRUB: readonly string[] = Object.freeze([
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_PID',
  'CLAUDE_PROJECT_DIR',
  'DUCKY_CLAUDE_MOD',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
  DUCKY_INTERNAL_ENV,
  LEGACY_INTERNAL_ENV,
  // Window identity of the invoking terminal (the new window's terminal sets its own).
  ...TERMINAL_ENV_KEYS.filter((k) => k !== 'DISPLAY' && k !== 'WAYLAND_DISPLAY' && k !== 'HYPRLAND_INSTANCE_SIGNATURE' && k !== 'TERM'),
]);

/**
 * Name prefixes of agent-session variables (DEC-24): Claude Code's per-session ones
 * (CLAUDE_CODE_MESSAGING_TOKEN, CLAUDE_CODE_CHILD_SESSION, …), a plugin's (CLAUDE_PLUGIN_ROOT,
 * CLAUDE_PLUGIN_DATA) and Codex's (CODEX_THREAD_ID, CODEX_SANDBOX…; CODEX_HOME stays).
 */
export const HUB_ENV_SCRUB_PREFIXES: readonly string[] = Object.freeze(['CLAUDE_CODE_', 'CLAUDE_PLUGIN_', 'CODEX_']);

/**
 * Variables a hub window always keeps (the user's homes and programs, the display), whatever the rules above say.
 * The player's own settings for the CLIs stay too (which backend Claude Code uses, a sign-in they put into the
 * environment): the AI opponents (Providers) start those CLIs from the hub and need them to work as they do in the
 * player's terminal.
 */
export const HUB_ENV_KEEP: readonly string[] = Object.freeze(['CODEX_HOME', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CODEX_API_KEY', 'PATH', 'HOME', 'USERPROFILE', 'DUCKY_HOME', 'TERM', 'COLORTERM', 'DISPLAY', 'WAYLAND_DISPLAY', 'HYPRLAND_INSTANCE_SIGNATURE']);

/**
 * True when a new hub window must not inherit `name` (DEC-24). Names compare case-insensitively on
 * Windows; `platform` undefined compares them case-insensitively too (the safe side). XDG_* is kept.
 */
export function isHubEnvScrubbed(name: string, platform?: string): boolean {
  const fold = platform === undefined || platform === 'win32';
  const key = fold ? name.toUpperCase() : name;
  const eq = (k: string): boolean => (fold ? k.toUpperCase() : k) === key;
  if (HUB_ENV_KEEP.some(eq) || key.startsWith('XDG_')) return false;
  if (HUB_ENV_SCRUB.some(eq)) return true;
  return HUB_ENV_SCRUB_PREFIXES.some((p) => key.startsWith(p));
}

/** `env` without what a hub window must not inherit (isHubEnvScrubbed); undefined values are dropped. */
export function scrubHubEnv(env: Readonly<Record<string, string | undefined>>, platform?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !isHubEnvScrubbed(k, platform)) out[k] = v;
  return out;
}

/**
 * The environment for a new hub window: `base` without the agent session's and the invoking
 * window's variables (isHubEnvScrubbed), plus `extra`, plus DUCKY_HUB=1. Undefined values are dropped.
 */
export function hubWindowEnv(base: Readonly<Record<string, string | undefined>>, platform: string, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { ...scrubHubEnv(base, platform), ...extra, [DUCKY_HUB_ENV]: '1' };
}

/**
 * Windows Terminal's own parser splits `wt` command lines at `;` (in any shell, even with
 * `shell: false`), so a path or title containing one would start a second command. Escapes `;` as
 * `\;` in every argument after `wt` / `wt.exe`.
 */
export function escapeWtArgs(args: readonly string[]): string[] {
  return args.map((a) => a.replace(/;/g, '\\;'));
}
