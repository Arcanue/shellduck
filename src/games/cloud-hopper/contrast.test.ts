// Cloud Hopper's words and marks read on every built-in theme (GM-09): the HUD chips, Get Ready, the
// pause and game-over cards and the title card, in play and in attract mode.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { cloudHopper } from './engine.js';
import { drainHopper, initHopper, stepHopper, type HopperState } from './module-state.js';
import { SKY_DECOR_GLYPHS } from './surface-render-text.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [117, 39],
  [160, 48],
] as const;
const HARD: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'hard' }];
const NORMAL: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'normal' }];

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function states(): [string, HopperState, RenderCtx['mode']][] {
  const ready = initHopper(7, { best: 12 });
  for (let i = 0; i < 40; i++) stepHopper(ready, []);
  drainHopper(ready);
  const play = runSimulation({ game: cloudHopper, seed: 0x5eed, steps: 60 * 19, opts: { seats: HARD, best: 6 } }).state;
  const night = runSimulation({ game: cloudHopper, seed: 3, steps: 60 * 44, opts: { seats: HARD } }).state;
  const paused = structuredClone(play);
  paused.paused = true;
  let over: HopperState | undefined;
  runSimulation({
    game: cloudHopper,
    seed: 0x5eed,
    steps: 60 * 26,
    opts: { seats: NORMAL, best: 6 },
    onStep: (s) => {
      if (over === undefined && s.over && s.overT > 1.2) over = structuredClone(s);
    },
  });
  if (over === undefined) throw new Error('the seed should crash');
  return [
    ['ready', ready, 'solo'],
    ['play', play, 'solo'],
    ['night', night, 'solo'],
    ['paused', paused, 'solo'],
    ['game over', over, 'solo'],
    ['attract', play, 'attract'],
  ];
}

describe('cloud hopper: contrast on every built-in theme', () => {
  const all = states();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (play, pause, game over, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        // Stars and sparkles over the sky are decoration.
        const decor = (_x: number, _y: number, glyph: string): boolean => SKY_DECOR_GLYPHS.has(glyph);
        for (const [name, state, mode] of all) {
          const s = surface(w, h);
          cloudHopper.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode });
          const bad = contrastViolations(s, decor);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
        const t = surface(w, h);
        cloudHopper.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t, decor);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
