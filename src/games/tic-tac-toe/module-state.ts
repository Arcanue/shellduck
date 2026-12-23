/**
 * Tic-Tac-Toe on the engine: the match state and the pure `step`.
 *
 * Seat 0 plays X and seat 1 plays O, always; who starts alternates by round (seat 0 starts round 1).
 * A match is any number of rounds with a running tally. Each round ends with one result event from
 * the step's neutral point of view: outcome 'win' with the winning seat (the host turns that into
 * win or loss for whoever is local), or 'draw'.
 *
 * Every input names its seat, and the step checks it: a seat can only place on its own turn, only on
 * an empty cell, so replays and LAN relays cannot sneak in a move out of turn.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { TTT_ID } from './meta.js';
import { emptyCells, lineWinner } from './solver.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Steps a placed mark animates for (pop-in), and the win line draws over. */
export const PLACE_ANIM = 9;
export const LINE_ANIM = 18;
/** Steps after a round ends before "next round" is accepted (lets the line draw). */
export const NEXT_DELAY = 15;

/** Cues (namespaced `tic-tac-toe/<name>`). */
export const CUE = Object.freeze({
  place: `${TTT_ID}/place`,
  line: `${TTT_ID}/line`,
  draw: `${TTT_ID}/draw`,
  round: `${TTT_ID}/round`,
  bump: `${TTT_ID}/bump`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.place]: 'sfx.step',
  [CUE.line]: 'sfx.win',
  [CUE.draw]: 'sfx.land',
  [CUE.round]: 'sfx.countdown',
  [CUE.bump]: 'ui.error',
} as const);

/** Achievement ids. */
export const ACHIEVEMENT = Object.freeze({ stalemate: 'stalemate' } as const);

export type Dir = 'up' | 'down' | 'left' | 'right';

/**
 * What a step can be told (every input belongs to a seat):
 * - `place`: put the seat's mark on `cell` (0–8, row-major).
 * - `move`, `confirm`: the keyboard cursor; confirm places at the cursor.
 * - `next`: start the next round once one has ended.
 */
export type TttInput =
  | { readonly kind: 'place'; readonly cell: number }
  | { readonly kind: 'move'; readonly dir: Dir }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'next' };

export type Phase = 'play' | 'over';

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface TttGame {
  readonly seed: number;
  /** Nine cells, row-major: -1 empty, else the seat (0 = X, 1 = O). */
  board: number[];
  /** Seat to move. */
  turn: number;
  /** Rounds started before this one (round number = round + 1). */
  round: number;
  phase: Phase;
  /** Winning seat, -1 for a draw, -2 while playing. */
  winner: number;
  /** The winning line's cells, or null. */
  line: number[] | null;
  /** Rounds won by seat 0, by seat 1, and drawn. */
  tally: [number, number, number];
  /** Marks placed this round. */
  moves: number;
  /** Steps since the turn began (bots think, the host idles once a human's turn has settled). */
  turnFrames: number;
  /** Steps since the round ended. */
  overFrames: number;
  /** Last placed cell and steps since (pop-in), -1 when none this round. */
  lastCell: number;
  lastFrames: number;
  /** Each seat's keyboard cursor. */
  cursor: [number, number];
  /** An attract-mode match (picker preview). */
  readonly attract: boolean;
  musicOn: boolean;
  events: GameEvent[];
}

/** Seat that starts round `round` (0-based): alternates, seat 0 first. */
export function starterOf(round: number): number {
  return round % 2;
}

/** A fresh match. Deterministic in its arguments (the seed only feeds the bots' think jitter). */
export function initTtt(seed: number, opts: Partial<Pick<GameOpts, 'mode'>>): TttGame {
  return {
    seed: seed >>> 0,
    board: [-1, -1, -1, -1, -1, -1, -1, -1, -1],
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
    cursor: [4, 4],
    attract: opts.mode === 'attract',
    musicOn: false,
    events: [],
  };
}

/** `GameModule.step`. */
export function stepTtt(state: TttGame, inputs: readonly SeatInput<TttInput>[]): void {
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
export function drainTtt(state: TttGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** Longest a bot thinks before it moves (bot.ts keeps under this). */
export const MAX_THINK = 40;

/**
 * `GameModule.idle`: nothing will change without input once animations are done and the turn has
 * lasted longer than any bot thinks (so it is a person's turn), or once a round's end has settled.
 * Attract matches never idle.
 */
export function tttIdle(state: TttGame): boolean {
  if (state.attract) return false;
  if (state.lastFrames < PLACE_ANIM) return false;
  if (state.phase === 'over') return state.overFrames > Math.max(LINE_ANIM, NEXT_DELAY);
  return state.turnFrames > MAX_THINK + 2;
}

function apply(state: TttGame, seat: number, input: TttInput): void {
  if (seat !== 0 && seat !== 1) return;
  switch (input.kind) {
    case 'place':
      if (state.phase === 'over') {
        next(state);
        return;
      }
      place(state, seat, input.cell);
      return;
    case 'move': {
      if (state.phase !== 'play') return;
      const c = state.cursor[seat]!;
      const x = c % 3;
      const y = Math.floor(c / 3);
      const nx = input.dir === 'left' ? (x + 2) % 3 : input.dir === 'right' ? (x + 1) % 3 : x;
      const ny = input.dir === 'up' ? (y + 2) % 3 : input.dir === 'down' ? (y + 1) % 3 : y;
      state.cursor[seat] = ny * 3 + nx;
      return;
    }
    case 'confirm':
      if (state.phase === 'over') next(state);
      else place(state, seat, state.cursor[seat]!);
      return;
    case 'next':
      if (state.phase === 'over') next(state);
      return;
    default:
      return;
  }
}

function place(state: TttGame, seat: number, cell: number): void {
  if (state.phase !== 'play' || seat !== state.turn) return;
  if (!Number.isInteger(cell) || cell < 0 || cell > 8) return;
  if (state.board[cell] !== -1) {
    state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.6 });
    return;
  }
  state.board[cell] = seat;
  state.moves++;
  state.lastCell = cell;
  state.lastFrames = 0;
  state.cursor[seat] = cell;
  // X a touch lower than O, so the two marks sound different.
  state.events.push({ type: 'cue', cue: CUE.place, pitch: seat === 0 ? 0 : 5, pan: ((cell % 3) - 1) * 0.4 });
  const won = lineWinner(state.board);
  if (won !== undefined) {
    end(state, won.seat, [...won.line]);
    return;
  }
  if (emptyCells(state.board).length === 0) {
    end(state, -1, null);
    return;
  }
  state.turn = 1 - state.turn;
  state.turnFrames = 0;
}

function end(state: TttGame, winner: number, line: number[] | null): void {
  state.phase = 'over';
  state.winner = winner;
  state.line = line;
  state.overFrames = 0;
  if (winner >= 0) {
    state.tally[winner]!++;
    state.events.push(
      { type: 'cue', cue: CUE.line },
      { type: 'score', player: winner, score: state.tally[winner]! },
      { type: 'stat', key: 'rounds', delta: 1 },
      { type: 'result', outcome: 'win', winner, stats: { round: state.round + 1, moves: state.moves } },
    );
  } else {
    state.tally[2]++;
    state.events.push(
      { type: 'cue', cue: CUE.draw },
      { type: 'stat', key: 'rounds', delta: 1 },
      { type: 'stat', key: 'draws', delta: 1 },
      { type: 'achievement', id: ACHIEVEMENT.stalemate },
      { type: 'result', outcome: 'draw', stats: { round: state.round + 1, moves: state.moves } },
    );
  }
}

/** Base XP of a finished round, by how it went for the local seat. */
export const TTT_XP = Object.freeze({ win: 12, draw: 6, loss: 2 });

/**
 * `GameEvents.xpFor`: a round won, drawn or lost by `player` (the local seat; results are neutral,
 * naming the `winner`). An abandoned round earns nothing (risk R15), and neither does a round the
 * local seat never moved in.
 */
export function tttXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  const moves = result.stats?.['moves'];
  if (moves !== undefined && !(moves > 1)) return 0;
  if (result.outcome === 'draw') return TTT_XP.draw;
  if (result.outcome === 'loss') return TTT_XP.loss;
  if (result.outcome === 'win') return result.winner === undefined || result.winner === player ? TTT_XP.win : TTT_XP.loss;
  return 0;
}

/** Clears the board for the next round, once the line has had its moment. */
function next(state: TttGame): void {
  if (state.overFrames < NEXT_DELAY) return;
  state.round++;
  state.board = [-1, -1, -1, -1, -1, -1, -1, -1, -1];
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
