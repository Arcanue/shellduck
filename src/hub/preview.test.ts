import { describe, expect, it } from 'vitest';

import type { AnyGameModule } from '../engine/contracts/index.js';
import { ColorKind, rect, rgb } from '../engine/contracts/index.js';
import { TEST_THEME, fakeDisplay } from '../engine/game/testing/fakes.js';
import { createTextSurface } from '../engine/game/testing/text-surface.js';
import { walker } from '../engine/game/testing/toy-games.js';
import { manualClock } from '../engine/loop/index.js';
import { findHubGame } from '../games/catalog.js';
import { classicHubEntry, engineHubEntry, type HubGameEntry } from './contracts/index.js';
import { DEMO_BUDGET_RETRY_MS } from '../engine/game/index.js';
import { PREVIEW_RGB_BITS, budgetLogLine, createPreviewHost, previewColor, previewCostClocks, previewDisplay, type PreviewCostClocks } from './preview.js';

const WALKER: HubGameEntry = engineHubEntry({ meta: walker.meta, load: async () => walker as unknown as AnyGameModule }, { controls: 'Arrows walk' });
// Every built-in runs on the engine; the title-card tests need a classic (child process) entry, so chess is shown as one.
const CHESS = classicHubEntry(findHubGame('chess')!.info);

function setup(unavailable?: string, glyphTier: 0 | 1 = 1, cost?: PreviewCostClocks) {
  const clock = manualClock();
  const surface = createTextSurface(80, 24, { glyphTier });
  const display = fakeDisplay(surface);
  let frames = 0;
  const logs: string[] = [];
  const preview = createPreviewHost({
    catalog: { get: (id) => [WALKER, CHESS].find((e) => e.info.id === id), unavailable: () => unavailable },
    clock,
    display,
    theme: () => TEST_THEME,
    reducedMotion: () => false,
    dwellMs: () => 0,
    requestFrame: () => void frames++,
    log: (line) => void logs.push(line),
    // Free frames unless a test says otherwise: the real clocks would make these tests depend on the machine.
    cost: cost ?? { now: () => 0, cpuTime: undefined },
  });
  return { clock, surface, display, preview, logs, frames: () => frames };
}

const SLOT = rect(1, 1, 30, 12);
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the picker preview', () => {
  it('loads an engine game, then runs its attract demo in the preview slot', async () => {
    const t = setup();
    t.preview.set('walker');
    expect(t.preview.info()).toMatchObject({ gameId: 'walker', status: 'loading' });
    t.preview.placed(SLOT, t.surface);
    expect(t.surface.toText().trim(), 'the mark alone').toHaveLength(1);
    await settle();
    expect(t.frames()).toBeGreaterThan(0);
    expect(t.preview.info()?.status).toBe('demo');
    t.preview.placed(SLOT, t.surface);
    expect(t.preview.running).toBe(true);
    t.clock.advance(2000);
    expect(t.display.presents).toBeGreaterThan(0);
  });

  it('shows the mark of a game without a demo, no words, and runs nothing', () => {
    for (const tier of [0, 1] as const) {
      const t = setup(undefined, tier);
      t.preview.set('chess');
      t.preview.placed(SLOT, t.surface);
      expect(t.preview.info()).toMatchObject({ gameId: 'chess', status: 'title' });
      const shown = t.surface.toText().trim();
      expect([...shown].length, shown).toBeLessThanOrEqual(2);
      expect(shown).not.toBe('');
      if (tier === 0) expect(shown).toMatch(/^[!-~]+$/);
      expect(t.preview.running).toBe(false);
    }
  });

  it('pauses while the hub is unfocused, an overlay covers it or a game is live; stops when the slot goes', async () => {
    const t = setup();
    t.preview.set('walker');
    t.preview.placed(SLOT, t.surface);
    await settle();
    t.preview.placed(SLOT, t.surface);
    t.preview.pause('focus');
    expect(t.preview.running).toBe(false);
    const before = t.display.presents;
    t.clock.advance(3000);
    expect(t.display.presents).toBe(before);
    t.preview.resume('focus');
    expect(t.preview.running).toBe(true);
    t.preview.placed(undefined, t.surface);
    expect(t.preview.running).toBe(false);
  });

  // Regression (CR-11): a demo over its frame budget went still for good and hub.log said nothing.
  it('says in hub.log when a demo goes over its frame budget, and plays it again after the wait', async () => {
    // Every piece of the demo's code takes 3 ms on both clocks.
    let ms = 3;
    let wall = 0;
    let cpu = 0;
    const t = setup(undefined, 1, { now: () => (wall += ms), cpuTime: () => (cpu += ms) });
    t.preview.set('walker');
    t.preview.placed(SLOT, t.surface);
    await settle();
    t.preview.placed(SLOT, t.surface);
    for (let i = 0; i < 60 && t.logs.length < 2; i++) t.clock.advance(100);
    expect(t.logs).toHaveLength(2);
    // The run's first frame is drawn before any step (3 ms); every later one is a step and a draw.
    expect(t.logs[0]).toBe('preview: walker demo over its frame budget, drawing at 8 fps: frames cost 5.67 ms on average and up to 6.00 ms against 2.00 ms at 10 fps (9 of 9 over)');
    expect(t.logs[1]).toMatch(/^preview: walker demo over its frame budget at 8 fps too, title card for 20 s, then it tries again: frames cost \d\.\d\d ms on average and up to 6\.75 ms against 2\.50 ms at 8 fps \(18 of 18 over\)$/);
    expect(t.surface.toText()).toContain('Walker');
    const still = t.display.presents;
    t.clock.advance(DEMO_BUDGET_RETRY_MS - 1000);
    expect(t.display.presents).toBe(still);
    // The machine has time again by the retry: the demo plays and nothing more is logged.
    ms = 0.1;
    t.clock.advance(1000 + 5000);
    expect(t.preview.running).toBe(true);
    expect(t.display.presents).toBeGreaterThan(still + 30);
    expect(t.logs).toHaveLength(2);
  });

  it('times demo frames with the wall clock and the process CPU time, the wall clock alone on Windows', () => {
    const posix = previewCostClocks('darwin');
    expect(posix.cpuTime).toBeTypeOf('function');
    const a = posix.cpuTime!();
    // Work until the CPU clock moves: this test also runs on Windows, where it moves in steps of 16 ms.
    const until = performance.now() + 2000;
    let spin = 0;
    do for (let i = 0; i < 1e5; i++) spin += Math.sqrt(i);
    while (posix.cpuTime!() <= a && performance.now() < until);
    expect(spin).toBeGreaterThan(0);
    expect(posix.cpuTime!()).toBeGreaterThan(a);
    expect(posix.now()).toBeLessThanOrEqual(performance.now());
    expect(previewCostClocks('linux').cpuTime).toBeTypeOf('function');
    expect(previewCostClocks('win32').cpuTime).toBeUndefined();
  });

  it('words the budget lines for the log', () => {
    const base = { gameId: 'cloud-hopper', frames: 47, overBudgetFrames: 10, lastFrameMs: 3, maxFrameMs: 4.184, meanFrameMs: 1.671, loops: 0, run: 0 };
    expect(budgetLogLine({ ...base, action: 'slower', budgetMs: 4.21875, drawFps: 15, retryInMs: undefined })).toBe(
      'preview: cloud-hopper demo over its frame budget, drawing at 8 fps: frames cost 1.67 ms on average and up to 4.18 ms against 4.22 ms at 15 fps (10 of 47 over)',
    );
    expect(budgetLogLine({ ...base, action: 'still', budgetMs: 7.91, drawFps: 8, retryInMs: 40_000 })).toBe(
      'preview: cloud-hopper demo over its frame budget at 8 fps too, title card for 40 s, then it tries again: frames cost 1.67 ms on average and up to 4.18 ms against 7.91 ms at 8 fps (10 of 47 over)',
    );
    expect(budgetLogLine({ ...base, action: 'still', budgetMs: 7.91, drawFps: 8, retryInMs: undefined })).toContain('it stays on the title card');
  });

  // CR-12 / GM-05: a preview's colours are reduced so that neighbouring cells share them.
  it('sends a demo in reduced colours, and leaves everything outside the slot as it was drawn', async () => {
    expect(PREVIEW_RGB_BITS).toBe(5);
    const odd = rgb(201, 77, 13);
    expect(previewColor(odd)).not.toBe(odd);
    expect(previewColor(previewColor(odd))).toBe(previewColor(odd));
    const t = setup();
    // The hub's own chrome next to the slot, in a colour that 5 bits cannot hold.
    t.surface.text(40, 2, 'chrome', { fg: odd, bg: odd });
    t.preview.set('walker');
    t.preview.placed(SLOT, t.surface);
    await settle();
    t.preview.placed(SLOT, t.surface);
    t.clock.advance(2000);
    expect(t.display.presents).toBeGreaterThan(0);
    let rgbCells = 0;
    for (let y = SLOT.y; y < SLOT.y + SLOT.height; y++) {
      for (let x = SLOT.x; x < SLOT.x + SLOT.width; x++) {
        const cell = t.surface.cellAt(x, y)!;
        for (const c of [cell.fg, cell.bg]) {
          if (c >>> 24 !== ColorKind.Rgb) continue;
          rgbCells++;
          expect(previewColor(c), `(${x},${y})`).toBe(c);
        }
      }
    }
    expect(rgbCells, 'the demo drew colours in the slot').toBeGreaterThan(0);
    expect(t.surface.cellAt(40, 2)).toMatchObject({ fg: odd, bg: odd });
  });

  it('reduces only the slot it is given, on every present, and nothing with no slot', () => {
    const surface = createTextSurface(10, 2, { glyphTier: 1 });
    const display = fakeDisplay(surface);
    const odd = rgb(201, 77, 13);
    let slot: ReturnType<typeof rect> | undefined;
    const reduced = previewDisplay(display, () => slot);
    surface.text(0, 0, 'abcdefghij', { fg: odd });
    reduced.present();
    expect(surface.cellAt(0, 0)?.fg).toBe(odd);
    slot = rect(2, 0, 3, 1);
    reduced.present();
    expect(display.presents).toBe(2);
    expect(surface.cellAt(1, 0)?.fg).toBe(odd);
    expect(surface.cellAt(2, 0)?.fg).toBe(previewColor(odd));
    expect(surface.cellAt(4, 0)?.fg).toBe(previewColor(odd));
    expect(surface.cellAt(5, 0)?.fg).toBe(odd);
    expect(reduced.surface()).toBe(surface);
    expect(reduced.backpressure).toBe(display.backpressure);
  });

  it('marks a game the terminal cannot run as unavailable', () => {
    const t = setup('needs tier A');
    t.preview.set('walker');
    expect(t.preview.info()?.status).toBe('unavailable');
    t.preview.set(undefined);
    expect(t.preview.info()).toBeUndefined();
  });
});
