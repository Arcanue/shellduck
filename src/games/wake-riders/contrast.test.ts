// Wake Riders' words and marks read on every built-in theme (GM-09): the HUD in the frame, the
// cards, the banners and the title card, on every screen of the game, at hub sizes, in colour and
// without.
import { describe, expect, it } from 'vitest';

import type { RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { wakeRiders } from './engine.js';
import { shownStates } from './render-states.js';

/** Play views: the smallest the game takes, 80×24, 120×40, 160×48 and 200×60 windows. */
const SIZES = [
  [56, 18],
  [77, 23],
  [117, 39],
  [157, 47],
  [197, 59],
] as const;

function surface(width: number, height: number, colorDepth: 'truecolor' | '256' | '16' | 'mono', glyphTier: 0 | 1 = 1): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes: glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'], colorDepth }, measure: defaultMeasure });
}

describe('wake riders: contrast on every built-in theme', () => {
  const all = shownStates();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 on every screen and the title card`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          for (const menuOpen of [false, true]) {
            const s = surface(w, h, 'truecolor');
            wakeRiders.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, menuOpen, quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h}${menuOpen ? ' (menu open)' : ''}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
        const t = surface(w, h, 'truecolor');
        wakeRiders.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }

  it('holds on 16 colours and on a terminal that draws no half blocks (ASCII), on every theme', () => {
    for (const theme of BUILTIN_THEMES) {
      for (const [w, h] of [SIZES[1], SIZES[2]]) {
        for (const [name, state, mode] of all) {
          for (const [depth, tier] of [
            ['16', 1],
            ['256', 0],
          ] as const) {
            const s = surface(w, h, depth, tier);
            wakeRiders.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode });
            const bad = contrastViolations(s);
            expect(bad, `${theme.id} ${name} ${w}×${h} ${depth} tier ${tier}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
      }
    }
  });
});
