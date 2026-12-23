/**
 * The scenic games on a terminal with 256 colours (Terminal before macOS 26): a dusky picture keeps
 * its colours (`fitPicture`), and no word is harder to read for it.
 */
import { describe, expect, it } from 'vitest';

import type { Surface } from '../engine/contracts/index.js';
import { xterm256Rgb } from '../engine/contracts/index.js';
import { TEST_THEME } from '../engine/game/testing/fakes.js';
import { createDemoRun } from '../engine/game/index.js';
import { createQuantizer, createSurface, fitPicture } from '../engine/render/index.js';
import { defaultMeasure } from '../engine/render/text-measure.js';
import { contrastRatio } from '../tui/index.js';
import { ENGINE_GAMES } from './catalog.js';

const SIZE = { width: 120, height: 34 };
const { quantize } = createQuantizer('256');

/** Contrast of every letter or digit, by its cell. */
function letters(view: Surface): Map<string, number> {
  const out = new Map<string, number>();
  for (let y = 0; y < view.height; y++)
    for (let x = 0; x < view.width; x++) {
      const c = view.cellAt(x, y)!;
      if (/[\p{L}\p{N}]/u.test(c.glyph)) out.set(`${c.glyph} at ${x},${y}`, contrastRatio(quantize(c.fg), quantize(c.bg)) ?? 21);
    }
  return out;
}
/** The share of the picture the terminal shows in greys. */
function greys(view: Surface): number {
  let n = 0;
  for (let y = 0; y < view.height; y++)
    for (let x = 0; x < view.width; x++) {
      const v = xterm256Rgb(quantize(view.cellAt(x, y)!.bg) & 255);
      if (((v >> 16) & 255) === ((v >> 8) & 255) && ((v >> 8) & 255) === (v & 255)) n++;
    }
  return n / (view.width * view.height);
}

/** The game's demo a few seconds in. */
async function picture(id: string): Promise<Surface> {
  const game = await ENGINE_GAMES.find((g) => g.meta.id === id)!.load();
  const view = createSurface({ size: SIZE, caps: { glyphTier: 2, pixelModes: ['cell', 'half'], colorDepth: '256' }, measure: defaultMeasure });
  const run = createDemoRun({ game, index: 0, size: SIZE, fps: 10, theme: () => TEST_THEME });
  for (let i = 0; i < 40; i++) run.advance();
  run.draw(view, 4000);
  return view;
}

describe('a scenic game in 256 colours', () => {
  it.each(ENGINE_GAMES.filter((g) => g.meta.scenic === true).map((g) => g.meta.id))('%s: keeps its words readable', async (id) => {
    const view = await picture(id);
    const before = letters(view);
    fitPicture(view, { x: 0, y: 0, ...SIZE });
    const after = letters(view);
    expect([...before].filter(([at, ratio]) => ratio >= 3 && after.get(at)! < 3).map(([at, ratio]) => `${at}: ${ratio.toFixed(1)} to ${after.get(at)!.toFixed(1)}`)).toEqual([]);
  });

  it('shows the card table of Quack Bluff in its own colour', async () => {
    const view = await picture('quack-bluff');
    expect(greys(view)).toBeGreaterThan(0.5);
    fitPicture(view, { x: 0, y: 0, ...SIZE });
    expect(greys(view)).toBeLessThan(0.3);
  });
});
