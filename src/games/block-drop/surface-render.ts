/**
 * Block Drop's renderer: draws a BlockDropGame into any view (the 30×11 minimum, an 80×24 window, a
 * slice beside the sessions sidebar, a picker preview of any size).
 *
 * One frame:
 * 1. Background, the bank (a rounded frame, with the game's name in its top edge until the run
 *    starts), and the side panel.
 * 2. The pond (surface-render-pond.ts): water darkening with depth, sediment, the falling pebble,
 *    the landing marks, evaporating rows, bubbles, and the freeze when the pond fills.
 * 3. Popups and the banner ("DEEPER · 3", "NEW BEST!", "CLEAR WATER!").
 * 4. The ready, pause and game-over cards (prompts are left out in attract mode, and cards and
 *    banners are left out while the host's pause menu is over the frame, `ctx.menuOpen`).
 *
 * Attract mode never shows a record: the bot's scores are not the player's. Rendering reads the state
 * and never changes it; `timeMs` only moves the ripples. Reduced motion keeps them still, holds the
 * popups in place and leaves out the wake and the bubbles.
 */

import type { DrawCtx, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, borderFor, legibleOn, mix } from '../../engine/contracts/index.js';
import { CARD_DELAY, RETRY_DELAY, initBlockDrop, type BlockDropGame } from './module-state.js';
import { ART, KIND_MARKS, blockDropPalette, type BlockDropPalette } from './palette.js';
import { POND_W, shape, type PondRules } from './rules.js';
import { paintPond, type PondScene } from './surface-render-pond.js';
import { cameraFocus, cameraRow, cellRect, noteDrawMode, pondLayout, type PanelLayout, type PondLayout } from './surface-layout.js';

/** What `render` needs from its context (DrawCtx plus the match mode; `hud: false` hides HUD and panel text). */
export type BlockDropRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'menuOpen'> & { readonly hud?: boolean };

/** The game-over card's title, wide and narrow. */
export const OVER_TITLE = 'THE POND IS FULL';
export const OVER_TITLE_SHORT = 'POND FULL';

/** `GameModule.render`. */
export function renderBlockDrop(state: BlockDropGame, view: Surface, ctx: BlockDropRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const half = !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half');
  const lay = pondLayout(cols, rows, half);
  noteDrawMode(half);
  const r = state.rules;
  const camRow = cameraRow(lay, cameraFocus(r.piece));
  const attract = ctx.mode === 'attract';
  const cardUp = ctx.menuOpen !== true && (state.paused || (state.phase === 'over' && state.overFrames >= CARD_DELAY));
  const pal = blockDropPalette(ctx.theme, cardUp ? 0.45 : 0, view.caps.colorDepth);
  view.fill({ x: 0, y: 0, width: cols, height: rows }, mono ? {} : { bg: pal.base });
  if (lay.frame !== undefined) view.box(lay.frame, { border: 'rounded', style: mono ? {} : { fg: pal.bank, bg: pal.base } });

  const scene: PondScene = {
    rules: r,
    camRow,
    phase: state.phase,
    overFrames: state.overFrames,
    overAt: state.overAt,
    bubbles: state.bubbles,
    glint: state.glint,
    wake: state.wake,
    timeMs: ctx.reducedMotion ? 0 : ctx.timeMs,
    reduced: ctx.reducedMotion,
  };
  paintPond(view, lay, scene, pal, half, mono);

  drawPopups(view, lay, state, pal, mono, camRow, ctx.reducedMotion);
  if (lay.frame !== undefined && ctx.hud !== false) drawFrameHud(view, lay, state, pal, mono);
  if (lay.panel !== undefined) drawPanel(view, lay.panel, state, pal, half, mono, attract, ctx.hud !== false);
  // The host's pause menu covers the middle: nothing of the game's own cards may peek out around it.
  if (ctx.menuOpen === true) return;
  if (state.banner !== null && !cardUp && !(attract && state.banner.tone === 'best')) drawBanner(view, lay, state.banner.text, state.banner.tone, pal, mono);
  if (state.paused) drawCard(view, lay, pal, mono, [{ text: 'PAUSED', kind: 'title' }, { text: `P resume ${dot(view)} R restart`, kind: 'prompt' }]);
  else if (cardUp) drawOverCard(view, lay, state, pal, mono, attract, ctx.reducedMotion);
  else if (state.phase === 'ready' && !attract) drawReadyCard(view, lay, pal, mono);
}

/** The separator dot, or '|' on ASCII-only terminals. */
function dot(view: Surface): string {
  return view.caps.glyphTier >= 1 ? '·' : '|';
}

// ─── Popups ──────────────────────────────────────────────────────────────────────────────────────

function drawPopups(view: Surface, lay: PondLayout, state: BlockDropGame, pal: BlockDropPalette, mono: boolean, camRow: number, reduced: boolean): void {
  const p = lay.pond;
  for (const pop of state.popups) {
    const k = reduced ? 0 : 1 - pop.life / pop.max;
    const at = cellRect(lay, pop.x, pop.y, camRow);
    const w = view.measure.width(pop.text);
    if (w > p.width) continue;
    const x = Math.max(p.x, Math.min(p.x + p.width - w, p.x + Math.floor((p.width - w) / 2)));
    const y = at.y - Math.floor(k * 2);
    if (y < p.y || y >= p.y + p.height) continue;
    const own = pop.tone === 'word' ? pal.accent : pal.text;
    const bg = view.cellAt(x, y)?.bg ?? pal.base;
    const fg = legibleOn(own, bg, MIN_TEXT_CONTRAST, [pal.text, pal.foam, ART.black, ART.white]);
    view.text(x, y, pop.text, mono ? { attrs: Attr.Bold } : { fg, bg, attrs: Attr.Bold });
  }
}

// ─── HUD in the bank ─────────────────────────────────────────────────────────────────────────────

function drawFrameHud(view: Surface, lay: PondLayout, state: BlockDropGame, pal: BlockDropPalette, mono: boolean): void {
  const frame = lay.frame!;
  const room = frame.width - 4;
  if (room < 4) return;
  const style = (fg: number, bold = false): Style => (mono ? (bold ? { attrs: Attr.Bold } : {}) : { fg, bg: pal.base, ...(bold ? { attrs: Attr.Bold } : {}) });
  const title = ' BLOCK DROP ';
  if (lay.panel === undefined) {
    // No panel: the score in the top edge, the depth in the bottom one.
    const score = ` ${state.rules.score} `;
    const head = view.measure.width(title) + view.measure.width(score) <= room ? title : '';
    if (head !== '') view.text(frame.x + 2, frame.y, head, style(pal.accent, true));
    const sw = view.measure.width(score);
    if (sw <= room) view.text(frame.x + frame.width - 2 - sw, frame.y, score, style(pal.text, true));
    const depth = ` Lv ${state.rules.level} `;
    if (view.measure.width(depth) <= room) view.text(frame.x + 2, frame.y + frame.height - 1, depth, style(pal.muted));
    return;
  }
  if (state.phase === 'ready' && view.measure.width(title) <= room) view.text(frame.x + Math.floor((frame.width - view.measure.width(title)) / 2), frame.y, title, style(pal.accent, true));
}

// ─── The panel ───────────────────────────────────────────────────────────────────────────────────

/** Draws one piece of `kind` centred in `area`, `cw` columns by `chHalf` half-rows a cell. */
function drawPiece(view: Surface, kind: number, area: Rect, cw: number, chHalf: number, pal: BlockDropPalette, half: boolean, mono: boolean, faded: boolean): void {
  const cells = shape(kind, 0);
  let minX = 9;
  let maxX = -1;
  let minY = 9;
  let maxY = -1;
  for (const c of cells) {
    minX = Math.min(minX, c.x);
    maxX = Math.max(maxX, c.x);
    minY = Math.min(minY, c.y);
    maxY = Math.max(maxY, c.y);
  }
  const wCells = maxX - minX + 1;
  const hCells = maxY - minY + 1;
  const color = faded ? mix(pal.kind[kind]!, pal.base, 0.55) : pal.kind[kind]!;
  if (half) {
    const pw = wCells * cw;
    const ph = hCells * chHalf;
    const x0 = area.x + Math.floor((area.width - pw) / 2);
    const y0 = area.y * 2 + Math.floor((area.height * 2 - ph) / 2);
    for (const c of cells) view.fillPixels({ x: x0 + (c.x - minX) * cw, y: y0 + (c.y - minY) * chHalf, width: cw, height: chHalf }, color);
    return;
  }
  const rowsPer = Math.max(1, chHalf >> 1);
  const pw = wCells * cw;
  const ph = hCells * rowsPer;
  const x0 = area.x + Math.floor((area.width - pw) / 2);
  const y0 = area.y + Math.floor((area.height - ph) / 2);
  const mark = KIND_MARKS[kind]!;
  const ink = faded ? legibleOn(pal.ink[kind]!, color, MIN_GLYPH_CONTRAST, [ART.black, ART.white]) : pal.ink[kind]!;
  for (const c of cells) {
    for (let dy = 0; dy < rowsPer; dy++) {
      for (let dx = 0; dx < cw; dx++) {
        const ch = mark[dx % 2]!;
        view.set(x0 + (c.x - minX) * cw + dx, y0 + (c.y - minY) * rowsPer + dy, mono ? (cw === 1 ? '#' : ch) : cw === 1 ? ' ' : ch, mono ? (faded ? { attrs: Attr.Dim } : {}) : { fg: ink, bg: color });
      }
    }
  }
}

function drawPanel(view: Surface, panel: PanelLayout, state: BlockDropGame, pal: BlockDropPalette, half: boolean, mono: boolean, attract: boolean, hud: boolean): void {
  const r = state.rules;
  const wide = panel.rect.width >= 18;
  const label = (x: number, y: number, text: string, fg: number): void => {
    view.text(x, y, text, mono ? { attrs: Attr.Bold } : { fg, bg: pal.base, attrs: Attr.Bold }, panel.rect.width);
  };
  if (panel.next !== undefined) {
    const a = panel.next;
    if (hud) label(a.x, a.y, 'Next', pal.muted);
    const area = { x: a.x, y: a.y + 1, width: a.width, height: a.height - 1 };
    if (r.queue[0] !== undefined) drawPiece(view, r.queue[0], area, wide ? 4 : 2, wide ? 4 : 2, pal, half, mono, false);
  }
  if (panel.later !== undefined) {
    const a = panel.later;
    const cw = wide ? 2 : 1;
    const chHalf = half ? (wide ? 2 : 1) : 2;
    const each = Math.floor(a.width / 2);
    for (let i = 1; i < Math.min(3, r.queue.length); i++) {
      drawPiece(view, r.queue[i]!, { x: a.x + (i - 1) * each, y: a.y, width: each, height: a.height }, cw, chHalf, pal, half, mono, true);
    }
  }
  if (panel.pocket !== undefined) {
    const a = panel.pocket;
    if (hud) {
      // The one verb used now and then, with its key; quiet while it waits for the next piece.
      const chip = attract ? '' : ' C ';
      const on = !r.pocketUsed && state.phase !== 'over';
      const x = a.x + view.text(a.x, a.y, chip, mono ? { attrs: on ? Attr.Inverse : Attr.Dim } : on ? { fg: pal.chipFg, bg: pal.chipBg, attrs: Attr.Bold } : { fg: pal.muted, bg: pal.base });
      label(attract ? x : x + 1, a.y, 'Pocket', pal.muted);
    }
    const area = { x: a.x, y: a.y + 1, width: a.width, height: a.height - 1 };
    if (r.pocket >= 0) drawPiece(view, r.pocket, area, wide ? 4 : 2, wide ? 4 : 2, pal, half, mono, r.pocketUsed);
  }
  if (panel.stats !== undefined && hud) {
    const a = panel.stats;
    const best = Math.max(state.best, state.newBest ? r.score : 0);
    const lines: [string, string, boolean][] = [
      ['Score', `${r.score}`, true],
      ['Lines', `${r.lines}`, false],
      ['Depth', `${r.level}`, false],
    ];
    if (!attract && best > 0) lines.push(['Best', `${best}`, false]);
    lines.slice(0, a.height).forEach(([k, v, strong], i) => {
      const y = a.y + i;
      view.text(a.x, y, k, mono ? {} : { fg: pal.muted, bg: pal.base }, a.width);
      const w = view.measure.width(v);
      view.text(a.x + Math.max(view.measure.width(k) + 1, a.width - w), y, v, mono ? (strong ? { attrs: Attr.Bold } : {}) : { fg: pal.text, bg: pal.base, ...(strong ? { attrs: Attr.Bold } : {}) }, a.width);
    });
  }
}

// ─── Banner and cards ────────────────────────────────────────────────────────────────────────────

function drawBanner(view: Surface, lay: PondLayout, text: string, tone: 'level' | 'best' | 'clean', pal: BlockDropPalette, mono: boolean): void {
  const p = lay.pond;
  const label = ` ${text} `;
  const w = view.measure.width(label);
  if (w > p.width) return;
  const x = p.x + Math.floor((p.width - w) / 2);
  const y = p.y + Math.max(0, Math.floor(p.height / 4));
  const strong = tone !== 'level';
  const bg = strong ? pal.accent : pal.chipBg;
  const fg = strong ? pal.bannerFg : pal.chipFg;
  view.text(x, y, label, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg, attrs: Attr.Bold });
}

type LineKind = 'title' | 'body' | 'good' | 'prompt' | 'dim';

/** A box of lines centred on the pond (or the whole view when the pond is narrower); just the lines when it does not fit. */
function drawCard(view: Surface, lay: PondLayout, pal: BlockDropPalette, mono: boolean, lines: readonly { readonly text: string; readonly kind: LineKind }[]): void {
  const style = (kind: LineKind): Style => {
    if (mono) return kind === 'title' ? { attrs: Attr.Bold } : kind === 'prompt' ? { attrs: Attr.Inverse } : {};
    const fg = kind === 'title' ? pal.cardTitle : kind === 'good' ? pal.cardGood : kind === 'dim' ? pal.cardMuted : pal.cardText;
    return { fg, bg: pal.overlay, ...(kind === 'title' || kind === 'good' ? { attrs: Attr.Bold } : {}) };
  };
  const shown = lines.filter((l) => l.text !== '');
  const inner = Math.max(...shown.map((l) => view.measure.width(l.text)));
  const boxH = shown.length + 2;
  const pond = lay.pond;
  // Inside the pond with two columns of padding, or one; else spilling over the bank and the panel.
  const pad = inner + 4 <= pond.width ? 2 : inner + 2 <= pond.width ? 1 : 2;
  const boxW = inner + 2 * pad;
  const area: Rect = boxW <= pond.width ? pond : { x: 0, y: pond.y, width: lay.cols, height: pond.height };
  const cx = pond.x + Math.floor(pond.width / 2);
  if (boxW <= area.width && boxH <= area.height) {
    const x = Math.max(area.x, Math.min(area.x + area.width - boxW, cx - Math.floor(boxW / 2)));
    const y = area.y + Math.floor((area.height - boxH) / 2);
    view.box({ x, y, width: boxW, height: boxH }, { border: borderFor('rounded', view.caps.glyphTier), style: mono ? {} : { fg: pal.border, bg: pal.overlay }, fill: mono ? {} : { bg: pal.overlay } });
    shown.forEach((l, i) => {
      const w = view.measure.width(l.text);
      view.text(x + pad + Math.floor((inner - w) / 2), y + 1 + i, l.text, style(l.kind));
    });
    return;
  }
  const wide: Rect = { x: 0, y: pond.y, width: lay.cols, height: pond.height };
  const fit = shown.slice(0, Math.max(1, wide.height));
  const y0 = wide.y + Math.max(0, Math.floor((wide.height - fit.length) / 2));
  fit.forEach((l, i) => {
    const text = view.measure.width(l.text) > wide.width ? l.text.slice(0, Math.max(0, wide.width)) : l.text;
    const w = view.measure.width(text);
    view.text(Math.max(0, Math.min(wide.width - w, cx - Math.floor(w / 2))), y0 + i, text, style(l.kind), wide.width);
  });
}

function drawReadyCard(view: Surface, lay: PondLayout, pal: BlockDropPalette, mono: boolean): void {
  const g1 = view.caps.glyphTier >= 1;
  const wide = lay.pond.width >= 22;
  drawCard(view, lay, pal, mono, [
    { text: 'READY?', kind: 'title' },
    { text: wide ? `${g1 ? '←→' : '<>'} steer ${dot(view)} ${g1 ? '↑' : '^'} turn` : 'Arrows steer', kind: 'body' },
    { text: 'Space drops', kind: 'body' },
    { text: wide ? 'Enter to start' : 'Enter starts', kind: 'prompt' },
  ]);
}

function drawOverCard(view: Surface, lay: PondLayout, state: BlockDropGame, pal: BlockDropPalette, mono: boolean, attract: boolean, reduced: boolean): void {
  const r = state.rules;
  const best = Math.max(state.best, r.score);
  // Roomy ponds get one line per fact; the 24-column pond at 80×24 gets the short forms.
  const roomy = lay.pond.width >= 30;
  const wide = lay.pond.width >= 22;
  const d = dot(view);
  // The score counts up while the card waits for the key that starts the next run.
  const t = reduced ? 1 : Math.min(1, (state.overFrames - CARD_DELAY) / (RETRY_DELAY - CARD_DELAY));
  const score = Math.round(r.score * (1 - (1 - t) * (1 - t)));
  const lines: { text: string; kind: LineKind }[] = [{ text: roomy ? OVER_TITLE : OVER_TITLE_SHORT, kind: 'title' }];
  if (attract) lines.push({ text: `Score ${score}`, kind: 'body' });
  else if (roomy) lines.push(state.newBest ? { text: `Score ${score} ${d} NEW BEST!`, kind: 'good' } : { text: `Score ${score} ${d} Best ${best}`, kind: 'body' });
  else lines.push({ text: `Score ${score}`, kind: 'body' }, state.newBest ? { text: 'NEW BEST!', kind: 'good' } : { text: `Best ${best}`, kind: 'dim' });
  if (wide) lines.push({ text: `${r.lines} ${r.lines === 1 ? 'line' : 'lines'} ${d} depth ${r.level}`, kind: 'dim' });
  if (!attract) {
    const ready = state.overFrames >= RETRY_DELAY;
    lines.push({ text: !ready ? ' ' : 'Enter: play again', kind: 'prompt' });
  }
  drawCard(view, lay, pal, mono, lines);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let titleState: BlockDropGame | undefined;

/** The staged pond of the title card: settled sediment, a gap waiting, and a pebble on its way down. */
export function titleScene(): BlockDropGame {
  if (titleState !== undefined) return titleState;
  const st = initBlockDrop(0xb10c, { mode: 'attract' });
  const r: PondRules = st.rules;
  const rows: readonly string[] = [
    '..........4.',
    '.....3...44.',
    '6...333..4..',
    '66.1122.55.0',
    '6..1122.5550',
    '662555.22220',
  ];
  r.board = Array.from({ length: r.board.length }, () => 0);
  rows.forEach((line, i) => {
    const y = r.board.length / POND_W - rows.length + i;
    [...line].forEach((ch, x) => {
      if (ch !== '.') r.board[y * POND_W + x] = Number(ch) + 1;
    });
  });
  r.piece = { kind: 2, rot: 2, x: 5, y: 7 };
  r.queue = [0, 3, 6];
  r.pocket = 5;
  st.phase = 'play';
  titleState = st;
  return st;
}

/** `GameModule.titleCard`: the staged pond with the name over it. */
export function drawBlockDropTitleCard(view: Surface, ctx: DrawCtx): void {
  renderBlockDrop(titleScene(), view, { ...ctx, mode: 'attract', hud: false });
  if (view.width <= 0 || view.height <= 0) return;
  const pal = blockDropPalette(ctx.theme, 0, view.caps.colorDepth);
  const mono = view.caps.colorDepth === 'mono';
  const half = !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half');
  const lay = pondLayout(view.width, view.height, half);
  const p = lay.pond;
  const label = p.width >= 22 ? ' B L O C K  D R O P ' : ' BLOCK DROP ';
  const w = view.measure.width(label);
  if (w > view.width) return;
  const x = Math.max(0, Math.min(view.width - w, p.x + Math.floor((p.width - w) / 2)));
  view.text(x, p.y + Math.max(0, Math.floor(p.height / 4)), label, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: pal.bannerFg, bg: pal.accent, attrs: Attr.Bold });
}
