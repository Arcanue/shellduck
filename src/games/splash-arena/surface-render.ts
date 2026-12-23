/**
 * Splash Arena's renderer: draws a match into any view, from the 30×13 minimum to 200×60 and a
 * picker preview of any size.
 *
 * One frame:
 * 1. The background, then the pond: half-block pixel art where the terminal has colour and half
 *    blocks and the view has room for 3-pixel cells (surface-render-pond.ts), glyph cells everywhere
 *    else (surface-render-glyphs.ts), so the game reads on ASCII terminals and without colour.
 * 2. Labels on the pond: a chain's length where it ran, and "You" over the local duck during the
 *    countdown.
 * 3. The HUD and the card that is up (surface-render-hud.ts). In attract mode there is no HUD and no
 *    card, only a line saying who won; while the host's pause menu covers the frame (`ctx.menuOpen`)
 *    the game's own cards stay out.
 *
 * Rendering reads the state and never changes it. Motion between cells comes from the state's own
 * counters and `ctx.alpha`; nothing depends on `timeMs`, so a state always draws the same frame.
 */

import type { DrawCtx, RenderCtx, Surface } from '../../engine/contracts/index.js';
import { Attr } from '../../engine/contracts/index.js';
import { splashPalette } from './palette.js';
import { FONT_5, FONT_7, fitScale, type Pix } from '../../engine/util/pixkit.js';
import { FX_CHAIN, Phase, type SplashState } from './rules.js';
import { initSplash, stepSplash } from './sim.js';
import { canvas } from './sprites.js';
import { cardBox } from './menu.js';
import { paintPondGlyphs } from './surface-render-glyphs.js';
import { cardKind, duckNames, paintHud, paintPreviewEnd, writeHud, writePreviewEnd, type Scene } from './surface-render-hud.js';
import { cellOrigin, paintMeadow, paintPond } from './surface-render-pond.js';
import { splashLayout } from './surface-layout.js';

/** What `render` needs from its context (`hud: false` hides the HUD, for the title card). */
export type SplashRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'alpha' | 'player'> & Partial<Pick<RenderCtx, 'seats' | 'quitKey' | 'menuOpen' | 'talk' | 'me'>> & { readonly hud?: boolean };

/** True when the surface can show the pond as pixel art. */
export function canPaintPixels(view: Surface): boolean {
  return view.caps.colorDepth !== 'mono' && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half');
}

/** `GameModule.render`. */
export function renderSplash(state: SplashState, view: Surface, ctx: SplashRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const attract = ctx.mode === 'attract';
  const hud = !attract && ctx.hud !== false;
  // The host's pause menu covers the middle: no card of ours under it.
  const card = !hud ? 'none' : ctx.menuOpen === true ? 'none' : cardKind(state);
  // The pond steps back under a card that lies on it, at the setup and the end only: there a new pond
  // follows anyway, so the repaint is free. A pause costs a card, not a frame of the whole pond.
  const dim = (card === 'setup' || card === 'match') && !cardBox(cols, rows).beside;
  const lay = splashLayout(cols, rows, canPaintPixels(view), hud);
  const pal = splashPalette(ctx.theme, dim ? 1 : 0, lay.pixels && view.caps.colorDepth === '16');
  const you = Number.isInteger(ctx.player) && ctx.player >= 0 && ctx.player < state.ducksN ? ctx.player : 0;
  // A frozen pond (a card, the pause) is drawn where it stands; between two ticks of play it glides.
  const runs = state.paused === 0 && state.help === 0;
  const between = Math.max(0, Math.min(1, ctx.alpha));
  const alpha = runs && (state.phase === Phase.Play || state.phase === Phase.Ending) ? between : 1;
  const settled = state.phase === Phase.MatchOver && state.phaseT > 48;

  let pix: Pix | undefined;
  if (lay.pixels) {
    pix = canvas(cols, rows * 2, pal.ground);
    paintMeadow(pix, pal);
    paintPond(pix, { lay, state, pal, alpha: runs && state.phase === Phase.Countdown ? between : alpha, still: ctx.reducedMotion, countdown: card === 'none' && !attract, you });
  } else {
    view.fill({ x: 0, y: 0, width: cols, height: rows }, mono ? {} : { bg: pal.base });
  }
  const scene: Scene = { view, lay, state, pal, mono, pix, you, attract, names: duckNames(state.ducksN, you, attract, ctx.seats), t: state.phaseT + (runs && !settled ? between : 0), still: ctx.reducedMotion, ctx };
  if (pix !== undefined) {
    if (hud) paintHud(scene, pix, card);
    else if (attract && ctx.hud !== false) paintPreviewEnd(scene, pix);
    pix.put(view);
  } else paintPondGlyphs(view, lay, state, pal, mono, attract ? -1 : you, card === 'none');
  if (card === 'none') drawLabels(scene);
  if (hud) writeHud(scene, card);
  else if (attract && ctx.hud !== false) writePreviewEnd(scene);
}

/** Words on the pond itself: how long a chain ran, and which duck is the player's while the round counts down. */
function drawLabels(sc: Scene): void {
  const { view, lay, state, pal, mono } = sc;
  const cellW = lay.pixels ? lay.s : lay.cw;
  const put = (gx: number, gy: number, text: string, above: boolean): void => {
    const at = cellOrigin(lay, gx, gy);
    const x = Math.max(lay.pond.x, Math.min(lay.pond.x + lay.pond.width - text.length, at.x + ((cellW - text.length) >> 1)));
    const rowsPerCell = lay.pixels ? Math.max(1, lay.s >> 1) : lay.ch;
    let y = above ? at.y - 1 : at.y + rowsPerCell;
    if (y < lay.pond.y) y = at.y + rowsPerCell;
    if (y >= lay.pond.y + lay.pond.height) y = at.y - 1;
    if (y < 0 || y >= view.height || text.length > lay.pond.width) return;
    view.text(x, y, text, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: pal.cardTitle, bg: pal.overlay, attrs: Attr.Bold });
  };
  for (const fx of state.fx) if (fx.kind === FX_CHAIN) put(fx.x, fx.y, `x${fx.a}`, true);
  // In the picture an arrow points at it.
  if (state.phase !== Phase.Countdown || sc.attract || lay.pixels) return;
  const d = state.ducks[sc.you];
  if (d !== undefined && d.on === 1) put(d.x, d.y, 'You', d.y > 5);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let titleState: SplashState | undefined;

/** A pond in mid-round, for the title card: the same every time (a fixed seed, stepped to a burst). */
function titleScene(): SplashState {
  if (titleState !== undefined) return titleState;
  const state = initSplash(7, { mode: 'attract', seats: [] });
  for (let k = 0; k < 900; k++) {
    stepSplash(state, []);
    state.ev.length = 0;
    if (k < 120 || state.phase !== Phase.Play) continue;
    let wet = 0;
    for (const w of state.wet) if (w > 3) wet++;
    if (wet >= 5) break;
  }
  titleState = state;
  return state;
}

/** `GameModule.titleCard`: the pond in mid-round with the game's name over it. */
export function drawSplashTitleCard(view: Surface, ctx: DrawCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  renderSplash(titleScene(), view, { ...ctx, mode: 'attract', alpha: 1, player: 0, hud: false });
  const mono = view.caps.colorDepth === 'mono';
  const lay = splashLayout(view.width, view.height, canPaintPixels(view), false);
  const pal = splashPalette(ctx.theme, 0, lay.pixels && view.caps.colorDepth === '16');
  const name = 'SPLASH ARENA';
  if (lay.pixels && fitScale(name, view.width - 2, 1, FONT_5) > 0) {
    const wide = fitScale(name, view.width - 4, 2, FONT_7);
    const m = Math.max(1, wide);
    const font = wide > 0 ? FONT_7 : FONT_5;
    const height = font.height * m + 4;
    const y = Math.max(0, (view.height >> 2) - (height >> 2));
    const pix = canvas(view.width, Math.ceil(height / 2) * 2, pal.night);
    pix.letters(name, view.width / 2, 2, { font, scale: m, color: pal.gold, low: pal.goldLow, shadow: pal.shade, align: 'center' });
    pix.put(view, 0, y);
    return;
  }
  const label = view.width >= 18 ? ' SPLASH ARENA ' : ' SPLASH ';
  if (label.length > view.width) return;
  const x = (view.width - label.length) >> 1;
  const y = Math.max(0, Math.min(view.height - 1, Math.floor(view.height / 4)));
  view.text(x, y, label, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: pal.cardTitle, bg: pal.overlay, attrs: Attr.Bold });
}
