import { describe, expect, it } from 'vitest';
import {
  H, W, cellsOf, collides, emptyBoard, finishClear, fullRows, ghostY, hardDrop, holdPiece, lock, move, newGame,
  refill, rotate, shuffled, spawn, spawnPiece, update, KINDS, type BDState, type Kind, type Piece,
} from './logic.js';

const rng = () => 0.37;
function seeded(seed = 1) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}
function withPiece(piece: Piece, fill: (b: BDState['board']) => void = () => {}): BDState {
  const s = newGame(rng);
  fill(s.board);
  return { ...s, piece };
}
const rowOf = (y: number, except: number[] = []) => (b: BDState['board']) => {
  for (let x = 0; x < W; x++) if (!except.includes(x)) b[y]![x] = 'J';
};

describe('7-bag', () => {
  it('every consecutive 7 from a fresh bag is a permutation', () => {
    const r = seeded(7);
    let q: Kind[] = [];
    const out: Kind[] = [];
    for (let i = 0; i < 70; i++) {
      q = refill(q, r);
      out.push(q.shift()!);
    }
    for (let i = 0; i < 70; i += 7) expect([...out.slice(i, i + 7)].sort()).toEqual([...KINDS].sort());
  });
  it('shuffles', () => {
    expect(shuffled(seeded(1)).join('')).not.toEqual(shuffled(seeded(99)).join(''));
  });
});

describe('rotation', () => {
  it('rotates T clockwise and back', () => {
    const s = withPiece({ kind: 'T', rot: 0, x: 3, y: 5 });
    const r = rotate(s, 1);
    expect(r.piece!.rot).toBe(1);
    expect(rotate(r, -1).piece!.rot).toBe(0);
  });
  it('four rotations return to the start (all kinds)', () => {
    for (const k of KINDS) {
      let s = withPiece({ kind: k, rot: 0, x: 3, y: 8 });
      for (let i = 0; i < 4; i++) s = rotate(s, 1);
      expect(cellsOf(s.piece!)).toEqual(cellsOf({ kind: k, rot: 0, x: 3, y: 8 }));
    }
  });
  it('kicks I off the left wall', () => {
    // vertical I (rot 1) hugging the left wall can't go flat without a kick
    const s = withPiece({ kind: 'I', rot: 1, x: -2, y: 5 });
    expect(cellsOf(s.piece!).every((c) => c.x >= 0)).toBe(true);
    const r = rotate(s, 1);
    expect(r.piece!.rot).toBe(2);
    expect(collides(r.board, r.piece!)).toBe(false);
  });
  it('kicks T off the right wall and out of blocked cells', () => {
    // T pointing right at the wall; rotating cw needs (7..9, 6) but (7,6) is filled
    const s = withPiece({ kind: 'T', rot: 1, x: 7, y: 5 }, (b) => {
      b[6]![7] = 'J';
    });
    expect(collides(s.board, s.piece!)).toBe(false);
    const r = rotate(s, 1);
    expect(r.piece!.rot).toBe(2);
    expect(collides(r.board, r.piece!)).toBe(false);
    expect(r.piece!.x !== 7 || r.piece!.y !== 5).toBe(true);
  });
  it('kicks a flat I away from the right wall when rotated from vertical', () => {
    const s = withPiece({ kind: 'I', rot: 3, x: 8, y: 5 });
    expect(collides(s.board, s.piece!)).toBe(false);
    const r = rotate(s, 1);
    expect(r.piece!.rot).toBe(0);
    expect(collides(r.board, r.piece!)).toBe(false);
    expect(r.piece!.x).toBeLessThan(8);
  });
  it('does not rotate into blocks when no kick fits', () => {
    const s = withPiece({ kind: 'I', rot: 0, x: 3, y: 0 }, (b) => {
      for (let y = 0; y < 4; y++) for (let x = 0; x < W; x++) if (y !== 1) b[y]![x] = 'J';
    });
    expect(rotate(s, 1)).toBe(s);
  });
  it('move stops at walls', () => {
    let s = withPiece({ kind: 'O', rot: 0, x: 3, y: 5 });
    for (let i = 0; i < 12; i++) s = move(s, -1);
    expect(Math.min(...cellsOf(s.piece!).map((c) => c.x))).toBe(0);
  });
});

describe('line clears', () => {
  it('clears a single line and collapses', () => {
    let s = withPiece({ kind: 'I', rot: 0, x: 0, y: 18 }, rowOf(19, [0, 1, 2, 3]));
    s.board[18]![9] = 'T';
    s = lock(s);
    expect(s.clearing).toEqual([19]);
    expect(s.score).toBe(100);
    s = finishClear(s);
    expect(s.board[19]![9]).toBe('T');
    expect(fullRows(s.board)).toEqual([]);
    expect(s.lines).toBe(1);
    expect(s.piece).not.toBeNull();
  });
  it('clears four lines with a vertical I (quad, then b2b bonus)', () => {
    const fill = (b: BDState['board']) => {
      for (let y = 16; y < 20; y++) rowOf(y, [9])(b);
    };
    let s = withPiece({ kind: 'I', rot: 1, x: 7, y: 16 }, fill); // vertical I at column x+2 = 9
    s = lock(s);
    expect(s.clearing).toEqual([16, 17, 18, 19]);
    expect(s.score).toBe(800);
    s = finishClear(s);
    expect(s.board.flat().every((c) => c === null)).toBe(true);
    // second quad is back-to-back
    s = { ...s, piece: { kind: 'I', rot: 1, x: 7, y: 16 } };
    for (let y = 16; y < 20; y++) rowOf(y, [9])(s.board);
    const before = s.score;
    s = lock(s);
    expect(s.score - before).toBe(1200 + 50 * 1 * 1);
  });
  it('clears non-adjacent multiple lines', () => {
    const fill = (b: BDState['board']) => {
      rowOf(17, [0])(b); rowOf(18, [0, 1])(b); rowOf(19, [0])(b);
    };
    let s = withPiece({ kind: 'I', rot: 1, x: -2, y: 16 }, fill);
    s = lock(s);
    expect(s.clearing).toEqual([17, 19]);
    s = finishClear(s);
    expect(s.board[19]![1]).toBeNull();
    expect(s.board[19]![2]).toBe('J'); // old row 18 dropped
    expect(s.lines).toBe(2);
  });
  it('level rises every 10 lines', () => {
    let s = withPiece({ kind: 'I', rot: 0, x: 0, y: 18 }, rowOf(19, [0, 1, 2, 3]));
    s = lock({ ...s, lines: 9 });
    expect(s.level).toBe(2);
  });
});

describe('piece flow', () => {
  it('hard drop lands on the ghost and spawns the next piece', () => {
    const s = newGame(rng);
    const gy = ghostY(s.board, s.piece!);
    const first = s.piece!.kind;
    const next = hardDrop(s, rng);
    expect(next.board.flat().filter(Boolean)).toHaveLength(4);
    expect(next.piece!.kind).not.toBeUndefined();
    expect(next.score).toBe(2 * (gy - s.piece!.y));
    expect(first).toBeDefined();
  });
  it('hold works once per drop', () => {
    const s = newGame(rng);
    const k = s.piece!.kind;
    const h = holdPiece(s, rng);
    expect(h.hold).toBe(k);
    expect(holdPiece(h, rng)).toBe(h);
  });
  it('locks after the lock delay when grounded', () => {
    let s = withPiece({ kind: 'O', rot: 0, x: 3, y: 18 });
    s = update(s, 400, rng);
    expect(s.piece).not.toBeNull();
    expect(s.board.flat().some(Boolean)).toBe(false);
    s = update(s, 200, rng);
    expect(s.board.flat().filter(Boolean)).toHaveLength(4);
  });
  it('moving while grounded resets the lock timer (up to a limit)', () => {
    let s = withPiece({ kind: 'O', rot: 0, x: 3, y: 18 });
    s = update(s, 400, rng);
    s = move(s, 1);
    expect(s.lockMs).toBe(0);
    for (let i = 0; i < 40; i++) s = move(s, i % 2 ? 1 : -1);
    s = update(s, 400, rng);
    s = update(s, 400, rng);
    expect(s.board.flat().filter(Boolean)).toHaveLength(4);
  });
  it('gravity pulls pieces down over time', () => {
    let s = newGame(rng);
    const y = s.piece!.y;
    s = update(s, 1100, rng);
    expect(s.piece!.y).toBe(y + 1);
  });
});

describe('game over', () => {
  it('ends when the next piece spawns on top of blocks', () => {
    const s = newGame(rng);
    for (let y = 0; y < 4; y++) for (let x = 0; x < W; x++) if (x !== 0) s.board[y]![x] = 'J';
    const next = spawn({ ...s, piece: null }, rng);
    expect(next.over).toBe(true);
  });
  it('ends when a piece locks entirely above the well', () => {
    let s = withPiece({ kind: 'O', rot: 0, x: 3, y: -3 }, (b) => {
      for (let y = 0; y < H; y++) b[y]![4] = 'J';
    });
    s = lock(s);
    expect(s.over).toBe(true);
  });
  it('spawn position is valid on an empty board', () => {
    for (const k of KINDS) expect(collides(emptyBoard(), spawnPiece(k))).toBe(false);
  });
});
