/**
 * The picker preview on the real timers (CR-11): Cloud Hopper's attract demo in the hub's largest
 * preview slot (a game's page in a 200×60 window), run by the preview host with the system clock and the hub's
 * own cost clocks, presented through the cell presenter. Headless timings of the demo are a different
 * code path; this is the one the hub runs.
 *
 * The demo used to turn into a still title card 2 to 4 seconds after the row was selected: its frames
 * cost 1.6 ms on average against a flat 2 ms budget, and a preview that fell back never came back.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { FrameStats, RootSurface } from '../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../engine/contracts/index.js';
import type { GameDisplay } from '../engine/game/display.js';
import { systemClock } from '../engine/loop/index.js';
import { createQuantizer } from '../engine/render/color-quantize.js';
import { CellPresenter } from '../engine/render/present-cell.js';
import { testCaps } from '../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../engine/render/present-sink.js';
import { createSurface } from '../engine/render/surface.js';
import { defaultMeasure } from '../engine/render/text-measure.js';
import { findHubGame } from '../games/catalog.js';
import { DUCK } from '../tui/themes/index.js';
import { demoSlot } from './app/ui/sizes.js';
import { createPreviewHost, type PreviewHost } from './preview.js';

const WINDOW = { width: 200, height: 60 };
const RUN_MS = 10_500;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('the picker preview on the real timers', () => {
  let preview: PreviewHost | undefined;
  afterEach(() => preview?.stop());

  it(
    'Cloud Hopper on its page in a 200×60 window is still animating after 10 seconds',
    async () => {
      const slot = demoSlot(WINDOW);
      expect(slot).toEqual({ width: 112, height: 42 });
      const caps = testCaps({ colorDepth: 'truecolor' });
      const root: RootSurface = createSurface({ size: WINDOW, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
      const hooks = createSinkHooks();
      const presenter = new CellPresenter(
        { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.hubIdle, fd: -1, writer: 'inline', repaint: 'diff' },
        new InlineSink(() => {}, hooks),
        hooks,
      );
      /** When each frame that changed the screen was sent, ms since the start. */
      const sent: number[] = [];
      const t0 = performance.now();
      const display: GameDisplay = {
        surface: () => root,
        present(): FrameStats | undefined {
          const stats = presenter.present(root, { fence: false });
          if (stats.bytes > 0) sent.push(performance.now() - t0);
          return stats;
        },
        backpressure: false,
      };
      const logs: string[] = [];
      const entry = findHubGame('cloud-hopper')!;
      preview = createPreviewHost({
        catalog: { get: (id) => (id === 'cloud-hopper' ? entry : undefined), unavailable: () => undefined },
        clock: systemClock(),
        display,
        theme: () => DUCK,
        reducedMotion: () => false,
        dwellMs: () => 600,
        requestFrame: () => undefined,
        log: (line) => void logs.push(line),
      });
      const place = (): void => preview!.placed(rect(WINDOW.width - slot.width - 4, 6, slot.width, slot.height), root);
      preview.set('cloud-hopper');
      place();
      // The module loads, then the host places the slot again (as every UI paint does).
      for (let i = 0; i < 100 && preview.info()?.status !== 'demo'; i++) await sleep(10);
      place();
      await sleep(RUN_MS);
      const detail = `${sent.length} frames in ${RUN_MS} ms; log: ${JSON.stringify(logs)}`;
      // Never the title card for the budget: on this code path the demo fits it with room to spare.
      expect(logs.filter((l) => l.includes('title card')), detail).toEqual([]);
      expect(preview.running, detail).toBe(true);
      // Animating to the end: frames in each of the last three seconds (8 fps is the slowest rate a
      // demo is drawn at; a title card between two runs takes one second at most).
      for (const from of [RUN_MS - 3000, RUN_MS - 2000, RUN_MS - 1000]) {
        const n = sent.filter((t) => t >= from && t < from + 1000).length;
        expect(n, `frames in ${from}–${from + 1000} ms; ${detail}`).toBeGreaterThanOrEqual(1);
      }
      expect(sent.filter((t) => t >= RUN_MS - 3000).length, detail).toBeGreaterThanOrEqual(12);
    },
    30_000,
  );
});
