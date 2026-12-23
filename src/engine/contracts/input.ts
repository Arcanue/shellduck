/**
 * Input events: what the stdin decoder (`src/engine/input`) produces from raw bytes, and the
 * held-key and pointer state real-time games read every tick.
 *
 * One decoder owns stdin (report 02 §3.1 #6, report 05 §3.3). It turns bytes into:
 * - **InputEvent**s, which the router hands to the focused widget or the running game, and
 * - **TermReply**s, the terminal's answers to probes and frame fences, which go to `term/` and the
 *   presenter and never reach a game (a late OSC 11 reply must not become Alt+`]` plus text).
 *
 * Keyboard input arrives in three encodings:
 * - **kitty** (CSI u): with flags 15 pushed for games, every key reports press, repeat and release
 *   plus its shifted and base-layout keys; with flag 1 for text fields, typed text arrives as text
 *   (terminal.ts explains the flag choice).
 * - **win32** (`CSI ? 9001 h`, win32-input-mode): Windows Terminal before 1.25 and other ConPTY hosts
 *   report key down and key up as serialized KEY_EVENT_RECORDs, so they also give real holds.
 * - **legacy** (xterm/VT bytes): presses only (auto-repeat looks like more presses), so holds are
 *   inferred (Tier B, see HeldKeys).
 *
 * Rules every encoding follows, so consumers never care which one was active:
 * - **Ctrl+C never raises SIGINT** (raw mode, and kitty sends `CSI 99;5u`); it always arrives as key
 *   'c' with Mod.Ctrl, and the global keymap binds it to quit or confirm.
 * - Legacy input cannot tell Tab from Ctrl+I, Enter from Ctrl+M, Backspace from Ctrl+H (or Ctrl+?)
 *   and Esc from Ctrl+[; the decoder reports the named key, which is what players mean.
 * - Shift+Tab (legacy `CSI Z`) is key 'tab' with Mod.Shift; the keypad centre without NumLock
 *   (legacy `CSI E`, kitty `CSI 1 E` or 57427) is 'kpbegin'.
 */

import type { Size } from './geometry.js';

/**
 * Modifier bits. Same layout as the kitty protocol's modifier value minus one (and xterm's legacy
 * `CSI 1;<1+mods>` parameter), so decoding is a subtraction.
 */
export const Mod = {
  Shift: 1,
  Alt: 2,
  Ctrl: 4,
  Super: 8,
  Hyper: 16,
  Meta: 32,
  CapsLock: 64,
  NumLock: 128,
} as const;

/** Lock-key bits. Matching ignores them: Caps Lock must not break a binding. */
export const LOCK_MODS = Mod.CapsLock | Mod.NumLock;

/** Modifiers that turn a key into a command: with any of them held, a key produces no text. */
export const COMMAND_MODS = Mod.Ctrl | Mod.Alt | Mod.Super | Mod.Hyper | Mod.Meta;

/**
 * Every named (non-printing) key except the function keys, which are `f1`…`f35`. The list follows
 * the kitty protocol's functional-key table, so every key a kitty terminal can report has a name;
 * legacy and win32 input produce a subset. Modifier keys arrive as keys of their own only with kitty
 * flag 8 (all keys as escapes) or win32-input-mode.
 */
export const SPECIAL_KEY_NAMES = Object.freeze([
  'escape',
  'enter',
  'tab',
  'backspace',
  'space',
  'insert',
  'delete',
  'left',
  'right',
  'up',
  'down',
  'pageup',
  'pagedown',
  'home',
  'end',
  'capslock',
  'scrolllock',
  'numlock',
  'printscreen',
  'pause',
  'menu',
  // Keypad. Digits and operators report as these keys (not as '1', '+') whenever the terminal can
  // tell them apart, so a game can bind the numpad separately from the number row.
  'kp0',
  'kp1',
  'kp2',
  'kp3',
  'kp4',
  'kp5',
  'kp6',
  'kp7',
  'kp8',
  'kp9',
  'kpdecimal',
  'kpdivide',
  'kpmultiply',
  'kpsubtract',
  'kpadd',
  'kpenter',
  'kpequal',
  'kpseparator',
  'kpleft',
  'kpright',
  'kpup',
  'kpdown',
  'kppageup',
  'kppagedown',
  'kphome',
  'kpend',
  'kpinsert',
  'kpdelete',
  'kpbegin',
  // Media keys (kitty flag 8 only; most terminals keep them for the OS).
  'mediaplay',
  'mediapause',
  'mediaplaypause',
  'mediareverse',
  'mediastop',
  'mediafastforward',
  'mediarewind',
  'medianext',
  'mediaprev',
  'mediarecord',
  'volumedown',
  'volumeup',
  'mute',
  // Modifier keys as keys (kitty flag 8, win32-input-mode).
  'leftshift',
  'leftctrl',
  'leftalt',
  'leftsuper',
  'lefthyper',
  'leftmeta',
  'rightshift',
  'rightctrl',
  'rightalt',
  'rightsuper',
  'righthyper',
  'rightmeta',
  'isoshift3',
  'isoshift5',
  /**
   * A pure text event with no key behind it: kitty key number 0 (IME commits, OS-composed
   * characters) or a non-ASCII character typed under legacy input that maps to no key. `text`
   * carries what was typed; `code` is 'unidentified' too.
   */
  'unidentified',
] as const);

/** Highest function key any encoding reports (kitty: F1–F35). */
export const MAX_FUNCTION_KEY = 35;

/** Names of non-printing keys. Printable keys are named by their character instead (see KeyName). */
export type SpecialKey = (typeof SPECIAL_KEY_NAMES)[number] | `f${number}`;

const SPECIAL_KEY_SET: ReadonlySet<string> = new Set(SPECIAL_KEY_NAMES);
const FUNCTION_KEY = /^f([1-9]|[12][0-9]|3[0-5])$/;

/** True when `name` is a SpecialKey (including `f1`…`f35`), false for printable keys. */
export function isSpecialKey(name: string): name is SpecialKey {
  return SPECIAL_KEY_SET.has(name) || FUNCTION_KEY.test(name);
}

/**
 * A key's name. Special keys use the SpecialKey names (space is 'space', not ' '). Printable keys
 * use their **unshifted** character in lower case: Shift+A is key 'a' with Mod.Shift and text 'A'.
 * Legacy input cannot know the unshifted form of punctuation, so `?` arrives as key '?' there and
 * as key '/' with Shift under kitty; keymaps bind punctuation by text for that reason (keyText).
 */
export type KeyName = SpecialKey | (string & {});

/** Key event phase. Legacy input only ever produces 'press' (repeats are indistinguishable). */
export type KeyAction = 'press' | 'repeat' | 'release';

/** Which encoding an event was decoded from (see the file comment). */
export type InputSource = 'kitty' | 'win32' | 'legacy';

/** A key press, repeat or release. */
export interface KeyEvent {
  readonly type: 'key';
  readonly action: KeyAction;
  /** Logical key under the active layout (see KeyName). */
  readonly key: KeyName;
  /**
   * Base-layout (physical position, US-QWERTY naming) key from kitty flag 4 or win32-input-mode;
   * equals `key` when the terminal does not report it. Games bind movement by `code` so WASD works on
   * AZERTY and Dvorak.
   */
  readonly code: KeyName;
  /** The shifted key, when reported (kitty flag 4 sends it only while Shift is held: '/' → '?'). */
  readonly shifted?: string;
  /**
   * Text the key produced, when the terminal reported it: legacy and win32 input always, kitty only
   * with flag 16 (never in game mode). Absent on releases. Use `keyText(ev)` to also get the text a
   * game-mode kitty event implies. Never contains control characters.
   */
  readonly text?: string;
  /** Mod bits, lock keys included (mask with `~LOCK_MODS` when matching). */
  readonly mods: number;
  readonly source: InputSource;
  /** Decode time, ms on the engine clock. For hold inference and UI timing, never for `step()`. */
  readonly time: number;
}

/**
 * The text a key event stands for: `text` when the terminal sent it, otherwise derived from the key
 * the way the terminal would have (kitty game mode sends no text). Shift picks the reported shifted
 * key (or upper-cases a–z), Caps Lock flips the case of a–z, 'space' is ' '. Undefined for named keys,
 * for keys with a command modifier held (Ctrl/Alt/Super/Hyper/Meta) and when Shift is held on
 * punctuation whose shifted form the terminal did not report.
 */
export function keyText(ev: Pick<KeyEvent, 'key' | 'text' | 'shifted' | 'mods'>): string | undefined {
  if (ev.text !== undefined) return ev.text;
  if ((ev.mods & COMMAND_MODS) !== 0) return undefined;
  if (ev.key === 'space') return ' ';
  if (isSpecialKey(ev.key) || [...ev.key].length !== 1) return undefined;
  const shift = (ev.mods & Mod.Shift) !== 0;
  if (/^[a-z]$/.test(ev.key)) {
    const upper = shift !== ((ev.mods & Mod.CapsLock) !== 0);
    return upper ? (shift && ev.shifted !== undefined ? ev.shifted : ev.key.toUpperCase()) : ev.key;
  }
  if (shift) return ev.shifted;
  return ev.key;
}

/** Mouse buttons. 'none' is a plain move with nothing held. */
export type MouseButton = 'left' | 'middle' | 'right' | 'back' | 'forward' | 'none';

/**
 * Mouse event phase. 'drag' is motion with a button held; 'move' is motion without (needs 1003).
 * 'click' is never decoded: the router synthesizes it after an 'up' that ends a 'down' of the same
 * button on the same hit target (synthesis §4.2), and delivers it after the 'up'.
 */
export type MouseAction = 'down' | 'up' | 'click' | 'move' | 'drag' | 'wheel';

/** Wheel direction (SGR buttons 64–67). Horizontal wheel is how FPS games turn (report 05 §3.4). */
export type WheelDirection = 'up' | 'down' | 'left' | 'right';

/** Presses closer together than this (same button, same cell) count as a double or triple click. */
export const MULTI_CLICK_MS = 400;

/** A mouse report (SGR 1006, optionally with 1016 pixel coordinates), or a synthesized click. */
export interface MouseInputEvent {
  readonly type: 'mouse';
  readonly action: MouseAction;
  /** Button pressed, released, clicked or held during a drag; 'none' for moves and wheel. */
  readonly button: MouseButton;
  /** Set only when `action` is 'wheel'. */
  readonly wheel?: WheelDirection;
  /**
   * Wheel only: notches in this event, ≥ 1. The decoder merges consecutive reports in the same
   * direction from one stdin chunk, so a fast trackpad swipe is a few events rather than dozens and
   * a game can turn by `notches × step`. (Fractional once high-resolution scroll lands.)
   */
  readonly notches?: number;
  /** 'click' only: 1 for a single click, 2 for a double click, 3 for a triple (MULTI_CLICK_MS). */
  readonly clicks?: number;
  /**
   * Zero-based cell column and row. Screen-relative from the decoder; the router rewrites them to be
   * relative to the receiving view's origin before a game or widget sees them.
   */
  readonly x: number;
  readonly y: number;
  /**
   * Pixel position in the same coordinate space (relative to the view's top-left pixel), when 1016 is
   * on and the cell size is known. Convert to cells or sub-cells with `InputCaps.cellPx`. Zero-based:
   * terminals report SGR-Pixels 1-based like SGR cells, and the decoder subtracts the 1 (the pty
   * harness sends the 1-based centre pixel of the cell it clicks).
   */
  readonly px?: number;
  readonly py?: number;
  /**
   * Movement since the previous mouse report, in cells (0 on the first report and on clicks).
   * Terminals have no pointer lock, so the absolute position stops at the window edge while deltas
   * keep coming as long as the pointer moves: this is what delta mouse-look reads.
   */
  readonly dx: number;
  readonly dy: number;
  /** Movement since the previous report in pixels, when pixel reports are on. */
  readonly dpx?: number;
  readonly dpy?: number;
  /** Mod bits held during the report (Shift may be eaten by the terminal for text selection). */
  readonly mods: number;
  readonly time: number;
}

/** Window focus gained or lost (1004). Losing focus releases every held key and pauses games. */
export interface FocusInputEvent {
  readonly type: 'focus';
  readonly focused: boolean;
  readonly time: number;
}

/**
 * Bracketed paste (2004). `text` is raw and may contain control characters: sanitize before showing
 * it anywhere (Surface.text() drops controls) and never feed it to a terminal sequence.
 */
export interface PasteEvent {
  readonly type: 'paste';
  readonly text: string;
  /**
   * The paste was longer than `DecoderOptions.maxPasteBytes`; `text` holds the first part, cut at a
   * code point boundary. Widgets should say so rather than silently keep half a friend code.
   */
  readonly truncated: boolean;
  readonly time: number;
}

/**
 * The terminal changed size (SIGWINCH, the Windows console's resize poll, or in-band 2048 reports
 * with pixel sizes). Pixel sizes also change on font zoom with the cell count unchanged, so `term/`
 * re-derives `TerminalCaps.cellPx` from every resize and re-checks whether pixel mouse (1016) can stay
 * on; consumers get that through `TerminalSession.onCaps`.
 */
export interface ResizeEvent {
  readonly type: 'resize';
  readonly cols: number;
  readonly rows: number;
  /** Text-area size in pixels, when known (2048 or CSI 14 t). */
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly time: number;
}

/**
 * The window became hidden or visible (2033, Ghostty 1.4 and kitty). Hidden → sleep. On the wire it
 * is `CSI ? 999 ; 1 n` (visible) or `CSI ? 999 ; 2 n` (hidden): both strings sit next to the 2031
 * colour-scheme reports (`CSI ? 997 ; 1|2 n`) in Ghostty 1.4's binary, and 1/2 follow 997's set/reset
 * convention. The 1 = visible reading is still to be confirmed on hardware (Phase 0 follow-up).
 * `term/` also emits one with `visible: false` before a SIGTSTP stop and `visible: true` after resume.
 */
export interface VisibilityEvent {
  readonly type: 'visibility';
  readonly visible: boolean;
  readonly time: number;
}

/** Everything the router may deliver to widgets and games. */
export type InputEvent = KeyEvent | MouseInputEvent | FocusInputEvent | PasteEvent | ResizeEvent | VisibilityEvent;

/**
 * A terminal's answer to a query, or an unsolicited report the term layer handles. Shapes follow the
 * probe in report 02 §3.2. Never routed to games.
 */
export type TermReply =
  /** `CSI ? Ps ; … c`: the probe sentinel. */
  | { readonly type: 'reply'; readonly kind: 'da1'; readonly attrs: readonly number[]; readonly time: number }
  /** `CSI > Pp ; Pv ; Pc c`. */
  | { readonly type: 'reply'; readonly kind: 'da2'; readonly params: readonly number[]; readonly time: number }
  /** `CSI ? mode ; value $ y` (DECRPM). value: 0 unknown, 1 set, 2 reset, 3 permanently set, 4 permanently reset. */
  | { readonly type: 'reply'; readonly kind: 'decrpm'; readonly mode: number; readonly value: 0 | 1 | 2 | 3 | 4; readonly time: number }
  /** `CSI ? flags u`: current kitty keyboard flags. */
  | { readonly type: 'reply'; readonly kind: 'kittyKeyboard'; readonly flags: number; readonly time: number }
  /** `DCS > | text ST` (XTVERSION). */
  | { readonly type: 'reply'; readonly kind: 'xtversion'; readonly text: string; readonly time: number }
  /** `OSC code ; data (BEL|ST)`, e.g. 10/11 default colours, 4 palette entries. */
  | { readonly type: 'reply'; readonly kind: 'osc'; readonly code: number; readonly data: string; readonly time: number }
  /** `CSI row ; col R` (cursor position report), converted to zero-based. Used by the width probe. */
  | { readonly type: 'reply'; readonly kind: 'cpr'; readonly row: number; readonly col: number; readonly time: number }
  /** `CSI n n` device status; `CSI 0 n` acknowledges a frame fence (`CSI 5 n`). */
  | { readonly type: 'reply'; readonly kind: 'dsr'; readonly status: number; readonly time: number }
  /** `CSI op ; a ; b t` window reports: 4 = text area px (h, w), 6 = cell px (h, w), 8 = size in cells. */
  | { readonly type: 'reply'; readonly kind: 'window'; readonly op: number; readonly params: readonly number[]; readonly time: number }
  /** `APC G … ST` kitty graphics response. */
  | { readonly type: 'reply'; readonly kind: 'kittyGraphics'; readonly payload: string; readonly time: number }
  /** `DCS 1 + r … ST` / `DCS 0 + r ST` (XTGETTCAP), hex-decoded. */
  | { readonly type: 'reply'; readonly kind: 'xtgettcap'; readonly ok: boolean; readonly entries: Readonly<Record<string, string>>; readonly time: number }
  /** `DCS 1 $ r … ST` / `DCS 0 $ r ST` (DECRQSS). */
  | { readonly type: 'reply'; readonly kind: 'decrqss'; readonly ok: boolean; readonly data: string; readonly time: number }
  /** `CSI ? 997 ; 1|2 n`: the colour scheme changed (2031); 1 = dark. Re-query OSC 10/11. */
  | { readonly type: 'reply'; readonly kind: 'colorScheme'; readonly dark: boolean; readonly time: number }
  /** A complete sequence nobody understood. Logged in debug builds, otherwise dropped. */
  | { readonly type: 'reply'; readonly kind: 'unknown'; readonly raw: string; readonly time: number };

/** The `kind` of a TermReply. */
export type TermReplyKind = TermReply['kind'];

/** Anything the decoder produces. */
export type DecodedEvent = InputEvent | TermReply;

/** Decoder settings. */
export interface DecoderOptions {
  /**
   * How long a lone ESC waits for the rest of a sequence before it counts as the Escape key:
   * 25–50 ms locally, ≥100 ms over SSH (report 02 §7 #5). Irrelevant once kitty flag 1 is on.
   */
  readonly escTimeoutMs: number;
  /**
   * Largest paste kept, in UTF-8 bytes; the rest is dropped (`PasteEvent.truncated`) so a huge paste
   * cannot stall the loop or grow memory without bound while the decoder waits for `ESC [ 201 ~`.
   */
  readonly maxPasteBytes: number;
  /**
   * How long after the probe well-formed reply shapes are still swallowed as replies (≥3000 ms,
   * report 02 §3.1 #6), so a slow answer is never read as typing.
   */
  readonly lateReplyWindowMs: number;
}

/**
 * Default decoder settings for a local terminal. 64 KiB is far more than any field in the hub takes
 * (names, friend codes, host:port) and still bounds what a stuck paste can hold.
 */
export const DECODER_DEFAULTS: DecoderOptions = Object.freeze({ escTimeoutMs: 30, maxPasteBytes: 64 * 1024, lateReplyWindowMs: 3000 });

/**
 * Incremental stdin decoder. Pure state machine: no I/O, no timers. The host feeds it bytes and arms
 * a timer for `deadline`, so it is fully testable with recorded byte streams.
 */
export interface InputDecoder {
  /** Feeds bytes read from stdin at time `now`; returns the events those bytes completed. */
  feed(bytes: Uint8Array | string, now: number): readonly DecodedEvent[];
  /** Resolves a pending ambiguous prefix (a lone ESC) once `now` ≥ `deadline`. */
  flush(now: number): readonly DecodedEvent[];
  /** When a pending prefix must be flushed (engine-clock ms), or undefined when nothing is pending. */
  readonly deadline: number | undefined;
  /**
   * Announces an expected reply, to settle sequences that are ambiguous by shape: `CSI 1;5 R` is a
   * CPR while a 'cpr' is expected and Ctrl+F3 otherwise. It also opens the late-reply window
   * (`lateReplyWindowMs`), which starts at `now` when given, else at the next `feed`/`flush` time
   * (the decoder has no clock of its own).
   */
  expect(kind: TermReplyKind, now?: number): void;
  /** Drops any partial sequence (after a terminal reset or mode change). */
  reset(): void;
  /**
   * Tells the decoder that 1016 pixel mouse reports are on (with the cell size in pixels) or off
   * (undefined). SGR-Pixels reports look exactly like SGR cell reports, so without this a pixel
   * report would be read as a cell far off screen. `term/` calls it whenever it switches 1016 or the
   * cell size changes (font zoom, resize).
   */
  setMousePixels(cellPx: Size | undefined): void;
  /**
   * Tells the decoder which keyboard encodings the terminal is in. `term/` calls it whenever it
   * pushes or pops kitty flags or switches win32-input-mode, before those bytes go out.
   * - `kitty`: kitty flag 1 (disambiguate) is honoured, so Escape arrives as `CSI 27 u` and a bare ESC
   *   can only start a sequence (report 02 §7 #5). A prefix still incomplete at the deadline is a
   *   sequence split by a slow link: it gets the reply patience and is then dropped, never typed as
   *   a spurious Escape plus the tail as keys (which would also lose a split key release).
   * - `win32`: 9001 is on. `CSI … _` records are decoded only then; otherwise they are garbage.
   * A decoder nobody tells assumes legacy keys and accepts win32 records (tests and tools).
   */
  setKeyboardModes(modes: DecoderKeyboardModes): void;
}

/** The keyboard encodings in force, for `InputDecoder.setKeyboardModes`. */
export interface DecoderKeyboardModes {
  readonly kitty: boolean;
  readonly win32: boolean;
}

/** Auto-repeat timing used to infer holds on Tier B terminals. */
export interface RepeatTiming {
  /** OS delay before the first repeat. */
  readonly delayMs: number;
  /** Interval between repeats. */
  readonly intervalMs: number;
  /** True once measured from this player's own holds (stored in the profile). */
  readonly learned: boolean;
}

/**
 * Starting values for hold inference (report 02 §4.2): X11 660 ms at 25 Hz, GNOME 500 ms at ~33 Hz,
 * Windows ~500 ms at ~30 Hz; macOS and Hyprland vary, so the tracker learns them.
 */
export const HOLD_INFERENCE_DEFAULTS = Object.freeze({
  /** Assumed delay before the first repeat. */
  delayMs: 550,
  /** Slack added to the delay before a silent key counts as released (plus RTT jitter over SSH). */
  slackMs: 80,
  /** Assumed repeat interval. */
  intervalMs: 35,
  /** A key with no repeat for this many intervals counts as released. */
  intervalMultiplier: 2.5,
  /**
   * Tier A safety net: a held key with no event for this long is released anyway, because a release
   * can be lost when focus leaves mid-hold (report 02 §7 #3).
   */
  staleReleaseMs: 1000,
});

/**
 * Which keys are down right now, by base-layout `code`. Tier A reports real holds from release
 * events; Tier B infers them from auto-repeat, which cannot see two keys at once (only the last
 * pressed key repeats) and lags about one repeat delay on release.
 */
export interface HeldKeys {
  /** True while the key is down. */
  isHeld(code: KeyName): boolean;
  /** How long the key has been down at `now` (ms), or 0. */
  heldMs(code: KeyName, now: number): number;
  /** Keys currently down, in press order. */
  held(): readonly KeyName[];
  /** True when holds are inferred from auto-repeat rather than reported by the terminal. */
  readonly inferred: boolean;
}

/** The mutable tracker behind HeldKeys, driven by the input router. */
export interface HeldKeysTracker extends HeldKeys {
  /** Feeds a key event (press, repeat or release). */
  update(ev: KeyEvent): void;
  /**
   * What `ev` means given the current state, without changing it: its own action on Tier A; on
   * Tier B a legacy 'press' of a key already held is an auto-repeat ('repeat'). Action trackers call
   * it before `update` so repeats only fire actions with `repeat: true`. Optional: trackers without
   * inference may leave it out (the event's own action is used).
   */
  classify?(ev: KeyEvent): KeyAction;
  /**
   * Advances inference timers; returns synthesized 'release' events for keys that went quiet (Tier B)
   * or whose release was lost (the Tier A stale-release net). The **owner of the receiver** calls it
   * once per fixed step, before sampling: the game host does, and feeds every returned release
   * through `ActionTracker.feed` (so release chords and `released()` fire) and to `game.input()`, the
   * same way a real release would arrive.
   */
  tick(now: number): readonly KeyEvent[];
  /** Releases every key (focus lost, window hidden, game paused); returns the synthesized releases. */
  releaseAll(now: number): readonly KeyEvent[];
  /** Current repeat timing (defaults until learned). */
  readonly repeat: RepeatTiming;
}

/**
 * The pointer as one receiver (a game view, a widget) sees it, kept up to date by the router between
 * events. Real-time games read it in `sample()`: joystick-look turns by how far `x` sits from the
 * view's centre, delta-look by `moveX`, and a held button is the one hold that works on Tier B
 * (report 02 §0 #3: SGR mouse reports press and release everywhere).
 */
export interface PointerState {
  /** At least one mouse report arrived since tracking was switched on. Until then the rest is 0. */
  readonly known: boolean;
  /** Last position in cells, relative to the receiver's view; may lie outside it. */
  readonly x: number;
  readonly y: number;
  /** Last position in pixels, when pixel reports are on. */
  readonly px?: number;
  readonly py?: number;
  /** The last position lies inside the receiver's view. */
  readonly inside: boolean;
  /** Buttons currently down ('none' never appears). Cleared on focus loss, like held keys. */
  readonly buttons: ReadonlySet<MouseButton>;
  /** Motion summed since the previous fixed step (cells; pixels when known). Reset by the host. */
  readonly moveX: number;
  readonly moveY: number;
  readonly movePx?: number;
  readonly movePy?: number;
  /** Wheel notches summed since the previous fixed step: +x is right, +y is down. */
  readonly wheelX: number;
  readonly wheelY: number;
}
