// What Pond Push and Quack Bluff cost per frame (Bread Lobbers and Splash Arena have this test in their
// own folders): a simulation step, a frame's drawing and its encoding through the real cell presenter,
// with four bots playing whole rounds, in the two windows the Phase 1 gate measures, against the stage
// budgets of docs/architecture/engine.md §8 (sim 1 ms, raster 1 ms, encode 0.5 ms).
import { describe, expect, it } from 'vitest';

import type { AnyGameModule, RenderCtx, SeatInfo } from '../engine/contracts/index.js';
import { FRAME_BUDGETS, STAGE_BUDGET_MS } from '../engine/contracts/index.js';
import { createMatch } from '../engine/game/match.js';
import { TEST_THEME } from '../engine/game/testing/fakes.js';
import { createQuantizer } from '../engine/render/color-quantize.js';
import { CellPresenter } from '../engine/render/present-cell.js';
import { testCaps } from '../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../engine/render/present-sink.js';
import { createSurface } from '../engine/render/surface.js';
import { defaultMeasure } from '../engine/render/text-measure.js';
import { loadEngineGame } from './catalog.js';

/** The hub's play view in the two windows the gate measures: the window less the sidebar and a hint row. */
const WINDOWS = [
  { name: '120×40', window: { width: 120, height: 40 }, view: { x: 0, y: 0, width: 94, height: 39 } },
  { name: '200×60', window: { width: 200, height: 60 }, view: { x: 0, y: 0, width: 168, height: 59 } },
] as const;

/** A shared CI machine is about half as fast as the ones the budgets are for. */
const SLACK = process.env['CI'] === undefined ? 1 : 2;

const mean = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const pct = (a: readonly number[], p: number): number => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0;

interface Measured { sim: number[]; raster: number[]; encode: number[]; bytes: number[] }

async function measure(id: string, win: (typeof WINDOWS)[number], steps: number, seed: number): Promise<Measured> {
  const game = (await loadEngineGame(id)) as AnyGameModule;
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: win.window, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
  presenter.present(root, { fence: false });
  const view = root.view(win.view);
  const seats: SeatInfo[] = Array.from({ length: 4 }, (_, i): SeatInfo => ({ kind: 'bot', name: `Bot ${i + 1}`, level: 'hard' }));
  const match = createMatch({ game: game as never, seed, opts: { mode: 'attract', seats, viewport: { width: win.view.width, height: win.view.height }, options: {}, perks: [] } });
  const out: Measured = { sim: [], raster: [], encode: [], bytes: [] };
  for (let i = 0; i < steps; i++) {
    const t0 = performance.now();
    match.step();
    const t1 = performance.now();
    const ctx: RenderCtx = { alpha: 0, frame: match.frame, player: 0, mode: 'attract', timeMs: Math.round((match.frame * 1000) / game.meta.simHz), theme: TEST_THEME, reducedMotion: false, seats, quitKey: 'menu' };
    (game as unknown as { render(s: unknown, v: unknown, c: RenderCtx): void }).render(match.state, view, ctx);
    const t2 = performance.now();
    const stats = presenter.present(root, { fence: false });
    out.sim.push(t1 - t0);
    out.raster.push(t2 - t1);
    out.encode.push(performance.now() - t2);
    out.bytes.push(stats.bytes);
  }
  return out;
}

describe.each(['pond-push', 'quack-bluff'])('%s: CPU and bytes per frame with four hard bots', (id) => {
  for (const win of WINDOWS) {
    it(`${win.name}: sim, raster and encode are inside the stage budgets, no frame is over the byte target`, async () => {
      // A shared machine can stall any stretch: the best of three runs is what the code costs.
      let best: { sim: number; simP99: number; raster: number; rasterP99: number; encode: number; encodeP99: number; maxBytes: number } | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        const m = await measure(id, win, 1500, 11 + attempt);
        const warm = 60;
        const got = {
          sim: mean(m.sim.slice(warm)),
          simP99: pct(m.sim.slice(warm), 0.99),
          raster: mean(m.raster.slice(warm)),
          rasterP99: pct(m.raster.slice(warm), 0.99),
          encode: mean(m.encode.slice(warm)),
          encodeP99: pct(m.encode.slice(warm), 0.99),
          maxBytes: Math.max(...m.bytes.slice(1)),
        };
        if (best === undefined || got.sim + got.raster + got.encode < best.sim + best.raster + best.encode) best = got;
        if (best.simP99 <= STAGE_BUDGET_MS.sim / 2 && best.rasterP99 <= STAGE_BUDGET_MS.raster / 2 && best.encodeP99 <= STAGE_BUDGET_MS.encode / 2) break;
      }
      const b = best!;
      const detail = `${id} ${win.name}: sim ${b.sim.toFixed(3)} (p99 ${b.simP99.toFixed(3)}) ms, raster ${b.raster.toFixed(3)} (p99 ${b.rasterP99.toFixed(3)}) ms, encode ${b.encode.toFixed(3)} (p99 ${b.encodeP99.toFixed(3)}) ms, largest frame ${b.maxBytes} B`;
      expect(b.sim, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.sim / 2 * SLACK);
      expect(b.simP99, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.sim * SLACK);
      expect(b.raster, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.raster * SLACK);
      expect(b.rasterP99, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.raster * 2 * SLACK);
      expect(b.encode, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.encode * SLACK);
      expect(b.maxBytes, detail).toBeLessThanOrEqual(FRAME_BUDGETS.gpu.bytesPerFrame);
    }, 120_000);
  }
});
