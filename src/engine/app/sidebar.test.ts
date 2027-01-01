import { describe, expect, it } from 'vitest';
import { createSurface } from '../render/surface.js';
import { defaultMeasure } from '../render/text-measure.js';
import { SIDEBAR_EMPTY_TEXT, SIDEBAR_TITLE, drawSidebar, wrapWords } from './sidebar.js';
import { DUCK_THEME_TOKENS } from './theme.js';

function surface(width: number, height: number) {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('drawSidebar', () => {
  it('shows the heading, the pointer to the hub and the F2 chip in a panel', () => {
    const s = surface(24, 12);
    drawSidebar(s, 'panel', DUCK_THEME_TOKENS, 1);
    const text = s.toText();
    expect(s.rowText(0)).toContain(SIDEBAR_TITLE);
    // DEC-17: a standalone game has no live sessions, so the panel says where they are and never
    // promises that sessions "will appear here".
    expect(text).toContain('Sessions show in');
    expect(text).toContain('`sudocade`');
    expect(text).not.toContain('will appear');
    expect(s.rowText(11)).toContain('F2');
    expect(s.rowText(11)).toContain('Hide');
    // The left edge separates it from the game on every row.
    for (let y = 0; y < 12; y++) expect(s.cellAt(0, y)?.glyph).toBe('│');
  });

  it('paints every cell, so nothing of the game shows through', () => {
    const s = surface(24, 12);
    s.fill({ x: 0, y: 0, width: 24, height: 12 }, {}, '#');
    drawSidebar(s, 'panel', DUCK_THEME_TOKENS, 1);
    expect(s.toText()).not.toContain('#');
    const backgrounds = new Set([DUCK_THEME_TOKENS.surface.sidebar, DUCK_THEME_TOKENS.chip.keyBg]);
    for (let y = 0; y < 12; y++) for (let x = 0; x < 24; x++) expect(backgrounds.has(s.cellAt(x, y)!.bg)).toBe(true);
  });

  it('draws an ASCII edge at glyph tier 0', () => {
    const s = surface(24, 6);
    drawSidebar(s, 'panel', DUCK_THEME_TOKENS, 0);
    expect(s.cellAt(0, 0)?.glyph).toBe('|');
  });

  it('shows only an S and the key in strip mode', () => {
    const s = surface(3, 10);
    drawSidebar(s, 'strip', DUCK_THEME_TOKENS, 1);
    expect(s.rowText(0)).toBe('│S ');
    expect(s.rowText(9)).toBe('│F2');
  });

  it('draws nothing when hidden or empty, and survives tiny views', () => {
    const s = surface(10, 4);
    s.fill({ x: 0, y: 0, width: 10, height: 4 }, {}, '#');
    drawSidebar(s, 'hidden', DUCK_THEME_TOKENS, 1);
    expect(s.rowText(0)).toBe('##########');
    for (const [w, h] of [
      [1, 1],
      [2, 2],
      [3, 1],
      [5, 3],
    ] as const) {
      expect(() => drawSidebar(surface(w, h), 'panel', DUCK_THEME_TOKENS, 1)).not.toThrow();
      expect(() => drawSidebar(surface(w, h), 'strip', DUCK_THEME_TOKENS, 1)).not.toThrow();
    }
  });
});

describe('wrapWords', () => {
  it('wraps greedily at word boundaries', () => {
    expect(wrapWords(SIDEBAR_EMPTY_TEXT, 20)).toEqual(['Sessions show in the', 'hub: run `sudocade`']);
  });

  it('cuts words longer than the width and handles empty input', () => {
    expect(wrapWords('abcdefghij xy', 4)).toEqual(['abcd', 'xy']);
    expect(wrapWords('', 10)).toEqual([]);
    expect(wrapWords('word', 0)).toEqual([]);
  });
});
