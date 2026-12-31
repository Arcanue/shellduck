// Drawing: every screen at every size and in every kind of terminal, words that read on every theme,
// and frames that fit the wire.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, createRng } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { beamBot } from './bot.js';
import { beamcatcher } from './engine.js';
import { drainBeam, initBeam, stepBeam } from './module-state.js';
import { scenes } from './testing.js';
import { Phase, type BeamState } from './types.js';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half'];
  const s = createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
  if (glyphTier > 0) s.setPixelMode('half');
  return s;
}
const ctx = (over: Partial<RenderCtx> = {}): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'solo', ...over });

const ALL = scenes();
const SIZES = [[40, 16], [56, 18], [60, 20], [80, 22], [97, 24], [124, 44], [200, 60]] as const;
const TERMINALS = [[1, 'truecolor'], [1, '256'], [1, '16'], [1, 'mono'], [0, 'truecolor'], [0, 'mono']] as const;

describe('drawing', () => {
  it('every screen draws at every size in every terminal, down to one cell, and changes nothing', () => {
    for (const [name, state] of ALL) {
      const before = canonicalHash(state);
      for (const [tier, depth] of TERMINALS) {
        for (const [w, h] of [...SIZES, [1, 1], [12, 4], [32, 11]] as const) {
          for (const mode of ['solo', 'attract'] as const) expect(() => beamcatcher.render(state, surface(w, h, tier, depth), ctx({ mode })), `${name} ${w}×${h}`).not.toThrow();
        }
      }
      expect(canonicalHash(state), name).toBe(before);
    }
  });

  it('ASCII terminals get ASCII only', () => {
    for (const [name, state] of ALL) {
      const s = surface(80, 24, 0, 'mono');
      beamcatcher.render(state, s, ctx());
      expect(s.toText().replace(/[\x20-\x7e\n]/g, ''), name).toBe('');
    }
  });

  it('the first card names the keys, the cards their upgrades, the last card the points, whole, at the smallest size', () => {
    const text = (name: string): string => {
      const s = surface(40, 16, 1);
      beamcatcher.render(ALL.find(([n]) => n === name)![1], s, ctx());
      return s.toText();
    };
    for (const word of ['Space', 'shield', 'F', 'Start']) expect(text('ready')).toContain(word);
    expect(text('ready, tap controls')).toContain('tap');
    expect(text('cards')).toContain('take');
    expect(text('over')).toContain('points');
    expect(text('over')).toContain('Again');
  });

  it('a preview shows no prompt and no best score; the host menu hides every card', () => {
    for (const [name, state] of ALL) {
      const preview = surface(60, 30);
      beamcatcher.render(state, preview, ctx({ mode: 'attract' }));
      for (const word of ['Space', 'Best', 'New best']) expect(preview.toText(), `${name}: ${word}`).not.toContain(word);
      const under = surface(100, 34);
      beamcatcher.render(state, under, ctx({ menuOpen: true }));
      for (const word of ['Space', 'Paused', 'Pick an upgrade', 'points']) expect(under.toText(), `${name}: ${word}`).not.toContain(word);
    }
  });

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: words reach 4.5:1 and marks 3:1 on every screen`, () => {
      for (const [w, h] of [[40, 16], [60, 20], [80, 24], [124, 44]] as const) {
        for (const tier of [0, 1] as const) {
          for (const [name, state] of ALL) {
            for (const over of [{}, { mode: 'attract' as const }, { menuOpen: true }]) {
              const s = surface(w, h, tier);
              beamcatcher.render(state, s, ctx({ theme: theme.tokens, ...over }));
              const bad = contrastViolations(s);
              expect(bad, `${name} ${w}×${h} G${tier}: ${describeViolations(bad)}`).toEqual([]);
            }
          }
          const card = surface(w, h, tier);
          beamcatcher.titleCard!(card, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          expect(contrastViolations(card)).toEqual([]);
        }
      }
    });
  }
});

describe('bytes per frame', () => {
  /** A whole run of the hard bot at 30 frames a second in a `width × height` view. */
  function wire(width: number, height: number, frames: number): { all: number[]; state: BeamState } {
    const caps = testCaps({ colorDepth: 'truecolor' });
    const root = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
    const hooks = createSinkHooks();
    const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
    const state = initBeam(7, {});
    const rng = createRng(0);
    const all: number[] = [];
    for (let f = 0; f < frames && state.phase !== Phase.Over; f++) {
      for (let k = 0; k < 2; k++) {
        const move = beamBot(state, 0, 'hard', rng);
        stepBeam(state, move === null ? [] : [{ player: 0, input: move }]);
        drainBeam(state);
      }
      beamcatcher.render(state, root, ctx());
      all.push(presenter.present(root, { fence: false }).bytes);
    }
    return { all, state };
  }

  // Each draws and encodes 150 seconds of play.
  for (const [w, h] of [[124, 44], [160, 47]] as const) {
    it(`in a ${w}×${h} view a run stays far below the 64 KB of a frame; only a new chapter repaints the picture`, { timeout: 30_000 }, () => {
      const { all, state } = wire(w, h, 30 * 150);
      expect(state.wave).toBeGreaterThanOrEqual(5);
      expect(Math.max(...all), `${w}×${h} largest`).toBeLessThanOrEqual(FRAME_BUDGETS.gpu.bytesPerFrame);
      const sorted = [...all].sort((a, b) => a - b);
      expect(sorted[Math.floor(all.length * 0.99)]!, `${w}×${h} 99th of 100`).toBeLessThanOrEqual(24 * 1024);
      expect(all.reduce((a, b) => a + b, 0) / all.length, `${w}×${h} mean`).toBeLessThanOrEqual(12 * 1024);
    });
  }
});
