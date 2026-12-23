import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { GameEvent, InputEvent, SeatInput } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { canonicalHash, checkDeterminism } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { SLICE, SPECS, chessBot, clearSearchMemo, searchProgress, stepsForBudget, thinkFrames } from './bot.js';
import { chess } from './engine.js';
import { CHESS_GOLDEN, checkGolden } from './golden.js';
import { KNIGHT, QUEEN, ROOK, parseSq } from './logic.js';
import { CHESS_META } from './meta.js';
import { SHORTLIST, chessCandidates, chessPublicState, clockText, scaleScore, scoreSheet } from './module-agent.js';
import { CHESS_KEYMAP, isChessInput, moveText } from './module-keymap.js';
import { deserializeChess, serializeChess } from './module-save.js';
import {
  ACHIEVEMENT,
  BUTTONS,
  CHESS_XP,
  CLOCKS,
  CUE,
  MAX_THINK,
  NEXT_DELAY,
  OPT_START,
  RESIGN_WINDOW,
  SIM_HZ,
  chessIdle,
  chessXp,
  drainChess,
  initChess,
  optCode,
  setPosition,
  stepChess,
  turnSeat,
  typedMatches,
  typedMove,
  type ChessGame,
  type ChessInput,
} from './module-state.js';
import { cellRect, chessLayout, hitAt, setupLayout } from './surface-layout.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const by = (player: number, input: ChessInput): SeatInput<ChessInput>[] => [{ player, input }];

/** A game in play with seat 0 as White (the side option skips the setup screen). */
function fresh(extra: Record<string, string> = {}, seed = 1): ChessGame {
  const st = initChess(seed, { mode: 'vs-ai', options: { side: 'white', ...extra } });
  drainChess(st);
  return st;
}

/** Plays `sans` from whichever seat is to move, as `play` inputs; returns the events. */
function playSan(st: ChessGame, sans: readonly string[]): GameEvent[] {
  const out: GameEvent[] = [];
  for (const san of sans) {
    const i = st.legalSan.findIndex((s) => s === san || s.replace(/[+#]$/, '') === san);
    if (i < 0) throw new Error(`no ${san} in ${st.legalSan.join(' ')}`);
    const m = st.legal[i]!;
    stepChess(st, by(turnSeat(st), { kind: 'play', from: m & 63, to: (m >> 6) & 63, promo: (m >> 12) & 7 }));
    out.push(...drainChess(st));
  }
  return out;
}

/** Types `text` and presses Enter for `seat`. */
function typeMove(st: ChessGame, seat: number, text: string): GameEvent[] {
  stepChess(st, by(seat, { kind: 'type', text }));
  stepChess(st, by(seat, { kind: 'confirm' }));
  return [...drainChess(st)];
}

const results = (ev: readonly GameEvent[]) => ev.filter((e) => e.type === 'result');

describe('chess module: contract', () => {
  it('passes the contract checks and keeps its id', () => {
    expect(validateGame(chess)).toEqual([]);
    expect(chess.meta).toBe(CHESS_META);
    expect(chess.meta.id).toBe('chess');
    expect(chess.meta.pacing).toBe('turn-based');
    expect(chess.meta.needsReleaseEvents).toBe(false);
    for (const cue of chess.events?.cues ?? []) expect(chess.events?.cueFallbacks?.[cue], cue).toBeDefined();
  });

  it('keeps the simulation free of wall clocks and Math.random', () => {
    for (const file of ['module-state.ts', 'search.ts', 'bot.ts', 'module-agent.ts', 'module-save.ts', 'demo.ts', 'logic.ts', 'engine.ts', 'surface-render.ts', 'module-keymap.ts']) {
      const src = readFileSync(join(HERE, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(src, file).not.toMatch(/Math\.random|Date\.now|performance\.now|new Date\(/);
    }
  });

  it('opens on the setup screen without options, and skips it when a side is named', () => {
    const st = initChess(3, { mode: 'vs-ai' });
    expect(st.phase).toBe('setup');
    expect(fresh().phase).toBe('play');
    // Only seat 0 sets the game up.
    stepChess(st, by(1, { kind: 'start' }));
    expect(st.phase).toBe('setup');
    stepChess(st, by(0, { kind: 'move', dir: 'up' }));
    stepChess(st, by(0, { kind: 'move', dir: 'right' }));
    expect(st.setup.clock).toBe(1);
    stepChess(st, by(0, { kind: 'set', field: 'side', value: 1 }));
    stepChess(st, by(0, { kind: 'start' }));
    expect(st.phase).toBe('play');
    expect(st.whiteSeat).toBe(1);
    expect(st.clockBase).toBe(CLOCKS[1]!.base);
    expect(drainChess(st)).toContainEqual({ type: 'cue', cue: CUE.start });
  });

  it('plays to a checkmate with one result naming the winning seat, then the next game', () => {
    const st = fresh();
    const ev = playSan(st, ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7']);
    expect(st.phase).toBe('over');
    expect(st.reason).toBe('checkmate');
    expect(st.winner).toBe(0);
    expect(st.sans.at(-1)).toBe('Qxf7#');
    expect(results(ev)).toEqual([{ type: 'result', outcome: 'win', winner: 0, scores: [1, 0], stats: { game: 1, moves: 7, reason: 1 } }]);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.mate });
    expect(ev).toContainEqual({ type: 'score', player: 0, score: 1 });
    expect(ev.filter((e) => e.type === 'cue' && e.cue === CUE.capture)).toHaveLength(1);
    // No moves after the end, and "next" waits for the result to show.
    stepChess(st, by(1, { kind: 'play', from: parseSq('e8'), to: parseSq('f7'), promo: 0 }));
    expect(st.moves).toHaveLength(7);
    stepChess(st, by(0, { kind: 'next' }));
    expect(st.phase).toBe('over');
    while (st.overFrames < NEXT_DELAY) stepChess(st, []);
    stepChess(st, by(0, { kind: 'next' }));
    // Quick matches go straight on, with the sides swapped.
    expect(st.phase).toBe('play');
    expect(st.game).toBe(1);
    expect(st.whiteSeat).toBe(1);
    expect(st.moves).toEqual([]);
    expect(st.tally).toEqual([1, 0, 0]);
  });

  it('returns to the setup screen after a game that began there', () => {
    const st = initChess(3, { mode: 'vs-ai' });
    stepChess(st, by(0, { kind: 'confirm' }));
    expect(st.phase).toBe('play');
    stepChess(st, by(0, { kind: 'resign' }));
    stepChess(st, by(0, { kind: 'resign' }));
    expect(st.phase).toBe('over');
    for (let i = 0; i < NEXT_DELAY; i++) stepChess(st, []);
    stepChess(st, by(0, { kind: 'confirm' }));
    expect(st.phase).toBe('setup');
    expect(st.game).toBe(1);
  });

  it('only lets the seat to move play, and only legal moves', () => {
    const st = fresh();
    stepChess(st, by(1, { kind: 'play', from: parseSq('e7'), to: parseSq('e5'), promo: 0 }));
    stepChess(st, by(0, { kind: 'play', from: parseSq('e2'), to: parseSq('e5'), promo: 0 }));
    stepChess(st, by(0, { kind: 'play', from: 99, to: -1, promo: 0 }));
    stepChess(st, by(5, { kind: 'play', from: parseSq('e2'), to: parseSq('e4'), promo: 0 }));
    expect(st.moves).toHaveLength(0);
    stepChess(st, by(0, { kind: 'play', from: parseSq('e2'), to: parseSq('e4'), promo: 0 }));
    expect(st.sans).toEqual(['e4']);
    expect(turnSeat(st)).toBe(1);
  });
});

describe('chess module: rules through the step', () => {
  it('castles on either wing, and plays en passant', () => {
    const st = fresh();
    const ev = playSan(st, ['e4', 'd5', 'e5', 'f5', 'exf6', 'Nxf6', 'Nf3', 'Nc6', 'Bc4', 'Bf5', 'O-O', 'Qd7', 'd3', 'O-O-O']);
    expect(st.sans).toContain('exf6');
    expect(st.board[parseSq('g1')]).toBe(6);
    expect(st.board[parseSq('f1')]).toBe(4);
    expect(st.board[parseSq('c8')]).toBe(-6);
    expect(st.board[parseSq('d8')]).toBe(-4);
    expect(ev.filter((e) => e.type === 'cue' && e.cue === CUE.castle)).toHaveLength(2);
  });

  it('asks which piece a pawn promotes to, and puts the chosen one on the board', () => {
    const fen = '8/P6k/8/8/8/8/8/4K3 w - - 0 1';
    const st = fresh();
    setPosition(st, fen);
    // Played without a piece: the choice opens.
    stepChess(st, by(0, { kind: 'play', from: parseSq('a7'), to: parseSq('a8'), promo: 0 }));
    expect(st.moves).toHaveLength(0);
    expect(st.promoTo[0]).toBe(parseSq('a8'));
    stepChess(st, by(0, { kind: 'promo', piece: KNIGHT }));
    expect(st.board[parseSq('a8')]).toBe(KNIGHT);
    expect(drainChess(st)).toContainEqual(expect.objectContaining({ type: 'cue', cue: CUE.promote }));

    // Typed with the piece; and the cursor choice (right twice = bishop... left once = knight).
    const t = fresh();
    setPosition(t, fen);
    typeMove(t, 0, 'a8=R');
    expect(t.board[parseSq('a8')]).toBe(ROOK);
    const c = fresh();
    setPosition(c, fen);
    stepChess(c, by(0, { kind: 'play', from: parseSq('a7'), to: parseSq('a8'), promo: 0 }));
    stepChess(c, by(0, { kind: 'move', dir: 'left' }));
    stepChess(c, by(0, { kind: 'confirm' }));
    expect(c.board[parseSq('a8')]).toBe(KNIGHT);
    // A typed promotion without its piece is not a move yet.
    const u = fresh();
    setPosition(u, fen);
    expect(typedMove(u, 'a8')).toBe(0);
    expect(typedMatches(u, 'a8')).toHaveLength(4);
    typeMove(u, 0, 'a8');
    expect(u.moves).toHaveLength(0);
    expect(u.bump[0]).toBeGreaterThan(0);
    // The letter picks it while the choice is open.
    stepChess(u, by(0, { kind: 'play', from: parseSq('a7'), to: parseSq('a8'), promo: 0 }));
    stepChess(u, by(0, { kind: 'type', text: 'q' }));
    expect(u.board[parseSq('a8')]).toBe(QUEEN);
  });

  it('ends in stalemate as a draw, with its achievement', () => {
    const st = fresh();
    setPosition(st, 'k7/8/1Q6/8/8/8/8/4K3 w - - 0 1');
    const ev = playSan(st, ['Qc7']);
    expect(st.reason).toBe('stalemate');
    expect(st.winner).toBe(-1);
    expect(results(ev)).toEqual([{ type: 'result', outcome: 'draw', scores: [0, 0], stats: { game: 1, moves: 1, reason: 2 } }]);
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.stalemate });
    expect(st.tally).toEqual([0, 0, 1]);
  });

  it('draws by threefold repetition', () => {
    const st = fresh();
    playSan(st, ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']);
    expect(st.phase).toBe('play');
    playSan(st, ['Ng8']);
    expect(st.phase).toBe('over');
    expect(st.reason).toBe('repetition');
  });

  it('draws by the fifty-move rule', () => {
    const st = fresh();
    setPosition(st, 'k7/8/8/8/8/8/8/K6R w - - 99 80');
    playSan(st, ['Rh2']);
    expect(st.reason).toBe('fifty');
    expect(st.winner).toBe(-1);
  });

  it('draws when the last piece that could mate is taken', () => {
    const st = fresh();
    setPosition(st, 'k7/8/8/8/8/8/1r6/KR6 w - - 0 1');
    playSan(st, ['Kxb2']);
    expect(st.phase).toBe('play');
    const s2 = fresh();
    setPosition(s2, 'k7/8/8/8/8/8/1r6/K7 w - - 0 1');
    playSan(s2, ['Kxb2']);
    expect(s2.reason).toBe('insufficient');
  });

  it('sounds a check', () => {
    const st = fresh();
    const ev = playSan(st, ['e4', 'f6', 'Qh5']);
    expect(st.check).toBe(true);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.check });
  });
});

describe('chess module: clocks', () => {
  it('runs the clock of the side to move only, adds the increment, and flags at zero', () => {
    const st = fresh({ clock: '5+3' });
    expect(st.remaining).toEqual([5 * 60 * SIM_HZ, 5 * 60 * SIM_HZ]);
    for (let i = 0; i < 30; i++) stepChess(st, []);
    expect(st.remaining[0]).toBe(5 * 60 * SIM_HZ - 30);
    expect(st.remaining[1]).toBe(5 * 60 * SIM_HZ);
    playSan(st, ['e4']);
    // The move lands before the step's tick, which is then Black's.
    expect(st.remaining[0]).toBe(5 * 60 * SIM_HZ - 30 + 3 * SIM_HZ);
    // Take Black's time down to a few steps.
    st.remaining[1] = 3;
    const ev: GameEvent[] = [];
    for (let i = 0; i < 5; i++) {
      stepChess(st, []);
      ev.push(...drainChess(st));
    }
    expect(st.phase).toBe('over');
    expect(st.reason).toBe('time');
    expect(st.winner).toBe(0);
    expect(st.remaining[1]).toBe(0);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.flag });
  });

  it('calls a flag a draw when the other side could never mate', () => {
    const st = fresh({ clock: '3' });
    setPosition(st, 'k7/p7/8/8/8/8/8/KN6 b - - 0 1');
    st.remaining[1] = 1;
    stepChess(st, []);
    expect(st.reason).toBe('time');
    expect(st.winner).toBe(-1);
  });

  it('ticks once a second in the last ten seconds', () => {
    const st = fresh({ clock: '3' });
    st.remaining[0] = 10 * SIM_HZ + 1;
    const ev: GameEvent[] = [];
    for (let i = 0; i < 2 * SIM_HZ; i++) {
      stepChess(st, []);
      ev.push(...drainChess(st));
    }
    expect(ev.filter((e) => e.type === 'cue' && e.cue === CUE.tick)).toHaveLength(2);
  });

  it('turns takebacks off while a clock runs', () => {
    const st = fresh({ clock: '3' });
    playSan(st, ['e4', 'e5']);
    stepChess(st, by(0, { kind: 'undo' }));
    expect(st.moves).toHaveLength(2);
  });
});

describe('chess module: hands, buttons and resigning', () => {
  it('picks up and puts down with the cursor, and refuses an illegal square', () => {
    const st = fresh();
    expect(st.cursor[0]).toBe(parseSq('e2'));
    stepChess(st, by(0, { kind: 'confirm' }));
    expect(st.selected[0]).toBe(parseSq('e2'));
    stepChess(st, by(0, { kind: 'move', dir: 'up' }));
    stepChess(st, by(0, { kind: 'move', dir: 'up' }));
    stepChess(st, by(0, { kind: 'move', dir: 'up' }));
    stepChess(st, by(0, { kind: 'confirm' }));
    expect(st.moves).toHaveLength(0);
    expect(st.bump[0]).toBeGreaterThan(0);
    stepChess(st, by(0, { kind: 'move', dir: 'down' }));
    stepChess(st, by(0, { kind: 'confirm' }));
    expect(st.sans).toEqual(['e4']);
    // The cursor follows the board as drawn: on a flipped board "up" goes towards rank 1.
    stepChess(st, by(0, { kind: 'flip' }));
    const before = st.cursor[0]!;
    stepChess(st, by(0, { kind: 'move', dir: 'up' }));
    expect(st.cursor[0]).toBe(before + 8);
  });

  it('takes back the reply and the move before it', () => {
    const st = fresh();
    playSan(st, ['e4', 'e5', 'Nf3']);
    stepChess(st, by(0, { kind: 'undo' }));
    // Seat 1 is to move: the take-back undoes only Nf3 (the bot has not answered yet).
    expect(st.sans).toEqual(['e4', 'e5']);
    stepChess(st, by(0, { kind: 'undo' }));
    expect(st.sans).toEqual([]);
    expect(drainChess(st)).toContainEqual({ type: 'cue', cue: CUE.undo });
    stepChess(st, by(0, { kind: 'undo' }));
    expect(st.bump[0]).toBeGreaterThan(0);
  });

  it('resigns on a second press inside the window, not after it', () => {
    const st = fresh();
    stepChess(st, by(0, { kind: 'resign' }));
    for (let i = 0; i < RESIGN_WINDOW + 1; i++) stepChess(st, []);
    stepChess(st, by(0, { kind: 'resign' }));
    expect(st.phase).toBe('play');
    stepChess(st, by(0, { kind: 'resign' }));
    expect(st.phase).toBe('over');
    expect(st.reason).toBe('resign');
    expect(st.winner).toBe(1);
  });

  it('presses the buttons beside the board with the pointer', () => {
    const st = fresh();
    playSan(st, ['e4', 'e5']);
    const press = (btn: number) => stepChess(st, by(0, { kind: 'pointer', press: 'down', cell: -1, opt: -1, btn }));
    press(BUTTONS.indexOf('flip'));
    expect(st.flip[0]).toBe(true);
    press(BUTTONS.indexOf('undo'));
    expect(st.sans).toEqual([]);
    press(BUTTONS.indexOf('resign'));
    press(BUTTONS.indexOf('resign'));
    expect(st.reason).toBe('resign');
  });

  it("idles on a person's turn once nothing is moving, never with a clock or in attract", () => {
    const st = fresh();
    expect(chessIdle(st)).toBe(false);
    for (let i = 0; i <= MAX_THINK + 3; i++) stepChess(st, []);
    expect(chessIdle(st)).toBe(true);
    expect(chessIdle(fresh({ clock: '3' }))).toBe(false);
    expect(chessIdle(initChess(1, { mode: 'attract' }))).toBe(false);
  });
});

describe('chess module: results, XP and the personal best', () => {
  it('gives XP by how the game went for the local seat, none for an abandoned or too-short game', () => {
    const won = { type: 'result', outcome: 'win', winner: 0, stats: { moves: 40, reason: 1 } } as const;
    const lost = { type: 'result', outcome: 'win', winner: 1, stats: { moves: 40, reason: 1 } } as const;
    expect(chess.events?.xpFor).toBe(chessXp);
    expect(baseXpFor(chess, won, 0)).toBe(CHESS_XP.win);
    expect(baseXpFor(chess, lost, 0)).toBe(CHESS_XP.loss);
    expect(baseXpFor(chess, lost, 1)).toBe(CHESS_XP.win);
    expect(baseXpFor(chess, { type: 'result', outcome: 'draw', stats: { moves: 40, reason: 4 } }, 0)).toBe(CHESS_XP.draw);
    expect(baseXpFor(chess, { type: 'result', outcome: 'abandoned' }, 0)).toBe(0);
    // A resignation on move two earns nothing; a seven-ply mate does.
    expect(chessXp({ type: 'result', outcome: 'win', winner: 0, stats: { moves: 2, reason: 6 } })).toBe(0);
    expect(chessXp({ type: 'result', outcome: 'win', winner: 0, stats: { moves: 7, reason: 1 } })).toBe(CHESS_XP.win);
  });

  it('reports a beaten personal best once', () => {
    const st = initChess(1, { mode: 'vs-ai', best: 0, options: { side: 'white' } });
    const ev = playSan(st, ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7']);
    expect(ev).toContainEqual({ type: 'best', player: 0, score: 1, previous: 0 });
  });
});

describe('chess module: determinism and golden replays', () => {
  it('is deterministic over bot games, with and without a clock', () => {
    const seats = [
      { kind: 'bot' as const, name: 'A', level: 'normal' as const },
      { kind: 'bot' as const, name: 'B', level: 'easy' as const },
    ];
    expect(checkDeterminism({ game: chess, seed: 5, steps: 30 * 40, opts: { seats, mode: 'attract' } })).toEqual({ ok: true });
    expect(checkDeterminism({ game: chess, seed: 6, steps: 30 * 20, opts: { seats, mode: 'vs-ai', options: { side: 'random', clock: '3' } } })).toEqual({ ok: true });
  });

  it('does not depend on what earlier searches left in the memo', () => {
    const seats = [
      { kind: 'bot' as const, name: 'A', level: 'hard' as const },
      { kind: 'bot' as const, name: 'B', level: 'normal' as const },
    ];
    const run = () => {
      const st = initChess(9, { mode: 'vs-ai', seats, options: { side: 'white' } });
      for (let i = 0; i < 30 * 12; i++) {
        const inputs: SeatInput<ChessInput>[] = [];
        for (const seat of [0, 1]) {
          const inp = chessBot(st, seat, seats[seat]!.level);
          if (inp) inputs.push({ player: seat, input: inp });
        }
        stepChess(st, inputs);
        drainChess(st);
      }
      return canonicalHash(st);
    };
    const warm = run();
    clearSearchMemo();
    expect(run()).toBe(warm);
  });

  it('replays the golden matches to their pinned hashes', () => {
    for (const run of CHESS_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
  }, 60_000);
});

describe('chess bot', () => {
  it('fits every level inside the think window, and searches off the frame in slices', () => {
    for (const mode of ['play', 'attract'] as const) for (const level of ['easy', 'normal', 'hard'] as const) expect(stepsForBudget(SPECS[mode][level])).toBeLessThanOrEqual(MAX_THINK);
    const st = fresh();
    playSan(st, ['e4']);
    clearSearchMemo();
    for (let t = 0; t < 10; t++) {
      expect(chessBot(st, 1, 'hard')).toBeNull();
      expect(searchProgress(st, 'hard')).toBeLessThanOrEqual(st.turnFrames * SLICE + SLICE);
      stepChess(st, []);
    }
  });

  it('moves on its turn after its think pause, for every level, and only on its turn', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const st = fresh();
      playSan(st, ['d4']);
      expect(chessBot(st, 0, level)).toBeNull();
      let input: ChessInput | null = null;
      while (input === null && st.turnFrames <= MAX_THINK) {
        input = chessBot(st, 1, level);
        if (input === null) stepChess(st, []);
      }
      expect(input?.kind).toBe('play');
      expect(st.turnFrames).toBeGreaterThanOrEqual(thinkFrames(st, level));
      stepChess(st, by(1, input!));
      expect(st.moves).toHaveLength(2);
    }
  });

  it('starts a botted setup screen and goes on in attract only', () => {
    const st = initChess(1, { mode: 'vs-ai' });
    expect(chessBot(st, 0, 'easy')).toBeNull();
    for (let i = 0; i < 4; i++) stepChess(st, []);
    expect(chessBot(st, 0, 'easy')).toEqual({ kind: 'start' });
    expect(chessBot(st, 1, 'easy')).toBeNull();
  });

  it('takes a mate in one at every level', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const st = fresh();
      playSan(st, ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6']);
      let input: ChessInput | null = null;
      while (input === null && st.turnFrames <= MAX_THINK) {
        input = chessBot(st, 0, level);
        if (input === null) stepChess(st, []);
      }
      stepChess(st, by(0, input!));
      expect(st.reason, level).toBe('checkmate');
    }
  });
});

describe('chess agent seats', () => {
  it('offers a scored shortlist of legal moves, best first, only on that seat’s turn', () => {
    const st = fresh();
    playSan(st, ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6']);
    expect(chessCandidates(st, 1)).toEqual([]);
    const c = chessCandidates(st, 0);
    expect(c.length).toBeGreaterThan(1);
    expect(c.length).toBeLessThanOrEqual(SHORTLIST);
    expect(c.length).toBeLessThan(st.legal.length);
    expect(c[0]).toMatchObject({ id: 'h5f7', input: { kind: 'play', from: parseSq('h5'), to: parseSq('f7'), promo: 0 } });
    expect(c[0]!.label).toContain('Qxf7#');
    expect(c[0]!.score).toBeGreaterThan(0.9);
    for (let i = 0; i < c.length; i++) {
      expect(Math.abs(c[i]!.score)).toBeLessThanOrEqual(1);
      if (i > 0) expect(c[i]!.score).toBeLessThanOrEqual(c[i - 1]!.score);
      const inp = c[i]!.input;
      expect(inp.kind === 'play' && st.legal.some((m) => (m & 63) === inp.from && ((m >> 6) & 63) === inp.to)).toBe(true);
    }
    // The same position gives the same list.
    expect(chessCandidates(st, 0)).toEqual(c);
    // Playing the top candidate mates.
    stepChess(st, by(0, c[0]!.input));
    expect(st.reason).toBe('checkmate');
  });

  it('offers start and next outside play', () => {
    const st = initChess(1, { mode: 'vs-ai' });
    expect(chessCandidates(st, 0).map((c) => c.id)).toEqual(['start']);
    expect(chessCandidates(st, 1)).toEqual([]);
  });

  it('describes the game in words', () => {
    const st = fresh({ clock: '3' });
    playSan(st, ['e4', 'e5', 'Nf3']);
    const text = chessPublicState(st, 1);
    expect(text).toContain('You play Black');
    expect(text).toContain('Moves so far: 1. e4 e5 2. Nf3');
    expect(text).toContain('It is your move (Black).');
    expect(text).toContain('FEN: ');
    expect(text).toContain('Clock (3 min)');
    expect(scoreSheet(['e5', 'Nf3'], true)).toBe('1... e5 2. Nf3');
    expect(clockText(SIM_HZ * 65)).toBe('1:05');
    expect(clockText(SIM_HZ * 9 + 3)).toBe('0:09.1');
    expect(scaleScore(0)).toBe(0);
  });
});

describe('chess input', () => {
  const W = 80;
  const H = 24;
  const feed = (ev: InputEvent, view = { width: W, height: H }) => chess.input(ev, { actions: fakeTracker([CHESS_KEYMAP]).feed(ev), view } as never);

  it('maps arrows, Enter, Backspace, letters and commands; needs no key releases', () => {
    expect(feed(key('left'))).toEqual({ kind: 'move', dir: 'left' });
    expect(feed(key('up'))).toEqual({ kind: 'move', dir: 'up' });
    expect(feed(key('enter'))).toEqual({ kind: 'confirm' });
    expect(feed(key('space'))).toEqual({ kind: 'confirm' });
    expect(feed(key('backspace'))).toEqual({ kind: 'erase' });
    expect(feed(key('u'))).toEqual({ kind: 'undo' });
    expect(feed(key('t'))).toEqual({ kind: 'flip' });
    expect(feed(key('r', { mods: 4 }))).toEqual({ kind: 'resign' });
    expect(feed(key('e'))).toEqual({ kind: 'type', text: 'e' });
    expect(feed(key('4'))).toEqual({ kind: 'type', text: '4' });
    expect(feed(key('z'))).toBeNull();
    expect(feed({ type: 'paste', text: 'Nf3 please' } as InputEvent)).toEqual({ kind: 'type', text: 'Nf3eae' });
    expect(moveText('e2-e4!!')).toBe('e2-e4');
    expect(chess.meta.needsReleaseEvents).toBe(false);
  });

  it('has help text for every bound action, and every action bound', () => {
    const bound = new Set(CHESS_KEYMAP.bindings.map((b) => b.action));
    for (const a of CHESS_KEYMAP.actions) {
      expect(bound.has(a.id), a.id).toBe(true);
      expect(a.description?.length ?? 0, a.id).toBeGreaterThan(10);
    }
    for (const b of CHESS_KEYMAP.bindings) expect(CHESS_KEYMAP.actions.some((a) => a.id === b.action)).toBe(true);
  });

  it('maps clicks to board cells, setup options and buttons', () => {
    const lay = chessLayout(W, H);
    const r = cellRect(lay, 6 * 8 + 4);
    expect(feed(mouse('down', r.x + 1, r.y))).toMatchObject({ kind: 'pointer', press: 'down', cell: 52 });
    expect(feed(mouse('up', r.x + 1, r.y))).toMatchObject({ kind: 'pointer', press: 'up', cell: 52 });
    expect(feed(mouse('drag', r.x + 1, r.y))).toMatchObject({ kind: 'pointer', press: 'drag', cell: 52 });
    expect(feed(mouse('down', r.x + 1, r.y, { button: 'right' }))).toEqual({ kind: 'cancel' });
    const flip = lay.buttons[BUTTONS.indexOf('flip')]!;
    expect(feed(mouse('down', flip.x + 1, flip.y))).toMatchObject({ btn: BUTTONS.indexOf('flip') });
    const setup = setupLayout(W, H);
    expect(hitAt(W, H, setup.start.x + 2, setup.start.y).opt).toBe(OPT_START);
    const levelRow = setup.rows.find((row) => row.field === 'level')!;
    const hard = levelRow.items[levelRow.items.length - 1]!;
    expect(hitAt(W, H, hard.x + 1, levelRow.y).opt).toBe(levelRow.form === 'segments' ? optCode('level', 2) : optCode('level', 7));
  });

  it('plays a whole move by clicking, and by dragging', () => {
    const st = fresh();
    const lay = chessLayout(W, H);
    const at = (sq: number) => {
      const r = cellRect(lay, sq);
      return hitAt(W, H, r.x + 1, r.y);
    };
    stepChess(st, by(0, { kind: 'pointer', press: 'down', ...at(parseSq('g1')) }));
    stepChess(st, by(0, { kind: 'pointer', press: 'up', ...at(parseSq('g1')) }));
    expect(st.selected[0]).toBe(parseSq('g1'));
    stepChess(st, by(0, { kind: 'pointer', press: 'down', ...at(parseSq('f3')) }));
    expect(st.sans).toEqual(['Nf3']);
    const s2 = fresh();
    stepChess(s2, by(0, { kind: 'pointer', press: 'down', ...at(parseSq('e2')) }));
    stepChess(s2, by(0, { kind: 'pointer', press: 'drag', ...at(parseSq('e3')) }));
    expect(s2.dragOver[0]).toBe(parseSq('e3'));
    stepChess(s2, by(0, { kind: 'pointer', press: 'up', ...at(parseSq('e4')) }));
    expect(s2.sans).toEqual(['e4']);
    // A drop on an illegal square puts the piece back.
    const s3 = fresh();
    stepChess(s3, by(0, { kind: 'pointer', press: 'down', ...at(parseSq('e2')) }));
    stepChess(s3, by(0, { kind: 'pointer', press: 'up', ...at(parseSq('e5')) }));
    expect(s3.moves).toHaveLength(0);
    expect(s3.dragFrom[0]).toBe(-1);
  });

  it('picks the promotion piece with a click', () => {
    const st = fresh();
    setPosition(st, '8/P6k/8/8/8/8/8/4K3 w - - 0 1');
    stepChess(st, by(0, { kind: 'play', from: parseSq('a7'), to: parseSq('a8'), promo: 0 }));
    // The picker sits on rows 3-4, columns 2-5 as drawn: Q R B N.
    stepChess(st, by(0, { kind: 'pointer', press: 'down', cell: 3 * 8 + 3, opt: -1, btn: -1 }));
    expect(st.board[parseSq('a8')]).toBe(ROOK);
  });

  it('plays the setup screen with the mouse', () => {
    const st = initChess(2, { mode: 'vs-ai' });
    stepChess(st, by(0, { kind: 'pointer', press: 'down', cell: -1, opt: optCode('clock', 3), btn: -1 }));
    expect(st.setup.clock).toBe(3);
    stepChess(st, by(0, { kind: 'pointer', press: 'down', cell: -1, opt: OPT_START, btn: -1 }));
    expect(st.phase).toBe('play');
    expect(st.clockBase).toBe(CLOCKS[3]!.base);
  });

  it('reads typed moves in SAN, loosely, and as coordinates', () => {
    const st = fresh();
    expect(st.legalSan[st.legal.indexOf(typedMove(st, 'Nf3'))]).toBe('Nf3');
    expect(st.legalSan[st.legal.indexOf(typedMove(st, 'nf3'))]).toBe('Nf3');
    expect(st.legalSan[st.legal.indexOf(typedMove(st, 'g1f3'))]).toBe('Nf3');
    expect(typedMove(st, 'Nd4')).toBe(0);
    expect(typedMatches(st, 'N')).toHaveLength(4);
    typeMove(st, 0, 'e4');
    typeMove(st, 1, 'e5');
    typeMove(st, 0, 'Nf3');
    typeMove(st, 1, 'Nc6');
    typeMove(st, 0, 'Bb5');
    typeMove(st, 1, 'a6');
    typeMove(st, 0, '0-0');
    expect(st.sans).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'O-O']);
    // Erase walks back the typed text; a bad entry bumps.
    stepChess(st, by(1, { kind: 'type', text: 'Qz' }));
    expect(st.typed[1]).toBe('Q');
    stepChess(st, by(1, { kind: 'erase' }));
    expect(st.typed[1]).toBe('');
  });

  it('validates untrusted inputs', () => {
    expect(isChessInput({ kind: 'play', from: 12, to: 28, promo: 0 })).toBe(true);
    expect(isChessInput({ kind: 'play', from: 12, to: 64, promo: 0 })).toBe(false);
    expect(isChessInput({ kind: 'play', from: 12, to: 20, promo: 6 })).toBe(false);
    expect(isChessInput({ kind: 'type', text: 'Nf3' })).toBe(true);
    expect(isChessInput({ kind: 'type', text: 'hello world' })).toBe(false);
    expect(isChessInput({ kind: 'pointer', press: 'down', cell: 3, opt: -1, btn: 2 })).toBe(true);
    expect(isChessInput({ kind: 'pointer', press: 'down', cell: 3, opt: -1, btn: 3 })).toBe(false);
    expect(isChessInput({ kind: 'set', field: 'clock', value: CLOCKS.length })).toBe(false);
    expect(isChessInput({ kind: 'next' })).toBe(true);
    expect(isChessInput({ kind: 'wat' })).toBe(false);
    expect(isChessInput(null)).toBe(false);
  });
});

describe('chess saves', () => {
  it('saves nothing before the first move, then round-trips mid-game to the identical state', () => {
    const st = fresh({ clock: '5+3' });
    expect(serializeChess(st)).toBeNull();
    expect(serializeChess(initChess(1, { mode: 'attract' }))).toBeNull();
    playSan(st, ['e4', 'c5', 'Nf3']);
    stepChess(st, by(1, { kind: 'type', text: 'Nc' }));
    for (let i = 0; i < 40; i++) stepChess(st, []);
    drainChess(st);
    const data = JSON.parse(JSON.stringify(serializeChess(st)));
    expect(data.v).toBe(CHESS_META.saveVersion);
    const back = deserializeChess(data);
    expect(canonicalHash({ ...back, musicOn: st.musicOn, events: [] })).toBe(canonicalHash({ ...st, events: [] }));
    // Both go on identically.
    for (const s of [st, back]) {
      playSan(s, ['Nc6']);
      for (let i = 0; i < 10; i++) stepChess(s, []);
      drainChess(s);
    }
    expect(canonicalHash({ ...back, musicOn: true })).toBe(canonicalHash({ ...st, musicOn: true }));
  });

  it('round-trips a finished game, a pending promotion and a game from a set position', () => {
    const over = fresh();
    playSan(over, ['f3', 'e5', 'g4', 'Qh4']);
    const o = deserializeChess(JSON.parse(JSON.stringify(serializeChess(over))));
    expect(o.phase).toBe('over');
    expect(o.reason).toBe('checkmate');
    expect(o.winner).toBe(1);
    const promo = fresh();
    setPosition(promo, '8/P6k/8/8/8/8/8/4K3 w - - 0 1');
    playSan(promo, ['Kd2', 'Kg7', 'Kc3', 'Kf7']);
    stepChess(promo, by(0, { kind: 'play', from: parseSq('a7'), to: parseSq('a8'), promo: 0 }));
    const p = deserializeChess(JSON.parse(JSON.stringify(serializeChess(promo))));
    expect(p.promoTo[0]).toBe(parseSq('a8'));
    stepChess(p, by(0, { kind: 'promo', piece: QUEEN }));
    expect(p.board[parseSq('a8')]).toBe(QUEEN);
  });

  it('rejects impossible or malformed saves', () => {
    const st = fresh();
    playSan(st, ['e4', 'e5']);
    const good = serializeChess(st) as Record<string, unknown>;
    const bad: unknown[] = [
      null,
      [],
      { ...good, v: 99 },
      { ...good, moves: [...(good['moves'] as number[]), 12345] },
      { ...good, moves: [1, 2, 3] },
      { ...good, phase: 'over' },
      { ...good, whiteSeat: 2 },
      { ...good, startFen: 'not a fen' },
      { ...good, startFen: '8/8/8/8/8/8/8/8 w - - 0 1' },
      { ...good, startFen: 'rnbqkbnP/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
      { ...good, tally: [1, 2] },
      { ...good, setup: [9, 0, 0, 0] },
    ];
    for (const b of bad) expect(() => deserializeChess(b as never)).toThrow(/save/);
  });
});
