// Snake's words and marks read on every built-in theme (GM-09): HUD in the hedge, the cards, popups
// and the title card, in play, paused, after a crash and in attract mode, at hub sizes.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { snake } from './engine.js';
import { initSnake, stepSnake, type SnakeGame } from './module-state.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [117, 39],
  [160, 48],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function states(): [string, SnakeGame, RenderCtx['mode']][] {
  const ready = initSnake(1, { best: 50 });
  const play = runSimulation({ game: snake, seed: 2, steps: 2400, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } }).state;
  const paused = structuredClone(play);
  paused.paused = true;
  const over = initSnake(4, { best: 9 });
  stepSnake(over, [{ player: 0, input: { kind: 'go' } }]);
  stepSnake(over, [{ player: 0, input: { kind: 'turn', dir: 'up' } }]);
  for (let i = 0; i < 400; i++) stepSnake(over, []);
  return [
    ['ready', ready, 'solo'],
    ['play', play, 'solo'],
    ['paused', paused, 'solo'],
    ['game over', over, 'solo'],
    ['attract', play, 'attract'],
  ];
}

describe('snake: contrast on every built-in theme', () => {
  const all = states();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (play, pause, game over, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          const s = surface(w, h);
          snake.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode });
          const bad = contrastViolations(s);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
        const t = surface(w, h);
        snake.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
