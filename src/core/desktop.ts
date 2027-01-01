import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config.js';
import { hasCommand, selfCommand, shellJoin, spawnDetached } from './shell.js';

/*
 * The classic games' own window opener and the old app-launcher entry.
 *   - `dist/cli.js open [game|random]` (what 0.2's app-launcher entry and keybinds run) pops up a new
 *     terminal window with the classic games. `sudocade open` is the hub's opener (src/hub/windows);
 *     src/main.ts routes `open` there, so this one is reached only through the old entry points.
 *   - The app-launcher entry is retired (`sudocade desktop` says so): `sudocade` opens the hub in its own
 *     window. `sudocade desktop remove` and `sudocade uninstall` still remove an entry 0.2 installed.
 */

/** Terminals we know how to start with a command, and the prefix each one needs. */
export const KNOWN_TERMINALS: [name: string, prefix: string][] = [
  ['ghostty', 'ghostty -e'],
  ['kitty', 'kitty'],
  ['foot', 'foot'],
  ['alacritty', 'alacritty -e'],
  ['wezterm', 'wezterm start --'],
  ['gnome-terminal', 'gnome-terminal --'],
  ['konsole', 'konsole -e'],
  ['xfce4-terminal', 'xfce4-terminal -x'],
  ['tilix', 'tilix -e'],
  ['xterm', 'xterm -e'],
];

export interface TerminalProbe {
  platform: NodeJS.Platform;
  /** The user's terminalCommand setting. */
  configured: string;
  /** $TERMINAL */
  envTerminal?: string;
  has: (cmd: string) => boolean;
}

/**
 * How to open a new terminal window running a command:
 * a shell prefix ("alacritty -e"), 'macos' (Terminal.app via osascript), or undefined (none found).
 * Order: the user's terminalCommand, xdg-terminal-exec (the desktop's default terminal), $TERMINAL, a known terminal.
 */
export function resolveTerminal(p: TerminalProbe): string | 'macos' | undefined {
  if (p.configured.trim()) return p.configured.trim();
  if (p.platform === 'darwin') return 'macos';
  if (p.platform === 'win32') return undefined;
  if (p.has('xdg-terminal-exec')) return 'xdg-terminal-exec';
  const env = p.envTerminal?.trim();
  if (env && p.has(env.split(/\s+/)[0]!)) {
    if (/\s/.test(env)) return env; // already a full prefix, e.g. "wezterm start --"
    return KNOWN_TERMINALS.find(([n]) => n === path.basename(env))?.[1] ?? `${env} -e`;
  }
  return KNOWN_TERMINALS.find(([n]) => p.has(n))?.[1];
}

export function detectTerminal(): string | 'macos' | undefined {
  return resolveTerminal({
    platform: process.platform,
    configured: loadConfig().terminalCommand,
    envTerminal: process.env.TERMINAL,
    has: hasCommand,
  });
}

// ── Readable windows: bigger font and a window sized for the games ──────────────────────────

/** Window size in cells that fits every game comfortably. */
export const WINDOW_COLS = 112;
export const WINDOW_ROWS = 36;
/** Window title and class of a classic-games window: not the hub's (HUB_WINDOW_TITLE), so the hub never mistakes it for itself. */
const TITLE = 'Sudocade classic';
const APP_ID = 'sudocade-classic';

export interface StyleProbe {
  fontSize: number;
  /** The terminal xdg-terminal-exec would start, e.g. "foot" (from `xdg-terminal-exec --print-id`). */
  xdgTerminal?: () => string | undefined;
  /** The user's foot font family, so only the size changes. */
  footFamily?: () => string | undefined;
}

/**
 * Turn a bare terminal prefix ("foot", "kitty", "xdg-terminal-exec", "alacritty -e") into one that
 * opens a titled window with a bigger font and room for the games. Prefixes the user customized
 * (extra flags) and unknown terminals are returned unchanged.
 */
export function styleTerminal(prefix: string, p: StyleProbe): string {
  const size = Math.round(p.fontSize);
  if (!size || size < 6 || size > 40) return prefix;
  let words = prefix.trim().split(/\s+/);
  let name = path.basename(words[0] ?? '');
  if (name === 'xdg-terminal-exec' && words.length === 1) {
    const id = p.xdgTerminal?.()?.replace(/\.desktop$/, '');
    const known = id && KNOWN_TERMINALS.find(([n]) => n === id);
    if (!known) return prefix;
    words = known[1].split(' ');
    name = known[0];
  }
  const bare = KNOWN_TERMINALS.some(([n, pre]) => n === name && pre === words.join(' ').replace(words[0]!, n));
  if (!bare) return prefix;
  const exe = words[0]!;
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  switch (name) {
    case 'foot': {
      const family = p.footFamily?.() || 'monospace';
      return `${exe} -a ${APP_ID} -T ${q(TITLE)} -o ${q(`main.font=${family}:size=${size}`)} -o initial-window-size-chars=${WINDOW_COLS}x${WINDOW_ROWS}`;
    }
    case 'kitty':
      return `${exe} --class ${APP_ID} --title ${q(TITLE)} -o font_size=${size} -o remember_window_size=no -o initial_window_width=${WINDOW_COLS}c -o initial_window_height=${WINDOW_ROWS}c`;
    case 'alacritty':
      return `${exe} --class ${APP_ID} -T ${q(TITLE)} -o font.size=${size} -o window.dimensions.columns=${WINDOW_COLS} -o window.dimensions.lines=${WINDOW_ROWS} -e`;
    case 'ghostty':
      return `${exe} --title=${q(TITLE)} --font-size=${size} --window-width=${WINDOW_COLS} --window-height=${WINDOW_ROWS} -e`;
    case 'wezterm':
      return `${exe} --config font_size=${size} --config initial_cols=${WINDOW_COLS} --config initial_rows=${WINDOW_ROWS} start --class ${APP_ID} --`;
    default:
      return prefix;
  }
}

/** The family from the user's foot.ini `font=` line, e.g. "JetBrainsMono Nerd Font". */
export function footFamily(): string | undefined {
  const dir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  try {
    const ini = fs.readFileSync(path.join(dir, 'foot', 'foot.ini'), 'utf8');
    const m = /^\s*font\s*=\s*([^:,\n]+)/m.exec(ini);
    return m?.[1]?.trim();
  } catch {
    return undefined;
  }
}

function xdgTerminalId(): string | undefined {
  const r = spawnSync('xdg-terminal-exec', ['--print-id'], { encoding: 'utf8', timeout: 2000 });
  return r.status === 0 ? r.stdout.trim().split('\n')[0] : undefined;
}

/** A terminal prefix ready to run the game in: the detected/configured one, styled for readability. */
export function gameWindowPrefix(prefix: string): string {
  return styleTerminal(prefix, { fontSize: loadConfig().fontSize, xdgTerminal: xdgTerminalId, footFamily });
}

export type OpenResult = 'opened' | 'no-terminal';

/** Open the classic games in a new terminal window. `args` go to the CLI, e.g. ['chess'] or ['random']. */
export function openGameWindow(args: string[] = [], cwd = os.homedir()): OpenResult {
  const term = detectTerminal();
  if (!term) return 'no-terminal';
  const cmd = process.env.CLAUDE_GAME_HOME
    ? ['env', `CLAUDE_GAME_HOME=${process.env.CLAUDE_GAME_HOME}`, ...selfCommand(), ...args]
    : [...selfCommand(), ...args];
  if (term === 'macos') {
    const script = shellJoin(cmd).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    spawnDetached('osascript', ['-e', `tell application "Terminal" to do script "${script}"`, '-e', 'tell application "Terminal" to activate']);
  } else {
    spawnDetached('sh', ['-c', `${gameWindowPrefix(term)} ${shellJoin(cmd)}`], cwd);
  }
  return 'opened';
}

// ── The old app-launcher entry (freedesktop .desktop file, installed by 0.2) ─────────────────────

/** The id 0.2 installed its entry under (kept: removal finds the old file by it). */
export const DESKTOP_ID = 'claude-game';

export function launcherSupported(platform = process.platform): boolean {
  return platform === 'linux' || platform === 'freebsd' || platform === 'openbsd';
}

function dataHome(): string {
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
}

export function launcherPaths(): { desktop: string; icon: string } {
  const d = dataHome();
  return {
    desktop: path.join(d, 'applications', `${DESKTOP_ID}.desktop`),
    icon: path.join(d, 'icons', 'hicolor', 'scalable', 'apps', `${DESKTOP_ID}.svg`),
  };
}

function refreshCaches(): void {
  const d = dataHome();
  const run = (cmd: string, args: string[]) => {
    if (hasCommand(cmd)) spawnSync(cmd, args, { stdio: 'ignore', timeout: 5000 });
  };
  run('update-desktop-database', [path.join(d, 'applications')]);
  run('gtk-update-icon-cache', ['-q', '-t', path.join(d, 'icons', 'hicolor')]);
}

/** Removes the entry 0.2 installed (only a file it wrote, marked X-Claude-Game=1). */
export function removeLauncher(): boolean {
  const p = launcherPaths();
  // Only remove files we wrote.
  const ours = fs.existsSync(p.desktop) && fs.readFileSync(p.desktop, 'utf8').includes('X-Claude-Game=1');
  if (!ours) return false;
  fs.rmSync(p.desktop, { force: true });
  fs.rmSync(p.icon, { force: true });
  refreshCaches();
  return true;
}

export function launcherInstalled(): boolean {
  try {
    return fs.readFileSync(launcherPaths().desktop, 'utf8').includes('X-Claude-Game=1');
  } catch {
    return false;
  }
}
