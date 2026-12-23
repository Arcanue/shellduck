// Merge Up's words and marks read on every built-in theme (GM-09): tile numbers, the panel, the score
// line, the buttons, callouts, the cards and the title card, in play, paused, at the goal, after the
// end and in attract mode, at hub sizes.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { mergeUp } from './engine.js';
import { CARD_DELAY, drainMerge, initMerge, stepMerge, type MergeGame } from './module-state.js';

const SIZES = [
  [30, 13],
  [44, 18],
  [80, 24],
  [117, 39],
  [160, 48],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function board(rows: number[][], best = 100): MergeGame {
  const st = initMerge(1, { best });
  st.board = rows;
  drainMerge(st);
  return st;
}

function states(): [string, MergeGame, RenderCtx['mode']][] {
  const play = runSimulation({ game: mergeUp, seed: 2, steps: 1500, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } }).state;
  const ask = structuredClone(play);
  stepMerge(ask, [{ player: 0, input: { kind: 'restart' } }]);
  const paused = structuredClone(play);
  paused.paused = true;
  const won = board([
    [1024, 1024, 4, 2],
    [8, 16, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  stepMerge(won, [{ player: 0, input: { kind: 'slide', dir: 'left' } }]);
  const over = board(
    [
      [2, 4, 8, 16],
      [32, 64, 128, 256],
      [512, 1024, 2, 4],
      [8, 16, 32, 32],
    ],
    4,
  );
  stepMerge(over, [{ player: 0, input: { kind: 'slide', dir: 'right' } }]);
  for (let i = 0; i < CARD_DELAY + 2; i++) stepMerge(over, []);
  const ladder = board([
    [2, 4, 8, 16],
    [32, 64, 128, 256],
    [512, 1024, 2048, 4096],
    [8192, 16384, 65536, 131072],
  ]);
  return [
    ['play', play, 'solo'],
    ['restart prompt', ask, 'solo'],
    ['paused', paused, 'solo'],
    ['goal', won, 'solo'],
    ['over', over, 'solo'],
    ['every tile', ladder, 'solo'],
    ['attract', play, 'attract'],
  ];
}

describe('merge-up: contrast on every built-in theme', () => {
  const all = states();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (play, prompt, pause, goal, end, every tile, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          const s = surface(w, h);
          mergeUp.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
          const bad = contrastViolations(s);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
        const t = surface(w, h);
        mergeUp.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
