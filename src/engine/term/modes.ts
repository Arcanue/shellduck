/**
 * Terminal modes as state: what is switched on, and the exact bytes that move the terminal from one
 * state to another (report 02 §3.4). Entering, switching the keyboard for a text field, changing
 * mouse tracking, suspending and resuming are all transitions between two ModeStates, so no path can
 * forget a mode the others remember.
 *
 * Three terminal behaviours shape the bytes:
 * - Mouse tracking 1000/1002/1003 is one setting in xterm and xterm.js, not three: resetting any of
 *   them turns tracking off entirely. Lowering the level therefore resets the higher modes and then
 *   sets the target again from the bottom up.
 * - The coordinate encodings 1005/1006/1015/1016 are one setting too, and resetting one returns to
 *   X10, not to the encoding set before it (Ghostty's stream handler, xterm's `extend_coords`). So
 *   leaving 1016 with tracking still on re-selects 1006, or reports would come back as X10 (capped
 *   at column 223, releases without a button).
 * - Kitty keyboard flags are a stack. We keep at most one entry pushed, so a switch is pop then push
 *   and the single pop in TEARDOWN_SEQUENCE always removes exactly what we pushed.
 */

import { spawnSync } from 'node:child_process';
import { Seq, TEARDOWN_SEQUENCE, kittyPush, oscTitle } from '../contracts/index.js';
import type { MouseTracking } from '../contracts/index.js';

/** Every mode the session may switch on, besides the alternate screen and the cursor. */
export interface ModeState {
  readonly mouse: MouseTracking;
  /** 1016 pixel coordinates (only together with mouse tracking). */
  readonly mousePixels: boolean;
  readonly focus: boolean;
  readonly paste: boolean;
  readonly themeReports: boolean;
  readonly inBandResize: boolean;
  readonly visibility: boolean;
  /** Kitty flags we pushed; 0 means nothing is pushed. */
  readonly kittyFlags: number;
  readonly win32Input: boolean;
}

/** Nothing switched on (the terminal's state before `enter()` and after a teardown). */
export const MODES_OFF: ModeState = Object.freeze({
  mouse: 'off',
  mousePixels: false,
  focus: false,
  paste: false,
  themeReports: false,
  inBandResize: false,
  visibility: false,
  kittyFlags: 0,
  win32Input: false,
});

const MOUSE_LEVEL: Readonly<Record<MouseTracking, number>> = { off: 0, buttons: 1, drag: 2, motion: 3 };
const MOUSE_MODES = [
  { level: 1, on: Seq.mouseButtonsOn, off: Seq.mouseButtonsOff },
  { level: 2, on: Seq.mouseDragOn, off: Seq.mouseDragOff },
  { level: 3, on: Seq.mouseMotionOn, off: Seq.mouseMotionOff },
] as const;

function mouseOff(from: ModeState, to: ModeState): string {
  const a = MOUSE_LEVEL[from.mouse];
  const b = MOUSE_LEVEL[to.mouse];
  let out = '';
  if (from.mousePixels && a > 0 && !(to.mousePixels && b > 0)) out += Seq.mousePixelsOff;
  for (const m of [...MOUSE_MODES].reverse()) {
    if (a >= m.level && b < m.level) out += m.off;
  }
  if (a > 0 && b === 0) out += Seq.mouseSgrOff;
  return out;
}

function mouseOn(from: ModeState, to: ModeState): string {
  const a = MOUSE_LEVEL[from.mouse];
  const b = MOUSE_LEVEL[to.mouse];
  if (b === 0) return '';
  let out = '';
  // SGR encoding before any tracking mode (report 02 §3.4), so no report goes out in X10 encoding.
  if (a === 0) out += Seq.mouseSgrOn;
  // Raising adds the missing levels; lowering (or starting) sets every level up to the target,
  // because resetting the higher mode left tracking off.
  const from1 = b > a && a > 0 ? a + 1 : 1;
  if (b !== a) {
    for (const m of MOUSE_MODES) {
      if (m.level >= from1 && m.level <= b) out += m.on;
    }
  }
  if (to.mousePixels && !(from.mousePixels && a > 0)) out += Seq.mousePixelsOn;
  // `?1016l` (in mouseOff) left the encoding at X10: select SGR again.
  else if (from.mousePixels && a > 0 && !to.mousePixels) out += Seq.mouseSgrOn;
  return out;
}

const FLAG_MODES = [
  { key: 'focus', on: Seq.focusOn, off: Seq.focusOff },
  { key: 'paste', on: Seq.pasteOn, off: Seq.pasteOff },
  { key: 'inBandResize', on: Seq.inBandResizeOn, off: Seq.inBandResizeOff },
  { key: 'themeReports', on: Seq.themeReportsOn, off: Seq.themeReportsOff },
  { key: 'visibility', on: Seq.visibilityOn, off: Seq.visibilityOff },
] as const;

/**
 * The bytes that change the terminal from `from` to `to`: everything that goes off first (in the
 * teardown's order, kitty pop first), then everything that comes on (in report 02 §3.4's order,
 * keyboard last). Empty when nothing changes.
 */
export function transition(from: ModeState, to: ModeState): string {
  let out = '';
  const kittyChanges = from.kittyFlags !== to.kittyFlags;
  if (kittyChanges && from.kittyFlags !== 0) out += Seq.kittyPop;
  if (from.win32Input && !to.win32Input) out += Seq.win32InputOff;
  out += mouseOff(from, to);
  for (const m of FLAG_MODES) {
    if (from[m.key] && !to[m.key]) out += m.off;
  }
  out += mouseOn(from, to);
  for (const m of FLAG_MODES) {
    if (!from[m.key] && to[m.key]) out += m.on;
  }
  if (kittyChanges && to.kittyFlags !== 0) out += kittyPush(to.kittyFlags);
  if (!from.win32Input && to.win32Input) out += Seq.win32InputOn;
  return out;
}

/**
 * Entering the alternate screen: switch screens, hide the cursor, turn autowrap off (see
 * `Seq.autowrapOff`), push the title (so the teardown's pop restores the user's), and set ours.
 * Modes follow through `transition(MODES_OFF, …)`.
 */
export function enterPrefix(title: string | undefined): string {
  return screenPrefix() + Seq.titlePush + (title !== undefined ? oscTitle(title) : '');
}

/**
 * The screen state a game needs, without the title push: for re-asserting it after a stop the app
 * did not ask for (the shell may have changed any of it, and the title was never popped).
 */
export function screenPrefix(): string {
  return Seq.altScreenEnter + Seq.cursorHide + Seq.autowrapOff;
}

/** Deletes every kitty image (APC: only for terminals that passed `probe.apcSafe`). */
export const KITTY_DELETE_IMAGES = '\x1b_Ga=d,d=A\x1b\\';

/**
 * The teardown for this session: TEARDOWN_SEQUENCE, plus kitty image deletion right after the pop
 * when images were shown (report 02 §3.4). APC never goes to a terminal that is not APC-safe.
 */
export function teardownSequence(options: { readonly images: boolean }): string {
  if (!options.images) return TEARDOWN_SEQUENCE;
  return Seq.kittyPop + KITTY_DELETE_IMAGES + TEARDOWN_SEQUENCE.slice(Seq.kittyPop.length);
}

// ─── `sudocade term-reset` and the launcher ────────────────────────────────────────────────────────

/**
 * What `sudocade term-reset` writes: the canonical teardown. It is harmless on any terminal in any
 * state, so the hub launcher can print it unconditionally after the hub exits, even after a
 * `kill -9` that ran no handler at all.
 */
export const TERM_RESET_SEQUENCE: string = TEARDOWN_SEQUENCE;

/** What `resetTerminal` needs. */
export interface TermResetDeps {
  /** Synchronous write to the terminal (`TermIO.write`). */
  readonly write: (bytes: string) => void;
  readonly platform: string;
  /** Raw mode switch (`TermIO.setRawMode`), used on Windows. */
  readonly setRawMode?: (raw: boolean) => void;
  /**
   * Restores cooked mode on POSIX. Default: `stty sane` with the terminal as stdin. A fresh process
   * cannot do this with `setRawMode(false)`: libuv restores the settings it saw when it first went
   * raw, and after a hard kill those are the dead hub's raw settings.
   */
  readonly stty?: () => boolean;
}

function sttySane(): boolean {
  const result = spawnSync('stty', ['sane'], { stdio: ['inherit', 'ignore', 'ignore'], timeout: 2000 });
  return result.status === 0;
}

/**
 * `sudocade term-reset`: writes the teardown and restores cooked mode. Returns false when cooked mode
 * could not be restored (no `stty`, stdin not a terminal); the escape sequences are written anyway.
 */
export function resetTerminal(deps: TermResetDeps): boolean {
  deps.write(TERM_RESET_SEQUENCE);
  if (deps.platform === 'win32') {
    // libuv sets the console's line mode explicitly when leaving raw mode, so a raw/cooked toggle
    // resets whatever a crashed process left behind.
    if (deps.setRawMode === undefined) return false;
    try {
      deps.setRawMode(true);
      deps.setRawMode(false);
      return true;
    } catch {
      return false;
    }
  }
  try {
    return (deps.stty ?? sttySane)();
  } catch {
    return false;
  }
}

/**
 * A POSIX `sh` command that restores the terminal: for the launcher script (`bin/sudocade-hub`) to run
 * after the hub exits, however it exited. Uses only `printf` and `stty`.
 */
export function teardownShellCommand(): string {
  return `${teardownPrintfCommand()}; stty sane 2>/dev/null`;
}

/** The `printf` half of `teardownShellCommand`: the escape sequences only, no line-mode change. */
export function teardownPrintfCommand(): string {
  if (/['%\\]/.test(TERM_RESET_SEQUENCE)) throw new Error('teardown sequence cannot be quoted for printf');
  return `printf '${TERM_RESET_SEQUENCE.replaceAll('\x1b', '\\033')}'`;
}

/**
 * The same for PowerShell (Windows launcher). `[char]27` works in Windows PowerShell 5.1, which has
 * no `` `e `` escape.
 */
export function teardownPowerShellCommand(): string {
  if (/["`$]/.test(TERM_RESET_SEQUENCE)) throw new Error('teardown sequence cannot be quoted for PowerShell');
  return `$e=[char]27; [Console]::Write("${TERM_RESET_SEQUENCE.replaceAll('\x1b', '${e}')}")`;
}
