/**
 * Merge Up's renderer: draws a MergeGame into any view (the 30×13 minimum, an 80×24 window, a slice
 * beside the sessions sidebar, a picker preview of any size).
 *
 * One frame:
 * 1. Background, then the pond (the board's rim and the gaps between tiles), its empty wells and the
 *    edge arrows that say a click near an edge slides that way.
 * 2. The tiles (surface-render-tiles.ts): sliding along their paths during the slide, then the merge
 *    and spawn pops. Moves are already applied to the state, so this is look only.
 * 3. The score, the best and the two buttons, in a small panel on wide views and around the board on
 *    narrow ones; one line of words under the board (how to begin, callouts).
 * 4. The cards: paused, the goal reached, no moves left. Prompts and records are left out in attract
 *    mode, and the cards and callouts are left out while the host's pause menu is over the frame
 *    (`ctx.menuOpen`).
 *
 * Rendering reads the state and never changes it. Animation runs on the state's own counters plus
 * `alpha`. Reduced motion draws every move finished: no slide, no pops, no nudge, no counting.
 */

import type { Color, DrawCtx, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_TEXT_CONTRAST, legibleOn, mix, resolveRgb } from '../../engine/contracts/index.js';
import { SIZE, WIN_TILE, maxTile, type Board } from './logic.js';
import { ANIM_STEPS, CARD_DELAY, CARD_IN, POPUP_STEPS, POP_STEPS, SLIDE_STEPS, initMerge, type CalloutTone, type MergeGame } from './module-state.js';
import { INK, WHITE, mergePalette, type MergePalette } from './palette.js';
import { LABELS, mergeLayout, tileAt, tileRect, type ButtonId, type MergeLayout } from './surface-layout.js';
import { bigWidth, drawDigits, drawTile, type TileMode } from './surface-render-tiles.js';

/** What `render` needs from its context (DrawCtx plus the match mode; `chrome: false` draws the board alone). */
export type MergeRenderCtx = DrawCtx & Partial<Pick<RenderCtx, 'alpha' | 'menuOpen'>> & Pick<RenderCtx, 'mode'> & { readonly chrome?: boolean };

interface Look extends TileMode {
  readonly tier: number;
  /** Colours fine enough to blend. */
  readonly smooth: boolean;
  readonly pal: MergePalette;
}

const BUTTON_KEY: Readonly<Record<ButtonId, string>> = Object.freeze({ undo: 'U', new: 'R' });

/** `GameModule.render`. */
export function renderMerge(state: MergeGame, view: Surface, ctx: MergeRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const look: Look = {
    mono,
    half: !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half'),
    tier: view.caps.glyphTier,
    smooth: view.caps.colorDepth === 'truecolor',
    pal: mergePalette(ctx.theme),
  };
  const lay = mergeLayout(cols, rows);
  const attract = ctx.mode === 'attract';
  const pal = look.pal;
  view.fill({ x: 0, y: 0, width: cols, height: rows }, mono ? {} : { bg: pal.base, fg: pal.text });
  drawPond(view, lay, look, state.phase === 'play' && state.moves === 0 && !state.paused && !attract && ctx.chrome !== false);
  drawTiles(view, lay, look, state, ctx.reducedMotion, ctx.alpha ?? 0);
  if (ctx.chrome === false) return;
  const menu = ctx.menuOpen === true;
  const words = menu ? NO_WORDS : statusLine(state, attract, look);
  if (lay.panel !== undefined) drawPanel(view, lay, look, state, ctx, words);
  else drawNarrow(view, lay, look, state, ctx, words);
  if (menu) return;
  const sep = look.tier >= 1 ? '·' : '|';
  if (state.paused) drawCard(view, lay, look, 'PAUSED', 'title', '', [['P', 'Resume']], 1);
  else if (state.phase === 'won') {
    // The last merge plays out first.
    const since = state.callout?.tone === 'goal' && !ctx.reducedMotion ? state.callout.max - state.callout.life : CARD_DELAY + CARD_IN;
    if (since < CARD_DELAY) return;
    drawCard(view, lay, look, `${WIN_TILE}!`, 'good', `Score ${state.score}`, attract ? undefined : [['Enter', 'Keep going', 'C'], ['R', 'New game']], (since - CARD_DELAY + 1) / CARD_OPEN);
  } else if (state.phase === 'over' && state.overFrames >= CARD_DELAY) {
    const since = ctx.reducedMotion ? CARD_IN : state.overFrames - CARD_DELAY;
    const best = !attract && state.bestCalled;
    const score = Math.round(state.score * ease(Math.min(1, since / CARD_IN)));
    const line = best ? `${score} ${sep} was ${state.best}` : `Score ${score} ${sep} Top ${maxTile(state.board)}`;
    drawCard(view, lay, look, best ? 'NEW BEST!' : 'NO MOVES LEFT', best ? 'good' : 'title', line, attract ? undefined : [['Enter', 'New game']], (since + 1) / CARD_OPEN);
  }
}

/** Frames a card takes to open. */
const CARD_OPEN = 4;

// ─── Pond and tiles ──────────────────────────────────────────────────────────────────────────────

function drawPond(view: Surface, lay: MergeLayout, look: Look, arrows: boolean): void {
  const b = lay.board;
  const pal = look.pal;
  if (!look.mono) view.fill(b, { bg: pal.pond });
  else if (look.tier >= 1) view.box(b, { border: 'rounded' });
  else view.box(b, { border: 'ascii' });
  for (let i = 0; i < SIZE * SIZE; i++) {
    const r = tileRect(lay, i);
    if (look.mono) {
      view.set(r.x + Math.floor((r.width - 1) / 2), r.y + Math.floor((r.height - 1) / 2), look.tier >= 1 ? '·' : '.', { attrs: Attr.Dim });
    } else {
      view.fill(r, { bg: pal.well });
    }
  }
  // Edge arrows on the rim: a click near an edge slides that way.
  if (!arrows || lay.gy < 1 || lay.ch < 2) return;
  const g = look.tier >= 1 ? ['▲', '▼', '◀', '▶'] : ['^', 'v', '<', '>'];
  const style: Style = look.mono ? { attrs: Attr.Dim } : { fg: pal.arrow, bg: pal.pond };
  const cx = b.x + Math.floor(b.width / 2);
  const cy = b.y + Math.floor(b.height / 2);
  view.set(cx, b.y, g[0]!, style);
  view.set(cx, b.y + b.height - 1, g[1]!, style);
  if (lay.gx >= 1) {
    view.set(b.x, cy, g[2]!, style);
    view.set(b.x + b.width - 1, cy, g[3]!, style);
  }
}

const ease = (t: number): number => 1 - (1 - t) * (1 - t);

function drawTiles(view: Surface, lay: MergeLayout, look: Look, state: MergeGame, reduced: boolean, alpha: number): void {
  const anim = state.anim;
  const board = state.board;
  // A refused move nudges the tiles one cell its way for a moment.
  let ox = 0;
  let oy = 0;
  if (state.bump !== null && !reduced && state.bump.life > 1) {
    const d = state.bump.dir;
    ox = d === 'left' ? -1 : d === 'right' ? 1 : 0;
    oy = d === 'up' ? -1 : d === 'down' ? 1 : 0;
  }
  const shift = (r: Rect): Rect => (ox === 0 && oy === 0 ? r : { ...r, x: r.x + ox, y: r.y + oy });
  if (!reduced && anim.age < SLIDE_STEPS && anim.tracks.length > 0) {
    const t = ease(Math.min(1, (anim.age + alpha) / SLIDE_STEPS));
    for (const tr of anim.tracks) {
      const fc = tr.from % SIZE;
      const fr = Math.floor(tr.from / SIZE);
      const col = fc + ((tr.to % SIZE) - fc) * t;
      const row = fr + (Math.floor(tr.to / SIZE) - fr) * t;
      drawTile(view, tileAt(lay, col, row), tr.value, look);
    }
    return;
  }
  const popK = reduced ? 1 : (anim.age - SLIDE_STEPS) / POP_STEPS;
  for (let i = 0; i < SIZE * SIZE; i++) {
    const v = cellOf(board, i);
    if (v === 0) continue;
    let r = shift(tileRect(lay, i));
    let grow = 1;
    let glow = 0;
    if (popK < 1 && anim.age < ANIM_STEPS) {
      if (anim.spawned.includes(i)) grow = 0.4 + 0.6 * Math.max(0, popK);
      else if (anim.merged.includes(i)) {
        if (popK < 0.6 && lay.gx >= 1) r = { ...r, x: r.x - 1, width: r.width + 2 };
        if (look.smooth) glow = 0.5 * (1 - Math.max(0, popK));
      }
    }
    drawTile(view, r, v, look, grow, glow);
  }
}

const cellOf = (board: Board, i: number): number => board[Math.floor(i / SIZE)]![i % SIZE]!;

// ─── Text helpers ────────────────────────────────────────────────────────────────────────────────

type Kind = 'text' | 'muted' | 'accent' | 'good' | 'warn' | 'title';

function styleOf(look: Look, kind: Kind, onCard = false): Style {
  if (look.mono) return kind === 'accent' || kind === 'title' || kind === 'good' ? { attrs: Attr.Bold } : kind === 'muted' ? { attrs: Attr.Dim } : {};
  const p = look.pal;
  const bg = onCard ? p.overlay : p.base;
  let fg: Color;
  if (onCard) fg = kind === 'muted' ? p.cardMuted : kind === 'title' || kind === 'accent' ? p.cardTitle : kind === 'good' ? p.cardGood : p.cardText;
  else fg = kind === 'muted' ? p.muted : kind === 'accent' || kind === 'title' ? p.accent : kind === 'good' ? p.good : kind === 'warn' ? p.warn : p.text;
  return { fg, bg, ...(kind === 'accent' || kind === 'title' || kind === 'good' || kind === 'warn' ? { attrs: Attr.Bold } : {}) };
}

function centreText(view: Surface, y: number, text: string, style: Style, x0: number, width: number): void {
  if (text === '') return;
  const w = Math.min(view.measure.width(text), width);
  view.text(x0 + Math.max(0, Math.floor((width - w) / 2)), y, text, style, width);
}

/** A key chip (" R ") then its label; returns the columns used. */
function chip(view: Surface, x: number, y: number, key: string, label: string, look: Look, onCard: boolean, maxWidth: number, enabled = true): number {
  const p = look.pal;
  let keyStyle: Style;
  if (!enabled) keyStyle = styleOf(look, 'muted', onCard);
  else keyStyle = look.mono ? { attrs: Attr.Inverse | Attr.Bold } : { fg: p.chipFg, bg: p.chipBg, attrs: Attr.Bold };
  let w = view.text(x, y, ` ${key} `, keyStyle, maxWidth);
  if (w < maxWidth) w += view.text(x + w, y, ` ${label}`, styleOf(look, enabled ? 'text' : 'muted', onCard), maxWidth - w);
  return w;
}

/**
 * Whether a button does something right now: 'on', 'off' (drawn quiet: undo with nothing to take
 * back) or 'hidden' (before the first move, and while a card has the word).
 */
export function buttonState(state: MergeGame, id: ButtonId): 'on' | 'off' | 'hidden' {
  if (state.phase !== 'play' || state.paused || (state.moves === 0 && state.undo === null)) return 'hidden';
  return id === 'undo' && state.undo === null ? 'off' : 'on';
}

/** The buttons outside the board (panel or footer), each as on, quiet or left out. */
function drawButtons(view: Surface, lay: MergeLayout, look: Look, state: MergeGame): void {
  for (const b of lay.buttons) {
    const st = buttonState(state, b.id);
    if (st === 'hidden') continue;
    const [long, short] = LABELS[b.id];
    chip(view, b.rect.x, b.rect.y, BUTTON_KEY[b.id], long.length + 4 <= b.rect.width ? long : short, look, false, b.rect.width, st === 'on');
  }
}

/** The line of words, longest first: what fits is said. */
interface Words {
  readonly texts: readonly string[];
  readonly kind: Kind;
}
const NO_WORDS: Words = Object.freeze({ texts: [], kind: 'muted' });

const TONE_KIND: Readonly<Record<CalloutTone, Kind>> = Object.freeze({ combo: 'accent', tile: 'accent', best: 'good', goal: 'good', info: 'muted', warn: 'warn' });

/** What just happened, or how to begin before the first move. */
function statusLine(state: MergeGame, attract: boolean, look: Look): Words {
  if (state.paused || state.phase !== 'play') return NO_WORDS;
  const c = state.callout;
  if (c !== null) return attract && c.tone === 'best' ? NO_WORDS : { texts: c.tone === 'warn' ? [c.text, 'R again'] : [c.text], kind: TONE_KIND[c.tone] };
  if (attract || state.moves > 0) return NO_WORDS;
  return { texts: [`Arrows slide ${look.tier >= 1 ? '·' : '|'} equal tiles merge`, 'Arrows slide'], kind: 'text' };
}

/** The longest of `words` that fits `width`, or ''. */
const fitting = (words: Words, width: number): string => words.texts.find((t) => t.length <= width) ?? '';

/** The words on their row under the board, centred on it. */
function drawWords(view: Surface, lay: MergeLayout, look: Look, words: Words): void {
  const text = fitting(words, view.width);
  if (lay.status === undefined || text === '') return;
  const x = lay.board.x + Math.floor((lay.board.width - text.length) / 2);
  view.text(Math.max(0, Math.min(view.width - text.length, x)), lay.status, text, styleOf(look, words.kind), view.width);
}

/** The score as shown: it counts up over the first frames of the "+N" beside it. */
function shownScore(state: MergeGame, reduced: boolean): number {
  if (state.popup === null || reduced) return state.score;
  const t = Math.min(1, (POPUP_STEPS - state.popup.life) / COUNT_STEPS);
  return state.score - Math.round(state.popup.value * (1 - ease(t)));
}
const COUNT_STEPS = 10;

// ─── Panel (wide views) ──────────────────────────────────────────────────────────────────────────

function drawPanel(view: Surface, lay: MergeLayout, look: Look, state: MergeGame, ctx: MergeRenderCtx, words: Words): void {
  const p = lay.panel!;
  const rows = lay.panelRows!;
  const attract = ctx.mode === 'attract';
  const w = p.width;
  const put = (y: number, text: string, kind: Kind, x = 0): number => view.text(p.x + x, y, text, styleOf(look, kind), w - x);
  const n = put(rows.label, 'Score', 'muted');
  if (state.popup !== null) put(rows.label, `+${state.popup.value}`, 'accent', n + 1);
  const score = String(shownScore(state, ctx.reducedMotion));
  // In 16 colours the text is the terminal's own colour, which pixels cannot be: the accent stands in.
  if (look.half && bigWidth(score) <= w) drawDigits(view, p.x, rows.score * 2 + 1, score, resolveRgb(look.pal.text) === undefined ? look.pal.accent : look.pal.text, 1);
  else view.text(p.x, rows.score + 1, score, { ...styleOf(look, 'text'), attrs: Attr.Bold }, w);
  if (!attract) {
    drawBest(put, rows.best, state);
    drawButtons(view, lay, look, state);
  }
  drawWords(view, lay, look, words);
  if (lay.status === undefined) put(p.y + p.height - 1, fitting(words, w), words.kind);
}

/** The best score, or that this is the one (at the end the card says so). */
function drawBest(put: (y: number, text: string, kind: Kind) => number, y: number, state: MergeGame): void {
  if (state.best > 0 && state.score > state.best) put(y, state.phase === 'over' ? '' : 'New best', 'good');
  else if (state.best > 0) put(y, `Best ${state.best}`, 'muted');
}

// ─── Narrow views ────────────────────────────────────────────────────────────────────────────────

function drawNarrow(view: Surface, lay: MergeLayout, look: Look, state: MergeGame, ctx: MergeRenderCtx, words: Words): void {
  const attract = ctx.mode === 'attract';
  if (lay.header === undefined || lay.footer === undefined) return;
  const b = lay.board;
  if (!attract) drawButtons(view, lay, look, state);
  drawWords(view, lay, look, words);
  // Without a row of their own the words go right of the buttons, or else over the board.
  let over = '';
  if (lay.status === undefined && words.texts.length > 0) {
    const last = lay.buttons[lay.buttons.length - 1]!;
    const free = buttonState(state, last.id) === 'hidden' || attract;
    const x0 = free ? b.x : last.rect.x + last.rect.width + 2;
    const text = fitting(words, b.x + b.width - x0);
    if (text === '') over = fitting(words, b.width);
    else view.text(free ? x0 + Math.floor((b.width - text.length) / 2) : b.x + b.width - text.length, lay.footer, text, styleOf(look, words.kind), view.width);
  }
  const score = String(shownScore(state, ctx.reducedMotion));
  const best = over !== '' ? over : attract || state.best <= 0 ? '' : state.score > state.best ? (state.phase === 'over' ? '' : 'New best') : `Best ${state.best}`;
  const label = 'Score '.length + score.length + 7 + best.length <= b.width ? 'Score ' : '';
  let x = b.x + view.text(b.x, lay.header, label, styleOf(look, 'muted'), b.width);
  x += view.text(x, lay.header, score, { ...styleOf(look, 'text'), attrs: Attr.Bold }, b.x + b.width - x);
  const right = b.x + b.width - best.length;
  if (state.popup !== null && x + 2 + String(state.popup.value).length < right) view.text(x + 1, lay.header, `+${state.popup.value}`, styleOf(look, 'accent'), right - x - 1);
  if (best !== '' && right > x) view.text(right, lay.header, best, styleOf(look, over !== '' ? words.kind : state.score > state.best ? 'good' : 'muted'), best.length);
}

// ─── Cards ───────────────────────────────────────────────────────────────────────────────────────

/** A card button: its key, its label, and a shorter key for when the first does not fit. */
type CardButton = readonly [key: string, label: string, alt?: string];

function drawCard(view: Surface, lay: MergeLayout, look: Look, title: string, titleKind: Kind, line: string, buttons: readonly CardButton[] | undefined, open: number): void {
  const c = lay.card;
  // Opening, it is a band that grows from its middle; the words come once it stands.
  const h = open >= 1 ? c.rect.height : Math.max(1, Math.round(c.rect.height * open));
  const r = { ...c.rect, y: c.rect.y + Math.floor((c.rect.height - h) / 2), height: h };
  const p = look.pal;
  if (look.mono) view.fill(r, {});
  else view.fill(r, { bg: p.overlay, fg: p.cardText });
  if (c.framed && h >= 3) view.box(r, { border: look.tier >= 1 ? 'rounded' : 'ascii', style: look.mono ? {} : { fg: p.border, bg: p.overlay } });
  if (open < 1) return;
  const x0 = c.framed ? r.x + 1 : r.x;
  const w = c.framed ? r.width - 2 : r.width;
  centreText(view, c.title, title, styleOf(look, titleKind, true), x0, w);
  if (c.line !== undefined) centreText(view, c.line, line, styleOf(look, 'text', true), x0, w);
  if (buttons === undefined || c.buttons === c.title) return;
  if (buttons.length === 1) {
    const [key, label] = buttons[0]!;
    const width = key.length + 3 + label.length;
    chip(view, x0 + Math.max(0, Math.floor((w - width) / 2)), c.buttons, key, label, look, true, w);
    return;
  }
  // Two buttons, each centred in the half of the row that a click there presses.
  const halves = [c.go, c.new];
  buttons.forEach(([first, label, alt], i) => {
    const h = halves[i]!;
    const fits = (k: string, l: string): boolean => k.length + 3 + l.length <= h.width;
    const key = fits(first, label) || alt === undefined ? first : alt;
    const short = fits(key, label) ? label : label.split(' ')[0]!;
    const width = key.length + 3 + short.length;
    chip(view, h.x + Math.max(0, Math.floor((h.width - width) / 2)), c.buttons, key, short, look, true, h.width);
  });
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** A mid-climb board for the title card and the picker's first frame. */
export const TITLE_BOARD: readonly (readonly number[])[] = Object.freeze([
  Object.freeze([2048, 1024, 512, 256]),
  Object.freeze([16, 32, 64, 128]),
  Object.freeze([8, 4, 2, 0]),
  Object.freeze([2, 0, 0, 4]),
]);

/** `GameModule.titleCard`: the ladder laid out on the board under the game's name. */
export function drawMergeTitleCard(view: Surface, ctx: DrawCtx): void {
  const st = initMerge(0, { mode: 'attract' });
  st.board = TITLE_BOARD.map((row) => [...row]);
  st.anim = { tracks: [], merged: [], spawned: [], age: ANIM_STEPS };
  renderMerge(st, view, { ...ctx, mode: 'attract', chrome: false });
  const title = 'MERGE UP';
  if (view.width >= title.length + 2 && view.height >= 3) {
    const lay = mergeLayout(view.width, view.height);
    const y = Math.max(0, lay.board.y - 1);
    const x = Math.max(0, Math.floor((view.width - title.length - 2) / 2));
    const accent = ctx.theme.accent.primary;
    const mono = view.caps.colorDepth === 'mono';
    const fg = legibleOn(mix(accent, INK, 0.75), accent, MIN_TEXT_CONTRAST, [ctx.theme.text.onAccent, INK, WHITE]);
    view.text(x, y, ` ${title} `, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: accent, attrs: Attr.Bold });
  }
}
