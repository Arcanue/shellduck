// The picker preview: opens in the middle of the action, ends by itself, and stays inside the hub's
// budgets: step and draw in 2 ms a frame, about 4 KB a frame on the wire.
import { describe, expect, it } from 'vitest';
import type { FrameStats, RootSurface } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, DEMO_MAX_FPS, DEMO_MIN_FPS, demoFps, runDemoHeadless, startDemo } from '../../engine/game/demo.js';
import type { GameDisplay } from '../../engine/game/display.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { manualClock } from '../../engine/loop/index.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { TIME_SLACK, framesOver } from '../../engine/testing/slack.js';
import { demoSlot } from '../../hub/app/ui/sizes.js';
import { previewByteBudget, previewDisplay } from '../../hub/preview.js';
import { DUCK } from '../../tui/themes/index.js';
import { BEAMCATCHER_DEMO, BeamDemoRun, DEMO_FPS, DEMO_LOOP_MS, DEMO_OPENINGS } from './demo.js';
import { beamcatcher } from './engine.js';
import { Phase } from './types.js';

const surface = (width: number, height: number): RootSurface => createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });

describe('beamcatcher attract demo', () => {
  it('runs at a rate the picker allows, and every seed opens in play on its own wave', () => {
    expect(demoFps(BEAMCATCHER_DEMO)).toBe(DEMO_FPS);
    expect(DEMO_FPS).toBeGreaterThanOrEqual(DEMO_MIN_FPS);
    expect(DEMO_FPS).toBeLessThanOrEqual(DEMO_MAX_FPS);
    for (const [seed, wave] of DEMO_OPENINGS) expect(new BeamDemoRun({ width: 60, height: 36 }, seed).state, `seed ${seed}`).toMatchObject({ phase: Phase.Play, wave });
  });

  it('the same seed is the same preview, and drawing changes nothing', () => {
    const [seed] = DEMO_OPENINGS[0]!;
    const a = new BeamDemoRun({ width: 60, height: 36 }, seed);
    const b = new BeamDemoRun({ width: 44, height: 18 }, seed);
    const view = surface(44, 18);
    for (let i = 0; i < 150; i++) {
      a.step();
      b.step();
      b.draw(view, { timeMs: i * 66, theme: TEST_THEME, reducedMotion: false });
    }
    expect(canonicalHash(b.state)).toBe(canonicalHash(a.state));
  });

  it(`steps and draws a frame in ${DEMO_FRAME_BUDGET_MS} ms`, () => {
    for (let index = 0; index < DEMO_OPENINGS.length; index++) {
      let best: ReturnType<typeof runDemoHeadless> | undefined;
      for (let attempt = 0; attempt < 3 && (best === undefined || framesOver(best) > 2); attempt++) {
        const r = runDemoHeadless(beamcatcher, surface(60, 36), { theme: TEST_THEME, index });
        if (best === undefined || framesOver(r) < framesOver(best)) best = r;
      }
      const detail = `seed ${index}: ${framesOver(best!)} of ${best!.frameMs.length} over, max ${best!.maxFrameMs.toFixed(2)} ms, mean ${best!.meanFrameMs.toFixed(3)} ms`;
      expect(framesOver(best!), detail).toBeLessThanOrEqual(2);
      expect(best!.meanFrameMs, detail).toBeLessThan((DEMO_FRAME_BUDGET_MS / 2) * TIME_SLACK);
    }
  });

  it.each([[120, 40], [160, 48], [200, 60]] as const)('in the picker of a %i×%i window: inside the bytes of a preview, over a minute', (width, height) => {
    const caps = testCaps({ colorDepth: 'truecolor' });
    const root = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
    const hooks = createSinkHooks();
    const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
    presenter.present(root, { fence: false });
    const sent: number[] = [];
    const display: GameDisplay = {
      surface: () => root,
      present(): FrameStats | undefined {
        const stats = presenter.present(root, { fence: false });
        if (stats.bytes > 0) sent.push(stats.bytes);
        return stats;
      },
      backpressure: false,
    };
    const slot = demoSlot({ width, height });
    const viewport = rect(width - slot.width - 4, 6, slot.width, slot.height);
    const clock = manualClock();
    const demo = startDemo({ game: beamcatcher, clock, display: previewDisplay(display, () => viewport), viewport, theme: DUCK, cpuNow: () => 0 });
    demo.start();
    for (let ms = 0; ms < 60_000; ms += 1000 / 60) clock.advance(1000 / 60);
    demo.stop();
    const budget = previewByteBudget(slot);
    const avg = sent.reduce((a, b) => a + b, 0) / sent.length;
    const detail = `preview ${slot.width}×${slot.height}: ${sent.length} frames, avg ${Math.round(avg)} B of ${budget.avgBytes}, max ${Math.max(...sent)} B of ${budget.peakBytes}, ${demo.stats.loops} loops of ${DEMO_LOOP_MS} ms`;
    expect(sent.length, detail).toBeGreaterThan(300);
    expect(avg, detail).toBeLessThanOrEqual(budget.avgBytes);
    expect(Math.max(...sent), detail).toBeLessThanOrEqual(budget.peakBytes);
  });
});
