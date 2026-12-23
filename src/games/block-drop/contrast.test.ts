// Block Drop's words and marks read on every built-in theme (GM-09): the title in the bank, the
// panel, the buttons, popups, cards and the title card, in play, mid-clear, paused, at the end and
// in attract mode, at hub sizes and on glyph terminals.
import { describe, expect, it } from 'vitest';
import type { GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { blockDrop } from './engine.js';
import { INPUT } from './module-keymap.js';
import { drainBlockDrop, initBlockDrop, stepBlockDrop, type BlockDropGame } from './module-state.js';
import { POND_H, POND_W } from './rules.js';

const SIZES = [
  [44, 18],
  [80, 23],
  [117, 39],
  [160, 48],
] as const;

function surface(width: number, height: number, glyphTier: GlyphTier = 1): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function states(): [string, BlockDropGame, RenderCtx['mode']][] {
  const ready = initBlockDrop(1, { best: 50 });
  const play = runSimulation({ game: blockDrop, seed: 2, steps: 2400, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state;
  const paused = structuredClone(play);
  paused.paused = true;
  const clearing = initBlockDrop(5, { best: 10 });
  stepBlockDrop(clearing, [{ player: 0, input: INPUT.go }]);
  for (let y = POND_H - 2; y < POND_H; y++) for (let x = 0; x < POND_W; x++) clearing.rules.board[y * POND_W + x] = x === 4 ? 0 : 1 + (x % 7);
  clearing.rules.piece = { kind: 1, rot: 0, x: 3, y: 2 };
  stepBlockDrop(clearing, [{ player: 0, input: INPUT.drop }]);
  for (let i = 0; i < 6; i++) stepBlockDrop(clearing, []);
  drainBlockDrop(clearing);
  const over = initBlockDrop(4, { best: 9 });
  stepBlockDrop(over, [{ player: 0, input: INPUT.go }]);
  for (let i = 0; i < 2000 && over.phase === 'play'; i++) stepBlockDrop(over, [{ player: 0, input: INPUT.drop }]);
  for (let i = 0; i < 400; i++) stepBlockDrop(over, []);
  return [
    ['ready', ready, 'solo'],
    ['play', play, 'solo'],
    ['clearing', clearing, 'solo'],
    ['paused', paused, 'solo'],
    ['game over', over, 'solo'],
    ['attract', play, 'attract'],
  ];
}

describe('block-drop: contrast on every built-in theme', () => {
  const all = states();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and marks 3:1 (play, clear, pause, game over, attract, title card)`, () => {
      for (const tier of [1, 0] as const) {
        for (const [w, h] of SIZES) {
          for (const [name, state, mode] of all) {
            const s = surface(w, h, tier);
            blockDrop.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode });
            const bad = contrastViolations(s);
            expect(bad, `${name} G${tier} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
          }
          const t = surface(w, h, tier);
          blockDrop.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card G${tier} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
    });
  }
});
