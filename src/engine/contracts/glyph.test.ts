import { describe, expect, it } from 'vitest';
import { BORDERS, BORDER_TIER, PIXEL_MODES, PIXELS_PER_CELL, borderFor, type BorderStyle, pickGlyph } from './glyph.js';

describe('borders', () => {
  it('has eight single-column characters per style', () => {
    for (const style of Object.keys(BORDERS) as BorderStyle[]) {
      const chars = Object.values(BORDERS[style]);
      expect(chars).toHaveLength(8);
      for (const c of chars) expect([...c]).toHaveLength(1);
    }
  });

  it('falls back to ASCII below the style tier', () => {
    expect(borderFor('rounded', 0)).toBe(BORDERS.ascii);
    expect(borderFor('rounded', 1)).toBe(BORDERS.rounded);
    expect(borderFor('ascii', 0)).toBe(BORDERS.ascii);
    expect(BORDERS.rounded.topLeft).toBe('╭');
    expect(BORDERS.ascii.top).toBe('-');
  });

  it('assigns every style a tier', () => {
    for (const style of Object.keys(BORDERS) as BorderStyle[]) expect(BORDER_TIER[style]).toBeGreaterThanOrEqual(0);
  });
});

describe('pixel modes', () => {
  it('lists modes coarsest first with growing resolution', () => {
    const area = PIXEL_MODES.map((m) => PIXELS_PER_CELL[m].x * PIXELS_PER_CELL[m].y);
    expect(area).toEqual([1, 2, 4, 6, 8]);
  });
});

describe('pickGlyph()', () => {
  const star = { g0: '*', g2: '★' } as const;

  it('uses the richest form the tier allows', () => {
    expect(pickGlyph(star, 3)).toBe('★');
    expect(pickGlyph(star, 2)).toBe('★');
  });

  it('falls back towards the ASCII form', () => {
    expect(pickGlyph(star, 1)).toBe('*');
    expect(pickGlyph(star, 0)).toBe('*');
    expect(pickGlyph({ g0: '##', g1: '██', g3: '🟨' }, 2)).toBe('██');
  });
});
