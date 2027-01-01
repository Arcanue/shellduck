/**
 * Where Sudocade keeps its files (`$SUDOCADE_HOME`, synthesis §3.2), and the per-terminal probe cache in it.
 *
 * The defaults follow each platform's convention for per-user *state* (not config, not cache): the
 * probe cache, saves and the session registry are all data the app writes for itself and the user
 * rarely edits.
 * - macOS: `~/.sudocade` (a dot directory is what terminal users expect; `~/Library/Application
 *   Support` is awkward to reach from a shell and holds nothing the OS needs to know about).
 * - Linux and other POSIX: `${XDG_STATE_HOME:-~/.local/state}/sudocade` (XDG base-directory spec).
 * - Windows: `%LOCALAPPDATA%\sudocade` (machine-local, never roamed: probe results are per machine).
 *
 * An absolute `SUDOCADE_HOME` overrides all of them (tests, the harness, portable installs). A relative
 * or empty one is ignored, exactly as the hub ignores it (src/hub/contracts/home.ts
 * `resolveSudocadeHome`, whose warning the commands print): the two rules must name the same directory,
 * or the probe cache lands in a directory relative to wherever the hub was started.
 */

import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

/** File name of the per-terminal probe cache inside `$SUDOCADE_HOME`. */
export const TERMINALS_CACHE_FILE = 'terminals.json';

/**
 * `$SUDOCADE_HOME` for this user. Pure apart from the `home` default, so every platform's rule is
 * testable on any machine. Paths use the target platform's separators.
 */
export function sudocadeHome(env: Readonly<Record<string, string | undefined>>, platform: string, home: string = homedir()): string {
  // DUCKY_HOME is the name from before the rename; it counts when SUDOCADE_HOME is not set or empty.
  const explicit = env['SUDOCADE_HOME'] || env['DUCKY_HOME'];
  if (explicit !== undefined && isAbsolutePathOn(explicit, platform)) return explicit;
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'];
    return win32.join(local !== undefined && isAbsolutePathOn(local, platform) ? local : win32.join(home, 'AppData', 'Local'), 'sudocade');
  }
  if (platform === 'darwin') return posix.join(home, '.sudocade');
  // The XDG spec says relative values are invalid and must be ignored.
  const state = env['XDG_STATE_HOME'];
  const base = state !== undefined && isAbsolutePathOn(state, platform) ? state : posix.join(home, '.local', 'state');
  return posix.join(base, 'sudocade');
}

/**
 * True for an absolute path on `platform` (`/x`, `C:\x`, `\\server\x`). The same test as the hub's
 * `isAbsolutePath` (src/hub/contracts/home.ts; the engine cannot import the hub), kept identical by
 * paths.test.ts.
 */
export function isAbsolutePathOn(path: string, platform: string): boolean {
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
  return path.startsWith('/');
}

/** Path of `terminals.json` under `home` (a `$SUDOCADE_HOME`). */
export function terminalsCachePath(home: string, platform: string): string {
  return platform === 'win32' ? win32.join(home, TERMINALS_CACHE_FILE) : posix.join(home, TERMINALS_CACHE_FILE);
}
