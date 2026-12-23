import { describe, expect, it } from 'vitest';
import { IMPACT_LEVELS } from './beak-brawl/surface-scene.js';
import { FLASH_WASH } from './byte-runner/surface-render.js';
import { FLASH_LEVELS } from './cloud-hopper/surface-render.js';
import { CRASH_WASH } from './snake/palette.js';

/** A tint of the whole picture goes this far at most (docs/architecture/ui.md, Motion). */
const MOST = 0.2;

describe('nothing flashes the whole window', () => {
  // At 0.85, 0.55 and 0.45 the end of a run looked like the display flickering (owner, 2026-12-22).
  it.each([
    ['Cloud Hopper', Math.max(...FLASH_LEVELS)],
    ['Snake', CRASH_WASH],
    ['Byte Runner', FLASH_WASH],
  ])('%s: a crash tints the picture', (_game, wash) => {
    expect(wash).toBeGreaterThan(0);
    expect(wash).toBeLessThanOrEqual(MOST);
  });

  it('Beak Brawl: at a knockout the light goes down and comes back in steps', () => {
    let last = 0;
    for (const level of [...IMPACT_LEVELS, 0]) {
      expect(Math.abs(level - last)).toBeLessThanOrEqual(MOST + 1e-9);
      last = level;
    }
  });
});
