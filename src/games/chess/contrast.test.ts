// Chess's words and men read on every built-in theme (GM-09): the panel, the status line, the move
// list, the setup card, the promotion choice, the buttons and the title card, in play, at the end of
// a game and in attract, on every colour depth a theme can be drawn at.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { chess } from './engine.js';
import { parseSq } from './logic.js';
import { NEXT_DELAY, drainChess, initChess, setPosition, stepChess, turnSeat, type ChessGame } from './module-state.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [120, 40],
  [200, 60],
] as const;

function surface(width: number, height: number, colorDepth: ColorDepth): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth }, measure: defaultMeasure });
}

function played(sans: readonly string[], settle = 0, options: Record<string, string> = { side: 'white' }): ChessGame {
  const st = initChess(1, { mode: 'vs-ai', options });
  for (const san of sans) {
    const i = st.legalSan.findIndex((s) => s.replace(/[+#]$/, '') === san);
    const m = st.legal[i]!;
    stepChess(st, [{ player: turnSeat(st), input: { kind: 'play', from: m & 63, to: (m >> 6) & 63, promo: (m >> 12) & 7 } }]);
  }
  for (let i = 0; i < settle; i++) stepChess(st, []);
  drainChess(st);
  return st;
}

function promotion(): ChessGame {
  const st = played([]);
  setPosition(st, '8/P6k/8/8/8/8/8/4K3 w - - 0 1');
  stepChess(st, [{ player: 0, input: { kind: 'play', from: parseSq('a7'), to: parseSq('a8'), promo: 0 } }]);
  return st;
}

function holding(): ChessGame {
  const st = played(['e4', 'd5']);
  stepChess(st, [{ player: 0, input: { kind: 'confirm' } }]);
  stepChess(st, [{ player: 0, input: { kind: 'resign' } }]);
  return st;
}

describe('chess: contrast on every built-in theme', () => {
  const all: [string, ChessGame, RenderCtx['mode']][] = [
    ['setup', initChess(1, { mode: 'vs-ai' }), 'vs-ai'],
    ['start', played([]), 'vs-ai'],
    ['holding, resign armed', holding(), 'vs-ai'],
    ['check, clock', played(['e4', 'f6', 'd4', 'g5', 'Qh5'], 0, { side: 'white', clock: '3' }), 'vs-ai'],
    ['promotion', promotion(), 'vs-ai'],
    ['mate', played(['f3', 'e5', 'g4', 'Qh4'], NEXT_DELAY * 2), 'vs-ai'],
    ['attract', played(['e4', 'e5', 'Nf3']), 'attract'],
  ];
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (play, setup, promotion, end of game, attract, title card)`, () => {
      for (const depth of ['truecolor', '256', '16'] as const) {
        for (const [w, h] of SIZES) {
          for (const [name, state, mode] of all) {
            const s = surface(w, h, depth);
            chess.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h} ${depth}: ${describeViolations(bad)}`).toEqual([]);
          }
          const t = surface(w, h, depth);
          chess.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card ${w}×${h} ${depth}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
    });
  }
});
