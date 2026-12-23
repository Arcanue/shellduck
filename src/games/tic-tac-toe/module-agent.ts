/**
 * What an agent seat (a provider such as Claude or Codex playing through the hub) sees and may do:
 * `candidates` lists the legal moves with a solver score for ranking, `publicState` describes the
 * position in plain text. Both are pure and never reveal anything the other seat could not see
 * (there is nothing hidden in Tic-Tac-Toe).
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { NEXT_DELAY, type TttGame, type TttInput } from './module-state.js';
import { emptyCells, rankMoves } from './solver.js';

const POS: readonly string[] = Object.freeze(['Top left', 'Top', 'Top right', 'Left', 'Centre', 'Right', 'Bottom left', 'Bottom', 'Bottom right']);
const MARK = ['X', 'O'] as const;

/** `GameModule.candidates`: the legal moves for `player`, best first (empty when it is not their turn). */
export function tttCandidates(state: TttGame, player: number): readonly Candidate<TttInput>[] {
  if (player !== 0 && player !== 1) return [];
  if (state.phase === 'over') {
    return state.overFrames >= NEXT_DELAY ? [{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }] : [];
  }
  if (state.turn !== player || emptyCells(state.board).length === 0) return [];
  // Solver scores run from about -18 (losing fast) to 18 (winning fast); scale to -1..1.
  return rankMoves(state.board, player).map(({ cell, score }) => ({
    id: `cell-${cell + 1}`,
    label: `${POS[cell]!} (${cell + 1})`,
    score: Math.max(-1, Math.min(1, score / 18)) || 0,
    input: { kind: 'place', cell },
  }));
}

/** `GameModule.publicState`: the position as text, from `player`'s side. */
export function tttPublicState(state: TttGame, player: number): string {
  const c = (i: number): string => {
    const v = state.board[i]!;
    return v < 0 ? String(i + 1) : MARK[v]!;
  };
  const grid = [0, 3, 6].map((r) => ` ${c(r)} | ${c(r + 1)} | ${c(r + 2)}`).join('\n---+---+---\n');
  const me = player === 0 || player === 1 ? MARK[player] : undefined;
  const lines = [`Tic-Tac-Toe, round ${state.round + 1}.${me === undefined ? '' : ` You play ${me}.`} Empty cells show their number.`, grid];
  if (state.phase === 'over') {
    lines.push(state.winner < 0 ? 'The round is a draw.' : `${MARK[state.winner]!} won this round${state.winner === player ? ' (you)' : ''}.`);
  } else {
    lines.push(state.turn === player ? `It is your turn (${MARK[player]!}).` : `It is ${MARK[state.turn]!}'s turn.`);
  }
  lines.push(`Rounds won: X ${state.tally[0]}, O ${state.tally[1]}, draws ${state.tally[2]}.`);
  return lines.join('\n');
}
