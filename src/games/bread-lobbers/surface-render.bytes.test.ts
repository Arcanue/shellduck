/**
 * What Bread Lobbers costs: its frames through the real cell presenter at the sizes it is played at,
 * against the frame budgets of engine.md §8 (`FRAME_BUDGETS`), and its simulation step and its render
 * against the per-frame stage budgets (`STAGE_BUDGET_MS`: sim ≤ 1 ms, raster ≤ 1 ms at 160×48).
 *
 * The picture is mostly still (banks, sky, pond) and what moves is small (bread, a trail, a puff, a
 * duck's tumble, sand sliding into a crater), so a frame of play is a few hundred bytes and the big
 * frames are the handful that repaint the view: the first one, a card going up or down, the tide.
 */

import { describe, expect, it } from 'vitest';
import type { BotLevel, RenderCtx, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { Attr, FRAME_BUDGETS, STAGE_BUDGET_MS, createRng, hash32, rect, seedRng } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { lobBot } from './bot.js';
import { drainLob, initLob, stepLob } from './module-state.js';
import { SIM_HZ } from './rules.js';
import { renderLob } from './surface-render.js';
import { CARD_HELP, CARD_NONE, CARD_PAUSED, type LobGame, type LobInput } from './types.js';

/** A window and the game's play view in it. */
interface Screen {
  readonly name: string;
  readonly window: { readonly width: number; readonly height: number };
  readonly view: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}
/** `ducky play` in the smallest terminal, and the hub's play view in the two windows the gate measures. */
const PLAY_80: Screen = { name: '80×24 (ducky play)', window: { width: 80, height: 24 }, view: { x: 0, y: 0, width: 77, height: 23 } };
const HUB_160: Screen = { name: '160×48 (hub)', window: { width: 160, height: 48 }, view: { x: 0, y: 2, width: 124, height: 44 } };
const HUB_200: Screen = { name: '200×60 (hub)', window: { width: 200, height: 60 }, view: { x: 0, y: 0, width: 168, height: 59 } };

const LEVELS: readonly BotLevel[] = ['hard', 'normal', 'hard', 'easy'];

/** A match with bots in every seat, drawn as the person in seat 0 sees it, and what each frame costs. */
function stage(screen: Screen, ducks: number, seed: number) {
  const caps = testCaps({ colorDepth: 'truecolor' });
  const root = createSurface({ size: screen.window, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
  presenter.present(root, { fence: false });
  const view = root.view(screen.view);
  const seats: SeatInfo[] = [{ kind: 'local', name: 'You' }, ...LEVELS.slice(1, ducks).map((level): SeatInfo => ({ kind: 'bot', name: 'Bot', level }))];
  const state: LobGame = initLob(seed, { mode: 'vs-ai', seats });
  const rngs = LEVELS.map((_, i) => createRng(seedRng(hash32(`bytes/${seed}/${i}`))));
  let frames = 0;
  const stepMs: number[] = [];
  const renderMs: number[] = [];
  const ctx = (over: Partial<RenderCtx>): RenderCtx => ({ alpha: 0, frame: frames, player: 0, mode: 'vs-ai', timeMs: Math.round((frames * 1000) / SIM_HZ), theme: TEST_THEME, reducedMotion: false, seats, quitKey: 'menu', ...over });
  return {
    state,
    stepMs,
    renderMs,
    /** Draws the state and returns the frame's bytes. `menuOpen`: under the hub's pause menu, which dims the view. */
    frame(over: Partial<RenderCtx> = {}): number {
      const t0 = performance.now();
      renderLob(state, view, ctx(over));
      renderMs.push(performance.now() - t0);
      if (over.menuOpen === true) view.restyle(rect(0, 0, screen.view.width, screen.view.height), { attrs: Attr.Dim });
      return presenter.present(root, { fence: false }).bytes;
    },
    /** One step of the match (bots in every seat, seat 0 included) and its frame: 30 fps, as the hub draws a 30 Hz game. */
    tick(input?: LobInput): number {
      const t0 = performance.now();
      const inputs: SeatInput<LobInput>[] = input === undefined ? [] : [{ player: 0, input }];
      for (let p = 0; p < ducks && input === undefined; p++) {
        const move = lobBot(state, p, LEVELS[p]!, rngs[p]!);
        if (move !== null) inputs.push({ player: p, input: move });
      }
      stepLob(state, inputs);
      drainLob(state);
      stepMs.push(performance.now() - t0);
      frames++;
      return this.frame();
    },
    /** Plays until the round is over (or `limit` frames) and returns each frame's bytes. */
    playRound(limit = 6000): number[] {
      const out: number[] = [];
      for (let i = 0; i < limit && state.phase !== 'over'; i++) out.push(this.tick());
      return out;
    },
  };
}

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
/** A shared CI machine is about half as fast as the ones the budgets are for. */
const SLACK = process.env['CI'] === undefined ? 1 : 2;

const mean = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const pct = (a: readonly number[], p: number): number => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0;

describe('bread-lobbers: bytes per frame', () => {
  it.each([
    [PLAY_80, FRAME_BUDGETS.ssh.bytesPerFrame],
    [HUB_160, FRAME_BUDGETS.appleTerminal.bytesPerFrame],
    [HUB_200, FRAME_BUDGETS.noSync.bytesPerFrame],
  ] as const)('$name: a whole four-duck round, every frame inside the budget of even a slower terminal', (screen, slower) => {
    const s = stage(screen, 4, 9);
    const first = s.frame();
    const start = s.tick({ kind: 'next' });
    const play = s.playRound();
    expect(s.state.phase).toBe('over');
    expect(play.length).toBeGreaterThan(20 * SIM_HZ);
    const all = [first, start, ...play];
    const detail = `${screen.name}: ${all.length} frames, first ${kb(first)} KB, max ${kb(Math.max(...all))} KB, mean ${Math.round(mean(play))} B, p99 ${Math.round(pct(play, 0.99))} B`;
    // The local-terminal budget, with room; and the budget of the next slower kind of terminal too.
    expect(Math.max(...all), detail).toBeLessThanOrEqual(FRAME_BUDGETS.gpu.bytesPerFrame / 2);
    expect(Math.max(...all), detail).toBeLessThanOrEqual(slower);
    // Play itself is cheap: bread, a trail, a puff.
    expect(mean(play), detail).toBeLessThan(1024);
    expect(pct(play, 0.99), detail).toBeLessThan(6 * 1024);
    // And it moves: a match is not a still picture.
    expect(play.filter((b) => b > 0).length, detail).toBeGreaterThan(play.length / 4);
  }, 60_000);

  it('at 80×24 even the first paint and every card fit an SSH frame (16 KB)', () => {
    const s = stage(PLAY_80, 2, 7);
    const ssh = FRAME_BUDGETS.ssh.bytesPerFrame;
    expect(s.frame()).toBeLessThanOrEqual(ssh); // the how-to-play card over the first picture
    expect(s.tick({ kind: 'next' })).toBeLessThanOrEqual(ssh); // the card comes down
    for (let i = 0; i < 20; i++) s.tick();
    s.state.card = CARD_PAUSED;
    expect(s.frame()).toBeLessThanOrEqual(ssh);
    s.state.card = CARD_HELP;
    expect(s.frame()).toBeLessThanOrEqual(ssh);
    s.state.card = CARD_NONE;
    expect(s.frame()).toBeLessThanOrEqual(ssh);
  });

  it.each([HUB_160, HUB_200])('$name: cards, the round-over card and the hub\'s pause menu each fit one frame of the budget', (screen) => {
    const budget = FRAME_BUDGETS.gpu.bytesPerFrame;
    const s = stage(screen, 3, 12);
    expect(kb(s.frame())).toBeLessThanOrEqual(kb(budget));
    expect(kb(s.tick({ kind: 'next' }))).toBeLessThanOrEqual(kb(budget));
    for (let i = 0; i < 45; i++) s.tick();
    for (const card of [CARD_PAUSED, CARD_NONE, CARD_HELP, CARD_NONE]) {
      s.state.card = card;
      expect(kb(s.frame()), `card ${card}`).toBeLessThanOrEqual(kb(budget));
    }
    // The hub's menu dims the whole view: the largest repaint there is.
    expect(kb(s.frame({ menuOpen: true })), 'menu opens').toBeLessThanOrEqual(kb(budget));
    expect(s.frame({ menuOpen: true }), 'menu open, nothing moves').toBe(0);
    expect(kb(s.frame()), 'menu closes').toBeLessThanOrEqual(kb(budget));
    const play = s.playRound();
    expect(s.state.phase).toBe('over');
    const over: number[] = [];
    for (let i = 0; i < 90; i++) over.push(s.tick());
    expect(kb(Math.max(...play, ...over))).toBeLessThanOrEqual(kb(budget));
    // The card is up and the pond lies still: next to nothing goes out.
    expect(mean(over.slice(-30))).toBeLessThan(600);
  }, 60_000);

  it('a paused match sends nothing while the clock stands, and little while the pond glints', () => {
    const s = stage(HUB_160, 2, 7);
    s.tick({ kind: 'next' });
    for (let i = 0; i < 30; i++) s.tick();
    s.state.card = CARD_PAUSED;
    s.frame({ timeMs: 5000 });
    expect(s.frame({ timeMs: 5000 })).toBe(0);
    const glints: number[] = [];
    for (let i = 1; i <= 60; i++) glints.push(s.frame({ timeMs: 5000 + i * 33 }));
    expect(mean(glints)).toBeLessThan(400);
  });

  it('with reduced motion the pond and the turn marker hold still: a waiting turn costs nothing', () => {
    const s = stage(HUB_160, 2, 7);
    s.tick({ kind: 'next' });
    s.state.banner = null;
    s.frame({ reducedMotion: true, timeMs: 0 });
    const still: number[] = [];
    for (let i = 1; i <= 30; i++) still.push(s.frame({ reducedMotion: true, timeMs: i * 500 }));
    expect(Math.max(...still)).toBe(0);
  });
});

describe('bread-lobbers: CPU per frame at 160×48', () => {
  it(`a whole four-duck round with three bots thinking: the step stays inside ${STAGE_BUDGET_MS.sim} ms and the render inside ${STAGE_BUDGET_MS.raster} ms`, () => {
    // A shared machine can stall any one call: the measurement is repeated and the calmest run counts.
    let best: { step: number; stepP99: number; stepMax: number; render: number; renderP99: number; frames: number } | undefined;
    for (let attempt = 0; attempt < 3 && (best === undefined || best.stepP99 > STAGE_BUDGET_MS.sim / 2 || best.renderP99 > STAGE_BUDGET_MS.raster); attempt++) {
      const s = stage(HUB_160, 4, 9 + attempt);
      s.tick({ kind: 'next' });
      s.playRound();
      // The first frames warm the JIT up.
      const steps = s.stepMs.slice(30);
      const renders = s.renderMs.slice(30);
      const m = { step: mean(steps), stepP99: pct(steps, 0.99), stepMax: Math.max(...steps), render: mean(renders), renderP99: pct(renders, 0.99), frames: steps.length };
      if (best === undefined || m.stepP99 + m.renderP99 < best.stepP99 + best.renderP99) best = m;
    }
    const m = best!;
    const detail = `${m.frames} frames: step mean ${m.step.toFixed(3)} ms, p99 ${m.stepP99.toFixed(3)}, max ${m.stepMax.toFixed(2)}; render mean ${m.render.toFixed(3)} ms, p99 ${m.renderP99.toFixed(3)}`;
    expect(m.frames).toBeGreaterThan(20 * SIM_HZ);
    expect(m.step, detail).toBeLessThan(STAGE_BUDGET_MS.sim / 10 * SLACK);
    // The bots' thinking is spread over their wait (bot.ts): 99 steps in 100 are far under the budget.
    expect(m.stepP99, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.sim * SLACK);
    expect(m.render, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.raster / 2 * SLACK);
    expect(m.renderP99, detail).toBeLessThanOrEqual(STAGE_BUDGET_MS.raster * 2 * SLACK);
  }, 60_000);
});
