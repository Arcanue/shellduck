/**
 * Cloud Hopper's renderer: draws a HopperState into any view of at least 32×11 cells.
 *
 * One frame is four passes:
 * 1. Paint the world into a private framebuffer at half-block resolution (surface-render-world.ts),
 *    then the pixel-font headlines: the extruded title, the score digits and callouts.
 * 2. Finish every pixel: screen shake, a soft vignette, the crash flash and the dim behind cards.
 * 3. Blit the result in one half-block blit (the Surface falls back to whole cells on terminals
 *    without half blocks, and the text fallbacks below take over from the pixel fonts).
 * 4. Draw text cells on top (surface-render-hud.ts).
 *
 * Attract mode (picker previews, the demo) is a bot playing: it never shows a best score, because a
 * bot's record is nobody's. While the host's pause menu is open (`ctx.menuOpen`) the game draws only
 * its world: no Get Ready screen, cards or callouts peek out from under the menu.
 *
 * Bytes on the wire. A half-block picture costs up to 40 bytes a cell, so anything that changes
 * every cell at once is a 100 KB frame at 160×48, against a 64 KB frame budget (FRAME_BUDGETS.gpu).
 * Three rules keep the game inside it (`pictureFx`):
 * - Colours snap to 5 bits a channel (4 under a strong flash): shimmer a player cannot see (a ray or
 *   a cloud edge moving one level) then costs nothing, and the vignette darkens in steps, so a row
 *   of sky is a few runs of one colour instead of a colour per cell.
 * - Whole-picture effects move in a few steps, not every frame: the crash is three jolts with the
 *   flash fading under them (FX_STEP_S apart), the game-over dim comes in two.
 * - Under a flash, a dim or the host's pause menu the world is a backdrop and loses the vignette.
 * At 160×48 flight then costs about 18 KB a frame, and a frame that repaints the whole picture (a
 * step of the crash, a restart, a menu opening or closing) 30 to 55 KB. It was 33 KB, and 75 to
 * 126 KB for ten frames in a row; `surface-render.bytes.test.ts` holds the new numbers.
 *
 * Rendering reads the state and never changes it. Everything animated runs on the state's clock, so
 * the same state always draws the same frame (golden tests, previews and replays agree); `timeMs` is
 * not needed. Reduced motion freezes the backdrop and drops shake, the flash, glints and pulses.
 */

import type { DrawCtx, RenderCtx, Surface } from '../../engine/contracts/index.js';
import { FLASH_FADE_PER_S } from './module-fx.js';
import type { HopperState } from './module-state.js';
import { initHopper, stepHopper } from './module-state.js';
import * as paletteModule from './palette.js';
import * as fbModule from './surface-render-fb.js';
import type { FrameBuffer } from './surface-render-fb.js';
import { extrudedText, fontBitmap, pixelText, type Bitmap } from './surface-render-font.js';
import { drawHud, drawOverCard, drawPauseCard, drawReady, drawSkyGlyphs, type HudFrame } from './surface-render-hud.js';
import type { HopperLayout } from './surface-render-layout.js';
import { calloutRow, layoutFor, scoreScale, titleBig, titleRow } from './surface-render-layout.js';
import { paintWorld, type WorldLook } from './surface-render-world.js';

const { skyAt, smooth, steppedSkyK } = paletteModule;
const { frameBuffer, mix, outputPixels } = fbModule;

/** The title's text. */
const TITLE = 'CLOUD HOPPER';

/** What `render` needs from its context (DrawCtx plus the match mode and the host's menu). */
export type HopperRenderCtx = DrawCtx & Pick<RenderCtx, 'mode'> & Partial<Pick<RenderCtx, 'menuOpen'>>;

/** How long one step of a whole-picture effect lasts (the crash's jolts and flash levels). */
export const FX_STEP_S = 0.1;
/**
 * The flash's strength at each step of a crash (a blend towards white). A glow, not a flash: at 0.85
 * nearly the whole window jumped to white in one frame, which reads as the display flickering
 * (docs/architecture/ui.md, "Nothing flashes the whole window").
 */
export const FLASH_LEVELS: readonly number[] = Object.freeze([0.18, 0.12, 0.06]);
/** The jolts of a crash, one per step, as multiples of the shake's amplitude (x, y in pixels). */
const JOLTS: readonly (readonly [number, number])[] = Object.freeze([
  [1, -0.8],
  [-0.8, 0.7],
  [0.5, -0.4],
]);
/** The dim under the pause and game-over cards; the game-over one arrives in two steps. */
const DIM_PAUSED = 0.55;
const DIM_OVER = 0.62;
/** Bits per colour channel the picture keeps. */
const BITS_PICTURE = 5;
/** The vignette darkens in steps of 1/VIGNETTE_LEVELS, so runs of sky keep one colour. */
const VIGNETTE_LEVELS = 16;

/** What is done to the whole picture this frame (see the file comment). */
export interface PictureFx {
  /** Screen shake offset in pixels. */
  readonly sx: number;
  readonly sy: number;
  /** Blend towards white (the crash flash) and towards night (the dim under a card), 0..1. */
  readonly flash: number;
  readonly dim: number;
  /** Bits per colour channel the finished picture keeps (8: all of them, a preview's own flat look). */
  readonly bits: number;
  readonly vignette: boolean;
}

/**
 * The whole-picture effects for `state`. `still` is a preview (no shake, no flash, the dim at once,
 * its own flat look), `reduced` is reduced motion (no shake, no flash), `menuOpen` the host's pause
 * menu over the frame.
 */
export function pictureFx(state: HopperState, look: { readonly reduced: boolean; readonly still: boolean; readonly menuOpen: boolean }): PictureFx {
  const { reduced, still } = look;
  // The crash's step, from how far its flash has faded. The jolts ride on the same step, so the
  // picture changes once per step and not once for each effect. A landing on its own (the small
  // shake without a flash) moves nothing: its dust and its sound carry it.
  const step = !reduced && !still && state.flash > 0 ? Math.floor((1 - Math.min(1, state.flash)) / (FLASH_FADE_PER_S * FX_STEP_S) + 1e-6) : -1;
  const flash = FLASH_LEVELS[step] ?? 0;
  const jolt = state.shake > 0 && !state.paused ? JOLTS[step] : undefined;
  const sx = jolt === undefined ? 0 : Math.round(state.shakeAmp * jolt[0]);
  const sy = jolt === undefined ? 0 : Math.round(state.shakeAmp * jolt[1]);
  const dim = state.paused ? DIM_PAUSED : state.over ? (still || state.overT >= FX_STEP_S ? DIM_OVER : DIM_OVER / 2) : 0;
  if (still) return { sx, sy, flash, dim, bits: 8, vignette: false };
  return { sx, sy, flash, dim, bits: BITS_PICTURE, vignette: dim === 0 && !look.menuOpen };
}

/** `GameModule.render`. */
export function renderHopper(state: HopperState, view: Surface, ctx: HopperRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const lay = layoutFor(cols, rows);
  const s = state.sim;
  const reduced = ctx.reducedMotion;
  // Previews hold the backdrop and the ground still (WorldLook.still): the hub's 4 KB preview budget.
  const still = ctx.mode === 'attract';
  const half = view.caps.pixelModes.includes('half');
  // The sky (palette, sun, moon, rays) fades in coarse steps (palette.ts SKY_FADE_STEPS): every
  // step repaints most of the world, so it must not happen every frame. A preview changes sky at
  // once, halfway through the fade: one repaint instead of ten.
  const skyK = still ? Math.round(state.skyK) : steppedSkyK(state.skyK);
  const sky = skyAt(skyK);
  const scrollPx = s.scroll * lay.scale;
  const look: WorldLook = {
    t: s.t,
    bgT: reduced || still ? 0 : s.t,
    sky,
    skyK,
    bgScrollPx: reduced || still ? 0 : scrollPx,
    scrollPx,
    still,
  };

  const W = lay.cols;
  const f = frameBuffer(W, lay.totalPx);
  paintWorld(f, state, lay, look);
  const attract = ctx.mode === 'attract';
  const menuOpen = ctx.menuOpen === true;
  const titleRows = half ? paintHeadlines(f, state, lay, reduced, attract, menuOpen) : 0;

  // Shake, the crash flash and the dim each repaint the whole picture when they change, so they
  // change in a few steps (pictureFx); a preview skips the first two and dims at once.
  const fx = pictureFx(state, { reduced, still, menuOpen });
  const { sx, sy } = fx;
  const out = finish(f, fx);
  if (still) flattenBackdrop(out, f.mask, W, lay.totalPx);

  view.blit({ width: W, height: lay.totalPx, data: out, stride: W }, 0, 0, { mode: 'half' });

  const F: HudFrame = {
    view,
    state,
    lay,
    tier: view.caps.glyphTier,
    half,
    theme: ctx.theme,
    attract,
    reduced,
    sky,
    t: s.t,
    bgT: look.bgT,
    bgScrollPx: look.bgScrollPx,
    out,
    mask: f.mask,
    sx,
    sy,
  };
  drawSkyGlyphs(F);
  if (!menuOpen) {
    drawHud(F);
    if (s.phase === 'ready' && !state.over) drawReady(F, titleRows);
    if (state.paused) drawPauseCard(F);
    if (state.over) drawOverCard(F);
  }
}

/**
 * The extruded title (Get Ready), the score digits (in play) and the current callout, in pixels.
 * Returns the cell rows the title took (0 when it was not drawn), which the Get Ready layout needs.
 * Too narrow for one line, attract mode stacks it ("CLOUD" over "HOPPER") so picker previews still
 * get the logo; in play the Get Ready text needs those rows, so a text chip stands in instead.
 * Under the host's menu (`menuOpen`) only the score digits are drawn.
 */
function paintHeadlines(f: FrameBuffer, state: HopperState, lay: HopperLayout, reduced: boolean, attract: boolean, menuOpen: boolean): number {
  const s = state.sim;
  const t = s.t;
  const W = lay.cols;
  const center = (w: number): number => Math.floor((W - w) / 2);
  let titleRows = 0;
  if (s.phase === 'ready' && !state.over) {
    if (menuOpen) return 0;
    const shine = reduced ? -99 : ((t * 26) % 110) - 20;
    const logo = (bm: Bitmap, y: number, depth: number): void => {
      const face = (x: number, yy: number): number => {
        let c = mix(mix(0xfff4c4, 0xffb347, yy / bm.h), mix(0xffd27a, 0xff6a2a, yy / bm.h), x / bm.w);
        if (yy === 0) c = mix(c, 0xffffff, 0.45);
        const d = Math.abs(x - yy - shine);
        if (d < 3) c = mix(c, 0xffffff, (3 - d) / 3.5);
        return c;
      };
      extrudedText(f, center(bm.w), y, bm, face, depth, [0xc2401c, 0x6a1a0a], 0xff9a4d);
    };
    const big = titleBig(lay);
    const line = fontBitmap(TITLE, !big);
    const top = fontBitmap('CLOUD', true);
    const bottom = fontBitmap('HOPPER', true);
    if (line.w <= W - 2) {
      logo(line, titleRow(lay) * 2, big ? 2 : 1);
      titleRows = big ? 7 : 4;
    } else if (attract && bottom.w <= W - 2 && lay.skyRows >= 9) {
      logo(top, titleRow(lay) * 2, 1);
      logo(bottom, titleRow(lay) * 2 + top.h + 2, 1);
      titleRows = 8;
    }
  } else if (!state.over) {
    const bm = fontBitmap(String(s.score), true, scoreScale(lay));
    const pop = !reduced && state.bump < 0.35 ? 1 - state.bump / 0.35 : 0;
    pixelText(f, center(bm.w), titleRow(lay) * 2 - Math.round(pop), bm, (_x, y) => mix(mix(0xffffff, 0xffe0a0, y / bm.h), 0xffd34a, pop), 0x1a1020);
  }
  const call = state.callouts[0];
  if (call !== undefined && !state.over && !state.paused && !menuOpen) {
    const a = call.life / call.max;
    const fade = a < 0.1 ? a / 0.1 : a > 0.82 ? (1 - a) / 0.18 : 1;
    const bm = fontBitmap(call.text, true);
    if (bm.w <= W - 2) {
      const blink = !reduced && a < 0.15 && Math.floor(call.life * 20) % 2 === 0;
      const shine = reduced ? -99 : ((call.life * 50) % 80) - 10;
      const slide = reduced ? 0 : Math.round((1 - smooth(a / 0.1)) * 4);
      const face = (x: number, y: number): number => {
        let c = blink ? 0xffffff : mix(mix(call.to, call.color, 0.35 + 0.65 * (y / bm.h)), call.color, x / bm.w / 2);
        const d = Math.abs(x - y - shine);
        if (d < 3) c = mix(c, 0xffffff, (3 - d) / 3.5);
        return c;
      };
      pixelText(f, center(bm.w), calloutRow(lay) * 2 - slide, bm, face, 0x1a1020, fade);
    }
  }
  return titleRows;
}

let vigX = new Float32Array(0);

/** `SNAP[bits]`: every 8-bit channel value snapped to the nearest of 2^bits even levels (0 and 255 stay). */
const SNAP: readonly (Uint8Array | undefined)[] = [BITS_PICTURE].reduce<(Uint8Array | undefined)[]>((tables, bits) => {
  const top = (1 << bits) - 1;
  const table = new Uint8Array(256);
  for (let v = 0; v < 256; v++) table[v] = Math.round((Math.round((v * top) / 255) * 255) / top);
  tables[bits] = table;
  return tables;
}, []);

/**
 * Shake, vignette, flash and dim, into engine colours, snapped to `fx.bits` per channel. The vignette
 * darkens edges and corners towards deep indigo, as the legacy game did, in steps of
 * 1/VIGNETTE_LEVELS: a smooth one gives every cell of a row its own colour, and each of them is a
 * full colour change on the wire. Backdrops (under a flash, a dim or a menu) and previews, with their
 * 4 KB frame budget, go without it.
 */
function finish(f: FrameBuffer, fx: PictureFx): Uint32Array {
  const { sx, sy, flash, dim, vignette } = fx;
  const snap = SNAP[fx.bits];
  const W = f.w;
  const Hh = f.h;
  const out = outputPixels(W * Hh);
  if (vigX.length < W) vigX = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const d = Math.abs(x / Math.max(1, W - 1) - 0.5) * 2;
    vigX[x] = d * d * 0.55;
  }
  const px = f.px;
  for (let y = 0; y < Hh; y++) {
    const dy = Math.abs(y / Math.max(1, Hh - 1) - 0.5) * 2;
    const vy = dy * dy * 0.45 - 0.28;
    const yy = Math.max(0, Math.min(Hh - 1, y - sy)) * W;
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let c = px[yy + Math.max(0, Math.min(W - 1, x - sx))]!;
      const v = vigX[x]! + vy;
      if (vignette && v > 0) c = mix(c, 0x0b0818, Math.round(Math.min(0.3, v * 0.42) * VIGNETTE_LEVELS) / VIGNETTE_LEVELS);
      if (flash > 0) c = mix(c, 0xfff8ee, flash);
      if (dim > 0) c = mix(c, 0x0b0912, dim);
      if (snap !== undefined) c = (snap[(c >> 16) & 255]! << 16) | (snap[(c >> 8) & 255]! << 8) | snap[c & 255]!;
      out[row + x] = (0x03000000 | (c & 0xffffff)) >>> 0;
    }
  }
  return out;
}

/** Backdrop masks (sky, sun, clouds, mountains, hills): what a spire passes in front of. */
const BACKDROP_MAX = 4;

/**
 * Previews only: each cell of backdrop gets one colour (the mean of its two pixels), so a cell a
 * spire uncovers is a space with one background colour on the wire instead of a half block with two,
 * and runs of sky share one colour change. The backdrop is a still picture in previews anyway.
 */
function flattenBackdrop(out: Uint32Array, mask: Uint8Array, W: number, H: number): void {
  for (let y = 0; y + 1 < H; y += 2) {
    const top = y * W;
    const bottom = top + W;
    for (let x = 0; x < W; x++) {
      if (mask[top + x]! > BACKDROP_MAX || mask[bottom + x]! > BACKDROP_MAX) continue;
      const c = (0x03000000 | (mix(out[top + x]! & 0xffffff, out[bottom + x]! & 0xffffff, 0.5) & 0xffffff)) >>> 0;
      out[top + x] = c;
      out[bottom + x] = c;
    }
  }
}

let titleState: HopperState | undefined;

/**
 * `GameModule.titleCard`: the Get Ready sky with the extruded title and tagline, no prompts. Built
 * once from a fixed seed and a quarter second of hovering, so it looks the same every time.
 */
export function drawHopperTitleCard(view: Surface, ctx: DrawCtx): void {
  if (titleState === undefined) {
    const st = initHopper(0xc10d, {});
    for (let i = 0; i < 15; i++) stepHopper(st, []);
    // Lower than the Get Ready hover, so the stacked logo of a small preview never covers Cinder.
    st.sim.y = 72;
    st.events = [];
    titleState = st;
  }
  renderHopper(titleState, view, { ...ctx, mode: 'attract' });
}
