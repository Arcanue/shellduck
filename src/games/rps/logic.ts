/** Pure Rock Paper Scissors rules + local Claude AI. No React here, so it is easy to test. */
export type Move = 'rock' | 'paper' | 'scissors';
export type Side = 'you' | 'claude' | 'draw';
export type Level = 'easy' | 'normal' | 'hard';

export const MOVES: readonly Move[] = ['rock', 'paper', 'scissors'];
/** Rounds needed to win a match. */
export const WIN_TARGET = 3;

// Key beats value.
const BEATS: Record<Move, Move> = { rock: 'scissors', paper: 'rock', scissors: 'paper' };

export const beats = (a: Move, b: Move): boolean => BEATS[a] === b;

export function judge(you: Move, claude: Move): Side {
  if (you === claude) return 'draw';
  return beats(you, claude) ? 'you' : 'claude';
}

/** The move that beats `m`. */
export function counter(m: Move): Move {
  return MOVES.find((x) => beats(x, m))!;
}

export function countMoves(history: Move[]): Record<Move, number> {
  const out: Record<Move, number> = { rock: 0, paper: 0, scissors: 0 };
  for (const m of history) out[m] += 1;
  return out;
}

/** Most thrown move so far (ties go to rock, paper, scissors order). Null with no history. */
export function mostFrequent(history: Move[]): Move | null {
  if (history.length === 0) return null;
  const counts = countMoves(history);
  return MOVES.reduce((best, m) => (counts[m] > counts[best] ? m : best), MOVES[0]!);
}

/**
 * Order-N Markov prediction: look at the last N throws, find every earlier place where the
 * same N throws happened, and return the most common throw that followed them.
 */
function predictOrder(history: Move[], order: number): Move | null {
  if (history.length <= order) return null;
  const ctx = history.slice(-order).join(',');
  const next: Record<Move, number> = { rock: 0, paper: 0, scissors: 0 };
  let seen = false;
  for (let i = order; i < history.length; i++) {
    if (history.slice(i - order, i).join(',') !== ctx) continue;
    next[history[i]!] += 1;
    seen = true;
  }
  if (!seen) return null;
  return MOVES.reduce((best, m) => (next[m] > next[best] ? m : best), MOVES[0]!);
}

/** Predict the human's next throw: order-2 Markov, falling back to order-1. Null if no pattern yet. */
export function markovPredict(history: Move[]): Move | null {
  return predictOrder(history, 2) ?? predictOrder(history, 1);
}

/**
 * Local Claude. Easy throws at random. Normal counters your most frequent throw.
 * Hard predicts your next throw with markovPredict and counters it, with some randomness.
 */
export function localMove(history: Move[], level: Level, rand: () => number = Math.random): Move {
  const random = () => MOVES[Math.floor(rand() * MOVES.length)]!;
  if (level === 'easy') return random();
  if (level === 'normal') {
    const f = mostFrequent(history);
    return f ? counter(f) : random();
  }
  if (rand() < 0.2) return random();
  const p = markovPredict(history);
  return p ? counter(p) : random();
}

/** A playful remark when your habits show, or null. */
export function patternQuip(history: Move[]): string | null {
  if (history.length < 4) return null;
  const last3 = history.slice(-3);
  if (last3.every((m) => m === last3[0])) {
    return `Three ${last3[0]}s in a row. I'm already counting on a fourth.`;
  }
  const top = mostFrequent(history)!;
  if (countMoves(history)[top] / history.length < 0.5) return null;
  const lines: Record<Move, string> = {
    rock: "You love rock, don't you?",
    paper: 'Paper again? Cute. Predictable, but cute.',
    scissors: "Scissors, always scissors. I see you.",
  };
  return lines[top];
}

export function matchWinner(score: { you: number; claude: number }): 'you' | 'claude' | null {
  if (score.you >= WIN_TARGET) return 'you';
  if (score.claude >= WIN_TARGET) return 'claude';
  return null;
}
