/**
 * What the opponent has to say about a round of Four in a Row (`GameModule.talk`): who threatens, who
 * blocked, who slept, and from a small search (about two milliseconds, once per disc) who can force a
 * win from here.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, BAD_MOVE, DOOR_OPEN, DREW, GOOD_MOVE, GREET, I_BLOCK, I_FORK, I_THREATEN, LOST, ONE_OF_TWO, THINKING, WON, YOUR_TURN, YOU_BLOCK, YOU_FORK, YOU_THREATEN } from '../../engine/util/talk-lines.js';
import { searchNow, winningCol } from './bot.js';
import { COLS, dropRow, legalCols } from './logic.js';
import { pieceOf, type FiarGame } from './module-state.js';
import { Position, WIN_SURE, boardKey, type SearchResult, type SearchSpec } from './solver.js';

export const FIAR_LINES = Object.freeze({
  greet: [...GREET, 'Seven columns. I have a favourite. Not telling.', 'Gravity is on my side today.'],
  middle: ['The middle. Everybody loves the middle.', 'Straight down the middle. Classic.'],
  edge: ['Right at the edge. Bold.', 'The edge? The view is nice there.'],
  good: [...GOOD_MOVE, 'Good spot. I wanted that one.', "I'd have dropped it there too."],
  slip: [...BAD_MOVE, 'Thank you. That helps a lot.'],
  doomed: ['Hm. I do not like where this is going.', 'I have a bad feeling. In all seven columns.', 'You see it too, right? I hoped you would not.'],
  mating: ['I can see the end from here.', 'You cannot stop this one. Sorry!', 'It is over. You just do not know it yet.'],
  calmYou: ['I see what you are doing. I think.', 'Plonk. Good sound.', 'Mm-hm. As I expected. Sort of.', 'Noted.'],
  calmMe: ['Plonk.', 'Part of a plan. Mostly gravity.', 'That disc knows what it is doing.', 'Watch that one. Or this one. Watch them all.', ...YOUR_TURN],
  draw: [...DREW, 'All full. We should have ordered a bigger board.'],
} satisfies Record<string, readonly string[]>);
const L = FIAR_LINES;

const THINK: readonly string[] = Object.freeze([...THINKING, '{n} discs dropped. In my head.', 'Column four. No. {n} other plans.', 'If you go there, I go… {n} times over.']);

const JUDGE: SearchSpec = Object.freeze({ maxDepth: 8, budget: 40_000, exact: false });
const KEEP = 6;
const judged = new Map<string, SearchResult>();

/** The board as the search sees it for the seat to move (kept for the last few). */
function judge(board: readonly number[], seat: number): SearchResult {
  const key = `${seat}${boardKey(board)}`;
  let hit = judged.get(key);
  if (hit === undefined) {
    hit = searchNow(board, seat, JUDGE);
    judged.set(key, hit);
    if (judged.size > KEEP) judged.delete(judged.keys().next().value!);
  }
  return hit;
}
const scoreOf = (r: SearchResult): number => r.moves.find((m) => m.col === r.col)?.score ?? 0;

/** Columns that win at once for `seat`. */
function wins(board: readonly number[], seat: number): number {
  const pos = new Position(board);
  let n = 0;
  for (let c = 0; c < COLS; c++) {
    if (!pos.canPlay(c)) continue;
    if (pos.play(c, seat)) n++;
    pos.undo(c);
  }
  return n;
}

const CUES_OF = new WeakMap<FiarGame, { readonly key: string; readonly cue: TalkCue }>();

/** `GameModule.talk`. */
export function fiarTalk(state: FiarGame, seat: number): TalkCue | undefined {
  if (seat !== 0 && seat !== 1) return undefined;
  // Asked for in every frame, worked out once per disc.
  const key = `${seat}/${state.round}/${state.phase}/${state.turn}/${boardKey(state.board)}`;
  const kept = CUES_OF.get(state);
  if (kept?.key === key) return kept.cue;
  const cue = cueOf(state, seat);
  CUES_OF.set(state, { key, cue });
  return cue;
}

function cueOf(state: FiarGame, seat: number): TalkCue {
  const words = { mine: String(state.tally[seat]), yours: String(state.tally[1 - seat]), round: String(state.round + 1) };
  if (state.phase === 'over') {
    const [mood, lines] = state.winner < 0 ? (['draw', L.draw] as const) : state.winner === seat ? (['win', WON] as const) : (['loss', LOST] as const);
    return { id: `${state.round}:end`, mood, big: true, lines, words };
  }
  const id = `${state.round}:${state.moves}`;
  const thinking = state.turn === seat ? { thinking: { lines: THINK, from: legalCols(state.board).length * 49, pace: 60_000 * legalCols(state.board).length } } : {};
  if (state.moves === 0 || state.lastCell < 0) return { id, mood: 'greet', big: true, lines: state.round === 0 ? L.greet : AGAIN, words, ...thinking };
  return { id, ...(state.turn === seat ? yourMove(state, seat) : myMove(state, seat)), ...thinking };
}

type Said = Pick<TalkCue, 'mood' | 'lines' | 'big'>;

/** The board before the last disc. */
function before(state: FiarGame): number[] {
  const b = [...state.board] as number[];
  b[state.lastCell] = 0;
  return b;
}

function yourMove(state: FiarGame, seat: number): Said {
  const you = 1 - seat;
  const col = state.lastCell % COLS;
  const was = before(state);
  const open = winningCol(state.board, seat) !== undefined;
  if (winsAt(was, seat, col)) return open ? { mood: 'threat', big: true, lines: ONE_OF_TWO } : { mood: 'lost', big: true, lines: YOU_BLOCK };
  if (open) return { mood: 'blunder', big: true, lines: DOOR_OPEN };
  const threats = wins(state.board, you);
  if (threats >= 2) return { mood: 'threatened', big: true, lines: YOU_FORK };
  if (threats === 1) return { mood: 'threatened', lines: YOU_THREATEN };
  const now = judge(state.board, seat);
  if (scoreOf(now) < -WIN_SURE) return { mood: 'threatened', big: true, lines: L.doomed };
  const then = judge(was, you);
  if (scoreOf(now) > WIN_SURE && scoreOf(then) > -WIN_SURE) return { mood: 'blunder', big: true, lines: L.slip };
  if (state.moves === 1 && (col === 3 || col === 0 || col === 6)) return { mood: 'calm', big: true, lines: col === 3 ? L.middle : L.edge };
  if (state.moves > 4 && then.col === col) return { mood: 'strong', lines: L.good };
  return { mood: 'calm', lines: L.calmYou };
}

function myMove(state: FiarGame, seat: number): Said {
  const you = 1 - seat;
  const threats = wins(state.board, seat);
  const youWin = winningCol(state.board, you) !== undefined;
  // Two ways to win are worth something only when the player does not win first.
  if (threats >= 2 && !youWin) return { mood: 'threat', big: true, lines: I_FORK };
  if (winsAt(before(state), you, state.lastCell % COLS)) return { mood: 'took', big: true, lines: I_BLOCK };
  if (threats >= 1) return { mood: 'threat', lines: I_THREATEN };
  if (!youWin && scoreOf(judge(state.board, you)) < -WIN_SURE) return { mood: 'threat', big: true, lines: L.mating };
  return { mood: 'calm', lines: L.calmMe };
}

/** Whether `seat` would have won by dropping into `col`. */
function winsAt(board: readonly number[], seat: number, col: number): boolean {
  if (dropRow(board as Parameters<typeof dropRow>[0], col) < 0) return false;
  return new Position(board).play(col, pieceOf(seat) - 1);
}
