/**
 * Token Muncher's renderer: draws a TmGame into any view, from a picker preview of a few cells to
 * 200×60, on every glyph tier and colour depth, looking the way the original game did.
 *
 * One frame: the title screen while a run waits for its first key; otherwise the maze and its status
 * row (surface-board.ts) in the layout the view fits (surface-layout.ts), the panels around it
 * (surface-hud.ts), and the pause or game-over card over the maze. Cards and READY!
 * are left out while the host's pause menu is open (`ctx.menuOpen`); attract mode shows no prompts
 * and no best score.
 *
 * Rendering reads the state and never changes it. Animation runs on the rules' clock
 * (`core.time`), which stands still while paused; the title screen runs on its own step counter.
 * Reduced motion drops the flashes, the shimmer, the blinking and the shines.
 *
 * Bytes on the wire: the presenter sends only cells that changed. The light pools are quantized to
 * three rings, the shimmer moves a narrow diagonal band, and the trail is a few tiles, so a frame of
 * play changes a few hundred cells, not the maze.
 */

import type { Color, DrawCtx, RenderCtx, Surface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR, legibleOn } from '../../engine/contracts/index.js';
import { CARD_DELAY, type TmGame } from './module-state.js';
import { boardSize, cameraFor, tmLayout } from './surface-layout.js';
import { BG, Canvas, type Ink } from './surface-art.js';
import { drawBoard } from './surface-board.js';
import { dimBehind, drawHeadRow, drawOverCard, drawPauseCard, drawSidePanel, drawTopPanel, type Pen } from './surface-hud.js';
import { drawTitle } from './surface-title.js';

/** What `render` needs from its context. */
export type TmRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'quitKey' | 'menuOpen'>;

function inkOf(view: Surface): Ink {
  const mono = view.caps.colorDepth === 'mono';
  return { mono, flat: mono || view.caps.colorDepth === '16', ascii: view.caps.glyphTier < 1 };
}

/** The title screen's clock: the run's own steps, so it stands still once settled. */
const titleMs = (st: TmGame): number => Math.floor((st.titleT * 1000) / 60);

/** `GameModule.render`. */
export function renderTokenMuncher(state: TmGame, view: Surface, ctx: TmRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const ink = inkOf(view);
  const attract = ctx.mode === 'attract';
  const menu = ctx.menuOpen === true;

  if (state.waiting) {
    const cv = new Canvas(cols, rows, BG, ink.flat);
    drawTitle(cv, titleMs(state), { best: attract ? 0 : state.best, prompt: !attract && !menu, ink, reducedMotion: ctx.reducedMotion });
    cv.flush(view, 0, 0, ink.mono);
    return;
  }

  const lay = tmLayout(cols, rows);
  const base = ink.mono ? DEFAULT_COLOR : ctx.theme.surface.base;
  view.fill({ x: 0, y: 0, width: cols, height: rows }, { fg: ink.mono ? DEFAULT_COLOR : ctx.theme.text.primary, bg: base });

  const core = state.core;
  const size = boardSize(lay.scale);
  const cv = new Canvas(size.cols, size.rows + 1, BG, ink.flat);
  for (let x = 0; x < cv.w; x++) cv.setBg(x, size.rows, base);
  const compact = lay.side === undefined && lay.top === undefined;
  const legible = (fg: Color, bg: Color, min: number): Color => legibleOn(fg, bg, min, [ctx.theme.text.secondary, ctx.theme.text.primary]);
  drawBoard(cv, state, { scale: lay.scale, ink, reducedMotion: ctx.reducedMotion, compact, prompts: !menu, legible });

  const quit = ctx.quitKey === 'menu' ? 'menu' : 'quit';
  if (!menu) {
    if (state.paused) drawPauseCard(cv, size.rows, core.time, quit, ink, ctx.reducedMotion);
    else if (core.phase === 'over' && state.overFrames >= CARD_DELAY) drawOverCard(cv, size.rows, state, core.time, quit, ink, ctx.reducedMotion, attract);
  } else if (state.paused) dimBehind(cv, size.rows);
  // Colours snap to 6 bits a channel (steps of 4: the eye cannot tell), so neighbouring cells of a
  // gradient share colour codes on the wire. A dimmed maze (behind a card, or under the host's
  // menu) is a whole-board repaint: in 5-bit colour it fits a frame even at scale 3.
  cv.snap(size.rows + 1, state.paused || menu || core.phase === 'over' ? 5 : 6);

  if (lay.mode === 'crop') {
    const p = core.player;
    const cam = cameraFor(lay, { x: p.x, y: p.y });
    cv.flush(view, lay.board.x, lay.board.y, ink.mono, cam.x, cam.y, lay.visW, lay.visH);
    if (lay.statusY >= 0) cv.flush(view, lay.board.x, lay.statusY, ink.mono, Math.floor((size.cols - lay.visW) / 2), size.rows, lay.visW, 1);
  } else cv.flush(view, lay.board.x, lay.board.y, ink.mono);

  const pen: Pen = { view, theme: ctx.theme, ink, base, attract, calm: ctx.reducedMotion };
  drawTopPanel(pen, lay, state);
  drawSidePanel(pen, lay, state);
  drawHeadRow(pen, lay, state);
}

/** `GameModule.titleCard`: the title screen, still (the picker's static preview). */
export function drawTokenMuncherTitleCard(view: Surface, ctx: DrawCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const ink = inkOf(view);
  const cv = new Canvas(view.width, view.height, BG, ink.flat);
  drawTitle(cv, ctx.reducedMotion ? 0 : ctx.timeMs, { best: 0, prompt: false, ink, reducedMotion: ctx.reducedMotion });
  cv.flush(view, 0, 0, ink.mono);
}
