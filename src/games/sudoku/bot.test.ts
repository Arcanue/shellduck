import { describe, expect, it } from 'vitest';
import { runSimulation } from '../../engine/game/sim.js';
import { BOT_PACE, candidates, distance, planFor, stepToward, sudokuBot } from './bot.js';
import { sudoku } from './engine.js';
import { drainSudoku, initSudoku, stepSudoku, type SudokuGame } from './module-state.js';

const fresh = (diff: string, seed: number): SudokuGame => initSudoku(seed, { mode: 'solo', options: { difficulty: diff } });

describe('sudoku autopilot', () => {
  it('only ever plans a right digit, and finds singles before falling back', () => {
    for (const diff of ['easy', 'medium', 'hard']) {
      for (let seed = 1; seed <= 6; seed++) {
        const st = fresh(diff, seed);
        let fallbacks = 0;
        for (let guard = 0; guard < 81; guard++) {
          const p = planFor(st);
          if (p === undefined) break;
          expect(p.digit, `${diff} ${seed}`).toBe(st.solution[p.cell]);
          expect(st.values[p.cell]).toBe(0);
          if (p.how === 'naked') expect(candidates(st.values, p.cell)).toBe(1 << p.digit);
          if (p.how === 'fallback') fallbacks++;
          stepSudoku(st, [{ player: 0, input: { kind: 'select', cell: p.cell } }, { player: 0, input: { kind: 'digit', d: p.digit } }]);
          drainSudoku(st);
        }
        expect(st.phase, `${diff} ${seed}`).toBe('over');
        expect(st.mistakes).toBe(0);
        // Easy puzzles are all singles.
        if (diff === 'easy') expect(fallbacks).toBe(0);
      }
    }
  });

  it('walks the cursor the short way round, a cell at a time', () => {
    expect(distance(0, 8)).toBe(1);
    expect(distance(0, 80)).toBe(2);
    expect(stepToward(0, 8)).toEqual({ kind: 'move', dir: 'left' });
    expect(stepToward(0, 72)).toEqual({ kind: 'move', dir: 'up' });
    expect(stepToward(0, 9)).toEqual({ kind: 'move', dir: 'down' });
    expect(stepToward(0, 2)).toEqual({ kind: 'move', dir: 'right' });
  });

  it('paces itself by level and leaves notes mode, pause and a wrong full grid', () => {
    const st = fresh('easy', 3);
    st.sinceAction = BOT_PACE.hard - 1;
    expect(sudokuBot(st, 0, 'hard')).toBeNull();
    st.sinceAction = BOT_PACE.hard;
    expect(sudokuBot(st, 0, 'hard')).not.toBeNull();
    expect(sudokuBot(st, 0, 'easy')).toBeNull();
    st.notesMode = true;
    expect(sudokuBot(st, 0, 'hard')).toEqual({ kind: 'notes' });
    st.notesMode = false;
    st.paused = true;
    expect(sudokuBot(st, 0, 'hard')).toEqual({ kind: 'pause' });
    st.paused = false;
    // A full grid with one wrong digit: walk to it and erase it.
    const wrong = st.values.indexOf(0);
    for (let i = 0; i < 81; i++) if (st.values[i] === 0) st.values[i] = i === wrong ? (st.solution[i]! % 9) + 1 : st.solution[i]!;
    st.cursor = wrong;
    expect(sudokuBot(st, 0, 'hard')).toEqual({ kind: 'clear' });
  });

  it('solves every difficulty as an attract bot without a mistake', () => {
    for (const diff of ['easy', 'medium', 'hard', 'expert']) {
      const r = runSimulation({ game: sudoku, seed: 77, steps: 30 * 120, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }], mode: 'attract', options: { difficulty: diff } } });
      const won = r.events.filter(({ event: e }) => e.type === 'result' && e.outcome === 'win');
      expect(won.length, diff).toBeGreaterThanOrEqual(1);
      expect(r.events.some(({ event: e }) => e.type === 'stat' && e.key === 'mistakes')).toBe(false);
    }
  });
});
