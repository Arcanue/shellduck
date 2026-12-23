/**
 * What Cloud Hopper costs on the wire: its frames through the real cell presenter, as the hub shows
 * them at 160×48 (a 124×44 play view on a truecolor terminal), against the 64 KB frame budget.
 *
 * Before the picture effects moved in steps (surface-render.ts "Bytes on the wire") a crash was ten
 * frames of 75–118 KB, the game-over fade ten more, and a restart or a menu opening 118–126 KB.
 */

import { describe, expect, it } from 'vitest';
import type { RenderCtx } from '../../engine/contracts/index.js';
import { Attr, FRAME_BUDGETS, createRng, rect } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { hopperBot } from './demo.js';
import type { HopInput } from './module-keymap.js';
import { initHopper, stepHopper, type HopperState } from './module-state.js';
import { FLASH_LEVELS, FX_STEP_S, pictureFx, renderHopper } from './surface-render.js';

const BUDGET = FRAME_BUDGETS.gpu.bytesPerFrame;
/** A frame this large repainted most of the picture (flight costs about 18 KB, a still frame 1–3). */
const REPAINT_BYTES = 28 * 1024;
const VIEW = { width: 124, height: 44 } as const;
/** Simulation steps per drawn frame: the hub draws at 30 fps. */
const STEPS_PER_FRAME = 2;

/** A window and the game's play view in it. */
interface Screen {
  readonly window: { readonly width: number; readonly height: number };
  readonly view: { readonly width: number; readonly height: number };
  /**
   * Hold every frame to this many bytes (Presenter.setFrameCap), as the hub does for a game at its
   * quality rung. Frames then carry a fence and the terminal answers each at once, which releases
   * the rows a cut frame held back.
   */
  readonly frameCap?: number;
}

/** A hub-sized screen with the game in its play view, and what each frame costs. */
function stage(screen: Screen = { window: { width: 160, height: 48 }, view: VIEW }) {
  const VIEW = screen.view;
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: screen.window, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  /** Every frame that reached the wire, the presenter's own follow-up frames included. */
  const wire: number[] = [];
  let now = 0;
  const presenter = new CellPresenter(
    { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff', now: () => now },
    new InlineSink((bytes) => void wire.push(bytes.length), hooks),
    hooks,
  );
  const capped = screen.frameCap !== undefined;
  if (capped) presenter.setFrameCap(screen.frameCap);
  /** Presents, and with a frame cap lets the terminal answer until nothing is held back. */
  const present = (): number => {
    const stats = presenter.present(root, capped ? {} : { fence: false });
    for (let i = 0; capped && i < 8; i++) {
      now += 2;
      if (presenter.acknowledge(now) === undefined) break;
    }
    return stats.bytes;
  };
  present();
  wire.length = 0;
  const view = root.view({ x: 0, y: screen.window.height === 48 ? 2 : 0, ...VIEW });
  const state = initHopper(7, {});
  const rng = createRng(1);
  const ctx = (over: Partial<RenderCtx>): RenderCtx => ({ alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over });
  const advance = (input: (s: HopperState) => HopInput | null): void => {
    for (let k = 0; k < STEPS_PER_FRAME; k++) {
      const i = input(state);
      stepHopper(state, i === null ? [] : [{ player: 0, input: i }]);
      state.events.length = 0;
    }
  };
  return {
    state,
    wire,
    presenter,
    /** Draws the state and returns the frame's bytes. `menu`: under the hub's pause menu, which dims the whole view. */
    frame(over: Partial<RenderCtx> = {}): number {
      renderHopper(state, view, ctx(over));
      if (over.menuOpen === true) view.restyle(rect(0, 0, VIEW.width, VIEW.height), { attrs: Attr.Dim });
      return present();
    },
    /** Flies with the demo bot for `frames` frames and returns each frame's bytes. */
    fly(frames: number): number[] {
      const out: number[] = [];
      for (let f = 0; f < frames; f++) {
        advance((s) => hopperBot(s, 0, 'hard', rng));
        out.push(this.frame());
      }
      return out;
    },
    /** Stops flapping until the game-over card has settled, and returns each frame's bytes. */
    crash(): number[] {
      const out: number[] = [];
      for (let f = 0; f < 600 && !(state.over && state.overT > 1.2); f++) {
        advance(() => null);
        out.push(this.frame());
      }
      return out;
    },
    restart(): number {
      stepHopper(state, [{ player: 0, input: 'restart' }]);
      state.events.length = 0;
      return this.frame();
    },
  };
}

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;

describe('cloud hopper: bytes per frame at 160×48', () => {
  it('flies within the frame budget, with room to spare', () => {
    const s = stage();
    const flight = s.fly(30 * 12).slice(3);
    const avg = flight.reduce((a, b) => a + b, 0) / flight.length;
    expect(s.state.sim.phase).toBe('play');
    expect(s.state.sim.score).toBeGreaterThan(2);
    expect(kb(Math.max(...flight))).toBeLessThanOrEqual(kb(BUDGET) / 2);
    // 33 KB before colours snapped to 5 bits and the vignette moved in steps.
    expect(kb(avg)).toBeLessThanOrEqual(24);
  });

  it('a crash and the game-over card repaint the picture a handful of times, never above the budget', () => {
    const s = stage();
    s.fly(30 * 4);
    const frames = s.crash();
    expect(s.state.over).toBe(true);
    expect(kb(Math.max(...frames))).toBeLessThanOrEqual(kb(BUDGET));
    // Three flash steps, the picture coming back, and two dim steps. It was twenty.
    expect(frames.filter((b) => b > REPAINT_BYTES).length).toBeLessThanOrEqual(6);
    // Nothing moves once the card is up.
    expect(Math.max(...frames.slice(-10))).toBeLessThan(4 * 1024);
  });

  it('restarting, pausing and resuming each fit in one frame of the budget', () => {
    const s = stage();
    s.fly(30 * 4);
    s.crash();
    expect(kb(s.restart())).toBeLessThanOrEqual(kb(BUDGET));
    s.fly(30 * 3);
    expect(s.state.sim.phase).toBe('play');

    s.state.paused = true;
    expect(kb(s.frame())).toBeLessThanOrEqual(kb(BUDGET));
    expect(s.frame()).toBe(0);
    s.state.paused = false;
    expect(kb(s.frame())).toBeLessThanOrEqual(kb(BUDGET));
  });

  it("the hub's pause menu opening and closing over the game fits in the budget, and costs nothing while it is open", () => {
    const s = stage();
    s.fly(30 * 4);
    expect(kb(s.frame({ menuOpen: true }))).toBeLessThanOrEqual(kb(BUDGET));
    expect(s.frame({ menuOpen: true })).toBe(0);
    expect(s.frame({ menuOpen: true, timeMs: 5000, frame: 150 })).toBe(0);
    expect(kb(s.frame())).toBeLessThanOrEqual(kb(BUDGET));
  });
});

// With the hub's sidebar closed the play view of a 160×48 window is 157×47, and the whole 160×47 while no
// session runs: all of it picture since the stats panel went.
describe.each([157, 160])('cloud hopper: bytes per frame with the sidebar closed at 160×48 (%i columns)', (width) => {
  const OPEN = { window: { width: 160, height: 48 }, view: { width, height: 47 }, frameCap: BUDGET } as const;

  it('flies well inside the budget, and a crash or a restart is at most two frames of it', () => {
    const s = stage(OPEN);
    s.fly(3);
    const flight = s.fly(30 * 8);
    expect(s.state.sim.phase).toBe('play');
    expect(kb(Math.max(...flight))).toBeLessThanOrEqual(kb(BUDGET) * 0.75);
    expect(kb(flight.reduce((a, b) => a + b, 0) / flight.length)).toBeLessThanOrEqual(30);
    s.crash();
    s.restart();
    expect(Math.max(...s.wire)).toBeLessThanOrEqual(BUDGET);
  });
});

// O5: in a 200×60 window the play view is 168×59 cells, half as large again as at 160×48. The steps
// of a crash, a restart and the pause menu each repaint it, and that is 65 to 90 KB in one frame:
// over the 64 KiB a frame may carry on a local terminal. The picture is not made poorer for large
// windows; the hub holds a game's frames to the target and the presenter sends such a repaint over
// two frames (present-cell.ts "Frame cap").
describe('cloud hopper: bytes per frame in a 200×60 window', () => {
  const LARGE = { window: { width: 200, height: 60 }, view: { width: 168, height: 59 } } as const;

  /** A run with everything that repaints the picture: flight, a crash, a restart, the pause menu. */
  function run(screen: Screen): { wire: number[]; deferred: number } {
    const s = stage(screen);
    s.fly(30 * 4);
    s.crash();
    s.restart();
    s.fly(30 * 2);
    s.frame({ menuOpen: true });
    s.frame();
    return { wire: s.wire, deferred: s.presenter.totals.deferred };
  }

  it('needs the frame cap: without it the crash, the restart and the menu are single frames over the budget', () => {
    const { wire, deferred } = run(LARGE);
    expect(deferred).toBe(0);
    expect(wire.filter((b) => b > BUDGET).length).toBeGreaterThanOrEqual(3);
    expect(kb(Math.max(...wire))).toBeGreaterThan(kb(BUDGET) + 8);
  });

  it('with the cap the hub sets, no frame is over the budget, and each large repaint is two frames', () => {
    const plain = run(LARGE);
    const { wire, deferred } = run({ ...LARGE, frameCap: BUDGET });
    expect(Math.max(...wire)).toBeLessThanOrEqual(BUDGET);
    // Every frame that was over the budget became one frame at the cap and one with the rest.
    const over = plain.wire.filter((b) => b > BUDGET).length;
    expect(deferred).toBe(over);
    expect(wire.length).toBe(plain.wire.length + over);
    // The same picture went out: the bytes differ only by the second frames' brackets and cursor moves.
    const sum = (a: number[]): number => a.reduce((x, y) => x + y, 0);
    expect(Math.abs(sum(wire) - sum(plain.wire))).toBeLessThan(over * 1024);
  });

  it('flight alone never reaches the cap, so the picture is never cut while flying', () => {
    const s = stage({ ...LARGE, frameCap: BUDGET });
    // The first frames paint the whole picture onto an empty view: that one repaint is cut.
    s.fly(3);
    const painted = s.presenter.totals.deferred;
    expect(painted).toBeLessThanOrEqual(1);
    const flight = s.fly(30 * 12);
    expect(s.state.sim.phase).toBe('play');
    expect(s.presenter.totals.deferred).toBe(painted);
    expect(kb(Math.max(...flight))).toBeLessThanOrEqual(kb(BUDGET) * 0.75);
  });
});

describe('cloud hopper: whole-picture effects move in steps', () => {
  const MOVING = { reduced: false, still: false, menuOpen: false } as const;

  /** The states of a run from its crash until the game-over card has settled, one per simulation step. */
  function crashStates(): HopperState[] {
    const state = initHopper(7, {});
    stepHopper(state, [{ player: 0, input: 'flap' }]);
    const out: HopperState[] = [];
    for (let i = 0; i < 60 * 20 && !(state.over && state.overT > 1); i++) {
      stepHopper(state, []);
      state.events.length = 0;
      if (state.flash > 0 || state.over || out.length > 0) out.push(structuredClone(state));
    }
    return out;
  }

  const STATES = crashStates();
  const keyOf = (state: HopperState, look: Parameters<typeof pictureFx>[1] = MOVING): string => {
    const fx = pictureFx(state, look);
    return `${fx.sx},${fx.sy},${fx.flash},${fx.dim}`;
  };
  /** Runs of equal effects: [key, simulation steps it lasted]. */
  const runs = (look: Parameters<typeof pictureFx>[1] = MOVING): [string, number][] => {
    const out: [string, number][] = [];
    for (const state of STATES) {
      const key = keyOf(state, look);
      const last = out[out.length - 1];
      if (last !== undefined && last[0] === key) last[1]++;
      else out.push([key, 1]);
    }
    return out;
  };

  it('the run crashes, shakes and ends on the game-over card', () => {
    expect(STATES[0]!.flash).toBeGreaterThan(0.9);
    expect(STATES[0]!.shake).toBeGreaterThan(0.3);
    expect(STATES[STATES.length - 1]!.over).toBe(true);
  });

  it('a crash is three steps of flash and jolt, then the picture is still', () => {
    const crash = runs().filter(([key]) => Number(key.split(',')[2]) > 0);
    expect(crash.map(([key]) => Number(key.split(',')[2]))).toEqual([...FLASH_LEVELS]);
    // Every step shows a different jolt and lasts FX_STEP_S (six steps of the 60 Hz simulation).
    expect(new Set(crash.map(([key]) => key.split(',').slice(0, 2).join(','))).size).toBe(FLASH_LEVELS.length);
    for (const [key, steps] of crash) {
      expect(key.startsWith('0,0,')).toBe(false);
      expect(Math.abs(steps - FX_STEP_S * 60)).toBeLessThanOrEqual(1);
    }
  });

  it('the whole run shows six pictures: three flash steps, the plain one again, two dim steps', () => {
    const all = runs();
    expect(all.length).toBe(6);
    const dims = [...new Set(all.map(([key]) => Number(key.split(',')[3])))];
    expect(dims.length).toBe(3);
    expect(dims[0]).toBe(0);
    expect(dims[1]!).toBeLessThan(dims[2]!);
  });

  it('the flash is a glow over the same picture, and backdrops lose the vignette', () => {
    const first = pictureFx(STATES[0]!, MOVING);
    const play = pictureFx(initHopper(7, {}), MOVING);
    // At 0.85 most of the window jumped to white in one frame: "the display flickers".
    expect(Math.max(...FLASH_LEVELS)).toBeLessThanOrEqual(0.2);
    expect(first.bits).toBe(play.bits);
    expect(play.bits).toBeLessThan(8);
    expect(play.vignette).toBe(true);
    expect(first.vignette).toBe(true);
    expect(pictureFx(initHopper(7, {}), { ...MOVING, menuOpen: true }).vignette).toBe(false);
    expect(pictureFx(STATES[STATES.length - 1]!, MOVING).vignette).toBe(false);
  });

  it('reduced motion and previews show no flash and no jolt; a preview dims at once', () => {
    for (const look of [{ ...MOVING, reduced: true }, { ...MOVING, still: true }]) {
      for (const state of STATES) {
        const fx = pictureFx(state, look);
        expect([fx.sx, fx.sy, fx.flash]).toEqual([0, 0, 0]);
      }
    }
    const dims = new Set(STATES.map((state) => pictureFx(state, { ...MOVING, still: true }).dim));
    expect(dims.size).toBe(2);
    expect(pictureFx(initHopper(7, {}), { ...MOVING, still: true }).bits).toBe(8);
  });

  it('a landing without a crash flash does not move the picture', () => {
    const state = initHopper(7, {});
    state.shake = 0.15;
    state.shakeAmp = 1;
    const fx = pictureFx(state, MOVING);
    expect([fx.sx, fx.sy, fx.flash]).toEqual([0, 0, 0]);
  });
});
