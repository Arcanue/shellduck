/**
 * The terminal session: raw mode, modes pushed on entry and popped on every exit path, the probe,
 * and the I/O seam that lets all of it run against a fake terminal in tests.
 *
 * Restoring the terminal is non-negotiable (Phase 0 gate): after a crash, `kill -9` of the parent,
 * SIGINT/SIGTERM/SIGHUP, and around SIGTSTP/SIGCONT. Leftover kitty keyboard flags in particular
 * turn the user's shell into `CSI … u` gibberish (report 02 §7 #1). Hence one canonical teardown
 * sequence, safe to send to any terminal at any time, which the launcher can also print after a
 * hard kill.
 */

import type { CapsSource, Tier, TerminalCaps, TerminalProfile } from './caps.js';
import type { ColorDepth } from './color.js';
import type { Size } from './geometry.js';
import type { GlyphTier } from './glyph.js';
import type { DecodedEvent } from './input.js';
import type { RawWriter } from './present.js';

/** Kitty keyboard protocol flags (report 02 §2.2 notes). */
export const KittyFlags = {
  /** 1: disambiguate escape codes (Esc, Alt+key and Ctrl+key become unambiguous). */
  Disambiguate: 1,
  /** 2: report event types (press, repeat, release). */
  EventTypes: 2,
  /** 4: report alternate keys (shifted key and base-layout key). */
  AlternateKeys: 4,
  /** 8: report all keys as escape codes (text keys like WASD only report releases with this). */
  AllKeysAsEscapes: 8,
  /** 16: report associated text. An enhancement of flag 8: the kitty spec leaves it undefined without 8. */
  AssociatedText: 16,
} as const;

/**
 * Flags pushed for gameplay: 1|2|4|8 = 15 (synthesis §1 row 4). Every key reports press, repeat and
 * release with its base-layout key; Ctrl+C becomes `CSI 99;5u`. No text is sent (`keyText` derives
 * it from the shifted key).
 */
export const KITTY_FLAGS_GAME = KittyFlags.Disambiguate | KittyFlags.EventTypes | KittyFlags.AlternateKeys | KittyFlags.AllKeysAsEscapes;

/**
 * Flags pushed while a text field has focus: 1 only. Typed text then arrives as plain UTF-8, so IME
 * input, dead keys and non-Latin layouts work, while Esc and Ctrl+keys stay unambiguous `CSI u`. The
 * synthesis said 1|16, but flag 16 is undefined without flag 8 in the kitty spec, and 1|8|16 would
 * turn every keystroke into an escape sequence for no gain in a text field.
 */
export const KITTY_FLAGS_TEXT = KittyFlags.Disambiguate;

/**
 * Which keyboard encoding to ask for. 'game' pushes KITTY_FLAGS_GAME, or turns on win32-input-mode
 * where the kitty protocol is missing but 9001 works (Windows Terminal before 1.25); 'text' pushes
 * KITTY_FLAGS_TEXT and turns win32-input-mode off; 'legacy' pops back to plain bytes. `term/` keeps
 * at most one kitty entry pushed at any time (a switch is pop, then push), so the single pop in the
 * teardown always empties what we pushed.
 */
export type KeyboardMode = 'game' | 'text' | 'legacy';

/**
 * Mouse tracking level: 'buttons' (1000, clicks), 'drag' (1002), 'motion' (1003, hover; enable only
 * while hover matters, throttled to 30 Hz). SGR encoding (1006) is always on when tracking is.
 */
export type MouseTracking = 'off' | 'buttons' | 'drag' | 'motion';

/** Escape sequences shared by `term/`, the presenter and tests. */
export const Seq = {
  altScreenEnter: '\x1b[?1049h',
  altScreenLeave: '\x1b[?1049l',
  cursorHide: '\x1b[?25l',
  cursorShow: '\x1b[?25h',
  cursorShapeDefault: '\x1b[0 q',
  /**
   * DECAWM off while a game is on screen: terminals disagree on some glyph widths, and a glyph the
   * engine measured narrow but the terminal draws wide must not wrap from the last column (on the
   * bottom row that scrolls the whole screen, and the cell diff never repairs the shift).
   */
  autowrapOff: '\x1b[?7l',
  /** DECAWM on: the terminal default, restored by the teardown. */
  autowrapOn: '\x1b[?7h',
  sgrReset: '\x1b[0m',
  titlePush: '\x1b[22;0t',
  titlePop: '\x1b[23;0t',
  /** DEC 2026: begin a synchronized frame. */
  syncBegin: '\x1b[?2026h',
  /** DEC 2026: end a synchronized frame. */
  syncEnd: '\x1b[?2026l',
  /** DSR status request; the terminal answers `CSI 0 n` after parsing everything before it. */
  fence: '\x1b[5n',
  /** DA1, the probe sentinel. */
  da1: '\x1b[c',
  kittyQuery: '\x1b[?u',
  kittyPop: '\x1b[<u',
  mouseSgrOn: '\x1b[?1006h',
  mouseSgrOff: '\x1b[?1006l',
  mouseButtonsOn: '\x1b[?1000h',
  mouseButtonsOff: '\x1b[?1000l',
  mouseDragOn: '\x1b[?1002h',
  mouseDragOff: '\x1b[?1002l',
  mouseMotionOn: '\x1b[?1003h',
  mouseMotionOff: '\x1b[?1003l',
  mousePixelsOn: '\x1b[?1016h',
  mousePixelsOff: '\x1b[?1016l',
  focusOn: '\x1b[?1004h',
  focusOff: '\x1b[?1004l',
  pasteOn: '\x1b[?2004h',
  pasteOff: '\x1b[?2004l',
  themeReportsOn: '\x1b[?2031h',
  themeReportsOff: '\x1b[?2031l',
  inBandResizeOn: '\x1b[?2048h',
  inBandResizeOff: '\x1b[?2048l',
  visibilityOn: '\x1b[?2033h',
  visibilityOff: '\x1b[?2033l',
  /** win32-input-mode (key down and key up on Windows Terminal before 1.25 and ConPTY hosts). */
  win32InputOn: '\x1b[?9001h',
  win32InputOff: '\x1b[?9001l',
} as const;

/** `CSI > flags u`: push kitty keyboard flags (on the alternate screen only). */
export function kittyPush(flags: number): string {
  return `\x1b[>${flags & 0x1f}u`;
}

/**
 * The canonical teardown (report 02 §3.4), in order: pop kitty flags while still on the alternate
 * screen (iTerm2 < 3.7.8 and Windows Terminal < 1.25.3131 share the stacks), switch every mode off,
 * reset SGR, autowrap and cursor, pop the title, leave the alternate screen. Every part is harmless on terminals
 * that never had it on, so it is sent unconditionally. Kitty image deletion (`ESC _ G a=d,d=A ESC \`)
 * is not part of it: APC must never reach Terminal.app, so `term/` adds it only when images were used.
 * After writing it, restore cooked mode.
 */
export const TEARDOWN_SEQUENCE: string = [
  Seq.kittyPop,
  Seq.win32InputOff,
  Seq.mousePixelsOff,
  Seq.mouseMotionOff,
  Seq.mouseDragOff,
  Seq.mouseButtonsOff,
  Seq.mouseSgrOff,
  Seq.focusOff,
  Seq.pasteOff,
  Seq.inBandResizeOff,
  Seq.themeReportsOff,
  Seq.visibilityOff,
  Seq.syncEnd,
  Seq.sgrReset,
  Seq.autowrapOn,
  Seq.cursorShapeDefault,
  Seq.cursorShow,
  Seq.titlePop,
  Seq.altScreenLeave,
].join('');

/** Removes C0/C1 controls, DEL and bidi overrides, so untrusted text is safe inside an OSC string. */
export function stripControls(text: string): string {
  // C0 (including ESC and BEL), DEL and C1, then the bidi embedding, override and isolate controls.
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
}

/** OSC 2 window title. The text is stripped of controls (peer strings can end up in titles). */
export function oscTitle(title: string): string {
  return `\x1b]2;${stripControls(title)}\x1b\\`;
}

/**
 * The I/O seam under a terminal session: the real TTY in production, a scripted fake in tests, a pty
 * in the harness. Only `term/` and the presenter's inline mode write through it.
 */
export interface TermIO {
  /** Both stdin and stdout are TTYs. Without one, nothing is probed and no mode is set (Tier D). */
  readonly isTTY: boolean;
  /** `process.platform`. */
  readonly platform: string;
  /** Environment for fingerprinting (TERM, TERM_PROGRAM, COLORTERM, TMUX, SSH_CONNECTION, …). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Output file descriptor the writer worker will own (1). */
  readonly outFd: number;
  /**
   * stdin delivers the terminal's own VT input sequences (see `EnvCaps.vtInput`). Always true on
   * POSIX. On Windows, `setRawMode(true)` tries to enable ENABLE_VIRTUAL_TERMINAL_INPUT and this
   * reports whether it stuck, so read it after raw mode is on.
   */
  readonly vtInput: boolean;
  /** Current size in cells. */
  size(): Size;
  /** Synchronous write, for the probe and teardown only (frames go through the presenter). */
  write(bytes: Uint8Array | string): void;
  /** Subscribes to stdin chunks; returns an unsubscribe function. */
  onData(listener: (chunk: Uint8Array) => void): () => void;
  /** Subscribes to SIGWINCH-style size changes. */
  onResize(listener: () => void): () => void;
  /** Raw mode on or off. */
  setRawMode(raw: boolean): void;
}

/** User or environment overrides (Settings › Display, `SUDOCADE_TIER`, `NO_COLOR`, `FORCE_COLOR`). */
export interface CapsOverrides {
  /** Caps the tier (it can only go down from what the terminal supports). */
  readonly tier?: Tier;
  readonly colorDepth?: ColorDepth;
  readonly glyphTier?: GlyphTier;
  /** 'legacy' disables the kitty protocol even where it works. */
  readonly keyboard?: 'auto' | 'legacy';
  readonly graphics?: 'auto' | 'cells' | 'kitty' | 'sixel';
  /** Upper bound on the render rate. */
  readonly fpsCap?: number;
  /**
   * Paint panels with SGR 49 so translucent terminals show through (report 02 §7 #18). A theme
   * preference, not a capability: it is validated and cached per terminal with the other overrides
   * and read by theme resolution (the hub reads `SudocadeTerminalSession.overrides`), which then uses
   * DEFAULT_COLOR for `surface.base`; nothing in TerminalCaps changes.
   */
  readonly useTerminalBackground?: boolean;
  /**
   * Cell diffs or full repaints. 'auto' (default) repaints in full under ConPTY (decision O6), where
   * diffs can leave stale fragments; also set by `SUDOCADE_FULL_REPAINT=1`.
   */
  readonly repaint?: 'auto' | 'diff' | 'full';
}

/** Probe settings. */
export interface ProbeOptions {
  /** Sentinel timeout: 250 ms locally, 1500 ms over SSH or a multiplexer (default by environment). */
  readonly timeoutMs?: number;
  /** Paint from the per-terminal cache first and confirm in the background (default true). */
  readonly useCache?: boolean;
  readonly overrides?: CapsOverrides;
  /** Where the record came from when probing is skipped (tests). */
  readonly source?: CapsSource;
  /** Terminal profiles to match against, in priority order (default: the built-ins, from the registry). */
  readonly profiles?: readonly TerminalProfile[];
}

/**
 * A live terminal: owns raw mode, the decoder on stdin, the pushed modes and the teardown. One per
 * process. Implemented in `src/engine/term`.
 */
export interface TerminalSession {
  readonly io: TermIO;
  /** Current capabilities (replaced when a late reply upgrades them). */
  readonly caps: TerminalCaps;
  /** Current size in cells. */
  readonly size: Size;
  /**
   * Decoded input and replies, in order. Input that arrives before the first listener subscribes
   * (typing during the probe) is buffered (bounded) and delivered to it; replies are only delivered
   * live, since a stale probe reply means nothing to a late subscriber. After `resume()` (or a
   * SIGCONT the app did not ask for) the session emits a VisibilityEvent with `visible: true` and then
   * a ResizeEvent with the current size: hosts treat **every ResizeEvent as "repaint everything"**
   * (resize the root and the presenter, which invalidates), so this is also the repaint channel.
   */
  onEvent(listener: (event: DecodedEvent) => void): () => void;
  /** Called when the capability record changes after startup. */
  onCaps(listener: (caps: TerminalCaps) => void): () => void;
  /** Enters the alternate screen and pushes the modes the caps allow. Idempotent. */
  enter(): void;
  /**
   * Routes the session's own output (mode switches, title, suspend and resume sequences) through
   * `writer` once the presenter's writer worker owns fd 1, so these bytes are ordered with frames and
   * never interleave with a frame being written. `undefined` goes back to direct `TermIO.write`
   * (after `presenter.dispose()`). RawWriter has no flush: before a SIGTSTP stop the session queues
   * the teardown and a DA1 sentinel through the writer and stops once the sentinel is answered (the
   * teardown is then written and parsed), or after SUSPEND_WAIT_MS (300 ms) at most.
   */
  attachWriter(writer: RawWriter | undefined): void;
  /**
   * Switches keyboard encoding (kitty: pop, then push; or win32-input-mode on/off), e.g. when a text
   * field gains focus. Callers release held keys first (`ActionTracker.releaseAll`): a key's release
   * can be lost across the switch.
   */
  setKeyboardMode(mode: KeyboardMode): void;
  /**
   * Changes mouse tracking (motion only while hover or a turning view matters). `pixels`: positions in
   * pixels too (1016) where the terminal confirms them and the cell size is known; the decoder is told.
   */
  setMouseTracking(mode: MouseTracking, pixels?: boolean): void;
  /** Sets the window title (OSC 2; the hub uses it to find its own window). */
  setTitle(title: string): void;
  /** Teardown plus cooked mode, before SIGTSTP (POSIX only: Windows has no job-control stop). */
  suspend(): void;
  /** Re-enters after SIGCONT and asks for a full repaint. */
  resume(): void;
  /**
   * Restores the terminal: synchronous, idempotent, safe inside exit and signal handlers and after
   * the writer worker died. With a writer attached it first calls `writer.abortSync()`, so no frame
   * can land after the teardown; then, if `enter()` ran, it writes TEARDOWN_SEQUENCE (plus image
   * cleanup when used) straight to the TTY, and it restores cooked mode. If probe queries are still
   * in flight, cooked mode waits (raw mode on, stdin still read) until their replies land or the
   * probe timeout passes, so the replies are neither echoed nor typed into the user's shell; the
   * screen teardown is never delayed, and exit paths force cooked mode at once. Before `enter()` it writes
   * nothing: the screen was never changed (the probe pops its own kitty push), and the canonical
   * teardown would pop the user's title and move the shell's cursor through `?1049l`. The launcher
   * and `sudocade term-reset` send TEARDOWN_SEQUENCE unconditionally instead.
   */
  restore(): void;
}
