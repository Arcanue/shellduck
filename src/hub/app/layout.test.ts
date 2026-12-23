import { describe, expect, it } from 'vitest';

import { playLayout } from '../../engine/index.js';
import { playViewLayout } from './layout.js';

describe('playViewLayout (O4)', () => {
  it('is the engine playLayout for the strip and the panel', () => {
    for (const size of [{ width: 80, height: 24 }, { width: 120, height: 36 }, { width: 160, height: 48 }]) {
      expect(playViewLayout(size, 'strip')).toEqual(playLayout(size, 'collapsed', { width: 40, height: 16 }, { hints: true }));
      expect(playViewLayout(size, 'panel')).toEqual(playLayout(size, 'expanded', { width: 40, height: 16 }, { hints: true }));
    }
  });

  it('gives the whole width to the game when hidden, with a hint row when it fits', () => {
    const l = playViewLayout({ width: 120, height: 36 }, 'hidden');
    expect(l.viewport).toEqual({ x: 0, y: 0, width: 120, height: 35 });
    expect(l.hints).toEqual({ x: 0, y: 35, width: 120, height: 1 });
    expect(l.sidebar).toBeUndefined();
    expect(playViewLayout({ width: 60, height: 16 }, 'hidden').hints).toBeUndefined();
  });

  it('keeps the viewport, the sidebar and the hints apart and inside the window', () => {
    for (const pref of ['strip', 'panel', 'hidden'] as const) {
      for (const size of [{ width: 60, height: 20 }, { width: 80, height: 24 }, { width: 133, height: 41 }, { width: 200, height: 60 }]) {
        const l = playViewLayout(size, pref);
        const v = l.viewport;
        expect([v.x, v.y].every((n) => n >= 0) && v.x + v.width <= size.width && v.y + v.height <= size.height).toBe(true);
        if (l.sidebar !== undefined) expect(l.sidebar.x).toBeGreaterThanOrEqual(l.viewport.x + l.viewport.width);
        if (l.hints !== undefined) expect(l.hints.y).toBeGreaterThanOrEqual(l.viewport.y + l.viewport.height);
      }
    }
  });
});
