import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

import { ConcurrentRoot } from './reconciler.js';

describe('reconciler constants', () => {
  it('match react-reconciler/constants', () => {
    const constants = createRequire(import.meta.url)('react-reconciler/constants') as Record<string, number>;
    expect(ConcurrentRoot).toBe(constants.ConcurrentRoot);
    expect(constants.DiscreteEventPriority).toBe(2);
    expect(constants.DefaultEventPriority).toBe(32);
    expect(constants.NoEventPriority).toBe(0);
  });
});
