/**
 * Byte fixtures for the decoder tests: what each terminal family sends for a key, a mouse report or
 * a reply, in the forms its documentation specifies (kitty keyboard protocol, xterm ctlseqs,
 * rxvt-unicode, the Linux console, Windows Terminal / ConPTY win32-input-mode, libuv's Windows
 * console translation), for the terminals report 02 §2 lists. These are written from the specs, not
 * recorded: swap in pty captures as the harness produces them. Kept in one table so the chunk-split
 * tests can replay every fixture at every byte offset.
 *
 * Test-only data (nothing in the engine imports it), kept beside the decoder it describes.
 */

import { Mod, type DecodedEvent } from '../contracts/index.js';

/** A fixture: bytes and the events they must decode to (matched with toMatchObject). */
export interface Fixture {
  readonly name: string;
  readonly bytes: string;
  /** Expected events, matched field by field; a field set to undefined must be absent. */
  readonly events: readonly Partial<DecodedEvent>[];
  /**
   * False when the bytes only decode this way inside one chunk. CR LF is one Enter only when both
   * bytes arrive together: waiting for a possible LF would delay every Enter by the ESC timeout.
   */
  readonly splitSafe?: boolean;
}

const key = (k: string, mods = 0, extra: Record<string, unknown> = {}): Partial<DecodedEvent> => ({ type: 'key', key: k, mods, ...extra }) as Partial<DecodedEvent>;

/** Ghostty / kitty with flags 15 (1|2|4|8): game mode. */
export const KITTY_GAME: readonly Fixture[] = [
  { name: 'a press', bytes: '\x1b[97u', events: [key('a', 0, { action: 'press', code: 'a', source: 'kitty' })] },
  { name: 'a repeat', bytes: '\x1b[97;1:2u', events: [key('a', 0, { action: 'repeat' })] },
  { name: 'a release', bytes: '\x1b[97;1:3u', events: [key('a', 0, { action: 'release' })] },
  { name: 'Shift+a with shifted key', bytes: '\x1b[97:65;2u', events: [key('a', Mod.Shift, { shifted: 'A' })] },
  { name: 'Shift+/ gives ?', bytes: '\x1b[47:63;2u', events: [key('/', Mod.Shift, { shifted: '?' })] },
  { name: 'AZERTY a on the Q position', bytes: '\x1b[97::113u', events: [key('a', 0, { code: 'q' })] },
  { name: 'Caps Lock a', bytes: '\x1b[97;65u', events: [key('a', Mod.CapsLock)] },
  { name: 'Ctrl+C', bytes: '\x1b[99;5u', events: [key('c', Mod.Ctrl)] },
  { name: 'Escape', bytes: '\x1b[27u', events: [key('escape')] },
  { name: 'Enter release', bytes: '\x1b[13;1:3u', events: [key('enter', 0, { action: 'release' })] },
  { name: 'Backspace', bytes: '\x1b[127u', events: [key('backspace')] },
  { name: 'Tab with Shift', bytes: '\x1b[9;2u', events: [key('tab', Mod.Shift)] },
  { name: 'space', bytes: '\x1b[32u', events: [key('space')] },
  { name: 'left Shift press', bytes: '\x1b[57441;2u', events: [key('leftshift', Mod.Shift)] },
  { name: 'left Shift release', bytes: '\x1b[57441;1:3u', events: [key('leftshift', 0, { action: 'release' })] },
  { name: 'right Ctrl', bytes: '\x1b[57448;5u', events: [key('rightctrl', Mod.Ctrl)] },
  { name: 'Up press (legacy form)', bytes: '\x1b[A', events: [key('up')] },
  { name: 'Up release', bytes: '\x1b[1;1:3A', events: [key('up', 0, { action: 'release', source: 'kitty' })] },
  { name: 'Ctrl+Up repeat', bytes: '\x1b[1;5:2A', events: [key('up', Mod.Ctrl, { action: 'repeat' })] },
  { name: 'F5 release', bytes: '\x1b[15;1:3~', events: [key('f5', 0, { action: 'release' })] },
  { name: 'F3 (kitty sends 13~)', bytes: '\x1b[13~', events: [key('f3')] },
  { name: 'F13', bytes: '\x1b[57376u', events: [key('f13')] },
  { name: 'F35', bytes: '\x1b[57398u', events: [key('f35')] },
  { name: 'keypad 5', bytes: '\x1b[57404u', events: [key('kp5')] },
  { name: 'keypad Enter', bytes: '\x1b[57414u', events: [key('kpenter')] },
  { name: 'keypad begin (CSI E)', bytes: '\x1b[E', events: [key('kpbegin')] },
  { name: 'keypad begin (57427~)', bytes: '\x1b[57427~', events: [key('kpbegin')] },
  { name: 'media play/pause', bytes: '\x1b[57430u', events: [key('mediaplaypause')] },
  { name: 'IME text (key 0)', bytes: '\x1b[0;;26085:26412u', events: [key('unidentified', 0, { text: '日本' })] },
  { name: 'Hyper+Super+a', bytes: '\x1b[97;25u', events: [key('a', Mod.Hyper | Mod.Super)] },
];

/** kitty with flags 1|2|8|16 (or 31): associated text. */
export const KITTY_TEXT_FLAG: readonly Fixture[] = [
  { name: 'a with text', bytes: '\x1b[97;;97u', events: [key('a', 0, { text: 'a' })] },
  { name: 'Shift+a with text', bytes: '\x1b[97:65;2;65u', events: [key('a', Mod.Shift, { shifted: 'A', text: 'A' })] },
  { name: 'release carries no text', bytes: '\x1b[97;1:3;97u', events: [key('a', 0, { action: 'release', text: undefined })] },
  { name: 'control characters in text are dropped', bytes: '\x1b[97;;1:97u', events: [key('a', 0, { text: 'a' })] },
];

/** kitty with flag 1 only (text fields): text arrives as plain UTF-8. */
export const KITTY_DISAMBIGUATE: readonly Fixture[] = [
  { name: 'plain a', bytes: 'a', events: [key('a', 0, { text: 'a', source: 'legacy' })] },
  { name: 'Escape', bytes: '\x1b[27u', events: [key('escape')] },
  { name: 'Alt+a', bytes: '\x1b[97;3u', events: [key('a', Mod.Alt)] },
  { name: 'Ctrl+a', bytes: '\x1b[97;5u', events: [key('a', Mod.Ctrl)] },
  { name: 'Ctrl+Alt+[', bytes: '\x1b[91;7u', events: [key('[', Mod.Ctrl | Mod.Alt)] },
  { name: 'Enter stays CR', bytes: '\r', events: [key('enter')] },
];

/** xterm (and xterm-compatible: VTE, Terminal.app, Alacritty, WezTerm default) legacy input. */
export const XTERM: readonly Fixture[] = [
  { name: 'Up', bytes: '\x1b[A', events: [key('up', 0, { source: 'legacy' })] },
  { name: 'Up (application mode)', bytes: '\x1bOA', events: [key('up')] },
  { name: 'Ctrl+Right', bytes: '\x1b[1;5C', events: [key('right', Mod.Ctrl)] },
  { name: 'Shift+Alt+Left', bytes: '\x1b[1;4D', events: [key('left', Mod.Shift | Mod.Alt)] },
  { name: 'Home', bytes: '\x1b[H', events: [key('home')] },
  { name: 'End (application mode)', bytes: '\x1bOF', events: [key('end')] },
  { name: 'Ctrl+Home', bytes: '\x1b[1;5H', events: [key('home', Mod.Ctrl)] },
  { name: 'Insert', bytes: '\x1b[2~', events: [key('insert')] },
  { name: 'Delete', bytes: '\x1b[3~', events: [key('delete')] },
  { name: 'Shift+Delete', bytes: '\x1b[3;2~', events: [key('delete', Mod.Shift)] },
  { name: 'PgUp', bytes: '\x1b[5~', events: [key('pageup')] },
  { name: 'PgDn', bytes: '\x1b[6~', events: [key('pagedown')] },
  { name: 'F1', bytes: '\x1bOP', events: [key('f1')] },
  { name: 'F4', bytes: '\x1bOS', events: [key('f4')] },
  { name: 'Shift+F1', bytes: '\x1b[1;2P', events: [key('f1', Mod.Shift)] },
  { name: 'Shift+F1 (old xterm, Konsole: SS3 with modifier)', bytes: '\x1bO2P', events: [key('f1', Mod.Shift)] },
  { name: 'F5', bytes: '\x1b[15~', events: [key('f5')] },
  { name: 'Ctrl+F5', bytes: '\x1b[15;5~', events: [key('f5', Mod.Ctrl)] },
  { name: 'F12', bytes: '\x1b[24~', events: [key('f12')] },
  { name: 'F13', bytes: '\x1b[25~', events: [key('f13')] },
  { name: 'F20', bytes: '\x1b[34~', events: [key('f20')] },
  { name: 'Shift+Tab', bytes: '\x1b[Z', events: [key('tab', Mod.Shift)] },
  { name: 'keypad 0 (application keypad)', bytes: '\x1bOp', events: [key('kp0')] },
  { name: 'keypad Enter', bytes: '\x1bOM', events: [key('kpenter')] },
  { name: 'keypad +', bytes: '\x1bOk', events: [key('kpadd')] },
  { name: 'keypad centre', bytes: '\x1bOE', events: [key('kpbegin')] },
  { name: 'Alt+x', bytes: '\x1bx', events: [key('x', Mod.Alt, { text: undefined })] },
  { name: 'Alt+Shift+X', bytes: '\x1bX', events: [key('x', Mod.Alt | Mod.Shift)] },
  { name: 'Ctrl+Alt+x', bytes: '\x1b\x18', events: [key('x', Mod.Ctrl | Mod.Alt)] },
  { name: 'Alt+Enter', bytes: '\x1b\r', events: [key('enter', Mod.Alt)] },
  { name: 'Alt+Backspace', bytes: '\x1b\x7f', events: [key('backspace', Mod.Alt)] },
  { name: 'Alt+Space', bytes: '\x1b ', events: [key('space', Mod.Alt)] },
  { name: 'Backspace', bytes: '\x7f', events: [key('backspace')] },
  { name: 'Ctrl+Backspace (^H)', bytes: '\x08', events: [key('backspace')] },
  { name: 'Ctrl+Space', bytes: '\x00', events: [key('space', Mod.Ctrl)] },
  { name: 'Ctrl+A', bytes: '\x01', events: [key('a', Mod.Ctrl, { text: undefined })] },
  { name: 'Ctrl+C', bytes: '\x03', events: [key('c', Mod.Ctrl)] },
  { name: 'Ctrl+Z', bytes: '\x1a', events: [key('z', Mod.Ctrl)] },
  { name: 'Ctrl+\\', bytes: '\x1c', events: [key('\\', Mod.Ctrl)] },
  { name: 'Tab', bytes: '\t', events: [key('tab')] },
  { name: 'Enter', bytes: '\r', events: [key('enter')] },
  { name: 'Ctrl+J / LF', bytes: '\n', events: [key('enter')] },
  { name: 'CR LF is one Enter', bytes: '\r\n', events: [key('enter')], splitSafe: false },
  { name: 'upper-case letter is Shift + letter', bytes: 'Q', events: [key('q', Mod.Shift, { text: 'Q' })] },
  { name: 'punctuation keeps its own key', bytes: '?', events: [key('?', 0, { text: '?' })] },
  { name: 'space', bytes: ' ', events: [key('space', 0, { text: ' ' })] },
];

/** xterm modifyOtherKeys and tmux extended keys. */
export const MODIFY_OTHER_KEYS: readonly Fixture[] = [
  { name: 'Ctrl+Tab (modifyOtherKeys 2)', bytes: '\x1b[27;5;9~', events: [key('tab', Mod.Ctrl, { source: 'legacy' })] },
  { name: 'Ctrl+Enter', bytes: '\x1b[27;5;13~', events: [key('enter', Mod.Ctrl)] },
  { name: 'Ctrl+Shift+A (upper-case code)', bytes: '\x1b[27;6;65~', events: [key('a', Mod.Ctrl | Mod.Shift, { shifted: 'A' })] },
  { name: 'tmux csi-u Ctrl+Shift+A', bytes: '\x1b[65;6u', events: [key('a', Mod.Ctrl | Mod.Shift)] },
];

/** rxvt-unicode. */
export const RXVT: readonly Fixture[] = [
  { name: 'Shift+Insert', bytes: '\x1b[2$', events: [key('insert', Mod.Shift)] },
  { name: 'Ctrl+Delete', bytes: '\x1b[3^', events: [key('delete', Mod.Ctrl)] },
  { name: 'Ctrl+Shift+PgUp', bytes: '\x1b[5@', events: [key('pageup', Mod.Ctrl | Mod.Shift)] },
  { name: 'Ctrl+F1', bytes: '\x1b[11^', events: [key('f1', Mod.Ctrl)] },
  { name: 'Shift+Up', bytes: '\x1b[a', events: [key('up', Mod.Shift)] },
  { name: 'Ctrl+Up', bytes: '\x1bOa', events: [key('up', Mod.Ctrl)] },
  { name: 'Alt+Up', bytes: '\x1b\x1b[A', events: [key('up', Mod.Alt)] },
  { name: 'Alt+F1', bytes: '\x1b\x1bOP', events: [key('f1', Mod.Alt)] },
  { name: 'Home', bytes: '\x1b[7~', events: [key('home')] },
  { name: 'End', bytes: '\x1b[8~', events: [key('end')] },
];

/** The Linux console. */
export const LINUX_CONSOLE: readonly Fixture[] = [
  { name: 'F1', bytes: '\x1b[[A', events: [key('f1')] },
  { name: 'F5', bytes: '\x1b[[E', events: [key('f5')] },
  { name: 'F6', bytes: '\x1b[17~', events: [key('f6')] },
  { name: 'Home', bytes: '\x1b[1~', events: [key('home')] },
  { name: 'End', bytes: '\x1b[4~', events: [key('end')] },
  { name: 'keypad centre', bytes: '\x1b[G', events: [key('kpbegin')] },
];

/** Windows: Windows Terminal / ConPTY in VT input mode, and libuv's translated raw mode. */
export const WINDOWS_VT: readonly Fixture[] = [
  { name: 'WT F1', bytes: '\x1bOP', events: [key('f1')] },
  { name: 'WT Ctrl+Space', bytes: '\x00', events: [key('space', Mod.Ctrl)] },
  { name: 'WT Ctrl+Backspace', bytes: '\x08', events: [key('backspace')] },
  { name: 'WT Alt+Enter', bytes: '\x1b\r', events: [key('enter', Mod.Alt)] },
  { name: 'WT Ctrl+Up', bytes: '\x1b[1;5A', events: [key('up', Mod.Ctrl)] },
  { name: 'libuv F1', bytes: '\x1b[[A', events: [key('f1')] },
  { name: 'libuv Ctrl+F1', bytes: '\x1b[11^', events: [key('f1', Mod.Ctrl)] },
  { name: 'libuv Shift+F1 (reads as F11, as in rxvt)', bytes: '\x1b[23~', events: [key('f11')] },
  { name: 'libuv Ctrl+Shift+F1', bytes: '\x1b[23@', events: [key('f11', Mod.Ctrl | Mod.Shift)] },
  { name: 'libuv Home', bytes: '\x1b[1~', events: [key('home')] },
];

/** win32-input-mode records (Windows Terminal before 1.25). */
export const WIN32_INPUT: readonly Fixture[] = [
  { name: 'a down', bytes: '\x1b[65;30;97;1;0;1_', events: [key('a', 0, { action: 'press', code: 'a', text: 'a', source: 'win32' })] },
  { name: 'Shift+a down', bytes: '\x1b[65;30;65;1;16;1_', events: [key('a', Mod.Shift, { shifted: 'A', text: 'A' })] },
  { name: 'Ctrl+C', bytes: '\x1b[67;46;3;1;8;1_', events: [key('c', Mod.Ctrl, { text: undefined })] },
  { name: 'AZERTY z on the W position', bytes: '\x1b[90;17;122;1;0;1_', events: [key('z', 0, { code: 'w', text: 'z' })] },
  { name: 'AltGr+e on a Polish layout', bytes: '\x1b[69;18;281;1;9;1_', events: [key('ę', 0, { code: 'e', text: 'ę' })] },
  { name: 'Enter', bytes: '\x1b[13;28;13;1;0;1_', events: [key('enter', 0, { text: undefined })] },
  { name: 'keypad Enter', bytes: '\x1b[13;28;13;1;256;1_', events: [key('kpenter')] },
  { name: 'Up (arrow block)', bytes: '\x1b[38;72;0;1;256;1_', events: [key('up', 0, { code: 'up' })] },
  { name: 'keypad 8 with NumLock off', bytes: '\x1b[38;72;0;1;0;1_', events: [key('kpup', 0, { code: 'kpup' })] },
  { name: 'keypad 8 with NumLock on', bytes: '\x1b[104;72;56;1;32;1_', events: [key('kp8', Mod.NumLock, { text: '8' })] },
  { name: 'left Shift', bytes: '\x1b[16;42;0;1;16;1_', events: [key('leftshift', Mod.Shift)] },
  { name: 'right Shift', bytes: '\x1b[16;54;0;1;16;1_', events: [key('rightshift', Mod.Shift)] },
  { name: 'right Ctrl', bytes: '\x1b[17;29;0;1;260;1_', events: [key('rightctrl', Mod.Ctrl, { code: 'rightctrl' })] },
  { name: 'Escape', bytes: '\x1b[27;1;27;1;0;1_', events: [key('escape')] },
  { name: 'F1', bytes: '\x1b[112;59;0;1;0;1_', events: [key('f1')] },
  { name: 'emoji from the emoji panel (surrogate pair)', bytes: '\x1b[231;0;55357;1;0;1_\x1b[231;0;56838;1;0;1_', events: [key('unidentified', 0, { text: '😆' })] },
];

/** Mouse reports. */
export const MOUSE: readonly Fixture[] = [
  { name: 'SGR left down', bytes: '\x1b[<0;10;5M', events: [{ type: 'mouse', action: 'down', button: 'left', x: 9, y: 4, mods: 0 } as Partial<DecodedEvent>] },
  { name: 'SGR left up', bytes: '\x1b[<0;10;5m', events: [{ type: 'mouse', action: 'up', button: 'left', x: 9, y: 4 } as Partial<DecodedEvent>] },
  { name: 'SGR middle', bytes: '\x1b[<1;1;1M', events: [{ type: 'mouse', action: 'down', button: 'middle', x: 0, y: 0 } as Partial<DecodedEvent>] },
  { name: 'SGR right', bytes: '\x1b[<2;3;4M', events: [{ type: 'mouse', action: 'down', button: 'right' } as Partial<DecodedEvent>] },
  { name: 'SGR drag', bytes: '\x1b[<32;11;5M', events: [{ type: 'mouse', action: 'drag', button: 'left', x: 10, y: 4 } as Partial<DecodedEvent>] },
  { name: 'SGR move (1003)', bytes: '\x1b[<35;12;6M', events: [{ type: 'mouse', action: 'move', button: 'none', x: 11, y: 5 } as Partial<DecodedEvent>] },
  { name: 'SGR wheel up', bytes: '\x1b[<64;10;5M', events: [{ type: 'mouse', action: 'wheel', wheel: 'up', notches: 1, button: 'none' } as Partial<DecodedEvent>] },
  { name: 'SGR wheel down', bytes: '\x1b[<65;10;5M', events: [{ type: 'mouse', action: 'wheel', wheel: 'down' } as Partial<DecodedEvent>] },
  { name: 'SGR wheel left', bytes: '\x1b[<66;10;5M', events: [{ type: 'mouse', action: 'wheel', wheel: 'left' } as Partial<DecodedEvent>] },
  { name: 'SGR wheel right', bytes: '\x1b[<67;10;5M', events: [{ type: 'mouse', action: 'wheel', wheel: 'right' } as Partial<DecodedEvent>] },
  { name: 'SGR back button', bytes: '\x1b[<128;2;2M', events: [{ type: 'mouse', action: 'down', button: 'back' } as Partial<DecodedEvent>] },
  { name: 'SGR forward button', bytes: '\x1b[<129;2;2m', events: [{ type: 'mouse', action: 'up', button: 'forward' } as Partial<DecodedEvent>] },
  { name: 'SGR Shift+click', bytes: '\x1b[<4;2;2M', events: [{ type: 'mouse', button: 'left', mods: Mod.Shift } as Partial<DecodedEvent>] },
  { name: 'SGR Alt+click', bytes: '\x1b[<8;2;2M', events: [{ type: 'mouse', button: 'left', mods: Mod.Alt } as Partial<DecodedEvent>] },
  { name: 'SGR Ctrl+wheel', bytes: '\x1b[<80;2;2M', events: [{ type: 'mouse', action: 'wheel', wheel: 'up', mods: Mod.Ctrl } as Partial<DecodedEvent>] },
  { name: 'X10 left down', bytes: '\x1b[M !!', events: [{ type: 'mouse', action: 'down', button: 'left', x: 0, y: 0 } as Partial<DecodedEvent>] },
  { name: 'urxvt 1015 left down', bytes: '\x1b[32;10;5M', events: [{ type: 'mouse', action: 'down', button: 'left', x: 9, y: 4 } as Partial<DecodedEvent>] },
];

/** Focus, resize and visibility reports. */
export const SYSTEM: readonly Fixture[] = [
  { name: 'focus in', bytes: '\x1b[I', events: [{ type: 'focus', focused: true } as Partial<DecodedEvent>] },
  { name: 'focus out', bytes: '\x1b[O', events: [{ type: 'focus', focused: false } as Partial<DecodedEvent>] },
  { name: 'in-band resize (2048)', bytes: '\x1b[48;40;120;800;1200t', events: [{ type: 'resize', rows: 40, cols: 120, heightPx: 800, widthPx: 1200 } as Partial<DecodedEvent>] },
  { name: 'visibility hidden', bytes: '\x1b[?999;2n', events: [{ type: 'visibility', visible: false } as Partial<DecodedEvent>] },
];

/** Probe and fence replies (report 02 §3.2). */
export const REPLIES: readonly Fixture[] = [
  { name: 'DA1 (Ghostty)', bytes: '\x1b[?62;22c', events: [{ type: 'reply', kind: 'da1', attrs: [62, 22] } as Partial<DecodedEvent>] },
  { name: 'DA1 with sixel (foot)', bytes: '\x1b[?62;4;22c', events: [{ type: 'reply', kind: 'da1', attrs: [62, 4, 22] } as Partial<DecodedEvent>] },
  { name: 'DA2', bytes: '\x1b[>1;10;0c', events: [{ type: 'reply', kind: 'da2', params: [1, 10, 0] } as Partial<DecodedEvent>] },
  { name: 'DECRPM 2026 reset', bytes: '\x1b[?2026;2$y', events: [{ type: 'reply', kind: 'decrpm', mode: 2026, value: 2 } as Partial<DecodedEvent>] },
  { name: 'DECRPM 2027 permanently set', bytes: '\x1b[?2027;3$y', events: [{ type: 'reply', kind: 'decrpm', mode: 2027, value: 3 } as Partial<DecodedEvent>] },
  { name: 'kitty flags', bytes: '\x1b[?15u', events: [{ type: 'reply', kind: 'kittyKeyboard', flags: 15 } as Partial<DecodedEvent>] },
  { name: 'XTVERSION', bytes: '\x1bP>|ghostty 1.4.0\x1b\\', events: [{ type: 'reply', kind: 'xtversion', text: 'ghostty 1.4.0' } as Partial<DecodedEvent>] },
  { name: 'XTGETTCAP RGB', bytes: '\x1bP1+r524742=382F382F38\x1b\\', events: [{ type: 'reply', kind: 'xtgettcap', ok: true, entries: { RGB: '8/8/8' } } as Partial<DecodedEvent>] },
  { name: 'XTGETTCAP unknown', bytes: '\x1bP0+r\x1b\\', events: [{ type: 'reply', kind: 'xtgettcap', ok: false } as Partial<DecodedEvent>] },
  { name: 'DECRQSS SGR', bytes: '\x1bP1$r0;38:2::1:2:3m\x1b\\', events: [{ type: 'reply', kind: 'decrqss', ok: true, data: '0;38:2::1:2:3m' } as Partial<DecodedEvent>] },
  { name: 'OSC 11 (ST)', bytes: '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\', events: [{ type: 'reply', kind: 'osc', code: 11, data: 'rgb:1e1e/1e1e/2e2e' } as Partial<DecodedEvent>] },
  { name: 'OSC 10 (BEL)', bytes: '\x1b]10;rgb:ffff/ffff/ffff\x07', events: [{ type: 'reply', kind: 'osc', code: 10, data: 'rgb:ffff/ffff/ffff' } as Partial<DecodedEvent>] },
  { name: 'OSC 4 palette entry', bytes: '\x1b]4;1;rgb:cccc/0000/0000\x1b\\', events: [{ type: 'reply', kind: 'osc', code: 4, data: '1;rgb:cccc/0000/0000' } as Partial<DecodedEvent>] },
  { name: 'kitty graphics OK', bytes: '\x1b_Gi=31;OK\x1b\\', events: [{ type: 'reply', kind: 'kittyGraphics', payload: 'i=31;OK' } as Partial<DecodedEvent>] },
  { name: 'CPR (unambiguous)', bytes: '\x1b[12;40R', events: [{ type: 'reply', kind: 'cpr', row: 11, col: 39 } as Partial<DecodedEvent>] },
  { name: 'DECXCPR', bytes: '\x1b[?1;5;1R', events: [{ type: 'reply', kind: 'cpr', row: 0, col: 4 } as Partial<DecodedEvent>] },
  { name: 'DSR fence ack', bytes: '\x1b[0n', events: [{ type: 'reply', kind: 'dsr', status: 0 } as Partial<DecodedEvent>] },
  { name: 'cell size', bytes: '\x1b[6;20;10t', events: [{ type: 'reply', kind: 'window', op: 6, params: [20, 10] } as Partial<DecodedEvent>] },
  { name: 'text area size', bytes: '\x1b[4;800;1200t', events: [{ type: 'reply', kind: 'window', op: 4, params: [800, 1200] } as Partial<DecodedEvent>] },
  { name: 'colour scheme dark', bytes: '\x1b[?997;1n', events: [{ type: 'reply', kind: 'colorScheme', dark: true } as Partial<DecodedEvent>] },
  { name: 'colour scheme light', bytes: '\x1b[?997;2n', events: [{ type: 'reply', kind: 'colorScheme', dark: false } as Partial<DecodedEvent>] },
];

/** Every fixture family, for table-driven tests. */
export const ALL_FIXTURES: Readonly<Record<string, readonly Fixture[]>> = {
  KITTY_GAME,
  KITTY_TEXT_FLAG,
  KITTY_DISAMBIGUATE,
  XTERM,
  MODIFY_OTHER_KEYS,
  RXVT,
  LINUX_CONSOLE,
  WINDOWS_VT,
  WIN32_INPUT,
  MOUSE,
  SYSTEM,
  REPLIES,
};
