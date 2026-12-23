// Pond Push's attract preview: within its first seconds it shows a launch, a knock-off and the floe
// cracking smaller; every frame (step plus draw) fits the preview budget; it never ends early and
// is deterministic per seed.
import { describe, expect, it } from 'vitest';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DEMO_FPS, DEMO_SEEDS, POND_DEMO, PondDemoRun } from './demo.js';
import { FLOE_R0 } from './module-state.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

const view = () => createSurface({ size: { width: 40, height: 16 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });

describe('pond push demo', () => {
  it('shows a launch, a knock-off and the floe shrinking within eight seconds, for every seed', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new PondDemoRun({ width: 40, height: 16 }, seed);
      let launched = -1;
      let knocked = -1;
      let shrunk = -1;
      for (let f = 0; f < DEMO_FPS * 8; f++) {
        run.step();
        const st = run.state;
        if (launched < 0 && st.phase === 'slide' && st.ducks.some((d) => d.vx !== 0 || d.vy !== 0)) launched = f;
        if (knocked < 0 && st.ducks.some((d) => !d.alive)) knocked = f;
        if (shrunk < 0 && st.floe.r < FLOE_R0) shrunk = f;
      }
      expect(launched, `seed ${seed}`).toBeGreaterThanOrEqual(0);
      expect(knocked).toBeGreaterThan(launched);
      expect(shrunk).toBeGreaterThan(knocked);
      expect(run.state.ducks.filter((d) => !d.alive).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('plays a whole loop inside the preview budget (step plus draw well under 2 ms a frame)', () => {
    const run = new PondDemoRun({ width: 40, height: 16 }, DEMO_SEEDS[0]!);
    const s = view();
    const frames = (24_000 / 1000) * DEMO_FPS;
    const times: number[] = [];
    for (let f = 0; f < frames; f++) {
      const t0 = performance.now();
      run.step();
      run.draw(s, { timeMs: f * 100, theme: TEST_THEME, reducedMotion: false });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    // The host falls back to the title card if 6 of 24 frames go over 2 ms; the median sits far below.
    expect(times[Math.floor(times.length / 2)]!).toBeLessThan(2 * TIME_SLACK);
    expect(times.filter((t) => t > 2 * TIME_SLACK).length / times.length).toBeLessThan(0.1);
    expect(run.finished).toBe(false);
  });

  it('is deterministic per seed and declared as a custom demo', () => {
    const a = new PondDemoRun({ width: 40, height: 16 }, 77);
    const b = new PondDemoRun({ width: 40, height: 16 }, 77);
    for (let f = 0; f < 150; f++) {
      a.step();
      b.step();
    }
    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state));
    expect(POND_DEMO.kind).toBe('custom');
  });
});
