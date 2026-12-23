import { describe, expect, it } from 'vitest';
import { counter, judge, localMove, markovPredict, matchWinner, mostFrequent, patternQuip, type Move } from './logic.js';

describe('rock paper scissors', () => {
  it('judges every pairing', () => {
    expect(judge('rock', 'scissors')).toBe('you');
    expect(judge('scissors', 'paper')).toBe('you');
    expect(judge('paper', 'rock')).toBe('you');
    expect(judge('rock', 'paper')).toBe('claude');
    expect(judge('paper', 'scissors')).toBe('claude');
    expect(judge('scissors', 'rock')).toBe('claude');
    expect(judge('paper', 'paper')).toBe('draw');
  });

  it('counter beats the given move', () => {
    expect(counter('rock')).toBe('paper');
    expect(counter('paper')).toBe('scissors');
    expect(counter('scissors')).toBe('rock');
  });

  it('markov predictor learns a repeating pattern', () => {
    const pattern: Move[] = ['rock', 'paper', 'scissors'];
    const history = Array.from({ length: 4 }, () => pattern).flat();
    // ... paper, scissors -> rock comes next.
    expect(markovPredict(history)).toBe('rock');
    expect(markovPredict([...history, 'rock'])).toBe('paper');
  });

  it('markov predictor has nothing to say without history', () => {
    expect(markovPredict([])).toBeNull();
    expect(markovPredict(['rock'])).toBeNull();
  });

  it('most frequent move', () => {
    expect(mostFrequent(['paper', 'rock', 'paper'])).toBe('paper');
    expect(mostFrequent([])).toBeNull();
  });

  it('normal AI counters your favourite move', () => {
    expect(localMove(['rock', 'rock', 'paper'], 'normal')).toBe('paper');
  });

  it('hard AI counters the predicted throw', () => {
    const history: Move[] = ['scissors', 'rock', 'paper', 'scissors', 'rock', 'paper', 'scissors', 'rock'];
    // Pattern says paper comes next, so play scissors. Use rand() = 0.99 to skip the random branch.
    expect(localMove(history, 'hard', () => 0.99)).toBe('scissors');
  });

  it('easy AI returns a legal move', () => {
    expect(['rock', 'paper', 'scissors']).toContain(localMove([], 'easy'));
  });

  it('match ends at three round wins', () => {
    expect(matchWinner({ you: 2, claude: 2 })).toBeNull();
    expect(matchWinner({ you: 3, claude: 1 })).toBe('you');
    expect(matchWinner({ you: 1, claude: 3 })).toBe('claude');
  });

  it('pattern quip spots a favourite', () => {
    expect(patternQuip(['rock', 'rock', 'paper', 'rock'])).toContain('rock');
    expect(patternQuip(['rock'])).toBeNull();
  });
});
