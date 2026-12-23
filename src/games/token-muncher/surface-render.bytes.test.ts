/**
 * What Token Muncher costs on the wire: its frames through the real cell presenter at the hub's
 * play views (157×47 in a 160×48 window, 197×59 in a 200×60 one) on a truecolor terminal, against
 * the 64 KB frame budget. Play changes a few tiles a frame; a whole-board repaint (the Debugger's
 * cold grade switching on or off and its last-seconds flicker, a wash, the clear party) is 50 to
 * 58 KB at scale 3. The dimmed maze behind the pause and game-over cards and under the hub's menu
 * is drawn in 5-bit colour, so it fits too. What does not fit in one frame is a change of the whole
 * view (the title screen giving way to the maze; the hub's menu dimming a 200×60 window): the hub
 * holds a game's frames to the budget and the presenter sends those over two frames, as for every
 * game (present-cell.ts "Frame cap"; cloud-hopper's bytes test).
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
import { tokenMuncherBot } from './bot.js';
import { tokenMuncher } from './engine.js';
import { drainTokenMuncher, initTokenMuncher, stepTokenMuncher, type TmGame } from './module-state.js';

const BUDGET = FRAME_BUDGETS.gpu.bytesPerFrame;
/** Simulation steps per drawn frame: the hub draws at 30 fps. */
const STEPS_PER_FRAME = 2;

function stage(window: { width: number; height: number }, frameCap?: number, seed = 7) {
  const VIEW = { width: window.width - 3, height: window.height - 1 };
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: window, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const wire: number[] = [];
  let now = 0;
  const presenter = new CellPresenter(
    { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff', now: () => now },
    new InlineSink((bytes) => void wire.push(bytes.length), hooks),
    hooks,
  );
  if (frameCap !== undefined) presenter.setFrameCap(frameCap);
  /** Presents, and with a frame cap lets the terminal answer until nothing is held back. */
  const present = (): number => {
    const stats = presenter.present(root, frameCap !== undefined ? {} : { fence: false });
    for (let i = 0; frameCap !== undefined && i < 8; i++) {
      now += 2;
      if (presenter.acknowledge(now) === undefined) break;
    }
    return stats.bytes;
  };
  present();
  wire.length = 0;
  const view = root.view({ x: 3, y: 0, ...VIEW });
  const state: TmGame = initTokenMuncher(seed, { mode: 'solo', best: 500 });
  const rng = createRng(1);
  const ctx = (over: Partial<RenderCtx>): RenderCtx => ({ alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over });
  const frame = (over: Partial<RenderCtx> = {}): number => {
    tokenMuncher.render(state, view, ctx(over));
    if (over.menuOpen === true) view.restyle(rect(0, 0, VIEW.width, VIEW.height), { attrs: Attr.Dim });
    return present();
  };
  return {
    state,
    wire,
    presenter,
    frame,
    /** Plays with the hard bot for `frames` frames; returns each frame's bytes. */
    play(frames: number): number[] {
      const out: number[] = [];
      for (let f = 0; f < frames; f++) {
        for (let k = 0; k < STEPS_PER_FRAME; k++) {
          const i = tokenMuncherBot(state, 0, 'hard', rng);
          stepTokenMuncher(state, i === null ? [] : [{ player: 0, input: i }]);
          drainTokenMuncher(state);
        }
        out.push(frame());
      }
      return out;
    },
  };
}

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
const avg = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);

describe('token muncher: bytes per frame at 160×48', () => {
  const WINDOW = { width: 160, height: 48 };

  it('two minutes of play: after the title, no frame over the budget and a few KB on average', () => {
    const s = stage(WINDOW);
    s.frame();
    const start = s.play(20);
    const frames = s.play(30 * 120);
    // seed 7, hard: Debuggers, a death, the first clear and the second maze.
    expect(s.state.core.level).toBe(2);
    // The title giving way to the maze repaints the whole view, once.
    expect(start.filter((b) => b > BUDGET).length).toBeLessThanOrEqual(1);
    expect(kb(Math.max(...frames))).toBeLessThanOrEqual(kb(BUDGET));
    expect(kb(avg(frames))).toBeLessThanOrEqual(8);
    // Whole-board repaints are rare: under one frame in ten.
    expect(frames.filter((b) => b > 32 * 1024).length).toBeLessThan(frames.length / 10);
  }, 60_000);

  it('pausing, resuming and the hub menu each fit in a frame; a still pause costs nothing', () => {
    const s = stage(WINDOW);
    s.frame();
    s.play(30 * 8);
    s.state.paused = true;
    expect(kb(s.frame())).toBeLessThanOrEqual(kb(BUDGET));
    expect(s.frame()).toBe(0);
    s.state.paused = false;
    expect(kb(s.frame())).toBeLessThanOrEqual(kb(BUDGET));
    expect(kb(s.frame({ menuOpen: true }))).toBeLessThanOrEqual(kb(BUDGET));
    expect(s.frame({ menuOpen: true })).toBe(0);
    expect(kb(s.frame())).toBeLessThanOrEqual(kb(BUDGET));
  });

  it('the settled title screen and game-over card cost nothing', () => {
    const s = stage(WINDOW);
    for (let i = 0; i < 60 * 31; i++) stepTokenMuncher(s.state, []);
    s.frame();
    expect(s.frame()).toBe(0);
    stepTokenMuncher(s.state, [{ player: 0, input: { kind: 'go' } }]);
    for (let i = 0; i < 60 * 70 && !(s.state.core.phase === 'over' && s.state.overFrames > 100); i++) stepTokenMuncher(s.state, []);
    expect(s.state.core.phase).toBe('over');
    s.frame();
    expect(s.frame()).toBe(0);
  });
});

describe('token muncher: bytes per frame in a 200×60 window, with the frame cap the hub sets', () => {
  const WINDOW = { width: 200, height: 60 };

  it('no frame on the wire is over the budget, and only whole-view changes are split', () => {
    const s = stage(WINDOW, BUDGET);
    s.frame();
    s.play(30 * 120);
    s.state.paused = true;
    s.frame();
    s.state.paused = false;
    s.frame();
    s.frame({ menuOpen: true });
    s.frame();
    expect(s.state.core.level).toBe(2);
    expect(Math.max(...s.wire)).toBeLessThanOrEqual(BUDGET);
    // The title giving way to the maze, the menu opening and closing: a handful, not the play.
    expect(s.presenter.totals.deferred).toBeLessThanOrEqual(4);
  }, 60_000);
});
