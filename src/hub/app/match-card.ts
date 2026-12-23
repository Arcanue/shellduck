/**
 * What stands over a match with a friend on the game's own screen: the card that says who holds it,
 * the one that says how it ended, and the seconds that are left when time runs short. Drawn into the
 * game's view after the game, like the pause menu and in its look.
 */

import type { Color, DrawCtx, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, pickGlyph, rect } from '../../engine/contracts/index.js';
import { truncateText } from '../../engine/render/index.js';
import { quickChatRows } from '../../engine/app/index.js';
import { drawOwnTalkLabel, drawTalkLabel } from '../../engine/util/index.js';
import { dimCells, picturesWork } from '../../tui/index.js';
import { clamp01, drawTitle, fitTitle, noise, PixelPainter } from '../../tui/pixel/index.js';
import type { LanMatchCard } from '../contracts/index.js';
import { clockText } from './friends.js';
import { drawPill, drawPlate, POP_MS, popInset } from './ui/card.js';

/** How long the paper of a win falls. */
const PAPER_MS = 2600;
/** What the button of the end card says. */
const TO_TABLE = 'Back to the table';
/** How long an end card takes no key and no click: one that was meant for the game must not close it unread. */
export const CARD_CLOSES_MS = 600;

/** Whether an end card that has been up for `age` ms goes away with a key or a click. Its button is there from then on. */
export const cardCloses = (card: LanMatchCard, age: number): boolean => card.kind === 'end' && age >= CARD_CLOSES_MS;

/** Whether a card that has been up for `age` ms still moves. */
export const cardMoves = (card: LanMatchCard, age: number, reducedMotion: boolean): boolean => !reducedMotion && age < (card.outcome === 'win' ? PAPER_MS : POP_MS);

/**
 * Where a card stands, and what it says how large. `talks`: the two have their words under it, and it
 * stands as much higher as the quick chat needs to open below them and not over the card.
 */
function layoutOf(view: Surface, ctx: Pick<DrawCtx, 'theme'>, card: LanMatchCard, talks: boolean) {
  const { width: w, height: h } = view;
  const width = (text: string): number => view.measure.width(text);
  const pictures = picturesWork(view.caps.glyphTier, ctx.theme);
  const end = card.kind === 'end';
  const line = end ? (card.line ?? '') : [card.line, card.leftMs !== undefined ? clockText(card.leftMs) : undefined].filter((x) => x !== undefined).join(' ');
  const fit = pictures && h >= 14 ? fitTitle(card.title, w - 14, 16, { maxScale: w >= 100 && h >= 34 && end ? 2 : 1 }) : undefined;
  const titleRows = fit === undefined ? 1 : Math.ceil(fit.height / 2);
  // Padding, title, line, button, with air between them where there is room.
  const air = h >= 18 ? 1 : 0;
  const boxH = Math.min(h, 2 + 2 * air + titleRows + (line === '' ? 0 : 1 + air) + (end ? 1 + 2 * air : 0));
  const boxW = Math.min(w - 1, Math.max(30, (fit?.width ?? width(card.title)) + 12, width(line) + 10));
  const x = Math.floor((w - boxW) / 2);
  const middle = Math.floor((h - boxH) / 2);
  const lifted = Math.min(middle, h - boxH - 2 - quickChatRows(view));
  const y = talks && lifted >= 0 ? lifted : middle;
  return { pictures, end, line, fit, titleRows, air, boxW, boxH, x, y };
}

/** Columns each of two who talk under a card needs. */
const MIN_SIDE = 26;

/**
 * Both players' words under the card, the friend's at the left: what they said last, and the quick
 * chat's key while this player says nothing. The game's own picture is dim there and the card may
 * stand over its bubbles, and "Good game!" is said just then. Returns whether there is room for it
 * (asked with `draw` false before the game is drawn, which then says nothing itself).
 */
export function talkUnderCard(view: Surface, ctx: Pick<RenderCtx, 'theme' | 'talk' | 'me'>, card: LanMatchCard, draw = true): boolean {
  const { x, y, boxW, boxH } = layoutOf(view, ctx, card, true);
  const row = y + boxH + 1;
  const half = view.width >> 1;
  if (ctx.me === undefined || row >= view.height || half < MIN_SIDE) return false;
  if (!draw) return true;
  // Also while words stand there, which say nothing of the place: one can say more, and the chat opens here.
  if (ctx.me.text !== '') ctx.me.placed?.(rect(x + (boxW >> 1), row, boxW - (boxW >> 1), 1), 'down');
  drawTalkLabel(view, rect(0, row, half - 1, 1), ctx, { centre: x + (boxW >> 2) });
  drawOwnTalkLabel(view, rect(half + 1, row, view.width - half - 1, 1), ctx, { centre: x + boxW - (boxW >> 2), opens: 'down' });
  return true;
}

/** Draws `card`, up for `age` ms. `talks`: with room for `talkUnderCard`, which is drawn after it. */
export function drawMatchCard(view: Surface, ctx: DrawCtx, card: LanMatchCard, age: number, painter: PixelPainter, talks = false): void {
  const t = ctx.theme;
  const { width: w, height: h } = view;
  const tier = view.caps.glyphTier;
  const width = (text: string): number => view.measure.width(text);
  const { pictures, end, line, fit, titleRows, air, boxW, boxH, x, y } = layoutOf(view, ctx, card, talks);
  dimCells(view, 0, 0, w, h, pictures ? t.surface.scrim : undefined);
  // Its place is kept from the start, so the card does not change its size.
  const button = cardCloses(card, age);
  const edge: Color = card.outcome === 'win' ? t.status.success : card.outcome === 'loss' ? t.text.muted : end ? t.accent.primary : t.status.warning;
  const pop = ctx.reducedMotion ? 1 : clamp01(age / POP_MS);
  const face = pictures ? t.surface.raised : t.surface.overlay;
  let row = y + 1 + air;
  const titleRow = row;
  row += titleRows + (line === '' ? 0 : air);
  const lineRow = row;
  row += (line === '' ? 0 : 1) + 2 * air;
  const buttonRow = row;
  const buttonW = Math.min(boxW - 6, width(TO_TABLE) + 8);
  const buttonX = x + Math.floor((boxW - buttonW) / 2);

  if (pictures) {
    if (card.outcome === 'win' && !ctx.reducedMotion && age < PAPER_MS) paper(view, painter, [t.accent.primary, t.status.success, t.status.info, t.status.warning], age);
    // Only what the plate covers so far: a whole box behind a plate that is still growing shows around it.
    const inset = popInset(pop);
    const [dx, dy] = [1 + inset, 1 + Math.ceil(inset / 2)];
    view.fill(rect(x + dx, y + dy, Math.max(0, boxW - 2 * dx), Math.max(0, boxH - 2 * dy)), { bg: face });
    painter.load(view, x, y, Math.min(boxW + 1, w - x), Math.min(boxH + 1, h - y));
    drawPlate(painter, t, inset, inset, boxW - 2 * inset, 2 * boxH - 2 * inset, edge, face);
    if (fit !== undefined && inset <= 1) drawTitle(painter, fit, 0, 2 * (titleRow - y), boxW, 'center', { fill: [edge], shadow: t.surface.scrim });
    if (button) drawPill(painter, t, buttonX - x, 2 * (buttonRow - y) - air, buttonW, 2 + 2 * air, t.accent.primary);
    painter.flush(view, x, y, { x0: 0, y0: 0, x1: w, y1: h });
  } else {
    view.box(rect(x, y, boxW, boxH), { border: 'rounded', style: { fg: edge, bg: face }, fill: { fg: t.text.primary, bg: face } });
    if (button) view.fill(rect(buttonX, buttonRow, buttonW, 1), { fg: t.focus.selectionFg, bg: t.focus.selectionBg });
  }
  const write = (at: number, text: string, fg: Color, bold: boolean): void => {
    const shown = truncateText(view.measure, text, boxW - 4, pickGlyph({ g0: '~', g1: '…' }, tier));
    const tx = x + Math.floor((boxW - width(shown)) / 2);
    const style: Style = { fg, bg: pictures ? view.pixelAt(tx, 2 * at) : (view.cellAt(tx, at)?.bg ?? face), attrs: bold ? Attr.Bold : 0 };
    view.text(tx, at, shown, style, boxW - 4);
  };
  if (fit === undefined) write(titleRow, card.title, edge, true);
  if (line !== '') write(lineRow, line, t.text.primary, false);
  if (button) write(buttonRow, TO_TABLE, pictures ? t.text.onAccent : t.focus.selectionFg, true);
}

/** Paper falling over the picture. */
function paper(view: Surface, painter: PixelPainter, colors: readonly Color[], age: number): void {
  const { width: w, height: h } = view;
  painter.load(view, 0, 0, w, h);
  const n = Math.round(w / 2);
  for (let i = 0; i < n; i++) {
    const r = (k: number): number => noise(i * 7 + k);
    const start = r(1) * 700;
    const fall = clamp01((age - start) / (PAPER_MS - 700));
    if (fall <= 0 || fall >= 1) continue;
    const px = Math.round(r(2) * w + Math.sin(age / 260 + i) * 2);
    painter.rect(px, Math.round(fall * 2 * h), i % 3 === 0 ? 2 : 1, 1 + (i % 2), colors[i % colors.length]!, 1 - fall * 0.5);
  }
  painter.flush(view, 0, 0, { x0: 0, y0: 0, x1: w, y1: h });
}

/** The seconds left, at the top of the picture where the game wrote nothing: bright while they are this player's. */
export function drawTimeLeft(view: Surface, ctx: DrawCtx, seconds: number, mine: boolean): void {
  const t = ctx.theme;
  const text = `  ${clockText(seconds * 1000)}  `;
  const width = view.measure.width(text);
  const style: Style = mine ? { fg: t.text.onAccent, bg: t.status.warning, attrs: Attr.Bold } : { fg: t.text.secondary, bg: t.surface.raised, attrs: 0 };
  const free = (x: number): boolean => {
    for (let i = 0; i < width; i++) if (!/^[\s▀▄█]*$/.test(view.cellAt(x + i, 0)?.glyph ?? '')) return false;
    return true;
  };
  const middle = Math.max(0, Math.floor((view.width - width) / 2));
  view.text([middle, view.width - width, 0].find(free) ?? middle, 0, text, style, width);
}
