import { describe, expect, it } from 'vitest';

import { randomPick } from './model.js';

describe('Surprise me', () => {
  it('picks a random game other than the current one, uniformly', () => {
    expect(randomPick(1, 0, () => 0.9)).toBe(0);
    const seen = new Set<number>();
    for (let i = 0; i < 20; i++) {
      const pick = randomPick(5, 2, () => i / 20);
      expect(pick).not.toBe(2);
      seen.add(pick);
    }
    expect([...seen].sort()).toEqual([0, 1, 3, 4]);
  });

});
