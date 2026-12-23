/**
 * Featherstorm's renderer: draws a state into any view, from the 40×14 minimum to 200×60 and
 * beyond, a tall slice beside the sessions sidebar, a picker preview of any size.
 *
 * Two ways to put the world on a terminal, chosen from what the view can show:
 * - **Pixels** (truecolor and 256 colours): the world painter's codes become colours through one
 *   lookup table per depth and go to the surface in a single half-block blit, two pixels a cell. Where the
 *   font has no half blocks, or the engine's quality ladder has taken them away, one pixel a cell.
 * - **Glyphs** (16 colours and no colour): one sample a cell, drawn as a density ramp (how far) in
 *   an ANSI colour (what). Without colour the ramp alone carries the picture, and sprites are
 *   letters, so the game stays readable on a monochrome terminal.
 *
 * How much is drawn is the detail ladder's call (detail.ts), from how often this function is being
 * called. The ladder's memory is kept here, per view: it is renderer scratch, never game state, and
 * a test passes the level it wants instead.
 *
 * Rendering reads the state and never changes it, and nothing depends on the wall clock: a state
 * always draws the same frame at a given detail level (`ctx.timeMs` only feeds the ladder).
 */

import type { DrawCtx, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, ansi } from '../../engine/contracts/index.js';
import { DETAIL_FULL, DETAIL_SPECS, createDetail, observeDetail, type DetailState } from './detail.js';
import { LEVEL, initFeatherstorm } from './module-state.js';
import { GLYPHS_G0, GLYPHS_G1, INDEXED, RGB, SHADE_MAX } from './palette.js';
import { CARD_DELAY, W_CANNON } from './sim-tuning.js';
import type { FsState } from './sim-types.js';
import { cardFor, cardUp, drawCard, drawDebug, drawGlyphMap, drawHud, drawWords, placeCard, type HudCtx } from './surface-hud.js';
import { featherstormLayout } from './surface-layout.js';
import { paintFalling, paintMap, paintTitle, paintWorld, type Quality } from './surface-world.js';
import { LOD_FLAT } from './textures.js';

/** What `render` needs from its context (DrawCtx plus the match mode; `hud: false` hides the HUD). */
export type FsRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'quitKey' | 'menuOpen'> & { readonly hud?: boolean };

/** Per-call overrides, for tests and tools. */
export interface RenderOptions {
  /** Draw at this detail level (detail.ts) instead of asking the ladder. */
  readonly detail?: number;
}

/** Development switches (dev-play.ts sets them; nothing in a normal session does). */
export const DEV = { debugHud: false };

/**
 * A turn faster than this many angle units a step draws walls one level of detail coarser: the
 * whole view is changing anyway, and coarser texels are fewer changed cells to send.
 */
export const FAST_TURN = 24;

/**
 * The attract preview: coarser texels, no distance bands on walls, no lamplight, every column cast.
 * It is as fine as the preview's byte budget allows (budget.test.ts).
 */
const ATTRACT: Quality = Object.freeze({ lodBias: 2.5, stride: 1 as const, walls: 'plain' as const, overlays: true, rich: true, fast: true, still: true });

// ─── Scratch ─────────────────────────────────────────────────────────────────────────────────────

let outScratch = new Uint32Array(0);

const ladders = new Map<string, DetailState>();
const LADDERS_KEPT = 4;

/** The detail ladder of a view (by where it is and how large). */
function ladderFor(view: Surface): DetailState {
  const key = `${view.origin.x},${view.origin.y},${view.width}x${view.height}`;
  let ladder = ladders.get(key);
  if (ladder === undefined) {
    if (ladders.size >= LADDERS_KEPT) ladders.delete(ladders.keys().next().value!);
    ladder = createDetail();
    ladders.set(key, ladder);
  }
  return ladder;
}

/** The detail level the ladder holds for a view right now (tests and tools). */
export function detailLevelOf(view: Surface): number {
  return ladderFor(view).level;
}

/** Forgets every view's ladder (tests). */
export function resetDetailLadders(): void {
  ladders.clear();
}

const BLACK_BG = ansi(0);
const BOLD: Style = Object.freeze({ attrs: Attr.Bold });
const PLAIN: Style = Object.freeze({});

/** Styles of the 16-colour glyph path, by code (built on first use). */
let styles16: Style[] | undefined;

function ansiStyles(): Style[] {
  if (styles16 !== undefined) return styles16;
  styles16 = GLYPHS_G1.map((cell) => Object.freeze(cell.bold ? { fg: cell.fg, bg: BLACK_BG, attrs: Attr.Bold } : { fg: cell.fg, bg: BLACK_BG }));
  return styles16;
}

// ─── The frame ───────────────────────────────────────────────────────────────────────────────────

/** A cell's width over its height, from the terminal when it says, else the usual 1:2. */
function cellAspect(view: Surface): number {
  const px = view.caps.cellPx;
  if (px === undefined || !(px.width > 0) || !(px.height > 0)) return 0.5;
  const a = Math.round((px.width / px.height) * 50) / 50;
  return a < 0.36 ? 0.36 : a > 0.7 ? 0.7 : a;
}

/** `GameModule.render`. */
export function renderFeatherstorm(state: FsState, view: Surface, ctx: FsRenderCtx, options?: RenderOptions): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const attract = ctx.mode === 'attract';
  const depth = view.caps.colorDepth;
  const mono = depth === 'mono';
  const glyphs = mono || depth === '16';
  const layout = featherstormLayout(cols, rows, ctx.hud !== false, !attract);
  const still = ctx.reducedMotion === true;
  const halves = view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half') && view.pixelMode !== 'cell';
  const pix = !glyphs && halves;
  const hud: HudCtx = { theme: ctx.theme, mono, pix, attract, timeMs: ctx.timeMs, still, debug: DEV.debugHud && !attract };
  const level = LEVEL;
  const dim = cardUp(state, attract) && ctx.menuOpen !== true;
  const mapOpen = state.mapOpen && !attract && state.phase === 'play';

  const detail = attract || layout.viewRows <= 0 ? DETAIL_FULL : (options?.detail ?? observeDetail(ladderFor(view), ctx.timeMs));
  const spec = DETAIL_SPECS[detail] ?? DETAIL_SPECS[DETAIL_FULL]!;
  // The host's pause menu covers the middle: none of the game's own cards may peek out around it.
  const card = ctx.menuOpen === true ? undefined : cardFor(state, level, attract, view.caps.glyphTier >= 1, still);
  // Large letters need the fine pixels; at the coarsest detail the title is a line of words.
  const place = card === undefined ? undefined : placeCard(card, layout, pix && !spec.cellRows);
  if (layout.viewRows > 0) {
    const turning = Math.abs(state.player.turned) >= FAST_TURN ? 1 : 0;
    const quality: Quality = attract ? ATTRACT : { lodBias: Math.min(LOD_FLAT, spec.lodBias + turning), stride: spec.stride, walls: spec.rich ? 'bands' : 'plain', overlays: !glyphs, rich: !glyphs && spec.rich, fast: turning > 0, still: still || !spec.rich };
    const aspect = cellAspect(view);
    if (glyphs) {
      const painted = paintWorld(state, level, cols, layout.viewRows, aspect, quality);
      if (dim || mapOpen) darken(painted.fb, cols * layout.viewRows, 2);
      drawGlyphs(view, painted.fb, cols, layout.viewRows, mono);
      if (!attract) drawGlyphOverlays(view, state, cols, layout.viewRows, mono);
      if (mapOpen) drawGlyphMap(view, layout, state, level, hud);
    } else {
      // Half blocks unless the font lacks them, the engine's ladder took them away, or ours did.
      const half = halves && !spec.cellRows;
      const w = cols;
      const h = layout.viewRows * (half ? 2 : 1);
      const pixelAspect = half ? aspect * 2 : aspect;
      const painted = paintWorld(state, level, w, h, pixelAspect, quality);
      if (mapOpen) paintMap(state, level, painted.fb, w, h, pixelAspect);
      else if (dim) darken(painted.fb, w * h, 4);
      if (dim && !still && !attract && spec.rich && (state.phase === 'won' || state.phase === 'lost')) paintFalling(painted.fb, w, h, state.endT - CARD_DELAY, state.phase === 'lost');
      if (card !== undefined && place !== undefined && place.scale > 0) paintTitle(painted.fb, w, h, card.title, place.titleY, place.scale, place.font, card.wet === true);
      // Indexed colours where the terminal has 256; truecolor otherwise, the preview included (the
      // hub reduces a preview's colours itself, and the picture is well inside the preview budget).
      const table = depth === '256' ? INDEXED : RGB;
      if (outScratch.length < w * h) outScratch = new Uint32Array(w * h);
      const out = outScratch;
      const fb = painted.fb;
      for (let i = 0, n = w * h; i < n; i++) out[i] = table[fb[i]!]!;
      view.blit({ width: w, height: h, data: out, stride: w }, 0, 0, { mode: half ? 'half' : 'cell', transparent: false });
    }
  }

  drawHud(view, layout, state, spec.cellRows ? { ...hud, pix: false } : hud);
  if (hud.debug) drawDebug(view, layout, state, level, { ...hud, detail });
  if (card !== undefined && place !== undefined) drawCard(view, card, place, hud);
  else if (ctx.menuOpen !== true && !hud.debug) drawWords(view, layout, state, level, hud);
}

/** Pushes every code `by` shades towards the gloom (behind a card, behind the map). */
function darken(fb: Uint16Array, n: number, by: number): void {
  for (let i = 0; i < n; i++) {
    const c = fb[i]!;
    const s = (c & 7) + by;
    fb[i] = (c & ~7) | (s > SHADE_MAX ? SHADE_MAX : s);
  }
}

function drawGlyphs(view: Surface, fb: Uint16Array, w: number, h: number, mono: boolean): void {
  const table = view.caps.glyphTier >= 1 ? GLYPHS_G1 : GLYPHS_G0;
  const styles = mono ? undefined : ansiStyles();
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const code = fb[i]!;
      const cell = table[code]!;
      view.set(x, y, cell.glyph, styles === undefined ? (cell.bold ? BOLD : PLAIN) : styles[code]!);
    }
  }
}

/** The crosshair, the stream or the puff, and the hit marker, as characters. */
function drawGlyphOverlays(view: Surface, state: FsState, w: number, h: number, mono: boolean): void {
  if (h < 3) return;
  const p = state.player;
  const cx = w >> 1;
  const cy = (h - 1) >> 1;
  const style: Style = mono ? BOLD : { fg: ansi(15), bg: BLACK_BG, attrs: Attr.Bold };
  view.set(cx, cy, '+', style);
  if (state.phase === 'play' && p.flash > 0) {
    const wet: Style = mono ? BOLD : { fg: ansi(14), bg: BLACK_BG, attrs: Attr.Bold };
    if (p.weapon === W_CANNON) for (let y = cy + 1; y < h; y++) view.set(cx, y, (y + state.frame) & 1 ? '|' : ':', wet);
    else view.set(cx, cy + 1, '*', style);
  }
  if (p.hurt > 0) {
    const from = ((p.hurtFrom + 512) >> 10) & 3;
    const hit: Style = mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: ansi(11), bg: BLACK_BG, attrs: Attr.Bold };
    const y0 = Math.floor(h / 4);
    const y1 = Math.floor((3 * h) / 4);
    for (let y = y0; y < y1; y++) {
      if (from === 3 || from === 2) view.set(0, y, '!', hit);
      if (from === 1 || from === 2) view.set(w - 1, y, '!', hit);
    }
    if (from === 0) for (let x = Math.floor(w / 3); x < Math.floor((2 * w) / 3); x++) view.set(x, 0, '!', hit);
  }
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let titleState: FsState | undefined;

/** The staged scene of the title card: the pump room, the Squirt Cannon on its floor, a Snapjaw on its round. */
export function titleScene(): FsState {
  if (titleState !== undefined) return titleState;
  const st = initFeatherstorm(0xfea7, {});
  st.phase = 'play';
  st.doorOpen[1] = 24;
  st.player.x = (14 << 16) + 0x4000;
  st.player.y = (6 << 16) + 0x8000;
  st.player.angle = 250;
  st.events.length = 0;
  titleState = st;
  return st;
}

/** `GameModule.titleCard`: the staged scene with the name over it. */
export function drawFeatherstormTitleCard(view: Surface, ctx: DrawCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  renderFeatherstorm(titleScene(), view, { ...ctx, mode: 'attract', hud: false });
  const mono = view.caps.colorDepth === 'mono';
  const wide = ' F E A T H E R S T O R M ';
  const label = view.measure.width(wide) <= view.width ? wide : ' FEATHERSTORM ';
  const w = view.measure.width(label);
  if (w > view.width) return;
  const style: Style = mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: ctx.theme.text.onAccent, bg: ctx.theme.accent.primary, attrs: Attr.Bold };
  view.text(Math.floor((view.width - w) / 2), Math.max(0, Math.floor(view.height / 5)), label, style);
}
