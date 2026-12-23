import { describe, expect, it } from 'vitest';
import { DECODER_DEFAULTS, Mod, type DecodedEvent, type KeyEvent, type MouseInputEvent, type PasteEvent } from '../contracts/index.js';
import { ALL_FIXTURES, type Fixture } from './decoder-fixtures.js';
import { MAX_CSI_BYTES, PASTE_IDLE_MS, REPLY_PATIENCE_MS, createStdinDecoder, type StdinDecoder } from './decoder.js';

const encoder = new TextEncoder();

/** Feeds chunks at `now` and flushes far in the future, so nothing stays pending. */
function decodeAll(chunks: readonly (string | Uint8Array)[], decoder: StdinDecoder = createStdinDecoder(), now = 0): DecodedEvent[] {
  const out: DecodedEvent[] = [];
  for (const c of chunks) out.push(...decoder.feed(c, now));
  out.push(...decoder.flush(now + 60_000));
  return out;
}

const decode = (bytes: string | Uint8Array): DecodedEvent[] => decodeAll([bytes]);
const keysOf = (events: readonly DecodedEvent[]): KeyEvent[] => events.filter((e): e is KeyEvent => e.type === 'key');
const keyNames = (events: readonly DecodedEvent[]): string[] => keysOf(events).map((k) => k.key);

/** Strips `time`, so runs at different times compare equal. */
const timeless = (events: readonly DecodedEvent[]): unknown[] => events.map(({ time: _t, ...rest }) => rest);

/**
 * Asserts `actual` matches `expected` field by field, where an expected value of undefined means the
 * field must be absent (toMatchObject would demand an own property holding undefined).
 */
function expectEvent(actual: DecodedEvent | undefined, expected: Partial<DecodedEvent>, label: string): void {
  const present = Object.fromEntries(Object.entries(expected).filter(([, v]) => v !== undefined));
  expect(actual, label).toMatchObject(present);
  for (const [k, v] of Object.entries(expected)) if (v === undefined) expect((actual as unknown as Record<string, unknown>)[k], `${label}: ${k}`).toBeUndefined();
}

/** Splits a byte string at every offset into two chunks, and into single bytes. */
function splits(bytes: Uint8Array): Uint8Array[][] {
  const out: Uint8Array[][] = [];
  for (let i = 1; i < bytes.length; i++) out.push([bytes.slice(0, i), bytes.slice(i)]);
  out.push([...bytes].map((b) => Uint8Array.of(b)));
  return out;
}

describe('fixtures: every terminal family decodes as documented', () => {
  for (const [family, fixtures] of Object.entries(ALL_FIXTURES)) {
    describe(family, () => {
      for (const f of fixtures) {
        it(f.name, () => {
          const events = decode(f.bytes);
          expect(events).toHaveLength(f.events.length);
          f.events.forEach((expected, i) => expectEvent(events[i], expected, f.name));
        });
      }
    });
  }
});

describe('chunk boundaries: a sequence split anywhere decodes the same', () => {
  const all: Fixture[] = Object.values(ALL_FIXTURES)
    .flat()
    .filter((f) => f.splitSafe !== false);
  for (const f of all) {
    it(`${f.name} (${f.bytes.length} bytes, every split)`, () => {
      const whole = timeless(decode(f.bytes));
      for (const chunks of splits(encoder.encode(f.bytes))) expect(timeless(decodeAll(chunks))).toEqual(whole);
    });
  }

  it('a long mixed stream decodes the same at every split', () => {
    const stream = 'hé\x1b[A\x1b[<0;10;5M\x1b[97;5u\x1b]11;rgb:0/0/0\x07日本\x1b[200~p\x1bas\x1b[201~\x1b[?62;22c\x1bOP\r';
    const whole = timeless(decode(stream));
    expect(whole.length).toBeGreaterThan(8);
    for (const chunks of splits(encoder.encode(stream))) expect(timeless(decodeAll(chunks))).toEqual(whole);
  });
});

describe('controls', () => {
  it('coalesces CR LF within one chunk only, so Enter never waits for a possible LF', () => {
    const d = createStdinDecoder();
    expect(keyNames(d.feed('\r', 0))).toEqual(['enter']);
    expect(d.deadline).toBeUndefined();
    expect(keyNames(d.feed('\n', 1))).toEqual(['enter']);
  });
});

describe('UTF-8 text', () => {
  it('emits one key per ASCII character, with Shift for capitals', () => {
    const keys = keysOf(decode('aZ1?'));
    expect(keys.map((k) => [k.key, k.mods, k.text])).toEqual([
      ['a', 0, 'a'],
      ['z', Mod.Shift, 'Z'],
      ['1', 0, '1'],
      ['?', 0, '?'],
    ]);
    expect(keys.every((k) => k.source === 'legacy' && k.action === 'press' && k.code === k.key)).toBe(true);
  });

  it('reports non-ASCII text as unidentified keys carrying the text', () => {
    const keys = keysOf(decode('é日'));
    expect(keys.map((k) => [k.key, k.code, k.text])).toEqual([
      ['unidentified', 'unidentified', 'é'],
      ['unidentified', 'unidentified', '日'],
    ]);
  });

  it('keeps grapheme clusters (emoji with modifiers, ZWJ sequences, combining marks) together', () => {
    expect(keysOf(decode('👍🏽')).map((k) => k.text)).toEqual(['👍🏽']);
    expect(keysOf(decode('👩‍💻')).map((k) => k.text)).toEqual(['👩‍💻']);
    expect(keysOf(decode('éa')).map((k) => k.text)).toEqual(['é', 'a']);
  });

  it('joins a character split across chunks at any byte', () => {
    const bytes = encoder.encode('🦆');
    for (const chunks of splits(bytes)) expect(keysOf(decodeAll(chunks)).map((k) => k.text)).toEqual(['🦆']);
  });

  it('waits for the rest of a split character without a timeout firing early', () => {
    const d = createStdinDecoder();
    expect(d.feed(Uint8Array.of(0xe6, 0x97), 0)).toEqual([]);
    expect(d.deadline).toBe(DECODER_DEFAULTS.escTimeoutMs);
    expect(keysOf(d.feed(Uint8Array.of(0xa5), 5)).map((k) => k.text)).toEqual(['日']);
    expect(d.deadline).toBeUndefined();
  });

  it('drops a truncated character after the timeout', () => {
    const d = createStdinDecoder();
    d.feed(Uint8Array.of(0xe6, 0x97), 0);
    expect(d.flush(100)).toEqual([]);
    expect(keyNames(d.feed('a', 101))).toEqual(['a']);
  });

  it('skips invalid bytes, overlong forms and encoded controls, and resynchronises', () => {
    expect(keyNames(decode(Uint8Array.of(0x61, 0xff, 0x62)))).toEqual(['a', 'b']);
    expect(keyNames(decode(Uint8Array.of(0xc0, 0x9b, 0x61)))).toEqual(['a']); // overlong ESC
    expect(keyNames(decode(Uint8Array.of(0xed, 0xa0, 0x80, 0x61)))).toEqual(['a']); // surrogate
    expect(keyNames(decode(Uint8Array.of(0xc2, 0x9b, 0x61)))).toEqual(['a']); // C1 CSI as UTF-8
    expect(keyNames(decode(Uint8Array.of(0x80, 0x61)))).toEqual(['a']); // stray continuation
  });

  it('accepts strings as input, encoding them as UTF-8', () => {
    expect(keysOf(createStdinDecoder().feed('ß', 0)).map((k) => k.text)).toEqual(['ß']);
  });

  it('stamps events with the feed time', () => {
    const [ev] = createStdinDecoder().feed('a', 1234);
    expect(ev!.time).toBe(1234);
  });
});

describe('kitty keyboard protocol details', () => {
  it('decodes every event type for one key', () => {
    const keys = keysOf(decode('\x1b[119u\x1b[119;1:2u\x1b[119;1:2u\x1b[119;1:3u'));
    expect(keys.map((k) => k.action)).toEqual(['press', 'repeat', 'repeat', 'release']);
    expect(keys.every((k) => k.key === 'w' && k.source === 'kitty')).toBe(true);
  });

  it('decodes all flag combinations of the same key press', () => {
    // Shift+a under flags 1, 1|2, 1|2|4, 1|2|4|8, 1|2|4|8|16.
    const variants = ['\x1b[97;2u', '\x1b[97;2:1u', '\x1b[97:65;2u', '\x1b[97:65;2:1u', '\x1b[97:65;2:1;65u'];
    for (const v of variants) {
      const [k] = keysOf(decode(v));
      expect(k).toMatchObject({ key: 'a', mods: Mod.Shift, action: 'press' });
    }
    expect(keysOf(decode(variants[4]!))[0]).toMatchObject({ shifted: 'A', text: 'A' });
  });

  it('reports shifted and base-layout keys together', () => {
    // Shift+a on a layout where that physical key is 'q' in US-QWERTY.
    expect(keysOf(decode('\x1b[97:65:113;2u'))[0]).toMatchObject({ key: 'a', shifted: 'A', code: 'q' });
  });

  it('keeps lock bits in mods', () => {
    expect(keysOf(decode('\x1b[97;193u'))[0]!.mods).toBe(Mod.CapsLock | Mod.NumLock);
  });

  it('reads Ctrl+C as key c with Ctrl, in every encoding', () => {
    for (const bytes of ['\x1b[99;5u', '\x03', '\x1b[67;46;3;1;8;1_', '\x1b[27;5;99~']) expect(keysOf(decode(bytes))[0]).toMatchObject({ key: 'c', mods: Mod.Ctrl });
  });

  it('treats an unknown functional key number as an unknown reply, not a key', () => {
    const events = decode('\x1b[57999u');
    expect(events).toMatchObject([{ type: 'reply', kind: 'unknown', raw: '\x1b[57999u' }]);
  });
});

describe('win32-input-mode', () => {
  it('turns repeated key-downs into repeats and key-up into a release', () => {
    const d = createStdinDecoder();
    const keys = keysOf(decodeAll(['\x1b[87;17;119;1;0;1_', '\x1b[87;17;119;1;0;1_', '\x1b[87;17;119;0;0;1_'], d));
    expect(keys.map((k) => [k.action, k.key, k.code, k.text])).toEqual([
      ['press', 'w', 'w', 'w'],
      ['repeat', 'w', 'w', 'w'],
      ['release', 'w', 'w', undefined],
    ]);
  });

  it('expands a repeat count into a press and repeats', () => {
    expect(keysOf(decode('\x1b[40;80;0;1;256;3_')).map((k) => [k.key, k.action])).toEqual([
      ['down', 'press'],
      ['down', 'repeat'],
      ['down', 'repeat'],
    ]);
  });

  it('accepts omitted fields as their defaults', () => {
    expect(keysOf(decode('\x1b[65;30;97;1_'))[0]).toMatchObject({ key: 'a', action: 'press' });
    expect(decode('\x1b[;;;1;;_')).toEqual([]); // a key-down with nothing in it
  });

  it('ignores the key-up halves of text-only records', () => {
    expect(decode('\x1b[231;0;233;1;0;1_\x1b[231;0;233;0;0;1_')).toMatchObject([{ type: 'key', key: 'unidentified', text: 'é' }]);
  });

  it('starts fresh after reset()', () => {
    const d = createStdinDecoder();
    d.feed('\x1b[65;30;97;1;0;1_', 0);
    d.reset();
    expect(keysOf(d.feed('\x1b[65;30;97;1;0;1_', 1))[0]!.action).toBe('press');
  });
});

describe('mouse', () => {
  const mice = (events: readonly DecodedEvent[]): MouseInputEvent[] => events.filter((e): e is MouseInputEvent => e.type === 'mouse');

  it('reports deltas since the previous report (zero on the first)', () => {
    const m = mice(decode('\x1b[<35;10;5M\x1b[<35;13;4M\x1b[<35;12;4M'));
    expect(m.map((e) => [e.dx, e.dy])).toEqual([
      [0, 0],
      [3, -1],
      [-1, 0],
    ]);
  });

  it('keeps deltas across feed calls', () => {
    const d = createStdinDecoder();
    d.feed('\x1b[<35;10;5M', 0);
    expect(mice(d.feed('\x1b[<35;20;5M', 16))[0]).toMatchObject({ x: 19, dx: 10 });
  });

  it('merges consecutive wheel reports in one chunk into notches', () => {
    const m = mice(decode('\x1b[<65;10;5M\x1b[<65;10;5M\x1b[<65;10;6M\x1b[<64;10;6M\x1b[<64;10;6M'));
    expect(m.map((e) => [e.wheel, e.notches])).toEqual([
      ['down', 3],
      ['up', 2],
    ]);
    expect(m[0]!.dy).toBe(1);
  });

  it('does not merge wheel reports across other events, modifiers or chunks', () => {
    expect(mice(decode('\x1b[<65;1;1M\x1b[<0;1;1M\x1b[<65;1;1M'))).toHaveLength(3);
    expect(mice(decode('\x1b[<65;1;1M\x1b[<81;1;1M'))).toHaveLength(2);
    const d = createStdinDecoder();
    expect(mice([...d.feed('\x1b[<65;1;1M', 0), ...d.feed('\x1b[<65;1;1M', 1)])).toHaveLength(2);
  });

  it('reads SGR-pixel (1016) coordinates once told the cell size', () => {
    const d = createStdinDecoder();
    d.setMousePixels({ width: 10, height: 20 });
    const [a, b] = mice(decodeAll(['\x1b[<0;101;41M', '\x1b[<32;131;45M'], d));
    expect(a).toMatchObject({ x: 10, y: 2, px: 100, py: 40, dx: 0, dpx: 0 });
    expect(b).toMatchObject({ x: 13, y: 2, px: 130, py: 44, dx: 3, dy: 0, dpx: 30, dpy: 4 });
    d.setMousePixels(undefined);
    const [c] = mice(d.feed('\x1b[<0;5;5M', 1));
    expect(c).toMatchObject({ x: 4, y: 4, dx: 0 });
    expect(c!.px).toBeUndefined();
  });

  it('names the X10 release after the button that was pressed', () => {
    const m = mice(decode('\x1b[M"!!\x1b[M#!!'));
    expect(m.map((e) => [e.action, e.button])).toEqual([
      ['down', 'right'],
      ['up', 'right'],
    ]);
  });

  it('ignores wheel "releases" and malformed reports', () => {
    expect(mice(decode('\x1b[<64;1;1m'))).toEqual([]);
    expect(decode('\x1b[<0;1M')).toMatchObject([{ type: 'reply', kind: 'unknown' }]);
  });
});

describe('bracketed paste', () => {
  const pastes = (events: readonly DecodedEvent[]): PasteEvent[] => events.filter((e): e is PasteEvent => e.type === 'paste');

  it('delivers the content as one event, controls and escapes included', () => {
    const events = decode('\x1b[200~line 1\r\nline\x1b[A 2\x1b[201~x');
    expect(pastes(events)).toMatchObject([{ text: 'line 1\r\nline\x1b[A 2', truncated: false }]);
    expect(keyNames(events)).toEqual(['x']);
  });

  it('treats a nested start marker as text', () => {
    expect(pastes(decode('\x1b[200~a\x1b[200~b\x1b[201~'))[0]!.text).toBe('a\x1b[200~b');
  });

  it('handles an empty paste', () => {
    expect(pastes(decode('\x1b[200~\x1b[201~'))).toMatchObject([{ text: '', truncated: false }]);
  });

  it('survives the end marker split at every offset', () => {
    const bytes = encoder.encode('\x1b[200~héllo\x1b[201~');
    for (const chunks of splits(bytes)) expect(pastes(decodeAll(chunks)).map((p) => p.text)).toEqual(['héllo']);
  });

  it('collects a large paste across many chunks without losing bytes', () => {
    const d = createStdinDecoder();
    const piece = 'the quick brown 🦆 jumps\n';
    const out: DecodedEvent[] = [...d.feed('\x1b[200~', 0)];
    for (let i = 0; i < 1000; i++) out.push(...d.feed(piece, i));
    expect(d.pasting).toBe(true);
    out.push(...d.feed('\x1b[201~', 1000));
    expect(pastes(out)).toHaveLength(1);
    expect(pastes(out)[0]!.text).toBe(piece.repeat(1000));
    expect(d.pasting).toBe(false);
  });

  it('caps the paste at maxPasteBytes, cut at a code point boundary, and flags it', () => {
    const d = createStdinDecoder({ maxPasteBytes: 6 });
    const [p] = pastes(decodeAll(['\x1b[200~abcd', 'é日本\x1b[201~z'], d));
    expect(p).toMatchObject({ text: 'abcdé', truncated: true });
    const d2 = createStdinDecoder({ maxPasteBytes: 5 });
    expect(pastes(decodeAll(['\x1b[200~abcdé\x1b[201~'], d2))[0]).toMatchObject({ text: 'abcd', truncated: true });
  });

  it('keeps decoding normally after a capped paste', () => {
    const d = createStdinDecoder({ maxPasteBytes: 2 });
    expect(keyNames(decodeAll(['\x1b[200~' + 'x'.repeat(100) + '\x1b[201~q'], d))).toEqual(['q']);
  });

  it('ends a paste whose end marker never comes, after PASTE_IDLE_MS of silence', () => {
    const d = createStdinDecoder();
    d.feed('\x1b[200~stuck', 0);
    expect(d.deadline).toBe(PASTE_IDLE_MS);
    expect(d.flush(PASTE_IDLE_MS - 1)).toEqual([]);
    expect(pastes(d.flush(PASTE_IDLE_MS))).toMatchObject([{ text: 'stuck' }]);
    expect(keyNames(d.feed('a', PASTE_IDLE_MS + 1))).toEqual(['a']);
  });

  it('ignores a stray end marker', () => {
    expect(decode('\x1b[201~a').map((e) => e.type)).toEqual(['key']);
  });
});

describe('the ESC timeout', () => {
  it('reports a lone ESC as Escape once the deadline passes', () => {
    const d = createStdinDecoder();
    expect(d.feed('\x1b', 100)).toEqual([]);
    expect(d.deadline).toBe(100 + DECODER_DEFAULTS.escTimeoutMs);
    expect(d.flush(100 + DECODER_DEFAULTS.escTimeoutMs - 1)).toEqual([]);
    expect(keysOf(d.flush(100 + DECODER_DEFAULTS.escTimeoutMs))).toMatchObject([{ key: 'escape', mods: 0, time: 130 }]);
    expect(d.deadline).toBeUndefined();
  });

  it('completes a sequence whose bytes arrive before the deadline', () => {
    const d = createStdinDecoder();
    d.feed('\x1b', 0);
    d.feed('[', 10);
    expect(keysOf(d.feed('A', 20))).toMatchObject([{ key: 'up' }]);
  });

  it('measures the timeout from the last byte received', () => {
    const d = createStdinDecoder();
    d.feed('\x1b', 0);
    d.feed('[1;', 20);
    expect(d.deadline).toBe(20 + DECODER_DEFAULTS.escTimeoutMs);
  });

  it('resolves a stale prefix before new bytes, even when the host timer never fired', () => {
    const d = createStdinDecoder();
    d.feed('\x1b', 0);
    const events = d.feed('[A', 500);
    expect(keysOf(events).map((k) => [k.key, k.mods])).toEqual([
      ['escape', 0],
      ['[', 0],
      ['a', Mod.Shift],
    ]);
  });

  it('is configurable (longer over SSH)', () => {
    const d = createStdinDecoder({ escTimeoutMs: 100 });
    d.feed('\x1b', 0);
    expect(d.deadline).toBe(100);
    expect(d.flush(50)).toEqual([]);
    expect(keysOf(d.feed('[B', 60))).toMatchObject([{ key: 'down' }]);
  });

  it('resolves typed prefixes as Alt keys at the deadline', () => {
    const cases: [string, string, number][] = [
      ['\x1b[', '[', Mod.Alt],
      ['\x1bO', 'o', Mod.Alt | Mod.Shift],
      ['\x1b]', ']', Mod.Alt],
      ['\x1bP', 'p', Mod.Alt | Mod.Shift],
      ['\x1b_', '_', Mod.Alt],
      ['\x1b\x1b', 'escape', Mod.Alt],
    ];
    for (const [bytes, key, mods] of cases) expect(keysOf(decode(bytes)).map((k) => [k.key, k.mods]), JSON.stringify(bytes)).toEqual([[key, mods]]);
  });

  it('types Alt+] and the following text when an OSC-looking prefix is not a reply', () => {
    expect(keysOf(decode('\x1b]x')).map((k) => [k.key, k.mods])).toEqual([
      [']', Mod.Alt],
      ['x', 0],
    ]);
    expect(keysOf(decode('\x1bPq')).map((k) => [k.key, k.mods])).toEqual([
      ['p', Mod.Alt | Mod.Shift],
      ['q', 0],
    ]);
  });

  it('drops an incomplete CSI with parameters rather than typing its digits', () => {
    const d = createStdinDecoder();
    d.feed('\x1b[1;5', 0);
    expect(d.flush(1000)).toMatchObject([{ type: 'reply', kind: 'unknown', raw: '\x1b[1;5' }]);
  });

  it('settles every pending prefix with flush, so tests can drive time', () => {
    const d = createStdinDecoder();
    d.feed('a\x1b', 0);
    expect(d.deadline).toBeDefined();
    d.flush(1000);
    expect(d.deadline).toBeUndefined();
  });
});

describe('terminal replies', () => {
  it('never turns a reply into keys', () => {
    for (const family of ['REPLIES'] as const) {
      for (const f of ALL_FIXTURES[family]!) expect(keysOf(decode(f.bytes)), f.name).toEqual([]);
    }
  });

  it('reads CPR-shaped F3 as a key unless a CPR is expected', () => {
    expect(keysOf(decode('\x1b[1;5R'))).toMatchObject([{ key: 'f3', mods: Mod.Ctrl }]);
    const d = createStdinDecoder();
    d.feed('', 0);
    d.expect('cpr');
    expect(d.feed('\x1b[1;5R', 10)).toMatchObject([{ type: 'reply', kind: 'cpr', row: 0, col: 4 }]);
    // One expectation, one reply: the next one is a key again.
    expect(keysOf(d.feed('\x1b[1;5R', 20))).toMatchObject([{ key: 'f3', mods: Mod.Ctrl }]);
  });

  it('stops expecting a CPR once the late-reply window closes', () => {
    const d = createStdinDecoder({ lateReplyWindowMs: 3000 });
    d.feed('', 0);
    d.expect('cpr');
    d.feed('', 1);
    expect(keysOf(d.feed('\x1b[1;2R', 5000))).toMatchObject([{ key: 'f3', mods: Mod.Shift }]);
  });

  it('reads plain F3 (no parameters) as a key', () => {
    expect(keysOf(decode('\x1b[R'))).toMatchObject([{ key: 'f3', mods: 0 }]);
  });

  it('accepts a complete reply at any time, even long after the window', () => {
    const d = createStdinDecoder();
    expect(d.feed('\x1b]11;rgb:0000/0000/0000\x07', 1_000_000)).toMatchObject([{ type: 'reply', kind: 'osc', code: 11 }]);
  });

  it('waits REPLY_PATIENCE_MS for a started reply split by a slow link', () => {
    const d = createStdinDecoder();
    expect(d.feed('\x1b]11;rgb:1', 0)).toEqual([]);
    expect(d.deadline).toBe(REPLY_PATIENCE_MS);
    expect(d.feed('111/2222/3333\x1b\\', 400)).toMatchObject([{ type: 'reply', kind: 'osc', code: 11, data: 'rgb:1111/2222/3333' }]);
  });

  it('drops a started reply that never finishes instead of typing it', () => {
    const d = createStdinDecoder();
    d.feed('\x1bP>|ghost', 0);
    expect(d.flush(REPLY_PATIENCE_MS)).toMatchObject([{ type: 'reply', kind: 'unknown' }]);
  });

  it('is patient with any partial sequence during the reply window', () => {
    const d = createStdinDecoder();
    d.feed('', 0);
    d.expect('da1');
    expect(d.feed('\x1b[?6', 5)).toEqual([]);
    expect(d.deadline).toBe(5 + REPLY_PATIENCE_MS);
    expect(d.feed('2;22c', 300)).toMatchObject([{ type: 'reply', kind: 'da1', attrs: [62, 22] }]);
  });

  it('swallows an unfinished OSC-looking prefix during the reply window', () => {
    const d = createStdinDecoder();
    d.feed('', 0);
    d.expect('osc');
    d.feed('\x1b]1', 10);
    expect(d.flush(10 + REPLY_PATIENCE_MS)).toMatchObject([{ type: 'reply', kind: 'unknown' }]);
  });

  it('keeps the Escape key fast during the reply window', () => {
    const d = createStdinDecoder();
    d.feed('', 0);
    d.expect('da1');
    d.feed('\x1b', 10);
    expect(d.deadline).toBe(10 + DECODER_DEFAULTS.escTimeoutMs);
  });

  it('drops a reply cut short by another sequence, then decodes that sequence', () => {
    const events = decode('\x1b]11;rgb:00\x1b[A');
    expect(events).toMatchObject([{ type: 'reply', kind: 'unknown' }, { type: 'key', key: 'up' }]);
  });

  it('reports unknown sequences as unknown replies', () => {
    for (const bytes of ['\x1b[?5x', '\x1b[>5t', '\x1b[=1c', '\x1b[1;2$y', '\x1b[99~', '\x1b[[Z', '\x1b[3;4M', '\x1b]abc;\x07x']) {
      const events = decode(bytes);
      expect(events.some((e) => e.type === 'reply' && e.kind === 'unknown'), JSON.stringify(bytes)).toBe(bytes !== '\x1b]abc;\x07x');
    }
  });

  it('decodes DCS replies with lower-case hex and several XTGETTCAP entries', () => {
    expect(decode('\x1bP1+r544e=787465726d2d6b69747479;636f6c6f7273=323536\x1b\\')).toMatchObject([
      { type: 'reply', kind: 'xtgettcap', ok: true, entries: { TN: 'xterm-kitty', colors: '256' } },
    ]);
  });

  it('resynchronises after an over-long CSI', () => {
    const junk = '\x1b[' + '1;'.repeat(MAX_CSI_BYTES);
    const events = decode(junk + '\x1b[B');
    expect(events[0]).toMatchObject({ type: 'reply', kind: 'unknown' });
    expect(keyNames(events)).toContain('down');
  });

  it('resynchronises when a control byte interrupts a CSI', () => {
    const events = decode('\x1b[1;\rx');
    expect(events.map((e) => e.type)).toEqual(['reply', 'key', 'key']);
    expect(keyNames(events)).toEqual(['enter', 'x']);
  });
});

describe('reset()', () => {
  it('drops a partial sequence and a paste in progress', () => {
    const d = createStdinDecoder();
    d.feed('\x1b[200~half', 0);
    d.reset();
    expect(d.pasting).toBe(false);
    expect(d.deadline).toBeUndefined();
    expect(keyNames(d.feed('ok', 1))).toEqual(['o', 'k']);
    d.feed('\x1b[1', 2);
    d.reset();
    expect(keyNames(d.feed('A', 3))).toEqual(['a']);
  });
});

describe('robustness', () => {
  it('never throws and always terminates on random bytes', () => {
    // A small deterministic xorshift so failures reproduce.
    let s = 0x9e3779b9;
    const next = (): number => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return s >>> 0;
    };
    const alphabet = [0x1b, 0x5b, 0x4f, 0x5d, 0x50, 0x3b, 0x3a, 0x3c, 0x3f, 0x24, 0x7e, 0x07, 0x5c, 0x31, 0x32, 0x4d, 0x6d, 0x75, 0x5f, 0x61, 0xc3, 0xa9, 0xf0, 0x9f];
    const d = createStdinDecoder();
    let t = 0;
    for (let round = 0; round < 300; round++) {
      const len = 1 + (next() % 40);
      const bytes = Uint8Array.from({ length: len }, () => (next() % 4 === 0 ? next() % 256 : alphabet[next() % alphabet.length]!));
      t += next() % 50;
      expect(() => d.feed(bytes, t)).not.toThrow();
      if (d.deadline !== undefined && next() % 3 === 0) d.flush(d.deadline);
    }
    d.flush(t + 60_000);
    d.flush(t + 120_000);
    expect(d.deadline).toBeUndefined();
  });
});

describe('garbage never wedges the decoder (review: win32 RangeError)', () => {
  it('ignores a win32 UnicodeChar outside a WCHAR instead of throwing', () => {
    const d = createStdinDecoder();
    // 1114112 = 0x110000: `String.fromCodePoint` throws on it.
    expect(() => d.feed('\x1b[65;30;1114112;1;0;1_', 0)).not.toThrow();
    // The fuzzer's first crash, verbatim.
    expect(() => d.feed('\x1b[9:997;200;4294967296:3;2:999;57454;57454:997:999:3_', 1)).not.toThrow();
    // And the stream goes on: the player can still quit.
    expect(keysOf(d.feed('q', 2))).toMatchObject([{ key: 'q' }]);
    expect(keysOf(d.feed('\x1b[99;5u', 3))).toMatchObject([{ key: 'c', mods: Mod.Ctrl }]);
  });

  it('keeps the key of an out-of-range record but types no text', () => {
    expect(keysOf(decode('\x1b[65;30;1114112;1;0;1_'))).toMatchObject([{ key: 'a', action: 'press' }]);
    expect(keysOf(decode('\x1b[65;30;1114112;1;0;1_'))[0]?.text).toBeUndefined();
    // Text-only (VK 0) with an impossible character: nothing to type.
    expect(keysOf(decode('\x1b[0;0;70000;1;0;1_'))).toEqual([]);
  });

  it('survives a random fuzz of CSI parameters and finals (no throw, and the next key decodes)', () => {
    // Deterministic LCG: a fixed corpus, so a failure reproduces.
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % n;
    };
    const pieces = ['0', '1', '9', '57454', '65535', '65536', '1114111', '1114112', '2147483647', '4294967296', '99999999999', ':', ';', '?', '<', '>', '='];
    const finals = '_u~ABCDHMmIORntc$^@yq';
    const d = createStdinDecoder();
    for (let n = 0; n < 5000; n++) {
      let seq = '\x1b[';
      const len = 1 + rnd(12);
      for (let k = 0; k < len; k++) seq += pieces[rnd(pieces.length)];
      seq += finals[rnd(finals.length)];
      expect(() => d.feed(seq, n), JSON.stringify(seq)).not.toThrow();
    }
    d.flush(1e9);
    expect(keysOf(d.feed('x', 1e9 + 1))).toMatchObject([{ key: 'x' }]);
  });

  it('decodes win32 records only while 9001 is on, once told', () => {
    const d = createStdinDecoder();
    d.setKeyboardModes({ kitty: false, win32: false });
    expect(decodeAll(['\x1b[65;30;97;1;0;1_'], d)).toMatchObject([{ type: 'reply', kind: 'unknown' }]);
    d.setKeyboardModes({ kitty: false, win32: true });
    expect(keysOf(decodeAll(['\x1b[65;30;97;1;0;1_'], d))).toMatchObject([{ key: 'a' }]);
  });
});

describe('ESC ESC: a real Escape in the same read as a terminal-generated sequence (review)', () => {
  const summary = (events: readonly DecodedEvent[]): unknown[] =>
    events.map((e) => (e.type === 'key' ? ['key', e.key, e.mods] : e.type === 'reply' ? ['reply', e.kind] : [e.type]));

  it('keeps the Escape before a reply, mouse report, focus change or paste', () => {
    expect(summary(decode('\x1b\x1b[0n'))).toEqual([['key', 'escape', 0], ['reply', 'dsr']]);
    expect(summary(decode('\x1b\x1b[<0;5;5M'))).toEqual([['key', 'escape', 0], ['mouse']]);
    expect(summary(decode('\x1b\x1b[I'))).toEqual([['key', 'escape', 0], ['focus']]);
    expect(summary(decode('\x1b\x1b[200~hi\x1b[201~'))).toEqual([['key', 'escape', 0], ['paste']]);
  });

  it('never types a string reply (OSC, DCS, APC) after an Escape as keys', () => {
    expect(summary(decode('\x1b\x1b]11;rgb:0000/0000/0000\x1b\\'))).toEqual([['key', 'escape', 0], ['reply', 'osc']]);
    const dcs = decode('\x1b\x1bP>|ghostty 1.4.0\x1b\\');
    expect(summary(dcs)[0]).toEqual(['key', 'escape', 0]);
    expect(keysOf(dcs)).toHaveLength(1);
    expect(keysOf(decode('\x1b\x1b_Gi=31;OK\x1b\\'))).toHaveLength(1);
  });

  it('still reads rxvt Alt+<key> (ESC ESC [ A is Alt+Up)', () => {
    expect(summary(decode('\x1b\x1b[A'))).toEqual([['key', 'up', Mod.Alt]]);
    expect(summary(decode('\x1b\x1bOP'))).toEqual([['key', 'f1', Mod.Alt]]);
    expect(summary(decode('\x1b\x1bx'))).toEqual([['key', 'escape', Mod.Alt], ['key', 'x', 0]]);
  });

  it('decodes the same whichever byte the chunk splits at', () => {
    const whole = timeless(decode('\x1b\x1b[0n'));
    for (const parts of splits(encoder.encode('\x1b\x1b[0n'))) expect(timeless(decodeAll(parts))).toEqual(whole);
  });
});

describe('a bare ESC under kitty flag 1 is never a key (review)', () => {
  it('waits out a sequence split after its ESC instead of typing Escape plus the tail', () => {
    const d = createStdinDecoder();
    d.setKeyboardModes({ kitty: true, win32: false });
    expect(d.feed('\x1b', 0)).toEqual([]);
    // Past the 30 ms lone-ESC timeout, the deadline has not come yet: the rest may still arrive.
    expect(d.deadline).toBe(REPLY_PATIENCE_MS);
    expect(d.flush(40)).toEqual([]);
    // The release of 'a', split after its ESC by 40 ms, arrives whole.
    expect(keysOf(d.feed('[97;1:3u', 40))).toMatchObject([{ key: 'a', action: 'release' }]);
  });

  it('drops a prefix that never completes as unknown, never as Escape', () => {
    const d = createStdinDecoder();
    d.setKeyboardModes({ kitty: true, win32: false });
    d.feed('\x1b', 0);
    const out = d.flush(REPLY_PATIENCE_MS);
    expect(keysOf(out)).toEqual([]);
    expect(out).toMatchObject([{ type: 'reply', kind: 'unknown', raw: '\x1b' }]);
    d.feed('\x1b[97;1', 2000);
    expect(keysOf(d.flush(2000 + REPLY_PATIENCE_MS))).toEqual([]);
  });

  it('still decodes Escape (CSI 27 u) and complete keys at once', () => {
    const d = createStdinDecoder();
    d.setKeyboardModes({ kitty: true, win32: false });
    expect(keysOf(d.feed('\x1b[27u', 0))).toMatchObject([{ key: 'escape', mods: 0 }]);
    expect(d.deadline).toBeUndefined();
  });

  it('goes back to the lone-ESC timeout when the flags are popped', () => {
    const d = createStdinDecoder();
    d.setKeyboardModes({ kitty: true, win32: false });
    d.setKeyboardModes({ kitty: false, win32: false });
    d.feed('\x1b', 0);
    expect(keysOf(d.flush(DECODER_DEFAULTS.escTimeoutMs))).toMatchObject([{ key: 'escape' }]);
  });

  it('still ends an idle paste', () => {
    const d = createStdinDecoder();
    d.setKeyboardModes({ kitty: true, win32: false });
    d.feed('\x1b[200~abc', 0);
    expect(d.flush(PASTE_IDLE_MS)).toMatchObject([{ type: 'paste', text: 'abc' }]);
  });
});
