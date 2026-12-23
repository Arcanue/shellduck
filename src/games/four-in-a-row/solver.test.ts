import { describe, expect, it } from 'vitest';
import type { BotLevel } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { SLICE, SPECS, ATTRACT_SLICE, chooseCol, clearSearchMemo, fiarBot, searchAt, searchNow, stepsForBudget, thinkFrames, winningCol } from './bot.js';
import { fourInARow } from './engine.js';
import { COLS, drop, emptyBoard, findWin, type Board } from './logic.js';
import { MAX_THINK, drainFiar, initFiar, stepFiar } from './module-state.js';
import { CELLS, ORDER, Position, Search, WIN_SURE } from './solver.js';

const at = (r: number, c: number) => r * COLS + c;
function put(cells: [number, number, 1 | 2][]): Board {
  const b = emptyBoard();
  for (const [r, c, p] of cells) b[at(r, c)] = p;
  return b;
}

describe('incremental position', () => {
  it('spots wins as the fourth disc lands and undoes back to the same evaluation', () => {
    const pos = new Position(emptyBoard());
    expect(pos.score).toBe(0);
    for (const c of [0, 1, 2]) expect(pos.play(c, 0)).toBe(false);
    const before = pos.score;
    expect(pos.play(3, 0)).toBe(true);
    pos.undo(3);
    expect(pos.score).toBe(before);
    for (const c of [2, 1, 0]) pos.undo(c);
    expect(pos.score).toBe(0);
    expect(pos.discs).toBe(0);
  });

  it('rebuilds from a board the same as playing it', () => {
    let b = emptyBoard();
    const moves = [3, 3, 2, 4, 4, 5, 1];
    const played = new Position(emptyBoard());
    moves.forEach((c, k) => {
      b = drop(b, c, k % 2 === 0 ? 1 : 2);
      played.play(c, k % 2);
    });
    const built = new Position(b);
    expect(built.score).toBe(played.score);
    expect([...built.heights]).toEqual([...played.heights]);
    expect([...built.cells]).toEqual(b);
  });
});

describe('node-budgeted search', () => {
  const spec = { maxDepth: 9, budget: 150_000, exact: false } as const;

  it('gives the same result however the work is sliced', () => {
    const b = put([
      [5, 3, 1],
      [4, 3, 2],
      [5, 2, 1],
    ]);
    const whole = new Search(b, 1, spec).finish();
    for (const slice of [1, 97, 1000, 8000]) {
      const s = new Search(b, 1, spec);
      let n = 0;
      while (!s.advance(++n * slice)) {
        /* one slice per loop */
      }
      expect(s.value, `slice ${slice}`).toEqual(whole);
    }
    expect(whole.nodes).toBeLessThanOrEqual(spec.budget);
  });

  it('stops at its node budget and keeps the last finished depth', () => {
    const small = new Search(emptyBoard(), 0, { maxDepth: 20, budget: 5_000, exact: false }).finish();
    expect(small.nodes).toBeLessThanOrEqual(5_000);
    expect(small.depth).toBeGreaterThanOrEqual(3);
    expect(small.depth).toBeLessThan(20);
    // Same budget, same answer: no clock anywhere.
    expect(new Search(emptyBoard(), 0, { maxDepth: 20, budget: 5_000, exact: false }).finish()).toEqual(small);
  });

  it('opens in the centre and leaves the board untouched', () => {
    const b = emptyBoard();
    expect(searchNow(b, 0, SPECS.play.hard).col).toBe(3);
    expect(b.every((v) => v === 0)).toBe(true);
  });

  it('finds an immediate win, blocks an immediate loss, and sees a forced win two moves out', () => {
    const win = put([
      [5, 0, 2],
      [5, 1, 2],
      [5, 2, 2],
      [5, 5, 1],
      [4, 5, 1],
      [3, 5, 1],
    ]);
    for (const level of ['easy', 'normal', 'hard'] as const) expect(searchNow(win, 1, SPECS.play[level]).col).toBe(3);
    const block = put([
      [5, 0, 1],
      [5, 1, 1],
      [5, 2, 1],
      [5, 6, 2],
      [4, 6, 2],
    ]);
    for (const level of ['normal', 'hard'] as const) expect(searchNow(block, 1, SPECS.play[level]).col).toBe(3);
    // Cream to move with an open three on the floor (cols 2-4): either end wins next move.
    const open = put([
      [5, 2, 1],
      [5, 3, 1],
      [4, 3, 2],
      [4, 2, 2],
    ]);
    const r = searchNow(open, 0, SPECS.play.hard);
    expect([1, 4]).toContain(r.col);
    expect(r.moves.find((m) => m.col === r.col)!.score).toBeGreaterThanOrEqual(WIN_SURE);
  });

  it('hands back no move on a full board', () => {
    const full = new Array<number>(CELLS).fill(1);
    const r = searchNow(full, 0, SPECS.play.hard);
    expect(r.col).toBe(-1);
    expect(ORDER).toHaveLength(7);
  });
});

describe('bot', () => {
  it('fits every level’s search inside its think window, in play and in previews', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      expect(stepsForBudget(SPECS.play[level], SLICE)).toBeLessThanOrEqual(MAX_THINK);
      expect(stepsForBudget(SPECS.attract[level], ATTRACT_SLICE)).toBeLessThanOrEqual(MAX_THINK);
    }
  });

  it('spends at most one slice of nodes per step of its turn', () => {
    const st = initFiar(4, {});
    stepFiar(st, [{ player: 0, input: { kind: 'drop', col: 3 } }]);
    const s = new Search(st.board, 1, SPECS.play.hard);
    let prev = 0;
    for (let t = 0; t < MAX_THINK && !s.done; t++) {
      s.advance((t + 1) * SLICE);
      expect(s.nodes - prev).toBeLessThanOrEqual(SLICE);
      prev = s.nodes;
    }
    expect(s.done).toBe(true);
    // Through the bot's own entry point: nothing is ready on the first step of a hard turn.
    clearSearchMemo();
    expect(searchAt(st, 1, 'hard', 0)).toBeUndefined();
  });

  it('plays the same column in the same position whatever is cached, and moves on the same step', () => {
    const level: BotLevel = 'hard';
    const moveStep = (warm: boolean): [number, number] => {
      clearSearchMemo();
      const st = initFiar(8, {});
      stepFiar(st, [{ player: 0, input: { kind: 'drop', col: 2 } }]);
      drainFiar(st);
      if (warm) searchNow(st.board, 1, SPECS.play.hard);
      if (warm) searchAt(st, 1, level, 200);
      const rng = createRng(1);
      for (let i = 0; i < 200; i++) {
        const input = fiarBot(st, 1, level, rng);
        if (input !== null) return [input.kind === 'drop' ? input.col : -1, st.turnFrames];
        stepFiar(st, []);
      }
      return [-1, -1];
    };
    const cold = moveStep(false);
    expect(cold[0]).toBeGreaterThanOrEqual(0);
    expect(moveStep(true)).toEqual(cold);
    expect(cold[1]).toBeLessThanOrEqual(MAX_THINK);
  });

  it('waits out its think pause and leaves the next round to people', () => {
    const st = initFiar(4, {});
    stepFiar(st, [{ player: 0, input: { kind: 'drop', col: 3 } }]);
    const rng = createRng(1);
    expect(fiarBot(st, 0, 'hard', rng)).toBeNull();
    expect(fiarBot(st, 1, 'easy', rng)).toBeNull();
    const wait = thinkFrames(st, 'easy');
    while (st.turnFrames < wait) stepFiar(st, []);
    expect(fiarBot(st, 1, 'easy', rng)).toMatchObject({ kind: 'drop' });
    const done = initFiar(4, {});
    for (const c of [0, 0, 1, 1, 2, 2, 3]) stepFiar(done, [{ player: done.turn, input: { kind: 'drop', col: c } }]);
    for (let i = 0; i < 200; i++) stepFiar(done, []);
    expect(fiarBot(done, 1, 'hard', rng)).toBeNull();
  });

  it('normal always takes a win and blocks; easy sometimes misses', () => {
    const b = put([
      [5, 0, 1],
      [5, 1, 1],
      [5, 2, 1],
      [5, 6, 2],
      [4, 6, 2],
    ]);
    const res = searchNow(b, 1, SPECS.play.normal);
    for (let s = 0; s < 30; s++) expect(chooseCol(b, 1, 'normal', res, createRng(s))).toBe(3);
    expect(winningCol(b, 0)).toBe(3);
    const easy = searchNow(b, 1, SPECS.play.easy);
    const picks = new Set(Array.from({ length: 60 }, (_, s) => chooseCol(b, 1, 'easy', easy, createRng(s))));
    expect(picks.size).toBeGreaterThan(1);
  });

  it('hard beats easy, and hard against hard does not lose to itself one-sidedly', () => {
    const run = (a: BotLevel, b: BotLevel, mode: 'attract' | 'vs-ai', steps: number) =>
      runSimulation({
        game: fourInARow,
        seed: 3,
        steps,
        opts: {
          seats: [
            { kind: 'bot', name: 'A', level: a },
            { kind: 'bot', name: 'B', level: b },
          ],
          mode,
        },
      }).state;
    const he = run('hard', 'easy', 'attract', 30 * 180);
    expect(he.tally[0]).toBeGreaterThan(he.tally[1] * 3);
    const eh = run('easy', 'hard', 'attract', 30 * 180);
    expect(eh.tally[1]).toBeGreaterThan(eh.tally[0] * 3);
    // A full-budget round reaches an end and the result names a real winner or a full board.
    const hh = run('hard', 'hard', 'vs-ai', 30 * 60);
    expect(hh.phase).toBe('over');
    expect(hh.winner === -1 || findWin(hh.board) !== null).toBe(true);
  });
});
