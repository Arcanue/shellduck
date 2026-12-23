/**
 * Key tables for the stdin decoder: which byte sequences and key numbers name which keys.
 *
 * Kept apart from the decoder so the tables can be read (and checked against the specs) without
 * wading through the state machine. Sources: the kitty keyboard protocol's functional-key table,
 * xterm's ctlseqs (legacy CSI/SS3 keys and modifyOtherKeys), rxvt's `$`/`^`/`@` suffixes (also what
 * libuv's Windows console translation sends), the Linux console's `CSI [ A`…`E`, and Microsoft's
 * virtual-key and scan-code tables for win32-input-mode.
 */

import { Mod, type KeyName } from '../contracts/index.js';

/** A key plus modifier bits, as decoded from a control byte. */
export interface KeyAndMods {
  readonly key: KeyName;
  readonly mods: number;
}

/**
 * What a C0 control byte means as a key. Legacy input cannot tell Tab from Ctrl+I, Enter from
 * Ctrl+M (and Ctrl+J), Backspace from Ctrl+H, or Esc from Ctrl+[; the contract says to report the
 * named key, which is what players mean. NUL is Ctrl+Space (also Ctrl+@ and Ctrl+2). Bytes 0x1C–0x1F
 * follow what xterm-like terminals send for Ctrl+\, Ctrl+], Ctrl+6 and Ctrl+/.
 */
export function controlKey(byte: number): KeyAndMods | undefined {
  switch (byte) {
    case 0x00:
      return { key: 'space', mods: Mod.Ctrl };
    case 0x08:
    case 0x7f:
      return { key: 'backspace', mods: 0 };
    case 0x09:
      return { key: 'tab', mods: 0 };
    case 0x0a:
    case 0x0d:
      return { key: 'enter', mods: 0 };
    case 0x1b:
      return { key: 'escape', mods: 0 };
    case 0x1c:
      return { key: '\\', mods: Mod.Ctrl };
    case 0x1d:
      return { key: ']', mods: Mod.Ctrl };
    case 0x1e:
      return { key: '6', mods: Mod.Ctrl };
    case 0x1f:
      return { key: '/', mods: Mod.Ctrl };
    default:
      if (byte >= 0x01 && byte <= 0x1a) return { key: String.fromCharCode(byte + 0x60), mods: Mod.Ctrl };
      return undefined;
  }
}

/**
 * Kitty functional keys outside the C0 range, by key number (the Private Use Area block 57344+).
 * 57344–57357 and 57364–57375 are kitty's internal numbers for keys the spec sends in legacy form
 * (Esc, arrows, F1–F12); a terminal that sends them as `CSI … u` anyway still decodes correctly.
 */
export const KITTY_FUNCTIONAL_KEYS: ReadonlyMap<number, KeyName> = new Map<number, KeyName>([
  [57344, 'escape'],
  [57345, 'enter'],
  [57346, 'tab'],
  [57347, 'backspace'],
  [57348, 'insert'],
  [57349, 'delete'],
  [57350, 'left'],
  [57351, 'right'],
  [57352, 'up'],
  [57353, 'down'],
  [57354, 'pageup'],
  [57355, 'pagedown'],
  [57356, 'home'],
  [57357, 'end'],
  [57358, 'capslock'],
  [57359, 'scrolllock'],
  [57360, 'numlock'],
  [57361, 'printscreen'],
  [57362, 'pause'],
  [57363, 'menu'],
  ...Array.from({ length: 12 }, (_, i): [number, KeyName] => [57364 + i, `f${i + 1}`]),
  ...Array.from({ length: 23 }, (_, i): [number, KeyName] => [57376 + i, `f${i + 13}`]),
  ...Array.from({ length: 10 }, (_, i): [number, KeyName] => [57399 + i, `kp${i}`]),
  [57409, 'kpdecimal'],
  [57410, 'kpdivide'],
  [57411, 'kpmultiply'],
  [57412, 'kpsubtract'],
  [57413, 'kpadd'],
  [57414, 'kpenter'],
  [57415, 'kpequal'],
  [57416, 'kpseparator'],
  [57417, 'kpleft'],
  [57418, 'kpright'],
  [57419, 'kpup'],
  [57420, 'kpdown'],
  [57421, 'kppageup'],
  [57422, 'kppagedown'],
  [57423, 'kphome'],
  [57424, 'kpend'],
  [57425, 'kpinsert'],
  [57426, 'kpdelete'],
  [57427, 'kpbegin'],
  [57428, 'mediaplay'],
  [57429, 'mediapause'],
  [57430, 'mediaplaypause'],
  [57431, 'mediareverse'],
  [57432, 'mediastop'],
  [57433, 'mediafastforward'],
  [57434, 'mediarewind'],
  [57435, 'medianext'],
  [57436, 'mediaprev'],
  [57437, 'mediarecord'],
  [57438, 'volumedown'],
  [57439, 'volumeup'],
  [57440, 'mute'],
  [57441, 'leftshift'],
  [57442, 'leftctrl'],
  [57443, 'leftalt'],
  [57444, 'leftsuper'],
  [57445, 'lefthyper'],
  [57446, 'leftmeta'],
  [57447, 'rightshift'],
  [57448, 'rightctrl'],
  [57449, 'rightalt'],
  [57450, 'rightsuper'],
  [57451, 'righthyper'],
  [57452, 'rightmeta'],
  [57453, 'isoshift3'],
  [57454, 'isoshift5'],
]);

/**
 * The key for a kitty / CSI-u / modifyOtherKeys key number. Code points of printable keys become
 * the key itself; C0 keys and the Private Use Area become names. Returns undefined for numbers no
 * key has (lone surrogates, unassigned PUA codes, out-of-range values).
 */
export function keyFromCodePoint(code: number): KeyName | undefined {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return undefined;
  if (code === 0) return 'unidentified';
  if (code === 32) return 'space';
  if (code < 32 || code === 127) return controlKey(code)?.key;
  if (code >= 0x80 && code <= 0x9f) return undefined;
  if (code >= 0xd800 && code <= 0xdfff) return undefined;
  if (code >= 57344 && code <= 63743) return KITTY_FUNCTIONAL_KEYS.get(code);
  return String.fromCodePoint(code);
}

/**
 * Keys sent as `CSI number ~` (VT220/xterm, rxvt, the Linux console and kitty's legacy-form keys).
 * 1/4 are the VT220 Find/Select keys that the Linux console sends for Home/End; 7/8 are rxvt's
 * Home/End; 25–34 are F13–F20 in xterm (rxvt and libuv send the same numbers for Shift+F3…F10,
 * which cannot be told apart and are reported as F13…F20). 57427 is kitty's keypad centre.
 */
export const TILDE_KEYS: ReadonlyMap<number, KeyName> = new Map<number, KeyName>([
  [1, 'home'],
  [2, 'insert'],
  [3, 'delete'],
  [4, 'end'],
  [5, 'pageup'],
  [6, 'pagedown'],
  [7, 'home'],
  [8, 'end'],
  [11, 'f1'],
  [12, 'f2'],
  [13, 'f3'],
  [14, 'f4'],
  [15, 'f5'],
  [17, 'f6'],
  [18, 'f7'],
  [19, 'f8'],
  [20, 'f9'],
  [21, 'f10'],
  [23, 'f11'],
  [24, 'f12'],
  [25, 'f13'],
  [26, 'f14'],
  [28, 'f15'],
  [29, 'f16'],
  [31, 'f17'],
  [32, 'f18'],
  [33, 'f19'],
  [34, 'f20'],
  [57427, 'kpbegin'],
]);

/**
 * Keys sent as `CSI [1;mods] <letter>`. 'R' (F3) is handled separately because `CSI 1;5R` also is a
 * cursor position report. 'G' is the Linux console's keypad centre; 'a'–'d' are rxvt's Shift+arrows.
 */
export const CSI_LETTER_KEYS: ReadonlyMap<string, KeyAndMods> = new Map<string, KeyAndMods>([
  ['A', { key: 'up', mods: 0 }],
  ['B', { key: 'down', mods: 0 }],
  ['C', { key: 'right', mods: 0 }],
  ['D', { key: 'left', mods: 0 }],
  ['E', { key: 'kpbegin', mods: 0 }],
  ['F', { key: 'end', mods: 0 }],
  ['G', { key: 'kpbegin', mods: 0 }],
  ['H', { key: 'home', mods: 0 }],
  ['P', { key: 'f1', mods: 0 }],
  ['Q', { key: 'f2', mods: 0 }],
  ['S', { key: 'f4', mods: 0 }],
  ['Z', { key: 'tab', mods: Mod.Shift }],
  ['a', { key: 'up', mods: Mod.Shift }],
  ['b', { key: 'down', mods: Mod.Shift }],
  ['c', { key: 'right', mods: Mod.Shift }],
  ['d', { key: 'left', mods: Mod.Shift }],
]);

/**
 * Keys sent as `SS3 <letter>` (`ESC O`): cursor keys in application mode, F1–F4, and the keypad in
 * application keypad mode (DECKPAM). 'a'–'d' are rxvt's Ctrl+arrows.
 */
export const SS3_KEYS: ReadonlyMap<string, KeyAndMods> = new Map<string, KeyAndMods>([
  ['A', { key: 'up', mods: 0 }],
  ['B', { key: 'down', mods: 0 }],
  ['C', { key: 'right', mods: 0 }],
  ['D', { key: 'left', mods: 0 }],
  ['E', { key: 'kpbegin', mods: 0 }],
  ['F', { key: 'end', mods: 0 }],
  ['H', { key: 'home', mods: 0 }],
  ['M', { key: 'kpenter', mods: 0 }],
  ['P', { key: 'f1', mods: 0 }],
  ['Q', { key: 'f2', mods: 0 }],
  ['R', { key: 'f3', mods: 0 }],
  ['S', { key: 'f4', mods: 0 }],
  ['X', { key: 'kpequal', mods: 0 }],
  ['a', { key: 'up', mods: Mod.Ctrl }],
  ['b', { key: 'down', mods: Mod.Ctrl }],
  ['c', { key: 'right', mods: Mod.Ctrl }],
  ['d', { key: 'left', mods: Mod.Ctrl }],
  ['j', { key: 'kpmultiply', mods: 0 }],
  ['k', { key: 'kpadd', mods: 0 }],
  ['l', { key: 'kpseparator', mods: 0 }],
  ['m', { key: 'kpsubtract', mods: 0 }],
  ['n', { key: 'kpdecimal', mods: 0 }],
  ['o', { key: 'kpdivide', mods: 0 }],
  ...Array.from({ length: 10 }, (_, i): [string, KeyAndMods] => [String.fromCharCode(0x70 + i), { key: `kp${i}`, mods: 0 }]),
]);

/** The Linux console's F1–F5: `CSI [ A` … `CSI [ E`. */
export const LINUX_CONSOLE_FKEYS: ReadonlyMap<string, KeyName> = new Map<string, KeyName>([
  ['A', 'f1'],
  ['B', 'f2'],
  ['C', 'f3'],
  ['D', 'f4'],
  ['E', 'f5'],
]);

/**
 * xterm's modifier parameter (`CSI 1;<1+mods>X`) to Mod bits. The parameter is 1 + the kitty
 * modifier bits, so values above 256 or below 1 are malformed and read as no modifiers.
 */
export function modsFromParam(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1 || value > 256) return 0;
  return value - 1;
}

// ─── win32-input-mode ────────────────────────────────────────────────────────────────────────────

/**
 * Windows virtual-key codes of non-printing keys. Letters (0x41–0x5A) and digits (0x30–0x39) are
 * handled by range; OEM punctuation keys depend on the layout and come from the record's character
 * or, failing that, from WIN32_OEM_US. Modifier VKs (0x10–0x12) need the scan code or the
 * ENHANCED_KEY flag to tell left from right, so they are resolved in win32.ts.
 */
export const WIN32_VK_KEYS: ReadonlyMap<number, KeyName> = new Map<number, KeyName>([
  [0x08, 'backspace'],
  [0x09, 'tab'],
  [0x0c, 'kpbegin'],
  [0x0d, 'enter'],
  [0x13, 'pause'],
  [0x14, 'capslock'],
  [0x1b, 'escape'],
  [0x20, 'space'],
  [0x21, 'pageup'],
  [0x22, 'pagedown'],
  [0x23, 'end'],
  [0x24, 'home'],
  [0x25, 'left'],
  [0x26, 'up'],
  [0x27, 'right'],
  [0x28, 'down'],
  [0x2c, 'printscreen'],
  [0x2d, 'insert'],
  [0x2e, 'delete'],
  [0x5b, 'leftsuper'],
  [0x5c, 'rightsuper'],
  [0x5d, 'menu'],
  ...Array.from({ length: 10 }, (_, i): [number, KeyName] => [0x60 + i, `kp${i}`]),
  [0x6a, 'kpmultiply'],
  [0x6b, 'kpadd'],
  [0x6c, 'kpseparator'],
  [0x6d, 'kpsubtract'],
  [0x6e, 'kpdecimal'],
  [0x6f, 'kpdivide'],
  ...Array.from({ length: 24 }, (_, i): [number, KeyName] => [0x70 + i, `f${i + 1}`]),
  [0x90, 'numlock'],
  [0x91, 'scrolllock'],
  [0xa0, 'leftshift'],
  [0xa1, 'rightshift'],
  [0xa2, 'leftctrl'],
  [0xa3, 'rightctrl'],
  [0xa4, 'leftalt'],
  [0xa5, 'rightalt'],
  [0xad, 'mute'],
  [0xae, 'volumedown'],
  [0xaf, 'volumeup'],
  [0xb0, 'medianext'],
  [0xb1, 'mediaprev'],
  [0xb2, 'mediastop'],
  [0xb3, 'mediaplaypause'],
]);

/** US-layout characters of the OEM virtual keys, used when a record carries no character. */
export const WIN32_OEM_US: ReadonlyMap<number, string> = new Map<number, string>([
  [0xba, ';'],
  [0xbb, '='],
  [0xbc, ','],
  [0xbd, '-'],
  [0xbe, '.'],
  [0xbf, '/'],
  [0xc0, '`'],
  [0xdb, '['],
  [0xdc, '\\'],
  [0xdd, ']'],
  [0xde, "'"],
  [0xe2, '\\'],
]);

/**
 * PC scan codes (set 1 make codes) to US-QWERTY base-layout keys, for `KeyEvent.code`. The scan code
 * is the physical key, so WASD stays WASD on AZERTY. Keys that share a scan code with a keypad key
 * are told apart by the ENHANCED_KEY flag (WIN32_SCAN_ENHANCED).
 */
export const WIN32_SCAN_CODES: ReadonlyMap<number, KeyName> = new Map<number, KeyName>([
  [0x01, 'escape'],
  ...'1234567890'.split('').map((c, i): [number, KeyName] => [0x02 + i, c]),
  [0x0c, '-'],
  [0x0d, '='],
  [0x0e, 'backspace'],
  [0x0f, 'tab'],
  ...'qwertyuiop[]'.split('').map((c, i): [number, KeyName] => [0x10 + i, c]),
  [0x1c, 'enter'],
  [0x1d, 'leftctrl'],
  ...'asdfghjkl;\''.split('').map((c, i): [number, KeyName] => [0x1e + i, c]),
  [0x29, '`'],
  [0x2a, 'leftshift'],
  [0x2b, '\\'],
  ...'zxcvbnm,./'.split('').map((c, i): [number, KeyName] => [0x2c + i, c]),
  [0x36, 'rightshift'],
  [0x37, 'kpmultiply'],
  [0x38, 'leftalt'],
  [0x39, 'space'],
  [0x3a, 'capslock'],
  ...Array.from({ length: 10 }, (_, i): [number, KeyName] => [0x3b + i, `f${i + 1}`]),
  [0x45, 'numlock'],
  [0x46, 'scrolllock'],
  [0x47, 'kp7'],
  [0x48, 'kp8'],
  [0x49, 'kp9'],
  [0x4a, 'kpsubtract'],
  [0x4b, 'kp4'],
  [0x4c, 'kp5'],
  [0x4d, 'kp6'],
  [0x4e, 'kpadd'],
  [0x4f, 'kp1'],
  [0x50, 'kp2'],
  [0x51, 'kp3'],
  [0x52, 'kp0'],
  [0x53, 'kpdecimal'],
  [0x57, 'f11'],
  [0x58, 'f12'],
]);

/** Scan codes whose meaning changes with the ENHANCED_KEY flag (an E0 prefix on the wire). */
export const WIN32_SCAN_ENHANCED: ReadonlyMap<number, KeyName> = new Map<number, KeyName>([
  [0x1c, 'kpenter'],
  [0x1d, 'rightctrl'],
  [0x35, 'kpdivide'],
  [0x37, 'printscreen'],
  [0x38, 'rightalt'],
  [0x47, 'home'],
  [0x48, 'up'],
  [0x49, 'pageup'],
  [0x4b, 'left'],
  [0x4d, 'right'],
  [0x4f, 'end'],
  [0x50, 'down'],
  [0x51, 'pagedown'],
  [0x52, 'insert'],
  [0x53, 'delete'],
  [0x5b, 'leftsuper'],
  [0x5c, 'rightsuper'],
  [0x5d, 'menu'],
]);

/**
 * Keypad scan codes with NumLock off: the same physical keys send navigation VKs, and kitty names
 * them kphome, kpup, …, so win32 does too (a game can bind the numpad apart from the arrow block).
 */
export const WIN32_KEYPAD_NAV: ReadonlyMap<number, KeyName> = new Map<number, KeyName>([
  [0x47, 'kphome'],
  [0x48, 'kpup'],
  [0x49, 'kppageup'],
  [0x4b, 'kpleft'],
  [0x4c, 'kpbegin'],
  [0x4d, 'kpright'],
  [0x4f, 'kpend'],
  [0x50, 'kpdown'],
  [0x51, 'kppagedown'],
  [0x52, 'kpinsert'],
  [0x53, 'kpdelete'],
]);
