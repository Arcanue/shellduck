/**
 * Beak Brawl's renderer: draws a BrawlState into any view.
 *
 * A fight is a picture (surface-scene.ts) under two or three rows of HUD text. The picture goes to
 * the surface in one of three ways:
 * - with colour and half blocks: one half-block blit, two pixels a cell;
 * - with colour and no half blocks: the same blit, which the surface turns into whole cells;
 * - without colour: its own path, where every pixel is on or off and a cell is one of four glyphs
 *   (two ASCII stand-ins on terminals without block glyphs). Fighter 1 is solid and fighter 2 an
 *   outline, with a mark over each head, so nothing is told by colour alone.
 *
 * Menus, the select screen and the result are pictures too (surface-menus.ts); the pause card and
 * the help card are text cells in theme colours. All are laid out by layout.ts, the same rectangles
 * the step hit-tests clicks against. A large window has its HUD in the picture (surface-hud.ts).
 *
 * Rendering never changes the state, and everything animated runs on the state's own frame counter.
 */

import type { Color, DrawCtx, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, legibleOn, rect, rgb } from '../../engine/contracts/index.js';
import { HOLD_SCHEME, PAD_KEYS, TAPS_SCHEME } from './controls.js';
import { MAX_HEALTH, METER_BAR, METER_MAX, ROUNDS_TO_WIN, SIM_HZ } from './data.js';
import { FIGHTERS } from './fighters.js';
import { Hot, PAUSE_ITEMS, helpLayout, hudRows, pauseLayout, scaleFor, type Spot } from './layout.js';
import { keyLegend } from './module-keymap.js';
import { Screen, modeOf, type BrawlState } from './module-state.js';
import { banner, canvas, wordWidth, type Canvas } from './paint.js';
import { motionOf, type Motion } from '../../engine/util/pixkit.js';
import { OWN_LINE, drawOwnTalkLabel, drawTalkLabel } from '../../engine/util/talk-bubble.js';
import { OFF, ON, ORIGIN_X, SPRITE_H, Variant, sprite } from './sprites.js';
import { drawBars, paintHud, richHud } from './surface-hud.js';
import { drawMenu, drawResult, drawSelect, plate } from './surface-menus.js';
import { paintScene, wordsOf, type Camera } from './surface-scene.js';
import { ARCADE_VIEW } from './arcade/view.js';
import { TACTICS_VIEW } from './tactics/view.js';
import { tacticsOf } from './tactics/agent.js';
import { TileKind, tacticsLayout, verdictEnd } from './tactics/layout.js';
import { TP } from './tactics/state.js';
import { TRAINING_VIEW } from './training/view.js';
import { drawMoveList } from './training/move-list-view.js';
import { backdrop } from './stage-art.js';

/** What `render` needs from its context. */
export type BrawlRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player'> & Partial<Pick<RenderCtx, 'quitKey' | 'menuOpen' | 'seats' | 'talk' | 'me'>>;

const c = (hex: number): Color => rgb((hex >> 16) & 255, (hex >> 8) & 255, hex & 255);

/** The colours text is drawn in, each checked against the background it sits on. */
export interface Inks {
  readonly bg: Color;
  readonly text: Color;
  readonly dim: Color;
  readonly accent: Color;
  readonly selBg: Color;
  readonly selFg: Color;
  readonly players: readonly [Color, Color];
  readonly good: Color;
  readonly warn: Color;
  readonly bad: Color;
  readonly bread: Color;
  readonly mono: boolean;
  /** Block glyphs can be drawn. */
  readonly blocks: boolean;
}

export function inksFor(view: Surface, ctx: DrawCtx): Inks {
  const t = ctx.theme;
  const bg = t.surface.base;
  const on = (color: Color, min = 4.5): Color => legibleOn(color, bg, min, [t.text.primary, t.text.secondary]);
  return {
    bg,
    text: t.text.primary,
    dim: on(t.text.muted),
    accent: on(t.accent.primary),
    selBg: t.focus.selectionBg,
    selFg: legibleOn(t.focus.selectionFg, t.focus.selectionBg, 4.5, [t.text.primary, t.surface.base]),
    players: [on(t.players[0]), on(t.players[1])],
    good: on(t.status.success, 3),
    warn: on(t.status.warning, 3),
    bad: on(t.status.danger, 3),
    bread: on(t.brand.duckYellow, 3),
    mono: view.caps.colorDepth === 'mono',
    blocks: view.caps.glyphTier >= 1,
  };
}

// ─── Pictures onto the surface ───────────────────────────────────────────────────────────────────

/**
 * Puts a canvas on the view with its top-left at cell (x, y); the canvas is two pixels a cell tall.
 * With colour it is one blit. Without, every pixel is on or off and each cell becomes a glyph.
 */
export function putPicture(view: Surface, art: Canvas, x: number, y: number, inks: Inks): void {
  if (!inks.mono) {
    view.blit(art, x, y * 2, { mode: 'half' });
    return;
  }
  const glyphs = inks.blocks && view.caps.pixelModes.includes('half') ? [' ', '▀', '▄', '█'] : [' ', '"', 'm', '#'];
  const rows = art.height >> 1;
  for (let cy = 0; cy < rows; cy++) {
    if (y + cy < 0 || y + cy >= view.height) continue;
    let line = '';
    const top = cy * 2 * art.width;
    const bottom = top + art.width;
    for (let cx = 0; cx < art.width; cx++) line += glyphs[(art.data[top + cx] === ON ? 1 : 0) | (art.data[bottom + cx] === ON ? 2 : 0)]!;
    view.text(x, y + cy, line);
  }
}

// ─── Text helpers ────────────────────────────────────────────────────────────────────────────────

export function clear(view: Surface, inks: Inks): void {
  view.fill(rect(0, 0, view.width, view.height), { fg: inks.text, bg: inks.bg }, ' ');
}

function centred(view: Surface, y: number, text: string, style: Style): void {
  view.text(Math.max(0, (view.width - text.length) >> 1), y, text, style, view.width);
}

/**
 * A chip: highlighted when it is the one chosen, bright when the pointer is on it. The chosen one
 * is also marked in characters, so it reads without colour: a value in [brackets], the item the
 * keys are on (`cursor`) with a `>` in front.
 */
export function chip(view: Surface, spot: Spot, label: string, chosen: boolean, focused: boolean, inks: Inks, cursor = false): void {
  const style: Style = chosen
    ? { fg: inks.selFg, bg: inks.selBg, attrs: Attr.Bold | (inks.mono ? Attr.Inverse : 0) }
    : { fg: focused ? inks.accent : inks.text, bg: inks.bg, attrs: focused ? Attr.Bold : 0 };
  view.fill(rect(spot.x, spot.y, spot.w, 1), style, ' ');
  const text = cursor ? `${chosen ? '>' : ' '}${label}` : chosen ? `[${label}]` : ` ${label}`;
  view.text(spot.x, spot.y, text, style, spot.w);
}

// ─── The fight ───────────────────────────────────────────────────────────────────────────────────

/** Words over the picture where they are text: light on a dark plate, whatever the theme. */
export const WORD_INK = c(0xffffff);
export const WORD_GOLD = c(0xffd75e);
export const WORD_WARM = c(0xffa07a);
export const WORD_BACK = c(0x10121c);

/** The keys a fight starts with, said once: over the floor while round one gets going. */
const START_KEYS = 'A D move   F light   G heavy   H special   T brace';
/** Between the two rows of loaves of a window that is not so wide. */
const START_KEYS_SHORT = 'A D move  F light  G heavy  T brace';

function firstMoments(s: BrawlState): boolean {
  const f = s.fight;
  return f.round === 1 && f.frame < SIM_HZ * 5 && ['versus', 'arcade'].includes(modeOf(s).id);
}

function seatName(s: BrawlState, seat: number, you: number | undefined): string {
  if (modeOf(s).cpu[seat] || s.attract === 1) return 'CPU';
  if (seat === you) return 'YOU';
  return seat === 0 ? 'P1' : 'P2';
}

function drawHud(view: Surface, s: BrawlState, inks: Inks, rows: number, you: number | undefined): void {
  const f = s.fight;
  const w = view.width;
  const base: Style = { fg: inks.text, bg: inks.bg };
  view.fill(rect(0, 0, w, rows), base, ' ');
  const full = inks.blocks ? '█' : '#';
  const empty = inks.blocks ? '░' : '-';
  const won = inks.blocks ? '●' : '*';
  const open = inks.blocks ? '○' : '.';
  const mid = w >> 1;
  const barW = Math.max(4, mid - 4);
  // The clock, in whole seconds, counting down.
  const seconds = Math.max(0, Math.ceil(f.timer / SIM_HZ));
  const clock = String(Math.min(99, seconds)).padStart(2, '0');
  view.text(mid - 1, 0, clock, { fg: seconds <= 10 ? inks.bad : inks.text, bg: inks.bg, attrs: Attr.Bold });
  // Row 0: seat, name and rounds won, from the outside in; with two rows of HUD the Bread count too.
  // In a narrow view the least needed goes first, on both sides alike: the count, the seat, the name.
  const room = mid - 4;
  const labels = [0, 1].map((p) => {
    const me = f.p[p]!;
    const who = FIGHTERS[f.who[p]!]!.name.toUpperCase();
    const seated = `${seatName(s, p, you)} ${who}`;
    const marks = Array.from({ length: ROUNDS_TO_WIN }, (_, i) => (i < me.wins ? won : open)).join('');
    const count = `BREAD ${Math.floor(me.meter / METER_BAR)}`;
    return [...(rows < 3 ? [[seated, marks, count]] : []), [seated, marks], [who, marks], [marks]];
  });
  const detail = labels[0]!.findIndex((list, i) => list.join(' ').length <= room && labels[1]![i]!.join(' ').length <= room);
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    const color = inks.players[p]!;
    const bars = Math.floor(me.meter / METER_BAR);
    const fit = labels[p]![detail] ?? [];
    const label = (p === 0 ? fit : [...fit].reverse()).join(' ');
    view.text(p === 0 ? 1 : w - 1 - label.length, 0, label, { fg: color, bg: inks.bg, attrs: Attr.Bold }, room);
    // Row 1: health, emptying from the outside towards the clock.
    const filled = me.hp <= 0 ? 0 : Math.max(1, Math.round((me.hp * barW) / MAX_HEALTH));
    const hpColor = me.hp * 4 <= MAX_HEALTH ? inks.bad : me.hp * 2 <= MAX_HEALTH ? inks.warn : inks.good;
    const x0 = p === 0 ? mid - 2 - barW : mid + 2;
    for (let i = 0; i < barW; i++) {
      const fromClock = p === 0 ? barW - 1 - i : i;
      const lit = fromClock < filled;
      view.set(x0 + i, 1, lit ? full : empty, { fg: lit ? hpColor : inks.dim, bg: inks.bg });
    }
    if (rows >= 3) {
      // Row 2: the Bread Meter, three bars, filling from the outside in.
      // Short enough that its label ends before the clock.
      const cells = Math.max(3, Math.min(barW, 24, mid - 8));
      const lit = Math.floor((me.meter * cells) / METER_MAX);
      const mx = p === 0 ? 1 : w - 1 - cells;
      for (let i = 0; i < cells; i++) {
        const fromEdge = p === 0 ? i : cells - 1 - i;
        view.set(mx + i, 2, fromEdge < lit ? full : empty, { fg: fromEdge < lit ? inks.bread : inks.dim, bg: inks.bg });
      }
      const ready = bars >= 3 ? 'SUPER' : bars >= 2 ? 'BURST' : bars >= 1 ? 'EX' : 'BREAD';
      const tx = p === 0 ? mx + cells + 1 : mx - 1 - ready.length;
      view.text(tx, 2, ready, { fg: bars >= 1 ? inks.bread : inks.dim, bg: inks.bg, attrs: bars >= 1 ? Attr.Bold : 0 });
    }
  }
}

/** The first picture row for the small words (COUNTER!, a combo): under the HUD and what Tactics says there. */
function smallWordsTop(s: BrawlState, view: Surface, rich: boolean, rows: number, talks: boolean): number {
  // From the top of the picture: with rows of text above it, it starts under them.
  const above = rich ? 0 : rows * 2;
  // (Under the plates of a large window is a row for what the two say.)
  if (modeOf(s).id !== 'tactics') return rich ? rows * 2 + (talks ? 3 : 1) : 0;
  return hudRows(view.width, view.height) >= 7 ? verdictEnd(view.width, view.height) * 2 + 1 - above : 13;
}

/** Whether the tiles of Tactics are up where the small words go: a call left from the last beat would show between them. */
function tilesUp(s: BrawlState, view: Surface): boolean {
  return modeOf(s).id === 'tactics' && tacticsOf(s)?.phase === TP.PLAN && tacticsLayout(view.width, view.height).kind !== TileKind.TEXT;
}

function drawFight(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const f = s.fight;
  const rows = Math.min(hudRows(view.width, view.height), Math.max(0, view.height - 4));
  const scale = scaleFor(view.width, view.height);
  const width = view.width;
  // A large window has its HUD in the picture's sky; a small one, or one without colour, in rows above it.
  const rich = rows >= 6 && richHud(view);
  const top = rich ? 0 : rows;
  const height = Math.max(2, (view.height - top) * 2);
  const motion = motionOf(s, ctx.timeMs, ctx.reducedMotion);
  const names: [string, string] = [FIGHTERS[f.who[0]]!.name.toUpperCase(), FIGHTERS[f.who[1]]!.name.toUpperCase()];
  if (f.who[0] === f.who[1]) names[1] = `${names[1]} 2`;
  const bare = ctx.menuOpen === true || s.paused === 1 || s.help === 1;
  // Where a pixel is a whole cell the pixel font would be mush: there the words are text.
  const coarse = !inks.mono && !view.caps.pixelModes.includes('half');
  const quiet = tilesUp(s, view);
  const under = rich && ctx.me !== undefined && modeOf(s).id !== 'tactics' ? { bigTop: rows * 2 + 2 } : {};
  const { art, cam } = paintScene(f, width, height, scale, { mono: inks.mono, bare: bare || coarse, names, still: ctx.reducedMotion, top: smallWordsTop(s, view, rich, rows, ctx.me !== undefined), ...under, quiet });
  // A mode may paint into the picture (the training room's hitboxes).
  const place: PaintPlace = { rich, top, motion, ctx };
  modeView(s)?.paint?.(art, cam, s, inks, place);
  if (rich) paintHud(art, s, motion);
  putPicture(view, art, 0, top, inks);
  if (coarse && !bare) {
    const words = wordsOf(f, names);
    const picture = view.height - rows;
    const plain: Style = { fg: WORD_INK, bg: WORD_BACK, attrs: Attr.Bold };
    const bigRow = words.big === '' ? -1 : rows + Math.max(1, Math.floor(picture * 0.3));
    const bigLeft = (view.width - words.big.length - 2) >> 1;
    if (bigRow >= 0) centred(view, bigRow, ` ${words.big} `, words.call ? plain : { ...plain, fg: WORD_GOLD });
    for (const word of quiet ? [] : words.side) {
      const text = ` ${word.text} `;
      const x = word.seat === 0 ? 1 : view.width - 1 - text.length;
      // A small word that would run into the big line waits (only in a very low or narrow view).
      if (rows + 1 + word.line === bigRow && x < bigLeft + words.big.length + 2 && x + text.length > bigLeft) continue;
      view.text(x, rows + 1 + word.line, text, word.warm ? { ...plain, fg: WORD_WARM } : plain, view.width);
    }
  }
  if (rich) drawBars(view, s, motion);
  else if (rows > 0) drawHud(view, s, inks, rows, ctx.me?.seat);
  // And draw over the whole of it (the training room's readouts, the lesson).
  modeView(s)?.over?.(view, s, ctx, inks, rows);
  const keys = !bare && s.attract !== 1 && firstMoments(s) ? (view.width >= 134 || !rich ? START_KEYS : START_KEYS_SHORT) : '';
  if (keys !== '') plate(view, view.height - 1, keys, inks);
  if (bare) return;
  if (!rich) writeOnFloor(view, s, ctx, keys);
  else if (modeOf(s).id !== 'tactics') writeUnderPlates(view, s, ctx);
  else {
    // The top is full of moves, and the opponent's line there has its words. Yours stand between your loaves and the buttons.
    const x = LOAVES_W;
    const { how, lock } = tacticsLayout(view.width, view.height);
    const to = Math.min(view.width - LOAVES_W, ...[how, lock].map((b) => (b !== undefined && b.y >= view.height - 4 ? b.x : view.width)));
    drawOwnTalkLabel(view, { x, y: view.height - 2, width: to - x, height: 1 }, ctx, { toward: 'left' });
  }
}

// ─── What the two say ────────────────────────────────────────────────────────────────────────────

/** Columns the loaves of the Bread Meter take on the floor of a large window, with the air after them. */
const LOAVES_W = 41;

/** The two, by the names the fight gives them. */
function speakers(s: BrawlState, ctx: BrawlRenderCtx): Pick<RenderCtx, 'talk' | 'me' | 'theme'> {
  const { talk, me, theme } = ctx;
  return { theme, ...(me !== undefined ? { me } : {}), ...(talk !== undefined ? { talk: { ...talk, name: FIGHTERS[s.fight.who[talk.seat]!]?.name ?? talk.name } } : {}) };
}

/** A large window: each one's words under their own plate, over the sky. */
function writeUnderPlates(view: Surface, s: BrawlState, ctx: BrawlRenderCtx): void {
  const width = (view.width >> 1) - 2;
  const place = (seat: number): Rect => ({ x: seat === 0 ? 1 : view.width - 1 - width, y: hudRows(view.width, view.height) - 1, width, height: 2 });
  const align = (seat: number): 'left' | 'right' => (seat === 0 ? 'left' : 'right');
  const both = speakers(s, ctx);
  if (both.talk !== undefined) drawTalkLabel(view, place(both.talk.seat), both, { toward: 'up', align: align(both.talk.seat) });
  if (both.me !== undefined) drawOwnTalkLabel(view, place(both.me.seat), both, { toward: 'up', align: align(both.me.seat) });
}

/**
 * Elsewhere: at the two ends of the last row, which is floor, with the name before the words. `keys`:
 * the keys of the first moments stand in the middle of it.
 */
export function writeOnFloor(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, keys = ''): void {
  const both = speakers(s, ctx);
  if (both.me === undefined) return;
  const w = view.width;
  const y = view.height - 1;
  const side = keys === '' ? w : ((w - keys.length) >> 1) - 2;
  const place = (seat: number, width: number): Rect => ({ x: seat === 0 ? 0 : w - width, y, width, height: 1 });
  const centre = (seat: number): number => (seat === 0 ? 0 : w);
  if (side >= OWN_LINE) drawOwnTalkLabel(view, place(both.me.seat, OWN_LINE), both, { centre: centre(both.me.seat) });
  if (both.talk !== undefined) drawTalkLabel(view, place(both.talk.seat, Math.min(side, w - OWN_LINE - 1)), both, { centre: centre(both.talk.seat) });
}

// ─── Cards over the game ─────────────────────────────────────────────────────────────────────────

export function card(view: Surface, box: Spot, title: string, inks: Inks, ctx: DrawCtx): Style {
  const bg = ctx.theme.surface.overlay;
  const fg = legibleOn(ctx.theme.text.primary, bg, 4.5, [ctx.theme.text.primary]);
  const edge = legibleOn(ctx.theme.border.strong, bg, 3, [ctx.theme.text.primary]);
  view.box(rect(box.x, box.y, box.w, box.h), { border: inks.blocks ? 'rounded' : 'ascii', style: { fg: edge, bg }, fill: { fg, bg } });
  view.text(box.x + Math.max(1, (box.w - title.length) >> 1), box.y + 1, title, { fg: legibleOn(ctx.theme.accent.primary, bg, 4.5, [fg]), bg, attrs: Attr.Bold }, box.w - 2);
  return { fg, bg };
}

function drawPause(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const lay = pauseLayout(view.width, view.height);
  const base = card(view, lay.box, 'PAUSED', inks, ctx);
  const hover = s.hover[ctx.player] ?? Hot.NONE;
  lay.items.forEach((spot, i) => {
    const on = s.pauseAt === i;
    const style: Style = on ? { fg: inks.selFg, bg: inks.selBg, attrs: Attr.Bold | (inks.mono ? Attr.Inverse : 0) } : { ...base, attrs: hover === spot.id ? Attr.Bold : 0 };
    view.fill(rect(spot.x, spot.y, spot.w, 1), style, ' ');
    view.text(spot.x, spot.y, `${on ? '>' : ' '} ${PAUSE_ITEMS[i]!}`, style, spot.w);
  });
}

function drawHelp(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const lay = helpLayout(view.width, view.height);
  const box = lay.box;
  const scheme = s.release[ctx.player] === 1 ? HOLD_SCHEME : TAPS_SCHEME;
  const base = card(view, box, `CONTROLS: ${scheme.name.toUpperCase()}`, inks, ctx);
  const dim: Style = { fg: legibleOn(ctx.theme.text.muted, base.bg!, 4.5, [base.fg!]), bg: base.bg! };
  const key: Style = { fg: legibleOn(ctx.theme.accent.primary, base.bg!, 4.5, [base.fg!]), bg: base.bg!, attrs: Attr.Bold };
  const x = box.x + 2;
  const w = box.w - 4;
  let y = box.y + 2;
  const room = (): boolean => y < box.y + box.h - 2;
  if (room()) view.text(x, y++, scheme.summary, base, w);
  y++;
  // The two sides of the keyboard, key by key.
  if (room()) {
    view.text(x, y, 'Left side', dim, 12);
    view.text(x + 14, y, 'Arrow side', dim, 12);
    y++;
  }
  const names: Readonly<Record<string, string>> = { up: 'Jump', down: 'Down', left: 'Left', right: 'Right', light: 'Light', heavy: 'Heavy', special: 'Special', brace: 'Brace', throw: 'Throw', ex: 'EX / Burst', super: 'Super' };
  const half = Math.ceil(PAD_KEYS.length / 2);
  const wide = w >= 56;
  PAD_KEYS.forEach((k, i) => {
    // Two columns of keys when the card is wide enough, one when it is not.
    const col = wide && i >= half ? 1 : 0;
    const row = wide ? (i >= half ? i - half : i) : i;
    const yy = y + row;
    if (yy >= box.y + box.h - 2) return;
    const xx = x + col * 30;
    view.text(xx, yy, keyLegend(0, k), key, 5);
    view.text(xx + 6, yy, keyLegend(1, k), key, 6);
    view.text(xx + 13, yy, names[k]!, base, 15);
  });
  y += wide ? half : PAD_KEYS.length;
  y++;
  for (const [what, how] of scheme.lines) {
    if (!room()) break;
    view.text(x, y, what, key, 12);
    view.text(x + 12, y, how, base, w - 12);
    y++;
  }
  if (room()) view.text(x, y, 'Either side of the keyboard works.  P pause  Backspace back', dim, w);
  const close = lay.items[0]!;
  view.text(close.x, close.y, '[ Close ]', key, close.w);
}

// ─── Entry points ────────────────────────────────────────────────────────────────────────────────

/** `GameModule.render`. */
export function renderBrawl(s: BrawlState, view: Surface, ctx: BrawlRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const inks = inksFor(view, ctx);
  if (s.screen === Screen.FIGHT) drawFight(view, s, ctx, inks);
  else if (s.screen === Screen.MENU) drawMenu(view, s, ctx, inks);
  else if (s.screen === Screen.SELECT) drawSelect(view, s, ctx, inks);
  else if (s.screen === Screen.MODE) {
    clear(view, inks);
    modeView(s)?.screen?.(view, s, ctx, inks);
  } else {
    drawResult(view, s, ctx, inks);
    if (ctx.menuOpen !== true && s.help !== 1) writeOnFloor(view, s, ctx);
  }
  // Under the host's own menu the game shows no cards of its own.
  if (ctx.menuOpen === true) return;
  if (s.help === 1) {
    if (modeView(s)?.help?.(view, s, ctx, inks) !== true) drawHelp(view, s, ctx, inks);
  }
  else if (s.moves > 0) drawMoveList(view, s, ctx, inks);
  else if (s.screen === Screen.FIGHT && s.paused === 1 && modeView(s)?.card?.(view, s, ctx, inks) !== true) drawPause(view, s, ctx, inks);
}

/** Where the picture a mode paints into goes, and how. */
export interface PaintPlace {
  /** The HUD is in the picture: pixel letters can be read here. */
  readonly rich: boolean;
  /** Rows of text above the picture. */
  readonly top: number;
  readonly motion: Motion;
  readonly ctx: BrawlRenderCtx;
}

/** What a mode with screens or overlays of its own draws (arcade/view.ts, training/view.ts). */
export interface ModeView {
  /** The mode's own screen (Screen.MODE), on a cleared view. */
  screen?(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void;
  /** Into the fight's picture, before it goes on the view. */
  paint?(art: Canvas, cam: Camera, s: BrawlState, inks: Inks, place: PaintPlace): void;
  /** Over the fight and its HUD (`hud`: rows of HUD at the top). */
  over?(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks, hud: number): void;
  /** In place of the pause card: true when it drew one. */
  card?(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): boolean;
  /** In place of the controls card: true when it drew one (Tactics: how to play). */
  help?(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): boolean;
}

/** The view of the mode in force. Looked up when drawing (the views import this file). */
function modeView(s: BrawlState): ModeView | undefined {
  switch (modeOf(s).id) {
    case 'arcade':
      return ARCADE_VIEW;
    case 'training':
    case 'lesson':
      return TRAINING_VIEW;
    case 'tactics':
      return TACTICS_VIEW;
    default:
      return undefined;
  }
}

/** `GameModule.titleCard`: the dock at dusk, two ducks squaring up, and the name. */
export function drawBrawlTitleCard(view: Surface, ctx: DrawCtx): void {
  const w = view.width;
  const h = view.height;
  if (w <= 0 || h <= 0) return;
  const inks = inksFor(view, ctx);
  const scale = scaleFor(w, h);
  const art = canvas(w, h * 2);
  const floorY = h * 2 - Math.max(3 * scale, Math.min(8 * scale, Math.floor(h * 0.28)));
  art.data.set(backdrop({ stage: 0, width: w, height: h * 2, scale, left: 0, floorY, mono: inks.mono }).data);
  const gap = Math.min(17 * scale, Math.max(6, (w >> 1) - 9 * scale));
  for (const [who, side] of [
    [0, -1],
    [1, 1],
  ] as const) {
    const img = sprite(who, 'idle', scale, inks.mono ? (side < 0 ? Variant.SOLID : Variant.OUTLINE) : Variant.COLOR);
    const x = (w >> 1) + side * gap;
    const flip = side > 0;
    const dx = flip ? x - (img.width - ORIGIN_X * scale) : x - ORIGIN_X * scale;
    for (let yy = 0; yy < img.height; yy++) {
      const ty = floorY - SPRITE_H * scale + yy;
      if (ty < 0 || ty >= art.height) continue;
      for (let xx = 0; xx < img.width; xx++) {
        const tx = dx + xx;
        const color = img.data[yy * img.width + (flip ? img.width - 1 - xx : xx)]!;
        if (tx >= 0 && tx < w && color !== 0xfe000000) art.data[ty * w + tx] = color;
      }
    }
  }
  let size = w >= 100 && h >= 24 ? 3 : w >= 44 && h >= 10 ? 2 : 1;
  while (size > 1 && wordWidth('BEAK BRAWL', size) > w - 2) size--;
  const coarse = !inks.mono && !view.caps.pixelModes.includes('half');
  const fits = wordWidth('BEAK BRAWL', size) <= w - 2;
  if (fits && !coarse) banner(art, 'BEAK BRAWL', w / 2, Math.max(1, Math.round(floorY * 0.16)), size, inks.mono ? ON : c(0xf4c531), inks.mono ? OFF : c(0x10121c));
  putPicture(view, art, 0, 0, inks);
  // Where the pixel font cannot be drawn, the name is text.
  if ((coarse || !fits) && w >= 12) centred(view, Math.min(h - 1, 1), ' BEAK BRAWL ', { fg: WORD_GOLD, bg: WORD_BACK, attrs: Attr.Bold });
}
