/**
 * The restore check (Phase 0 gate): after the app is gone, is the user's terminal back to normal?
 * Main screen, cursor visible, no mouse / focus / paste reporting, kitty keyboard flags popped on
 * both screens, colours reset, title popped. A leftover kitty flag alone turns the user's shell
 * into `CSI … u` gibberish (report 02 §7 #1), so every exit path must pass this.
 *
 * It reads the app's whole output with a ModeTracker, so it judges the state the bytes leave
 * behind, not whether particular bytes appear: an app that never enabled the mouse does not need
 * to switch it off.
 */

import { RESTORE_MODES, modeIsDefault, trackModes, type ModeState } from './modes.js';
import { streamBytes, type Recording } from './recording.js';

/** Result of a restore check. */
export interface RestoreReport {
  readonly ok: boolean;
  /** One line per thing left wrong, e.g. 'kitty keyboard flags still pushed on the main screen: [15]'. */
  readonly problems: readonly string[];
  readonly state: ModeState;
  /** The last bytes the app wrote, escaped for reading (where the teardown should be). */
  readonly tail: string;
}

/** Options for checkRestore. */
export interface RestoreOptions {
  /** DEC modes not to complain about (e.g. 1 when an app legitimately leaves DECCKM to the shell). */
  readonly ignoreModes?: readonly number[];
  /** Also require the title stack to be balanced (default true). */
  readonly title?: boolean;
  /** Also require SGR attributes and colours to be reset (default true). */
  readonly sgr?: boolean;
}

/** Escapes control bytes so a byte tail is readable in a test failure ('\e[?25h'). */
export function escapeBytes(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    if (b === 0x1b) out += '\\e';
    else if (b === 0x0d) out += '\\r';
    else if (b === 0x0a) out += '\\n';
    else if (b < 0x20 || b === 0x7f) out += `\\x${b.toString(16).padStart(2, '0')}`;
    else out += String.fromCharCode(b);
  }
  return out;
}

/** Checks the terminal state an app's output leaves behind. */
export function checkRestore(input: Recording | Uint8Array, opts: RestoreOptions = {}): RestoreReport {
  const bytes = input instanceof Uint8Array ? input : streamBytes(input, 'out');
  const state = trackModes(bytes);
  const ignore = new Set(opts.ignoreModes ?? []);
  const problems: string[] = [];
  if (state.altScreen) problems.push('still on the alternate screen (no CSI ? 1049 l)');
  for (const [mode, name] of Object.entries(RESTORE_MODES)) {
    const m = Number(mode);
    if (ignore.has(m) || m === 47 || m === 1047 || m === 1049) continue;
    if (!modeIsDefault(state, m)) {
      problems.push(m === 25 ? 'cursor left hidden (no CSI ? 25 h)' : `${name} left ${state.modes.get(m) ? 'on' : 'off'} (CSI ? ${m} ${state.modes.get(m) ? 'h' : 'l'})`);
    }
  }
  if (!modeIsDefault(state, 7) && !ignore.has(7)) problems.push('autowrap left off (CSI ? 7 l)');
  if (state.kitty.main.length > 0) {
    problems.push(`kitty keyboard flags still pushed on the main screen: [${state.kitty.main.join(', ')}] (the shell would get CSI u keys)`);
  }
  if (state.kitty.alt.length > 0) {
    problems.push(`kitty keyboard flags still pushed on the alternate screen: [${state.kitty.alt.join(', ')}] (pop with CSI < u before leaving it)`);
  }
  if (opts.sgr !== false) {
    const left = [...state.sgr.attrs, ...(state.sgr.fg ? ['foreground'] : []), ...(state.sgr.bg ? ['background'] : []), ...(state.sgr.underlineColor ? ['underline colour'] : [])];
    if (left.length > 0) problems.push(`SGR not reset: ${left.join(', ')} (no CSI 0 m at the end)`);
  }
  if (opts.title !== false && state.titleDepth > 0) problems.push(`window title pushed ${state.titleDepth}× but not popped (CSI 23 ; 0 t)`);
  return { ok: problems.length === 0, problems, state, tail: escapeBytes(bytes.subarray(Math.max(0, bytes.length - 240))) };
}
