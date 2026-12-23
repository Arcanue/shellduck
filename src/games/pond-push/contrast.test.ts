// Pond Push's words and marks read on every built-in theme: the header, the panel or footer, the
// result, pause and setup cards, the title card, in each phase and at several sizes. The pond picture
// itself is half-block pixel art (exempt); the letters drawn on big ducks are checked too.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { pondPush } from './engine.js';
import { OVER_DELAY, drainPond, initPond, stepPond, type PondState } from './module-state.js';

const SIZES = [
  [56, 18],
  [60, 20],
  [77, 23],
  [120, 40],
  [200, 60],
] as const;

function surface(width: number, height: number, tier: 0 | 1 = 1): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: tier, pixelModes: tier === 1 ? ['cell', 'half', 'quadrant'] : ['cell'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

const SEATS = [
  { kind: 'local' as const, name: 'You' },
  { kind: 'bot' as const, name: 'Bot' },
  { kind: 'bot' as const, name: 'Bot' },
];

function states(): [string, PondState, RenderCtx['mode']][] {
  const plan = initPond(2, { mode: 'vs-ai', seats: SEATS });
  stepPond(plan, [{ player: 0, input: { kind: 'aim', duck: 0, dir: 0, power: 4 } }, { player: 1, input: { kind: 'lock' } }]);
  const slide = structuredClone(plan);
  stepPond(slide, [0, 1, 2].map((p) => ({ player: p, input: { kind: 'plan' as const, moves: [0, 1, 2].map(() => ({ dir: (p * 5) % 16, power: 5 })), lock: true } })));
  while (slide.phase !== 'slide' || slide.phaseFrames < 20) stepPond(slide, []);
  const shrink = structuredClone(slide);
  while (shrink.phase !== 'shrink') stepPond(shrink, []);
  const paused = structuredClone(plan);
  stepPond(paused, [{ player: 0, input: { kind: 'pause' } }]);
  const over = initPond(2, { mode: 'vs-ai', seats: SEATS });
  stepPond(over, [{ player: 0, input: { kind: 'plan', moves: [0, 1, 2].map(() => ({ dir: 8, power: 5 })), lock: true } }, { player: 1, input: { kind: 'lock' } }, { player: 2, input: { kind: 'lock' } }]);
  for (let i = 0; i < 3000 && (over.phase !== 'over' || over.phaseFrames < OVER_DELAY); i++) stepPond(over, over.phase === 'plan' ? [1, 2].map((p) => ({ player: p, input: { kind: 'lock' as const } })) : []);
  const all: [string, PondState, RenderCtx['mode']][] = [
    ['plan', plan, 'vs-ai'],
    ['slide', slide, 'vs-ai'],
    ['shrink', shrink, 'vs-ai'],
    ['paused', paused, 'vs-ai'],
    ['over', over, 'vs-ai'],
    ['attract', slide, 'attract'],
    // The match-setup card a hub match opens on.
    ['setup', pondPush.init(2, { mode: 'vs-ai', seats: SEATS.slice(0, 2), viewport: { width: 80, height: 24 }, options: {}, perks: [] }), 'vs-ai'],
  ];
  for (const [, s] of all) drainPond(s);
  return all;
}

describe('pond push: contrast on every built-in theme', () => {
  const all = states();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (every phase, cards, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const tier of [1, 0] as const) {
          for (const [name, state, mode] of all) {
            const s = surface(w, h, tier);
            pondPush.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu', seats: SEATS });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h} G${tier}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
        const t = surface(w, h);
        pondPush.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
