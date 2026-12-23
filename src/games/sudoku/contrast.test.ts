// Sudoku's words and marks read on every built-in theme: givens, your digits, hinted and wrong
// digits, pencil marks, the cursor, the pad, the panel and HUD, the status row, the menu, the pause
// cover, a solved grid and the title card, at G1 and G0.
import { describe, expect, it } from 'vitest';
import type { GlyphTier, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { sudoku } from './engine.js';
import { WIN_ANIM, drainSudoku, initSudoku, stepSudoku, type SudokuGame, type SudokuInput } from './module-state.js';

const SIZES = [
  [80, 24],
  [120, 40],
  [200, 60],
  [44, 16],
] as const;

function surface(width: number, height: number, glyphTier: GlyphTier): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes: glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function play(diff: string, ...inputs: SudokuInput[]): SudokuGame {
  const st = initSudoku(6, { mode: 'solo', options: { difficulty: diff, hints: 3 } });
  for (const input of inputs) stepSudoku(st, [{ player: 0, input }]);
  drainSudoku(st);
  return st;
}

function busy(): SudokuGame {
  const st = play('medium');
  const open = st.values.flatMap((v, i) => (v === 0 ? [i] : []));
  const moves: SudokuInput[] = [];
  moves.push({ kind: 'select', cell: open[0]! }, { kind: 'digit', d: st.solution[open[0]!]! });
  moves.push({ kind: 'select', cell: open[1]! }, { kind: 'digit', d: (st.solution[open[1]!]! % 9) + 1 });
  moves.push({ kind: 'select', cell: open[2]! }, { kind: 'note', d: 1 }, { kind: 'note', d: 5 }, { kind: 'note', d: 9 });
  moves.push({ kind: 'select', cell: open[3]! }, { kind: 'hint' });
  moves.push({ kind: 'select', cell: open[0]! });
  for (const m of moves) stepSudoku(st, [{ player: 0, input: m }]);
  drainSudoku(st);
  return st;
}

function solved(): SudokuGame {
  const st = play('easy');
  for (let i = 0; i < 81; i++) if (st.values[i] === 0) stepSudoku(st, [{ player: 0, input: { kind: 'select', cell: i } }, { player: 0, input: { kind: 'digit', d: st.solution[i]! } }]);
  for (let i = 0; i < 8; i++) stepSudoku(st, []);
  drainSudoku(st);
  return st;
}

function states(): [string, SudokuGame, RenderCtx['mode']][] {
  const late = solved();
  for (let i = 0; i < WIN_ANIM * 2; i++) stepSudoku(late, []);
  return [
    ['menu', initSudoku(1, { mode: 'solo' }), 'solo'],
    ['fresh', play('easy'), 'solo'],
    ['busy', busy(), 'solo'],
    ['notes mode', play('hard', { kind: 'notes' }), 'solo'],
    ['hidden mistakes', play('easy', { kind: 'mistakes' }), 'solo'],
    ['paused', play('easy', { kind: 'pause' }), 'solo'],
    ['solved', solved(), 'solo'],
    ['solved late', late, 'solo'],
    ['attract', busy(), 'attract'],
  ];
}

describe('sudoku: contrast on every built-in theme', () => {
  const all = states();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (menu, play, notes, pause, solved, attract, title card)`, () => {
      for (const tier of [1, 0] as const) {
        for (const [w, h] of SIZES) {
          for (const [name, state, mode] of all) {
            const s = surface(w, h, tier);
            sudoku.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} G${tier} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
          }
          const t = surface(w, h, tier);
          sudoku.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card G${tier} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
    });
  }
});
