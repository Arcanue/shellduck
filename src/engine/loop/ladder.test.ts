import { describe, expect, it } from 'vitest';
import { FRAME_BUDGETS, type FrameBudget, type FrameSample, type QualityStep } from '../contracts/index.js';
import { LADDER_DEFAULTS, createQualityLadder as createPatientLadder, defaultLadderRungs, estimateLink, frameTarget, type LadderOptions } from './ladder.js';

/** A ladder without its patience (`sustainMs`, tested on its own below): what is a step, and which one. */
const createQualityLadder = (budget: FrameBudget, rungs: readonly QualityStep[], options: Partial<LadderOptions> = {}): ReturnType<typeof createPatientLadder> => createPatientLadder(budget, rungs, { sustainMs: 0, ...options });

const ALL_MODES = ['cell', 'half', 'quadrant', 'sextant', 'octant'] as const;

const good = (over: Partial<FrameSample> = {}): FrameSample => ({ bytes: 4000, encodeMs: 0.2, skipped: false, fenceLatencyMs: 3, ...over });
const slow = (latency: number): FrameSample => good({ fenceLatencyMs: latency });

const rungsOf = (fps: readonly number[]): readonly QualityStep[] => fps.map((f) => ({ fps: f, pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 }));

describe('defaultLadderRungs()', () => {
  it('degrades fps, then pixel resolution, then colour depth (report 02 §4.3)', () => {
    const rungs = defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ALL_MODES, colorDepth: 'truecolor', allow60: true });
    expect(rungs.map((r) => `${r.fps}/${r.pixelMode}/${r.colorDepth}/${r.rgbBits}`)).toEqual([
      '60/octant/truecolor/8',
      '30/octant/truecolor/8',
      '20/octant/truecolor/8',
      '15/octant/truecolor/8',
      '15/sextant/truecolor/8',
      '15/quadrant/truecolor/8',
      '15/half/truecolor/8',
      '15/half/truecolor/5',
    ]);
    expect(Object.isFrozen(rungs)).toBe(true);
  });

  // The owner's Mac, 2026-12-23: a dimmed game turned grey in WezTerm, which answers a 119 KB frame in 7 ms.
  it('leaves 24-bit colour only where every byte crosses a slow link', () => {
    const last = (budget: FrameBudget): string => defaultLadderRungs({ budget, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }).at(-1)!.colorDepth;
    for (const b of ['gpu', 'noSync', 'appleTerminal', 'mux'] as const) expect(last(FRAME_BUDGETS[b]), b).toBe('truecolor');
    for (const b of ['ssh', 'slow'] as const) expect(last(FRAME_BUDGETS[b]), b).toBe('256');
  });

  it('starts at the budget’s default fps unless 60 is opted into', () => {
    const rungs = defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' });
    expect(rungs.map((r) => r.fps)).toEqual([30, 20, 15, 15, 15]);
    expect(rungs.map((r) => r.pixelMode)).toEqual(['quadrant', 'quadrant', 'quadrant', 'half', 'half']);
  });

  it('respects slow budgets, 256-colour terminals and cell-only terminals', () => {
    const ssh = defaultLadderRungs({ budget: FRAME_BUDGETS.ssh, pixelModes: ['cell'], colorDepth: '256', allow60: true });
    expect(ssh).toEqual([
      { fps: 20, pixelMode: 'cell', colorDepth: '256', rgbBits: 8 },
      { fps: 15, pixelMode: 'cell', colorDepth: '256', rgbBits: 8 },
    ]);
    const oneFps = defaultLadderRungs({ budget: { fps: 1, maxFps: 1, bytesPerFrame: 1024, hardCapBytes: 4 * 1024 }, pixelModes: ['cell', 'half'], colorDepth: '16' });
    expect(oneFps.map((r) => r.fps)).toEqual([1]);
    const floor = defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ['cell', 'half'], colorDepth: '256', allow60: true, minFps: 30 });
    expect(floor.map((r) => r.fps)).toEqual([60, 30]);
  });
});

describe('createQualityLadder()', () => {
  it('starts at the best rung and rejects an empty ladder or bad tuning', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30]));
    expect(ladder.current.fps).toBe(60);
    expect(ladder.index).toBe(0);
    expect(() => createQualityLadder(FRAME_BUDGETS.gpu, [])).toThrow(RangeError);
    expect(() => createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([30]), { downThreshold: 11 })).toThrow(RangeError);
    expect(() => createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([30]), { windowFrames: 0 })).toThrow(RangeError);
  });

  it('steps down when fence latency exceeds the frame period for several frames', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30, 20, 15]));
    let t = 0;
    const changes: number[] = [];
    for (let i = 0; i < LADDER_DEFAULTS.downThreshold; i++) {
      const changed = ladder.observe(slow(25), (t += 16));
      if (changed) changes.push(changed.fps);
    }
    expect(changes).toEqual([30]);
    expect(ladder.current.fps).toBe(30);
    // 25 ms is within the 33 ms period at 30 fps: the ladder holds.
    for (let i = 0; i < 50; i++) expect(ladder.observe(slow(25), (t += 33))).toBeUndefined();
    expect(ladder.current.fps).toBe(30);
  });

  it('ignores isolated bad frames', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30]));
    let t = 0;
    for (let i = 0; i < 100; i++) {
      // Four bad frames in every ten: below the threshold of five.
      expect(ladder.observe(i % 10 < 4 ? slow(40) : good(), (t += 16))).toBeUndefined();
    }
    expect(ladder.current.fps).toBe(60);
  });

  it('counts skipped frames, slow encodes, slow writes and oversized frames as bad', () => {
    const cases: FrameSample[] = [
      { bytes: 0, encodeMs: 0, skipped: true },
      good({ encodeMs: 5 }),
      good({ writeMs: 40 }),
      good({ bytes: FRAME_BUDGETS.gpu.hardCapBytes + 1 }),
    ];
    for (const sample of cases) {
      const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30]));
      let t = 0;
      for (let i = 0; i < 5; i++) ladder.observe(sample, (t += 16));
      expect(ladder.current.fps).toBe(30);
    }
  });

  it('waits for the cooldown between step-downs and stops at the bottom rung', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30, 20]), { cooldownMs: 1000 });
    let t = 0;
    for (let i = 0; i < 5; i++) ladder.observe(slow(500), (t += 10));
    expect(ladder.current.fps).toBe(30);
    // Five more bad frames right away: still inside the cooldown.
    for (let i = 0; i < 5; i++) ladder.observe(slow(500), (t += 10));
    expect(ladder.current.fps).toBe(30);
    t += 1000;
    ladder.observe(slow(500), t);
    expect(ladder.current.fps).toBe(20);
    for (let i = 0; i < 100; i++) ladder.observe(slow(500), (t += 100));
    expect(ladder.current.fps).toBe(20);
    expect(ladder.index).toBe(2);
  });

  it('climbs one rung after sustained headroom, measured against the better rung’s period', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30]), { recoverAfterMs: 5000 });
    let t = 0;
    for (let i = 0; i < 5; i++) ladder.observe(slow(40), (t += 16));
    expect(ladder.current.fps).toBe(30);
    // 12 ms is fine at 30 fps but no headroom for 60 fps (16.7 ms × 0.6 = 10 ms): no climb.
    for (let i = 0; i < 300; i++) ladder.observe(slow(12), (t += 33));
    expect(ladder.current.fps).toBe(30);
    // 4 ms is clear headroom: one rung up after five seconds of it.
    let climbedAt: number | undefined;
    const start = t;
    for (let i = 0; i < 300 && climbedAt === undefined; i++) {
      if (ladder.observe(slow(4), (t += 33))?.fps === 60) climbedAt = t;
    }
    expect(climbedAt).toBeDefined();
    expect(climbedAt! - start).toBeGreaterThanOrEqual(5000);
    expect(climbedAt! - start).toBeLessThan(5100);
  });

  it('restarts the recovery wait after any frame without headroom', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30]), { recoverAfterMs: 1000 });
    let t = 0;
    for (let i = 0; i < 5; i++) ladder.observe(slow(40), (t += 16));
    for (let i = 0; i < 25; i++) ladder.observe(slow(4), (t += 33));
    // Fine at 30 fps (15 < 33 ms), but no headroom for 60 (15 > 0.6 × 16.7 ms).
    ladder.observe(slow(15), (t += 33));
    for (let i = 0; i < 25; i++) ladder.observe(slow(4), (t += 33));
    expect(ladder.current.fps).toBe(30);
    for (let i = 0; i < 10; i++) ladder.observe(slow(4), (t += 33));
    expect(ladder.current.fps).toBe(60);
  });

  it('backs off after a climb that does not hold, so it settles instead of oscillating', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30]), { recoverAfterMs: 1000, cooldownMs: 0, maxRecoverMs: 8000 });
    let t = 0;
    const drop = (): void => {
      for (let i = 0; i < 5; i++) ladder.observe(slow(40), (t += 16));
    };
    const recover = (): number => {
      const start = t;
      while (ladder.current.fps !== 60) ladder.observe(slow(2), (t += 10));
      return t - start;
    };
    drop();
    expect(recover()).toBeLessThan(1100);
    drop();
    expect(ladder.recoverDelayMs).toBe(2000);
    expect(recover()).toBeGreaterThanOrEqual(2000);
    drop();
    expect(ladder.recoverDelayMs).toBe(4000);
    recover();
    drop();
    drop();
    expect(ladder.recoverDelayMs).toBe(8000);
    // A climb that holds for the maximum wait relaxes the backoff again.
    recover();
    for (let i = 0; i < 900; i++) ladder.observe(slow(2), (t += 10));
    expect(ladder.recoverDelayMs).toBe(1000);
  });

  it('reset() returns to the best rung with a clean slate', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([60, 30, 20]), { cooldownMs: 0 });
    let t = 0;
    for (let i = 0; i < 12; i++) ladder.observe(slow(200), (t += 16));
    expect(ladder.index).toBe(2);
    ladder.reset();
    expect(ladder.index).toBe(0);
    expect(ladder.badFrames).toBe(0);
    expect(ladder.current.fps).toBe(60);
    expect(ladder.recoverDelayMs).toBe(LADDER_DEFAULTS.recoverAfterMs);
  });
});

describe('patience: a hiccup is not pressure', () => {
  const rungs = defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' });
  const held: FrameSample = { bytes: 0, encodeMs: 0.1, skipped: true };

  it('a window that stops for half a second every two seconds (screenshots, Mission Control) keeps its quality', () => {
    const ladder = createPatientLadder(FRAME_BUDGETS.gpu, rungs);
    for (let t = 0; t < 60_000; t += 33) ladder.observe(t % 2000 < 500 ? held : t % 2000 < 540 ? slow(500) : good(), t);
    expect(ladder.index).toBe(0);
  });

  it('pressure that stays steps down within a second, and says why', () => {
    const ladder = createPatientLadder(FRAME_BUDGETS.gpu, rungs);
    let t = 0;
    while (ladder.index === 0 && t < 5000) ladder.observe(slow(60), (t += 33));
    expect(t).toBeGreaterThan(LADDER_DEFAULTS.sustainMs);
    expect(t).toBeLessThan(1000);
    expect(ladder.why).toMatch(/^\d+× answer, ms 60$/);
  });

  it('a busy computer (slow encodes) costs frames, never pixels or colours', () => {
    const all = defaultLadderRungs({ budget: FRAME_BUDGETS.ssh, pixelModes: ALL_MODES, colorDepth: 'truecolor' });
    const ladder = createPatientLadder(FRAME_BUDGETS.ssh, all);
    for (let t = 0; t < 60_000; t += 66) ladder.observe(good({ encodeMs: 9 }), t);
    expect(ladder.current).toEqual({ fps: 15, pixelMode: 'octant', colorDepth: 'truecolor', rgbBits: 8 });
  });
});

describe('estimateLink()', () => {
  it('separates a fixed round trip from the time the bytes take', () => {
    // latency = 40 ms + 0.5 ms per KB, frames from 10 to 40 KB.
    const bytes = Array.from({ length: 30 }, (_, i) => 10_000 + i * 1000);
    const latency = bytes.map((b) => 40 + b / 2000);
    const link = estimateLink(bytes, latency, bytes.length)!;
    expect(link.rttMs).toBeCloseTo(40, 0);
    expect(link.msPerByte).toBeCloseTo(1 / 2000, 6);
    expect(link.byteMs).toBeCloseTo(12.25, 0);
  });

  it('falls back to the fastest fence when every frame is the same size', () => {
    const link = estimateLink([5000, 5000, 5000, 5000, 5000, 5000], [70, 72, 71, 70, 74, 70], 6)!;
    expect(link.rttMs).toBe(70);
    expect(link.msPerByte).toBeUndefined();
    expect(link.byteMs).toBeCloseTo(1.17, 1);
  });

  it('needs a few samples', () => {
    expect(estimateLink([1, 2], [1, 2], 2)).toBeUndefined();
  });
});

describe('round trip versus bytes (review: SSH-like links walked down to 256 colours)', () => {
  const rungs = defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ALL_MODES, colorDepth: 'truecolor' });
  /** Frames of 14–30 KB whose fences take `rtt` plus `msPerKb` per KB. */
  const frameAt = (i: number, rtt: number, msPerKb: number): FrameSample => {
    const bytes = 14_000 + ((i * 7919) % 16_000);
    return good({ bytes, fenceLatencyMs: rtt + (bytes / 1000) * msPerKb });
  };

  it('a fixed round trip longer than the frame period only costs fps, never pixels or colours', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungs);
    let t = 0;
    for (let i = 0; i < 30 * 30; i++) ladder.observe(frameAt(i, 68, 0.05), (t += 33));
    expect(ladder.current).toMatchObject({ fps: 15, pixelMode: 'octant', colorDepth: 'truecolor', rgbBits: 8 });
    expect(ladder.link?.rttMs).toBeGreaterThan(60);
  });

  it('latency the bytes explain still steps down pixels, then colours', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungs);
    let t = 0;
    for (let i = 0; i < 30 * 30; i++) ladder.observe(frameAt(i, 2, 4), (t += 33));
    expect(ladder.current.fps).toBe(15);
    expect(ladder.current.pixelMode).not.toBe('octant');
  });

  it('frames over the hard cap are load: they step down whatever the fences say', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([30, 30]).map((r, i) => ({ ...r, pixelMode: i === 0 ? 'octant' : 'half' })));
    let t = 0;
    for (let i = 0; i < 10; i++) ladder.observe(good({ bytes: FRAME_BUDGETS.gpu.hardCapBytes + 1 }), (t += 33));
    expect(ladder.current.pixelMode).toBe('half');
  });

  it('climbs back only when the frames would fit the byte target of the rung above', () => {
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungsOf([30, 20]), { recoverAfterMs: 1000 });
    let t = 0;
    for (let i = 0; i < 5; i++) ladder.observe(slow(80), (t += 33));
    expect(ladder.current.fps).toBe(20);
    // 80 KB frames acknowledged in 5 ms: fine at 20 fps (96 KB), over the target at 30 fps (64 KB).
    for (let i = 0; i < 80; i++) ladder.observe(good({ bytes: 80_000, fenceLatencyMs: 5 }), (t += 50));
    expect(ladder.current.fps).toBe(20);
    expect(ladder.badFrames).toBe(0);
    // The scene calms down to 60 KB frames: those fit at 30 fps.
    for (let i = 0; i < 40; i++) ladder.observe(good({ bytes: 60_000, fenceLatencyMs: 5 }), (t += 50));
    expect(ladder.current.fps).toBe(30);
  });
});

describe('the byte target (GM-04: 130 KB frames on a fast terminal never moved the ladder)', () => {
  const KB = 1024;
  const gpu = FRAME_BUDGETS.gpu;
  const fullRungs = defaultLadderRungs({ budget: gpu, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' });
  /** A frame of `kb` KB the terminal acknowledges at once. */
  const sized = (kb: number): FrameSample => good({ bytes: kb * KB, fenceLatencyMs: 2 });

  it('is the budget’s bytes per frame at its fps, proportionally more at slower rungs, never above the hard cap', () => {
    expect(frameTarget(gpu, 30)).toBe(64 * KB);
    expect(frameTarget(gpu, 60)).toBe(64 * KB);
    expect(frameTarget(gpu, 20)).toBe(96 * KB);
    expect(frameTarget(gpu, 15)).toBe(128 * KB);
    expect(frameTarget(FRAME_BUDGETS.ssh, 20)).toBe(16 * KB);
    expect(frameTarget(FRAME_BUDGETS.mux, 15)).toBe(FRAME_BUDGETS.mux.hardCapBytes);
    expect(frameTarget(gpu, 1)).toBe(gpu.hardCapBytes);
    expect(frameTarget(gpu, 0)).toBe(64 * KB);
  });

  it('frames over the target step down although the terminal keeps up', () => {
    const ladder = createQualityLadder(gpu, fullRungs);
    let t = 0;
    let moved: QualityStep | undefined;
    for (let i = 0; i < 5 && moved === undefined; i++) moved = ladder.observe(sized(70), (t += 33));
    expect(moved?.fps).toBe(20);
    expect(ladder.index).toBe(1);
  });

  it('settles at the fps where the frames fit, in full colour', () => {
    const ladder = createQualityLadder(gpu, fullRungs);
    let t = 0;
    // 110 KB frames: over at 30 fps (64 KB) and at 20 fps (96 KB), within the target at 15 fps (128 KB).
    for (let i = 0; i < 30 * 60; i++) ladder.observe(sized(110), (t += 1000 / ladder.current.fps));
    expect(ladder.current).toEqual({ fps: 15, pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 });
    expect(ladder.badFrames).toBe(0);
  });

  it('frames too large at every fps walk on to fewer colours', () => {
    const ladder = createQualityLadder(gpu, fullRungs);
    let t = 0;
    for (let i = 0; i < 30 * 60; i++) ladder.observe(sized(150), (t += 1000 / ladder.current.fps));
    expect(ladder.index).toBe(fullRungs.length - 1);
    expect(ladder.current).toMatchObject({ colorDepth: 'truecolor', rgbBits: 5 });
  });

  it('a few large frames in a row are not pressure: a crash flash, a menu opening', () => {
    const ladder = createQualityLadder(gpu, fullRungs);
    let t = 0;
    for (let round = 0; round < 20; round++) {
      for (let i = 0; i < LADDER_DEFAULTS.downThreshold - 1; i++) expect(ladder.observe(sized(120), (t += 33))).toBeUndefined();
      for (let i = 0; i < LADDER_DEFAULTS.windowFrames; i++) expect(ladder.observe(sized(20), (t += 33))).toBeUndefined();
    }
    expect(ladder.index).toBe(0);
  });

  // The frame cap (Presenter.setFrameCap): the presenter holds a frame to the target and leaves rows
  // for the next one, so the ladder no longer sees the bytes over the target; it sees `deferred`.
  it('a frame the presenter held to the target is load exactly like a frame over it', () => {
    const held = (): FrameSample => ({ ...sized(64), deferred: true });
    const ladder = createQualityLadder(gpu, fullRungs);
    let t = 0;
    let moved: QualityStep | undefined;
    for (let i = 0; i < 5 && moved === undefined; i++) moved = ladder.observe(held(), (t += 33));
    expect(moved?.fps).toBe(20);

    // A few in a row (a crash flash in a large window) are still not pressure.
    const calm = createQualityLadder(gpu, fullRungs);
    for (let round = 0; round < 20; round++) {
      for (let i = 0; i < LADDER_DEFAULTS.downThreshold - 1; i++) expect(calm.observe(held(), (t += 33))).toBeUndefined();
      for (let i = 0; i < LADDER_DEFAULTS.windowFrames; i++) expect(calm.observe(sized(20), (t += 33))).toBeUndefined();
    }
    expect(calm.index).toBe(0);
  });

  it('never climbs while frames are being held to the target', () => {
    const ladder = createQualityLadder(gpu, fullRungs, { cooldownMs: 0 });
    let t = 0;
    for (let i = 0; i < 5; i++) ladder.observe(sized(70), (t += 33));
    expect(ladder.index).toBe(1);
    // Small frames with every other one cut: no headroom, however long it lasts.
    for (let i = 0; i < 30 * 30; i++) ladder.observe(i % 4 === 0 ? { ...sized(20), deferred: true } : sized(20), (t += 50));
    expect(ladder.index).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 30 * 30; i++) ladder.observe(sized(20), (t += 50));
    expect(ladder.index).toBe(0);
  });

  it('frames within the target are never pressure', () => {
    const ladder = createQualityLadder(gpu, fullRungs);
    let t = 0;
    for (let i = 0; i < 300; i++) ladder.observe(sized(64), (t += 33));
    expect(ladder.index).toBe(0);
    expect(ladder.badFrames).toBe(0);
  });

  it('a climb that puts the frames back over the target falls back and waits twice as long', () => {
    const rungs: QualityStep[] = [
      { fps: 30, pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 },
      { fps: 30, pixelMode: 'half', colorDepth: '256', rgbBits: 8 },
    ];
    const ladder = createQualityLadder(gpu, rungs, { recoverAfterMs: 1000 });
    let t = 0;
    // 90 KB in truecolor, 40 KB in 256 colours: the lower rung has headroom, the upper one does not hold.
    const step = (): void => void ladder.observe(sized(ladder.index === 0 ? 90 : 40), (t += 33));
    for (let i = 0; i < 10; i++) step();
    expect(ladder.index).toBe(1);
    for (let i = 0; i < 60; i++) step();
    expect(ladder.index).toBe(1);
    expect(ladder.recoverDelayMs).toBe(2000);
  });
});

describe('defaultLadderRungs() and the game’s own pixel modes', () => {
  it('skips pixel rungs a game that blits one fixed mode would ignore', () => {
    const rungs = defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ALL_MODES, colorDepth: 'truecolor', gamePixelModes: ['half'] });
    expect(rungs.map((r) => `${r.fps}/${r.pixelMode}/${r.colorDepth}/${r.rgbBits}`)).toEqual(['30/half/truecolor/8', '20/half/truecolor/8', '15/half/truecolor/8', '15/half/truecolor/5']);
  });

  it('keeps a single usable mode when the game and the terminal share none', () => {
    const rungs = defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ['cell', 'half'], colorDepth: '256', gamePixelModes: ['octant'] });
    expect(new Set(rungs.map((r) => r.pixelMode))).toEqual(new Set(['half']));
  });
});
