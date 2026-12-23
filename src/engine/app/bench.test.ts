import { describe, expect, it } from 'vitest';
import type { FrameStats } from '../contracts/index.js';
import { manualClock } from '../loop/index.js';
import { walker } from '../game/testing/toy-games.js';
import type { GameModule } from '../contracts/index.js';
import { createBenchMeter, headlessBenchCaps, percentile, runHeadlessBench } from './bench.js';

function frame(bytes: number, encodeMs: number, skipped = false): FrameStats {
  return { frameId: 1, bytes, cellsChanged: 1, encodeMs, fullRepaint: false, skipped, fenced: false };
}

describe('percentile', () => {
  it('uses the nearest rank', () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(sorted, 0.95)).toBe(10);
    expect(percentile(sorted, 0.5)).toBe(5);
    expect(percentile(sorted, 0)).toBe(1);
    expect(percentile([], 0.95)).toBe(0);
  });
});

describe('createBenchMeter', () => {
  it('turns frames, time and CPU into the report', () => {
    let t = 0;
    let cpu = { user: 0, system: 0 };
    const meter = createBenchMeter({ kind: 'live', game: 'g', size: { width: 80, height: 24 }, targetFps: 30, now: () => t, cpu: () => cpu });
    meter.start();
    meter.frame(frame(1000, 0.5));
    meter.frame(frame(3000, 1.5));
    meter.frame(frame(0, 0, true));
    meter.skippedByLoop(2);
    meter.fences(4, 9);
    t = 1000;
    cpu = { user: 80_000, system: 20_000 };
    const r = meter.finish();
    expect(r.frames).toBe(2);
    expect(r.skipped).toBe(3);
    expect(r.fps).toBeCloseTo(2);
    expect(r.encodeMs).toEqual({ mean: 1, p95: 1.5, max: 1.5 });
    expect(r.bytesPerFrame).toEqual({ mean: 2000, max: 3000 });
    expect(r.bytesPerSecond).toBeCloseTo(4000);
    expect(r.cpuPercent).toBeCloseTo(10);
    expect(r.cpuUserMs).toBeCloseTo(80);
    expect(r.cpuSystemMs).toBeCloseTo(20);
    expect(r.fenceLatencyMs).toEqual({ mean: 4, max: 9 });
  });

  it('measures only the window after the warm-up (Phase 0 gate: cold JIT made the bench read 3x high)', () => {
    let t = 0;
    let cpu = { user: 0, system: 0 };
    const meter = createBenchMeter({ kind: 'live', game: 'g', size: { width: 80, height: 24 }, targetFps: 30, now: () => t, cpu: () => cpu, warmupMs: 2000 });
    meter.start();
    // Warm-up: an expensive frame at 1 s, ignored.
    t = 1000;
    cpu = { user: 500_000, system: 0 };
    meter.frame(frame(99_000, 9));
    // The first frame past the warm-up opens the window and is not counted itself.
    t = 2000;
    cpu = { user: 900_000, system: 0 };
    meter.frame(frame(50_000, 5));
    t = 2500;
    meter.frame(frame(1000, 0.5));
    t = 3000;
    meter.frame(frame(3000, 1.5));
    cpu = { user: 930_000, system: 0 };
    const r = meter.finish();
    expect(r.warmupMs).toBe(2000);
    expect(r.durationMs).toBe(1000);
    expect(r.frames).toBe(2);
    expect(r.bytesPerFrame).toEqual({ mean: 2000, max: 3000 });
    expect(r.cpuPercent).toBeCloseTo(3);
  });

  it('reports zeros, not NaN, for an empty run', () => {
    const meter = createBenchMeter({ kind: 'headless', game: 'g', size: { width: 1, height: 1 }, targetFps: 30, now: () => 0, cpu: () => ({ user: 0, system: 0 }) });
    const r = meter.finish();
    expect(r.frames).toBe(0);
    expect(r.encodeMs).toEqual({ mean: 0, p95: 0, max: 0 });
    expect(r.bytesPerFrame).toEqual({ mean: 0, max: 0 });
    expect(r.fenceLatencyMs).toBeUndefined();
    expect(Number.isFinite(r.cpuPercent)).toBe(true);
  });
});

describe('headlessBenchCaps', () => {
  it('estimates a Ghostty-class terminal', () => {
    const caps = headlessBenchCaps('linux');
    expect(caps.tier).toBe('A');
    expect(caps.colorDepth).toBe('truecolor');
  });
});

describe('runHeadlessBench', () => {
  it('runs a game in attract mode for the given time and measures every frame', async () => {
    const clock = manualClock(0);
    const run = runHeadlessBench({ game: walker as GameModule<unknown, unknown>, size: { width: 40, height: 12 }, durationMs: 1000, warmupMs: 500, fps: 20, clock, cpu: () => ({ user: 0, system: 0 }), seed: 3 });
    for (let i = 0; i < 170; i++) {
      clock.advance(10);
      await Promise.resolve();
    }
    const r = await run;
    expect(r.kind).toBe('headless');
    expect(r.game).toBe('walker');
    expect(r.size).toEqual({ width: 40, height: 12 });
    expect(r.frames).toBeGreaterThanOrEqual(15);
    expect(r.frames).toBeLessThanOrEqual(22);
    expect(r.bytesPerFrame.max).toBeGreaterThan(0);
    expect(r.warmupMs).toBe(500);
    // The window opens at the first frame past the warm-up and closes when the run stops.
    expect(r.durationMs).toBeGreaterThanOrEqual(950);
    expect(r.durationMs).toBeLessThanOrEqual(1000);
  });
});
