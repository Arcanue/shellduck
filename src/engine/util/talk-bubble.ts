/**
 * Draws the two who play: the opponent and what it says (`RenderCtx.talk`, `drawTalk`), and the
 * player's own duck across from it (`RenderCtx.me`, `drawOwnTalk`). Each is a small picture and a
 * speech bubble whose tail points at it. A game gives each a rect its layout keeps free, and that is
 * all: the picture stands still in its place whether something is said or not, so nothing jumps when
 * a bubble comes or goes, and nothing is drawn outside the rect.
 *
 * How much is drawn follows from the size of the rect alone (`talkLayout`): head and shoulders with
 * the bubble under it, the face with the bubble under or beside it, a bubble alone, one line of text,
 * nothing. Where there are no colours or no half blocks, the words are there without the picture.
 */

import type { BotLevel, Color, Rect, RenderCtx, Style, Surface, TalkView, ThemeTokens } from '../contracts/index.js';
import { Attr, TRANSPARENT } from '../contracts/index.js';
import { bigDuckPalette, duckPortrait } from './duck-art.js';
import { EMOTE_SIZE, drawEmote } from './emotes.js';
import { Pix, blend, isDarkTheme } from './pixkit.js';
import { QUICK_SAYS } from './quick-says.js';
import { PORTRAIT_SIZE, portrait, rivalColor, rivalPalette } from './rival-art.js';

/** Lines of text a bubble holds at most… */
export const TALK_LINES = 3;
/** …and where a line is short and there is room below: a joke without its second half is none. */
const NARROW_LINES = 5;
const NARROW_TEXT = 20;
/** Fewest columns of text worth a bubble (beside a board in a window of 80 columns there are not more). */
export const MIN_TEXT = 13;
/** The widest line: longer ones are harder to read than another line. */
const MAX_TEXT = 34;

/** Columns the longest thing a player can say takes on one line: a game that has a row for both gives the opponent the rest. */
export const OWN_WORDS = Math.max(...QUICK_SAYS.map((s) => s.text.length)) + 2;
/** Columns an own label needs where the name stands before the words, as in "You: Good luck!". */
export const OWN_LINE = OWN_WORDS + 'You: '.length + 1;

/** From this width on a low place has the face beside the bubble. */
const WIDE = 44;

const BUST = { width: PORTRAIT_SIZE.bust.width + 2, height: PORTRAIT_SIZE.bust.height / 2 };
const FACE = { width: PORTRAIT_SIZE.face.width + 2, height: PORTRAIT_SIZE.face.height / 2 };
/** The forms with the picture over the bubble, largest first. */
const TOWERS = [['bust', BUST], ['face', FACE]] as const;
/** Rows of a full bubble: its lines, and half a row above and below them. */
const BUBBLE_ROWS = TALK_LINES + 2;
/** Rows of a bubble with a picture in it. */
const EMOTE_ROWS = 5;

export type TalkForm =
  /** Head and shoulders, the bubble under it. */
  | 'bust'
  /** The face, the bubble under it. */
  | 'face'
  /** The face, the bubble beside it. */
  | 'side'
  /** The bubble alone. */
  | 'bubble'
  /** One line of text. */
  | 'line'
  | 'none';

export interface TalkLayout {
  readonly form: TalkForm;
  /** The picture's tile, in cells from the top left of the rect. */
  readonly face?: Rect;
  /** Where the bubble may be; a short line makes a smaller one. */
  readonly bubble?: Rect;
  /** Columns and lines of text there. */
  readonly text: number;
  readonly lines: number;
}

/** What fits a rect of `width` × `height` cells. `pixels` false: no picture can be drawn here. */
export function talkLayout(width: number, height: number, pixels = true): TalkLayout {
  const text = Math.min(MAX_TEXT, width - 2);
  /** Lines of a bubble with `rows` rows for it. */
  const linesIn = (rows: number): number => Math.max(1, Math.min(text < NARROW_TEXT ? NARROW_LINES : TALK_LINES, rows - 2));
  if (pixels) {
    // A wide and low place: side by side, not a tower in its corner.
    const wide = width >= WIDE && height < BUST.height + BUBBLE_ROWS;
    for (const [form, size] of wide ? [] : TOWERS) {
      if (width >= size.width && text >= MIN_TEXT && height >= size.height + BUBBLE_ROWS) {
        const lines = linesIn(height - size.height);
        return { form, face: { x: 0, y: 0, ...size }, bubble: { x: 0, y: size.height, width: text + 2, height: lines + 2 }, text, lines };
      }
    }
    const beside = width - FACE.width - 1;
    if (beside - 2 >= MIN_TEXT && height >= FACE.height) {
      const w = Math.min(MAX_TEXT + 2, beside);
      return { form: 'side', face: { x: 0, y: 0, ...FACE }, bubble: { x: FACE.width + 1, y: 0, width: w, height: BUBBLE_ROWS }, text: w - 2, lines: TALK_LINES };
    }
    if (text >= MIN_TEXT && height >= 3) {
      const lines = linesIn(height);
      return { form: 'bubble', bubble: { x: 0, y: 0, width: text + 2, height: lines + 2 }, text, lines };
    }
  }
  if (width >= MIN_TEXT && height >= 1) {
    const lines = Math.min(TALK_LINES, pixels ? 1 : height);
    // (One line stands on a strip with a column of air at each end.)
    return { form: 'line', text: Math.min(lines === 1 ? width - 2 : width, MAX_TEXT * 2), lines };
  }
  return { form: 'none', text: 0, lines: 0 };
}

/** Whether pictures can be drawn on this terminal at all. */
function hasPixels(view: Pick<Surface, 'caps'>): boolean {
  const { caps } = view;
  return caps.colorDepth !== 'mono' && caps.glyphTier >= 1 && caps.pixelModes.includes('half');
}

/** Rows the talk takes of a place `width` wide and at most `height` high: what a layout has to keep free. */
export function talkHeight(view: Pick<Surface, 'caps'>, width: number, height: number): number {
  const lay = talkLayout(width, height, hasPixels(view));
  if (lay.form === 'line') return lay.lines;
  return Math.max(0, lay.face === undefined ? 0 : lay.face.height, lay.bubble === undefined ? 0 : lay.bubble.y + lay.bubble.height);
}

/** Whether a place that large has a picture in it, and not words alone. */
export function talkPictured(view: Pick<Surface, 'caps'>, width: number, height: number): boolean {
  return talkLayout(width, height, hasPixels(view)).face !== undefined;
}

/**
 * A place for the talk beside a board that stands in the middle of the view: to its right, where the
 * opponent's name is, from the board's top down. Where the margin is too narrow for that, one line in
 * the middle of the row over `top` (the first row in use), if there is one.
 */
export function talkBeside(view: Pick<Surface, 'width' | 'caps'>, board: Rect, top: number): Rect | undefined {
  const free = view.width - board.x - board.width - 1;
  // Two columns from the board; one where the bubble needs the other.
  const gap = free - 2 >= MIN_TEXT + 2 ? 2 : 1;
  const x = board.x + board.width + gap;
  const width = Math.min(free - gap, MAX_TEXT + 2);
  const height = talkHeight(view, width, board.height);
  if (height > 0) return { x, y: board.y, width, height };
  return top >= 1 ? { x: 0, y: top - 1, width: view.width, height: 1 } : undefined;
}

/**
 * One column for both: the opponent's place at its top, the player's at its bottom, in the same form
 * so that neither looks like the main character. The player's is left out where only one fits.
 */
export function versusPlaces(view: Pick<Surface, 'caps'>, column: Rect | undefined): { readonly them?: Rect; readonly me?: Rect } {
  if (column === undefined || column.height < 1) return {};
  const { x, y, width } = column;
  const half = talkHeight(view, width, (column.height - 1) >> 1);
  if (half > 0) return { them: { x, y, width, height: half }, me: { x, y: y + column.height - half, width, height: half } };
  const height = talkHeight(view, width, column.height);
  return height > 0 ? { them: { x, y, width, height } } : {};
}

/** Two who sit across a board from each other: the opponent beside its top, the player beside its bottom. */
export interface AcrossPlaces {
  readonly them?: Rect;
  readonly me?: Rect;
}

/**
 * Places for two who face each other over a board in the middle of the view, each in the margin on the
 * side of their own name (seat 0 is on the left): the opponent from the board's top down, the player
 * from its bottom up, both in the same form. Where the margins are too narrow for that, one line each:
 * in the first row of `over` and of `under` that the view has.
 */
export function talkAcross(view: Pick<Surface, 'width' | 'height' | 'caps'>, board: Rect, seat: number, over: readonly number[], under: readonly number[]): AcrossPlaces {
  const right = view.width - board.x - board.width - 1;
  const free = Math.min(board.x, right);
  const gap = free - 2 >= MIN_TEXT + 2 ? 2 : 1;
  const width = Math.min(free - gap, MAX_TEXT + 2);
  // (A margin with room for one short line of it is no place to talk.)
  if (talkLayout(width, board.height, hasPixels(view)).lines > 1) {
    const height = talkHeight(view, width, board.height);
    const x = (of: number): number => (of === 0 ? board.x - gap - width : board.x + board.width + gap);
    return { them: { x: x(1 - seat), y: board.y, width, height }, me: { x: x(seat), y: board.y + board.height - height, width, height } };
  }
  const line = (rows: readonly number[]): Rect | undefined => {
    const y = rows.find((row) => row >= 0 && row < view.height);
    return y === undefined ? undefined : { x: 0, y, width: view.width, height: 1 };
  };
  const [them, me] = [line(over), line(under)];
  return { ...(them !== undefined ? { them } : {}), ...(me !== undefined ? { me } : {}) };
}

/** Draws both sides of the table into the places of `talkAcross`, looking at each other over the board. */
export function drawAcross(view: Surface, places: AcrossPlaces, seat: number, ctx: TalkCtx, centre = view.width >> 1): void {
  const towards = (of: number): DrawTalkOptions => (of === 0 ? { looks: 'right', align: 'right', centre } : { looks: 'left', align: 'left', centre });
  drawTalk(view, places.them, ctx, towards(1 - seat));
  drawOwnTalk(view, places.me, ctx, towards(seat));
}

export interface DrawTalkOptions {
  /** The opponent sits below what the rect belongs to: the picture is at the bottom, the bubble above it. */
  readonly below?: boolean;
  /** Which way the picture looks (default: right). Side by side, its words are on that side of it. */
  readonly looks?: 'left' | 'right';
  /** The edge of the rect the picture and its bubble stand at (default: left). */
  readonly align?: 'left' | 'right';
  /** Where there is room for one line only: the column of the view it is centred on, as far as the rect allows. */
  readonly centre?: number;
}

type TalkCtx = Pick<RenderCtx, 'talk' | 'me' | 'theme' | 'reducedMotion' | 'seats'>;

/** Draws the picture and the bubble of `ctx.talk` into `area` of `view`. Nothing without one. */
export function drawTalk(view: Surface, area: Rect | undefined, ctx: TalkCtx, options: DrawTalkOptions = {}): void {
  drawSide(view, area, ctx.talk, ctx, options);
}

/**
 * Draws the player's own duck and what they said into `area`: at the bottom of it unless told
 * otherwise. While nothing is said, the key that opens the quick chat stands beside the picture.
 */
export function drawOwnTalk(view: Surface, area: Rect | undefined, ctx: TalkCtx, options: DrawTalkOptions = {}): void {
  const { me } = ctx;
  if (me === undefined || area === undefined) return;
  const own = { below: true, ...options };
  const drawn = drawSide(view, area, me, ctx, own);
  if (me.text !== '' || me.key === undefined) {
    if (drawn !== undefined) me.placed?.(drawn);
    return;
  }
  const wide = chatChipWidth(view, me.key);
  // Beside the picture where there is room, else over (or under) it, else alone.
  let at: { x: number; y: number } | undefined;
  if (drawn === undefined) at = { x: options.centre === undefined ? area.x : Math.max(area.x, Math.min(area.x + area.width - wide, options.centre - (wide >> 1))), y: own.below ? area.y + area.height - 1 : area.y };
  else {
    const y = drawn.y + drawn.height - 1;
    const [left, right] = [drawn.x - 1 - wide, drawn.x + drawn.width + 1];
    // In front of the duck rather than behind it.
    const beside = (options.looks === 'left' ? [left, right] : [right, left]).find((x) => x >= area.x && x + wide <= area.x + area.width);
    if (beside !== undefined) at = { x: beside, y };
    else if (drawn.height < area.height) at = { x: options.align === 'right' ? drawn.x + drawn.width - wide : drawn.x, y: own.below ? drawn.y - 1 : y + 1 };
  }
  if (at !== undefined && wide <= area.width) drawChatChip(view, at.x, at.y, me.key, ctx.theme);
  const chip = at === undefined || wide > area.width ? undefined : { ...at, width: wide, height: 1 };
  const spot = drawn === undefined ? chip : chip === undefined ? drawn : unite(drawn, chip);
  if (spot !== undefined) me.placed?.(spot);
}

const CHAT = 'Chat';
const chatChipWidth = (view: Pick<Surface, 'measure'>, key: string): number => view.measure.width(key) + 3 + CHAT.length;

/** " / Chat": the key on its cap, and what it does; on a `plate` of its own where a game's picture is behind it. */
function drawChatChip(view: Surface, x: number, y: number, key: string, t: ThemeTokens, plate = false): void {
  const mono = view.caps.colorDepth === 'mono';
  const cap = ` ${key} `;
  view.text(x, y, cap, mono ? { attrs: Attr.Inverse } : { fg: t.chip.keyFg, bg: t.chip.keyBg });
  const words = plate ? ` ${CHAT} ` : CHAT;
  view.text(x + view.measure.width(cap) + (plate ? 0 : 1), y, words, mono ? {} : { fg: plate ? t.text.secondary : t.text.muted, ...(plate ? { bg: t.surface.raised } : {}) });
}

function unite(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/** One side of the table. Returns where its picture is, in cells of the view; undefined without one. */
function drawSide(view: Surface, area: Rect | undefined, talk: TalkView | undefined, ctx: TalkCtx, options: DrawTalkOptions): Rect | undefined {
  if (talk === undefined || area === undefined || area.width < 1 || area.height < 1) return undefined;
  const { caps } = view;
  const mono = caps.colorDepth === 'mono';
  const lay = talkLayout(area.width, area.height, hasPixels(view));
  if (lay.form === 'none') return undefined;
  const below = options.below === true;
  const t = ctx.theme;
  const said = plainText(talk.text, caps.glyphTier);
  const lines = said === '' ? [] : fitTalk(view, said, lay.text, lay.lines);

  if (lay.form === 'line') {
    if (lines.length === 0) return undefined;
    const y = area.y + (below ? area.height - lines.length : 0);
    // One line on a strip of the bubble's paper, so that it reads as something said; several stand plain.
    const strip = lay.lines === 1 && !mono;
    const w = Math.max(...lines.map((l) => view.measure.width(l))) + (strip ? 2 : 0);
    const at = options.centre === undefined || lay.lines > 1 ? (options.align === 'right' ? area.x + area.width - w : area.x) : Math.max(area.x, Math.min(area.x + area.width - w, options.centre - (w >> 1)));
    if (strip) {
      const paper = paperOf(t, talk.thinking);
      view.fill({ x: at, y, width: w, height: 1 }, { bg: paper.bg });
      typeOut(view, at + 1, y, lines, talk, said, { fg: paper.fg, bg: paper.bg });
      return undefined;
    }
    typeOut(view, at, y, lines, talk, said, mono ? { attrs: talk.thinking ? Attr.Dim : Attr.Bold } : { fg: talk.thinking ? t.text.muted : t.text.primary });
    return undefined;
  }

  const art = new Pix(area.width, area.height * 2);
  const bubble = lay.bubble!;
  const face = lay.face;
  const faceY = face === undefined ? 0 : below ? area.height - face.height : 0;
  const flip = options.looks === 'left';
  const side = lay.form === 'side';
  const atRight = options.align === 'right';
  // Side by side the two are one group, with the picture at the end it looks away from.
  const group = side ? bubble.x + bubble.width : (face?.width ?? 0);
  const faceX = (atRight ? area.width - group : 0) + (side && flip ? group - face!.width : 0);
  if (face !== undefined) drawPortrait(art, faceX, faceY * 2, lay.form === 'bust' ? 'bust' : 'face', talk, ctx.reducedMotion, t, ctx.seats?.[talk.seat]?.level, talk === ctx.me, flip);
  const picture = face === undefined ? undefined : { x: area.x + faceX, y: area.y + faceY, width: face.width, height: face.height };
  /** Where a bubble `w` wide begins. */
  const bubbleX = (w: number): number => (!side ? (atRight ? area.width - w : 0) : flip ? faceX - 1 - w : faceX + bubble.x);
  if (lines.length === 0) {
    art.put(view, area.x, area.y);
    return picture;
  }

  const paper = paperOf(t, talk.thinking);
  if (talk.emote !== undefined && bubble.height >= EMOTE_ROWS && bubble.width >= EMOTE_SIZE.width + 4) {
    // The picture takes the whole height of the bubble.
    const top = side ? faceY : below ? area.height - (face?.height ?? 0) - EMOTE_ROWS : (face?.height ?? 0);
    const w = EMOTE_SIZE.width + 4;
    const x = bubbleX(w);
    art.roundRect(x, top * 2, w, EMOTE_ROWS * 2, 2, paper.bg);
    if (face !== undefined) drawTail(art, lay.form, x, top + 1, TALK_LINES, faceY, below, false, w, paper.bg, faceX, flip);
    drawEmote(art, talk.emote, x + 2, top * 2 + 1, t, paper.fg);
    art.put(view, area.x, area.y);
    return picture;
  }
  const w = Math.max(...lines.map((l) => view.measure.width(l))) + 2;
  const x = bubbleX(w);
  // Beside the face the words stand in the middle of its height; under or over it they are close to it.
  const row = side ? faceY + 1 + ((TALK_LINES - lines.length) >> 1) : below ? area.height - (face?.height ?? 0) - 1 - lines.length : (face?.height ?? 0) + 1;
  art.roundRect(x, row * 2 - 1, w, lines.length * 2 + 2, 2, paper.bg);
  if (face !== undefined) drawTail(art, lay.form, x, row, lines.length, faceY, below, talk.thinking, w, paper.bg, faceX, flip);
  art.put(view, area.x, area.y);
  typeOut(view, area.x + x + 1, area.y + row, lines, talk, said, { fg: paper.fg, bg: paper.bg });
  return picture;
}

/** Cells of the picture alone (`drawTalkFace`). */
export const TALK_FACE = Object.freeze({ ...FACE });

/**
 * The opponent's face alone with its top left at (`x`, `y`), for a place with no room for a bubble: the
 * words go on a line or a label of their own. An emote takes the face's place. Nothing where there are
 * no pictures. Returns where it is.
 */
export function drawTalkFace(view: Surface, x: number, y: number, ctx: TalkCtx, looks: 'left' | 'right' = 'right'): Rect | undefined {
  return drawFace(view, x, y, ctx.talk, ctx, looks);
}

/** The same for the player's own duck: a click on it opens the quick chat. */
export function drawOwnTalkFace(view: Surface, x: number, y: number, ctx: TalkCtx, looks: 'left' | 'right' = 'right'): Rect | undefined {
  const drawn = drawFace(view, x, y, ctx.me, ctx, looks);
  if (drawn !== undefined) ctx.me?.placed?.(drawn);
  return drawn;
}

function drawFace(view: Surface, x: number, y: number, talk: TalkView | undefined, ctx: TalkCtx, looks: 'left' | 'right'): Rect | undefined {
  if (talk === undefined || !hasPixels(view)) return undefined;
  const art = new Pix(FACE.width, FACE.height * 2);
  const own = talk === ctx.me;
  if (talk.emote === undefined) drawPortrait(art, 0, 0, 'face', talk, ctx.reducedMotion, ctx.theme, ctx.seats?.[talk.seat]?.level, own, looks === 'left');
  else {
    const paper = paperOf(ctx.theme, false);
    art.roundRect(0, 0, art.width, art.height, 2, paper.bg);
    drawEmote(art, talk.emote, (art.width - EMOTE_SIZE.width) >> 1, (art.height - EMOTE_SIZE.height) >> 1, ctx.theme, paper.fg);
  }
  art.put(view, x, y);
  return { x, y, ...FACE };
}

export interface TalkLabelOptions {
  /** The side of the rect the speaker's own plate is on: the label sits there, with a tail to it (over it: where a row is spare). */
  readonly toward?: 'left' | 'right' | 'up';
  /** Under a plate (`up`): the edge of the rect it stands at (default: left). */
  readonly align?: 'left' | 'right';
  /** Without a plate beside it: the column it is centred on, with the opponent's name before the words. */
  readonly centre?: number;
  /** Where the player's face is drawn (`drawOwnTalkFace`), when it is not in the plate: a click there counts too. */
  readonly picture?: Rect | undefined;
  /** Which way the quick chat opens from here first (default: up). */
  readonly opens?: 'up' | 'down';
}

/**
 * The words alone on a flat label, for games whose picture fills the view and leaves a few free rows
 * beside the plates. It says whole sentences or nothing: a label is no place for half of one.
 */
export function drawTalkLabel(view: Surface, area: Rect | undefined, ctx: Pick<RenderCtx, 'talk' | 'theme'>, options: TalkLabelOptions): void {
  drawLabel(view, area, ctx.talk, ctx, options);
}

/** The same for what the player said, beside their own plate; the quick chat's key while they say nothing. */
export function drawOwnTalkLabel(view: Surface, area: Rect | undefined, ctx: Pick<RenderCtx, 'me' | 'theme'>, options: TalkLabelOptions): void {
  const { me } = ctx;
  // Where the longest phrase does not fit, there is no quick chat: words nobody sees are not said.
  if (me === undefined || area === undefined || area.height < 1 || area.width < (options.toward === undefined ? OWN_LINE : OWN_WORDS + 1)) return;
  // (On one's own screen one is "You", whatever the friend's screen says.)
  if (me.text !== '' || me.key === undefined) return drawLabel(view, area, { ...me, name: 'You' }, ctx, options);
  const width = chatChipWidth(view, me.key) + 1;
  const atRight = options.toward === 'right' || (options.toward === 'up' && options.align === 'right');
  const x = options.toward === 'left' || (options.toward === 'up' && !atRight) ? area.x : atRight ? area.x + area.width - width : Math.max(area.x, Math.min(area.x + area.width - width, (options.centre ?? 0) - (width >> 1)));
  const y = labelY(area, options.toward);
  drawChatChip(view, x, y, me.key, ctx.theme, true);
  const chip = { x, y, width, height: 1 };
  me.placed?.(options.picture === undefined ? chip : unite(options.picture, chip), options.opens);
}

/** The first row of a label: under a plate there is a row for the tail, where the place has one to spare. */
const labelY = (area: Rect, toward: TalkLabelOptions['toward']): number => area.y + (toward === 'up' && area.height > 1 ? 1 : 0);

function drawLabel(view: Surface, area: Rect | undefined, talk: TalkView | undefined, ctx: Pick<RenderCtx, 'theme'>, options: TalkLabelOptions): void {
  if (talk === undefined || talk.text === '' || area === undefined || area.height < 1) return;
  const { toward } = options;
  const top = labelY(area, toward);
  const name = toward === undefined ? `${talk.name}: ` : '';
  const text = plainText(talk.text, view.caps.glyphTier);
  let said = name + text;
  // A column of air at each end, and one for the tail.
  const width = Math.min(MAX_TEXT, area.width - 3);
  const rows = Math.min(TALK_LINES, area.y + area.height - top);
  if (width < MIN_TEXT) return;
  const fit = (words: string): readonly string[] | undefined => wholeTalk(view, words, rows === 1 ? area.width - 3 : width, rows);
  let lines = fit(said);
  // The dots at the end are the first to go ("Let me think..." is longer than with one sign for them).
  if (lines === undefined) lines = fit((said = said.replace(/\.+$/, '')));
  if (lines === undefined) return;
  const w = Math.max(...lines.map((l) => view.measure.width(l))) + 2;
  const right = area.x + area.width - w;
  const x = toward === 'left' ? area.x + 1 : toward === 'up' ? (options.align === 'right' ? right : area.x) : toward === 'right' ? right - 1 : Math.max(area.x, Math.min(right, (options.centre ?? 0) - (w >> 1)));
  // Beside a plate the words begin where its name does; alone they stand in the middle.
  const y = toward !== undefined ? top : area.y + ((area.height - lines.length) >> 1);
  const mono = view.caps.colorDepth === 'mono';
  const paper = paperOf(ctx.theme, talk.thinking);
  const style: Style = mono ? { attrs: talk.thinking ? 0 : Attr.Inverse } : { fg: paper.fg, bg: paper.bg };
  view.fill({ x, y, width: w, height: lines.length }, style, ' ');
  if (toward === 'up') {
    if (top > area.y && hasPixels(view)) view.fillPixels({ x: options.align === 'right' ? x + w - 4 : x + 2, y: y * 2 - 1, width: 2, height: 1 }, paper.bg);
  } else if (toward !== undefined && hasPixels(view)) view.fillPixels({ x: toward === 'left' ? x - 1 : x + w, y: area.y * 2, width: 1, height: 1 }, paper.bg);
  // The name is there from the start; only the words are typed.
  const out = talk.shown >= talk.text.length ? talk.text.length : talk.shown;
  typeOut(view, x + 1, y, lines, { ...talk, text: said, shown: name.length + out }, said, style);
}

/** The bubble's colours: paper with ink on it, greyer while it only thinks aloud. */
function paperOf(t: ThemeTokens, thinking: boolean): { readonly bg: number; readonly fg: number } {
  return thinking ? { bg: blend(t.surface.base, t.text.primary, 0.18), fg: t.text.primary } : { bg: t.chip.keyBg, fg: t.chip.keyFg };
}

/** What the one who shows an emote does with it. */
const EMOTE_ACTS: Readonly<Record<NonNullable<TalkView['emote']>, { readonly shut?: boolean; readonly open?: boolean; readonly flaps?: boolean; readonly hops?: boolean }>> = {
  heart: { hops: true },
  laugh: { shut: true, flaps: true, hops: true },
  wow: { open: true },
  cry: { shut: true },
  angry: { flaps: true },
  sleep: { shut: true },
};

/** The tile with the picture. It blinks now and then, looks up while it thinks and hops when it won. */
function drawPortrait(art: Pix, x: number, y: number, size: 'face' | 'bust', talk: TalkView, still: boolean, t: ThemeTokens, level: BotLevel | undefined, own: boolean, flip: boolean): void {
  const { width, height } = PORTRAIT_SIZE[size];
  const age = still ? Number.POSITIVE_INFINITY : talk.ageMs;
  const typing = !still && talk.shown < talk.text.length;
  const thinking = talk.thinking && talk.text !== '';
  // One blink shortly after it began, and while it thinks (frames are drawn then anyway) one every few seconds.
  const beat = thinking ? age % 2600 : age;
  const blink = beat > 1180 && beat < 1320;
  const acts = talk.emote === undefined ? undefined : EMOTE_ACTS[talk.emote];
  const flap = typing || (acts?.flaps === true && age < 1100);
  const pose = { eyes: blink || acts?.shut === true || (talk.duck !== undefined && talk.mood === 'loss' && talk.text === '') ? 'shut' : thinking ? 'up' : 'ahead', open: acts?.open === true || (flap && !thinking && Math.floor(age / 110) % 2 === 0) } as const;
  const s = talk.duck !== undefined ? duckPortrait(talk.duck, size, pose) : portrait(talk.who, size, pose);
  const hop = (talk.mood === 'win' || acts?.hops === true) && age < 1100 ? Math.round(Math.abs(Math.sin((age / 1100) * Math.PI * 2)) * 2) : 0;
  // Two ducks of one breed are told apart by what is behind them: the player's is the pond.
  const behind = talk.duck === undefined ? rivalColor(t, talk.who) : own ? t.brand.pondTeal : t.brand.beak;
  const pal: Record<string, Color> = { ...(talk.duck !== undefined ? bigDuckPalette(t, talk.duck) : rivalPalette(t, talk.who)) };
  // The bot's lamp tells how strong it plays, as on the hub's Rivals page.
  if (talk.duck === undefined && talk.who === 'local' && level !== undefined) pal['a'] = { easy: t.status.success, normal: t.brand.duckYellow, hard: t.status.danger }[level];
  art.roundRect(x, y, width + 2, height, 2, blend(t.surface.base, behind, isDarkTheme(t) ? 0.2 : 0.16));
  for (let sy = 0; sy < s.length; sy++) {
    const py = y + sy - hop;
    // What is under the tile's edge stays under it; the hat may leave it.
    if (py < 0 || py >= y + height) continue;
    const r = s[sy]!;
    for (let sx = 0; sx < r.length; sx++) {
      const colour = pal[r[sx]!];
      if (colour !== undefined && colour !== TRANSPARENT) art.set(x + 1 + (flip ? r.length - 1 - sx : sx), py, colour);
    }
  }
}

/** The tail, from the bubble to the bill of the picture at `faceX`; two bubbles of thought instead while it thinks. */
function drawTail(art: Pix, form: TalkForm, x: number, row: number, lines: number, faceY: number, below: boolean, thinking: boolean, w: number, color: number, faceX: number, flip: boolean): void {
  /** A rect whose near end is `from` pixels from column `at`, in the direction the picture looks. */
  const to = flip ? -1 : 1;
  const rect = (at: number, from: number, y: number, width: number, height: number): void => art.rect(flip ? at - from - width + 1 : at + from, y, width, height, color);
  if (form === 'side') {
    const y = faceY * 2 + 5;
    const at = flip ? x + w - 1 : x;
    rect(at, -1, y, 1, thinking ? 1 : 2);
    if (!thinking) rect(at, -2, y, 1, 1);
    return;
  }
  const bill = form === 'bust' ? 20 : 10;
  const near = flip ? faceX + (form === 'bust' ? BUST : FACE).width - 1 - bill : faceX + bill;
  // On the bubble, clear of its corners.
  const at = flip ? Math.min(x + w - 2, Math.max(x + 3, near)) : Math.max(x + 1, Math.min(x + w - 4, near));
  const edge = below ? row * 2 + lines * 2 + 1 : row * 2 - 2;
  const out = below ? 1 : -1;
  if (thinking) {
    rect(at, 0, edge, 2, 1);
    art.set(at + 2 * to, edge + 2 * out, color);
    return;
  }
  rect(at, 0, edge, 3, 1);
  if (below) {
    // From above only its tip is on the picture, in front of the bill: a duck may wear a hat.
    art.set(at + 2 * to, edge + out, color);
    return;
  }
  rect(at, 1, edge + out, 2, 1);
  art.set(at + 2 * to, edge + 2 * out, color);
}

/** Terminals without the finer signs get the plain ones. */
function plainText(text: string, tier: number): string {
  return tier >= 1 ? text : text.replaceAll('…', '...').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-');
}

/** `text` in at most `lines` lines of `width` columns, broken between words; what is left over is cut with an ellipsis. */
export function wrapTalk(view: Pick<Surface, 'measure'>, text: string, width: number, lines: number): readonly string[] {
  const fits = (s: string): boolean => view.measure.width(s) <= width;
  const out: string[] = [];
  let line = '';
  const words = text.split(' ').filter((w) => w !== '');
  for (let i = 0; i < words.length; i++) {
    const next = line === '' ? words[i]! : `${line} ${words[i]!}`;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (out.length === lines - 1 || line === '') {
      const rest = [...(line === '' ? next : `${line} ${words[i]!}`)];
      while (rest.length > 1 && !fits(`${rest.join('').trimEnd()}…`)) rest.pop();
      out.push(`${rest.join('').trimEnd()}…`);
      return out;
    }
    out.push(line);
    line = '';
    i--;
  }
  if (line !== '') out.push(line);
  return out;
}

/** `text` wrapped, or as many whole sentences of it, from the first on, as fit; undefined when not even one does. */
function wholeTalk(view: Pick<Surface, 'measure'>, text: string, width: number, lines: number): readonly string[] | undefined {
  const sentences = text.split(/(?<=[.!?\u2026])\s+/u);
  for (let n = sentences.length; n > 0; n--) {
    const part = sentences.slice(0, n).join(' ');
    const out = wrapTalk(view, part, width, lines);
    if (out.join(' ') === part) return out;
  }
  return undefined;
}

/** What a place says of `text`: all of it, or the sentences that fit, or else the start of the first one. */
export function fitTalk(view: Pick<Surface, 'measure'>, text: string, width: number, lines: number): readonly string[] {
  return wholeTalk(view, text, width, lines) ?? wrapTalk(view, text, width, lines);
}

/** The lines as far as they are out. The bubble has its full size from the start. */
function typeOut(view: Surface, x: number, y: number, lines: readonly string[], talk: TalkView, said: string, style: Style): void {
  let left = talk.shown >= talk.text.length ? Number.POSITIVE_INFINITY : Math.round((talk.shown / talk.text.length) * said.length);
  lines.forEach((l, i) => {
    if (left <= 0) return;
    view.text(x, y + i, [...l].slice(0, left).join(''), style);
    left -= l.length + 1;
  });
}
