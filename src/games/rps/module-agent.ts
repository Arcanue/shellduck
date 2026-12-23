/**
 * What an agent seat (a provider such as Claude or Codex playing through the hub) sees and may do:
 * `candidates` lists the three throws (or "next") with a score from the opponent's revealed habits,
 * `publicState` describes the match in plain text.
 *
 * Both read only public state: the scores, the revealed throws and whether each side has locked in.
 * Neither ever reads `hidden`, the round's committed throws, not even the agent's own: the text goes
 * to a model, and over LAN the other seat's throw is not known here before the reveal anyway.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { moveName, predictedCounter } from './bot.js';
import { NEXT_DELAY, REVEAL_MIN, TARGET, beatsMove, type RpsGame, type RpsInput } from './module-state.js';

const LABEL: readonly string[] = Object.freeze(['Rock', 'Paper', 'Scissors']);

/** `GameModule.candidates`: what `player` may do now, best first (empty while nothing is possible). */
export function rpsCandidates(state: RpsGame, player: number): readonly Candidate<RpsInput>[] {
  if (player !== 0 && player !== 1) return [];
  if (state.phase === 'over') {
    return state.phaseFrames >= NEXT_DELAY ? [{ id: 'next', label: 'Start the next match', score: 0, input: { kind: 'next' } }] : [];
  }
  if (state.phase === 'reveal') {
    return state.phaseFrames >= REVEAL_MIN ? [{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }] : [];
  }
  if (state.phase !== 'choose' || state.locked[player]) return [];
  // Score each throw against the throw the opponent's revealed habits predict: the counter 1, the
  // tie 0, the throw it loses to -1. With no pattern yet every throw scores 0 (pure chance).
  const best = predictedCounter(state.history[1 - player]!);
  const out = [0, 1, 2].map((m) => ({
    id: moveName(m),
    label: LABEL[m]!,
    score: best === undefined ? 0 : m === best ? 1 : beatsMove(best, m) ? -1 : 0,
    input: { kind: 'throw' as const, move: m },
  }));
  return out.sort((a, b) => b.score - a.score);
}

/** `GameModule.publicState`: the match as text, from `player`'s side. */
export function rpsPublicState(state: RpsGame, player: number): string {
  const me: 0 | 1 = player === 1 ? 1 : 0;
  const them: 0 | 1 = me === 0 ? 1 : 0;
  const lines = [
    `Rock Paper Scissors, match ${state.match + 1}, first to ${TARGET} round wins. Rock beats scissors, scissors beat paper, paper beats rock.`,
    `Score this match: you ${state.score[me]}, opponent ${state.score[them]} (draws ${state.draws}). Matches won: you ${state.matches[me]}, opponent ${state.matches[them]}.`,
  ];
  const mine = state.history[me];
  const theirs = state.history[them];
  const n = Math.min(10, mine.length, theirs.length);
  if (n > 0) {
    const rounds: string[] = [];
    for (let i = mine.length - n, j = theirs.length - n; i < mine.length; i++, j++) rounds.push(`${moveName(mine[i]!)} vs ${moveName(theirs[j]!)}`);
    lines.push(`Last ${n} revealed rounds (you vs opponent, oldest first): ${rounds.join('; ')}.`);
  } else {
    lines.push('No rounds revealed yet.');
  }
  if (state.phase === 'choose') {
    lines.push(state.locked[me] ? 'You have locked in your throw.' : 'Choose your throw: rock, paper or scissors.');
    lines.push(state.locked[them] ? 'The opponent has locked in a throw (hidden until the reveal).' : 'The opponent is still choosing.');
  } else if (state.phase === 'count') {
    lines.push('Both throws are locked in; the reveal is coming.');
  } else {
    const w = state.roundWinner;
    const a = moveName(state.shown[me]);
    const b = moveName(state.shown[them]);
    lines.push(`Last round: you threw ${a}, the opponent threw ${b}: ${w === -1 ? 'a draw' : w === me ? 'you won it' : 'the opponent won it'}.`);
    if (state.phase === 'over') lines.push(state.matchWinner === me ? 'You won the match.' : 'The opponent won the match.');
  }
  return lines.join('\n');
}
