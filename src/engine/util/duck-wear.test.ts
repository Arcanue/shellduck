// What a duck wears: every thing sits on the duck at every stage and in every pose, shows in every
// theme, and an id this build does not know (a newer file, a friend's duck) draws nothing at all.
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, contrastRatio } from '../../tui/index.js';
import type { DuckStageId, DuckWear, WearSlot } from '../contracts/index.js';
import { duckPortrait } from './duck-art.js';
import { WEAR_IDS, bigDuck, bigDuckPalette, dressedDuck, wearColors, wearIcon, type DuckLook, type DuckPose } from './index.js';

const STAGES: readonly DuckStageId[] = ['duckling', 'fledgling', 'grown', 'seasoned', 'legend'];
const POSES: readonly DuckPose[] = ['idle', 'blink', 'quack', 'flap'];
const SLOTS: readonly WearSlot[] = ['head', 'eyes', 'neck', 'body'];
/** Names every object has, and an id of a build to come. */
const STRANGE = ['constructor', '__proto__', 'prototype', 'toString', 'hasOwnProperty', 'valueOf', '', 'jetpack-3000'];

const wearing = (stage: DuckStageId, slot: WearSlot, id: string): DuckLook => ({ stage, wear: { [slot]: id } });
/** A letter that is a thing's, not the duck's. */
const worn = (ch: string): boolean => ch.charCodeAt(0) >= 0xe000;

/** The pixels of a dressed duck, told from the duck's own top left corner. */
function pixels(look: DuckLook, pose: DuckPose): { readonly all: ReadonlyMap<string, string>; readonly things: readonly (readonly [number, number])[] } {
  const d = dressedDuck(look, pose);
  const all = new Map<string, string>();
  const things: [number, number][] = [];
  d.sprite.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === '.' || ch === ' ') return;
      const at: [number, number] = [x - d.left, y - d.rise];
      all.set(at.join(), ch);
      if (worn(ch)) things.push(at);
    }),
  );
  return { all, things };
}

const everywhere = (check: (name: string, stage: DuckStageId, slot: WearSlot, id: string, pose: DuckPose) => void): void => {
  for (const { id, slot } of WEAR_IDS) for (const stage of STAGES) for (const pose of POSES) check(`${id} on a ${stage}, ${pose}`, stage, slot, id, pose);
};

describe('what a duck wears', () => {
  it('there are seven or more things for every place', () => {
    for (const slot of SLOTS) expect(WEAR_IDS.filter((w) => w.slot === slot).length, slot).toBeGreaterThanOrEqual(7);
    expect(new Set(WEAR_IDS.map((w) => w.id)).size).toBe(WEAR_IDS.length);
  });

  it('every thing shows on every stage in every pose', () => {
    everywhere((name, stage, slot, id, pose) => expect(pixels(wearing(stage, slot, id), pose).things.length, name).toBeGreaterThanOrEqual(4));
  });

  it('nothing floats: every pixel of duck and thing hangs together', () => {
    const loose: string[] = [];
    everywhere((name, stage, slot, id, pose) => {
      const { all } = pixels(wearing(stage, slot, id), pose);
      const seen = new Set<string>();
      const next = [[...all.keys()][0]!];
      while (next.length > 0) {
        const at = next.pop()!;
        if (seen.has(at)) continue;
        seen.add(at);
        const [x, y] = at.split(',').map(Number) as [number, number];
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (all.has(`${x + dx},${y + dy}`)) next.push(`${x + dx},${y + dy}`);
      }
      if (seen.size !== all.size) loose.push(name);
    });
    expect(loose).toEqual([]);
  });

  it('sits where it belongs: hats over the eye, glasses at it, the rest under it', () => {
    const wrong: string[] = [];
    everywhere((name, stage, slot, id, pose) => {
      const bare = pixels({ stage: stage === 'legend' ? 'grown' : stage }, 'idle').all;
      const eye = [...bare].filter(([, ch]) => ch === 'E' || ch === 'e').map(([at]) => Number(at.split(',')[1]));
      const ys = pixels(wearing(stage, slot, id), pose).things.map(([, y]) => y);
      const mid = ys.reduce((a, b) => a + b, 0) / ys.length;
      const [first, last] = [Math.min(...eye), Math.max(...eye)];
      if (slot === 'head' ? mid > last : slot === 'eyes' ? mid < first - 1.5 || mid > last + 1.5 : mid <= last) wrong.push(`${name}: middle ${mid.toFixed(1)}, eye ${first}-${last}`);
    });
    expect(wrong).toEqual([]);
  });

  it('a hat rises at most six pixels, and nothing reaches under the feet', () => {
    everywhere((name, stage, slot, id, pose) => {
      const d = dressedDuck(wearing(stage, slot, id), pose);
      expect(d.rise, name).toBeLessThanOrEqual(6);
      expect(d.sprite.length - d.rise, name).toBe(bigDuck(stage === 'legend' ? 'grown' : stage, pose).length);
      expect(new Set(d.sprite.map((r) => r.length)).size, name).toBe(1);
    });
  });

  it('swimming, enough of it stays above the water', () => {
    everywhere((name, stage, slot, id, pose) => {
      const floor = bigDuck(stage === 'legend' ? 'grown' : stage).length - 2;
      expect(pixels(wearing(stage, slot, id), pose).things.filter(([, y]) => y < floor).length, name).toBeGreaterThanOrEqual(4);
    });
  });

  it('the plumage of a seasoned duck and the crown of a legend give way to what is worn there', () => {
    const has = (look: DuckLook, letter: string): boolean => dressedDuck(look).sprite.some((r) => r.includes(letter));
    expect(has({ stage: 'seasoned' }, 'N')).toBe(true);
    expect(has(wearing('seasoned', 'neck', 'red-scarf'), 'N')).toBe(false);
    expect(has(wearing('seasoned', 'head', 'beanie'), 'N')).toBe(true);
    expect(dressedDuck({ stage: 'legend' }).rise).toBe(2);
    expect(dressedDuck(wearing('legend', 'eyes', 'shades')).rise).toBe(2);
    expect(has(wearing('legend', 'neck', 'red-scarf'), 'G')).toBe(true);
    const both = dressedDuck({ stage: 'legend', wear: { head: 'headphones', neck: 'red-scarf' } });
    expect(both.sprite.some((r) => r.includes('G'))).toBe(false);
  });

  it('all four places are worn at once, each with its own colours', () => {
    const wear: DuckWear = { head: 'wizard-hat', eyes: 'shades', neck: 'red-scarf', body: 'cape' };
    const palette = bigDuckPalette(BUILTIN_THEMES[0]!.tokens, { stage: 'grown', wear });
    const letters = new Set(dressedDuck({ stage: 'grown', wear }).sprite.join('').replaceAll('.', '').replaceAll(' ', ''));
    expect([...letters].filter((l) => palette[l] === undefined)).toEqual([]);
    for (const slot of SLOTS) {
      const own = Object.keys(wearColors(BUILTIN_THEMES[0]!.tokens, { [slot]: wear[slot]! }));
      expect(own.some((l) => letters.has(l)), slot).toBe(true);
    }
  });

  it('has a colour for every letter, and all of them stand out from every theme', () => {
    for (const { tokens, id: theme } of BUILTIN_THEMES) {
      for (const { id, slot } of WEAR_IDS) {
        const palette = wearColors(tokens, { [slot]: id });
        const used = new Set([...STAGES.flatMap((s) => [...dressedDuck(wearing(s, slot, id)).sprite.join('')]), ...wearIcon(id).join('')].filter(worn));
        expect([...used].filter((l) => palette[l] === undefined), `${theme} ${id}`).toEqual([]);
        const best = Math.max(...[...used].map((l) => contrastRatio(palette[l]!, tokens.surface.base) ?? 0));
        expect(best, `${theme} ${id}`).toBeGreaterThanOrEqual(1.69);
      }
    }
  });

  it('has a picture of every thing alone that fits a shelf', () => {
    for (const { id } of WEAR_IDS) {
      const icon = wearIcon(id);
      expect(icon.length, id).toBeGreaterThanOrEqual(3);
      expect(icon.length, id).toBeLessThanOrEqual(10);
      expect(Math.max(...icon.map((r) => r.length)), id).toBeLessThanOrEqual(13);
    }
  });
});

describe('an id this build does not know', () => {
  const t = BUILTIN_THEMES[0]!.tokens;
  it.each(STRANGE)('"%s" draws nothing, in no place', (id) => {
    for (const slot of SLOTS) {
      // As it comes out of JSON: "__proto__" is a key of its own there.
      const wear = JSON.parse(`{${JSON.stringify(slot)}:${JSON.stringify(id)},"__proto__":${JSON.stringify(id)}}`) as DuckWear;
      for (const stage of STAGES) {
        const look: DuckLook = { stage, wear };
        for (const pose of POSES) expect(dressedDuck(look, pose)).toEqual(dressedDuck({ stage }, pose));
        expect(bigDuckPalette(t, look)).toEqual(bigDuckPalette(t, { stage }));
        for (const size of ['face', 'bust'] as const) expect(duckPortrait(look, size)).toEqual(duckPortrait({ stage }, size));
      }
      expect(wearColors(t, wear)).toEqual({});
    }
    expect(wearIcon(id)).toEqual([]);
  });

  it('a thing in the wrong place is not worn, and takes nothing off that belongs to the duck', () => {
    const look: DuckLook = { stage: 'legend', wear: { head: 'red-scarf', neck: 'crown', eyes: 'cape' } };
    expect(dressedDuck(look)).toEqual(dressedDuck({ stage: 'legend' }));
  });

  it('one strange thing does not cost the others', () => {
    expect(dressedDuck({ stage: 'grown', wear: { head: 'constructor', neck: 'red-scarf' } })).toEqual(dressedDuck({ stage: 'grown', wear: { neck: 'red-scarf' } }));
  });
});

describe('a portrait with things on', () => {
  it('keeps its size, and shows hats and glasses at every stage', () => {
    for (const stage of STAGES)
      for (const size of ['face', 'bust'] as const) {
        const bare = duckPortrait({ stage }, size);
        for (const { id, slot } of WEAR_IDS) {
          const p = duckPortrait(wearing(stage, slot, id), size);
          const name = `${id} on a ${stage}, ${size}`;
          expect(JSON.stringify([p.length, p[0]?.length]), name).toBe(JSON.stringify([bare.length, bare[0]?.length]));
          if (slot === 'head' || slot === 'eyes') expect([...p.join('')].filter(worn).length, name).toBeGreaterThanOrEqual(3);
        }
      }
  });
});
