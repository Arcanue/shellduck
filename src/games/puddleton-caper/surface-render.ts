/**
 * Puddleton Caper's renderer: a state into any view, from a preview the size of a stamp to 200×60.
 *
 * One buffer of codes a frame: the city (surface-world.ts), the interface's pixels on top
 * (surface-hud.ts), then one table lookup a pixel and a single half-block blit, two pixels a cell.
 * The words go on last. Terminals with 16 colours get the same picture in their own colours, and
 * those with none get a character for each kind of thing.
 *
 * Rendering reads the state and never changes it. Everything that moves on screen moves by the
 * state's own frame count, so a state always draws the same frame at a given detail level
 * (`ctx.timeMs` only feeds the detail ladder).
 */

import type { DrawCtx, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr } from '../../engine/contracts/index.js';
import { cityOf } from './city.js';
import { routeBetween } from './city-graph.js';
import { DETAIL_FULL, DETAIL_SPECS, createDetail, observeDetail, type DetailState } from './detail.js';
import { ANSI_OF, GLYPH_OF, U, colorTable } from './palette.js';
import { initCaper } from './module-state.js';
import { JOB, MODE, PANEL, WHO, type CaperState } from './sim-types.js';
import { iris, mapLayout, paintHud, pens, writeHud, writeLog, writeMap, writeMarket, type HudCtx } from './surface-hud.js';
import { goalPoint, paintMap } from './surface-map.js';
import { frameFor, paintWorld, tileSize, type Frame } from './surface-world.js';

export type CaperRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'quitKey' | 'menuOpen'>;

/** Per-call overrides, for the preview, tests and tools. */
export interface RenderOptions {
  readonly detail?: number;
  /** The camera, in units, instead of following the player. */
  readonly at?: { readonly x: number; readonly y: number };
}

/** Development switches (dev-play.ts). */
export const DEV = { debugHud: false };

/** Steps between two phases of the water's shimmer. */
const SHIMMER = 22;

let outScratch = new Uint32Array(0);

const ladders = new Map<string, DetailState>();
const LADDERS_KEPT = 4;

/** The detail ladder of a view, by where it is and how large. Renderer scratch, never game state. */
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

/** Forgets every view's ladder (tests). */
export function resetDetailLadders(): void {
  ladders.clear();
}

export function renderCaper(state: CaperState, view: Surface, ctx: CaperRenderCtx, options?: RenderOptions): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const attract = ctx.mode === 'attract';
  const depth = view.caps.colorDepth;
  const mono = depth === 'mono';
  const city = cityOf(state.seed);
  const w = cols;
  const h = rows * 2;
  const ts = tileSize(w, h);
  const level = attract ? DETAIL_FULL : (options?.detail ?? observeDetail(ladderFor(view), ctx.timeMs));
  const spec = DETAIL_SPECS[level] ?? DETAIL_SPECS[DETAIL_FULL]!;
  const hud: HudCtx = { mono, ansi16: depth === '16', reducedMotion: ctx.reducedMotion };
  const map = state.panel === PANEL.MAP && !attract;

  const f = frameFor(state, w, h, ts, options?.at, spec.snap);
  const quiet = ctx.menuOpen === true;
  if (map) {
    f.data.fill(U.INK);
    paintMap(state, city, (x, y, c) => {
      if (x >= 0 && y >= 0 && x < w && y < h) f.data[y * w + x] = c;
    }, mapLayout(cols, rows));
  } else {
    const goal = attract || state.mode !== MODE.PLAY || state.job.kind === JOB.RACE ? undefined : goalPoint(state, city);
    const guide = goal === undefined || state.player.car < 0 ? undefined : routeBetween(city, state.player.x, state.player.y, goal.x, goal.y).points;
    paintWorld(state, city, f, { fine: spec.fine && (!attract || w >= 60), fx: spec.fx, mark: !attract && state.mode === MODE.PLAY }, guide);
    if (!attract) {
      iris(state, f, ctx.reducedMotion);
      if (!quiet) paintHud(state, city, f, hud);
    }
  }

  if (mono) drawGlyphs(view, f, state);
  else blitFrame(view, f, state, depth === '16');
  if (attract || quiet) return;
  if (DEV.debugHud) {
    const p = state.player;
    view.text(0, rows - 1, `x${Math.round(p.x)} y${Math.round(p.y)} a${Math.round(p.a)} c${p.car >= 0 ? 1 : 0} j${state.job.kind}.${state.job.id}.${state.job.stage} g${Math.round(state.job.x)},${Math.round(state.job.y)} s${state.story} `, pens(hud).text);
  }
  if (map) writeMap(state, city, view, hud);
  else {
    if (state.panel === PANEL.NONE) writeHud(state, city, view, f, hud);
    else if (state.panel === PANEL.LOG) writeLog(state, city, view, hud);
    else writeMarket(state, view, hud);
  }
}

function blitFrame(view: Surface, f: Frame, state: CaperState, ansi16: boolean): void {
  const n = f.w * f.h;
  if (outScratch.length < n) outScratch = new Uint32Array(n);
  const out = outScratch;
  const fb = f.data;
  if (ansi16) {
    const table = ANSI_OF;
    for (let i = 0; i < n; i++) out[i] = table[fb[i]! & 0xff]!;
  } else {
    const table = colorTable(state.clock, Math.floor(state.frame / SHIMMER));
    for (let i = 0; i < n; i++) out[i] = table[fb[i]!]!;
  }
  view.blit({ width: f.w, height: f.h, data: out, stride: f.w }, 0, 0, { mode: 'half', transparent: false });
}

const BOLD: Style = Object.freeze({ attrs: Attr.Bold });
const PLAIN: Style = Object.freeze({});

/** No colour at all: one character a cell. Things that matter are bold. */
function drawGlyphs(view: Surface, f: Frame, state: CaperState): void {
  for (let y = 0; y < view.height; y++) {
    for (let x = 0; x < view.width; x++) {
      const a = GLYPH_OF[f.data[y * 2 * f.w + x]! & 0xff]!;
      const b = GLYPH_OF[f.data[(y * 2 + 1) * f.w + x]! & 0xff]!;
      view.set(x, y, a !== ' ' ? a : b, PLAIN);
    }
  }
  const s = f.ts / 8;
  const mark = (x: number, y: number, glyph: string): void => {
    const cx = Math.round(x * s) - f.left;
    const cy = (Math.round(y * s) - f.top) >> 1;
    if (cx >= 0 && cy >= 0 && cx < view.width && cy < view.height) view.set(cx, cy, glyph, BOLD);
  };
  for (const c of state.cars) mark(c.x, c.y, c.who === WHO.PATROL || c.who === WHO.BLOCK ? 'G' : 'o');
  mark(state.player.x, state.player.y, '@');
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let titleState: CaperState | undefined;

/** `GameModule.titleCard`: Nana's bakery at the golden hour, with the name over it. */
export function drawCaperTitleCard(view: Surface, ctx: DrawCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  if (titleState === undefined) {
    titleState = initCaper(TITLE_SEED);
    titleState.clock = 18 * 60 + 15;
    titleState.ev = [];
  }
  renderCaper(titleState, view, { ...ctx, mode: 'attract' });
  const mono = view.caps.colorDepth === 'mono';
  const wide = ' P U D D L E T O N   C A P E R ';
  const label = view.measure.width(wide) <= view.width ? wide : ' PUDDLETON CAPER ';
  const w = view.measure.width(label);
  if (w > view.width) return;
  const style: Style = mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: ctx.theme.text.onAccent, bg: ctx.theme.accent.primary, attrs: Attr.Bold };
  view.text(Math.floor((view.width - w) / 2), Math.max(0, Math.floor(view.height / 5)), label, style);
}

/** The city of the title card and the preview. */
export const TITLE_SEED = 7;
