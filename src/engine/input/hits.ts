/**
 * Hit registry: the clickable regions of the current frame (hint chips, tabs, list rows, session
 * rows). Whoever draws registers regions as it draws, so hit-testing always matches what is on
 * screen, with no layout pass of its own. Later regions are on top, like later drawing.
 */

import { rectContains, type HitRegistry, type HitTarget } from '../contracts/index.js';

/** An empty hit registry. */
export function createHitRegistryImpl(): HitRegistry {
  let targets: HitTarget[] = [];
  return {
    begin(): void {
      targets = [];
    },
    add(target: HitTarget): void {
      if (target.rect.width > 0 && target.rect.height > 0) targets.push(target);
    },
    hitTest(x: number, y: number): HitTarget | undefined {
      for (let i = targets.length - 1; i >= 0; i--) if (rectContains(targets[i]!.rect, x, y)) return targets[i];
      return undefined;
    },
  };
}
