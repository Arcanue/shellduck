/**
 * What the opponent has to say about a chess game: every situation from a real position. (That the
 * lines fit their bubble is in ../talk.test.ts.)
 */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { THINKING } from '../../engine/util/talk-lines.js';
import { Position, START_FEN, sanToMove } from './logic.js';
import { initChess, loadPosition, stepChess, type ChessGame, type ChessInput } from './module-state.js';
import { CHESS_LINES as L, OPENINGS, chessTalk } from './talk.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

/** A game in which the player has White (or Black) and these moves were made. */
function game(sans: string, options: { side?: 'white' | 'black'; fen?: string } = {}): ChessGame {
  const state = initChess(5, { mode: 'vs-ai', options: { side: options.side ?? 'white' } });
  const fen = options.fen ?? START_FEN;
  const pos = Position.fromFen(fen);
  const moves = sans
    .split(' ')
    .filter((s) => s !== '')
    .map((s) => {
      const m = sanToMove(pos, s);
      if (m === null) throw new Error(`no such move: ${s}`);
      pos.make(m);
      return m;
    });
  loadPosition(state, fen, moves);
  return state;
}
const talk = (sans: string, options?: Parameters<typeof game>[1]): TalkCue => chessTalk(game(sans, options), 1)!;
function play(state: ChessGame, ...inputs: ChessInput[]): void {
  for (const input of inputs) stepChess(state, [{ player: 0, input }]);
}

describe('chess talk: what happened', () => {
  it('says nothing on the setup card and greets when the game begins', () => {
    const state = initChess(5, { mode: 'vs-ai', options: {} });
    expect(state.phase).toBe('setup');
    expect(chessTalk(state, 1)).toBeUndefined();
    const cue = talk('');
    expect(cue).toMatchObject({ mood: 'greet', big: true, lines: L.greet });
    // The player has White: nobody is thinking yet.
    expect(cue.thinking).toBeUndefined();
    expect(talk('', { side: 'black' }).thinking).toBeDefined();
  });

  it('knows a piece taken by either side, and a trade', () => {
    expect(talk('e4 e5 Bc4 Nc6 Nf3 d6 Nc3 Bg4 h3 Bxf3')).toMatchObject({ mood: 'took', lines: L.iTake, words: { piece: 'knight' }, big: true });
    expect(talk('e4 e5 Bc4 Nc6 Nf3 d6 Nc3 Bg4 h3 Bxf3 Qxf3')).toMatchObject({ mood: 'lost', lines: L.trade, words: { piece: 'bishop' } });
    expect(talk('e4 d5 exd5')).toMatchObject({ mood: 'lost', lines: L.youTake, words: { piece: 'pawn' }, big: false });
    expect(talk('e4 d5 exd5 Qxd5')).toMatchObject({ mood: 'took', lines: L.tradeBack });
  });

  it('knows a gift, a poisoned piece and a move that gave something away', () => {
    expect(talk('e4 e5 Nf3 Nc6 Nd4')).toMatchObject({ mood: 'blunder', big: true, lines: L.blunder });
    expect(talk('e4 e5 Nf3 Nc6 Nd4 exd4')).toMatchObject({ mood: 'took', big: true, lines: L.gift, words: { piece: 'knight' } });
    expect(talk('e4 e5 Nf3 Nc6 Bc4 Nf6 Nc3 d6 Nxe5')).toMatchObject({ mood: 'blunder', big: true, lines: L.poisoned, words: { piece: 'pawn' } });
    // Lost already: nothing is given away any more.
    expect(talk('Kh1', { fen: '6k1/8/8/8/8/r7/1r6/6K1 w - - 0 1' }).lines).not.toBe(L.blunder);
  });

  it('knows check by either side', () => {
    expect(talk('e4 d5 Bb5')).toMatchObject({ mood: 'threatened', big: true, lines: L.youCheck });
    expect(talk('e4 e5 d3 Bb4')).toMatchObject({ mood: 'threat', big: true, lines: L.iCheck });
  });

  it('knows castling, promotion and a queen lost by either side', () => {
    expect(talk('Nf3 Nf6 g3 g6 Bg2 Bg7 O-O')).toMatchObject({ lines: L.youCastle, big: true });
    expect(talk('Nf3 Nf6 g3 g6 Bg2 Bg7 O-O O-O')).toMatchObject({ lines: L.iCastle, big: true });
    expect(talk('b8=Q', { fen: '8/1P4k1/8/8/8/8/6K1/8 w - - 0 1' })).toMatchObject({ lines: L.youPromote, big: true });
    expect(talk('Kf3 b1=Q', { fen: '8/6k1/8/8/8/8/1p4K1/7R w - - 0 1' })).toMatchObject({ lines: L.iPromote, big: true });
    expect(talk('e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Qe7 Qh5 Nxh5')).toMatchObject({ mood: 'took', lines: L.iTakeQueen });
    expect(talk('Rxd8', { fen: '3q2k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1' })).toMatchObject({ lines: L.youCheck });
    expect(talk('Bxd8', { fen: '3q1rk1/5ppp/8/6B1/8/8/5PPP/6K1 w - - 0 1' })).toMatchObject({ mood: 'lost', lines: L.youTakeQueen });
  });

  it('praises a move that turned the game, and one that was simply the best', () => {
    // A pawn forks knight and bishop.
    expect(talk('e4 Nc6 d4 Nf6 Nc3 e6 Nf3 Bd6 e5')).toMatchObject({ mood: 'strong', big: true, lines: L.strong });
    // The knight steps back from the pawn that hits it, seven plies into a game.
    const best = talk('e4 e5 Nf3 Nf6 Nxe5 d6 Nf3');
    expect(best).toMatchObject({ mood: 'strong', lines: L.best });
    expect(best.big).toBeUndefined();
  });

  it('names a famous opening on the move that makes it, and only then', () => {
    expect(talk('e4')).toMatchObject({ lines: [OPENINGS['e4']], big: true });
    expect(talk('e4 e5 Nf3 Nc6 Bc4').lines).toEqual([OPENINGS['e4 e5 Nf3 Nc6 Bc4']]);
    expect(talk('e4 c5').lines).toEqual([OPENINGS['e4 c5']]);
    expect(talk('e4 c5 Nf3').lines).toEqual(L.calmYou);
    // Every one of them can be reached.
    for (const line of Object.keys(OPENINGS)) expect(talk(line).lines).toEqual([OPENINGS[line]]);
  });

  it('sees a mate it can force, also behind an only move, and one coming for it', () => {
    expect(talk('Kh1 Rb2', { fen: '6k1/8/8/8/8/rr6/8/6K1 w - - 0 1' })).toMatchObject({ mood: 'threat', big: true, lines: L.mating, words: { n: '1' } });
    expect(talk('Rb7', { fen: '6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1' })).toMatchObject({ mood: 'threatened', big: true, lines: L.doomed });
  });

  it('talks about the board when there is something to say about it', () => {
    const cue = talk('Kf2 Ke7 Kf3 Ke6 Ke3', { fen: '4k3/pppp4/8/8/8/8/8/6K1 w - - 0 1' });
    expect(cue.lines).toEqual(expect.arrayContaining([...L.ahead, ...L.endgame]));
    expect(cue.words).toMatchObject({ lead: '4' });
  });

  it('says how the game ended', () => {
    const end = (state: ChessGame): TalkCue => chessTalk(state, 1)!;
    const mated = game('f3 e5 g4');
    stepChess(mated, [{ player: 1, input: { kind: 'play', from: 3, to: 39, promo: 0 } }]);
    expect(mated).toMatchObject({ phase: 'over', reason: 'checkmate', winner: 1 });
    expect(end(mated)).toMatchObject({ mood: 'win', big: true, lines: L.iMate, words: { mine: '1', yours: '0' } });
    const resigned = game('e4 e5');
    play(resigned, { kind: 'resign' }, { kind: 'resign' });
    expect(end(resigned)).toMatchObject({ mood: 'win', lines: L.youResign });
    const mate = game('e4 e5 Bc4 Nc6 Qh5 Nf6');
    play(mate, { kind: 'play', from: 31, to: 13, promo: 0 });
    expect(end(mate)).toMatchObject({ mood: 'loss', lines: L.youMate, words: { yours: '1' } });
    const cases = [
      ['stalemate', -1, 'draw', L.stalemate],
      ['repetition', -1, 'draw', L.repetition],
      ['fifty', -1, 'draw', L.fifty],
      ['insufficient', -1, 'draw', L.insufficient],
      ['time', 1, 'win', L.yourTime],
      ['time', 0, 'loss', L.myTime],
      ['resign', 0, 'loss', L.iResign],
    ] as const;
    for (const [reason, winner, mood, lines] of cases) {
      const state = game('e4 e5');
      Object.assign(state, { phase: 'over', reason, winner });
      expect(end(state)).toMatchObject({ mood, lines, big: true });
    }
  });
});

describe('chess talk: how it is asked', () => {
  it('names a moment once, comes back to it after a take-back, and offers something to say about that', () => {
    const state = game('e4 e5 Nf3 Nc6');
    const before = chessTalk(state, 1)!;
    expect(before.again).toBe(L.undo);
    play(state, { kind: 'play', from: 61, to: 34, promo: 0 });
    const after = chessTalk(state, 1)!;
    expect(after.id).not.toBe(before.id);
    play(state, { kind: 'undo' });
    expect(chessTalk(state, 1)!.id).toBe(before.id);
  });

  it('thinks while it is its turn: more moves, more futures', () => {
    const open = talk('e4 e5 Nf3');
    const few = talk('Rb7', { fen: '6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1' });
    expect(open.thinking!.pace).toBeGreaterThan(few.thinking!.pace);
    expect(open.thinking!.lines).toEqual(expect.arrayContaining([...THINKING]));
    expect(talk('e4 e5').thinking).toBeUndefined();
    // Defending, and the only move there is.
    expect(talk('e4 d5 Bb5').thinking!.lines.join()).toContain('Defending');
    expect(talk('Kg2', { fen: '7k/4Q3/8/8/8/8/8/6K1 w - - 0 1' }).thinking!.lines.join()).toContain('one move');
  });

  it('changes nothing in the state, and works a position out only once', () => {
    const state = game('e4 e5 Nf3 Nc6 Nd4 exd4');
    const was = JSON.stringify(state);
    const cue = chessTalk(state, 1);
    expect(chessTalk(state, 1)).toBe(cue);
    expect(JSON.stringify(state)).toBe(was);
  });

  it('is quick enough for a frame', () => {
    const state = game('e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 Nc3 d6 Bg5 Be6 Qd2 Qd7 O-O-O O-O-O Bxf6');
    const t = performance.now();
    chessTalk(state, 1);
    // Three small searches at most; far more than they take, so that a busy machine does not fail it.
    expect(performance.now() - t).toBeLessThan(250 * TIME_SLACK);
  });
});
