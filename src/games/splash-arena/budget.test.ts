// What Splash Arena costs: a simulation step, a frame's drawing and encoding, and the bytes a frame
// puts on the wire, measured through the real cell presenter in a 120×40 and a 200×60 window with
// four ducks and chains of bursts going off, against the budgets of docs/architecture/engine.md §8
// (sim ≤ 1 ms, raster ≤ 1 ms, encode ≤ 0.5 ms, 64 KB a frame on a local terminal).
import { describe, expect, it } from 'vitest';
import type { RenderCtx } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, STAGE_BUDGET_MS } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { splashArena } from './engine.js';
import { CMD_HELP, CMD_PAUSE, FUSE_TICKS, Phase, Tile, type SplashInput, type SplashState } from './rules.js';
import { stepSplash } from './sim.js';
import { snapshotSplash } from './snapshot.js';
import { plant, setTile, startedMatch } from './testing.js';

const BUDGET = FRAME_BUDGETS.gpu.bytesPerFrame;
/** Frames drawn per simulation tick: 36 fps against 12 ticks a second, a little more than the loop's 30. */
const ALPHAS = [0, 0.4, 0.8] as const;
const WINDOWS = [
  [120, 40],
  [200, 60],
] as const;

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
/** A shared CI machine is about half as fast as the ones the budgets are for. */
const SLACK = process.env['CI'] === undefined ? 1 : 2;

const mean = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
function pct(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

/** Seven seeds across the middle of the pond, the first about to go: a chain with long arms. */
function stageChain(state: SplashState): void {
  for (let x = 2; x <= 12; x++) setTile(state, x, 5, Tile.Floor);
  for (let y = 2; y <= 10; y++) setTile(state, 7, y, Tile.Floor);
  state.seeds = state.seeds.filter((s) => s.y !== 5 && s.x !== 7);
  [3, 5, 7, 9, 11].forEach((x, k) => plant(state, x, 5, 0, k === 0 ? 2 : FUSE_TICKS, 3));
  plant(state, 7, 7, 0, FUSE_TICKS, 3);
  plant(state, 7, 9, 0, FUSE_TICKS, 3);
}

/** A window with the game filling it (as `ducky play` shows it), and what each frame costs. */
function stage(width: number, height: number, frameCap?: number, bestOf: 3 | 5 = 3) {
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  /** Every frame that reached the wire, the presenter's own follow-up frames included. */
  const wire: number[] = [];
  let now = 0;
  const presenter = new CellPresenter(
    { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff', now: () => now },
    new InlineSink((bytes) => void wire.push(bytes.length), hooks),
    hooks,
  );
  const capped = frameCap !== undefined;
  if (capped) presenter.setFrameCap(frameCap);
  const present = (): number => {
    const stats = presenter.present(root, capped ? {} : { fence: false });
    // With a cap the terminal answers each frame, which releases the rows a cut frame held back.
    for (let i = 0; capped && i < 8; i++) {
      now += 2;
      if (presenter.acknowledge(now) === undefined) break;
    }
    return stats.bytes;
  };
  present();
  wire.length = 0;
  const state = startedMatch({ seed: 21, ducks: 4, level: 'hard', roundSeconds: 20, bestOf });
  const ctx = (over: Partial<RenderCtx>): RenderCtx => ({ alpha: 0, frame: 0, player: 0, mode: 'vs-ai', timeMs: 0, theme: TEST_THEME, reducedMotion: false, ...over });
  const times = { sim: [] as number[], raster: [] as number[], encode: [] as number[] };
  return {
    state,
    wire,
    presenter,
    times,
    /** Draws the state and returns the frame's bytes. */
    frame(over: Partial<RenderCtx> = {}): number {
      const t0 = performance.now();
      splashArena.render(state, root, ctx(over));
      const t1 = performance.now();
      const bytes = present();
      times.raster.push(t1 - t0);
      times.encode.push(performance.now() - t1);
      return bytes;
    },
    /** One tick (seat 0 sends `byte`, the bots play the rest), then its frames. Returns their bytes. */
    tick(byte: SplashInput = 0): number[] {
      const t0 = performance.now();
      stepSplash(state, [{ player: 0, input: byte }]);
      times.sim.push(performance.now() - t0);
      state.ev.length = 0;
      return ALPHAS.map((alpha) => this.frame({ alpha, frame: state.tick, timeMs: state.tick * 83 }));
    },
  };
}

describe('splash arena: bytes per frame with four ducks and chains of bursts', () => {
  for (const [w, h] of WINDOWS) {
    it(`${w}×${h}: a round with a chain every few seconds stays far inside the 64 KB budget`, () => {
      const s = stage(w, h);
      // The countdown, then play. The very first frame paints the pond onto an empty window.
      const first = s.tick()[0]!;
      const play: number[] = [];
      const chain: number[] = [];
      let chains = 0;
      let chainLeft = 0;
      let longest = 0;
      for (let t = 0; t < 420 && s.state.round === 1; t++) {
        if (s.state.phase === Phase.Play && t % 90 === 45) {
          stageChain(s.state);
          chainLeft = 26;
          chains++;
        }
        const bytes = s.tick();
        if (s.state.phase !== Phase.Play && s.state.phase !== Phase.Ending) continue;
        play.push(...bytes);
        if (chainLeft > 0) {
          chain.push(...bytes);
          chainLeft--;
        }
        longest = Math.max(longest, s.state.chainBest);
      }
      const detail = `first paint ${kb(first)} KB; play avg ${kb(mean(play))} p95 ${kb(pct(play, 0.95))} max ${kb(Math.max(...play))} KB over ${play.length} frames; chains avg ${kb(mean(chain))} max ${kb(Math.max(...chain))} KB`;
      expect(chains, detail).toBeGreaterThanOrEqual(3);
      expect(longest, detail).toBeGreaterThanOrEqual(5);
      expect(play.length, detail).toBeGreaterThan(600);
      // Measured: a frame of play is about 1 KB, the worst frame of a seven-seed chain about 10 KB.
      expect(Math.max(...play), detail).toBeLessThanOrEqual(BUDGET / 2);
      expect(Math.max(...chain), detail).toBeLessThanOrEqual(BUDGET / 3);
      expect(mean(play), detail).toBeLessThanOrEqual(4 * 1024);
      expect(mean(chain), detail).toBeLessThanOrEqual(6 * 1024);
    });
  }

  it('a still pond costs nothing: paused, on a card, or between two ticks with nobody moving', () => {
    const s = stage(120, 40);
    for (let t = 0; t < 60; t++) s.tick();
    s.tick(CMD_PAUSE);
    expect(s.state.paused).toBe(1);
    expect(s.frame()).toBe(0);
    expect(s.frame({ alpha: 0.7, timeMs: 99_000, frame: 5000 })).toBe(0);
    for (let k = 0; k < 5; k++) expect(Math.max(...s.tick())).toBe(0);
  });

  it('pause, how to play and the round card are a card each, not a repaint of the pond', () => {
    for (const [w, h] of WINDOWS) {
      const s = stage(w, h);
      for (let t = 0; t < 80; t++) s.tick();
      const pause = Math.max(...s.tick(CMD_PAUSE));
      const help = Math.max(...s.tick(CMD_HELP));
      const back = Math.max(...s.tick(CMD_HELP));
      const resume = Math.max(...s.tick(CMD_PAUSE));
      const detail = `${w}×${h}: pause ${kb(pause)} KB, how-to ${kb(help)} KB, back ${kb(back)} KB, resume ${kb(resume)} KB`;
      for (const bytes of [pause, help, back, resume]) expect(bytes, detail).toBeLessThanOrEqual(BUDGET / 2);
      expect(s.state.paused).toBe(0);
    }
  });

  it('120×40: nothing a match does is over the budget, new rounds and cards included', () => {
    const s = stage(120, 40);
    let rounds = 0;
    let lastRound = s.state.round;
    for (let t = 0; t < 9000 && s.state.phase !== Phase.MatchOver; t++) {
      s.tick();
      if (s.state.round !== lastRound) rounds++;
      lastRound = s.state.round;
    }
    for (let t = 0; t < 30; t++) s.tick();
    // A best of three is at least two rounds: one new pond after the first.
    expect(rounds).toBeGreaterThanOrEqual(1);
    expect(s.state.phase).toBe(Phase.MatchOver);
    expect(kb(Math.max(...s.wire))).toBeLessThanOrEqual(kb(BUDGET));
  });

  // In a 200×60 window the pond is 130×55 cells of picture. A new round is a new pond: one frame of
  // about 90 KB, over the 64 KB a frame may carry. As for Cloud Hopper's crash (DECISIONS O5), the
  // picture is not made poorer for large windows: the host holds frames to the target
  // (`Presenter.setFrameCap`, set by `playGame` and the hub) and such a repaint goes out as two.
  describe('200×60: a new round repaints the whole pond', () => {
    function match(frameCap?: number): { wire: number[]; deferred: number; rounds: number } {
      // A best of five is three rounds or more: two new ponds at least.
      const s = stage(200, 60, frameCap, 5);
      let rounds = 0;
      let lastRound = s.state.round;
      for (let t = 0; t < 9000 && rounds < 3 && s.state.phase !== Phase.MatchOver; t++) {
        s.tick();
        if (s.state.round !== lastRound) rounds++;
        lastRound = s.state.round;
      }
      return { wire: s.wire, deferred: s.presenter.totals.deferred, rounds };
    }

    it('without the frame cap each new pond is one frame over the budget, and nothing else is', () => {
      const { wire, deferred, rounds } = match();
      expect(rounds).toBeGreaterThanOrEqual(2);
      expect(deferred).toBe(0);
      const over = wire.filter((b) => b > BUDGET);
      // The first paint and one frame per new round.
      expect(over.length).toBeGreaterThanOrEqual(rounds);
      expect(over.length).toBeLessThanOrEqual(rounds + 1);
      expect(Math.max(...wire)).toBeLessThanOrEqual(FRAME_BUDGETS.gpu.hardCapBytes / 2);
    }, 60_000);

    it('with the cap the host sets, no frame is over the budget: each new pond is two frames', () => {
      const plain = match();
      const { wire, deferred, rounds } = match(BUDGET);
      expect(rounds).toBe(plain.rounds);
      expect(Math.max(...wire)).toBeLessThanOrEqual(BUDGET);
      const over = plain.wire.filter((b) => b > BUDGET).length;
      expect(deferred).toBe(over);
      expect(wire.length).toBe(plain.wire.length + over);
    }, 60_000);
  });
});

describe('splash arena: CPU per frame (engine.md §8: sim 1 ms, raster 1 ms, encode 0.5 ms)', () => {
  for (const [w, h] of WINDOWS) {
    it(`${w}×${h}: four hard bots, chains going off: a tick, a frame's drawing and its encoding are each well inside`, () => {
      // A shared machine can stall any stretch: the best of three runs is what the code costs.
      let best: { sim: number; simP95: number; raster: number; rasterP95: number; encode: number; encodeP95: number } | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        const s = stage(w, h);
        for (let t = 0; t < 600; t++) {
          if (s.state.phase === Phase.Play && t % 90 === 45) stageChain(s.state);
          s.tick();
        }
        // The first frames warm the code up.
        const sim = s.times.sim.slice(30);
        const raster = s.times.raster.slice(90);
        const encode = s.times.encode.slice(90);
        const got = { sim: mean(sim), simP95: pct(sim, 0.95), raster: mean(raster), rasterP95: pct(raster, 0.95), encode: mean(encode), encodeP95: pct(encode, 0.95) };
        if (best === undefined || got.sim + got.raster + got.encode < best.sim + best.raster + best.encode) best = got;
        if (best.simP95 <= STAGE_BUDGET_MS.sim / 2 && best.rasterP95 <= STAGE_BUDGET_MS.raster / 2 && best.encodeP95 <= STAGE_BUDGET_MS.encode / 2) break;
      }
      const b = best!;
      const detail = `sim ${b.sim.toFixed(3)} (p95 ${b.simP95.toFixed(3)}) ms, raster ${b.raster.toFixed(3)} (p95 ${b.rasterP95.toFixed(3)}) ms, encode ${b.encode.toFixed(3)} (p95 ${b.encodeP95.toFixed(3)}) ms`;
      // Measured on the development machine: sim 0.05, raster 0.05 to 0.09, encode 0.02 to 0.04 ms.
      expect(b.sim, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.sim / 4 * SLACK);
      expect(b.simP95, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.sim * SLACK);
      expect(b.raster, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.raster / 2 * SLACK);
      expect(b.rasterP95, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.raster * SLACK);
      expect(b.encode, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.encode / 2 * SLACK);
      expect(b.encodeP95, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.encode * SLACK);
    }, 60_000);
  }

  it('a snapshot is small and quick: rollback takes one every tick', () => {
    const state = startedMatch({ seed: 21, ducks: 4, level: 'hard' });
    for (let t = 0; t < 300; t++) {
      stepSplash(state, []);
      state.ev.length = 0;
    }
    const sizes: number[] = [];
    const t0 = performance.now();
    for (let k = 0; k < 2000; k++) sizes.push(snapshotSplash(state).length);
    const each = (performance.now() - t0) / 2000;
    expect(Math.max(...sizes)).toBeLessThan(2048);
    expect(each).toBeLessThan(0.25);
  });
});
