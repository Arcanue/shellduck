/**
 * What Beak Brawl costs on the wire: its frames through the real cell presenter on a truecolor
 * terminal, in a 120 × 40 and a 200 × 60 window, with both fighters moving (a Hard bot's hands in
 * each seat), against the 64 KB frame budget of a local GPU terminal and the 32 KB of Terminal.app.
 */

import { describe, expect, it } from 'vitest';
import { FRAME_BUDGETS } from '../../engine/contracts/index.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { Phase } from './data.js';
import { Cmd } from './module-keymap.js';
import { Screen, brawlBot, type BrawlState } from './module-state.js';
import { renderBrawl } from './surface-render.js';
import { cmd, drawCtx, opened, stepWith } from './test-view.js';

const BUDGET = FRAME_BUDGETS.gpu.bytesPerFrame;
/** Simulation steps per drawn frame: play is drawn at 30 fps. */
const STEPS_PER_FRAME = 2;

/** A window with the game's view in it (the host keeps a strip at the right and a row at the bottom). */
function stage(cols: number, rows: number, colorDepth: 'truecolor' | '256' = 'truecolor') {
  const caps = testCaps({ colorDepth });
  const root = createSurface({ size: { width: cols, height: rows }, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth }, measure: defaultMeasure });
  const hooks = createSinkHooks();
  const presenter = new CellPresenter({ caps, quantizer: createQuantizer(colorDepth), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff' }, new InlineSink(() => {}, hooks), hooks);
  presenter.present(root, { fence: false });
  const view = root.view({ x: 0, y: 0, width: cols - 3, height: rows - 1 });
  const ctx = drawCtx();
  return {
    view,
    /** Draws the state and returns the frame's bytes. */
    frame(state: BrawlState): number {
      renderBrawl(state, view, ctx);
      return presenter.present(root, { fence: false }).bytes;
    },
  };
}

/** A match from the select screen on, both seats played by Hard bots, and each frame's bytes by what was on screen. */
function playThrough(cols: number, rows: number, options: Record<string, string>, colorDepth: 'truecolor' | '256' = 'truecolor') {
  const s = opened({ start: 'select', level: 'hard', ...options });
  const out = { select: 0, start: 0, fight: [] as number[], calls: [] as number[], result: 0, pause: 0, resume: 0, help: 0, rounds: 0 };
  const st = stage(cols, rows, colorDepth);
  out.select = st.frame(s);
  for (let i = 0; i < 4; i++) stepWith(s, cmd(Cmd.CONFIRM));
  (s.fight.level as unknown as number[])[0] = 2;
  out.start = st.frame(s);
  let paused = false;
  for (let i = 0; i < 30_000 && s.screen === Screen.FIGHT; i++) {
    for (let k = 0; k < STEPS_PER_FRAME; k++) stepWith(s, brawlBot(s, 0), brawlBot(s, 1));
    if (s.screen !== Screen.FIGHT) break;
    const bytes = st.frame(s);
    // Round calls, KO and the winner's name are big words over the picture: counted apart.
    (s.fight.phase === Phase.FIGHT ? out.fight : out.calls).push(bytes);
    if (!paused && s.fight.phase === Phase.FIGHT && s.fight.frame > 600) {
      paused = true;
      stepWith(s, cmd(Cmd.PAUSE));
      out.pause = st.frame(s);
      stepWith(s, cmd(Cmd.HELP));
      out.help = st.frame(s);
      stepWith(s, cmd(Cmd.HELP));
      stepWith(s, cmd(Cmd.PAUSE));
      out.resume = st.frame(s);
    }
  }
  out.rounds = s.fight.round;
  out.result = st.frame(s);
  return out;
}

const kb = (bytes: number): number => Math.round(bytes / 102.4) / 10;
const avg = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);

describe('beak brawl: bytes per frame', () => {
  for (const [cols, rows, options] of [
    [120, 40, { fighter: 'zip', foe: 'mandy', stage: 'mill-roof' }],
    [120, 40, { fighter: 'quill', foe: 'bruna', stage: 'pond-dock' }],
    [200, 60, { fighter: 'zip', foe: 'mandy', stage: 'mill-roof' }],
    [200, 60, { fighter: 'quill', foe: 'bruna', stage: 'pond-dock' }],
    [80, 24, { fighter: 'bruna', foe: 'zip', stage: 'pond-dock' }],
  ] as const) {
    it(`${cols}×${rows}, ${options.fighter} and ${options.foe}: a whole match inside the 64 KB budget, every frame`, () => {
      const m = playThrough(cols, rows, options);
      expect(m.rounds).toBeGreaterThanOrEqual(2);
      expect(m.fight.length).toBeGreaterThan(300);
      const all = [m.select, m.start, ...m.fight, ...m.calls, m.pause, m.help, m.resume, m.result];
      const detail = `fight avg ${kb(avg(m.fight))} KB, max ${kb(Math.max(...m.fight))} KB; calls max ${kb(Math.max(...m.calls))} KB; select ${kb(m.select)}, start ${kb(m.start)}, pause ${kb(m.pause)}, help ${kb(m.help)}, resume ${kb(m.resume)}, result ${kb(m.result)} KB`;
      // The largest frame of all is a whole repaint (a screen change), and even that fits.
      expect(Math.max(...all), detail).toBeLessThanOrEqual(BUDGET);
      // Fighting costs a small part of the budget: the backdrop holds still and the camera moves in steps.
      expect(avg(m.fight), detail).toBeLessThanOrEqual(BUDGET / 8);
      expect(Math.max(...m.fight), detail).toBeLessThanOrEqual(BUDGET / 2);
      // Inside Terminal.app's budget too (32 KB a frame; its screen changes may take the 80 KB cap).
      expect(Math.max(...m.fight, ...m.calls), detail).toBeLessThanOrEqual(FRAME_BUDGETS.appleTerminal.bytesPerFrame);
      expect(Math.max(...all), detail).toBeLessThanOrEqual(FRAME_BUDGETS.appleTerminal.hardCapBytes);
      // Something moved in most frames: a fight that drew nothing would pass every check above.
      expect(m.fight.filter((b) => b > 0).length, detail).toBeGreaterThan(m.fight.length * 0.6);
      for (const change of [m.select, m.start, m.pause, m.help, m.resume, m.result]) expect(change, detail).toBeGreaterThan(200);
    });
  }

  it('256 colours cost no more than truecolor', () => {
    const full = playThrough(120, 40, { fighter: 'quill', foe: 'bruna' });
    const less = playThrough(120, 40, { fighter: 'quill', foe: 'bruna' }, '256');
    expect(avg(less.fight)).toBeLessThanOrEqual(avg(full.fight));
  });
});
