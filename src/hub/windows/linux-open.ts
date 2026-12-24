/**
 * What the Linux openers share: the size a new hub window asks for, and the one-string command some
 * terminals want.
 */

import { shQuote } from '../home/index.js';

/**
 * The size asked for on Linux. The terminals' own default is 80x24 or less (QTerminal: 58 columns),
 * too small for the wider games. There is no way to ask every desktop how big the screen is, as the
 * macOS and Windows openers do, so this is what fits a 1366x768 laptop at the usual font sizes. A
 * tiling compositor ignores it.
 */
export const LINUX_WINDOW_CELLS = Object.freeze({ columns: 120, rows: 36 });

/** The same as `120x36`, the form most terminals take. */
export const LINUX_WINDOW_GEOMETRY = `${LINUX_WINDOW_CELLS.columns}x${LINUX_WINDOW_CELLS.rows}`;

/** About as much in pixels, for the two that count those (Terminator, QTerminal). */
export const LINUX_WINDOW_PIXELS = '1080x720';

/**
 * `argv` as the one string Terminology's `-e` takes: it joins its arguments with spaces and splits
 * them again like a shell, so every word is quoted. The hub starts no shell itself.
 */
export function oneCommand(argv: readonly string[]): string {
  return argv.map(shQuote).join(' ');
}
