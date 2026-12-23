/**
 * The picker preview's frame budget (DEC-13, GM-05, CR-12): every engine game's attract demo, run by
 * the real demo runner (title card, dissolve, runs, title cards between seeds) in the slot the picker
 * really gives it at each window size, presented as the hub presents a preview (`previewDisplay`:
 * colours reduced to PREVIEW_RGB_BITS) through the cell presenter with GPU-terminal caps.
 *
 * The rule is `previewByteBudget` (preview.ts), and this file measures what the gate tool
 * (scripts/gate/c7-budget.mts) measures in the live hub: frames that carried bytes, over the 15
 * seconds that start about 2 seconds after a row is selected.
 *   - the average frame of that window is at most `FRAME_BUDGETS.hubIdle.bytesPerFrame` (4 KB; up to 8 KB for a large picture);
 *     so is the average of every other 15 second stretch, and of the whole run;
 *   - no single frame is larger than a repaint of the slot (PREVIEW_PEAK_BYTES_PER_CELL a cell).
 *
 * Present time: p95 ≤ 0.5 ms on a developer machine. CI runners are shared and much slower per core,
 * so with `CI` set the bound is relaxed to 2 ms (still far below a 15 fps frame of 66 ms); the byte
 * numbers, which are what the terminal actually pays for, are the same everywhere.
 */

import { describe, expect, it } from 'vitest';
import type { FrameStats, RootSurface, Size } from '../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../engine/contracts/index.js';
import type { GameDisplay } from '../engine/game/display.js';
import { DEMO_MIN_FPS, startDemo } from '../engine/game/index.js';
import { manualClock } from '../engine/loop/index.js';
import { createQuantizer } from '../engine/render/color-quantize.js';
import { CellPresenter } from '../engine/render/present-cell.js';
import { testCaps } from '../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../engine/render/present-sink.js';
import { createSurface } from '../engine/render/surface.js';
import { defaultMeasure } from '../engine/render/text-measure.js';
import { ENGINE_GAMES } from '../games/catalog.js';
import { DUCK } from '../tui/themes/index.js';
import { demoSlot } from './app/ui/sizes.js';
import { PREVIEW_PEAK_BYTES_PER_CELL, PREVIEW_RGB_BITS, previewByteBudget, previewDisplay } from './preview.js';

/** Seconds of picker time per game: two runs or more, with the title cards and dissolves between. */
const SECONDS = 40;
/** The gate's window (c7-budget.mts): 15 seconds, starting about 2 seconds after the row is selected. */
const GATE_FROM_MS = 2000;
const GATE_WINDOW_MS = 15_000;
const PRESENT_P95_MS = process.env['CI'] === undefined ? 0.5 : 2;

/**
 * Previews known to average more than the budget, each with the ceiling it is pinned to so it
 * cannot grow unnoticed. Empty since the preview's colours are reduced (PREVIEW_RGB_BITS): before
 * that, Cloud Hopper in the tall slot of a 200×60 window (60×36) averaged about 4.8 KB a frame.
 */
const KNOWN_OVER: Readonly<Record<string, number>> = Object.freeze({});

interface Measured {
  readonly slot: Size;
  /** Frames that carried bytes in the gate's window, and all of them. */
  readonly gateFrames: number;
  readonly frames: number;
  readonly gateAvgBytes: number;
  /** The largest average of any 15 second stretch (stepped by a second). */
  readonly worstAvgBytes: number;
  readonly avgBytes: number;
  readonly maxBytes: number;
  readonly p95Ms: number;
}

function p95(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
}

async function measure(gameId: string, width: number, height: number, reduceColors = true): Promise<Measured> {
  const entry = ENGINE_GAMES.find((g) => g.meta.id === gameId)!;
  const game = await entry.load();
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root: RootSurface = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter(
    { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' },
    new InlineSink(() => {}, hooks),
    hooks,
  );
  // The hub's first frame (its chrome) is not the preview's to pay for.
  presenter.present(root, { fence: false });

  const clock = manualClock();
  /** Frames that carried bytes: when (ms since the row was selected) and how many. */
  const sent: { readonly at: number; readonly bytes: number }[] = [];
  const times: number[] = [];
  const display: GameDisplay = {
    surface: () => root,
    present(): FrameStats | undefined {
      const t0 = performance.now();
      const stats = presenter.present(root, { fence: false });
      times.push(performance.now() - t0);
      if (stats.bytes > 0) sent.push({ at: clock.now(), bytes: stats.bytes });
      return stats;
    },
    backpressure: false,
  };
  const slot = demoSlot({ width, height });
  const viewport = rect(width - slot.width - 4, 6, slot.width, slot.height);
  const demo = startDemo({ game, clock, display: reduceColors ? previewDisplay(display, () => viewport) : display, viewport, theme: DUCK, cpuNow: () => 0 });
  demo.start();
  for (let ms = 0; ms < SECONDS * 1000; ms += 1000 / 60) clock.advance(1000 / 60);
  demo.stop();
  expect(demo.stats.loops, `${gameId}: the demo should cycle through runs`).toBeGreaterThanOrEqual(1);
  const within = (from: number): readonly number[] => sent.filter((f) => f.at >= from && f.at < from + GATE_WINDOW_MS).map((f) => f.bytes);
  const avg = (bytes: readonly number[]): number => bytes.reduce((a, b) => a + b, 0) / Math.max(1, bytes.length);
  let worstAvgBytes = 0;
  for (let from = 0; from + GATE_WINDOW_MS <= SECONDS * 1000; from += 1000) worstAvgBytes = Math.max(worstAvgBytes, avg(within(from)));
  const gate = within(GATE_FROM_MS);
  return {
    slot,
    gateFrames: gate.length,
    frames: sent.length,
    gateAvgBytes: avg(gate),
    worstAvgBytes,
    avgBytes: avg(sent.map((f) => f.bytes)),
    maxBytes: Math.max(0, ...sent.map((f) => f.bytes)),
    p95Ms: p95(times),
  };
}

describe('picker preview frame budget (FRAME_BUDGETS.hubIdle)', () => {
  it('is the average frame, with one repaint of the slot as the peak allowance', () => {
    expect(previewByteBudget({ width: 44, height: 24 })).toEqual({ avgBytes: FRAME_BUDGETS.hubIdle.bytesPerFrame, peakBytes: 44 * 24 * PREVIEW_PEAK_BYTES_PER_CELL });
    expect(previewByteBudget({ width: 60, height: 28 }).peakBytes).toBe(33_600);
    // A larger picture gets its share more, twice the average at most.
    expect(previewByteBudget({ width: 60, height: 54 }).avgBytes).toBe(FRAME_BUDGETS.hubIdle.bytesPerFrame * 1.5);
    expect(previewByteBudget({ width: 200, height: 60 }).avgBytes).toBe(FRAME_BUDGETS.hubIdle.bytesPerFrame * 2);
  });

  // The gate's two windows, and the largest slot the picker gives a preview.
  for (const [width, height] of [
    [120, 40],
    [160, 48],
    [200, 60],
  ] as const) {
    const slot = demoSlot({ width, height });
    for (const entry of ENGINE_GAMES) {
      const id = entry.meta.id;
      const pinned = KNOWN_OVER[`${id}@${width}×${height}`];
      const budget = previewByteBudget(slot);
      const ceiling = pinned ?? budget.avgBytes;
      const name = pinned === undefined ? `≤ ${ceiling} bytes a frame on average` : `OPEN: over the ${budget.avgBytes} byte average, pinned at ${ceiling}`;
      it(`${id} at ${width}×${height} (preview ${slot.width}×${slot.height}): ${name}`, async () => {
        const m = await measure(id, width, height);
        expect(m.slot).toEqual(slot);
        const detail = `${id} ${width}×${height}: ${m.frames} frames (${m.gateFrames} in the gate's window), avg ${Math.round(m.avgBytes)} B, gate window ${Math.round(m.gateAvgBytes)} B, worst 15 s ${Math.round(m.worstAvgBytes)} B, max ${m.maxBytes} B, present p95 ${m.p95Ms.toFixed(3)} ms`;
        // A preview that went still would pass every byte check with no frames at all (CR-11).
        expect(m.gateFrames, detail).toBeGreaterThan((GATE_WINDOW_MS / 1000) * (DEMO_MIN_FPS / 2));
        expect(m.gateAvgBytes, detail).toBeLessThanOrEqual(ceiling);
        expect(m.worstAvgBytes, detail).toBeLessThanOrEqual(ceiling);
        expect(m.avgBytes, detail).toBeLessThanOrEqual(ceiling);
        expect(m.maxBytes, detail).toBeLessThanOrEqual(budget.peakBytes);
        expect(m.p95Ms, detail).toBeLessThanOrEqual(PRESENT_P95_MS);
        // A pinned entry that fits the budget again must leave the list.
        if (pinned !== undefined) expect(m.worstAvgBytes, `${detail}: within the budget now, remove it from KNOWN_OVER`).toBeGreaterThan(budget.avgBytes);
      });
    }
  }

  // Regression (CR-12, GM-05): most of a preview frame is colour codes, so its colours are reduced.
  it(`saves at least 15 % with the colour reduction (${PREVIEW_RGB_BITS} bits a channel): Cloud Hopper at 200×60`, async () => {
    const full = await measure('cloud-hopper', 200, 60, false);
    const reduced = await measure('cloud-hopper', 200, 60);
    const budget = previewByteBudget(full.slot).avgBytes;
    expect(reduced.worstAvgBytes, `${PREVIEW_RGB_BITS} bits: worst 15 s ${Math.round(reduced.worstAvgBytes)} B`).toBeLessThanOrEqual(budget);
    expect(reduced.worstAvgBytes).toBeLessThan(full.worstAvgBytes * 0.85);
    // The same demo, frame for frame: only the colours differ.
    expect(reduced.frames).toBe(full.frames);
  });

  it('has no hidden-hub budget: an unfocused hub pauses its preview instead (DEC-13)', () => {
    expect(Object.keys(FRAME_BUDGETS)).not.toContain('hubHidden');
  });
});
