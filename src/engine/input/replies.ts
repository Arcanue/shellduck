/**
 * Terminal replies carried in string sequences (OSC, DCS, APC): recognising their start, and
 * parsing their payloads into TermReplies.
 *
 * In legacy input `ESC ]`, `ESC P` and `ESC _` are also what Alt+], Alt+Shift+P and Alt+_ send, so
 * the decoder must decide from the bytes that follow whether a reply has started. `stringStart`
 * answers that: 'yes' once the bytes can only be a reply (`ESC ] 11 ;`, `ESC P > |`), 'no' as soon
 * as they cannot be one, and 'maybe' while they could still go either way.
 */

import type { TermReply } from '../contracts/index.js';
import { bytesToString } from './utf8.js';

/** Which string sequence an introducer opens. */
export type StringKind = 'osc' | 'dcs' | 'apc';

/** Whether the bytes after an introducer are (the start of) a terminal reply. */
export type Plausibility = 'yes' | 'maybe' | 'no';

/** The introducer byte after ESC for each string kind. */
export const STRING_INTRODUCERS: Readonly<Record<StringKind, number>> = Object.freeze({ osc: 0x5d, dcs: 0x50, apc: 0x5f });

/**
 * DCS reply prefixes: XTVERSION (`>|`), XTGETTCAP (`1+r`, `0+r`), DECRQSS (`1$r`, `0$r`) and DA3
 * (`!|`). Nothing else is ever asked for, so nothing else counts as a reply.
 */
const DCS_PREFIXES: readonly string[] = ['>|', '1+r', '0+r', '1$r', '0$r', '!|'];

const isDigit = (b: number): boolean => b >= 0x30 && b <= 0x39;
const isLetter = (b: number): boolean => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);

/**
 * Classifies the body bytes `buf[from, to)` that follow an introducer. `complete` says the body is
 * whole (its terminator was seen), which turns a still-open 'maybe' into a definite answer.
 */
export function stringStart(kind: StringKind, buf: Uint8Array, from: number, to: number, complete: boolean): Plausibility {
  switch (kind) {
    case 'osc': {
      // OSC replies are `<digits> ; data` or bare `<digits>`.
      let k = from;
      while (k < to && isDigit(buf[k]!)) k++;
      if (k === from) return to === from && !complete ? 'maybe' : 'no';
      if (k === to) return complete ? 'yes' : 'maybe';
      return buf[k] === 0x3b ? 'yes' : 'no';
    }
    case 'dcs': {
      const n = to - from;
      let partial = false;
      for (const prefix of DCS_PREFIXES) {
        const m = Math.min(n, prefix.length);
        let same = true;
        for (let k = 0; k < m && same; k++) same = buf[from + k] === prefix.charCodeAt(k);
        if (!same) continue;
        if (n >= prefix.length) return 'yes';
        partial = true;
      }
      return partial && !complete ? 'maybe' : 'no';
    }
    case 'apc': {
      // Kitty graphics: `G key=value,…;payload`. Anything else was not asked for.
      if (to === from) return complete ? 'no' : 'maybe';
      if (buf[from] !== 0x47) return 'no';
      let k = from + 1;
      while (k < to && isLetter(buf[k]!)) k++;
      if (k === to) return complete ? 'no' : 'maybe';
      return k > from + 1 && buf[k] === 0x3d ? 'yes' : 'no';
    }
  }
}

/** Parses a complete string-sequence body into a reply (or an 'unknown' reply carrying `raw`). */
export function parseStringReply(kind: StringKind, body: Uint8Array, raw: string, time: number): TermReply {
  const text = bytesToString(body);
  switch (kind) {
    case 'osc': {
      const m = /^(\d+)(?:;([\s\S]*))?$/.exec(text);
      if (!m) break;
      return { type: 'reply', kind: 'osc', code: Number(m[1]), data: m[2] ?? '', time };
    }
    case 'dcs': {
      if (text.startsWith('>|')) return { type: 'reply', kind: 'xtversion', text: text.slice(2), time };
      if (text.startsWith('1+r') || text.startsWith('0+r')) {
        const ok = text[0] === '1';
        return { type: 'reply', kind: 'xtgettcap', ok, entries: ok ? parseTcapEntries(text.slice(3)) : {}, time };
      }
      if (text.startsWith('1$r') || text.startsWith('0$r')) return { type: 'reply', kind: 'decrqss', ok: text[0] === '1', data: text.slice(3), time };
      break;
    }
    case 'apc':
      if (text.startsWith('G')) return { type: 'reply', kind: 'kittyGraphics', payload: text.slice(1), time };
      break;
  }
  return { type: 'reply', kind: 'unknown', raw, time };
}

/**
 * XTGETTCAP entries: `hexname=hexvalue` pairs separated by `;` (a bare `hexname` is a boolean
 * capability). Malformed hex leaves the entry out rather than inventing a value.
 */
function parseTcapEntries(data: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const part of data.split(';')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const name = hexDecode(eq < 0 ? part : part.slice(0, eq));
    const value = eq < 0 ? '' : hexDecode(part.slice(eq + 1));
    if (name === undefined || name === '' || value === undefined) continue;
    entries[name] = value;
  }
  return entries;
}

/** Decodes a hex string as UTF-8, or undefined when it is not valid hex. */
export function hexDecode(hex: string): string | undefined {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return undefined;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytesToString(bytes);
}
