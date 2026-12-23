/**
 * What an agent seat (a provider such as Claude or Codex playing through the hub) sees and may do:
 * `candidates` lists the legal columns with an engine score for ranking, `publicState` describes the
 * position in plain text. Both are pure and never reveal anything the other seat could not see
 * (there is nothing hidden in Four in a Row).
 *
 * The scores come from one exact, node-budgeted search (solver.ts) run at once: candidates are asked
 * for outside the simulation step (the provider layer), and the same position always gets the same
 * scores.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { searchNow } from './bot.js';
import { COLS, ROWS, dropRow } from './logic.js';
import { NEXT_DELAY, type FiarGame, type FiarInput } from './module-state.js';
import { WIN, WIN_SURE, type SearchSpec } from './solver.js';

/** The search behind candidate scores: exact scores for every column, 6 plies, a fixed node budget. */
export const AGENT_SPEC: SearchSpec = Object.freeze({ maxDepth: 6, budget: 60_000, exact: true });

/** Disc letters in the text board: X for seat 0 (cream), O for seat 1 (plum). */
const MARK = ['X', 'O'] as const;
const COLOUR = ['cream', 'plum'] as const;

/** A search score as -1..1: forced wins and losses near the ends (sooner is stronger), the rest squeezed inside ±0.9. */
export function scaleScore(score: number): number {
  if (score >= WIN_SURE) return 1 - (WIN - score) / 100;
  if (score <= -WIN_SURE) return -1 + (WIN + score) / 100;
  return Math.max(-0.9, Math.min(0.9, score / 120)) || 0;
}

/** `GameModule.candidates`: the legal columns for `player`, best first (empty when it is not their turn). */
export function fiarCandidates(state: FiarGame, player: number): readonly Candidate<FiarInput>[] {
  if (player !== 0 && player !== 1) return [];
  if (state.phase === 'over') {
    return state.overFrames >= NEXT_DELAY ? [{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }] : [];
  }
  if (state.turn !== player) return [];
  const result = searchNow(state.board, player, AGENT_SPEC);
  return [...result.moves]
    .sort((a, b) => b.score - a.score || Math.abs(a.col - 3) - Math.abs(b.col - 3) || a.col - b.col)
    .map(({ col, score }) => {
      const row = dropRow(state.board, col);
      const height = ROWS - row;
      return {
        id: `col-${col + 1}`,
        label: `Column ${col + 1} (lands in row ${height} from the bottom)`,
        score: scaleScore(score),
        input: { kind: 'drop', col },
      };
    });
}

/** `GameModule.publicState`: the position as text, from `player`'s side. */
export function fiarPublicState(state: FiarGame, player: number): string {
  const me: number = player === 0 || player === 1 ? player : -1;
  const rows: string[] = [Array.from({ length: COLS }, (_, c) => String(c + 1)).join(' ')];
  for (let r = 0; r < ROWS; r++) {
    const row: string[] = [];
    for (let c = 0; c < COLS; c++) {
      const v = state.board[r * COLS + c]!;
      row.push(v === 0 ? '.' : MARK[v - 1]!);
    }
    rows.push(row.join(' '));
  }
  const lines = [
    `Four in a Row, round ${state.round + 1}. Seven columns numbered 1-7; a disc dropped into a column falls to its lowest empty row. Line up four of your discs across, down or diagonally.`,
    me >= 0 ? `You play ${MARK[me]!} (${COLOUR[me]!}); your opponent plays ${MARK[1 - me]!} (${COLOUR[1 - me]!}). The top line is the column numbers, the last line the bottom row.` : 'X is cream, O is plum.',
    rows.join('\n'),
  ];
  const full = Array.from({ length: COLS }, (_, c) => c).filter((c) => state.board[c] !== 0);
  if (full.length > 0) lines.push(`Full columns: ${full.map((c) => c + 1).join(', ')}.`);
  if (state.phase === 'over') {
    lines.push(state.winner < 0 ? 'The round is a draw: the board is full.' : `${MARK[state.winner]!} won this round${state.winner === me ? ' (you)' : ''}.`);
  } else {
    lines.push(state.turn === me ? `It is your turn (${MARK[me]!}).` : `It is ${MARK[state.turn]!}'s turn.`);
  }
  lines.push(`Rounds won: X ${state.tally[0]}, O ${state.tally[1]}, draws ${state.tally[2]}.`);
  return lines.join('\n');
}
