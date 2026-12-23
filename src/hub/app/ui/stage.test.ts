import { describe, expect, it } from 'vitest';

import { WEAR_IDS } from '../../../engine/util/index.js';
import { bigDuck, duckHeight, type DuckLook } from '../scene/ducks.js';
import { stagePoint, stageTitle } from './stage.js';

/** Rows (from the top) the title and its line take, and the first row the tallest duck reaches. */
function rows(width: number, height: number): { readonly words: number; readonly duck: number } {
  const t = stageTitle(width, height);
  const s = stagePoint(width, height);
  const tallest = Math.max(...(['duckling', 'fledgling', 'grown', 'seasoned', 'legend'] as const).map((stage) => bigDuck(stage).length)) * s.scale;
  return { words: t.words, duck: Math.floor((s.floor - tallest) / 2) };
}

describe('a stage', () => {
  it('keeps the title and its line clear of the duck in every window', () => {
    const covered: string[] = [];
    for (let width = 60; width <= 220; width += 10)
      for (let height = 20; height <= 70; height++) {
        const at = rows(width, height);
        if (at.duck < at.words) covered.push(`${width}×${height}: words to row ${at.words}, duck from ${at.duck}`);
      }
    expect(covered).toEqual([]);
  });

  it('keeps them clear of every hat on every duck, and the feet over the controls', () => {
    const covered: string[] = [];
    for (const stage of ['duckling', 'fledgling', 'grown', 'seasoned', 'legend'] as const)
      for (const { id, slot } of WEAR_IDS) {
        if (slot !== 'head') continue;
        const look: DuckLook = { stage, wear: { head: id } };
        for (let width = 60; width <= 220; width += 20)
          for (let height = 20; height <= 70; height++) {
            const t = stageTitle(width, height, look);
            const s = stagePoint(width, height, look);
            const top = s.floor - duckHeight(look) * s.scale;
            if (top < t.words * 2 || s.floor > (height - 6) * 2) covered.push(`${id} on a ${stage} at ${width}×${height}: words to ${t.words * 2}, hat from ${top}, floor ${s.floor}`);
          }
      }
    expect(covered).toEqual([]);
  });

  it('a duck without a hat stands where it always did', () => {
    for (const [width, height] of [[160, 48], [120, 36], [80, 24], [60, 20]] as const) expect(stagePoint(width, height, { stage: 'legend', wear: { eyes: 'shades', body: 'cape' } })).toEqual(stagePoint(width, height));
  });

  it('draws the duck large at 120×36 and up, and the title too from 43 rows', () => {
    expect(stagePoint(120, 36).scale).toBe(2);
    expect(stagePoint(80, 24).scale).toBe(1);
    expect(stageTitle(160, 48).big).toBe(true);
    expect(stageTitle(120, 36).big).toBe(false);
  });
});
