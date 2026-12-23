import { describe, expect, it } from 'vitest';
import { createDamageTracker } from './surface-damage.js';

describe('createDamageTracker()', () => {
  it('starts fully dirty', () => {
    const d = createDamageTracker(5, 3);
    expect(d.full).toBe(true);
    expect(d.any).toBe(true);
    expect([...d.start]).toEqual([0, 0, 0]);
    expect([...d.end]).toEqual([5, 5, 5]);
    expect([d.minRow, d.maxRow]).toEqual([0, 2]);
  });

  it('is clean after reset()', () => {
    const d = createDamageTracker(5, 3);
    d.reset();
    expect(d.full).toBe(false);
    expect(d.any).toBe(false);
    expect([...d.start]).toEqual([-1, -1, -1]);
    expect([...d.end]).toEqual([0, 0, 0]);
    expect([d.minRow, d.maxRow]).toEqual([-1, -2]);
  });

  it('grows per-row spans to cover every mark, clipped to the root', () => {
    const d = createDamageTracker(10, 4);
    d.reset();
    d.mark(2, 1, 3, 1);
    d.mark(7, 1, 1, 2);
    d.mark(-5, 3, 7, 9);
    expect([...d.start]).toEqual([-1, 2, 7, 0]);
    expect([...d.end]).toEqual([0, 8, 8, 2]);
    expect([d.minRow, d.maxRow]).toEqual([1, 3]);
    expect(d.full).toBe(false);
  });

  it('ignores empty, outside and non-finite marks', () => {
    const d = createDamageTracker(4, 2);
    d.reset();
    d.mark(0, 0, 0, 1);
    d.mark(4, 0, 2, 2);
    d.mark(0, -3, 2, 3);
    d.mark(Number.NaN, 0, 2, 1);
    d.mark(0, 0, Number.NaN, 1);
    expect(d.any).toBe(false);
    expect([...d.start]).toEqual([-1, -1]);
  });

  it('widens fractional marks to whole cells', () => {
    const d = createDamageTracker(10, 3);
    d.reset();
    d.mark(1.5, 0.5, 1, 1);
    expect([...d.start]).toEqual([1, 1, -1]);
    expect([...d.end]).toEqual([3, 3, 0]);
  });

  it('marks everything on markAll() and resize()', () => {
    const d = createDamageTracker(4, 2);
    d.reset();
    d.markAll();
    expect(d.full).toBe(true);
    d.reset();
    d.resize(6, 3);
    expect([d.width, d.height]).toEqual([6, 3]);
    expect(d.full).toBe(true);
    expect([...d.end]).toEqual([6, 6, 6]);
  });

  it('reports nothing dirty for an empty root', () => {
    const d = createDamageTracker(0, 0);
    expect(d.any).toBe(false);
    d.mark(0, 0, 1, 1);
    expect(d.any).toBe(false);
  });
});
