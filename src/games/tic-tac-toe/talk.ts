/** What the opponent has to say about a round of Tic-Tac-Toe (`GameModule.talk`): who threatens, who blocked, who slept. */

import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, DOOR_OPEN, DREW, GREET, I_BLOCK, I_FORK, I_THREATEN, LOST, ONE_OF_TWO, THINKING, WON, YOUR_TURN, YOU_BLOCK, YOU_FORK, YOU_THREATEN } from '../../engine/util/talk-lines.js';
import type { TttGame } from './module-state.js';
import { emptyCells, lineWinner, solve, winningCell } from './solver.js';

export const TTT_LINES = Object.freeze({
  greet: [...GREET, 'Nine squares. No mercy. Some mercy.', 'Three in a row. How hard can it be?'],
  slip: ['Ooh. I think I see something…', 'That one will be in my memoirs.', 'Hmm, are you sure about that?'],
  middle: ['The middle. Of course. Everybody wants the middle.', 'Straight to the middle. You have done this before.'],
  corner: ['A corner! Sneaky. I like it.', 'Corners are cosy. Good choice.'],
  edge: ['The edge? Interesting. Nobody picks the edge.', 'An edge. You like to live differently.'],
  calmYou: ['I see what you are doing. I think.', 'Mm-hm. As I expected. Sort of.', 'Noted.'],
  calmMe: ['There. A tidy little square.', 'Neat, no? I practised my handwriting.', ...YOUR_TURN],
  drawish: ['This smells like a draw.', 'We are both too good for this. Or too careful.'],
  draw: [...DREW, 'A draw. The board is full and so am I.'],
} satisfies Record<string, readonly string[]>);
const L = TTT_LINES;

const THINK: readonly string[] = Object.freeze([...THINKING, 'Nine squares and {n} worries.', 'Small board. {n} big thoughts.']);

/** Whether `seat` wins by taking the empty `cell`. */
function winsAt(board: readonly number[], seat: number, cell: number): boolean {
  const b = [...board];
  b[cell] = seat;
  return lineWinner(b) !== undefined;
}

/** How many places win at once for `seat`. */
const wins = (board: readonly number[], seat: number): number => emptyCells(board).filter((c) => winsAt(board, seat, c)).length;

/** `GameModule.talk`. */
export function tttTalk(state: TttGame, seat: number): TalkCue | undefined {
  if (seat !== 0 && seat !== 1) return undefined;
  const words = { mine: String(state.tally[seat]), yours: String(state.tally[1 - seat]), round: String(state.round + 1) };
  if (state.phase === 'over') {
    const [mood, lines] = state.winner < 0 ? (['draw', L.draw] as const) : state.winner === seat ? (['win', WON] as const) : (['loss', LOST] as const);
    return { id: `${state.round}:end`, mood, big: true, lines, words };
  }
  const id = `${state.round}:${state.moves}`;
  const thinking = state.turn === seat ? { thinking: { lines: THINK, from: 362, pace: 9_000 * (10 - state.moves) } } : {};
  if (state.moves === 0) return { id, mood: 'greet', big: true, lines: state.round === 0 ? L.greet : AGAIN, words, ...thinking };
  return { id, ...(state.turn === seat ? yourMove(state, seat) : myMove(state, seat)), ...thinking };
}

type Said = Pick<TalkCue, 'mood' | 'lines' | 'big'>;

function before(state: TttGame): number[] {
  const b = [...state.board];
  b[state.lastCell] = -1;
  return b;
}

function yourMove(state: TttGame, seat: number): Said {
  const you = 1 - seat;
  const was = before(state);
  const open = winningCell(state.board, seat) !== undefined;
  if (winsAt(was, seat, state.lastCell)) return open ? { mood: 'threat', big: true, lines: ONE_OF_TWO } : { mood: 'lost', big: true, lines: YOU_BLOCK };
  if (open) return { mood: 'blunder', big: true, lines: DOOR_OPEN };
  const threats = wins(state.board, you);
  if (threats >= 2) return { mood: 'threatened', big: true, lines: YOU_FORK };
  if (threats === 1) return { mood: 'threatened', lines: YOU_THREATEN };
  if (solve(state.board, seat) > 0 && solve(was, you) >= 0) return { mood: 'blunder', big: true, lines: L.slip };
  if (state.moves === 1) return { mood: 'calm', big: true, lines: state.lastCell === 4 ? L.middle : state.lastCell % 2 === 0 ? L.corner : L.edge };
  return { mood: 'calm', lines: L.calmYou };
}

function myMove(state: TttGame, seat: number): Said {
  const you = 1 - seat;
  const threats = wins(state.board, seat);
  // Two ways to win are worth something only when the player does not win first.
  if (threats >= 2 && winningCell(state.board, you) === undefined) return { mood: 'threat', big: true, lines: I_FORK };
  if (winsAt(before(state), you, state.lastCell)) return { mood: 'took', big: true, lines: I_BLOCK };
  if (threats >= 1) return { mood: 'threat', lines: I_THREATEN };
  if (state.moves >= 6 && solve(state.board, you) === 0) return { mood: 'calm', lines: L.drawish };
  return { mood: 'calm', lines: L.calmMe };
}
