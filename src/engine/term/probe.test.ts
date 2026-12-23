import { describe, expect, it } from 'vitest';
import { KITTY_FLAGS_GAME, Seq, type TermReply } from '../contracts/index.js';
import {
  CELL_SIZE_QUERY,
  DA2_QUERY,
  KITTY_GRAPHICS_QUERY,
  NO_FACTS,
  PALETTE_QUERY,
  PROBED_MODES,
  ReplyCollector,
  WIDTH_SENTINELS,
  XTVERSION_QUERY,
  completeWidths,
  decrqm,
  identifyBatch,
  kittyConfirmBatch,
  luminance,
  mergeFacts,
  modeSupport,
  paletteBatch,
  parseColorSpec,
  widthProbeBytes,
  xtgettcap,
  type CollectorSpec,
  type IdentifyPlan,
  type QueryBatch,
} from './probe.js';
import { FakeDecoder, FakeTerminal, PERSONAS, settle, tokenize, type TerminalPersona } from './testkit.js';

const FULL: IdentifyPlan = { minimal: false, modes: true, dcs: false, apc: false, win32: false };
const IDENTIFY: CollectorSpec = { label: 'identify', kitty: 'kittyFlags' };

/** Writes `batch` to a scripted terminal and returns the bytes it answered with. */
async function answer(persona: TerminalPersona, batch: QueryBatch, prefix = ''): Promise<string> {
  const terminal = new FakeTerminal(persona);
  let replies = '';
  terminal.connect((bytes) => {
    replies += bytes;
  });
  terminal.receive(prefix + batch.bytes);
  await settle();
  return replies;
}

/** Replays `replies` through a decoder into a collector, optionally in small chunks. */
function collect(replies: string, spec: CollectorSpec = IDENTIFY, chunk = Infinity): ReplyCollector {
  const decoder = new FakeDecoder();
  for (let i = 0; i < (spec.widths?.length ?? 0); i++) decoder.expect('cpr');
  const collector = new ReplyCollector(spec, 0);
  const bytes = new TextEncoder().encode(replies);
  const size = Number.isFinite(chunk) ? chunk : bytes.length;
  let t = 0;
  for (let i = 0; i < bytes.length; i += size) {
    for (const event of decoder.feed(bytes.subarray(i, i + size), (t += 1))) {
      if (event.type === 'reply') collector.accept(event);
    }
  }
  return collector;
}

describe('identifyBatch', () => {
  it('ends with DA2 then DA1 (the sentinel) and asks every probed mode', () => {
    const batch = identifyBatch(FULL);
    expect(batch.bytes.endsWith(DA2_QUERY + Seq.da1)).toBe(true);
    expect(batch.bytes.startsWith(Seq.kittyQuery)).toBe(true);
    for (const mode of PROBED_MODES) expect(batch.bytes).toContain(decrqm(mode));
    expect(batch.bytes).toContain(XTVERSION_QUERY);
    expect(batch.bytes).toContain(PALETTE_QUERY);
    expect(batch.bytes).toContain(CELL_SIZE_QUERY);
    expect(batch.expects.at(-1)).toBe('da1');
  });

  it('sends no DCS or APC unless the plan allows it', () => {
    const plain = identifyBatch(FULL).bytes;
    // XTVERSION's reply is DCS but the query is CSI; no query starts a DCS or APC string.
    expect(plain).not.toContain('\x1bP');
    expect(plain).not.toContain('\x1b_');
    expect(identifyBatch({ ...FULL, dcs: true }).bytes).toContain(xtgettcap('RGB'));
    expect(identifyBatch({ ...FULL, apc: true }).bytes).toContain(KITTY_GRAPHICS_QUERY);
  });

  it('asks about win32-input-mode only on Windows', () => {
    expect(identifyBatch(FULL).bytes).not.toContain(decrqm(9001));
    expect(identifyBatch({ ...FULL, win32: true }).bytes).toContain(decrqm(9001));
  });

  it('asks about no mode where the query itself is printed', () => {
    const batch = identifyBatch({ ...FULL, modes: false, win32: true });
    expect(batch.bytes).not.toContain('$p');
    expect(batch.expects).not.toContain('decrpm');
    expect(batch.bytes).toContain(PALETTE_QUERY);
  });

  it('sends only DA1 to the Linux console', () => {
    expect(identifyBatch({ ...FULL, minimal: true })).toEqual({ bytes: Seq.da1, expects: ['da1'] });
  });

  it('hex-encodes XTGETTCAP names', () => {
    expect(xtgettcap('RGB')).toBe('\x1bP+q524742\x1b\\');
  });
});

describe('kittyConfirmBatch', () => {
  it('pushes, queries and pops in one write, then DA1', () => {
    expect(kittyConfirmBatch().bytes).toBe(`\x1b[>${KITTY_FLAGS_GAME}u\x1b[?u\x1b[<u\x1b[c`);
  });

  it('leaves the main screen stack as it was', async () => {
    const terminal = new FakeTerminal(PERSONAS.kitty);
    terminal.connect(() => {});
    terminal.receive(kittyConfirmBatch().bytes);
    expect(terminal.kittyStacks.main).toEqual([]);
  });
});

describe('widthProbeBytes', () => {
  it('draws every sentinel concealed inside a sync block and asks for the cursor after each', () => {
    const bytes = widthProbeBytes();
    expect(bytes.startsWith(Seq.syncBegin)).toBe(true);
    expect(bytes.endsWith(Seq.syncEnd)).toBe(true);
    expect(bytes.split('\x1b[6n')).toHaveLength(WIDTH_SENTINELS.length + 1);
    expect(bytes).toContain('\x1b[8m');
    expect(bytes).not.toContain(Seq.da1);
  });
});

describe('ReplyCollector with recorded replies', () => {
  it('Ghostty: identity, kitty, modes, palette, cell size', async () => {
    const c = collect(await answer(PERSONAS.ghostty, identifyBatch(FULL)));
    expect(c.done).toBe(true);
    expect(c.partial).toMatchObject({
      xtversion: 'ghostty 1.4.0',
      da1: [62, 22, 52],
      da2: [1, 10, 0],
      kittyFlags: 0,
      fg: 0xdcdcdc,
      bg: 0x1e1e2e,
      cellPx: { width: 8, height: 17 },
      textPx: { width: 960, height: 680 },
    });
    expect(c.partial.modes).toMatchObject({ '1006': 2, '2026': 2, '2027': 1, '2048': 2 });
  });

  it('kitty: the XTGETTCAP RGB answer and the graphics query', async () => {
    const c = collect(await answer(PERSONAS.kitty, identifyBatch({ ...FULL, dcs: true, apc: true })));
    expect(c.partial).toMatchObject({ rgb: true, kittyGraphics: true, xtversion: 'kitty(0.51.1)' });
  });

  it('Terminal.app: DA1 only, nothing else answered', async () => {
    const c = collect(await answer(PERSONAS.appleTerminal, identifyBatch(FULL)));
    expect(c.done).toBe(true);
    expect(c.partial.da1).toEqual([1, 2]);
    expect(c.partial.kittyFlags).toBeUndefined();
    expect(c.partial.xtversion).toBeUndefined();
    expect(c.partial.modes).toBeUndefined();
  });

  it('Terminal.app prints DCS and DECRQM queries, which is why the plan never sends them there', async () => {
    const terminal = new FakeTerminal(PERSONAS.appleTerminal);
    terminal.connect(() => {});
    terminal.receive(identifyBatch({ ...FULL, dcs: true }).bytes);
    expect(terminal.garbage).toEqual([...PROBED_MODES.map(() => 'p'), '+q524742']);
    const clean = new FakeTerminal(PERSONAS.appleTerminal);
    clean.connect(() => {});
    clean.receive(identifyBatch({ ...FULL, modes: false }).bytes);
    expect(clean.garbage).toEqual([]);
  });

  it('Alacritty: DA1 ?6 and DA2, no XTVERSION', async () => {
    const c = collect(await answer(PERSONAS.alacritty, identifyBatch(FULL)));
    expect(c.partial).toMatchObject({ da1: [6], da2: [0, 1700, 1], kittyFlags: 0 });
    expect(c.partial.xtversion).toBeUndefined();
  });

  it('WezTerm without kitty keyboard: no kitty reply, 2027 permanently set', async () => {
    const c = collect(await answer(PERSONAS.wezterm, identifyBatch(FULL)));
    expect(c.partial.kittyFlags).toBeUndefined();
    expect(c.partial.modes?.['2027']).toBe(3);
  });

  it('Konsole: no DECRQM answers at all', async () => {
    const c = collect(await answer(PERSONAS.konsole, identifyBatch(FULL)));
    expect(c.partial.modes).toBeUndefined();
    expect(c.partial.xtversion).toBe('Konsole 26.12.0');
  });

  it('VTE: 2026 permanently reset', async () => {
    const c = collect(await answer(PERSONAS.vte, identifyBatch(FULL)));
    expect(c.partial.modes?.['2026']).toBe(4);
  });

  it('Windows Terminal: win32-input-mode answered', async () => {
    const c = collect(await answer(PERSONAS.windowsTerminal, identifyBatch({ ...FULL, win32: true })));
    expect(c.partial.modes?.['9001']).toBe(2);
    expect(c.partial.da1).toEqual([61, 4, 6, 7, 14, 21, 22, 23, 24, 28, 32, 42, 52]);
  });

  it('the Linux console answers the DA1-only probe', async () => {
    const c = collect(await answer(PERSONAS.linuxConsole, identifyBatch({ ...FULL, minimal: true })));
    expect(c.done).toBe(true);
    expect(c.partial.da1).toEqual([6]);
  });

  it('a silent terminal never completes the batch', async () => {
    expect(await answer(PERSONAS.silent, identifyBatch(FULL))).toBe('');
  });

  it('reassembles replies split into 1-byte chunks', async () => {
    const replies = await answer(PERSONAS.foot, identifyBatch(FULL));
    const whole = collect(replies);
    const split = collect(replies, IDENTIFY, 1);
    expect(split.partial).toEqual(whole.partial);
    expect(split.done).toBe(true);
  });

  it('zellij: the read-back shows only flag 1 is honoured', async () => {
    const replies = await answer(PERSONAS.zellij, kittyConfirmBatch());
    const c = collect(replies, { label: 'kitty', kitty: 'kittyHonoured' });
    expect(c.partial.kittyHonoured).toBe(1);
  });

  it('measures glyph widths from cursor position reports', async () => {
    const spec: CollectorSpec = { label: 'enter', kitty: 'kittyHonoured', widths: WIDTH_SENTINELS.map((s) => s.key) };
    const batch: QueryBatch = { bytes: widthProbeBytes() + Seq.da1, expects: [] };
    const good = collect(await answer(PERSONAS.ghostty, batch), spec);
    expect(completeWidths(good.partial.widths)).toEqual({ ambiguous: 1, emoji: 2, vs16: 2, zwj: 2 });
    const old = collect(await answer(PERSONAS.vte, batch), spec);
    expect(completeWidths(old.partial.widths)).toEqual({ ambiguous: 1, emoji: 2, vs16: 1, zwj: 4 });
  });

  it('leaves DSR fences to the presenter', () => {
    const c = new ReplyCollector(IDENTIFY, 0);
    expect(c.accept({ type: 'reply', kind: 'dsr', status: 0, time: 1 })).toBe(false);
  });

  it('accepts nothing after its DA1', () => {
    const c = new ReplyCollector(IDENTIFY, 10);
    c.accept({ type: 'reply', kind: 'da1', attrs: [62], time: 14 });
    expect(c.done).toBe(true);
    expect(c.durationMs).toBe(4);
    expect(c.accept({ type: 'reply', kind: 'kittyKeyboard', flags: 1, time: 15 })).toBe(false);
  });

  it('ignores malformed sizes and colours', () => {
    const c = new ReplyCollector(IDENTIFY, 0);
    const replies: TermReply[] = [
      { type: 'reply', kind: 'window', op: 6, params: [0, 9], time: 1 },
      { type: 'reply', kind: 'window', op: 4, params: [10], time: 1 },
      { type: 'reply', kind: 'osc', code: 11, data: 'not-a-colour', time: 1 },
      { type: 'reply', kind: 'kittyGraphics', payload: 'i=7;OK', time: 1 },
    ];
    for (const r of replies) expect(c.accept(r)).toBe(true);
    expect(c.partial).toEqual({});
  });

  it('records a failed kitty graphics query and a negative XTGETTCAP', () => {
    const c = new ReplyCollector(IDENTIFY, 0);
    c.accept({ type: 'reply', kind: 'kittyGraphics', payload: 'i=31;ENOTSUPPORTED:x', time: 1 });
    c.accept({ type: 'reply', kind: 'xtgettcap', ok: false, entries: {}, time: 1 });
    expect(c.partial).toEqual({ kittyGraphics: false, rgb: false });
  });
});

describe('palette', () => {
  it('parses every X11 colour spec terminals send', () => {
    expect(parseColorSpec('rgb:ffff/0000/8080')).toBe(0xff0080);
    expect(parseColorSpec('rgb:f/0/8')).toBe(0xff0088);
    expect(parseColorSpec('rgba:ffff/ffff/ffff/ffff')).toBe(0xffffff);
    expect(parseColorSpec('#1e1e2e')).toBe(0x1e1e2e);
    expect(parseColorSpec('#fff')).toBe(0xffffff);
    expect(parseColorSpec('#ffff0000ffff')).toBe(0xff00ff);
    expect(parseColorSpec('#12345')).toBeUndefined();
    expect(parseColorSpec('blue')).toBeUndefined();
  });

  it('computes WCAG luminance', () => {
    expect(luminance(0x000000)).toBe(0);
    expect(luminance(0xffffff)).toBeCloseTo(1);
    expect(luminance(0x1e1e2e)).toBeLessThan(0.5);
  });

  it('re-reads the default colours with a DA1-terminated batch', () => {
    expect(paletteBatch().bytes).toBe(PALETTE_QUERY + Seq.da1);
  });
});

describe('facts', () => {
  it('merges batches without losing earlier answers', () => {
    const a = mergeFacts(NO_FACTS, { answered: true, kittyFlags: 0, modes: { '2026': 2 } });
    const b = mergeFacts(a, { kittyHonoured: 31, modes: { '1006': 2 }, widths: { ambiguous: 1, emoji: 2, vs16: 2, zwj: 2 } });
    expect(b).toMatchObject({ answered: true, kittyFlags: 0, kittyHonoured: 31, modes: { '2026': 2, '1006': 2 } });
    expect(b.widths).toEqual({ ambiguous: 1, emoji: 2, vs16: 2, zwj: 2 });
  });

  it('keeps widths only when every sentinel was measured', () => {
    expect(mergeFacts(NO_FACTS, { widths: { ambiguous: 1 } }).widths).toBeUndefined();
  });

  it('treats a missing DECRPM reply as unknown, never as no', () => {
    const facts = mergeFacts(NO_FACTS, { modes: { '2026': 2, '2048': 0, '2031': 4, '2027': 3 } });
    expect(modeSupport(facts, 2026)).toBe('yes');
    expect(modeSupport(facts, 2027)).toBe('yes');
    expect(modeSupport(facts, 2048)).toBe('no');
    expect(modeSupport(facts, 2031)).toBe('no');
    expect(modeSupport(facts, 1016)).toBe('unknown');
  });

  it('round-trips through JSON (the cache stores facts as they are)', async () => {
    const c = collect(await answer(PERSONAS.ghostty, identifyBatch(FULL)));
    const facts = mergeFacts(NO_FACTS, { ...c.partial, answered: true });
    expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
  });
});

describe('testkit tokenizer', () => {
  it('keeps an incomplete sequence for the next chunk', () => {
    expect(tokenize('ab\x1b[?2').rest).toBe('\x1b[?2');
    expect(tokenize('\x1bP>|kit').rest).toBe('\x1bP>|kit');
  });
});
