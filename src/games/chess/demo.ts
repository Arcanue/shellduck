/**
 * Chess's attract preview, at 10 fps: short decisive games replayed move by move on the real rules
 * and the real renderer.
 *
 * The games are this engine's own: its hard bot against its easy bot on fixed seeds, recorded once
 * and frozen here as coordinate moves (a test replays each and checks that it is legal and ends in
 * mate). Replaying costs no search at all, so a preview frame is three small simulation steps and a
 * draw, far inside the preview budget. A run plays the game its seed picks, lingers on the mate,
 * and goes on with the next one until the loop ends.
 */

import type { DemoRun, DemoSpec, DrawCtx, Size, Surface } from '../../engine/contracts/index.js';
import { parseSq } from './logic.js';
import { SIM_HZ, drainChess, initChess, stepChess, turnSeat, type ChessGame, type ChessInput } from './module-state.js';
import { renderChess } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 24_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x40, 0x41, 0x42, 0x43]);

/** Steps between two replayed moves (0.4 s), and before the first. */
export const MOVE_GAP = 12;
/** Steps a finished game stays on screen before the next begins. */
export const LINGER = 75;

/** The recorded games, as coordinate moves (from-square, to-square, promotion letter). */
export const DEMO_GAMES: readonly string[] = Object.freeze([
  // 13 moves: White's queen walks in. 1. e3 Nc6 2. Nf3 e5 3. Nc3 Nf6 4. d4 e4 5. Ne5 Bd6 6. Ng4 Nxg4 7. Qxg4 h6 8. Qxg7 Ke7 9. Nd5+ Ke6 10. Qg4+ f5 11. Qg6+ Qf6 12. Qxf6+ Kxd5 13. Qf7#
  'e2e3 b8c6 g1f3 e7e5 b1c3 g8f6 d2d4 e5e4 f3e5 f8d6 e5g4 f6g4 d1g4 h7h6 g4g7 e8e7 c3d5 e7e6 g7g4 f7f5 g4g6 d8f6 g6f6 e6d5 f6f7',
  // 14 moves: Black hunts the king. 1. Nf3 Nc6 2. e4 Nf6 3. e5 Nd5 4. Bb5 a6 5. Bd3 d6 6. c4 Nf4 7. Be4 Nxg2+ 8. Kf1 Bh3 9. Kg1 Qd7 10. Bxc6 bxc6 11. Na3 Qg4 12. Kf1 Nf4+ 13. Ke1 Nd3+ 14. Ke2 Qe4#
  'g1f3 b8c6 e2e4 g8f6 e4e5 f6d5 f1b5 a7a6 b5d3 d7d6 c2c4 d5f4 d3e4 f4g2 e1f1 c8h3 f1g1 d8d7 e4c6 b7c6 b1a3 d7g4 g1f1 g2f4 f1e1 f4d3 e1e2 g4e4',
  // 17 moves: two bishops and a queen. 1. d4 d6 2. Nc3 Nc6 3. d5 Ne5 4. e4 Nh6 5. Bg5 f6 6. Bf4 e6 7. Nf3 Nxf3+ 8. Qxf3 Kf7 9. Bd3 exd5 10. Nxd5 c6 11. Ne3 Kg8 12. Bxh6 gxh6 13. Bc4+ d5 14. Nxd5 cxd5 15. Bxd5+ Be6 16. Bxe6+ Kg7 17. Qg3#
  'd2d4 d7d6 b1c3 b8c6 d4d5 c6e5 e2e4 g8h6 c1g5 f7f6 g5f4 e7e6 g1f3 e5f3 d1f3 e8f7 f1d3 e6d5 c3d5 c7c6 d5e3 f7g8 f4h6 g7h6 d3c4 d6d5 e3d5 c6d5 c4d5 c8e6 d5e6 g8g7 f3g3',
  // 17 moves: a knight raid. 1. Nf3 Nc6 2. c4 e5 3. g4 e4 4. Ng1 Qh4 5. e3 Nf6 6. h3 Ne5 7. d3 Nfxg4 8. Qd2 exd3 9. Bxd3 Nxf2 10. Qc2 Nexd3+ 11. Kf1 Nxh1 12. Na3 Ng3+ 13. Kg2 Ne1+ 14. Kh2 Nf1+ 15. Kh1 Nxc2 16. Nxc2 Qf2 17. Nd4 Qh2#
  'g1f3 b8c6 c2c4 e7e5 g2g4 e5e4 f3g1 d8h4 e2e3 g8f6 h2h3 c6e5 d2d3 f6g4 d1d2 e4d3 f1d3 g4f2 d2c2 e5d3 e1f1 f2h1 b1a3 h1g3 f1g2 d3e1 g2h2 g3f1 h2h1 e1c2 a3c2 h4f2 c2d4 f2h2',
]);

/** A recorded move as an input. */
export function demoMove(uci: string): Extract<ChessInput, { kind: 'play' }> {
  const promo = uci.length > 4 ? ' pnbrqk'.indexOf(uci[4]!) : 0;
  return { kind: 'play', from: parseSq(uci.slice(0, 2)), to: parseSq(uci.slice(2, 4)), promo: promo > 0 ? promo : 0 };
}

const PARSED: readonly (readonly Extract<ChessInput, { kind: 'play' }>[])[] = Object.freeze(DEMO_GAMES.map((g) => Object.freeze(g.split(' ').map(demoMove))));

/** One preview run (exported for tests). */
export class ChessDemoRun implements DemoRun {
  readonly state: ChessGame;
  private readonly first: number;
  private wait = MOVE_GAP;
  /** Set if a recording stops matching the rules (a test keeps that from happening). */
  finished = false;

  constructor(_size: Size, seed: number) {
    this.state = initChess(seed, { mode: 'attract' });
    this.first = (seed >>> 0) % PARSED.length;
  }

  /** The recording the current game replays. */
  get game(): number {
    return (this.first + this.state.game) % PARSED.length;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME; i++) {
      const st = this.state;
      const inputs: { player: number; input: ChessInput }[] = [];
      if (st.phase === 'play') {
        if (--this.wait <= 0) {
          const move = PARSED[this.game]![st.moves.length];
          if (move === undefined) this.finished = true;
          else inputs.push({ player: turnSeat(st), input: move });
          this.wait = MOVE_GAP;
        }
      } else if (st.phase === 'over' && st.overFrames >= LINGER) {
        inputs.push({ player: 0, input: { kind: 'next' } });
        this.wait = MOVE_GAP;
      }
      const before = st.moves.length;
      stepChess(st, inputs);
      drainChess(st);
      if (inputs.length > 0 && inputs[0]!.input.kind === 'play' && st.moves.length === before) this.finished = true;
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderChess(this.state, view, { ...ctx, mode: 'attract', player: 0 });
  }
}

export const CHESS_DEMO: DemoSpec<ChessInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new ChessDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
