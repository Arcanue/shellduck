import { describe, expect, it } from 'vitest';
import { createRng } from '../contracts/rng.js';
import { CursorTracker, cupLength, writeCup } from './present-cursor.js';
import { OutBuffer } from './present-out.js';
import { XtermOracle } from './present-testkit.js';
import { createGlyphMeasure } from './text-measure.js';

const text = (o: OutBuffer): string => new TextDecoder().decode(o.view());

function move(c: CursorTracker, x: number, y: number): string {
  const o = new OutBuffer();
  o.ensure(64);
  c.moveTo(o, x, y);
  return text(o);
}

describe('CUP', () => {
  it('omits default parameters and cupLength matches', () => {
    const cases: [number, number, string][] = [
      [0, 0, '\x1b[H'],
      [0, 4, '\x1b[5H'],
      [3, 0, '\x1b[1;4H'],
      [159, 47, '\x1b[48;160H'],
    ];
    for (const [x, y, want] of cases) {
      const o = new OutBuffer();
      o.ensure(16);
      writeCup(o, x, y);
      expect(text(o)).toBe(want);
      expect(cupLength(x, y)).toBe(want.length);
    }
  });
});

describe('CursorTracker', () => {
  it('uses CUP when nothing is known, then the cheapest relative move', () => {
    const c = new CursorTracker();
    expect(move(c, 10, 5)).toBe('\x1b[6;11H');
    expect(move(c, 10, 5)).toBe('');
    expect(move(c, 12, 5)).toBe('\x1b[2C');
    expect(move(c, 11, 5)).toBe('\x1b[D');
    expect(move(c, 0, 5)).toBe('\r');
    expect(move(c, 0, 7)).toBe('\n\n');
    expect(move(c, 3, 6)).toBe('\x1b[7;4H'); // ties go to CUP (\x1b[A\x1b[3C is as long)
    expect(move(c, 5, 6)).toBe('\x1b[2C');
    expect(move(c, 7, 5)).toBe('\x1b[6;8H'); // shorter than \x1b[A\x1b[2C
    expect(move(c, 0, 9)).toBe('\x1b[10H'); // from (7, 5): CR + 4 LF is as long
    c.at(4, 6);
    expect(move(c, 0, 9)).toBe('\r\n\n\n');
    c.at(100, 30);
    expect(move(c, 100, 31)).toBe('\x1b[B');
    expect(move(c, 104, 28)).toBe('\x1b[3A\x1b[4C');
  });

  it('treats the column after the last one as unknown (pending wrap)', () => {
    const c = new CursorTracker();
    c.at(78, 3);
    c.advance(2, 80, true);
    expect(c.colKnown).toBe(false);
    expect(c.rowKnown).toBe(true);
    expect(move(c, 0, 4)).toBe('\r\n');
    c.at(79, 3);
    c.advance(1, 80, true);
    expect(move(c, 5, 3)).toBe('\x1b[6G'); // CHA: as short as CR + CUF
    c.at(79, 3);
    c.advance(1, 80, true);
    expect(move(c, 1, 3)).toBe('\x1b[2G');
  });

  it('forgets the position after an untrusted glyph', () => {
    const c = new CursorTracker();
    c.at(4, 4);
    c.advance(2, 80, false);
    expect(c.rowKnown).toBe(false);
    expect(move(c, 6, 4)).toBe('\x1b[5;7H');
  });

  it('random moves land where xterm.js says and never cost more than CUP', async () => {
    const W = 120;
    const H = 40;
    const oracle = new XtermOracle(W, H, createGlyphMeasure());
    const rng = createRng(42);
    const c = new CursorTracker();
    let total = 0;
    let cupTotal = 0;
    for (let i = 0; i < 400; i++) {
      // Sometimes print a narrow glyph run first (including up to the last column: pending wrap).
      if (c.rowKnown && c.colKnown && rng.chance(0.3)) {
        const n = Math.min(1 + rng.int(6), W - c.x);
        oracle.write('x'.repeat(n));
        c.advance(n, W, true);
      }
      if (rng.chance(0.05)) c.forget();
      const x = rng.chance(0.2) ? 0 : rng.int(W);
      const y = rng.int(H);
      const s = move(c, x, y);
      total += s.length;
      cupTotal += cupLength(x, y);
      expect(s.length).toBeLessThanOrEqual(cupLength(x, y));
      oracle.write(s);
      await oracle.flush();
      expect(oracle.cursor).toEqual({ x, y });
    }
    expect(total).toBeLessThan(cupTotal);
  });
});
