import { describe, expect, it } from 'vitest';

import { fitTitle } from './font.js';

describe('fitTitle', () => {
  it('takes the largest letters that fit, and breaks at spaces', () => {
    expect(fitTitle('Snake', 200, 40)?.scale).toBe(2);
    expect(fitTitle('Snake', 40, 40)?.scale).toBe(1);
    expect(fitTitle('Bug Sweeper', 60, 60, { maxLines: 2, maxScale: 1 })?.lines).toEqual(['BUG', 'SWEEPER']);
    expect(fitTitle('Bug Sweeper', 10, 60)).toBeUndefined();
    expect(fitTitle('Joining…', 200, 40)).toBeDefined();
  });

  // A duck named Zoë was ZO in large letters, and one named 小鸭 had no name at all.
  it.each(['Zoë', 'José', 'Pip_2', '小鸭', 'Утка', '🦆'])('leaves %s to plain text: it has no picture for every letter', (name) => {
    expect(fitTitle(name, 400, 60)).toBeUndefined();
  });
});
