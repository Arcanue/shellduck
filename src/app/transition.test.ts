import { describe, expect, it } from 'vitest';
import { coveredSpan, ease } from './Transition.js';

describe('screen transition sweep', () => {
  const rows = 30;
  const cols = 100;
  const coveredAt = (p: number) => Array.from({ length: rows }, (_, y) => coveredSpan(p, y, rows, cols));

  it('starts and ends fully open', () => {
    for (const [a, b] of coveredAt(0)) expect(b - a).toBe(0);
    for (const [a, b] of coveredAt(1)) expect(b - a).toBe(0);
  });

  it('covers the whole screen at the midpoint, where the screens swap', () => {
    for (const [a, b] of coveredAt(0.4999)) expect([a, b]).toEqual([0, cols]);
    for (const [a, b] of coveredAt(0.5)) expect([a, b]).toEqual([0, cols]);
  });

  it('grows from the left, then uncovers toward the right, never outside the screen', () => {
    for (let p = 0; p <= 1; p += 0.05) {
      for (const [a, b] of coveredAt(p)) {
        expect(a).toBeGreaterThanOrEqual(0);
        expect(b).toBeLessThanOrEqual(cols);
        expect(a).toBeLessThanOrEqual(b);
        if (p < 0.5) expect(a).toBe(0);
        else expect(b).toBe(cols);
      }
    }
  });

  it('eases smoothly', () => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeCloseTo(0.5);
    expect(ease(-1)).toBe(0);
    expect(ease(2)).toBe(1);
  });
});
