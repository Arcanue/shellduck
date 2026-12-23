/**
 * Four in a Row on the engine: the match state and the pure `step`.
 *
 * Seat 0 plays the cream discs and seat 1 the plum ones, always; who opens alternates by round (seat
 * 0 opens round 1). A match is any number of rounds with a running tally. Each round ends with one
 * result event from the step's neutral point of view: outcome 'win' with the winning seat (the host
 * turns that into win or loss for whoever is local), or 'draw' when the board fills up.
 *
 * Every input names its seat and the step checks it: a seat can only drop on its own turn, only into
 * a column with room, so replays and LAN relays cannot sneak a disc in out of turn.
 *
 * The board uses the classic encoding (logic.ts): 42 cells, row 0 at the top, 0 empty, 1 seat 0's
 * disc, 2 seat 1's. The rules (`dropRow`, `findWin`) are the classic game's own.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { COLS, ROWS, dropRow, findWin, legalCols, type Piece } from './logic.js';
import { FIAR_ID } from './meta.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Steps the winning line takes to light up. */
export const LINE_ANIM = 18;
/** Steps after a round ends before "next round" is accepted (lets the last disc land and the line draw). */
export const NEXT_DELAY = 18;
/** Steps a disc takes to fall `rows` rows (rows + 1 counting the drop zone), about a third of a second at most. */
export function fallFrames(row: number): number {
  return 3 + Math.ceil((row + 1) * 1.2);
}
/** The longest fall (into the bottom row). */
export const MAX_FALL = fallFrames(ROWS - 1);

/** Cues (namespaced `four-in-a-row/<name>`). */
export const CUE = Object.freeze({
  drop: `${FIAR_ID}/drop`,
  line: `${FIAR_ID}/line`,
  draw: `${FIAR_ID}/draw`,
  round: `${FIAR_ID}/round`,
  bump: `${FIAR_ID}/bump`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.drop]: 'sfx.land',
  [CUE.line]: 'sfx.win',
  [CUE.draw]: 'sfx.step',
  [CUE.round]: 'sfx.countdown',
  [CUE.bump]: 'ui.error',
} as const);

/** Achievement ids. */
export const ACHIEVEMENT = Object.freeze({ fullBoard: 'full-board' } as const);

export type Dir = 'left' | 'right';

/**
 * What a step can be told (every input belongs to a seat):
 * - `drop`: drop the seat's disc into column `col` (0–6).
 * - `aim`: point the seat's cursor at a column (mouse hover), without dropping.
 * - `move`, `confirm`: the keyboard cursor; confirm drops at the cursor (or starts the next round).
 * - `next`: start the next round once one has ended.
 */
export type FiarInput =
  | { readonly kind: 'drop'; readonly col: number }
  | { readonly kind: 'aim'; readonly col: number }
  | { readonly kind: 'move'; readonly dir: Dir }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'next' };

export type Phase = 'play' | 'over';

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface FiarGame {
  readonly seed: number;
  /** 42 cells, row-major, row 0 at the top: 0 empty, 1 seat 0's disc, 2 seat 1's. */
  board: Piece[];
  /** Seat to move. */
  turn: number;
  /** Rounds started before this one (round number = round + 1). */
  round: number;
  phase: Phase;
  /** Winning seat, -1 for a draw, -2 while playing. */
  winner: number;
  /** The winning line's cells (four or more), or null. */
  line: number[] | null;
  /** Rounds won by seat 0, by seat 1, and drawn. */
  tally: [number, number, number];
  /** Discs dropped this round. */
  moves: number;
  /** Steps since the turn began (bots think; the host idles once a person's turn has settled). */
  turnFrames: number;
  /** Steps since the round ended. */
  overFrames: number;
  /** The last disc dropped (cell) and steps since (its fall), -1 when none this round. */
  lastCell: number;
  lastFrames: number;
  /** Each seat's column cursor. */
  cursor: [number, number];
  /** An attract-mode match (picker preview). */
  readonly attract: boolean;
  /** Seat 0's best tally to beat this match (GameOpts.best outside LAN), and whether it was beaten. */
  readonly best: number;
  bestBeaten: boolean;
  musicOn: boolean;
  events: GameEvent[];
}

/** Seat that opens round `round` (0-based): alternates, seat 0 first. */
export function starterOf(round: number): number {
  return round % 2;
}

/** The piece value of a seat's disc. */
export function pieceOf(seat: number): Piece {
  return seat === 0 ? 1 : 2;
}

/** An empty board. */
export function emptyCells(): Piece[] {
  return new Array<Piece>(COLS * ROWS).fill(0);
}

/**
 * A fresh match. Deterministic in its arguments. Only `mode` and `best` are read (never the
 * peer-relative seat fields); `best` only outside LAN, where both peers' options agree anyway.
 */
export function initFiar(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'best'>>): FiarGame {
  const best = opts.mode !== 'lan' && opts.mode !== 'attract' && opts.best !== undefined && Number.isFinite(opts.best) ? Math.max(0, Math.floor(opts.best)) : -1;
  return {
    seed: seed >>> 0,
    board: emptyCells(),
    turn: starterOf(0),
    round: 0,
    phase: 'play',
    winner: -2,
    line: null,
    tally: [0, 0, 0],
    moves: 0,
    turnFrames: 0,
    overFrames: 0,
    lastCell: -1,
    lastFrames: 255,
    cursor: [3, 3],
    attract: opts.mode === 'attract',
    best,
    bestBeaten: false,
    musicOn: false,
    events: [],
  };
}

/** `GameModule.step`. */
export function stepFiar(state: FiarGame, inputs: readonly SeatInput<FiarInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.calm' });
  }
  for (const si of inputs) apply(state, si.player, si.input);
  if (state.phase === 'play') state.turnFrames = Math.min(state.turnFrames + 1, 0x7fff);
  else state.overFrames = Math.min(state.overFrames + 1, 0x7fff);
  if (state.lastFrames < 255) state.lastFrames++;
}

/** `GameEvents.drain`. */
export function drainFiar(state: FiarGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * Longest a bot waits on its turn before it moves (its think pause, or its search's node slices:
 * bot.ts keeps both under this). Past it, it must be a person's turn.
 */
export const MAX_THINK = 48;

/**
 * `GameModule.idle`: nothing will change without input once the last disc has landed and the turn
 * has lasted longer than any bot thinks (so it is a person's turn), or once a round's end has
 * settled. Attract matches never idle.
 */
export function fiarIdle(state: FiarGame): boolean {
  if (state.attract) return false;
  if (state.lastFrames <= MAX_FALL) return false;
  if (state.phase === 'over') return state.overFrames > Math.max(LINE_ANIM, NEXT_DELAY);
  return state.turnFrames > MAX_THINK + 2;
}

function apply(state: FiarGame, seat: number, input: FiarInput): void {
  if (seat !== 0 && seat !== 1) return;
  switch (input.kind) {
    case 'drop':
      if (state.phase === 'over') {
        next(state);
        return;
      }
      drop(state, seat, input.col);
      return;
    case 'aim':
      if (state.phase !== 'play' || !isCol(input.col) || state.cursor[seat] === input.col) return;
      state.cursor[seat] = input.col;
      return;
    case 'move': {
      if (state.phase !== 'play') return;
      const c = state.cursor[seat]!;
      state.cursor[seat] = input.dir === 'left' ? (c + COLS - 1) % COLS : (c + 1) % COLS;
      return;
    }
    case 'confirm':
      if (state.phase === 'over') next(state);
      else drop(state, seat, state.cursor[seat]!);
      return;
    case 'next':
      if (state.phase === 'over') next(state);
      return;
    default:
      return;
  }
}

function isCol(col: number): boolean {
  return Number.isInteger(col) && col >= 0 && col < COLS;
}

function drop(state: FiarGame, seat: number, col: number): void {
  if (state.phase !== 'play' || seat !== state.turn || !isCol(col)) return;
  const row = dropRow(state.board, col);
  if (row < 0) {
    state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.6 });
    return;
  }
  const cell = row * COLS + col;
  state.board[cell] = pieceOf(seat);
  state.moves++;
  state.lastCell = cell;
  state.lastFrames = 0;
  state.cursor[seat] = col;
  // Deeper drops sound lower; seat 1 a touch higher so the two colours sound different.
  state.events.push({ type: 'cue', cue: CUE.drop, pitch: (seat === 0 ? 0 : 3) - Math.floor(row / 2), pan: ((col - 3) / 3) * 0.6 });
  const won = findWin(state.board);
  if (won !== null) {
    end(state, won.player === 1 ? 0 : 1, [...won.line]);
    return;
  }
  if (legalCols(state.board).length === 0) {
    end(state, -1, null);
    return;
  }
  state.turn = 1 - state.turn;
  state.turnFrames = 0;
}

function end(state: FiarGame, winner: number, line: number[] | null): void {
  state.phase = 'over';
  state.winner = winner;
  state.line = line;
  state.overFrames = 0;
  const stats = { round: state.round + 1, moves: state.moves };
  if (winner >= 0) {
    state.tally[winner]!++;
    state.events.push(
      { type: 'cue', cue: CUE.line },
      { type: 'score', player: winner, score: state.tally[winner]! },
      { type: 'stat', key: 'rounds', delta: 1 },
    );
    if (winner === 0 && state.best >= 0 && !state.bestBeaten && state.tally[0] > state.best) {
      state.bestBeaten = true;
      state.events.push({ type: 'best', player: 0, score: state.tally[0], previous: state.best });
    }
    state.events.push({ type: 'result', outcome: 'win', winner, scores: [state.tally[0], state.tally[1]], stats });
  } else {
    state.tally[2]++;
    state.events.push(
      { type: 'cue', cue: CUE.draw },
      { type: 'stat', key: 'rounds', delta: 1 },
      { type: 'stat', key: 'draws', delta: 1 },
      { type: 'achievement', id: ACHIEVEMENT.fullBoard },
      { type: 'result', outcome: 'draw', scores: [state.tally[0], state.tally[1]], stats },
    );
  }
}

/** Base XP of a finished round, by how it went for the local seat. */
export const FIAR_XP = Object.freeze({ win: 16, draw: 8, loss: 3 });

/**
 * `GameEvents.xpFor`: a round won, drawn or lost by `player` (the local seat; results are neutral,
 * naming the `winner`). An abandoned round earns nothing (risk R15), and neither does a round in
 * which the local seat cannot have dropped a disc.
 */
export function fiarXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  const moves = result.stats?.['moves'];
  if (moves !== undefined && !(moves > 1)) return 0;
  if (result.outcome === 'draw') return FIAR_XP.draw;
  if (result.outcome === 'loss') return FIAR_XP.loss;
  if (result.outcome === 'win') return result.winner === undefined || result.winner === player ? FIAR_XP.win : FIAR_XP.loss;
  return 0;
}

/** Clears the board for the next round, once the line has had its moment. */
function next(state: FiarGame): void {
  if (state.overFrames < NEXT_DELAY) return;
  state.round++;
  state.board = emptyCells();
  state.turn = starterOf(state.round);
  state.phase = 'play';
  state.winner = -2;
  state.line = null;
  state.moves = 0;
  state.turnFrames = 0;
  state.overFrames = 0;
  state.lastCell = -1;
  state.lastFrames = 255;
  state.events.push({ type: 'cue', cue: CUE.round });
}
