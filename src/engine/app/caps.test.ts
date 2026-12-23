import { describe, expect, it } from 'vitest';
import type { ControlsSpec, TerminalCaps } from '../contracts/index.js';
import { inputCapsOf, measureUnicodeOf, surfaceCapsOf, wantsLook } from './caps.js';
import { headlessBenchCaps } from './bench.js';

const ghostty: TerminalCaps = headlessBenchCaps('darwin');

describe('caps adapters', () => {
  it('gives the surface its drawing caps', () => {
    const caps: TerminalCaps = { ...ghostty, cellPx: { width: 9, height: 18 } };
    expect(surfaceCapsOf(caps)).toEqual({ glyphTier: caps.glyphTier, pixelModes: caps.pixelModes, colorDepth: caps.colorDepth, cellPx: { width: 9, height: 18 } });
    expect(surfaceCapsOf({ ...ghostty, cellPx: undefined } as unknown as TerminalCaps)).not.toHaveProperty('cellPx');
  });

  it('gives games what they may adapt controls to', () => {
    const input = inputCapsOf(ghostty);
    expect(input.releaseEvents).toBe(ghostty.keyboard.releaseEvents);
    expect(input.mouse).toBe(ghostty.mouse.sgr);
    // Hover costs bytes: most games get clicks and drags only.
    expect(input.mouseMotion).toBe(false);
    expect(input.mousePixels).toBe(false);
  });

  it('reports motion, in pixels where the terminal can and the cell size is known, to a game whose view the mouse turns', () => {
    const caps: TerminalCaps = { ...ghostty, mouse: { ...ghostty.mouse, pixels: true }, cellPx: { width: 10, height: 20 } };
    expect(inputCapsOf(caps, { look: true })).toMatchObject({ mouseMotion: true, mousePixels: true, cellPx: { width: 10, height: 20 } });
    expect(inputCapsOf(caps)).toMatchObject({ mouseMotion: false, mousePixels: false });
    // Without pixels it still looks, by cells; without motion reports it cannot.
    expect(inputCapsOf({ ...caps, mouse: { ...caps.mouse, pixels: false } }, { look: true })).toMatchObject({ mouseMotion: true, mousePixels: false });
    expect(inputCapsOf({ ...caps, cellPx: undefined } as unknown as TerminalCaps, { look: true })).toMatchObject({ mouseMotion: true, mousePixels: false });
    expect(inputCapsOf({ ...caps, mouse: { ...caps.mouse, motion: false } }, { look: true })).toMatchObject({ mouse: true, mouseMotion: false, mousePixels: false });
    // The player switched the mouse off: the game says its keys.
    expect(inputCapsOf(caps, { look: true, mouse: false })).toMatchObject({ mouse: false, mouseMotion: false, mousePixels: false });
  });

  it('knows a game whose view the mouse turns', () => {
    const actions = { up: 'a', down: 'b', left: 'c', right: 'd' };
    expect(wantsLook({})).toBe(false);
    expect(wantsLook({ controls: { schemes: ['hold'], actions, mouse: { clickToMove: true } } as ControlsSpec })).toBe(false);
    expect(wantsLook({ controls: { schemes: ['hold'], actions, mouse: { look: 'sideways' } } as ControlsSpec })).toBe(true);
  });

  it('picks the Unicode findings measurement depends on', () => {
    expect(Object.keys(measureUnicodeOf(ghostty)).sort()).toEqual(['ambiguousWide', 'emojiWide', 'vs16Wide', 'zwjJoined']);
  });
});
