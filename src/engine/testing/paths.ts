/**
 * Where the harness lives on disk. Resolved from this file so tests, the CLIs and the pty host agree
 * whatever the working directory is.
 */

import { fileURLToPath } from 'node:url';

/** Repository root (three levels above src/engine/testing). */
export const REPO_ROOT: string = fileURLToPath(new URL('../../../', import.meta.url));

/** scripts/harness/. */
export const HARNESS_DIR: string = fileURLToPath(new URL('../../../scripts/harness/', import.meta.url));

/** The Python pty host. */
export const PTYRUN_PATH: string = fileURLToPath(new URL('../../../scripts/harness/ptyrun.py', import.meta.url));

/** Interpreter for ptyrun.py: $SUDOCADE_HARNESS_PYTHON or python3 (3.9+, stdlib only). */
export function pythonCommand(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env['SUDOCADE_HARNESS_PYTHON'] ?? 'python3';
}

/** Whether live pty runs can work here (POSIX with python3; Windows waits for a ConPTY host). */
export function ptySupported(platform: string = process.platform): boolean {
  return platform !== 'win32';
}
