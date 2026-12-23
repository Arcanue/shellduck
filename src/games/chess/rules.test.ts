// The rules the engine port relies on (logic.ts), beyond what logic.test.ts already covers: perft
// against the published node counts at more depth, and each special rule from both sides.
import { describe, expect, it } from 'vitest';

import { BISHOP, KNIGHT, Position, QUEEN, ROOK, gameStatus, legalMoves, moveFrom, movePromo, moveTo, moveToSan, parseSq, perft, sanMoves, sanToMove } from './logic.js';

function play(pos: Position, line: string): Position {
  for (const san of line.split(/\s+/).filter((s) => s !== '')) {
    const m = sanToMove(pos, san);
    if (m === null) throw new Error(`illegal: ${san} in ${pos.fen()}`);
    pos.make(m);
  }
  return pos;
}
const sans = (pos: Position): string[] => sanMoves(pos).map((x) => x.san);
const board = (pos: Position): string => pos.fen().split(' ')[0]!;

describe('chess perft against the published counts', () => {
  // Counts from the Chess Programming Wiki's perft results (positions 1 to 6).
  const CASES: readonly (readonly [string, string, number, number])[] = [
    ['start position', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 4, 197_281],
    ['position 2 (Kiwipete)', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 4, 4_085_603],
    ['position 3', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 5, 674_624],
    ['position 4', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 4, 422_333],
    ['position 4 mirrored', 'r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1', 4, 422_333],
    ['position 5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 4, 2_103_487],
    ['position 6', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', 3, 89_890],
  ];
  for (const [name, fen, depth, nodes] of CASES) {
    it(`${name}: depth ${depth} = ${nodes}`, () => {
      const p = Position.fromFen(fen);
      expect(perft(p, depth)).toBe(nodes);
      expect(p.fen()).toBe(fen);
    });
  }
});

describe('castling', () => {
  const BOTH = 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1';

  it('moves king and rook on either wing, for either side', () => {
    expect(board(play(Position.fromFen(BOTH), 'O-O'))).toBe('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R4RK1');
    expect(board(play(Position.fromFen(BOTH), 'O-O-O'))).toBe('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/2KR3R');
    expect(board(play(Position.fromFen(BOTH), 'a3 O-O'))).toBe('r4rk1/pppppppp/8/8/8/P7/1PPPPPPP/R3K2R');
    expect(board(play(Position.fromFen(BOTH), 'a3 O-O-O'))).toBe('2kr3r/pppppppp/8/8/8/P7/1PPPPPPP/R3K2R');
  });

  it('is lost for good once the king has moved, even if it comes back', () => {
    const p = play(Position.fromFen(BOTH), 'Kf1 a6 Ke1 a5');
    expect(p.fen().split(' ')[2]).toBe('kq');
    expect(sans(p)).not.toContain('O-O');
    expect(sans(p)).not.toContain('O-O-O');
  });

  it('is lost on one wing when that rook moves or is captured', () => {
    const moved = play(Position.fromFen(BOTH), 'Rg1 a6 Rh1 a5');
    expect(moved.fen().split(' ')[2]).toBe('Qkq');
    expect(sans(moved)).toContain('O-O-O');
    expect(sans(moved)).not.toContain('O-O');
    // A bishop takes the rook on h8: Black keeps only the queen's side.
    const taken = play(Position.fromFen('r3k2r/8/8/8/8/8/1B6/4K3 w kq - 0 1'), 'Bxh8');
    expect(taken.fen().split(' ')[2]).toBe('q');
  });

  it('is refused through or into an attacked square and with a piece in the way, but not for an attacked rook', () => {
    // A rook on f8 covers f1: no king side; the queen side is clear.
    const through = Position.fromFen('4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(sans(through)).not.toContain('O-O');
    expect(sans(through)).toContain('O-O-O');
    // A rook on g8 covers g1, the king's landing square.
    expect(sans(Position.fromFen('4k1r1/8/8/8/8/8/8/R3K2R w KQ - 0 1'))).not.toContain('O-O');
    // b1 attacked (the rook passes it, the king does not) and the a1 rook attacked: still legal.
    expect(sans(Position.fromFen('1r2k3/8/8/8/8/8/8/R3K3 w Q - 0 1'))).toContain('O-O-O');
    expect(sans(Position.fromFen('r3k3/8/8/8/8/8/8/R3K3 w Q - 0 1'))).toContain('O-O-O');
    // A knight still on b1 blocks the queen side.
    expect(sans(Position.fromFen('4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1'))).not.toContain('O-O-O');
  });
});

describe('en passant', () => {
  it('captures the pawn that just passed, for either side', () => {
    const white = play(Position.start(), 'e4 a6 e5 d5');
    expect(white.fen().split(' ')[3]).toBe('d6');
    expect(board(play(white, 'exd6'))).toBe('rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR');
    const black = play(Position.start(), 'a3 d5 a4 d4 e4');
    expect(black.fen().split(' ')[3]).toBe('e3');
    expect(board(play(black, 'dxe3'))).toBe('rnbqkbnr/ppp1pppp/8/8/P7/4p3/1PPP1PPP/RNBQKBNR');
  });

  it('is only on offer for one move', () => {
    const p = play(Position.start(), 'e4 a6 e5 d5 h3 h6');
    expect(p.fen().split(' ')[3]).toBe('-');
    expect(sanToMove(p, 'exd6')).toBeNull();
  });

  it('is refused when it would open the rank onto the king', () => {
    // Taking c6 in passing would lift both pawns off the fifth rank and let the h5 rook see the king.
    const p = Position.fromFen('8/8/8/KPp4r/8/8/8/7k w - c6 0 1');
    expect(sans(p)).not.toContain('bxc6');
    expect(sans(p)).toContain('b6');
  });
});

describe('promotion', () => {
  it('offers all four pieces, by pushing and by capturing', () => {
    const p = Position.fromFen('3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1');
    const promos = legalMoves(p).filter((m) => movePromo(m) !== 0);
    expect(promos).toHaveLength(8);
    expect(new Set(promos.map(movePromo))).toEqual(new Set([QUEEN, ROOK, BISHOP, KNIGHT]));
    expect(new Set(promos.map(moveTo))).toEqual(new Set([parseSq('e8'), parseSq('d8')]));
    expect(sans(p)).toEqual(expect.arrayContaining(['e8=Q+', 'e8=R+', 'e8=B', 'e8=N', 'exd8=Q+', 'exd8=R+', 'exd8=B', 'exd8=N']));
  });

  it('puts the chosen piece on the board, for Black too', () => {
    const p = Position.fromFen('4k3/8/8/8/8/8/3p4/7K b - - 0 1');
    expect(board(play(p.clone(), 'd1=N'))).toBe('4k3/8/8/8/8/8/8/3n3K');
    expect(board(play(p.clone(), 'd1=R+'))).toBe('4k3/8/8/8/8/8/8/3r3K');
    // A pawn may not stay a pawn: the bare push is not a move.
    expect(sanToMove(p, 'd1')).toBeNull();
    expect(legalMoves(p).filter((m) => moveFrom(m) === parseSq('d2')).every((m) => movePromo(m) !== 0)).toBe(true);
  });

  it('reads the piece with or without "=", and as a coordinate move', () => {
    const p = Position.fromFen('8/4P1k1/8/8/8/8/8/4K3 w - - 0 1');
    expect(sanToMove(p, 'e8Q')).toBe(sanToMove(p, 'e8=Q'));
    expect(movePromo(sanToMove(p, 'e7e8n')!)).toBe(KNIGHT);
    expect(movePromo(sanToMove(p, 'e7e8')!)).toBe(QUEEN);
  });
});

describe('check, checkmate and stalemate', () => {
  it('allows only moves that answer a check: capture, block or step away', () => {
    const p = Position.fromFen('4k3/8/8/8/8/8/3PP3/r3K2R w K - 0 1');
    expect(gameStatus(p).check).toBe(true);
    // The rook checks along the first rank: only stepping to f2 gets out (d1 and f1 stay on the rank;
    // castling out of check is not allowed; h1 cannot capture or block past the king).
    expect(sans(p).sort()).toEqual(['Kf2']);
    const q = Position.fromFen('4k3/8/8/8/8/8/3PP3/r2QK3 w - - 0 1');
    expect(gameStatus(q).check).toBe(false);
    const block = Position.fromFen('4k3/8/8/8/8/8/3PP3/r3KB1R w - - 0 1');
    expect(sans(block)).toContain('Kf2');
    const capture = Position.fromFen('4k3/8/8/8/8/8/3PP3/rR2K3 w - - 0 1');
    expect(sans(capture)).toContain('Rxa1');
  });

  it('keeps a pinned piece on its line', () => {
    // The e2 knight is pinned by the e8 rook; it has no legal move at all.
    const p = Position.fromFen('4r1k1/8/8/8/8/8/4N3/4K3 w - - 0 1');
    expect(legalMoves(p).some((m) => moveFrom(m) === parseSq('e2'))).toBe(false);
    // A pinned rook may still slide along the pin.
    const q = Position.fromFen('4r1k1/8/8/8/8/8/4R3/4K3 w - - 0 1');
    const rookMoves = sanMoves(q).filter((x) => moveFrom(x.move) === parseSq('e2')).map((x) => x.san);
    expect(rookMoves.sort()).toEqual(['Re3', 'Re4', 'Re5', 'Re6', 'Re7', 'Rxe8+'].sort());
  });

  it('answers a double check with a king move only', () => {
    const p = Position.fromFen('4k3/8/8/8/1b6/8/4r3/R3K2R w KQ - 0 1');
    // Bishop on b4 and rook on e2 both give check.
    expect(gameStatus(p).check).toBe(true);
    expect(sans(p).every((s) => s.startsWith('K'))).toBe(true);
  });

  it('ends the game: mate for the side that gave it, stalemate as a draw', () => {
    const smothered = Position.fromFen('6rk/5Npp/8/8/8/8/8/6K1 b - - 0 1');
    expect(gameStatus(smothered)).toMatchObject({ over: true, reason: 'checkmate', winner: 1, check: true });
    const backRank = play(Position.fromFen('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1'), 'Ra8#');
    expect(gameStatus(backRank)).toMatchObject({ over: true, reason: 'checkmate', winner: 1 });
    const blackMates = play(Position.start(), 'f3 e5 g4 Qh4#');
    expect(gameStatus(blackMates)).toMatchObject({ over: true, reason: 'checkmate', winner: -1 });
    const stale = Position.fromFen('k7/2Q5/1K6/8/8/8/8/8 b - - 0 1');
    expect(legalMoves(stale)).toHaveLength(0);
    expect(gameStatus(stale)).toMatchObject({ over: true, reason: 'stalemate', winner: 0, check: false });
  });
});

describe('draws by rule', () => {
  it('threefold repetition counts positions, not moves, and needs the same rights', () => {
    const p = play(Position.start(), 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1');
    expect(gameStatus(p).over).toBe(false);
    expect(gameStatus(play(p, 'Ng8'))).toMatchObject({ over: true, reason: 'repetition', winner: 0 });
    // Moving the king out and back gives the same board, but the castling rights have changed, so
    // the first occurrence does not count: three more are needed.
    const q = play(Position.fromFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'Kf1 Kf8 Ke1 Ke8 Kf1 Kf8 Ke1 Ke8');
    expect(gameStatus(q).over).toBe(false);
    expect(gameStatus(play(q, 'Kf1 Kf8 Ke1 Ke8'))).toMatchObject({ over: true, reason: 'repetition' });
  });

  it('the fifty-move rule counts moves without a capture or a pawn move', () => {
    const p = Position.fromFen('4k3/8/8/8/8/8/P7/R3K3 w - - 98 80');
    expect(gameStatus(play(p.clone(), 'Rb1')).over).toBe(false);
    expect(gameStatus(play(p.clone(), 'Rb1 Kd8'))).toMatchObject({ over: true, reason: 'fifty', winner: 0 });
    // A pawn move starts the count again.
    const reset = play(p.clone(), 'a3 Kd8');
    expect(reset.half).toBe(1);
    expect(gameStatus(reset).over).toBe(false);
  });

  it('insufficient material ends the game when neither side could ever mate', () => {
    expect(gameStatus(Position.fromFen('4k3/8/8/8/8/8/8/4K3 w - - 0 1'))).toMatchObject({ over: true, reason: 'insufficient', winner: 0 });
    expect(gameStatus(Position.fromFen('4k3/8/8/8/8/8/8/4KN2 b - - 0 1'))).toMatchObject({ over: true, reason: 'insufficient' });
    // A capture can bring it about: the last pawn goes.
    expect(gameStatus(play(Position.fromFen('4k3/8/8/8/8/8/4p3/4K3 w - - 0 1'), 'Kxe2'))).toMatchObject({ over: true, reason: 'insufficient' });
    // A single pawn, rook or queen is enough to play on; so are two knights.
    for (const fen of ['4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', '4k3/8/8/8/8/8/8/R3K3 w - - 0 1', '4k3/8/8/8/8/8/8/3QK3 w - - 0 1', '4k3/8/8/8/8/8/8/2NNK3 w - - 0 1']) {
      expect(gameStatus(Position.fromFen(fen)).over, fen).toBe(false);
    }
  });
});

describe('SAN in and out', () => {
  it('writes check and mate marks, captures and castling', () => {
    const p = Position.fromFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(sans(p)).toEqual(expect.arrayContaining(['O-O', 'O-O-O', 'Rxa8+', 'Rxh8+', 'Kd2', 'Ra7']));
    expect(moveToSan(Position.start(), sanToMove(Position.start(), 'Nf3')!)).toBe('Nf3');
  });

  it('reads zeros for castling, marks, "e.p." and different letter case', () => {
    const p = Position.fromFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(sanToMove(p, '0-0')).toBe(sanToMove(p, 'O-O'));
    expect(sanToMove(p, '0-0-0')).toBe(sanToMove(p, 'O-O-O'));
    expect(sanToMove(p, 'o-o')).toBe(sanToMove(p, 'O-O'));
    expect(sanToMove(p, 'Rxa8+!')).toBe(sanToMove(p, 'Rxa8'));
    const ep = play(Position.start(), 'e4 a6 e5 d5');
    expect(sanToMove(ep, 'exd6 e.p.')).toBe(sanToMove(ep, 'exd6'));
    expect(sanToMove(Position.start(), 'nf3')).toBe(sanToMove(Position.start(), 'Nf3'));
  });

  it('tells a pawn capture from a bishop move by the case of "b"', () => {
    // The b2 pawn can take c3 and so can the bishop on b4... from the other side: a Bishop on d2.
    const p = Position.fromFen('4k3/8/8/8/8/2n5/1P1B4/4K3 w - - 0 1');
    const pawn = sanToMove(p, 'bxc3')!;
    const bishop = sanToMove(p, 'Bxc3')!;
    expect(moveFrom(pawn)).toBe(parseSq('b2'));
    expect(moveFrom(bishop)).toBe(parseSq('d2'));
  });

  it('refuses illegal and ambiguous moves', () => {
    const p = Position.fromFen('4k3/8/8/8/8/8/8/R4RK1 w - - 0 1');
    expect(sanToMove(p, 'Rd1')).toBeNull(); // which rook?
    expect(sanToMove(p, 'Rad1')).not.toBeNull();
    expect(sanToMove(p, 'Qd1')).toBeNull();
    expect(sanToMove(p, '')).toBeNull();
    expect(sanToMove(p, 'hello')).toBeNull();
  });

  it('round-trips every legal move of a played game', () => {
    const p = Position.start();
    for (const san of 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6 cxd5 Nxd5 Bxe7 Qxe7 Nxd5 exd5 Rc1 Be6 Qa4 c5 Qa3 Rc8 Bb5 a6 dxc5 bxc5 O-O Ra7 Be2 Nd7 Nd4 Qf8'.split(' ')) {
      for (const { move, san: s } of sanMoves(p)) expect(sanToMove(p, s), s).toBe(move);
      play(p, san);
    }
    expect(p.full).toBe(19);
  });
});
