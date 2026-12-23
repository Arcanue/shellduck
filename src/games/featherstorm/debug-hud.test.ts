/**
 * The debug HUD names the detail level the frame was drawn at (`dN` after the pose), so a pty gate can
 * see the detail ladder step down under load and climb back (CR-07). The pilot still reads the HUD.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DETAIL_COARSE, DETAIL_FULL, DETAIL_WIDE } from './detail.js';
import { initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { BTN } from './sim-types.js';
import { DEV, renderFeatherstorm, resetDetailLadders } from './surface-render.js';
import { parseHud } from './test-pilot.js';

const wasDebug = DEV.debugHud;
afterEach(() => {
  DEV.debugHud = wasDebug;
  resetDetailLadders();
});

function frameText(debug: boolean, detail: number | undefined, timeMs = 0, surface = createSurface({ size: { width: 120, height: 40 }, caps: { glyphTier: 1, pixelModes: ['half'], colorDepth: 'truecolor' }, measure: defaultMeasure })): string {
  DEV.debugHud = debug;
  const state = initFeatherstorm(1, {});
  stepFeatherstorm(state, [{ player: 0, input: { b: BTN.FWD, t: 0 } }]);
  renderFeatherstorm(state, surface, { mode: 'solo', timeMs, theme: TEST_THEME, reducedMotion: false }, detail === undefined ? undefined : { detail });
  return surface.toText();
}

describe('the debug HUD', () => {
  it('shows the detail level after the pose, and the pilot still reads the pose', () => {
    for (const level of [DETAIL_FULL, DETAIL_WIDE, DETAIL_COARSE]) {
      const text = frameText(true, level);
      expect(text).toMatch(new RegExp(`@\\d+\\.\\d,\\d+\\.\\d a\\d+ d${level}\\b`, 'u'));
      expect(parseHud(text)).not.toBeNull();
    }
  });

  it('shows what the ladder chose when frames come late', () => {
    const surface = createSurface({ size: { width: 120, height: 40 }, caps: { glyphTier: 1, pixelModes: ['half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    let text = '';
    // Frames 120 ms apart for three seconds: the ladder steps down.
    for (let t = 0; t <= 3000; t += 120) text = frameText(true, undefined, t, surface);
    const level = Number(/ a\d+ d(\d)\b/u.exec(text)?.[1]);
    expect(level).toBeGreaterThan(DETAIL_FULL);
  });

  it('is not there in play', () => {
    expect(frameText(false, DETAIL_WIDE)).not.toMatch(/ a\d+ d\d/u);
  });
});
