import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, TRANSPARENT, indexed, rgb } from '../contracts/color.js';
import { createPixelBuffer, type PixelBuffer } from '../contracts/surface.js';
import { resampleBox } from './pixel-resample.js';

const alloc = (n: number): Uint32Array => new Uint32Array(n);

function buffer(rows: readonly (readonly number[])[]): PixelBuffer {
  const b = createPixelBuffer(rows[0]!.length, rows.length);
  rows.forEach((row, y) => row.forEach((c, x) => (b.data[y * b.stride + x] = c)));
  return b;
}

const R = rgb(200, 0, 0);
const G = rgb(0, 200, 0);

describe('resampleBox()', () => {
  it('averages 2×2 blocks for an integer factor', () => {
    const src = buffer([
      [R, G, R, R],
      [G, R, R, R],
    ]);
    const r = resampleBox(src, 0, 0, 4, 2, 0, 0, 2, 2, alloc);
    expect([r.qx, r.qy, r.buffer.width, r.buffer.height]).toEqual([0, 0, 2, 1]);
    expect([...r.buffer.data]).toEqual([rgb(100, 100, 0), R]);
  });

  it('handles fractional factors with area weights (sextant rows onto quadrant rows)', () => {
    // Three rows onto two: row 0 takes all of fine row 0 and half of fine row 1.
    const src = buffer([[R], [G], [G]]);
    const r = resampleBox(src, 0, 0, 1, 3, 0, 0, 1, 1.5, alloc);
    expect(r.buffer.height).toBe(2);
    expect(r.buffer.data[0]).toBe(rgb(133, 67, 0));
    expect(r.buffer.data[1]).toBe(G);
  });

  it('maps positions to the coarse grid, including partial coverage at the edges', () => {
    const src = buffer([[R, R]]);
    const r = resampleBox(src, 0, 0, 2, 1, 1, 0, 2, 1, alloc);
    // Fine x 1..3 covers coarse pixels 0 (half) and 1 (half).
    expect([r.qx, r.buffer.width]).toEqual([0, 2]);
    expect([...r.buffer.data]).toEqual([R, R]);
    const thin = resampleBox(buffer([[R]]), 0, 0, 1, 1, 1, 0, 4, 1, alloc);
    expect([...thin.buffer.data]).toEqual([TRANSPARENT]);
  });

  it('keeps an exact shared colour, including palette colours and DEFAULT', () => {
    const p = indexed(77);
    expect([...resampleBox(createPixelBuffer(2, 2, p), 0, 0, 2, 2, 0, 0, 2, 2, alloc).buffer.data]).toEqual([p]);
    expect([...resampleBox(createPixelBuffer(2, 2, DEFAULT_COLOR), 0, 0, 2, 2, 0, 0, 2, 2, alloc).buffer.data]).toEqual([DEFAULT_COLOR]);
  });

  it('picks the heaviest colour when DEFAULT is mixed in', () => {
    const src = buffer([[DEFAULT_COLOR, DEFAULT_COLOR, DEFAULT_COLOR, R]]);
    expect([...resampleBox(src, 0, 0, 4, 1, 0, 0, 4, 1, alloc).buffer.data]).toEqual([DEFAULT_COLOR]);
  });

  it('comes out transparent when less than half the area is opaque', () => {
    const src = buffer([
      [R, TRANSPARENT],
      [TRANSPARENT, TRANSPARENT],
    ]);
    expect([...resampleBox(src, 0, 0, 2, 2, 0, 0, 2, 2, alloc).buffer.data]).toEqual([TRANSPARENT]);
    const half = buffer([
      [R, G],
      [TRANSPARENT, TRANSPARENT],
    ]);
    expect([...resampleBox(half, 0, 0, 2, 2, 0, 0, 2, 2, alloc).buffer.data]).toEqual([rgb(100, 100, 0)]);
  });

  it('reads only the requested source region', () => {
    const src = buffer([
      [G, G, R, R],
      [G, G, R, R],
    ]);
    expect([...resampleBox(src, 2, 0, 2, 2, 0, 0, 2, 2, alloc).buffer.data]).toEqual([R]);
  });
});
