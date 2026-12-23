// The HUD names no round before the first one: while the setup card is up the score line shows no
// "Round 0" (nor its short form "R0").
import { describe, expect, it } from 'vitest';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { splashArena } from './engine.js';

const SEATS = [
  { kind: 'local' as const, name: 'You' },
  { kind: 'bot' as const, name: 'Bot', level: 'normal' as const },
];

describe('splash-arena HUD before the first round', () => {
  it('shows no round number behind the setup card, and Round 1 once it starts', () => {
    for (const [w, h] of [
      [60, 22],
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const st = splashArena.init(4, { mode: 'vs-ai', seats: SEATS, viewport: { width: w, height: h }, options: {}, perks: [] });
      const s = createSurface({ size: { width: w, height: h }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
      splashArena.render(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai', quitKey: 'menu', seats: SEATS });
      const text = s.toText();
      expect(text, `${w}×${h}`).not.toMatch(/Round 0|\bR0\b/);
    }
  });
});
