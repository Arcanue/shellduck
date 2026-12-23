import { describe, expect, it } from 'vitest';
import { ELLIPSIS, SHADE_RAMP_ASCII, SHADE_RAMP_BLOCKS, ellipsisFor, horizontalBar, shadeGlyph } from './glyph-tokens.js';
import { defaultMeasure } from './text-measure.js';

describe('ELLIPSIS', () => {
  it('has an ASCII form of the same width', () => {
    expect(ellipsisFor(0)).toBe('~');
    expect(ellipsisFor(1)).toBe('…');
    expect(ellipsisFor(3)).toBe('…');
    expect(defaultMeasure.width(ELLIPSIS.g0)).toBe(defaultMeasure.width(ELLIPSIS.g1!));
  });
});

describe('shadeGlyph()', () => {
  it('uses block shades from G1 and the ASCII ramp below', () => {
    expect(shadeGlyph(0, 1)).toBe(' ');
    expect(shadeGlyph(1, 1)).toBe('█');
    expect(shadeGlyph(0.5, 1)).toBe('▒');
    expect(shadeGlyph(0, 0)).toBe(' ');
    expect(shadeGlyph(1, 0)).toBe('@');
    expect(shadeGlyph(0.55, 0)).toBe('+');
  });

  it('clamps out-of-range and non-finite levels', () => {
    expect(shadeGlyph(-3, 1)).toBe(' ');
    expect(shadeGlyph(7, 0)).toBe('@');
    expect(shadeGlyph(Number.NaN, 2)).toBe(' ');
  });

  it('only uses single-column characters', () => {
    for (const c of SHADE_RAMP_ASCII + SHADE_RAMP_BLOCKS) expect(defaultMeasure.graphemeWidth(c)).toBe(1);
  });
});

describe('horizontalBar()', () => {
  it('is always exactly the requested width', () => {
    for (const tier of [0, 1, 2] as const) {
      for (const f of [0, 0.01, 0.3, 0.5, 0.99, 1, 2, -1, Number.NaN]) {
        for (const w of [0, 1, 7, 10]) expect(defaultMeasure.width(horizontalBar(f, w, tier)), `${tier} ${f} ${w}`).toBe(w);
      }
    }
  });

  it('uses eighth blocks from G1', () => {
    expect(horizontalBar(0.5, 4, 1)).toBe('██  ');
    expect(horizontalBar(1 / 16, 2, 1)).toBe('▏ ');
    expect(horizontalBar(1, 3, 1)).toBe('███');
    expect(horizontalBar(0, 3, 1)).toBe('   ');
  });

  it('uses # and - at G0', () => {
    expect(horizontalBar(0.5, 4, 0)).toBe('##--');
    expect(horizontalBar(1, 2, 0)).toBe('##');
  });
});
