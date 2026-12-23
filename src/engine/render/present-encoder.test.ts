import { describe, expect, it } from 'vitest';
import { ansi, rgb } from '../contracts/color.js';
import type { CursorRequest } from '../contracts/present.js';
import { Attr, CELL_WORDS, UnderlineStyle, graphemeRef, underline, type LinkTable, type RootSurface, type Style, type SurfaceStorage } from '../contracts/surface.js';
import { createQuantizer } from './color-quantize.js';
import { FrameEncoder, isTrustedCodePoint, linkOpenBytes, shapeCode, type EncoderCaps, type EncodeRequest } from './present-encoder.js';
import { XtermOracle, testCaps } from './present-testkit.js';
import { createSurface } from './surface.js';
import { createGlyphMeasure } from './text-measure.js';

const TC: EncoderCaps = { syncOutput: 'yes', hyperlinks: true, underlineStyles: true, underlineColors: true };
const REQ: EncodeRequest = { fence: false, cursor: null, repaintAll: false };

function surface(w = 20, h = 4): RootSurface {
  const caps = testCaps();
  return createSurface({ size: { width: w, height: h }, caps: { glyphTier: caps.glyphTier, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
}

function encoder(caps: Partial<EncoderCaps> = {}, depth: 'truecolor' | '256' | '16' | 'mono' = 'truecolor'): FrameEncoder {
  return new FrameEncoder({ ...TC, ...caps }, createQuantizer(depth));
}

/** Encodes, resets damage (like the presenter) and returns the frame as a string. */
function frame(enc: FrameEncoder, s: RootSurface | SurfaceStorage, req: Partial<EncodeRequest> = {}): string {
  const storage = 'storage' in s ? s.storage : s;
  const r = enc.encode(storage, { ...REQ, ...req });
  storage.damage.reset();
  return r.bytes === 0 ? '' : new TextDecoder().decode(enc.bytes());
}

describe('FrameEncoder framing', () => {
  it('brackets frames with DEC 2026 unless the terminal has no sync, and appends the fence last', () => {
    for (const [sync, wrapped] of [['yes', true], ['unknown', true], ['no', false]] as const) {
      const s = surface();
      const enc = encoder({ syncOutput: sync });
      s.text(0, 0, 'hi');
      const out = frame(enc, s, { fence: true });
      expect(out.startsWith('\x1b[?2026h')).toBe(wrapped);
      expect(out.endsWith(wrapped ? '\x1b[?2026l\x1b[5n' : '\x1b[5n')).toBe(true);
      expect(out.includes('\x1b[?2026')).toBe(wrapped);
    }
  });

  it('sends nothing for an unchanged screen, even with damage', () => {
    const s = surface();
    const enc = encoder();
    s.text(0, 0, 'hello');
    expect(frame(enc, s)).not.toBe('');
    expect(frame(enc, s)).toBe('');
    s.text(0, 0, 'hello');
    expect(s.storage.damage.any).toBe(true);
    expect(frame(enc, s, { fence: true })).toBe('');
  });

  it('a cursor-only change is a frame of its own, and the cursor request persists', () => {
    const s = surface();
    const enc = encoder();
    frame(enc, s);
    const cur: CursorRequest = { x: 3, y: 1, visible: true, shape: 'bar', blink: false };
    const out = frame(enc, s, { cursor: cur });
    expect(out).toContain('\x1b[2;4H');
    expect(out).toContain('\x1b[6 q');
    expect(out).toContain('\x1b[?25h');
    // Undefined keeps the previous request: nothing to do.
    expect(frame(enc, s, { cursor: undefined })).toBe('');
    // Hiding sends only the hide.
    expect(frame(enc, s, { cursor: null })).toBe('\x1b[?2026h\x1b[?25l\x1b[?2026l');
    expect(frame(enc, s, { cursor: null })).toBe('');
  });

  it('after drawing, a visible cursor is put back where it was requested', async () => {
    const s = surface();
    const enc = encoder();
    const oracle = new XtermOracle(20, 4, createGlyphMeasure());
    const cur: CursorRequest = { x: 2, y: 2, visible: true };
    oracle.write(frame(enc, s, { cursor: cur }));
    s.text(5, 0, 'moved the cursor');
    oracle.write(frame(enc, s, { cursor: cur }));
    await oracle.flush();
    expect(oracle.cursor).toEqual({ x: 2, y: 2 });
  });

  it('hides a visible cursor while drawing on terminals without guaranteed sync', () => {
    for (const sync of ['no', 'unknown', 'yes'] as const) {
      const s = surface();
      const enc = encoder({ syncOutput: sync });
      const cur: CursorRequest = { x: 0, y: 0, visible: true };
      frame(enc, s, { cursor: cur });
      s.text(4, 1, 'abc');
      const out = frame(enc, s, { cursor: cur });
      const hide = out.indexOf('\x1b[?25l');
      if (sync === 'yes') expect(hide).toBe(-1);
      else {
        expect(hide).toBeGreaterThanOrEqual(0);
        expect(hide).toBeLessThan(out.indexOf('abc'));
        expect(out.indexOf('\x1b[?25h')).toBeGreaterThan(out.indexOf('abc'));
      }
    }
  });

  it('DECSCUSR codes', () => {
    expect(shapeCode({ x: 0, y: 0, visible: true })).toBe(0);
    expect(shapeCode({ x: 0, y: 0, visible: true, shape: 'block', blink: true })).toBe(1);
    expect(shapeCode({ x: 0, y: 0, visible: true, shape: 'block' })).toBe(2);
    expect(shapeCode({ x: 0, y: 0, visible: true, shape: 'underline', blink: true })).toBe(3);
    expect(shapeCode({ x: 0, y: 0, visible: true, shape: 'underline' })).toBe(4);
    expect(shapeCode({ x: 0, y: 0, visible: true, shape: 'bar', blink: true })).toBe(5);
    expect(shapeCode({ x: 0, y: 0, visible: true, shape: 'bar' })).toBe(6);
  });
});

describe('FrameEncoder diffing', () => {
  it('sends only changed cells and de-duplicates SGR across a run', () => {
    const s = surface(40, 3);
    const enc = encoder();
    s.text(0, 0, 'aaaa bbbb', { fg: rgb(1, 2, 3) });
    frame(enc, s);
    s.text(5, 0, 'bcbb', { fg: rgb(1, 2, 3) });
    const out = frame(enc, s);
    expect(out).toBe('\x1b[?2026h\x1b[1;7H\x1b[0;38;2;1;2;3mc\x1b[?2026l');
  });

  it('reprints short unchanged plain gaps instead of moving', () => {
    const s = surface(40, 1);
    const enc = encoder();
    s.text(0, 0, 'abcdefgh');
    frame(enc, s);
    s.set(1, 0, 'X');
    s.set(4, 0, 'Y');
    const out = frame(enc, s);
    expect(out).toContain('XcdY');
  });

  it('erases a changed blank tail with CSI K in the default colours', () => {
    const s = surface(40, 2);
    const enc = encoder();
    s.text(0, 0, 'a long line of text here', { bg: ansi(4) });
    frame(enc, s);
    s.fill({ x: 6, y: 0, width: 34, height: 1 }, { bg: 0 }, ' ');
    const out = frame(enc, s);
    expect(out).toBe('\x1b[?2026h\x1b[1;7H\x1b[m\x1b[K\x1b[?2026l');
  });

  it('a full repaint on a sync terminal clears once and skips blanks; without sync it rewrites every cell', () => {
    const s = surface(30, 3);
    s.text(0, 1, 'x');
    const yes = encoder({ syncOutput: 'yes' });
    const outYes = frame(yes, s);
    expect(outYes).toContain('\x1b[2J');
    expect(outYes.length).toBeLessThan(40);
    const no = encoder({ syncOutput: 'no' });
    const outNo = frame(no, s);
    expect(outNo).not.toContain('\x1b[2J');
    // Rows without content are erased with CSI K rather than printed.
    expect(outNo).toContain('\x1b[K');
  });

  it('a changed right half redraws its wide glyph from the lead', () => {
    const s = surface(10, 1);
    const enc = encoder();
    s.text(2, 0, '中');
    frame(enc, s);
    // Recolour only the continuation cell (a direct write, as hot paths may do).
    const off = (0 * 10 + 3) * CELL_WORDS;
    s.storage.cells[off + 2] = rgb(9, 9, 9);
    s.storage.damage.mark(3, 0, 1, 1);
    const out = frame(enc, s);
    expect(out).toContain('中');
    expect(out).toContain('\x1b[1;3H');
  });

  it('forgets the cursor after glyphs whose width terminals disagree on', () => {
    const s = surface(20, 1);
    const enc = encoder();
    s.text(0, 0, '🦆ab');
    const out = frame(enc, s);
    // After the duck, the next cell is positioned absolutely.
    expect(out).toMatch(/🦆\x1b\[1;3H/u);
    expect(isTrustedCodePoint(0x1f986)).toBe(false);
    expect(isTrustedCodePoint(0x2500)).toBe(true);
    expect(isTrustedCodePoint(0x1fb00)).toBe(true);
    expect(isTrustedCodePoint(0x4e2d)).toBe(true);
  });

  it('only sends hyperlinks, underline styles and underline colours the terminal supports', () => {
    const draw = (s: RootSurface): void => {
      const link = s.storage.links.intern('https://example.com/x', 'x1');
      s.text(0, 0, 'link', { link, attrs: underline(UnderlineStyle.Curly), underlineColor: rgb(255, 0, 0) });
    };
    const full = frame(encoder(), (() => {
      const s = surface();
      draw(s);
      return s;
    })());
    expect(full).toContain('\x1b]8;id=x1;https://example.com/x\x1b\\');
    expect(full).toContain('\x1b]8;;\x1b\\');
    expect(full).toContain('4:3');
    expect(full).toContain('58;2;255;0;0');
    const s2 = surface();
    draw(s2);
    const bare = frame(encoder({ hyperlinks: false, underlineStyles: false, underlineColors: false }), s2);
    expect(bare).not.toContain('\x1b]8');
    expect(bare).not.toContain('4:');
    expect(bare).not.toContain('58;');
    expect(bare).toMatch(/\x1b\[(0;)?4mlink/);
  });

  it('encodes colours by depth', () => {
    const draw = (): RootSurface => {
      const s = surface();
      s.text(0, 0, 'c', { fg: rgb(200, 30, 30), bg: rgb(0, 0, 90), attrs: Attr.Bold });
      return s;
    };
    expect(frame(encoder({}, 'truecolor'), draw())).toContain('38;2;200;30;30;48;2;0;0;90');
    expect(frame(encoder({}, '256'), draw())).toMatch(/38;5;\d+;48;5;\d+/);
    // After the clear (CSI m CSI 2J) the pen is known to be plain: only what differs is sent.
    expect(frame(encoder({}, '16'), draw())).toMatch(/\x1b\[1;(3|9)[0-7];(4[0-7]|10[0-7])mc/);
    const mono = frame(encoder({}, 'mono'), draw());
    expect(mono).not.toMatch(/38;|48;|\x1b\[[0-9;]*3[0-7][m;]/);
    expect(mono).toContain('\x1b[1mc');
  });
});

// Terminal.app: the font's blocks stop short of the top of the cell (`UnicodeCaps.blocksLeaveTopGap`).
describe('FrameEncoder for a terminal whose blocks leave a gap at the top', () => {
  const A = rgb(10, 20, 30);
  const B = rgb(200, 100, 50);
  const draw = (glyph: string, style: Style, gap = true): string => {
    const s = surface(1, 1);
    s.text(0, 0, glyph, style);
    return frame(encoder({ blocksLeaveTopGap: gap }), s);
  };

  it('sends the glyph that reaches the bottom, with the two colours swapped', () => {
    for (const [glyph, sent] of [['▀', '▄'], ['█', ' '], ['▛', '▗'], ['▜', '▖']] as const) {
      const bytes = draw(glyph, { fg: A, bg: B });
      expect(bytes).toContain('38;2;200;100;50');
      expect(bytes).toContain('48;2;10;20;30');
      expect(bytes).toContain(`m${sent}`);
      expect(bytes).not.toContain(glyph);
      expect(draw(glyph, { fg: A, bg: B }, false)).toContain(`m${glyph}`);
    }
  });

  it('leaves every other block, and a cell it cannot swap, as it is', () => {
    for (const glyph of '▄▌▐▘▝▖▗▚▞▙▟▁▇░▒▓─A') expect(draw(glyph, { fg: A, bg: B })).toBe(draw(glyph, { fg: A, bg: B }, false));
    // The terminal's own background cannot be a foreground; a dimmed glyph fades one colour only.
    expect(draw('▀', { fg: A })).toBe(draw('▀', { fg: A }, false));
    expect(draw('▀', { fg: A, bg: B, attrs: Attr.Dim })).toBe(draw('▀', { fg: A, bg: B, attrs: Attr.Dim }, false));
    expect(draw('▀', { fg: A, bg: B, attrs: Attr.Bold })).toContain('▄');
    // A full block needs no background of its own.
    expect(draw('█', { fg: A })).toMatch(/48;2;10;20;30m /);
  });

  it('knows what it has sent: the same picture again costs nothing', () => {
    const s = surface(4, 1);
    const enc = encoder({ blocksLeaveTopGap: true });
    s.text(0, 0, '▀█▀█', { fg: A, bg: B });
    expect(frame(enc, s)).not.toBe('');
    s.text(0, 0, '▀█▀█', { fg: A, bg: B });
    expect(frame(enc, s)).toBe('');
    s.text(1, 0, '▀', { fg: A, bg: B });
    expect(frame(enc, s)).toContain('▄');
  });
});

describe('FrameEncoder defences', () => {
  /** A storage whose cells and tables the test controls directly (bypassing surface invariants). */
  function rawStorage(w: number, h: number, links: LinkTable): SurfaceStorage {
    const s = surface(w, h);
    return { ...s.storage, links, cells: s.storage.cells, damage: s.storage.damage, graphemes: s.storage.graphemes };
  }
  const evilLinks: LinkTable = {
    intern: () => 1,
    get: (id) => (id === 1 ? { uri: 'https://x\x1b]0;pwned\x07' } : id === 2 ? { uri: 'https://ok', id: 'a;b' } : undefined),
    size: 2,
    generation: 0,
    clear: () => undefined,
  };

  it('never sends control characters from cells, graphemes or link targets', () => {
    const st = rawStorage(10, 1, evilLinks);
    const c = st.cells;
    c[0] = 0x1b; // ESC in a cell
    c[CELL_WORDS] = 0x07; // BEL
    c[2 * CELL_WORDS] = 0x9b; // C1 CSI
    c[3 * CELL_WORDS] = 0xd800; // a lone surrogate
    c[4 * CELL_WORDS] = graphemeRef(st.graphemes.intern('e\u0301'));
    c[5 * CELL_WORDS] = 0x41;
    c[5 * CELL_WORDS + 4] = 1 << 16; // link 1 (unsafe)
    c[6 * CELL_WORDS] = 0x42;
    c[6 * CELL_WORDS + 4] = 2 << 16; // link 2 (unsafe id)
    c[7 * CELL_WORDS] = graphemeRef(99999); // unknown pool id
    st.damage.markAll();
    const enc = encoder();
    const out = frame(enc, st);
    const body = out.replace(/\x1b\[[0-9;:?]*[A-Za-z]/g, '');
    // ESC, BEL and C1 become spaces, a lone surrogate U+FFFD, unsafe links are dropped, and an
    // unknown pool id prints a blank (the blank tail after it is skipped: the screen was cleared).
    expect(body).toBe('   \ufffde\u0301AB ');
    expect(body).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    expect(linkOpenBytes({ uri: 'https://ok', id: 'a:b' })).toBeUndefined();
    expect(linkOpenBytes({ uri: '' })).toBeUndefined();
  });

  it('prints a wide lead without its continuation as a space', () => {
    const s = surface(6, 1);
    const st = s.storage;
    st.cells[0] = 0x4e2d;
    st.cells[4] = 1 << 12; // META_WIDE without a continuation next to it
    st.damage.markAll();
    const out = frame(encoder(), s);
    expect(out).not.toContain('中');
  });
});

describe('FrameEncoder superseding and modes', () => {
  it('revertLast re-covers every cell of a frame that never reached the terminal', async () => {
    const s = surface(20, 3);
    const enc = encoder({ syncOutput: 'no' });
    const oracle = new XtermOracle(20, 3, createGlyphMeasure());
    const q = createQuantizer('truecolor');
    const caps = testCaps();
    oracle.write(frame(enc, s));
    enc.commitLast();
    s.text(2, 1, 'lost frame', { fg: rgb(255, 0, 0) });
    frame(enc, s); // superseded: never written
    enc.revertLast();
    s.text(0, 2, 'next');
    oracle.write(frame(enc, s));
    await oracle.flush();
    expect(oracle.compare(s.storage, { quantizer: q, caps })).toEqual([]);
  });

  it('repaintAll repaints every row when anything changed, and nothing when nothing did', () => {
    const s = surface(10, 3);
    const enc = encoder();
    s.text(0, 0, 'abc');
    s.text(0, 2, 'xyz');
    frame(enc, s, { repaintAll: true });
    s.text(0, 0, 'abc');
    expect(frame(enc, s, { repaintAll: true })).toBe('');
    s.set(1, 1, 'Q');
    const out = frame(enc, s, { repaintAll: true });
    expect(out).toContain('abc');
    expect(out).toContain('Q');
    expect(out).toContain('xyz');
    const r = enc.encode(s.storage, { ...REQ, repaintAll: false });
    expect(r.bytes).toBe(0);
  });

  it('resize and setCaps force a full repaint', () => {
    const s = surface(10, 2);
    const enc = encoder();
    s.text(0, 0, 'abc');
    frame(enc, s);
    enc.setCaps({ ...TC, syncOutput: 'no' }, createQuantizer('256'));
    expect(frame(enc, s)).toContain('abc');
    enc.resize(10, 2);
    const r = enc.encode(s.storage, REQ);
    expect(r.fullRepaint).toBe(true);
    expect(enc.size).toEqual({ width: 10, height: 2 });
  });
});

describe('FrameEncoder diffs what the terminal shows (quantized colours)', () => {
  /** A 120x40 surface of half-block-like cells whose background drifts by `step` levels. */
  function sky(s: RootSurface, step: number): void {
    for (let y = 0; y < s.height; y++) s.fill({ x: 0, y, width: s.width, height: 1 }, { bg: rgb(100 + step, 140, 200) });
  }

  it('a change that quantizes to the same colour sends nothing (256 and 16 colours, 5-bit RGB)', () => {
    for (const [depth, bits] of [['256', 8], ['16', 8], ['truecolor', 5]] as const) {
      const s = surface(120, 40);
      const enc = new FrameEncoder(TC, createQuantizer(depth, { rgbBits: bits }));
      sky(s, 0);
      expect(frame(enc, s), `${depth}/${bits}`).not.toBe('');
      // rgb(100..102, 140, 200) all quantize alike: the review saw 14.5 KB per frame for this.
      for (const step of [1, 2, 1, 0]) {
        sky(s, step);
        expect(frame(enc, s), `${depth}/${bits} step ${step}`).toBe('');
      }
    }
  });

  it('still sends a change that is visible after quantizing', () => {
    const s = surface(10, 2);
    const enc = encoder({}, '256');
    s.fill({ x: 0, y: 0, width: 10, height: 2 }, { bg: rgb(0, 0, 0) });
    frame(enc, s);
    s.fill({ x: 3, y: 1, width: 1, height: 1 }, { bg: rgb(255, 0, 0) });
    const out = frame(enc, s);
    expect(out).toContain('48;5;196');
    expect(enc.encode(s.storage, REQ).cellsChanged).toBe(0);
  });

  it('setQuantizer rescans without clearing and sends only the cells whose shown colour moved', () => {
    const s = surface(20, 3);
    const enc = encoder();
    s.fill({ x: 0, y: 0, width: 20, height: 3 }, { bg: ansi(4) });
    s.text(0, 0, 'rgb', { fg: rgb(200, 30, 30) });
    frame(enc, s);
    enc.setQuantizer(createQuantizer('256'));
    const r = enc.encode(s.storage, REQ);
    // ANSI colours survive quantization; only the three RGB cells change what is shown.
    expect(r.fullRepaint).toBe(false);
    expect(r.cellsChanged).toBe(3);
    expect(new TextDecoder().decode(enc.bytes())).not.toContain('\x1b[2J');
    s.storage.damage.reset();
    // The same quantizer again: nothing to send.
    enc.setQuantizer(createQuantizer('256'));
    expect(enc.encode(s.storage, REQ).bytes).toBe(0);
  });
});
