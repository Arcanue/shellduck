/**
 * The game host and the quality ladder (GM-04): a game in the hub's play screen feeds the ladder
 * with every frame, a terminal that falls behind skips renders, and frames over the byte target
 * step the quality down although nothing is late.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AnyGameModule, FrameStats, QualityStep } from '../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../engine/contracts/index.js';
import { measureUnicodeOf, surfaceCapsOf } from '../engine/app/index.js';
import { TEST_THEME, fakeInput } from '../engine/game/testing/fakes.js';
import { walker } from '../engine/game/testing/toy-games.js';
import { createQualityLadder, defaultLadderRungs, manualClock } from '../engine/loop/index.js';
import { createGlyphMeasure, createSurface } from '../engine/index.js';
import { testCaps } from '../engine/render/present-fixture.js';
import { createHubPauseOverlay } from './app/index.js';
import { POP_MS } from './app/ui/card.js';
import { createHubBus, engineHubEntry, type HubGameEntry } from './contracts/index.js';
import { createGameHost } from './game-host.js';
import { createAtomicWriter } from './home/index.js';
import { openGameLibrary } from './library.js';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups) await c().catch(() => undefined);
  cleanups = [];
});

const WALKER: HubGameEntry = engineHubEntry({ meta: walker.meta, load: async () => walker as unknown as AnyGameModule }, { controls: 'Arrows walk' });
const BUDGET = FRAME_BUDGETS.gpu;

/**
 * A host with a real ladder over a display the test controls: the size of its frames, and
 * `replyDelayMs`, how long the terminal takes to acknowledge a frame's fence. As in the hub's display
 * one fence is in flight at a time, and the display reports backpressure until it is acknowledged.
 */
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'sudocade-host-ladder-'));
  const library = await openGameLibrary({ paths: { store: dir, saves: dir }, writer: createAtomicWriter(), now: () => 1_000, debounceMs: 0 });
  cleanups.push(async () => {
    await library.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const clock = manualClock();
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: { width: 80, height: 24 }, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
  const bus = createHubBus();
  /** `hubFrameEveryMs`: a page is opening, and its frames, that far apart, take the game's picture along (0: none is). */
  const display = { replyDelayMs: 0, frameBytes: 2_000, presents: 0, hubFrameEveryMs: 0 };
  let inFlight: { readonly frameId: number; readonly sentAt: number } | undefined;
  const steps: QualityStep[] = [];
  const host = createGameHost({
    catalog: { get: (id) => (id === 'walker' ? WALKER : undefined), unavailable: () => undefined },
    library,
    bus,
    clock,
    now: () => 5_000,
    root: () => root,
    present: (): FrameStats | undefined => {
      if (display.hubFrameEveryMs > 0) return undefined;
      display.presents++;
      const fenced = display.replyDelayMs > 0;
      if (fenced) inFlight = { frameId: display.presents, sentAt: clock.now() };
      return { frameId: display.presents, bytes: display.frameBytes, cellsChanged: 1, encodeMs: 0.1, fullRepaint: false, skipped: false, fenced };
    },
    backpressure: () => inFlight !== undefined,
    input: fakeInput(),
    caps: () => caps,
    theme: () => TEST_THEME,
    reducedMotion: () => false,
    overlay: createHubPauseOverlay(bus),
    ladder: () => createQualityLadder(BUDGET, defaultLadderRungs({ budget: BUDGET, pixelModes: caps.pixelModes, colorDepth: caps.colorDepth })),
    onQuality: (rung) => void steps.push(rung),
    runClassic: async () => ({ kind: 'exited' }),
    requestFrame: () => undefined,
    log: () => undefined,
    seed: () => 42,
  });
  bus.onCommand((cmd) => host.handle(cmd));
  await host.launch('walker');
  host.placed(rect(2, 1, 40, 12), false);
  const session = host.session()!;
  /** Runs the clock for `ms` in 5 ms slices, as timers would, and lets the terminal answer its fence. */
  const run = (ms: number): void => {
    for (let t = 0; t < ms; t += 5) {
      clock.advance(5);
      if (display.hubFrameEveryMs > 0 && clock.now() % display.hubFrameEveryMs === 0) inFlight ??= { frameId: 0, sentAt: clock.now() };
      if (inFlight !== undefined && clock.now() - inFlight.sentAt >= display.replyDelayMs) {
        const ack = { frameId: inFlight.frameId, latencyMs: clock.now() - inFlight.sentAt };
        inFlight = undefined;
        host.fenceAck(ack);
      }
    }
  };
  return { host, session, display, steps, run };
}

describe('the game host: quality ladder', () => {
  it('starts at the budget’s frame rate and stays there while frames are small and on time', async () => {
    const t = await setup();
    expect(t.session.quality).toMatchObject({ fps: BUDGET.fps });
    t.run(3_000);
    expect(t.display.presents).toBeGreaterThan(60);
    expect(t.session.loopStats.skippedRenders).toBe(0);
    expect(t.steps).toEqual([]);
  });

  it('a terminal slow to answer (replyDelayMs) skips renders and steps the frame rate down, not the colours', async () => {
    const t = await setup();
    t.run(500);
    const drawn = t.display.presents;
    t.display.replyDelayMs = 120;
    t.run(6_000);
    // One frame per round trip at most: nothing piles up behind the terminal, and the render slots
    // it could not take were counted.
    const sent = t.display.presents - drawn;
    expect(sent).toBeGreaterThan(20);
    expect(sent).toBeLessThanOrEqual(6_000 / 120 + 2);
    expect(t.session.loopStats.skippedRenders).toBeGreaterThan(0);
    // The ladder moved, the host was told, and the session runs at the new rung.
    expect(t.steps.length).toBeGreaterThanOrEqual(1);
    expect(t.steps[0]!.fps).toBeLessThan(BUDGET.fps);
    expect(t.session.quality).toEqual(t.steps[t.steps.length - 1]);
    // Fewer colours would not make a slow round trip faster: only the frame rate went down.
    expect(t.session.quality).toMatchObject({ fps: 15, colorDepth: 'truecolor', rgbBits: 8 });

    // The terminal answers at once again: the game draws at the rate it stepped down to.
    t.display.replyDelayMs = 1;
    const before = t.display.presents;
    t.run(1_000);
    expect(t.display.presents - before).toBeGreaterThanOrEqual(13);
    expect(t.display.presents - before).toBeLessThanOrEqual(t.session.quality!.fps + 1);
  });

  it('a page that opens beside the game (hub frames on the same line) is no slow terminal', async () => {
    const t = await setup();
    t.display.replyDelayMs = 10;
    t.display.hubFrameEveryMs = 15;
    t.run(600);
    // Render slots found the line busy, over and over, and every time it was free a moment later.
    expect(t.session.loopStats.skippedRenders).toBeGreaterThan(5);
    t.display.hubFrameEveryMs = 0;
    t.run(1_000);
    expect(t.steps).toEqual([]);
    expect(t.session.quality).toMatchObject({ fps: BUDGET.fps });
  });

  it('frames over the byte target step the quality down although the terminal keeps up', async () => {
    const t = await setup();
    t.display.frameBytes = BUDGET.bytesPerFrame + 6 * 1024;
    t.run(1_000);
    expect(t.session.loopStats.skippedRenders).toBe(0);
    expect(t.steps.length).toBeGreaterThanOrEqual(1);
    expect(t.steps[0]!.fps).toBe(20);
    // 70 KB fits the target at 20 fps (96 KB): the ladder settles there.
    t.run(5_000);
    expect(t.session.quality).toMatchObject({ fps: 20, rgbBits: 8 });
    expect(t.steps.length).toBe(1);
  });

  it('draws the pause menu while it pops in and then nothing until the game resumes', async () => {
    const t = await setup();
    t.run(500);
    t.host.pauseForJump();
    expect(t.host.slot()).toMatchObject({ status: 'paused', menuOpen: true });
    const before = t.display.presents;
    t.run(POP_MS + 100);
    const drawn = t.display.presents;
    expect(drawn - before).toBeLessThanOrEqual(8);
    t.run(3_000);
    // No frame goes out while the menu sits open: the overlay is not repainted frame after frame.
    expect(t.display.presents).toBe(drawn);
    expect(t.steps).toEqual([]);
    t.host.handle({ type: 'game.resume' });
    t.run(500);
    expect(t.display.presents).toBeGreaterThan(drawn + 5);
  });

  it('a burst of large frames (a crash flash, a menu opening) moves nothing', async () => {
    const t = await setup();
    t.run(500);
    for (let burst = 0; burst < 5; burst++) {
      t.display.frameBytes = 120 * 1024;
      t.run(100);
      t.display.frameBytes = 2_000;
      t.run(900);
    }
    expect(t.steps).toEqual([]);
  });
});
