import { describe, expect, it } from 'vitest';
import { FRAME_BUDGETS, availablePixelModes, deriveGlyphTier, deriveTier, lowerTier, meetsTier, type TierInputs } from './caps.js';

const ghostty: TierInputs = {
  isTty: true,
  answered: true,
  dumb: false,
  colorDepth: 'truecolor',
  releaseEvents: true,
  mouseSgr: true,
  mouseMotion: true,
  syncOutput: 'yes',
  gpuTerminal: true,
};

describe('deriveTier()', () => {
  it('rates a modern GPU terminal Tier A', () => {
    expect(deriveTier(ghostty)).toBe('A');
  });

  it('accepts an unanswered sync query only from allowlisted GPU terminals', () => {
    expect(deriveTier({ ...ghostty, syncOutput: 'unknown' })).toBe('A');
    expect(deriveTier({ ...ghostty, syncOutput: 'unknown', gpuTerminal: false })).toBe('B');
    expect(deriveTier({ ...ghostty, syncOutput: 'no' })).toBe('B');
  });

  it('drops to Tier B without release events (Terminal.app, iTerm2 legacy)', () => {
    expect(deriveTier({ ...ghostty, releaseEvents: false, syncOutput: 'no', gpuTerminal: false })).toBe('B');
    expect(deriveTier({ ...ghostty, colorDepth: '256', releaseEvents: false })).toBe('B');
  });

  it('drops to Tier C without SGR mouse or with 16 colours', () => {
    expect(deriveTier({ ...ghostty, mouseSgr: false })).toBe('C');
    expect(deriveTier({ ...ghostty, colorDepth: '16' })).toBe('C');
  });

  it('is Tier D without a TTY, without a DA1 reply, or with TERM=dumb', () => {
    expect(deriveTier({ ...ghostty, isTty: false })).toBe('D');
    expect(deriveTier({ ...ghostty, answered: false })).toBe('D');
    expect(deriveTier({ ...ghostty, dumb: true })).toBe('D');
  });
});

describe('tier ordering', () => {
  it('compares tiers A > B > C > D', () => {
    expect(meetsTier('A', 'B')).toBe(true);
    expect(meetsTier('B', 'B')).toBe(true);
    expect(meetsTier('C', 'B')).toBe(false);
    expect(meetsTier('D', 'C')).toBe(false);
    expect(lowerTier('A', 'C')).toBe('C');
    expect(lowerTier('D', 'B')).toBe('D');
  });
});

describe('deriveGlyphTier()', () => {
  const base = { tier: 'A' as const, ambiguousWide: false, extendedBlocks: true, emojiReliable: true };

  it('follows the G0–G3 rule', () => {
    expect(deriveGlyphTier(base)).toBe(3);
    expect(deriveGlyphTier({ ...base, emojiReliable: false })).toBe(2);
    expect(deriveGlyphTier({ ...base, extendedBlocks: false })).toBe(1);
    expect(deriveGlyphTier({ ...base, ambiguousWide: true })).toBe(0);
    expect(deriveGlyphTier({ ...base, tier: 'D' })).toBe(0);
  });
});

describe('availablePixelModes()', () => {
  it('always offers cell mode', () => {
    expect(availablePixelModes(0, { ambiguousWide: false, sextants: true, octants: true })).toEqual(['cell']);
  });

  it('offers half and quadrant at G1 with narrow ambiguous glyphs', () => {
    expect(availablePixelModes(1, { ambiguousWide: false, sextants: false, octants: false })).toEqual(['cell', 'half', 'quadrant']);
    expect(availablePixelModes(1, { ambiguousWide: true, sextants: false, octants: false })).toEqual(['cell']);
  });

  it('adds sextants and octants where the terminal draws them', () => {
    expect(availablePixelModes(2, { ambiguousWide: false, sextants: true, octants: true })).toEqual(['cell', 'half', 'quadrant', 'sextant', 'octant']);
    expect(availablePixelModes(2, { ambiguousWide: false, sextants: true, octants: false })).toEqual(['cell', 'half', 'quadrant', 'sextant']);
  });

  it('keeps sextants and octants off below G2, so a G1 override is respected', () => {
    expect(availablePixelModes(1, { ambiguousWide: false, sextants: true, octants: true })).toEqual(['cell', 'half', 'quadrant']);
  });
});

describe('FRAME_BUDGETS', () => {
  it('keeps every budget internally consistent', () => {
    for (const b of Object.values(FRAME_BUDGETS)) {
      expect(b.fps).toBeLessThanOrEqual(b.maxFps);
      expect(b.bytesPerFrame).toBeLessThanOrEqual(b.hardCapBytes);
      expect(b.fps).toBeGreaterThan(0);
    }
  });

  it('matches the synthesis §3.8 numbers', () => {
    expect(FRAME_BUDGETS.gpu).toMatchObject({ fps: 30, maxFps: 60, bytesPerFrame: 64 * 1024 });
    expect(FRAME_BUDGETS.hubIdle.fps).toBeLessThanOrEqual(15);
    expect(FRAME_BUDGETS.hubIdle.bytesPerFrame).toBeLessThanOrEqual(4 * 1024);
    // DEC-13: no hidden-hub budget; an unfocused hub pauses its preview instead.
    expect(Object.keys(FRAME_BUDGETS)).not.toContain('hubHidden');
  });
});
