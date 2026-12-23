/** The motion memory: the mark a bar leaves where it stood before it dropped. */

import { describe, expect, it } from 'vitest';
import { Motion } from './pixkit.js';

/** The mark at each time, for the values a bar has from then on. */
function marks(motion: Motion, seen: readonly (readonly [ms: number, value: number])[]): number[] {
  return seen.map(([ms, value]) => {
    motion.now = ms;
    return Math.round(motion.trail('bar', value, 300, 400));
  });
}

describe('Motion.trail', () => {
  it('stays at the old value for the hold, then follows to the new one', () => {
    expect(marks(new Motion(), [[0, 1000], [100, 900], [399, 900], [800, 900]])).toEqual([1000, 1000, 1000, 900]);
    const falling = marks(new Motion(), [[0, 1000], [100, 900], [450, 900], [500, 900], [600, 900]]);
    expect(falling.slice(2).every((v, i, all) => v < 1000 && v > 900 && (i === 0 || v < all[i - 1]!))).toBe(true);
  });

  it('a later drop is marked from where the bar stood, not from the drop before it', () => {
    expect(marks(new Motion(), [[0, 1000], [100, 900], [2000, 900], [2100, 800], [2300, 800]])).toEqual([1000, 1000, 900, 900, 900]);
  });

  it('two drops in quick succession add up', () => {
    expect(marks(new Motion(), [[0, 1000], [100, 900], [200, 800], [450, 800], [950, 800]])).toEqual([1000, 1000, 1000, 1000, 800]);
  });

  it('a rising value takes the mark along, and nothing trails with reduced motion', () => {
    expect(marks(new Motion(), [[0, 500], [100, 1000], [110, 1000]])).toEqual([500, 1000, 1000]);
    const still = new Motion();
    still.still = true;
    expect(marks(still, [[0, 1000], [100, 900]])).toEqual([1000, 900]);
  });
});
