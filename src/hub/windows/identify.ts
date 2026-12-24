/**
 * Which terminal a process runs in, from its whitelisted environment (research 07 §2.2–§2.3).
 *
 * Rule: trust the innermost signal. Inside tmux, `TERM_PROGRAM` is `tmux` and the other variables were
 * inherited from whatever started the tmux server, so they may describe a different terminal; the tmux
 * adapter replaces them with what tmux knows about its client before the terminal layer runs.
 *
 * On Linux many terminals set no variable of their own (xterm, QTerminal, every VTE one), one sets
 * another's (COSMIC Terminal: ALACRITTY_WINDOW_ID), and a terminal's own `TERM` is often changed in its
 * config (Omarchy gives foot `term=xterm-256color`). There the process above the shell decides
 * (procinfo.ts), and `envOnTerminal` writes its answer into the environment the adapters read.
 */

import type { TerminalEnv, TerminalEnvKey } from '../contracts/index.js';

/** The terminals the built-in adapters know. */
export type TerminalId =
  | 'ghostty'
  | 'iterm2'
  | 'terminal-app'
  | 'kitty'
  | 'wezterm'
  | 'alacritty'
  | 'foot'
  | 'konsole'
  | 'gnome-terminal'
  | 'ptyxis'
  | 'gnome-console'
  | 'xfce4-terminal'
  | 'mate-terminal'
  | 'tilix'
  | 'terminator'
  | 'lxterminal'
  | 'qterminal'
  | 'terminology'
  | 'cosmic-term'
  | 'contour'
  | 'deepin-terminal'
  | 'sakura'
  | 'guake'
  | 'yakuake'
  | 'urxvt'
  | 'st'
  | 'xterm'
  | 'wt'
  | 'vscode'
  | 'warp'
  | 'rio'
  | 'tabby'
  | 'hyper'
  | 'cmux'
  | 'cursor'
  | 'windsurf'
  | 'zed'
  | 'jetbrains';

/** What the hub knows about a terminal. */
export interface TerminalInfo {
  readonly id: TerminalId;
  /** Display name for directions and Settings. */
  readonly name: string;
  /** macOS bundle id (`open -b`). */
  readonly bundleId?: string;
  /** macOS process name for `pgrep -a -x`. */
  readonly macProcess?: string;
  /** X11 class / Wayland app id of its windows (compositor matching). */
  readonly appClass?: string;
}

/** Every known terminal. */
export const TERMINALS: Readonly<Record<TerminalId, TerminalInfo>> = Object.freeze({
  ghostty: { id: 'ghostty', name: 'Ghostty', bundleId: 'com.mitchellh.ghostty', macProcess: 'ghostty', appClass: 'com.mitchellh.ghostty' },
  iterm2: { id: 'iterm2', name: 'iTerm2', bundleId: 'com.googlecode.iterm2', macProcess: 'iTerm2' },
  'terminal-app': { id: 'terminal-app', name: 'Terminal', bundleId: 'com.apple.Terminal', macProcess: 'Terminal' },
  kitty: { id: 'kitty', name: 'kitty', bundleId: 'net.kovidgoyal.kitty', macProcess: 'kitty', appClass: 'kitty' },
  wezterm: { id: 'wezterm', name: 'WezTerm', bundleId: 'com.github.wez.wezterm', macProcess: 'wezterm-gui', appClass: 'org.wezfurlong.wezterm' },
  alacritty: { id: 'alacritty', name: 'Alacritty', bundleId: 'org.alacritty', macProcess: 'alacritty', appClass: 'Alacritty' },
  foot: { id: 'foot', name: 'foot', appClass: 'foot' },
  konsole: { id: 'konsole', name: 'Konsole', appClass: 'org.kde.konsole' },
  'gnome-terminal': { id: 'gnome-terminal', name: 'GNOME Terminal', appClass: 'org.gnome.Terminal' },
  ptyxis: { id: 'ptyxis', name: 'Ptyxis', appClass: 'org.gnome.Ptyxis' },
  'gnome-console': { id: 'gnome-console', name: 'GNOME Console', appClass: 'org.gnome.Console' },
  'xfce4-terminal': { id: 'xfce4-terminal', name: 'Xfce Terminal', appClass: 'xfce4-terminal' },
  'mate-terminal': { id: 'mate-terminal', name: 'MATE Terminal', appClass: 'mate-terminal' },
  tilix: { id: 'tilix', name: 'Tilix', appClass: 'tilix' },
  terminator: { id: 'terminator', name: 'Terminator', appClass: 'terminator' },
  lxterminal: { id: 'lxterminal', name: 'LXTerminal', appClass: 'lxterminal' },
  qterminal: { id: 'qterminal', name: 'QTerminal', appClass: 'qterminal' },
  terminology: { id: 'terminology', name: 'Terminology', appClass: 'terminology' },
  'cosmic-term': { id: 'cosmic-term', name: 'COSMIC Terminal', appClass: 'com.system76.CosmicTerm' },
  contour: { id: 'contour', name: 'Contour', appClass: 'org.contourterminal.Contour' },
  'deepin-terminal': { id: 'deepin-terminal', name: 'Deepin Terminal', appClass: 'deepin-terminal' },
  sakura: { id: 'sakura', name: 'Sakura', appClass: 'sakura' },
  guake: { id: 'guake', name: 'Guake', appClass: 'guake' },
  yakuake: { id: 'yakuake', name: 'Yakuake', appClass: 'org.kde.yakuake' },
  urxvt: { id: 'urxvt', name: 'urxvt', appClass: 'URxvt' },
  st: { id: 'st', name: 'st', appClass: 'st-256color' },
  xterm: { id: 'xterm', name: 'xterm', appClass: 'XTerm' },
  wt: { id: 'wt', name: 'Windows Terminal' },
  vscode: { id: 'vscode', name: 'VS Code', bundleId: 'com.microsoft.VSCode', macProcess: 'Code' },
  warp: { id: 'warp', name: 'Warp', bundleId: 'dev.warp.Warp-Stable', macProcess: 'stable' },
  rio: { id: 'rio', name: 'Rio', bundleId: 'com.raphaelamorim.rio', macProcess: 'rio', appClass: 'rio' },
  tabby: { id: 'tabby', name: 'Tabby', bundleId: 'org.tabby', macProcess: 'Tabby' },
  hyper: { id: 'hyper', name: 'Hyper', bundleId: 'co.zeit.hyper', macProcess: 'Hyper' },
  cmux: { id: 'cmux', name: 'cmux', bundleId: 'com.cmuxterm.app', macProcess: 'cmux' },
  cursor: { id: 'cursor', name: 'Cursor', bundleId: 'com.todesktop.230313mzl4w4u92', macProcess: 'Cursor' },
  windsurf: { id: 'windsurf', name: 'Windsurf', bundleId: 'com.exafunction.windsurf', macProcess: 'Windsurf' },
  zed: { id: 'zed', name: 'Zed', bundleId: 'dev.zed.Zed', macProcess: 'zed' },
  // One id for every JetBrains IDE: which one it is comes from the bundle id or the process tree.
  jetbrains: { id: 'jetbrains', name: 'a JetBrains IDE' },
});

/** A macOS app whose windows hold terminals. */
export interface MacApp {
  /** The app folder's name without `.app`, as `ps -o comm=` shows it in a path. */
  readonly folder: string;
  readonly bundleId: string;
  readonly terminal: TerminalId;
  /** Display name when it is not the terminal's (an editor of the same family). */
  readonly name?: string;
}

/**
 * The macOS apps the hub tells apart by bundle id and by the `.app` a process runs from. Bundle ids
 * and folder names are from each app's Homebrew cask (formulae.brew.sh/api/cask), except Cursor's
 * (forum.cursor.com/t/779) and Windsurf's (its published signing identity).
 */
export const MAC_APPS: readonly MacApp[] = Object.freeze([
  { folder: 'Ghostty', bundleId: 'com.mitchellh.ghostty', terminal: 'ghostty' },
  { folder: 'iTerm', bundleId: 'com.googlecode.iterm2', terminal: 'iterm2' },
  { folder: 'Terminal', bundleId: 'com.apple.Terminal', terminal: 'terminal-app' },
  { folder: 'kitty', bundleId: 'net.kovidgoyal.kitty', terminal: 'kitty' },
  { folder: 'WezTerm', bundleId: 'com.github.wez.wezterm', terminal: 'wezterm' },
  { folder: 'Alacritty', bundleId: 'org.alacritty', terminal: 'alacritty' },
  { folder: 'Warp', bundleId: 'dev.warp.Warp-Stable', terminal: 'warp' },
  { folder: 'WarpPreview', bundleId: 'dev.warp.Warp-Preview', terminal: 'warp', name: 'Warp Preview' },
  { folder: 'rio', bundleId: 'com.raphaelamorim.rio', terminal: 'rio' },
  { folder: 'Tabby', bundleId: 'org.tabby', terminal: 'tabby' },
  { folder: 'Hyper', bundleId: 'co.zeit.hyper', terminal: 'hyper' },
  { folder: 'cmux', bundleId: 'com.cmuxterm.app', terminal: 'cmux' },
  // Editors on VS Code's terminal: they all say TERM_PROGRAM=vscode.
  { folder: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode', terminal: 'vscode' },
  { folder: 'Visual Studio Code - Insiders', bundleId: 'com.microsoft.VSCodeInsiders', terminal: 'vscode', name: 'VS Code Insiders' },
  { folder: 'VSCodium', bundleId: 'com.vscodium', terminal: 'vscode', name: 'VSCodium' },
  { folder: 'Cursor', bundleId: 'com.todesktop.230313mzl4w4u92', terminal: 'cursor' },
  { folder: 'Windsurf', bundleId: 'com.exafunction.windsurf', terminal: 'windsurf' },
  { folder: 'Antigravity', bundleId: 'com.google.antigravity', terminal: 'vscode', name: 'Antigravity' },
  { folder: 'Antigravity IDE', bundleId: 'com.google.antigravity-ide', terminal: 'vscode', name: 'Antigravity IDE' },
  { folder: 'Kiro', bundleId: 'dev.kiro.desktop', terminal: 'vscode', name: 'Kiro' },
  { folder: 'Trae', bundleId: 'com.trae.app', terminal: 'vscode', name: 'Trae' },
  { folder: 'Positron', bundleId: 'co.posit.positron', terminal: 'vscode', name: 'Positron' },
  { folder: 'Zed', bundleId: 'dev.zed.Zed', terminal: 'zed' },
  { folder: 'Zed Preview', bundleId: 'dev.zed.Zed-Preview', terminal: 'zed', name: 'Zed Preview' },
  { folder: 'IntelliJ IDEA', bundleId: 'com.jetbrains.intellij', terminal: 'jetbrains', name: 'IntelliJ IDEA' },
  { folder: 'IntelliJ IDEA CE', bundleId: 'com.jetbrains.intellij.ce', terminal: 'jetbrains', name: 'IntelliJ IDEA' },
  { folder: 'PyCharm', bundleId: 'com.jetbrains.pycharm', terminal: 'jetbrains', name: 'PyCharm' },
  { folder: 'PyCharm CE', bundleId: 'com.jetbrains.pycharm.ce', terminal: 'jetbrains', name: 'PyCharm' },
  { folder: 'WebStorm', bundleId: 'com.jetbrains.WebStorm', terminal: 'jetbrains', name: 'WebStorm' },
  { folder: 'GoLand', bundleId: 'com.jetbrains.goland', terminal: 'jetbrains', name: 'GoLand' },
  { folder: 'CLion', bundleId: 'com.jetbrains.CLion', terminal: 'jetbrains', name: 'CLion' },
  { folder: 'PhpStorm', bundleId: 'com.jetbrains.PhpStorm', terminal: 'jetbrains', name: 'PhpStorm' },
  { folder: 'RubyMine', bundleId: 'com.jetbrains.rubymine', terminal: 'jetbrains', name: 'RubyMine' },
  { folder: 'Rider', bundleId: 'com.jetbrains.rider', terminal: 'jetbrains', name: 'Rider' },
  { folder: 'DataGrip', bundleId: 'com.jetbrains.datagrip', terminal: 'jetbrains', name: 'DataGrip' },
  { folder: 'RustRover', bundleId: 'com.jetbrains.rustrover', terminal: 'jetbrains', name: 'RustRover' },
  { folder: 'Android Studio', bundleId: 'com.google.android.studio', terminal: 'jetbrains', name: 'Android Studio' },
]);

const APP_BY_BUNDLE: ReadonlyMap<string, MacApp> = new Map(MAC_APPS.map((a) => [a.bundleId.toLowerCase(), a]));
const APP_BY_FOLDER: ReadonlyMap<string, MacApp> = new Map(MAC_APPS.map((a) => [a.folder.toLowerCase(), a]));

/** The app a bundle id names; any `com.jetbrains.*` id is a JetBrains IDE. */
export function macAppOfBundle(bundle: string | undefined): Pick<MacApp, 'bundleId' | 'terminal' | 'name'> | undefined {
  if (bundle === undefined) return undefined;
  const known = APP_BY_BUNDLE.get(bundle.toLowerCase());
  if (known !== undefined) return known;
  return isSafeBundleId(bundle) && /^com\.jetbrains\./i.test(bundle) ? { bundleId: bundle, terminal: 'jetbrains' } : undefined;
}

/**
 * The app a macOS executable path belongs to (its outermost `.app` folder, so an Electron helper
 * inside `Cursor.app` is Cursor), or undefined for anything else.
 */
export function macAppOfPath(comm: string): MacApp | undefined {
  const m = /^\/(?:[^/]+\/)*?([^/]+)\.app\/Contents\//.exec(comm);
  return m === null ? undefined : APP_BY_FOLDER.get(m[1]!.toLowerCase());
}

/** Terminals inside an editor: their windows are the editor's, so the hub opens somewhere else. */
export const EDITOR_TERMINALS: ReadonlySet<TerminalId> = new Set<TerminalId>(['vscode', 'cursor', 'windsurf', 'zed', 'jetbrains']);

const BY_TERM_PROGRAM: Readonly<Record<string, TerminalId>> = Object.freeze({
  ghostty: 'ghostty',
  'iTerm.app': 'iterm2',
  Apple_Terminal: 'terminal-app',
  WezTerm: 'wezterm',
  kitty: 'kitty',
  vscode: 'vscode',
  WarpTerminal: 'warp',
  rio: 'rio',
  Tabby: 'tabby',
  Hyper: 'hyper',
  zed: 'zed',
  // Linux terminals that name themselves.
  contour: 'contour',
  guake: 'guake',
  kgx: 'gnome-console',
  terminology: 'terminology',
  // Linux terminals that do not: `envOnTerminal` writes these after the process tree named them.
  'cosmic-term': 'cosmic-term',
  'deepin-terminal': 'deepin-terminal',
  'gnome-terminal': 'gnome-terminal',
  konsole: 'konsole',
  lxterminal: 'lxterminal',
  'mate-terminal': 'mate-terminal',
  ptyxis: 'ptyxis',
  qterminal: 'qterminal',
  sakura: 'sakura',
  st: 'st',
  terminator: 'terminator',
  tilix: 'tilix',
  urxvt: 'urxvt',
  'xfce4-terminal': 'xfce4-terminal',
  xterm: 'xterm',
  yakuake: 'yakuake',
});

const BY_TERM: Readonly<Record<string, TerminalId>> = Object.freeze({
  'xterm-ghostty': 'ghostty',
  'xterm-kitty': 'kitty',
  alacritty: 'alacritty',
  'alacritty-direct': 'alacritty',
  foot: 'foot',
  'foot-extra': 'foot',
  wezterm: 'wezterm',
  rio: 'rio',
  'xterm-rio': 'rio',
  contour: 'contour',
  'rxvt-unicode': 'urxvt',
  'rxvt-unicode-256color': 'urxvt',
  st: 'st',
  'st-256color': 'st',
});

/** A whitelisted environment or a whole one (only terminal keys are read). */
export type EnvLike = TerminalEnv | Readonly<Record<string, string | undefined>>;

function get(env: EnvLike, key: string): string | undefined {
  const v = (env as Readonly<Record<string, string | undefined>>)[key];
  return v === undefined || v === '' ? undefined : v;
}

/**
 * Tells terminals that share their variables apart by the app macOS launched: Cursor, Windsurf and
 * the other VS Code editors all say `TERM_PROGRAM=vscode`, and cmux (built on libghostty) says
 * `ghostty`. LaunchServices sets `__CFBundleIdentifier` for every app it opens, so it is that app's own.
 */
function refineByApp(id: TerminalId, env: EnvLike): TerminalId {
  if (id !== 'vscode' && id !== 'ghostty') return id;
  const app = macAppOfBundle(get(env, '__CFBundleIdentifier'));
  if (app === undefined) return id;
  if (id === 'ghostty') return app.terminal === 'cmux' ? 'cmux' : id;
  return app.terminal === 'cursor' || app.terminal === 'windsurf' ? app.terminal : id;
}

/**
 * The terminal a process with `env` runs in, or undefined when nothing says. Every terminal sets
 * `TERM`, so a terminal's own terminfo name beats a `TERM_PROGRAM` inherited from the terminal it was
 * started from (Alacritty and kitty set none); the engine's profiles rank them the same way.
 */
export function identifyTerminal(env: EnvLike): TerminalId | undefined {
  const program = get(env, 'TERM_PROGRAM');
  const term = get(env, 'TERM');
  const app = macAppOfBundle(get(env, '__CFBundleIdentifier'));
  if (term !== undefined && BY_TERM[term] !== undefined) return refineByApp(BY_TERM[term], env);
  // JetBrains sets no TERM_PROGRAM, so one seen here may be inherited; the app decides then.
  if (get(env, 'TERMINAL_EMULATOR') === 'JetBrains-JediTerm' && (program === undefined || app?.terminal === 'jetbrains')) return 'jetbrains';
  if (program !== undefined && program !== 'tmux' && program !== 'screen') {
    const known = BY_TERM_PROGRAM[program];
    if (known !== undefined) return refineByApp(known, env);
  }
  if (get(env, 'WT_SESSION') !== undefined) return 'wt';
  if (get(env, 'KITTY_WINDOW_ID') !== undefined) return 'kitty';
  if (get(env, 'WEZTERM_PANE') !== undefined) return 'wezterm';
  // COSMIC Terminal is built on Alacritty's library and always calls its window 0.
  if (get(env, 'ALACRITTY_WINDOW_ID') === '0' && get(env, 'ALACRITTY_SOCKET') === undefined) return 'cosmic-term';
  if (get(env, 'ALACRITTY_WINDOW_ID') !== undefined || get(env, 'ALACRITTY_SOCKET') !== undefined) return 'alacritty';
  if (get(env, 'KONSOLE_DBUS_SESSION') !== undefined) return 'konsole';
  if (get(env, 'GNOME_TERMINAL_SCREEN') !== undefined) return 'gnome-terminal';
  if (get(env, 'GHOSTTY_SURFACE_ID') !== undefined) return refineByApp('ghostty', env);
  if (get(env, 'ITERM_SESSION_ID') !== undefined) return 'iterm2';
  if (get(env, 'WARP_FOCUS_URL') !== undefined) return 'warp';
  if (app !== undefined) return app.terminal;
  if (get(env, 'TERM_SESSION_ID') !== undefined && program === 'Apple_Terminal') return 'terminal-app';
  return undefined;
}

/** True for a reverse-DNS bundle id that is safe to pass to `open -b`. */
export function isSafeBundleId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+){1,8}$/.test(id) && id.length <= 128;
}

/**
 * The macOS app hosting a process: the identified terminal's, or, when `__CFBundleIdentifier` names
 * another app of the same family (VS Code Insiders, Antigravity, Zed Preview, an IDE), that one. An
 * unknown app may only be a VS Code editor when VS Code's terminal is what was identified; anything
 * else inherited (a tmux server's starter, the terminal an app was launched from) is ignored.
 */
export function bundleIdFor(env: EnvLike): string | undefined {
  const raw = get(env, '__CFBundleIdentifier');
  const own = raw !== undefined && isSafeBundleId(raw) ? raw : undefined;
  const id = identifyTerminal(env);
  if (id === undefined) return own;
  if (own !== undefined) {
    const app = macAppOfBundle(own);
    if (app?.terminal === id || (app === undefined && id === 'vscode')) return own;
  }
  return TERMINALS[id].bundleId ?? (id === 'jetbrains' ? undefined : own);
}

/** True for an editor's terminal whose variables do not say which app it is (only the process tree can). */
export function appUnknown(env: EnvLike): boolean {
  const id = identifyTerminal(env);
  if (id !== 'vscode' && id !== 'jetbrains') return false;
  return get(env, '__CFBundleIdentifier') === undefined || bundleIdFor(env) !== get(env, '__CFBundleIdentifier');
}

/** A display name for the terminal of `env` ("Ghostty", or a cleaned TERM_PROGRAM, else undefined). */
export function terminalDisplayName(env: EnvLike): string | undefined {
  const id = identifyTerminal(env);
  if (id !== undefined) {
    const app = macAppOfBundle(bundleIdFor(env));
    return (app?.terminal === id ? app.name : undefined) ?? TERMINALS[id].name;
  }
  const program = get(env, 'TERM_PROGRAM');
  if (program !== undefined && program !== 'tmux' && /^[A-Za-z0-9 ._-]{1,32}$/.test(program)) return program;
  return undefined;
}

/**
 * The terminal a tmux client runs in, from `#{client_termname}` and `#{client_termtype}` (tmux ≥ 3.3
 * reports the terminal's XTVERSION reply there, such as "ghostty 1.4.0" or "iTerm2 3.6.1").
 */
export function identifyTmuxClient(termname: string, termtype: string): TerminalId | undefined {
  const t = termtype.toLowerCase();
  if (t.startsWith('ghostty')) return 'ghostty';
  if (t.startsWith('iterm2')) return 'iterm2';
  if (t.startsWith('kitty')) return 'kitty';
  if (t.startsWith('wezterm')) return 'wezterm';
  if (t.startsWith('alacritty')) return 'alacritty';
  if (t.startsWith('foot')) return 'foot';
  if (t.startsWith('konsole')) return 'konsole';
  if (t.startsWith('rio ')) return 'rio';
  if (t.startsWith('warp')) return 'warp';
  if (t.startsWith('xterm(')) return 'xterm';
  return BY_TERM[termname];
}

/**
 * The environment that makes `identifyTerminal` answer `id`: for targets rebuilt by tmux, and for
 * sessions whose record has no terminal variables but whose emulator the process tree names.
 */
export function envForTerminal(id: TerminalId, bundleId?: string): Record<string, string> {
  const app = bundleId ?? (ENV_BY_APP.has(id) ? TERMINALS[id].bundleId : undefined);
  return { ...terminalVariables(id), ...(app !== undefined ? { __CFBundleIdentifier: app } : {}) };
}

/**
 * Variables that name a terminal or one of its windows. `TERM` is not here: `xterm-256color` says
 * nothing about which terminal it is, and only another terminal's own name has to go.
 */
const IDENTITY_KEYS: readonly TerminalEnvKey[] = Object.freeze([
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'LC_TERMINAL',
  '__CFBundleIdentifier',
  'GHOSTTY_SURFACE_ID',
  'ITERM_SESSION_ID',
  'TERM_SESSION_ID',
  'KITTY_WINDOW_ID',
  'KITTY_LISTEN_ON',
  'KITTY_PID',
  'WEZTERM_PANE',
  'WEZTERM_UNIX_SOCKET',
  'ALACRITTY_WINDOW_ID',
  'ALACRITTY_SOCKET',
  'KONSOLE_DBUS_SERVICE',
  'KONSOLE_DBUS_WINDOW',
  'KONSOLE_DBUS_SESSION',
  'GNOME_TERMINAL_SCREEN',
  'WT_SESSION',
  'WARP_FOCUS_URL',
  'TERMINAL_EMULATOR',
]);

/** The variables each terminal sets itself, so they stay when the process tree names that terminal. */
const OWN_KEYS: Readonly<Partial<Record<TerminalId, RegExp>>> = Object.freeze({
  ghostty: /^GHOSTTY_/,
  kitty: /^KITTY_/,
  wezterm: /^WEZTERM_/,
  alacritty: /^ALACRITTY_/,
  konsole: /^KONSOLE_/,
  yakuake: /^KONSOLE_/,
  'gnome-terminal': /^GNOME_TERMINAL_/,
  warp: /^WARP_/,
});

/**
 * `env` as it reads for a process that runs in the terminal `id`, which the process tree found above
 * it (Linux). Unchanged when the variables already say so; otherwise what other terminals left behind
 * goes (their window ids would send a jump to the wrong window) and `identifyTerminal` answers `id`.
 */
export function envOnTerminal(env: TerminalEnv, id: TerminalId, bundleId?: string): TerminalEnv {
  if (identifyTerminal(env) === id && (bundleId === undefined || env.__CFBundleIdentifier === bundleId)) return env;
  const out: Partial<Record<TerminalEnvKey, string>> = { ...env };
  for (const key of IDENTITY_KEYS) if (OWN_KEYS[id]?.test(key) !== true) delete out[key];
  if (out.TERM !== undefined && BY_TERM[out.TERM] !== undefined && BY_TERM[out.TERM] !== id) delete out.TERM;
  return { ...out, ...envForTerminal(id, bundleId) };
}

/** Terminals only their app's bundle id tells from a relative. */
const ENV_BY_APP: ReadonlySet<TerminalId> = new Set<TerminalId>(['cursor', 'windsurf', 'cmux']);

function terminalVariables(id: TerminalId): Record<string, string> {
  switch (id) {
    case 'ghostty':
      return { TERM_PROGRAM: 'ghostty', TERM: 'xterm-ghostty' };
    case 'iterm2':
      return { TERM_PROGRAM: 'iTerm.app' };
    case 'terminal-app':
      return { TERM_PROGRAM: 'Apple_Terminal' };
    case 'wezterm':
      return { TERM_PROGRAM: 'WezTerm' };
    case 'kitty':
      return { TERM: 'xterm-kitty' };
    case 'alacritty':
      return { TERM: 'alacritty' };
    case 'foot':
      return { TERM: 'foot' };
    case 'vscode':
    case 'cursor':
    case 'windsurf':
      return { TERM_PROGRAM: 'vscode' };
    case 'cmux':
      return { TERM_PROGRAM: 'ghostty' };
    case 'warp':
      return { TERM_PROGRAM: 'WarpTerminal' };
    case 'rio':
      return { TERM_PROGRAM: 'rio' };
    case 'tabby':
      return { TERM_PROGRAM: 'Tabby' };
    case 'hyper':
      return { TERM_PROGRAM: 'Hyper' };
    case 'zed':
      return { TERM_PROGRAM: 'zed' };
    case 'jetbrains':
      return { TERMINAL_EMULATOR: 'JetBrains-JediTerm' };
    case 'gnome-console':
      return { TERM_PROGRAM: 'kgx' };
    case 'wt':
      return {};
    default:
      return { TERM_PROGRAM: id };
  }
}
