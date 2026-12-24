/**
 * Test doubles for the terminal layer, also usable by the harness: a scripted terminal that answers
 * like the terminals in report 02 (§2.1, §2.2), a minimal reply-parsing decoder, a manual clock, a
 * fake process and a fake TermIO. Nothing here is imported by production code.
 *
 * The fake terminal keeps the state a teardown must undo (screen, cursor, private modes, kitty flag
 * stacks per screen, title stack), so tests can assert "the terminal is exactly as we found it"
 * the way the pty harness will against a real emulator.
 */

import type {
  Clock,
  DecodedEvent,
  DecoderKeyboardModes,
  DecoderOptions,
  InputDecoder,
  KeyEvent,
  RawWriter,
  Size,
  TermIO,
  TermReply,
  TermReplyKind,
} from '../contracts/index.js';
import type { DecrpmValue } from './probe.js';
import type { ProcessLike } from './process.js';

// ─── Byte-level tokenizer (shared by the fake terminal and the fake decoder) ────────────────────

/** One escape sequence or a run of text. */
export type Token =
  | { readonly t: 'csi'; readonly prefix: string; readonly params: string; readonly inter: string; readonly final: string }
  | { readonly t: 'osc'; readonly body: string }
  | { readonly t: 'dcs'; readonly body: string }
  | { readonly t: 'apc'; readonly body: string }
  | { readonly t: 'esc'; readonly ch: string }
  | { readonly t: 'text'; readonly text: string };

/** Splits `input` into tokens; an incomplete sequence at the end is returned as `rest`. */
export function tokenize(input: string): { tokens: Token[]; rest: string } {
  const tokens: Token[] = [];
  let i = 0;
  let text = '';
  const flushText = (): void => {
    if (text !== '') tokens.push({ t: 'text', text });
    text = '';
  };
  while (i < input.length) {
    const c = input[i];
    if (c !== '\x1b') {
      text += c;
      i += 1;
      continue;
    }
    const next = input[i + 1];
    if (next === undefined) break;
    if (next === '[') {
      let j = i + 2;
      while (j < input.length && /[\x30-\x3f]/.test(input[j] ?? '')) j++;
      const paramStr = input.slice(i + 2, j);
      const interStart = j;
      while (j < input.length && /[\x20-\x2f]/.test(input[j] ?? '')) j++;
      const final = input[j];
      if (final === undefined) break;
      flushText();
      const prefix = /^[<=>?]/.test(paramStr) ? paramStr[0] ?? '' : '';
      tokens.push({ t: 'csi', prefix, params: prefix === '' ? paramStr : paramStr.slice(1), inter: input.slice(interStart, j), final });
      i = j + 1;
      continue;
    }
    if (next === ']' || next === 'P' || next === '_') {
      let j = i + 2;
      let end = -1;
      let len = 0;
      while (j < input.length) {
        if (next === ']' && input[j] === '\x07') {
          end = j;
          len = 1;
          break;
        }
        if (input[j] === '\x1b' && input[j + 1] === '\\') {
          end = j;
          len = 2;
          break;
        }
        if (input[j] === '\x1b' && input[j + 1] === undefined) break;
        j++;
      }
      if (end < 0) break;
      flushText();
      const body = input.slice(i + 2, end);
      tokens.push(next === ']' ? { t: 'osc', body } : next === 'P' ? { t: 'dcs', body } : { t: 'apc', body });
      i = end + len;
      continue;
    }
    flushText();
    tokens.push({ t: 'esc', ch: next });
    i += 2;
  }
  flushText();
  return { tokens, rest: input.slice(i) };
}

function nums(params: string): number[] {
  return params === '' ? [] : params.split(';').map((p) => Number.parseInt(p, 10) || 0);
}

// ─── Manual clock ────────────────────────────────────────────────────────────────────────────────

/** A Clock that only moves when told to. */
export class ManualClock implements Clock {
  private t: number;
  private nextId = 0;
  private timers: { at: number; id: number; run: () => void }[] = [];

  constructor(start = 1000) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  at(at: number, run: () => void): () => void {
    const id = this.nextId++;
    this.timers.push({ at, id, run });
    return () => {
      this.timers = this.timers.filter((timer) => timer.id !== id);
    };
  }

  /** Timers still waiting. */
  get pending(): number {
    return this.timers.length;
  }

  /** Moves time forward by `ms`, firing due timers in deadline order. */
  advance(ms: number): void {
    const target = this.t + ms;
    for (;;) {
      const due = this.timers.filter((timer) => timer.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (due === undefined) break;
      this.timers = this.timers.filter((timer) => timer.id !== due.id);
      this.t = Math.max(this.t, due.at);
      due.run();
    }
    this.t = target;
  }
}

// ─── Fake decoder ────────────────────────────────────────────────────────────────────────────────

/** A TermReply without `type` and `time` (Omit distributed over the union). */
type ReplyBody = TermReply extends infer R ? (R extends TermReply ? Omit<R, 'type' | 'time'> : never) : never;

function hexDecode(hex: string): string {
  let out = '';
  for (let i = 0; i + 1 < hex.length; i += 2) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16));
  return out;
}

/**
 * A minimal InputDecoder: replies of every kind the probe uses, focus, in-band resize, and plain
 * text as legacy key presses. Enough to drive the session in tests; the real decoder lives in
 * src/engine/input.
 */
export class FakeDecoder implements InputDecoder {
  private buffer = '';
  private pendingSince: number | undefined;
  private readonly escTimeoutMs: number;
  private cprExpected = 0;
  /** Every `expect()` call, in order. */
  readonly expected: TermReplyKind[] = [];
  /** Cell size given through StdinDecoder's pixel-mouse hook (see session.ts). */
  cellPx: Size | undefined;
  /** The keyboard encodings the session last reported (see `InputDecoder.setKeyboardModes`). */
  keyboardModes: DecoderKeyboardModes | undefined;
  resets = 0;

  constructor(options: Partial<DecoderOptions> = {}) {
    this.escTimeoutMs = options.escTimeoutMs ?? 30;
  }

  get deadline(): number | undefined {
    return this.pendingSince === undefined ? undefined : this.pendingSince + this.escTimeoutMs;
  }

  expect(kind: TermReplyKind): void {
    this.expected.push(kind);
    if (kind === 'cpr') this.cprExpected += 1;
  }

  reset(): void {
    this.buffer = '';
    this.pendingSince = undefined;
    this.resets += 1;
  }

  setMousePixels(size: Size | undefined): void {
    this.cellPx = size;
  }

  setKeyboardModes(modes: DecoderKeyboardModes): void {
    this.keyboardModes = modes;
  }

  feed(bytes: Uint8Array | string, now: number): readonly DecodedEvent[] {
    this.buffer += typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    const { tokens, rest } = tokenize(this.buffer);
    this.buffer = rest;
    this.pendingSince = rest === '' ? undefined : (this.pendingSince ?? now);
    return tokens.flatMap((token) => this.toEvents(token, now));
  }

  flush(now: number): readonly DecodedEvent[] {
    if (this.pendingSince === undefined || now < this.pendingSince + this.escTimeoutMs) return [];
    const events: DecodedEvent[] = this.buffer === '\x1b' ? [key('escape', undefined, now)] : [];
    this.buffer = '';
    this.pendingSince = undefined;
    return events;
  }

  private toEvents(token: Token, time: number): DecodedEvent[] {
    const reply = (r: ReplyBody): DecodedEvent[] => [{ type: 'reply', time, ...r } as TermReply];
    switch (token.t) {
      case 'csi': {
        const p = nums(token.params);
        if (token.final === 'c' && token.prefix === '?') return reply({ kind: 'da1', attrs: p });
        if (token.final === 'c' && token.prefix === '>') return reply({ kind: 'da2', params: p });
        if (token.final === 'y' && token.inter === '$' && token.prefix === '?') {
          return reply({ kind: 'decrpm', mode: p[0] ?? 0, value: (p[1] ?? 0) as DecrpmValue });
        }
        if (token.final === 'u' && token.prefix === '?') return reply({ kind: 'kittyKeyboard', flags: p[0] ?? 0 });
        if (token.final === 't' && p[0] === 48) {
          const [, rows = 0, cols = 0, hpx, wpx] = p;
          return [{ type: 'resize', cols, rows, ...(wpx !== undefined ? { widthPx: wpx } : {}), ...(hpx !== undefined ? { heightPx: hpx } : {}), time }];
        }
        if (token.final === 't') return reply({ kind: 'window', op: p[0] ?? 0, params: p.slice(1) });
        if (token.final === 'R' && this.cprExpected > 0) {
          this.cprExpected -= 1;
          return reply({ kind: 'cpr', row: (p[0] ?? 1) - 1, col: (p[1] ?? 1) - 1 });
        }
        if (token.final === 'n' && token.prefix === '?' && p[0] === 997) return reply({ kind: 'colorScheme', dark: p[1] === 1 });
        if (token.final === 'n') return reply({ kind: 'dsr', status: p[0] ?? 0 });
        if ((token.final === 'I' || token.final === 'O') && token.params === '') return [{ type: 'focus', focused: token.final === 'I', time }];
        return reply({ kind: 'unknown', raw: `\x1b[${token.prefix}${token.params}${token.inter}${token.final}` });
      }
      case 'dcs': {
        if (token.body.startsWith('>|')) return reply({ kind: 'xtversion', text: token.body.slice(2) });
        const tcap = /^([01])\+r(.*)$/s.exec(token.body);
        if (tcap !== null) {
          const entries: Record<string, string> = {};
          for (const pair of (tcap[2] ?? '').split(';')) {
            if (pair === '') continue;
            const [k = '', v = ''] = pair.split('=');
            entries[hexDecode(k)] = hexDecode(v);
          }
          return reply({ kind: 'xtgettcap', ok: tcap[1] === '1', entries });
        }
        const rqss = /^([01])\$r(.*)$/s.exec(token.body);
        if (rqss !== null) return reply({ kind: 'decrqss', ok: rqss[1] === '1', data: rqss[2] ?? '' });
        return reply({ kind: 'unknown', raw: `\x1bP${token.body}\x1b\\` });
      }
      case 'osc': {
        const m = /^(\d+);(.*)$/s.exec(token.body);
        return m === null ? reply({ kind: 'unknown', raw: `\x1b]${token.body}\x1b\\` }) : reply({ kind: 'osc', code: Number(m[1]), data: m[2] ?? '' });
      }
      case 'apc':
        return token.body.startsWith('G') ? reply({ kind: 'kittyGraphics', payload: token.body.slice(1) }) : [];
      case 'esc':
        return [key(token.ch.toLowerCase(), token.ch, time, 2)];
      case 'text':
        return [...token.text].map((ch) => (ch === '\r' ? key('enter', undefined, time) : ch === '\x7f' ? key('backspace', undefined, time) : key(ch.toLowerCase(), ch, time)));
    }
  }
}

function key(name: string, text: string | undefined, time: number, mods = 0): KeyEvent {
  return { type: 'key', action: 'press', key: name, code: name, ...(text !== undefined && mods === 0 ? { text } : {}), mods, source: 'legacy', time };
}

// ─── Terminal personas (report 02 §2.1, §2.2) ────────────────────────────────────────────────────

/** How one terminal answers the probe. */
export interface TerminalPersona {
  readonly name: string;
  readonly env: Readonly<Record<string, string>>;
  readonly platform?: string;
  /** Inside of the DA1 reply (`?62;22;52`); undefined = never answers anything. */
  readonly da1?: string;
  readonly da2?: string;
  readonly xtversion?: string;
  /** DECRPM answers by mode; modes not listed answer 0. Undefined: DECRQM goes unanswered. */
  readonly decrqm?: Readonly<Record<number, DecrpmValue>>;
  /** Answers DECRQM for these modes and says nothing about any other (Warp). */
  readonly decrqmOnly?: Readonly<Record<number, DecrpmValue>>;
  /** Kitty keyboard: the flags the terminal honours. Undefined: no kitty protocol. */
  readonly kitty?: number;
  readonly kittyGraphics?: boolean;
  /** XTGETTCAP RGB answer. */
  readonly tcapRgb?: boolean;
  readonly fg?: string;
  readonly bg?: string;
  /** Cell size in px answered to `CSI 16 t`. */
  readonly cellPx?: Size;
  /** Answers `CSI 14 t` (text-area px) from the cell size and the grid. */
  readonly answers14t?: boolean;
  /** Shows a letter for every DECRQM query (Terminal.app: `p`). */
  readonly printsModeQueries?: string;
  /** Shows DCS strings as text (Terminal.app). */
  readonly printsDcs?: boolean;
  /** Widths of the probe's sentinel glyphs (default: 1 for ▀, 2 for the rest). */
  readonly widths?: Readonly<Record<string, number>>;
}

const ALL = 31;
const modern = (extra: Record<number, DecrpmValue> = {}): Record<number, DecrpmValue> => ({
  1003: 2,
  1004: 2,
  1006: 2,
  1016: 2,
  2004: 2,
  2026: 2,
  2031: 2,
  2033: 2,
  2048: 2,
  ...extra,
});

/** Recorded behaviour of the terminals Shellduck targets (report 02 §2.1 replies, §2.2 support). */
export const PERSONAS = {
  ghostty: {
    name: 'Ghostty 1.4 (macOS)',
    env: { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0', COLORTERM: 'truecolor', GHOSTTY_RESOURCES_DIR: '/Applications/Ghostty.app/Contents/Resources/ghostty' },
    platform: 'darwin',
    da1: '?62;22;52',
    da2: '>1;10;0',
    xtversion: 'ghostty 1.4.0',
    decrqm: modern({ 2027: 1 }),
    kitty: ALL,
    kittyGraphics: true,
    fg: 'rgb:dcdc/dcdc/dcdc',
    bg: 'rgb:1e1e/1e1e/2e2e',
    cellPx: { width: 8, height: 17 },
    answers14t: true,
  },
  kitty: {
    name: 'kitty 0.51',
    env: { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '1', KITTY_PID: '4711', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?62;52',
    xtversion: 'kitty(0.51.1)',
    decrqm: modern(),
    kitty: ALL,
    kittyGraphics: true,
    tcapRgb: true,
    bg: 'rgb:0000/0000/0000',
    cellPx: { width: 9, height: 19 },
    answers14t: true,
  },
  iterm2: {
    name: 'iTerm2 3.7.10',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.7.10', LC_TERMINAL: 'iTerm2', LC_TERMINAL_VERSION: '3.7.10', COLORTERM: 'truecolor', ITERM_SESSION_ID: 'w0t0p0:1' },
    platform: 'darwin',
    da1: '?64;1;2;4;6;17;18;21;22;52',
    xtversion: 'iTerm2 3.7.10',
    decrqm: modern({ 2033: 0 }),
    kitty: ALL,
    kittyGraphics: true,
    bg: 'rgb:ffff/ffff/ffff',
    cellPx: { width: 7, height: 16 },
    answers14t: true,
  },
  appleTerminal: {
    name: 'Terminal.app 2.15 (macOS 27)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal', TERM_PROGRAM_VERSION: '488.9', COLORTERM: 'truecolor', TERM_SESSION_ID: 'x' },
    platform: 'darwin',
    da1: '?1;2',
    da2: '>1;95;0',
    printsDcs: true,
    printsModeQueries: 'p',
    bg: 'rgb:ffff/ffff/ffff',
    answers14t: true,
    cellPx: { width: 7, height: 15 },
    widths: { '\u2764\uFE0F': 1, '\u{1F469}\u200D\u{1F4BB}': 4 },
  },
  alacritty: {
    name: 'Alacritty 0.17',
    env: { TERM: 'alacritty', ALACRITTY_WINDOW_ID: '94', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?6',
    da2: '>0;1700;1',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2, 2026: 2 },
    kitty: ALL,
    answers14t: true,
    cellPx: { width: 10, height: 21 },
    widths: { '\u2764\uFE0F': 1, '\u{1F469}\u200D\u{1F4BB}': 4 },
  },
  // The Linux terminals below were asked one by one (2026-12-24); the replies are theirs.
  cosmicTerm: {
    name: 'COSMIC Terminal 1.12',
    env: { TERM: 'xterm-256color', ALACRITTY_WINDOW_ID: '0', WINDOWID: '0', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?6',
    da2: '>0;2600;1',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2, 2026: 2 },
    answers14t: true,
    cellPx: { width: 8, height: 20 },
  },
  contour: {
    name: 'Contour 0.8',
    env: { TERM: 'contour', TERM_PROGRAM: 'contour', TERM_PROGRAM_VERSION: '0.8.0-v0.8.0.9335-ae6922a9e', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?65;1;3;4;7;9;18;21;22;29;52;314',
    da2: '>65;800;0',
    xtversion: 'contour 0.8.0-v0.8.0.9335-ae6922a9e',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 1016: 2, 2004: 2, 2026: 2, 2027: 1, 2031: 2, 2048: 2 },
    kitty: ALL,
    tcapRgb: true,
    answers14t: true,
    cellPx: { width: 10, height: 22 },
  },
  terminology: {
    name: 'Terminology 1.14 (no DECRQM)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'terminology', TERM_PROGRAM_VERSION: '1.14.0' },
    platform: 'linux',
    da1: '?64;1;9;15;18;21;22',
    da2: '>61;337;0',
    xtversion: 'terminology(1.14.0)',
  },
  urxvt: {
    name: 'urxvt 9.32',
    env: { TERM: 'rxvt-unicode-256color', COLORTERM: 'rxvt-xpm', COLORFGBG: '0;default;15' },
    platform: 'linux',
    da1: '?1;2',
    da2: '>85;95;0',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2 },
    answers14t: true,
    cellPx: { width: 6, height: 13 },
  },
  st: {
    name: 'st 0.9.2 (answers DA1 only)',
    env: { TERM: 'st-256color' },
    platform: 'linux',
    da1: '?6',
  },
  xterm: {
    name: 'xterm 398 (Debian 13)',
    env: { TERM: 'xterm', XTERM_VERSION: 'XTerm(398)' },
    platform: 'linux',
    da1: '?64;1;2;6;9;15;16;17;18;21;22;28',
    da2: '>41;398;0',
    xtversion: 'XTerm(398)',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 1016: 2, 2004: 2 },
  },
  qterminal: {
    name: 'QTerminal 2.5 (names itself nowhere)',
    env: { TERM: 'xterm-256color', COLORTERM: 'truecolor', COLORFGBG: '15;0' },
    platform: 'linux',
    da1: '?1;2',
    da2: '>0;115;0',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2 },
  },
  wezterm: {
    name: 'WezTerm 20240203 (kitty keyboard off by default)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm', TERM_PROGRAM_VERSION: '20240203-110809-5046fc22', COLORTERM: 'truecolor', WEZTERM_PANE: '0' },
    platform: 'linux',
    da1: '?65;4;6;18;22;52',
    da2: '>1;277;0',
    xtversion: 'WezTerm 20240203-110809-5046fc22',
    decrqm: modern({ 2027: 3, 2031: 0, 2033: 0, 2048: 0 }),
    kittyGraphics: true,
    tcapRgb: true,
    cellPx: { width: 8, height: 16 },
  },
  weztermKitty: {
    name: 'WezTerm with enable_kitty_keyboard = true',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?65;4;6;18;22;52',
    xtversion: 'WezTerm 20260716-nightly',
    decrqm: modern({ 2027: 3, 2031: 0, 2033: 0, 2048: 0 }),
    kitty: ALL,
    cellPx: { width: 8, height: 16 },
  },
  foot: {
    name: 'foot 1.28',
    env: { TERM: 'foot', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?62;4;22;28;52',
    xtversion: 'foot(1.28.0)',
    decrqm: modern({ 2027: 2, 2033: 0 }),
    kitty: ALL,
    tcapRgb: true,
    cellPx: { width: 9, height: 18 },
    answers14t: true,
  },
  konsole: {
    name: 'Konsole 26.12 (no DECRQM)',
    env: { TERM: 'xterm-256color', KONSOLE_VERSION: '261200', KONSOLE_DBUS_SESSION: '/Sessions/1', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?62;1;4',
    da2: '>1;115;0',
    xtversion: 'Konsole 26.12.0',
    kitty: ALL,
    answers14t: true,
    cellPx: { width: 9, height: 19 },
  },
  vte: {
    name: 'GNOME Terminal (VTE 0.84)',
    env: { TERM: 'xterm-256color', VTE_VERSION: '8400', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?61;1;21;22;28',
    xtversion: 'VTE(8400)',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2, 2026: 4, 2031: 2 },
    answers14t: true,
    cellPx: { width: 9, height: 18 },
    widths: { '\u2764\uFE0F': 1, '\u{1F469}\u200D\u{1F4BB}': 4 },
  },
  windowsTerminal: {
    name: 'Windows Terminal 1.25 (native Windows, VT input on)',
    env: { WT_SESSION: '4ab2c1de-0000-0000-0000-000000000000', WT_PROFILE_ID: '{x}', OS: 'Windows_NT' },
    platform: 'win32',
    da1: '?61;4;6;7;14;21;22;23;24;28;32;42;52',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2, 2026: 2, 2027: 3, 9001: 2 },
    kitty: ALL,
    cellPx: { width: 9, height: 20 },
  },
  windowsTerminalLegacyKeys: {
    name: 'Windows Terminal 1.24 (win32-input-mode, no kitty)',
    env: { WT_SESSION: '4ab2c1de-0000-0000-0000-000000000000', OS: 'Windows_NT' },
    platform: 'win32',
    da1: '?61;4;6;7;14;21;22;23;24;28;32;42;52',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2, 2026: 2, 9001: 2 },
  },
  vscode: {
    name: 'VS Code (xterm.js 6)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '1.107.0', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?1;2',
    xtversion: 'xterm.js(6.0.0)',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 1016: 2, 2004: 2, 2026: 2 },
    kitty: ALL,
    widths: { '\u2764\uFE0F': 1, '\u{1F469}\u200D\u{1F4BB}': 4 },
  },
  vscodeOld: {
    name: 'an editor on VS Code 1.107 (no kitty keyboard)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '1.107.0', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?1;2',
    da2: '>0;276;0',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 1016: 2, 2004: 2, 2026: 2 },
    widths: { '\u2764\uFE0F': 1, '\u{1F469}\u200D\u{1F4BB}': 4 },
  },
  warp: {
    name: 'Warp (answers DECRQM for 2026 only)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'WarpTerminal', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?62',
    xtversion: 'Warp(v0.2026.12.10.08.12.stable_01)',
    decrqmOnly: { 2026: 2 },
    kitty: ALL,
  },
  rio: {
    name: 'Rio 0.5.32',
    env: { TERM: 'xterm-rio', TERM_PROGRAM: 'rio', TERM_PROGRAM_VERSION: '0.5.32', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?62;4;6;22;52',
    da2: '>0;532;1',
    xtversion: 'Rio 0.5.32',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2, 2026: 2, 2027: 2 },
    kitty: ALL,
    kittyGraphics: true,
    cellPx: { width: 9, height: 19 },
    answers14t: true,
  },
  tabby: {
    name: 'Tabby 1.0 (xterm.js 6)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'Tabby', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?1;2',
    da2: '>0;276;0',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 1016: 2, 2004: 2, 2026: 2 },
    widths: { '\u2764\uFE0F': 1, '\u{1F469}\u200D\u{1F4BB}': 4 },
  },
  hyper: {
    name: 'Hyper 3.4 (xterm.js 5.3)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'Hyper', TERM_PROGRAM_VERSION: '3.4.1', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?1;2',
    da2: '>0;276;0',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 1016: 2, 2004: 2 },
    widths: { '\u2764\uFE0F': 1, '\u{1F469}\u200D\u{1F4BB}': 4 },
  },
  zed: {
    name: 'Zed (alacritty_terminal, kitty keyboard off)',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'zed', TERM_PROGRAM_VERSION: '0.215.0', ZED_TERM: 'true', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?6',
    da2: '>0;2600;1',
    decrqm: { 1003: 2, 1004: 2, 1006: 2, 2004: 2, 2026: 2 },
  },
  jetbrains: {
    name: 'IntelliJ IDEA (JediTerm)',
    env: { TERM: 'xterm-256color', TERMINAL_EMULATOR: 'JetBrains-JediTerm', COLORTERM: 'truecolor' },
    platform: 'darwin',
    da1: '?6',
    da2: '>0;10;0',
    bg: 'rgb:1e1e/1f1f/2222',
  },
  tmux: {
    name: 'tmux 3.8a inside Ghostty',
    env: { TERM: 'tmux-256color', TERM_PROGRAM: 'tmux', TERM_PROGRAM_VERSION: '3.8a', TMUX: '/tmp/tmux-501/default,123,0', TMUX_PANE: '%0', COLORTERM: 'truecolor', GHOSTTY_RESOURCES_DIR: '/x' },
    platform: 'darwin',
    da1: '?1;2;4',
    xtversion: 'tmux 3.8a',
    decrqm: { 1004: 2, 1006: 2, 2004: 2, 2026: 2 },
  },
  zellij: {
    name: 'zellij 0.46 inside Ghostty',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'ghostty', ZELLIJ: '0', ZELLIJ_SESSION_NAME: 'pond', COLORTERM: 'truecolor' },
    platform: 'linux',
    da1: '?62;4;52',
    kitty: 1,
  },
  linuxConsole: {
    name: 'Linux console',
    env: { TERM: 'linux' },
    platform: 'linux',
    da1: '?6',
  },
  silent: {
    name: 'a terminal that never answers',
    env: { TERM: 'xterm-256color' },
    platform: 'linux',
  },
} satisfies Record<string, TerminalPersona>;

/** A persona's id. */
export type PersonaId = keyof typeof PERSONAS;

/** UTF-8, SGR, urxvt and SGR-Pixels mouse coordinates: one exclusive setting. */
const MOUSE_ENCODINGS: readonly number[] = [1005, 1006, 1015, 1016];

/** The active mouse coordinate encoding of a FakeTerminal: 'x10' when none of the modes is set. */
export function mouseEncodingOf(terminal: FakeTerminal): 'x10' | 'sgr' | 'sgr-pixels' | 'utf8' | 'urxvt' {
  if (terminal.modes.has(1016)) return 'sgr-pixels';
  if (terminal.modes.has(1006)) return 'sgr';
  if (terminal.modes.has(1015)) return 'urxvt';
  if (terminal.modes.has(1005)) return 'utf8';
  return 'x10';
}

const DEFAULT_WIDTHS: Readonly<Record<string, number>> = { '\u2580': 1, '\u{1F986}': 2, '\u2764\uFE0F': 2, '\u{1F469}\u200D\u{1F4BB}': 2 };

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * A scripted terminal: consumes what the app writes, answers queries the way `persona` does (on a
 * microtask, like a real terminal answering after the write), and tracks the state a teardown must
 * undo.
 */
export class FakeTerminal {
  readonly persona: TerminalPersona;
  /** Everything the app wrote. */
  received = '';
  /** What the terminal showed on screen of queries it does not know (`printsDcs`, `printsModeQueries`). */
  readonly garbage: string[] = [];
  screen: 'main' | 'alt' = 'main';
  cursorVisible = true;
  readonly modes = new Set<number>();
  readonly kittyStacks: { main: number[]; alt: number[] } = { main: [], alt: [] };
  titleDepth = 0;
  title = '';
  /** DECAWM (mode 7), on by default. */
  autowrap = true;
  imagesDeleted = 0;
  size: Size;
  private col = 0;
  private row = 0;
  private pending = '';
  private replyTo: ((bytes: string) => void) | undefined;
  /** While true, replies queue up until `release()` (a slow terminal, or a reply after a timeout). */
  hold = false;
  private held: string[] = [];

  constructor(persona: TerminalPersona, size: Size = { width: 120, height: 40 }) {
    this.persona = persona;
    this.size = size;
  }

  /** Where replies go (the app's stdin). */
  connect(replyTo: (bytes: string) => void): void {
    this.replyTo = replyTo;
  }

  /** True when nothing the app changed is left: main screen, cursor shown, no modes, no flags. */
  get pristine(): boolean {
    return (
      this.screen === 'main' &&
      this.cursorVisible &&
      this.autowrap &&
      this.modes.size === 0 &&
      this.kittyStacks.main.length === 0 &&
      this.kittyStacks.alt.length === 0 &&
      this.titleDepth === 0
    );
  }

  receive(bytes: string): void {
    this.received += bytes;
    const { tokens, rest } = tokenize(this.pending + bytes);
    this.pending = rest;
    let reply = '';
    for (const token of tokens) reply += this.apply(token);
    if (reply === '' || this.persona.da1 === undefined) return;
    if (this.hold) {
      this.held.push(reply);
      return;
    }
    const target = this.replyTo;
    queueMicrotask(() => target?.(reply));
  }

  /** Takes the held replies without delivering them (a synchronous read of the tty queue). */
  takeHeld(): string {
    const replies = this.held.join('');
    this.held = [];
    return replies;
  }

  /** Delivers held replies now (synchronously) and stops holding. */
  release(): void {
    this.hold = false;
    const replies = this.held.join('');
    this.held = [];
    if (replies !== '') this.replyTo?.(replies);
  }

  private apply(token: Token): string {
    const p = this.persona;
    switch (token.t) {
      case 'text':
        for (const { segment } of segmenter.segment(token.text)) this.col += p.widths?.[segment] ?? DEFAULT_WIDTHS[segment] ?? 1;
        return '';
      case 'esc':
        return '';
      case 'osc': {
        const m = /^(\d+);(.*)$/s.exec(token.body);
        if (m === null) return '';
        if (m[1] === '2') this.title = m[2] ?? '';
        if (m[2] === '?' && m[1] === '10' && p.fg !== undefined) return `\x1b]10;${p.fg}\x1b\\`;
        if (m[2] === '?' && m[1] === '11' && p.bg !== undefined) return `\x1b]11;${p.bg}\x1b\\`;
        return '';
      }
      case 'dcs':
        if (p.printsDcs === true) {
          this.garbage.push(token.body);
          return '';
        }
        if (token.body === '+q524742') return p.tcapRgb === true ? '\x1bP1+r524742=382F382F38\x1b\\' : '\x1bP0+r\x1b\\';
        return '';
      case 'apc':
        if (p.printsDcs === true) this.garbage.push(token.body);
        if (/^Ga=d/.test(token.body)) this.imagesDeleted += 1;
        if (p.kittyGraphics === true && /^G.*a=q/.test(token.body)) return '\x1b_Gi=31;OK\x1b\\';
        return '';
      case 'csi':
        return this.csi(token.prefix, token.params, token.inter, token.final);
    }
  }

  private csi(prefix: string, params: string, inter: string, final: string): string {
    const p = this.persona;
    const n = nums(params);
    const stack = this.kittyStacks[this.screen];
    if (prefix === '?' && (final === 'h' || final === 'l') && inter === '') {
      for (const mode of n) this.setMode(mode, final === 'h');
      return '';
    }
    if (prefix === '?' && final === 'p' && inter === '$') {
      if (p.printsModeQueries !== undefined) this.garbage.push(p.printsModeQueries);
      if (p.decrqm === undefined && p.decrqmOnly === undefined) return '';
      const mode = n[0] ?? 0;
      if (p.decrqm === undefined) return p.decrqmOnly?.[mode] === undefined ? '' : `\x1b[?${mode};${p.decrqmOnly[mode]}$y`;
      return `\x1b[?${mode};${p.decrqm[mode] ?? 0}$y`;
    }
    if (final === 'u' && p.kitty !== undefined) {
      if (prefix === '?') return `\x1b[?${stack[stack.length - 1] ?? 0}u`;
      if (prefix === '>') stack.push((n[0] ?? 0) & p.kitty);
      if (prefix === '<') stack.splice(Math.max(0, stack.length - (n[0] ?? 1)));
      return '';
    }
    if (final === 'q' && prefix === '>' && p.xtversion !== undefined) return `\x1bP>|${p.xtversion}\x1b\\`;
    if (final === 'c' && prefix === '' && p.da1 !== undefined) return `\x1b[${p.da1}c`;
    if (final === 'c' && prefix === '>' && p.da2 !== undefined) return `\x1b[${p.da2}c`;
    if (final === 't' && prefix === '') {
      if (n[0] === 22) this.titleDepth += 1;
      if (n[0] === 23) this.titleDepth = Math.max(0, this.titleDepth - 1);
      if (n[0] === 16 && p.cellPx !== undefined) return `\x1b[6;${p.cellPx.height};${p.cellPx.width}t`;
      if (n[0] === 14 && p.answers14t === true && p.cellPx !== undefined) {
        return `\x1b[4;${p.cellPx.height * this.size.height};${p.cellPx.width * this.size.width}t`;
      }
      return '';
    }
    if (final === 'n' && prefix === '') {
      if (n[0] === 6) return `\x1b[${this.row + 1};${this.col + 1}R`;
      if (n[0] === 5) return '\x1b[0n';
      return '';
    }
    if (final === 'H' && prefix === '') {
      this.row = Math.max(0, (n[0] ?? 1) - 1);
      this.col = Math.max(0, (n[1] ?? 1) - 1);
    }
    return '';
  }

  private setMode(mode: number, on: boolean): void {
    if (mode === 1049) {
      this.screen = on ? 'alt' : 'main';
      return;
    }
    if (mode === 25) {
      this.cursorVisible = on;
      return;
    }
    if (mode === 7) {
      this.autowrap = on;
      return;
    }
    // Coordinate encodings are one setting: setting one replaces the others, and resetting one goes
    // back to X10 rather than to the previous encoding (Ghostty; xterm when it is the active one).
    if (MOUSE_ENCODINGS.includes(mode)) {
      for (const m of MOUSE_ENCODINGS) this.modes.delete(m);
      if (on) this.modes.add(mode);
      return;
    }
    // Mouse tracking is one setting: resetting any of 1000/1002/1003 turns all of it off (xterm).
    if (!on && (mode === 1000 || mode === 1002 || mode === 1003)) {
      this.modes.delete(1000);
      this.modes.delete(1002);
      this.modes.delete(1003);
      return;
    }
    if (on) this.modes.add(mode);
    else this.modes.delete(mode);
  }

  /** The active mouse tracking mode (highest set), or 0. */
  get mouseTracking(): number {
    return this.modes.has(1003) ? 1003 : this.modes.has(1002) ? 1002 : this.modes.has(1000) ? 1000 : 0;
  }

  /** Sends bytes as if the user typed them, or as an unsolicited report. */
  type(bytes: string): void {
    this.replyTo?.(bytes);
  }
}

// ─── Fake I/O, writer and process ────────────────────────────────────────────────────────────────

/** A TermIO backed by a FakeTerminal. */
export class FakeTermIO implements TermIO {
  readonly isTTY: boolean;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly outFd = 1;
  readonly vtInput: boolean;
  readonly terminal: FakeTerminal;
  /** Everything written through `write`. */
  output = '';
  /** Every setRawMode call. */
  readonly rawCalls: boolean[] = [];
  raw = false;
  private readonly data = new Set<(chunk: Uint8Array) => void>();
  private readonly resizes = new Set<() => void>();
  private readonly encoder = new TextEncoder();
  failWrites = false;
  /**
   * What a cooked tty would have echoed at the shell prompt: bytes that arrived on stdin while raw
   * mode was off after it had been on (a reply that landed after the restore).
   */
  echoed = '';
  /**
   * How `drainInputSync` behaves: 'replies' hands over the terminal's held replies (a tty whose
   * answers arrive within the bound), 'nothing' reads nothing (a slow link), 'unsupported' is an IO
   * without a synchronous read (Windows).
   */
  syncDrain: 'replies' | 'nothing' | 'unsupported' = 'replies';
  /** Every `drainInputSync` call: the bound asked for and the bytes handed over. */
  readonly drains: { maxMs: number; bytes: string }[] = [];

  constructor(terminal: FakeTerminal, options: { isTTY?: boolean; env?: Record<string, string | undefined>; platform?: string; vtInput?: boolean } = {}) {
    this.terminal = terminal;
    this.isTTY = options.isTTY ?? true;
    this.platform = options.platform ?? terminal.persona.platform ?? 'linux';
    this.env = options.env ?? terminal.persona.env;
    this.vtInput = options.vtInput ?? true;
    terminal.connect((bytes) => this.input(bytes));
  }

  size(): Size {
    return this.terminal.size;
  }

  write(bytes: Uint8Array | string): void {
    if (this.failWrites) throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' });
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    this.output += text;
    this.terminal.receive(text);
  }

  onData(listener: (chunk: Uint8Array) => void): () => void {
    this.data.add(listener);
    return () => {
      this.data.delete(listener);
    };
  }

  onResize(listener: () => void): () => void {
    this.resizes.add(listener);
    return () => {
      this.resizes.delete(listener);
    };
  }

  setRawMode(raw: boolean): void {
    this.rawCalls.push(raw);
    this.raw = raw;
  }

  /**
   * Reads stdin without the event loop (SyncDrainIO): everything the terminal has answered and not
   * delivered yet, the replies to what `ready` writes included, in one chunk. Returns false, without
   * calling `ready`, when `syncDrain` is 'unsupported'.
   */
  drainInputSync(maxMs: number, chunk: (bytes: Uint8Array) => boolean, ready?: () => void): boolean {
    if (this.syncDrain === 'unsupported') return false;
    const holding = this.terminal.hold;
    // Replies to `ready`'s writes are on the wire, not on a microtask: hold them for this read.
    this.terminal.hold = true;
    try {
      ready?.();
      const bytes = this.syncDrain === 'replies' ? this.terminal.takeHeld() : '';
      this.drains.push({ maxMs, bytes });
      if (bytes !== '') chunk(this.encoder.encode(bytes));
    } finally {
      this.terminal.hold = holding;
    }
    return true;
  }

  /** Bytes arriving on stdin. */
  input(bytes: string): void {
    if (!this.raw && this.rawCalls.includes(true)) this.echoed += bytes;
    const chunk = this.encoder.encode(bytes);
    for (const listener of [...this.data]) listener(chunk);
  }

  /** Listeners still subscribed to stdin. */
  get dataListeners(): number {
    return this.data.size;
  }

  /** The window changed size (SIGWINCH). */
  resize(size: Size): void {
    this.terminal.size = size;
    for (const listener of [...this.resizes]) listener();
  }
}

/** A RawWriter that forwards to the terminal, like the writer worker would. */
export class FakeWriter implements RawWriter {
  readonly raw: string[] = [];
  aborted = 0;
  throwOnAbort = false;
  private readonly io: FakeTermIO;

  constructor(io: FakeTermIO) {
    this.io = io;
  }

  writeRaw(bytes: Uint8Array | string): void {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    this.raw.push(text);
    this.io.terminal.receive(text);
  }

  abortSync(): void {
    this.aborted += 1;
    if (this.throwOnAbort) throw new Error('writer worker is gone');
  }
}

/** A ProcessLike that records listeners and kills. */
export class FakeProcess implements ProcessLike {
  readonly pid = 4242;
  readonly platform: string;
  readonly kills: [number, string][] = [];
  private readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>();

  constructor(platform = 'linux') {
    this.platform = platform;
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  removeListener(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, (this.listeners.get(event) ?? []).filter((l) => l !== listener));
    return this;
  }

  kill(pid: number, signal: string): boolean {
    this.kills.push([pid, signal]);
    return true;
  }

  /** Delivers an event or signal to the listeners. */
  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args);
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }

  /** Total listeners across all events. */
  get totalListeners(): number {
    let n = 0;
    for (const list of this.listeners.values()) n += list.length;
    return n;
  }
}

/** Lets queued microtasks (terminal replies) run. */
export async function settle(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

/** Everything a session test needs, wired together for one persona. */
export interface TestRig {
  readonly terminal: FakeTerminal;
  readonly io: FakeTermIO;
  readonly clock: ManualClock;
  readonly decoder: FakeDecoder;
  readonly process: FakeProcess;
}

/** Builds a rig for `persona` (env and platform overridable). */
export function createRig(
  persona: TerminalPersona,
  options: { env?: Record<string, string | undefined>; platform?: string; isTTY?: boolean; vtInput?: boolean; size?: Size } = {},
): TestRig {
  const terminal = new FakeTerminal(persona, options.size);
  const platform = options.platform ?? persona.platform ?? 'linux';
  const io = new FakeTermIO(terminal, {
    ...(options.isTTY !== undefined ? { isTTY: options.isTTY } : {}),
    env: options.env ?? persona.env,
    platform,
    ...(options.vtInput !== undefined ? { vtInput: options.vtInput } : {}),
  });
  return { terminal, io, clock: new ManualClock(), decoder: new FakeDecoder(), process: new FakeProcess(platform) };
}
