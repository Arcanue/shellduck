import { describe, expect, it } from 'vitest';
import { EMPTY_RECT, centerRect, rect, rectContains, rectEquals, rectInset, rectIntersect, rectIsEmpty, rectTranslate } from './geometry.js';

describe('rect()', () => {
  it('truncates coordinates and clamps negative sizes', () => {
    expect(rect(1.9, -2.7, 10.5, -3)).toEqual({ x: 1, y: -2, width: 10, height: 0 });
  });
});

describe('rectContains()', () => {
  it('is half-open on the right and bottom edges', () => {
    const r = rect(2, 3, 4, 2);
    expect(rectContains(r, 2, 3)).toBe(true);
    expect(rectContains(r, 5, 4)).toBe(true);
    expect(rectContains(r, 6, 4)).toBe(false);
    expect(rectContains(r, 5, 5)).toBe(false);
    expect(rectContains(r, 1, 3)).toBe(false);
  });

  it('contains nothing when empty', () => {
    expect(rectContains(rect(0, 0, 0, 5), 0, 0)).toBe(false);
  });
});

describe('rectEquals()', () => {
  it('treats every empty rect as equal', () => {
    expect(rectEquals(rect(5, 5, 0, 3), EMPTY_RECT)).toBe(true);
    expect(rectEquals(rect(1, 2, 3, 4), rect(1, 2, 3, 4))).toBe(true);
    expect(rectEquals(rect(1, 2, 3, 4), rect(1, 2, 3, 5))).toBe(false);
  });
});

describe('rectIntersect()', () => {
  it('returns the overlap', () => {
    expect(rectIntersect(rect(0, 0, 10, 10), rect(5, 6, 10, 10))).toEqual(rect(5, 6, 5, 4));
  });

  it('returns an empty rect for disjoint rects', () => {
    const r = rectIntersect(rect(0, 0, 3, 3), rect(10, 10, 3, 3));
    expect(rectIsEmpty(r)).toBe(true);
  });

  it('is commutative', () => {
    const a = rect(-3, 2, 8, 5);
    const b = rect(1, -1, 4, 20);
    expect(rectIntersect(a, b)).toEqual(rectIntersect(b, a));
  });
});

describe('rectTranslate() and rectInset()', () => {
  it('moves a rect', () => {
    expect(rectTranslate(rect(1, 1, 2, 2), 3, -4)).toEqual(rect(4, -3, 2, 2));
  });

  it('insets every edge by a number', () => {
    expect(rectInset(rect(0, 0, 10, 6), 1)).toEqual(rect(1, 1, 8, 4));
  });

  it('insets selected edges', () => {
    expect(rectInset(rect(0, 0, 10, 6), { left: 2, bottom: 1 })).toEqual(rect(2, 0, 8, 5));
  });

  it('never produces negative sizes', () => {
    expect(rectIsEmpty(rectInset(rect(0, 0, 3, 3), 5))).toBe(true);
  });
});

describe('centerRect()', () => {
  it('centres with odd leftovers going right and bottom', () => {
    expect(centerRect(rect(0, 0, 11, 6), { width: 4, height: 3 })).toEqual(rect(3, 1, 4, 3));
  });

  it('respects the outer origin (a viewport next to the sidebar)', () => {
    expect(centerRect(rect(30, 2, 80, 24), { width: 60, height: 20 })).toEqual(rect(40, 4, 60, 20));
  });

  it('clips a size larger than the outer rect', () => {
    expect(centerRect(rect(0, 0, 10, 5), { width: 40, height: 2 })).toEqual(rect(0, 1, 10, 2));
  });
});
