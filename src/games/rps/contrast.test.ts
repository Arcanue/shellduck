// Rock Paper Scissors' words and marks read on every built-in theme: the score and pips, the call,
// the tags, the buttons (cursor, chosen and dimmed), the status row, the side panel and the title
// card, while choosing, counting, after a reveal, at the end of a match and in attract.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { rps } from './engine.js';
import { COUNT_FRAMES, NEXT_DELAY, REVEAL_MIN, TARGET, drainRps, initRps, stepRps, type RpsGame } from './module-state.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [120, 40],
  [200, 60],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function run(st: RpsGame, n: number): RpsGame {
  for (let i = 0; i < n; i++) stepRps(st, []);
  drainRps(st);
  return st;
}

function both(st: RpsGame, a: number, b: number): RpsGame {
  stepRps(st, [{ player: 0, input: { kind: 'throw', move: a } }]);
  stepRps(st, [{ player: 1, input: { kind: 'throw', move: b } }]);
  drainRps(st);
  return st;
}

function over(): RpsGame {
  const st = initRps(1, {});
  for (let i = 0; i < TARGET; i++) {
    if (i > 0) {
      run(st, REVEAL_MIN);
      stepRps(st, [{ player: 0, input: { kind: 'next' } }]);
    }
    both(st, 2, 1);
    run(st, COUNT_FRAMES + 1);
  }
  return run(st, NEXT_DELAY * 2);
}

describe('rps: contrast on every built-in theme', () => {
  const cursor = initRps(1, {});
  stepRps(cursor, [{ player: 0, input: { kind: 'move', dir: 1 } }]);
  const locked = initRps(1, {});
  stepRps(locked, [{ player: 0, input: { kind: 'throw', move: 2 } }]);
  const all: [string, RpsGame, RenderCtx['mode']][] = [
    ['cursor', run(cursor, 2), 'vs-ai'],
    ['locked', run(locked, 2), 'vs-ai'],
    ['count', run(both(initRps(1, {}), 0, 1), 12), 'vs-ai'],
    ['won round', run(both(initRps(1, {}), 1, 0), COUNT_FRAMES + 20), 'vs-ai'],
    ['lost round', run(both(initRps(1, {}), 0, 1), COUNT_FRAMES + 20), 'vs-ai'],
    ['draw', run(both(initRps(1, {}), 2, 2), COUNT_FRAMES + 20), 'vs-ai'],
    ['over', over(), 'vs-ai'],
    ['attract', run(both(initRps(1, { mode: 'attract' }), 0, 2), COUNT_FRAMES + 20), 'attract'],
  ];
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (play, reveal, end of match, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          for (const player of [0, 1]) {
            const s = surface(w, h);
            rps.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player, mode, quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} as ${player} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
        const t = surface(w, h);
        rps.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
