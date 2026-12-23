// Four in a Row's words and marks read on every built-in theme: the status line, the tally or the
// side panel, the column numbers on the stand and the title card, mid-round, after a win, a draw and
// in attract mode; on pixel terminals and on plain (letters) ones.
import { describe, expect, it } from 'vitest';
import type { GlyphTier, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { fourInARow } from './engine.js';
import { NEXT_DELAY, drainFiar, initFiar, stepFiar, type FiarGame } from './module-state.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [120, 40],
  [200, 60],
] as const;

function surface(width: number, height: number, glyphTier: GlyphTier = 1): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes: glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function played(cols: readonly number[], settle = 0): FiarGame {
  const st = initFiar(1, {});
  for (const c of cols) stepFiar(st, [{ player: st.turn, input: { kind: 'drop', col: c } }]);
  for (let i = 0; i < settle; i++) stepFiar(st, []);
  drainFiar(st);
  return st;
}

const DRAW_GAME = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6];

describe('four-in-a-row: contrast on every built-in theme', () => {
  const all: [string, FiarGame, RenderCtx['mode']][] = [
    ['empty', played([]), 'vs-ai'],
    ['mid-round', played([3, 3, 2, 4], 60), 'vs-ai'],
    ['bot thinking', played([3]), 'vs-ai'],
    ['won', played([0, 0, 1, 1, 2, 2, 3], NEXT_DELAY * 2), 'vs-ai'],
    ['draw', played(DRAW_GAME, 30), 'vs-ai'],
    ['attract', played([3, 4], 40), 'attract'],
  ];
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (play, end of round, attract, title card; pixels and letters)`, () => {
      for (const [w, h] of SIZES) {
        for (const tier of [1, 0] as const) {
          for (const [name, state, mode] of all) {
            const s = surface(w, h, tier);
            fourInARow.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h} G${tier}: ${describeViolations(bad)}`).toEqual([]);
          }
          const t = surface(w, h, tier);
          fourInARow.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card ${w}×${h} G${tier}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
    });
  }
});
