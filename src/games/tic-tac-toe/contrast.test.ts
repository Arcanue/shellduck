// Tic-Tac-Toe's words and marks read on every built-in theme (GM-09): the cell digits, the seat
// names and tally, the status line and the title card, mid-round, after a win, a draw and in attract.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { ticTacToe } from './engine.js';
import { NEXT_DELAY, drainTtt, initTtt, stepTtt, type TttGame } from './module-state.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [117, 39],
  [160, 48],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function played(cells: readonly number[], settle = 0): TttGame {
  const st = initTtt(1, {});
  for (const c of cells) stepTtt(st, [{ player: st.turn, input: { kind: 'place', cell: c } }]);
  for (let i = 0; i < settle; i++) stepTtt(st, []);
  drainTtt(st);
  return st;
}

describe('tic-tac-toe: contrast on every built-in theme', () => {
  const all: [string, TttGame, RenderCtx['mode']][] = [
    ['empty', played([]), 'vs-ai'],
    ['mid-round', played([4, 0, 8]), 'vs-ai'],
    ['won', played([0, 3, 1, 4, 2], NEXT_DELAY * 2), 'vs-ai'],
    ['draw', played([0, 4, 8, 1, 7, 6, 2, 5, 3]), 'vs-ai'],
    ['attract', played([4, 0]), 'attract'],
  ];
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (play, end of round, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          const s = surface(w, h);
          ticTacToe.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
          const bad = contrastViolations(s);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
        const t = surface(w, h);
        ticTacToe.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
