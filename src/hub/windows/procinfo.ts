/**
 * Process facts the chain resolves lazily, through the CommandRunner (research 07 §2.1 and §2.3):
 * an agent's controlling tty (`ps -o tty= -p PID`) and the terminal emulator above it (one
 * `ps -A -o pid=,ppid=,comm=` snapshot, walked in memory). Read-only; never on Windows.
 *
 * `parsePs` is the hub's one reader of `ps` output: the snapshot here and the sessions liveness probe
 * (sessions/liveness.ts) both go through it, so a tty column is validated the same way everywhere.
 */

import { normalizeTty, type AdapterContext } from '../contracts/index.js';
import { macAppOfPath, type TerminalId } from './identify.js';

/** Timeout for one `ps`. */
export const PS_TIMEOUT_MS = 2_000;

/** A `ps` tty column as a safe device path (the contract's; kept here for older imports). */
export { normalizeTty };

/**
 * The controlling tty of `pid`: a path, undefined when it has none, null when the process is gone.
 * Undefined too when `ps` cannot run.
 */
export async function ttyOfPid(ctx: Pick<AdapterContext, 'runner' | 'platform'>, pid: number): Promise<string | undefined | null> {
  if (ctx.platform === 'win32' || !Number.isInteger(pid) || pid <= 0) return undefined;
  const r = await ctx.runner.run(['ps', '-o', 'tty=', '-p', String(pid)], { timeoutMs: PS_TIMEOUT_MS, cleanEnv: true });
  if (r.error !== undefined || r.timedOut) return undefined;
  if (r.code === 1 && r.stdout.trim() === '') return null;
  if (r.code !== 0) return undefined;
  return normalizeTty(r.stdout);
}

/** One row of the process table. */
export interface ProcRow {
  readonly pid: number;
  readonly ppid: number;
  /** The executable (macOS: full path; Linux: the 15-character name). */
  readonly comm: string;
}

/** One row of `ps` output with every column the hub asks for. */
export interface PsRow extends ProcRow {
  /** The controlling tty as a safe device path (`normalizeTty`), when the columns had one that is. */
  readonly tty?: string;
  /** The start time (`lstart`, single-spaced), when the columns had it. */
  readonly start?: string;
}

/**
 * The `ps -o` column lists the hub uses: `tree` for the parent walk (the whole table), `process` for
 * liveness (tty and start time too; lstart is five words in the C locale).
 */
export const PS_COLUMNS = Object.freeze({ tree: 'pid=,ppid=,comm=', process: 'pid=,ppid=,tty=,lstart=,comm=' } as const);

/** Which PS_COLUMNS list an output was asked with. */
export type PsColumns = keyof typeof PS_COLUMNS;

const PS_TREE_LINE = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/;
const PS_PROCESS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/;

/**
 * Parses `ps -o <PS_COLUMNS[columns]>` output: the one ps parser of the hub. `comm` is kept as ps
 * printed it (it may contain spaces); a tty column that is no safe device path ("??", a console name
 * ps made up) gives no tty at all. Lines that do not parse are skipped.
 */
export function parsePs(stdout: string, columns: PsColumns): Map<number, PsRow> {
  const rows = new Map<number, PsRow>();
  for (const line of stdout.split('\n')) {
    if (columns === 'tree') {
      const m = PS_TREE_LINE.exec(line);
      if (m !== null) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), comm: m[3]! });
      continue;
    }
    const m = PS_PROCESS_LINE.exec(line);
    if (m === null) continue;
    const tty = normalizeTty(m[3]!);
    rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), comm: m[5]!, start: m[4]!.replace(/\s+/g, ' '), ...(tty !== undefined ? { tty } : {}) });
  }
  return rows;
}

/** Parses `ps -A -o pid=,ppid=,comm=` output (comm may contain spaces): `parsePs` with the tree columns. */
export function parsePsTable(stdout: string): Map<number, ProcRow> {
  return parsePs(stdout, 'tree');
}

/** The process table, or undefined when `ps` cannot run. */
export async function processTable(ctx: Pick<AdapterContext, 'runner' | 'platform'>): Promise<Map<number, ProcRow> | undefined> {
  if (ctx.platform === 'win32') return undefined;
  const r = await ctx.runner.run(['ps', '-A', '-o', PS_COLUMNS.tree], { timeoutMs: PS_TIMEOUT_MS, cleanEnv: true, maxOutputBytes: 4 * 1024 * 1024 });
  if (r.code !== 0 || r.timedOut) return undefined;
  return parsePsTable(r.stdout);
}

/** Executable names (basename, lower case) of terminal emulators that own windows. */
export const EMULATOR_PROCESSES: Readonly<Record<string, TerminalId>> = Object.freeze({
  ghostty: 'ghostty',
  kitty: 'kitty',
  'wezterm-gui': 'wezterm',
  alacritty: 'alacritty',
  foot: 'foot',
  footclient: 'foot',
  konsole: 'konsole',
  'gnome-terminal-server': 'gnome-terminal',
  'gnome-terminal-': 'gnome-terminal',
  ptyxis: 'ptyxis',
  xterm: 'xterm',
  iterm2: 'iterm2',
  terminal: 'terminal-app',
  rio: 'rio',
});

/** A Linux app whose windows hold terminals, by its process name. */
interface LinuxApp {
  readonly terminal: TerminalId;
  /** Names one app of a family (which editor, which IDE), with the ids `MAC_APPS` lists. */
  readonly bundleId?: string;
}

/**
 * More names on Linux, where `comm` is the executable's name cut to 15 characters. The terminals' were
 * read from the real programs (docs/architecture/hub.md §13); the editors' are the names of the
 * executables in their Linux packages. Kept apart from EMULATOR_PROCESSES so that a short name
 * such as `st` means nothing on macOS.
 */
export const LINUX_PROCESSES: Readonly<Record<string, LinuxApp>> = Object.freeze({
  // Ptyxis starts its shells through an agent; from a Flatpak that agent has no terminal above it.
  'ptyxis-agent': { terminal: 'ptyxis' },
  kgx: { terminal: 'gnome-console' },
  'xfce4-terminal': { terminal: 'xfce4-terminal' },
  'mate-terminal': { terminal: 'mate-terminal' },
  tilix: { terminal: 'tilix' },
  terminator: { terminal: 'terminator' },
  lxterminal: { terminal: 'lxterminal' },
  qterminal: { terminal: 'qterminal' },
  terminology: { terminal: 'terminology' },
  'cosmic-term': { terminal: 'cosmic-term' },
  contour: { terminal: 'contour' },
  'deepin-terminal': { terminal: 'deepin-terminal' },
  sakura: { terminal: 'sakura' },
  guake: { terminal: 'guake' },
  yakuake: { terminal: 'yakuake' },
  urxvt: { terminal: 'urxvt' },
  urxvtd: { terminal: 'urxvt' },
  st: { terminal: 'st' },
  // Debian's name for st.
  stterm: { terminal: 'st' },
  warp: { terminal: 'warp' },
  'warp-terminal': { terminal: 'warp' },
  tabby: { terminal: 'tabby' },
  hyper: { terminal: 'hyper' },
  code: { terminal: 'vscode' },
  'code-oss': { terminal: 'vscode' },
  'code-insiders': { terminal: 'vscode', bundleId: 'com.microsoft.VSCodeInsiders' },
  codium: { terminal: 'vscode', bundleId: 'com.vscodium' },
  positron: { terminal: 'vscode', bundleId: 'co.posit.positron' },
  kiro: { terminal: 'vscode', bundleId: 'dev.kiro.desktop' },
  antigravity: { terminal: 'vscode', bundleId: 'com.google.antigravity' },
  cursor: { terminal: 'cursor' },
  windsurf: { terminal: 'windsurf' },
  // Windsurf since it was renamed (its app id is still com.exafunction.windsurf).
  'devin-desktop': { terminal: 'windsurf' },
  'zed-editor': { terminal: 'zed' },
  idea: { terminal: 'jetbrains', bundleId: 'com.jetbrains.intellij' },
  pycharm: { terminal: 'jetbrains', bundleId: 'com.jetbrains.pycharm' },
  webstorm: { terminal: 'jetbrains', bundleId: 'com.jetbrains.WebStorm' },
  goland: { terminal: 'jetbrains', bundleId: 'com.jetbrains.goland' },
  clion: { terminal: 'jetbrains', bundleId: 'com.jetbrains.CLion' },
  phpstorm: { terminal: 'jetbrains', bundleId: 'com.jetbrains.PhpStorm' },
  rubymine: { terminal: 'jetbrains', bundleId: 'com.jetbrains.rubymine' },
  rustrover: { terminal: 'jetbrains', bundleId: 'com.jetbrains.rustrover' },
});

/** The emulator found above a process. */
export interface EmulatorProcess {
  readonly pid: number;
  readonly terminal: TerminalId;
  /** The app it runs from, when the path (macOS) or the name (Linux) tells: which editor, which IDE. */
  readonly bundleId?: string;
}

/** True where terminals are told apart by their process name (Linux and the BSDs). */
export function namesTerminalsByProcess(platform: string): boolean {
  return platform !== 'darwin' && platform !== 'win32';
}

function base(comm: string): string {
  const i = comm.lastIndexOf('/');
  return (i >= 0 ? comm.slice(i + 1) : comm).toLowerCase();
}

/** The topmost process of the same app above `row`: the one that owns the windows, not a helper. */
function windowOwner(table: ReadonlyMap<number, ProcRow>, row: ProcRow, bundleId: string): ProcRow {
  let owner = row;
  let next = table.get(row.ppid);
  for (let steps = 0; next !== undefined && next.pid !== owner.pid && steps < 16; steps++) {
    if (macAppOfPath(next.comm)?.bundleId !== bundleId) break;
    owner = next;
    next = table.get(next.ppid);
  }
  return owner;
}

/** The Linux app `row` belongs to, and the topmost process of it: an Electron editor's windows belong to that one. */
function linuxApp(table: ReadonlyMap<number, ProcRow>, row: ProcRow): EmulatorProcess | undefined {
  const name = base(row.comm);
  if (!Object.hasOwn(LINUX_PROCESSES, name)) return undefined;
  const app = LINUX_PROCESSES[name]!;
  let owner = row;
  for (let steps = 0; steps < 16; steps++) {
    const parent = table.get(owner.ppid);
    if (parent === undefined || parent.pid === owner.pid) break;
    const above = base(parent.comm);
    if (above !== name && !(name === 'ptyxis-agent' && above === 'ptyxis')) break;
    owner = parent;
  }
  return { pid: owner.pid, terminal: app.terminal, ...(app.bundleId !== undefined ? { bundleId: app.bundleId } : {}) };
}

/**
 * Walks up from `pid` to the first known emulator. Stops at a tmux ancestor (the server is a daemon:
 * the emulator is found from the tmux client instead), at pid 1, or after 64 steps. `platform` adds
 * the Linux names; without it (and on macOS) only EMULATOR_PROCESSES and the `.app` paths count.
 */
export function findEmulator(table: ReadonlyMap<number, ProcRow>, pid: number, platform = 'darwin'): EmulatorProcess | undefined {
  const byName = namesTerminalsByProcess(platform);
  let current = table.get(pid);
  for (let steps = 0; current !== undefined && steps < 64; steps++) {
    const name = base(current.comm);
    // A tmux client is a fine start (its parent is the window's shell); a tmux server above is not.
    if (steps > 0 && name.startsWith('tmux')) return undefined;
    // Helpers between the shell and the window owner (`login`, `ptyxis-agent`) are not in the table.
    // macOS prints the whole path, which names the app even when the process is an Electron helper
    // (`Cursor.app/…/Cursor Helper (Plugin)`) or has a meaningless name (Warp's is `stable`).
    const app = macAppOfPath(current.comm);
    if (app !== undefined) return { pid: windowOwner(table, current, app.bundleId).pid, terminal: app.terminal, bundleId: app.bundleId };
    // With session restoration on, iTerm2's shells belong to a server that outlives the app.
    if (name.startsWith('itermserver')) return { pid: current.pid, terminal: 'iterm2' };
    const linux = byName ? linuxApp(table, current) : undefined;
    if (linux !== undefined) return linux;
    // `terminal` and `iterm2` are macOS apps; a Linux program may well be called "terminal".
    const terminal = byName && (name === 'terminal' || name === 'iterm2') ? undefined : EMULATOR_PROCESSES[name];
    if (terminal !== undefined) return { pid: current.pid, terminal };
    if (current.ppid <= 1 || current.ppid === current.pid) return undefined;
    current = table.get(current.ppid);
  }
  return undefined;
}

const MULTIPLEXER = /^(?:tmux|screen|zellij)/;
/** Where a login begins: nothing above these owns a window. */
const SESSION_ROOT = /^(?:sshd|systemd|init$)/;
const MAX_ANCESTORS = 12;

/**
 * The processes above `pid`, nearest first, for a terminal `findEmulator` does not know: whichever owns a
 * window is the terminal. Empty when the walk meets a multiplexer's server, whose windows are elsewhere.
 */
export function ancestorsOf(table: ReadonlyMap<number, ProcRow>, pid: number): number[] {
  const out: number[] = [];
  let current = table.get(table.get(pid)?.ppid ?? 0);
  while (current !== undefined && current.pid > 1 && out.length < MAX_ANCESTORS && !out.includes(current.pid)) {
    const name = base(current.comm);
    if (MULTIPLEXER.test(name)) return [];
    if (SESSION_ROOT.test(name)) break;
    out.push(current.pid);
    current = table.get(current.ppid);
  }
  return out;
}

/** The emulator above `pid`, through one `ps` snapshot. */
export async function emulatorOf(ctx: Pick<AdapterContext, 'runner' | 'platform'>, pid: number): Promise<EmulatorProcess | undefined> {
  const table = await processTable(ctx);
  return table === undefined ? undefined : findEmulator(table, pid, ctx.platform);
}
