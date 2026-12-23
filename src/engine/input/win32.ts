/**
 * win32-input-mode (`CSI ? 9001 h`): Windows Terminal before 1.25 and other ConPTY hosts serialize
 * each console KEY_EVENT_RECORD as `CSI Vk ; Sc ; Uc ; Kd ; Cs ; Rc _`:
 *
 * | Field | Meaning                                   | Default |
 * |-------|-------------------------------------------|---------|
 * | Vk    | virtual-key code (follows the layout)     | 0       |
 * | Sc    | scan code (the physical key)              | 0       |
 * | Uc    | UTF-16 code unit the key produced         | 0       |
 * | Kd    | 1 key down, 0 key up                      | 0       |
 * | Cs    | dwControlKeyState flags                   | 0       |
 * | Rc    | repeat count                              | 1       |
 *
 * This gives real key-up events (so Windows players get true holds without the kitty protocol), the
 * physical key for `code`, and the layout's character. Quirks handled here:
 * - Auto-repeat is a key-down for a key already down; the record does not say so, so the decoder
 *   remembers which keys are down to tell a press from a repeat.
 * - AltGr arrives as Right Alt + Left Ctrl. When it produced a printable character, those two are
 *   dropped from the modifiers, so `é` on a Polish layout is text, not Ctrl+Alt+E.
 * - Characters outside the BMP (emoji, from the emoji panel or an IME) arrive as two records, one per
 *   UTF-16 surrogate, usually with VK_PACKET (0xE7) or Vk 0. They are joined into one text event.
 * - With NumLock off the keypad sends navigation VKs; the scan code (without ENHANCED_KEY) tells
 *   them apart from the arrow block, and they are named kphome, kpup, … as under kitty.
 */

import { LOCK_MODS, Mod, isSpecialKey, type KeyAction, type KeyEvent, type KeyName } from '../contracts/index.js';
import { WIN32_KEYPAD_NAV, WIN32_OEM_US, WIN32_SCAN_CODES, WIN32_SCAN_ENHANCED, WIN32_VK_KEYS } from './keys.js';
import { isControlCodePoint } from './utf8.js';

/** dwControlKeyState bits. */
const RIGHT_ALT = 0x0001;
const LEFT_ALT = 0x0002;
const RIGHT_CTRL = 0x0004;
const LEFT_CTRL = 0x0008;
const SHIFT = 0x0010;
const NUMLOCK = 0x0020;
const CAPSLOCK = 0x0080;
const ENHANCED = 0x0100;

const VK_SHIFT = 0x10;
const VK_CONTROL = 0x11;
const VK_MENU = 0x12;
const VK_PACKET = 0xe7;

/** Navigation VKs the keypad sends with NumLock off (Clear is the centre key). */
const KEYPAD_NAV_VKS: ReadonlySet<number> = new Set([0x0c, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e]);

/** Repeat counts above this are clamped: one record must not flood the router. */
const MAX_REPEAT_COUNT = 32;

/** Decoder-side state for win32-input-mode. */
export interface Win32State {
  /** Physical keys currently down (by `code`), to tell a first key-down from an auto-repeat. */
  readonly down: Set<KeyName>;
  /** A high surrogate waiting for its low half. */
  highSurrogate: number | undefined;
}

/** Fresh win32 state. */
export function createWin32State(): Win32State {
  return { down: new Set(), highSurrogate: undefined };
}

/** One parameter of the record: a number, or undefined when omitted. */
type Field = number | undefined;

/**
 * Decodes one win32-input-mode record into key events (none for a lone surrogate half or a
 * text-only key-up; several when the repeat count is above 1).
 */
export function decodeWin32Record(fields: readonly Field[], state: Win32State, time: number): KeyEvent[] {
  const vk = fields[0] ?? 0;
  const sc = fields[1] ?? 0;
  // UnicodeChar is a WCHAR. Anything outside 0..0xFFFF is line noise or a broken record, never text
  // (and `String.fromCodePoint` would throw on it).
  const rawUc = fields[2] ?? 0;
  const uc = rawUc >= 0 && rawUc <= 0xffff ? rawUc : 0;
  const keyDown = (fields[3] ?? 0) !== 0;
  const cs = fields[4] ?? 0;
  const repeat = Math.min(MAX_REPEAT_COUNT, Math.max(1, fields[5] ?? 1));
  const enhanced = (cs & ENHANCED) !== 0;

  // Join surrogate pairs; a key-up carries nothing new.
  let cp = uc;
  if (uc >= 0xd800 && uc <= 0xdbff) {
    if (keyDown) state.highSurrogate = uc;
    return [];
  }
  if (uc >= 0xdc00 && uc <= 0xdfff) {
    const high = state.highSurrogate;
    if (!keyDown) return [];
    state.highSurrogate = undefined;
    if (high === undefined) return [];
    cp = 0x10000 + ((high - 0xd800) << 10) + (uc - 0xdc00);
  }
  const printable = cp >= 0x20 && cp <= 0x10ffff && !isControlCodePoint(cp) ? String.fromCodePoint(cp) : undefined;

  let mods = 0;
  if (cs & SHIFT) mods |= Mod.Shift;
  if (cs & (LEFT_CTRL | RIGHT_CTRL)) mods |= Mod.Ctrl;
  if (cs & (LEFT_ALT | RIGHT_ALT)) mods |= Mod.Alt;
  if (cs & CAPSLOCK) mods |= Mod.CapsLock;
  if (cs & NUMLOCK) mods |= Mod.NumLock;
  // AltGr = Right Alt + Left Ctrl. When it typed a character, it is a text key, not a command chord.
  if ((cs & RIGHT_ALT) !== 0 && (cs & LEFT_CTRL) !== 0 && printable !== undefined) mods &= ~(Mod.Ctrl | Mod.Alt);
  const command = (mods & (Mod.Ctrl | Mod.Alt)) !== 0;

  // Text with no key behind it (VK_PACKET from the emoji panel, IME commits, SendInput).
  if (vk === 0 || vk === VK_PACKET) {
    if (!keyDown || printable === undefined) return [];
    return [{ type: 'key', action: 'press', key: 'unidentified', code: 'unidentified', text: printable, mods: mods & LOCK_MODS, source: 'win32', time }];
  }

  const key = win32Key(vk, sc, enhanced, printable, (mods & Mod.Shift) !== 0, command);
  const code = key.startsWith('kp') || key === 'unidentified' ? key : win32Code(sc, enhanced) ?? key;
  const shifted = (mods & Mod.Shift) !== 0 && printable !== undefined && printable !== key && !command && !isSpecialKey(key) ? printable : undefined;
  const text = keyDown && printable !== undefined && !command ? printable : undefined;

  const events: KeyEvent[] = [];
  const count = keyDown ? repeat : 1;
  for (let n = 0; n < count; n++) {
    let action: KeyAction;
    if (!keyDown) {
      action = 'release';
      state.down.delete(code);
    } else if (state.down.has(code)) {
      action = 'repeat';
    } else {
      action = 'press';
      state.down.add(code);
    }
    events.push({
      type: 'key',
      action,
      key,
      code,
      ...(shifted !== undefined ? { shifted } : {}),
      ...(text !== undefined ? { text } : {}),
      mods,
      source: 'win32',
      time,
    });
  }
  return events;
}

/** The logical key of a record (see the file comment for the rules). */
function win32Key(vk: number, sc: number, enhanced: boolean, printable: string | undefined, shift: boolean, command: boolean): KeyName {
  if (vk === VK_SHIFT) return sc === 0x36 ? 'rightshift' : 'leftshift';
  if (vk === VK_CONTROL) return enhanced ? 'rightctrl' : 'leftctrl';
  if (vk === VK_MENU) return enhanced ? 'rightalt' : 'leftalt';
  if (!enhanced && KEYPAD_NAV_VKS.has(vk)) {
    const nav = WIN32_KEYPAD_NAV.get(sc);
    if (nav !== undefined) return nav;
  }
  if (vk === 0x0d && enhanced) return 'kpenter';
  const named = WIN32_VK_KEYS.get(vk);
  if (named !== undefined) return named;
  // A printable key. Without Shift or a command modifier the character is the layout's unshifted
  // key (lower-cased in case Caps Lock is on), which is what kitty reports as the key too.
  if (printable !== undefined && !shift && !command) return lowerSingle(printable);
  if (vk >= 0x41 && vk <= 0x5a) return String.fromCharCode(vk + 0x20);
  if (vk >= 0x30 && vk <= 0x39) return String.fromCharCode(vk);
  const oem = WIN32_OEM_US.get(vk);
  if (oem !== undefined) return oem;
  return printable !== undefined ? lowerSingle(printable) : 'unidentified';
}

/** The base-layout key for a scan code, if known. */
function win32Code(sc: number, enhanced: boolean): KeyName | undefined {
  if (enhanced) {
    const e = WIN32_SCAN_ENHANCED.get(sc);
    if (e !== undefined) return e;
  }
  return WIN32_SCAN_CODES.get(sc);
}

/** Lower-cases a single character when the result is still a single code point ('İ' stays). */
function lowerSingle(ch: string): string {
  const lower = ch.toLowerCase();
  return [...lower].length === 1 ? lower : ch;
}
