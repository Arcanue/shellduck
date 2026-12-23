import { describe, expect, it } from 'vitest';
import { MATE, chooseMoveSync, search, searchAsync } from './classic-ai.js';
import {
  Position,
  START_FEN,
  gameStatus,
  insufficientMaterial,
  legalMoves,
  moveToSan,
  perft,
  sanMoves,
  sanToMove,
} from './logic.js';

// Canonical Kiwipete (note the black pawn on h3: without it, depth 1 is 49, not 48).
const KIWIPETE = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';

function play(pos: Position, sans: string[]): Position {
  for (const s of sans) {
    const m = sanToMove(pos, s);
    if (m === null) throw new Error(`illegal: ${s} in ${pos.fen()}`);
    pos.make(m);
  }
  return pos;
}

describe('chess perft', () => {
  it('start position depths 1-3', () => {
    const p = Position.start();
    expect(perft(p, 1)).toBe(20);
    expect(perft(p, 2)).toBe(400);
    expect(perft(p, 3)).toBe(8902);
    expect(p.fen()).toBe(START_FEN);
  });
  it('kiwipete depths 1-3', () => {
    const p = Position.fromFen(KIWIPETE);
    expect(perft(p, 1)).toBe(48);
    expect(perft(p, 2)).toBe(2039);
    expect(perft(p, 3)).toBe(97862);
    expect(p.fen()).toBe(KIWIPETE);
  });
  it('position 3 (en passant, checks)', () => {
    const p = Position.fromFen('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1');
    expect(perft(p, 1)).toBe(14);
    expect(perft(p, 2)).toBe(191);
    expect(perft(p, 3)).toBe(2812);
  });
  it('position 4 (promotions, castling)', () => {
    const p = Position.fromFen('r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1');
    expect(perft(p, 1)).toBe(6);
    expect(perft(p, 2)).toBe(264);
    expect(perft(p, 3)).toBe(9467);
  });
  it('position 5', () => {
    const p = Position.fromFen('rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8');
    expect(perft(p, 1)).toBe(44);
    expect(perft(p, 2)).toBe(1486);
  });
  it('make/unmake restores hash', () => {
    const p = Position.fromFen(KIWIPETE);
    const { hlo, hhi } = p;
    for (const m of legalMoves(p)) {
      p.make(m);
      const q = Position.fromFen(p.fen());
      expect([p.hlo, p.hhi]).toEqual([q.hlo, q.hhi]);
      p.unmake();
    }
    expect([p.hlo, p.hhi]).toEqual([hlo, hhi]);
  });
});

describe('chess rules', () => {
  it('cannot castle through check', () => {
    // Black bishop on c4 covers f1.
    const p = Position.fromFen('4k3/8/8/8/2b5/8/8/4K2R w K - 0 1');
    expect(sanMoves(p).map((x) => x.san)).not.toContain('O-O');
    const q = Position.fromFen('4k3/8/8/8/8/8/8/4K2R w K - 0 1');
    expect(sanMoves(q).map((x) => x.san)).toContain('O-O');
  });
  it('cannot castle out of check', () => {
    const p = Position.fromFen('4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1');
    const sans = sanMoves(p).map((x) => x.san);
    expect(sans).not.toContain('O-O');
    expect(sans).not.toContain('O-O-O');
  });
  it('en passant', () => {
    const p = play(Position.start(), ['e4', 'a6', 'e5', 'd5']);
    const m = sanToMove(p, 'exd6');
    expect(m).not.toBeNull();
    p.make(m!);
    expect(p.fen().split(' ')[0]).toBe('rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR');
  });
  it('promotion with SAN', () => {
    const p = Position.fromFen('8/4P1k1/8/8/8/8/8/4K3 w - - 0 1');
    const sans = sanMoves(p).map((x) => x.san);
    expect(sans).toEqual(expect.arrayContaining(['e8=Q', 'e8=R', 'e8=B', 'e8=N+']));
    p.make(sanToMove(p, 'e8=N')!);
    expect(p.fen().startsWith('4N3/6k1')).toBe(true);
  });
  it('checkmate and stalemate', () => {
    const fools = play(Position.start(), ['f3', 'e5', 'g4', 'Qh4#']);
    expect(gameStatus(fools)).toMatchObject({ over: true, reason: 'checkmate', winner: -1 });
    const stale = Position.fromFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    expect(gameStatus(stale)).toMatchObject({ over: true, reason: 'stalemate', winner: 0 });
  });
  it('threefold repetition', () => {
    const p = play(Position.start(), ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']);
    expect(gameStatus(p).over).toBe(false);
    play(p, ['Ng8']);
    expect(gameStatus(p)).toMatchObject({ over: true, reason: 'repetition' });
  });
  it('fifty-move rule', () => {
    const p = Position.fromFen('4k3/8/8/8/8/8/8/R3K3 w - - 99 80');
    play(p, ['Ra2']);
    expect(gameStatus(p)).toMatchObject({ over: true, reason: 'fifty' });
  });
  it('insufficient material', () => {
    expect(insufficientMaterial(Position.fromFen('4k3/8/8/8/8/8/8/4KB2 w - - 0 1'))).toBe(true);
    expect(insufficientMaterial(Position.fromFen('4k3/8/8/8/8/8/8/4KN2 w - - 0 1'))).toBe(true);
    // f1 and c8 are both light squares; d8 is dark.
    expect(insufficientMaterial(Position.fromFen('2b1k3/8/8/8/8/8/8/4KB2 w - - 0 1'))).toBe(true);
    expect(insufficientMaterial(Position.fromFen('3bk3/8/8/8/8/8/8/4KB2 w - - 0 1'))).toBe(false);
    expect(insufficientMaterial(Position.fromFen('4k3/8/8/8/8/8/8/4KR2 w - - 0 1'))).toBe(false);
  });
  it('FEN round-trip', () => {
    for (const fen of [START_FEN, KIWIPETE, '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2'])
      expect(Position.fromFen(fen).fen()).toBe(fen);
  });
});

describe('chess SAN', () => {
  it('round-trips every legal move', () => {
    for (const fen of [START_FEN, KIWIPETE, 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1']) {
      const p = Position.fromFen(fen);
      for (const { move, san } of sanMoves(p)) expect(sanToMove(p, san)).toBe(move);
    }
  });
  it('disambiguates', () => {
    const p = Position.fromFen('4k3/8/8/8/8/8/8/R4RK1 w - - 0 1');
    const sans = sanMoves(p).map((x) => x.san);
    expect(sans).toContain('Rad1');
    expect(sans).toContain('Rfd1');
    expect(sans).toContain('Rf2');
    const q = Position.fromFen('4k3/8/8/R7/8/8/8/R3K3 w - - 0 1');
    expect(sanMoves(q).map((x) => x.san)).toEqual(expect.arrayContaining(['R5a3', 'R1a3']));
  });
  it('plays a full game from SAN and detects mate', () => {
    const game =
      'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#';
    const p = Position.start();
    for (const s of game.split(' ')) {
      const m = sanToMove(p, s);
      expect(m, s).not.toBeNull();
      expect(moveToSan(p, m!)).toBe(s);
      p.make(m!);
    }
    expect(gameStatus(p)).toMatchObject({ over: true, reason: 'checkmate', winner: 1 });
  });
  it('accepts lenient input', () => {
    const p = Position.start();
    expect(sanToMove(p, 'e2e4')).toBe(sanToMove(p, 'e4'));
    expect(sanToMove(p, 'Nf3+')).toBe(sanToMove(p, 'Nf3'));
    expect(sanToMove(p, 'e5')).toBeNull();
  });
});

describe('chess engine', () => {
  it('finds mate in one (back rank)', () => {
    const p = Position.fromFen('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
    const r = search(p, { timeMs: 1000 })!;
    expect(moveToSan(p, r.move)).toBe('Ra8#');
    expect(r.score).toBeGreaterThan(MATE - 10);
  });
  it('finds mate in one (scholar)', () => {
    const p = Position.fromFen('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 4 4');
    expect(moveToSan(p, chooseMoveSync(p, 'normal')!.move)).toBe('Qxf7#');
  });
  it('finds mate in one as black', () => {
    const p = Position.fromFen('r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1');
    expect(moveToSan(p, search(p, { timeMs: 1000 })!.move)).toBe('Ra1#');
  });
  it('takes a free queen', () => {
    const p = Position.fromFen('4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1');
    expect(moveToSan(p, search(p, { timeMs: 300 })!.move)).toBe('Rxd5');
  });
  it('does not disturb the position', () => {
    const p = Position.fromFen(KIWIPETE);
    search(p, { timeMs: 200 });
    expect(p.fen()).toBe(KIWIPETE);
  });
  it('reaches reasonable depth quickly', () => {
    const r = search(Position.fromFen(KIWIPETE), { timeMs: 500 })!;
    expect(r.depth).toBeGreaterThanOrEqual(4);
  });
  it('sliced async search finds mate and can be cancelled', async () => {
    const p = Position.fromFen('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
    const r = await searchAsync(p, { timeMs: 300 }, () => false, 10);
    expect(moveToSan(p, r!.move)).toBe('Ra8#');
    expect(await searchAsync(Position.start(), { timeMs: 300 }, () => true, 10)).toBeNull();
  });
});
