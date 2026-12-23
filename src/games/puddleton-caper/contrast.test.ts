// The words read on every built-in theme: 4.5:1 for text and 3:1 for glyphs, every screen, hub sizes.
import { describe, expect, it } from 'vitest';
import type { RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { puddletonCaper } from './engine.js';
import { DEV } from './surface-render.js';
import { scenes } from './test-bench.js';

const SIZES = [
  [60, 18],
  [80, 23],
  [120, 35],
  [160, 47],
] as const;

function surface(width: number, height: number, colorDepth: 'truecolor' | '256'): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth }, measure: defaultMeasure });
}

describe('puddleton-caper: contrast on every built-in theme', { timeout: 60_000 }, () => {
  const all = scenes();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: every screen, the debug HUD, the title card`, () => {
      for (const depth of ['truecolor', '256'] as const) {
        for (const [w, h] of SIZES) {
          for (const [name, state] of all) {
            const s = surface(w, h, depth);
            puddletonCaper.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'solo', quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h} ${depth}: ${describeViolations(bad)}`).toEqual([]);
          }
          const t = surface(w, h, depth);
          puddletonCaper.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card ${w}×${h} ${depth}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
      DEV.debugHud = true;
      try {
        const s = surface(100, 30, 'truecolor');
        puddletonCaper.render(all[2]![1], s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'solo' });
        expect(contrastViolations(s)).toEqual([]);
      } finally {
        DEV.debugHud = false;
      }
    });
  }
});
