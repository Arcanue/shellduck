import { describe, expect, it } from 'vitest';
import type { BotLevel, GameEvent, InputEvent, SeatInput } from '../../engine/contracts/index.js';
import { createRng, validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { chooseCell, thinkFrames, tttBot } from './bot.js';
import { ticTacToe } from './engine.js';
import { TTT_GOLDEN, checkGolden } from './golden.js';
import { TTT_META } from './meta.js';
import { TTT_KEYMAP, isTttInput } from './module-keymap.js';
import { deserializeTtt, serializeTtt } from './module-save.js';
import { baseXpFor } from '../../engine/game/events.js';
import { CUE, MAX_THINK, NEXT_DELAY, TTT_XP, drainTtt, initTtt, stepTtt, tttIdle, tttXp, type TttGame, type TttInput } from './module-state.js';
import { emptyCells, lineWinner, rankMoves, solve } from './solver.js';
import { cellRect, tttLayout } from './surface-layout.js';

const by = (player: number, input: TttInput): SeatInput<TttInput>[] => [{ player, input }];

/** Plays `cells` alternately from the starter, draining events. */
function play(st: TttGame, cells: readonly number[]): GameEvent[] {
  const out: GameEvent[] = [];
  for (const c of cells) {
    stepTtt(st, by(st.turn, { kind: 'place', cell: c }));
    out.push(...drainTtt(st));
  }
  return out;
}

describe('tic-tac-toe module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(ticTacToe)).toEqual([]);
    expect(ticTacToe.meta).toBe(TTT_META);
    expect(ticTacToe.meta.pacing).toBe('turn-based');
    for (const cue of ticTacToe.events?.cues ?? []) expect(ticTacToe.events?.cueFallbacks?.[cue], cue).toBeDefined();
  });

  it('only lets the seat to move place, and only on empty cells', () => {
    const st = initTtt(1, {});
    stepTtt(st, by(1, { kind: 'place', cell: 0 }));
    expect(st.board[0]).toBe(-1);
    stepTtt(st, by(0, { kind: 'place', cell: 0 }));
    expect(st.board[0]).toBe(0);
    expect(st.turn).toBe(1);
    drainTtt(st);
    stepTtt(st, by(1, { kind: 'place', cell: 0 }));
    expect(drainTtt(st)).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.6 });
    expect(st.turn).toBe(1);
    stepTtt(st, by(1, { kind: 'place', cell: 9 }));
    stepTtt(st, by(7, { kind: 'place', cell: 3 }));
    expect(st.moves).toBe(1);
  });

  it('ends a round on three in a row with one result naming the winning seat', () => {
    const st = initTtt(1, {});
    const ev = play(st, [0, 3, 1, 4, 2]);
    expect(st.phase).toBe('over');
    expect(st.winner).toBe(0);
    expect(st.line).toEqual([0, 1, 2]);
    expect(st.tally).toEqual([1, 0, 0]);
    const results = ev.filter((e) => e.type === 'result');
    expect(results).toEqual([{ type: 'result', outcome: 'win', winner: 0, stats: { round: 1, moves: 5 } }]);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.line });
    expect(ev).toContainEqual({ type: 'score', player: 0, score: 1 });
    // No moves after the end.
    stepTtt(st, by(1, { kind: 'confirm' }));
    expect(st.board.filter((v) => v === 1)).toHaveLength(2);
  });

  // GM-12: Tic-Tac-Toe had no xpFor, so a lost round earned the generic 0 and a win the generic 20.
  it('gives base XP by how the round went for the local seat, and none for an abandoned round', () => {
    const won = { type: 'result', outcome: 'win', winner: 0, stats: { round: 1, moves: 5 } } as const;
    const lost = { type: 'result', outcome: 'win', winner: 1, stats: { round: 1, moves: 6 } } as const;
    const draw = { type: 'result', outcome: 'draw', stats: { round: 1, moves: 9 } } as const;
    expect(ticTacToe.events?.xpFor).toBe(tttXp);
    expect(baseXpFor(ticTacToe, won, 0)).toBe(TTT_XP.win);
    expect(baseXpFor(ticTacToe, lost, 0)).toBe(TTT_XP.loss);
    expect(baseXpFor(ticTacToe, won, 1)).toBe(TTT_XP.loss);
    expect(baseXpFor(ticTacToe, lost, 1)).toBe(TTT_XP.win);
    expect(baseXpFor(ticTacToe, draw, 0)).toBe(TTT_XP.draw);
    expect(baseXpFor(ticTacToe, { type: 'result', outcome: 'abandoned', stats: { round: 1, moves: 3 } }, 0)).toBe(0);
    expect(tttXp({ type: 'result', outcome: 'loss' })).toBe(TTT_XP.loss);
    expect(TTT_XP.win).toBeGreaterThan(TTT_XP.draw);
    expect(TTT_XP.draw).toBeGreaterThan(TTT_XP.loss);
    expect(TTT_XP.loss).toBeGreaterThan(0);
    // A real round's result, from the step.
    const st = initTtt(1, {});
    const ev = play(st, [0, 3, 1, 4, 2]);
    const result = ev.find((e) => e.type === 'result');
    expect(result).toBeDefined();
    expect(baseXpFor(ticTacToe, result as typeof won, 0)).toBe(TTT_XP.win);
  });

  it('calls a full board without a line a draw', () => {
    const st = initTtt(1, {});
    const ev = play(st, [0, 4, 8, 1, 7, 6, 2, 5, 3]);
    expect(st.phase).toBe('over');
    expect(st.winner).toBe(-1);
    expect(ev.filter((e) => e.type === 'result')).toEqual([{ type: 'result', outcome: 'draw', stats: { round: 1, moves: 9 } }]);
    expect(ev).toContainEqual({ type: 'achievement', id: 'stalemate' });
    expect(st.tally).toEqual([0, 0, 1]);
  });

  it('starts the next round after a short pause, with the other seat starting', () => {
    const st = initTtt(1, {});
    play(st, [0, 3, 1, 4, 2]);
    stepTtt(st, by(0, { kind: 'next' }));
    expect(st.phase).toBe('over');
    while (st.overFrames < NEXT_DELAY) stepTtt(st, []);
    stepTtt(st, by(1, { kind: 'confirm' }));
    expect(st.phase).toBe('play');
    expect(st.round).toBe(1);
    expect(st.turn).toBe(1);
    expect(st.board.every((v) => v === -1)).toBe(true);
    expect(st.tally).toEqual([1, 0, 0]);
  });

  it('moves the cursor with wraparound and places at it on confirm', () => {
    const st = initTtt(1, {});
    stepTtt(st, by(0, { kind: 'move', dir: 'up' }));
    stepTtt(st, by(0, { kind: 'move', dir: 'up' }));
    expect(st.cursor[0]).toBe(7);
    stepTtt(st, by(0, { kind: 'move', dir: 'right' }));
    stepTtt(st, by(0, { kind: 'move', dir: 'right' }));
    expect(st.cursor[0]).toBe(6);
    stepTtt(st, by(0, { kind: 'confirm' }));
    expect(st.board[6]).toBe(0);
  });

  it("idles on a person's turn once the animation is done, never in attract mode", () => {
    const st = initTtt(1, {});
    expect(tttIdle(st)).toBe(false);
    for (let i = 0; i <= MAX_THINK + 2; i++) stepTtt(st, []);
    expect(tttIdle(st)).toBe(true);
    stepTtt(st, by(0, { kind: 'place', cell: 4 }));
    expect(tttIdle(st)).toBe(false);
    expect(tttIdle(initTtt(1, { mode: 'attract' }))).toBe(false);
  });

  it('is deterministic over many bot rounds', () => {
    const seats = [
      { kind: 'bot' as const, name: 'X', level: 'normal' as const },
      { kind: 'bot' as const, name: 'O', level: 'easy' as const },
    ];
    expect(checkDeterminism({ game: ticTacToe, seed: 5, steps: 60 * 30, opts: { seats, mode: 'attract' } })).toEqual({ ok: true });
  });

  it('replays the golden matches to their pinned hashes', () => {
    for (const run of TTT_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
  });
});

describe('solver and bot', () => {
  it('values the empty board a draw and finds immediate wins', () => {
    expect(solve([-1, -1, -1, -1, -1, -1, -1, -1, -1], 0)).toBe(0);
    const ranked = rankMoves([0, 0, -1, 1, 1, -1, -1, -1, -1], 0);
    expect(ranked[0]).toEqual({ cell: 2, score: 10 + 4 });
    expect(lineWinner([1, 1, 1, -1, -1, -1, -1, -1, -1])?.seat).toBe(1);
    expect(emptyCells([0, -1, 1, -1, -1, -1, -1, -1, 0])).toEqual([1, 3, 4, 5, 6, 7]);
  });

  /** Every game the opponent could play against hard: the bot must never lose. */
  function exhaust(board: number[], turn: number, botSeat: number, rngSeed: number): number {
    const w = lineWinner(board);
    if (w !== undefined) return w.seat === botSeat ? 0 : 1;
    if (emptyCells(board).length === 0) return 0;
    if (turn === botSeat) {
      const cell = chooseCell(board, botSeat, 'hard', createRng(rngSeed))!;
      const b = [...board];
      b[cell] = turn;
      return exhaust(b, 1 - turn, botSeat, rngSeed + 1);
    }
    let losses = 0;
    for (const c of emptyCells(board)) {
      const b = [...board];
      b[c] = turn;
      losses += exhaust(b, 1 - turn, botSeat, rngSeed * 31 + c);
    }
    return losses;
  }

  it('never loses at hard, against every possible opponent, moving first or second', () => {
    const empty = [-1, -1, -1, -1, -1, -1, -1, -1, -1];
    for (const seed of [1, 2, 3]) {
      expect(exhaust([...empty], 0, 0, seed)).toBe(0);
      expect(exhaust([...empty], 0, 1, seed)).toBe(0);
    }
  });

  it('normal always takes a win and blocks a loss; easy sometimes misses', () => {
    const board = [0, 0, -1, 1, 1, -1, -1, -1, -1];
    for (let s = 0; s < 20; s++) expect(chooseCell(board, 0, 'normal', createRng(s))).toBe(2);
    const block = [1, 1, -1, 0, -1, -1, 0, -1, -1];
    for (let s = 0; s < 20; s++) expect(chooseCell(block, 0, 'normal', createRng(s))).toBe(2);
    const picks = new Set(Array.from({ length: 40 }, (_, s) => chooseCell(board, 0, 'easy', createRng(s))));
    expect(picks.size).toBeGreaterThan(1);
  });

  it('thinks for a moment on its turn, then places; leaves the next round to people', () => {
    const st = initTtt(4, {});
    stepTtt(st, by(0, { kind: 'place', cell: 4 }));
    const rng = createRng(1);
    expect(tttBot(st, 0, 'hard', rng)).toBeNull();
    expect(tttBot(st, 1, 'hard', rng)).toBeNull();
    const wait = thinkFrames(st, 'hard');
    expect(wait).toBeLessThanOrEqual(MAX_THINK);
    while (st.turnFrames < wait) stepTtt(st, []);
    expect(tttBot(st, 1, 'hard', rng)).toMatchObject({ kind: 'place' });
    const done = initTtt(4, {});
    play(done, [0, 3, 1, 4, 2]);
    for (let i = 0; i < 200; i++) stepTtt(done, []);
    expect(tttBot(done, 1, 'hard', rng)).toBeNull();
  });

  it('hard against hard always draws; hard beats easy over time', () => {
    const run = (a: BotLevel, b: BotLevel) =>
      runSimulation({
        game: ticTacToe,
        seed: 3,
        steps: 30 * 120,
        opts: {
          seats: [
            { kind: 'bot', name: 'X', level: a },
            { kind: 'bot', name: 'O', level: b },
          ],
          mode: 'attract',
        },
      }).state.tally;
    const hh = run('hard', 'hard');
    expect(hh[0] + hh[1]).toBe(0);
    expect(hh[2]).toBeGreaterThan(5);
    const he = run('hard', 'easy');
    expect(he[1]).toBe(0);
    expect(he[0]).toBeGreaterThan(2);
  });
});

describe('agent seats', () => {
  it('lists legal moves best first, only on that seat’s turn', () => {
    const st = initTtt(1, {});
    play(st, [0, 3, 1]);
    expect(ticTacToe.candidates!(st, 0)).toEqual([]);
    const c = ticTacToe.candidates!(st, 1);
    expect(c.length).toBe(6);
    expect(c[0]).toMatchObject({ id: 'cell-3', label: 'Top right (3)', input: { kind: 'place', cell: 2 } });
    for (const x of c) expect(Math.abs(x.score)).toBeLessThanOrEqual(1);
  });

  it('describes the position in text', () => {
    const st = initTtt(1, {});
    play(st, [4, 0]);
    const text = ticTacToe.publicState!(st, 0);
    expect(text).toContain('You play X');
    expect(text).toContain(' O | 2 | 3');
    expect(text).toContain(' 4 | X | 6');
    expect(text).toContain('It is your turn (X).');
    expect(text).toContain('Rounds won: X 0, O 0, draws 0.');
  });
});

describe('input', () => {
  const feed = (ev: InputEvent, view = { width: 77, height: 23 }) => ticTacToe.input(ev, { actions: fakeTracker([TTT_KEYMAP]).feed(ev), view } as never);

  it('maps arrows, Enter, digits and the keypad', () => {
    expect(feed(key('left'))).toEqual({ kind: 'move', dir: 'left' });
    expect(feed(key('k'))).toEqual({ kind: 'move', dir: 'up' });
    expect(feed(key('enter'))).toEqual({ kind: 'confirm' });
    expect(feed(key('space'))).toEqual({ kind: 'confirm' });
    expect(feed(key('1'))).toEqual({ kind: 'place', cell: 0 });
    expect(feed(key('9'))).toEqual({ kind: 'place', cell: 8 });
    expect(feed(key('kp7'))).toEqual({ kind: 'place', cell: 0 });
    expect(feed(key('kp3'))).toEqual({ kind: 'place', cell: 8 });
    expect(feed(key('q'))).toBeNull();
  });

  it('places on a clicked cell', () => {
    const lay = tttLayout(77, 23);
    const r = cellRect(lay, 5);
    expect(feed(mouse('down', r.x + 1, r.y + 1))).toEqual({ kind: 'place', cell: 5 });
    expect(feed(mouse('down', 76, 0))).toBeNull();
  });

  it('validates untrusted inputs', () => {
    expect(isTttInput({ kind: 'place', cell: 8 })).toBe(true);
    expect(isTttInput({ kind: 'place', cell: 9 })).toBe(false);
    expect(isTttInput({ kind: 'move', dir: 'up' })).toBe(true);
    expect(isTttInput({ kind: 'next' })).toBe(true);
    expect(isTttInput({ kind: 'wat' })).toBe(false);
  });
});

describe('saves', () => {
  it('saves nothing before the first move, then round-trips the match', () => {
    const st = initTtt(9, {});
    expect(serializeTtt(st)).toBeNull();
    play(st, [4, 0, 8]);
    const back = deserializeTtt(JSON.parse(JSON.stringify(serializeTtt(st))));
    expect(back.board).toEqual(st.board);
    expect(back.turn).toBe(1);
    expect(back.moves).toBe(3);
    const over = initTtt(9, {});
    play(over, [0, 3, 1, 4, 2]);
    const o = deserializeTtt(JSON.parse(JSON.stringify(serializeTtt(over))));
    expect(o.phase).toBe('over');
    expect(o.winner).toBe(0);
    stepTtt(o, by(0, { kind: 'next' }));
    expect(o.phase).toBe('play');
    expect(canonicalHash(o.tally)).toBe(canonicalHash([1, 0, 0]));
  });

  it('rejects impossible or malformed saves', () => {
    const st = initTtt(9, {});
    play(st, [4, 0]);
    const good = serializeTtt(st) as Record<string, unknown>;
    const bad = [
      null,
      { ...good, board: [0, 0, 0, -1, -1, -1, -1, -1, -1] },
      { ...good, board: [0, 0, -1, -1, -1, -1, -1, -1, -1] },
      { ...good, turn: 1 },
      { ...good, phase: 'over' },
      { ...good, board: [2, -1, -1, -1, -1, -1, -1, -1, -1] },
      { ...good, tally: [1, 2] },
    ];
    for (const b of bad) expect(() => deserializeTtt(b as never)).toThrow(/save/);
  });
});
