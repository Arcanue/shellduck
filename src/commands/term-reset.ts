/**
 * `sudocade term-reset [--print | --powershell | --launcher]`: puts a terminal back after a hub or game
 * was killed without a chance to restore it (`kill -9`, the OOM killer).
 *
 * - no flag: writes the canonical teardown (main screen, cursor shown, mouse and paste reporting off,
 *   kitty keyboard flags popped, title restored) to this terminal and runs `stty sane`. Harmless on a
 *   terminal that is fine already. On a terminal without the kitty keyboard protocol it can be typed
 *   blind when the screen is garbled. On one with it (Ghostty, kitty, iTerm2, WezTerm with the
 *   option, Windows Terminal 1.25+), a killed game leaves the "report every key as an escape code"
 *   flags pushed, so the shell receives `CSI 100 u` for `d` and `CSI 13 u` for Enter: nothing can
 *   be typed. There, use the terminal's own Reset (its menu or command palette) or close the tab, or
 *   run games through the launcher (`--launcher`), which restores after a hard kill by itself. The
 *   CLI help (dispatch.ts `sudocadeHelp`) says the same.
 * - `--print`: prints the POSIX `sh` command that does the same, for scripts and launchers.
 * - `--powershell`: the PowerShell equivalent.
 * - `--launcher`: prints the POSIX hub launcher for this sudocade (src/hub/home/launcher.ts, the `self`
 *   kind: absolute paths of this runtime and entry script, so it runs from any directory). It runs
 *   `sudocade` with its arguments, restarts a hub that asks to, and restores after a hard kill.
 */

import { closeSync } from 'node:fs';
import type { TermIO } from '../engine/index.js';
import { processHost, type CommandIO } from './io.js';


/** What `sudocade term-reset` should do. */
export type TermResetMode = 'reset' | 'print' | 'powershell' | 'launcher';

/** What the command needs from the world (tests inject fakes). */
export interface TermResetDeps {
  readonly termIO: () => TermIO;
  readonly termReset: (io: TermIO) => boolean;
  readonly teardownShellCommand: () => string;
  readonly teardownPowerShellCommand: () => string;
  readonly launcherScript: () => string;
  /** Keeps the restored line mode after this process exits (see `keepLineModeOnExit`). */
  readonly keepLineMode: () => void;
}

/**
 * Node restores the terminal settings it saw at startup when it exits (src/node.cc `ResetStdio`).
 * After a `kill -9` those are the dead game's raw settings, so a plain exit would undo the
 * `stty sane` we just ran and leave the shell without echo. `ResetStdio` skips descriptors that
 * were closed, so the standard ones are closed as the very last thing the process does. POSIX only:
 * Windows consoles have no termios to restore.
 */
export function keepLineModeOnExit(proc: Pick<NodeJS.Process, 'once' | 'platform'> = process, close: (fd: number) => void = closeSync): void {
  if (proc.platform === 'win32') return;
  proc.once('exit', () => {
    for (const fd of [0, 1, 2]) {
      try {
        close(fd);
      } catch {
        // Already closed: nothing for Node to restore on it either.
      }
    }
  });
}

/** Production dependencies, loaded lazily. */
export async function defaultTermResetDeps(): Promise<TermResetDeps> {
  const [engine, launcher] = await Promise.all([import('../engine/index.js'), import('../hub/home/launcher.js')]);
  return {
    termIO: () => engine.createNodeTermIO(),
    termReset: (io) => engine.termReset(io),
    teardownShellCommand: () => engine.teardownShellCommand(),
    teardownPowerShellCommand: () => engine.teardownPowerShellCommand(),
    launcherScript: () => launcher.hubLauncherSh({ kind: 'self', self: processHost().self }),
    keepLineMode: () => keepLineModeOnExit(),
  };
}

/** Runs the command and returns the process exit code. */
export async function runTermReset(mode: TermResetMode, io: CommandIO, deps?: TermResetDeps): Promise<number> {
  const d = deps ?? (await defaultTermResetDeps());
  switch (mode) {
    case 'print':
      io.out(d.teardownShellCommand());
      return 0;
    case 'powershell':
      io.out(d.teardownPowerShellCommand());
      return 0;
    case 'launcher':
      // The script ends with a newline already; `out` adds one more, so trim it.
      io.out(d.launcherScript().replace(/\n$/, ''));
      return 0;
    case 'reset': {
      const cooked = d.termReset(d.termIO());
      if (cooked) {
        d.keepLineMode();
        return 0;
      }
      io.err('Sent the terminal reset, but could not restore line mode. If typing still looks wrong, run `stty sane` (or `reset`).');
      return 1;
    }
  }
}
