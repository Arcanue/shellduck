/**
 * The Linux terminals that can open the hub window and nothing more, one row each. Every command line
 * here was run against the real program (docs/architecture/hub.md §13).
 *
 * Most of them hand a new window to the copy that already runs, and that copy starts the command with
 * its own environment, not ours: those rows put the hub's variables into the command (`carriesEnv`).
 * Their windows are found again by title or process (the compositor layer), because none of them but
 * urxvt and st lets a window have an app id of its own.
 */

import { HUB_APP_ID, type OpenWindowSpec } from '../../contracts/index.js';
import type { TerminalId } from '../identify.js';
import { envPrefixedArgv, spawnWindow } from '../launch.js';
import { LINUX_WINDOW_GEOMETRY, LINUX_WINDOW_PIXELS, oneCommand } from '../linux-open.js';
import type { DuckyWindowAdapter } from '../types.js';
import { LINUX, opener } from './openers.js';

interface LinuxOpener {
  readonly id: TerminalId;
  readonly label: string;
  readonly programs: readonly string[];
  /** Place among the platform defaults (openers.ts: Ptyxis is 72, xterm 90). */
  readonly defaultOrder: number;
  /** The running copy starts the command with its own environment. */
  readonly carriesEnv?: boolean;
  /** The arguments that open a window running `command`. */
  readonly args: (spec: OpenWindowSpec, command: readonly string[]) => readonly string[];
}

const ROWS: readonly LinuxOpener[] = [
  { id: 'gnome-console', label: 'GNOME Console', programs: ['kgx', 'gnome-console'], defaultOrder: 74, carriesEnv: true, args: (s, c) => [`--working-directory=${s.cwd}`, '--', ...c] },
  { id: 'cosmic-term', label: 'COSMIC Terminal', programs: ['cosmic-term'], defaultOrder: 76, args: (_, c) => ['--', ...c] },
  { id: 'xfce4-terminal', label: 'Xfce Terminal', programs: ['xfce4-terminal'], defaultOrder: 77, carriesEnv: true, args: (s, c) => [`--title=${s.title}`, `--working-directory=${s.cwd}`, `--geometry=${LINUX_WINDOW_GEOMETRY}`, '-x', ...c] },
  { id: 'mate-terminal', label: 'MATE Terminal', programs: ['mate-terminal'], defaultOrder: 78, carriesEnv: true, args: (s, c) => ['--window', `--title=${s.title}`, `--working-directory=${s.cwd}`, `--geometry=${LINUX_WINDOW_GEOMETRY}`, '-x', ...c] },
  { id: 'tilix', label: 'Tilix', programs: ['tilix'], defaultOrder: 79, carriesEnv: true, args: (s, c) => ['--action=app-new-window', `--working-directory=${s.cwd}`, `--geometry=${LINUX_WINDOW_GEOMETRY}`, '-e', ...c] },
  { id: 'terminator', label: 'Terminator', programs: ['terminator'], defaultOrder: 80, carriesEnv: true, args: (s, c) => ['-T', s.title, `--working-directory=${s.cwd}`, `--geometry=${LINUX_WINDOW_PIXELS}`, '-x', ...c] },
  // Qt's own option: QTerminal's --size is missing in 2.1 (Debian 13), and -geometry is X11 only.
  { id: 'qterminal', label: 'QTerminal', programs: ['qterminal'], defaultOrder: 81, args: (s, c) => ['--qwindowgeometry', LINUX_WINDOW_PIXELS, '--workdir', s.cwd, '-e', ...c] },
  { id: 'lxterminal', label: 'LXTerminal', programs: ['lxterminal'], defaultOrder: 82, carriesEnv: true, args: (s, c) => [`--title=${s.title}`, `--working-directory=${s.cwd}`, `--geometry=${LINUX_WINDOW_GEOMETRY}`, '-e', ...c] },
  { id: 'deepin-terminal', label: 'Deepin Terminal', programs: ['deepin-terminal'], defaultOrder: 83, carriesEnv: true, args: (s, c) => ['-w', s.cwd, '-e', ...c] },
  { id: 'contour', label: 'Contour', programs: ['contour'], defaultOrder: 84, args: (s, c) => ['terminal', 'working-directory', s.cwd, '--', ...c] },
  { id: 'terminology', label: 'Terminology', programs: ['terminology'], defaultOrder: 86, args: (s, c) => ['-T', s.title, '-d', s.cwd, '-g', LINUX_WINDOW_GEOMETRY, '-e', oneCommand(c)] },
  { id: 'urxvt', label: 'urxvt', programs: ['urxvt'], defaultOrder: 92, args: (s, c) => ['-title', s.title, '-name', s.appId || HUB_APP_ID, '-geometry', LINUX_WINDOW_GEOMETRY, '-e', ...c] },
  // Debian calls it stterm.
  { id: 'st', label: 'st (simple terminal)', programs: ['st', 'stterm'], defaultOrder: 94, args: (s, c) => ['-t', s.title, '-c', s.appId || HUB_APP_ID, '-g', LINUX_WINDOW_GEOMETRY, '-e', ...c] },
];

/** One adapter per row. They sit between Ptyxis (81) and xterm (90) in the terminal layer. */
export function createLinuxOpenerAdapters(): DuckyWindowAdapter[] {
  return ROWS.map((row, i) =>
    opener({
      id: row.id,
      label: row.label,
      order: 82 + i / 2,
      platforms: LINUX,
      terminal: row.id,
      defaultOrder: row.defaultOrder,
      programs: () => row.programs,
      open: (program, spec, ctx) => spawnWindow(ctx, [program, ...row.args(spec, row.carriesEnv === true ? envPrefixedArgv(spec) : spec.argv)], spec, `new ${row.label} window`),
    }),
  );
}
