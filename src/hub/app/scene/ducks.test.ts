import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, GLYPH_CONTRAST, contrastRatio } from '../../../tui/index.js';
import { PixelPainter } from '../../../tui/pixel/index.js';
import type { DuckStageId } from '../duck.js';
import { bigDuck, bigDuckPalette, drawDuck, dressedDuck, duckHeight, fitting, hatRows, lookKey, type DuckLook, type DuckPose } from './ducks.js';

const STAGES: readonly DuckStageId[] = ['duckling', 'fledgling', 'grown', 'seasoned', 'legend'];
const POSES: readonly DuckPose[] = ['idle', 'blink', 'quack', 'flap'];
const BREEDS = ['call', 'pekin', 'mallard', 'rouen', 'khaki-campbell', 'cayuga', 'indian-runner', 'muscovy', 'swedish-blue', 'no-such-breed'];

const every = (check: (name: string, palette: Readonly<Record<string, number>>, stage: DuckStageId, base: number) => void): void => {
  for (const theme of BUILTIN_THEMES)
    for (const breed of BREEDS)
      for (const stage of STAGES) check(`${theme.id} ${breed} ${stage}`, bigDuckPalette(theme.tokens, { stage, breed }), stage, theme.tokens.surface.base);
};

describe('the duck', () => {
  it('looks different at every stage and in every pose', () => {
    expect(new Set(STAGES.map((s) => bigDuck(s).join('\n'))).size).toBe(STAGES.length);
    for (const stage of STAGES) expect(new Set(POSES.map((p) => bigDuck(stage, p).join('\n'))).size, stage).toBe(POSES.length);
  });

  it('has a colour for every letter of every picture', () => {
    every((name, palette, stage) => {
      const letters = new Set(POSES.flatMap((p) => [...bigDuck(stage, p).join('')]).filter((ch) => ch !== '.' && ch !== ' '));
      expect([...letters].filter((l) => palette[l] === undefined), name).toEqual([]);
    });
  });

  // A black Cayuga on the Game Boy screen was 1.7:1 against the background: a smudge, not a duck.
  it('stands out from the background, and its eye from its head', () => {
    every((name, palette, _stage, base) => {
      for (const letter of ['Y', 'C']) expect(contrastRatio(palette[letter]!, base), `${name} ${letter}`).toBeGreaterThanOrEqual(GLYPH_CONTRAST);
      expect(contrastRatio(palette['E']!, palette['C']!), `${name} eye`).toBeGreaterThanOrEqual(GLYPH_CONTRAST);
    });
  });

  it('breeds differ in colour, an unknown one is the classic yellow, and a duckling is downy with a hint of it', () => {
    const t = BUILTIN_THEMES[0]!.tokens;
    const look = (breed: string, stage: DuckStageId = 'grown'): string => JSON.stringify(bigDuckPalette(t, { stage, breed }));
    const known = BREEDS.slice(0, -1);
    expect(new Set(known.map((b) => look(b))).size).toBe(known.length);
    expect(look('no-such-breed')).toBe(look('call'));
    expect(look('cayuga', 'duckling')).not.toBe(look('cayuga'));
    expect(look('cayuga', 'duckling')).not.toBe(look('pekin', 'duckling'));
  });
});

describe('the duck with its things on', () => {
  const HAT: DuckLook = { stage: 'grown', wear: { head: 'wizard-hat', body: 'cape' } };

  it('counts the hat into its height, and leaves it off where it has no room', () => {
    expect(duckHeight(HAT)).toBeGreaterThan(duckHeight({ stage: 'grown' }));
    expect(fitting(HAT, duckHeight(HAT))).toBe(HAT);
    expect(fitting(HAT, duckHeight(HAT) - 1).wear).toEqual({ body: 'cape' });
    // Without a hat there is nothing to leave off.
    const bare: DuckLook = { stage: 'legend', wear: { neck: 'bell' } };
    expect(fitting(bare, 1)).toBe(bare);
  });

  it('asks for two rows at most', () => {
    expect(hatRows({ stage: 'grown' })).toBe(0);
    expect(hatRows(HAT)).toBe(2);
    // An id nobody knows is no hat.
    expect(hatRows({ stage: 'grown', wear: { head: '__proto__' } })).toBe(0);
  });

  it('two looks never share a key', () => {
    const looks: DuckLook[] = [{ stage: 'grown' }, { stage: 'grown', breed: 'call' }, { stage: 'grown', wear: { head: 'bell' } }, { stage: 'grown', wear: { neck: 'bell' } }, { stage: 'legend' }, HAT];
    expect(new Set(looks.map(lookKey)).size).toBe(looks.length);
  });

  it('stands with its own middle on x, whatever it wears and whichever way it looks', () => {
    const t = BUILTIN_THEMES[0]!.tokens;
    const eye = (look: DuckLook, flip: boolean): number => {
      const xs: number[] = [];
      const p = new PixelPainter();
      const box = drawDuck(p, t, { ...look, x: 40, y: 50, flip });
      expect(box.y).toBe(50 - box.height);
      const d = dressedDuck(look);
      d.sprite.forEach((r) => [...r].forEach((ch, x) => void (ch === 'E' && xs.push(flip ? box.x + r.length - 1 - x : box.x + x))));
      return Math.min(...xs);
    };
    for (const flip of [false, true]) {
      const bare = eye({ stage: 'grown' }, flip);
      for (const wear of [{ body: 'cape' }, { body: 'swim-ring' }, { head: 'straw-hat', body: 'backpack' }]) expect(eye({ stage: 'grown', wear }, flip), `${JSON.stringify(wear)} ${flip}`).toBe(bare);
    }
  });
});
