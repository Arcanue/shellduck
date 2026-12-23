/**
 * The screens around the fight, drawn as places: the mode menu, the select screen, the result, and
 * the Arcade's screens borrow the same parts. Each is one stage across the whole view with two ducks
 * on it, and as few words over it as it takes. Everything clickable comes from layout.ts.
 *
 * Without colour or without half blocks the small letters are text cells (`Board.say`), so every
 * word can be read on every terminal.
 */

import type { Color, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, rect } from '../../engine/contracts/index.js';
import type { PoseId } from './data.js';
import { FIGHTERS } from './fighters.js';
import { Hot, RESULT_ITEMS, STATS_W, menuLayout, resultLayout, selectLayout, tileNames, type Spot } from './layout.js';
import { MODES } from './modes.js';
import { Row, chosenTile, modeOf, resultLocked, type BrawlState } from './module-state.js';
import { stampFlat } from './paint.js';
import { FONT_5, FONT_7, Pix, c, easeOut, easeOutBack, motionOf, textWidth, type Face, type Motion } from '../../engine/util/pixkit.js';
import { OFF, ON, ORIGIN_X, SPRITE_H, Variant, sprite } from './sprites.js';
import { backdrop, liven } from './stage-art.js';
import { WORD_BACK, WORD_INK, chip, clear, putPicture, type BrawlRenderCtx, type Inks } from './surface-render.js';

export const GOLD = c(0xffd75e);
export const AMBER = c(0xf2a33a);
const DARK = c(0x10121c);
export const TILE = c(0x1a2036);
const TILE_LIT = c(0x2d3a66);
export const PALE = c(0xc3cbe6);

/** Where the pixel font would be mush (a pixel is a whole cell) or lit cells only: small words are text. */
const asText = (view: Surface, inks: Inks): boolean => inks.mono || !view.caps.pixelModes.includes('half');

interface Sign {
  readonly text: string;
  /** Pixels; `y` is the top. */
  readonly x: number;
  readonly y: number;
  readonly align: 'left' | 'center' | 'right';
  readonly color: Color;
}

let sheet: Pix | undefined;

/** The picture of a screen: a stage across the view, what stands on it, and the words over it. */
export class Board {
  readonly art: Pix;
  readonly view: Surface;
  readonly inks: Inks;
  /** Pixel row of the floor. */
  readonly floorY: number;
  readonly #text: Sign[] = [];
  readonly #words: boolean;

  /** `tick`: a slow count for what moves on the stage. */
  constructor(view: Surface, inks: Inks, floorY: number, stage: number, scale: number, tick: number) {
    this.view = view;
    this.inks = inks;
    this.floorY = floorY;
    const width = view.width;
    const height = view.height * 2;
    sheet ??= new Pix(1, 1);
    this.art = sheet.resize(width, height);
    this.#words = asText(view, inks);
    // The stage is drawn smaller than the ducks where its sky would not fit above them.
    const b = { stage, width, height, scale: floorY >= 78 ? Math.min(2, scale) : 1, left: 0, floorY, mono: inks.mono };
    this.art.data.set(backdrop(b).data);
    liven(this.art, b, tick);
  }

  /** A fighter with its feet at pixel (`x`, `y`). `dark`: only its shape. */
  stand(who: number, pose: PoseId, x: number, y: number, scale: number, facing: number, o: { readonly second?: boolean; readonly alt?: boolean; readonly dark?: boolean } = {}): void {
    const mono = this.inks.mono;
    const img = sprite(who, pose, scale, mono ? (o.second === true ? Variant.OUTLINE : Variant.SOLID) : o.alt === true ? Variant.ALT : Variant.COLOR);
    const flip = facing < 0;
    const dx = Math.round(x) - (flip ? img.width - ORIGIN_X * scale : ORIGIN_X * scale);
    const dy = Math.round(y) - SPRITE_H * scale;
    if (o.dark === true && !mono) stampFlat(this.art, img, dx, dy, flip, c(0x0b0e1a));
    else this.art.stamp(img, dx, dy, { flip });
  }

  /** A word in pixel letters, or in text where those cannot be read. */
  say(text: string, x: number, y: number, o: { readonly font?: Face; readonly scale?: number; readonly color: Color; readonly low?: Color; readonly align?: 'left' | 'center' | 'right'; readonly dy?: (i: number) => number }): void {
    const align = o.align ?? 'center';
    if (this.#words) this.#text.push({ text, x, y, align, color: o.color });
    else this.art.letters(text, x, y, { shadow: DARK, ...o, align });
  }

  /** A big word: pixel letters on every terminal that has half blocks or block glyphs, else text. */
  headline(text: string, y: number, scale: number, color: Color, low: Color, dy?: (i: number) => number): void {
    const { inks, art } = this;
    if (scale <= 0 || (this.#words && !inks.mono)) {
      this.#text.push({ text, x: art.width / 2, y, align: 'center', color });
      return;
    }
    let k = scale;
    while (k > 1 && textWidth(text, FONT_7, k) + 2 * k > art.width) k--;
    const font = titleFace(text, art.width, k);
    if (inks.mono) {
      const w = textWidth(text, font, k);
      art.rect(art.width / 2 - w / 2 - 2, y - 2, w + 5, font.height * k + 4, OFF);
      art.letters(text, art.width / 2, y, { font, scale: k, color: ON, align: 'center' });
    } else art.letters(text, art.width / 2, y, { font, scale: k, color, low, shadow: DARK, align: 'center', ...(dy !== undefined ? { dy } : {}) });
  }

  /** Puts the picture on the view, then the words that are text. */
  show(): void {
    const { view, inks } = this;
    putPicture(view, this.art, 0, 0, inks);
    for (const s of this.#text) {
      const text = ` ${s.text} `;
      const x = Math.round(s.align === 'center' ? s.x - text.length / 2 : s.align === 'right' ? s.x - text.length : s.x);
      view.text(Math.max(0, Math.min(view.width - text.length, x)), Math.min(view.height - 1, s.y >> 1), text, inks.mono ? { fg: inks.text, bg: inks.bg, attrs: Attr.Bold } : { fg: s.color, bg: WORD_BACK, attrs: Attr.Bold });
    }
  }
}

/** Standing still is breathing, with a blink now and then. */
export function restPose(t: number, still: boolean, offset = 0): PoseId {
  if (still) return 'idle';
  const at = t + offset;
  return at % 3700 < 130 ? 'blink' : at % 1200 > 680 ? 'breathe' : 'idle';
}

/** Cheering: wings up, wings down. */
export function cheerPose(t: number, still: boolean): PoseId {
  return still || t % 760 < 430 ? 'win' : 'idle';
}

/** The tall letters where the words fit in them, the small ones in a narrow window. */
export function titleFace(text: string, width: number, scale = 1): Face {
  return textWidth(text, FONT_7, scale) + 2 <= width ? FONT_7 : FONT_5;
}

/** `text`, or as many of its clauses as fit in `room` cells: never half a word. */
export function brief(text: string, room: number): string {
  if (text.length <= room) return text;
  for (let i = Math.min(room, text.length) - 1; i > 0; i--) if (':;.'.includes(text[i]!) && text[i + 1] === ' ') return `${text.slice(0, i)}.`;
  return text;
}

/** One line of text on a dark plate, over a picture. */
export function plate(view: Surface, y: number, text: string, inks: Inks, color: Color = WORD_INK, bold = false): void {
  if (y < 0 || y >= view.height || text === '') return;
  const label = ` ${brief(text, view.width - 2)} `;
  const x = Math.max(0, (view.width - label.length) >> 1);
  view.text(x, y, label, inks.mono ? { fg: inks.text, bg: inks.bg, attrs: bold ? Attr.Bold : 0 } : { fg: color, bg: WORD_BACK, attrs: bold ? Attr.Bold : 0 }, view.width);
}

/** A button over a picture: gold when it is the one Enter presses. `key`: the key that does the same. */
export function button(view: Surface, spot: Spot, label: string, lit: boolean, hover: boolean, inks: Inks, key = ''): void {
  const style: Style = inks.mono
    ? { fg: inks.text, bg: inks.bg, attrs: lit ? Attr.Bold | Attr.Inverse : hover ? Attr.Bold : 0 }
    : lit
      ? { fg: DARK, bg: hover ? c(0xffe48a) : GOLD, attrs: Attr.Bold }
      : { fg: hover ? GOLD : WORD_INK, bg: WORD_BACK, attrs: hover ? Attr.Bold : 0 };
  view.fill(rect(spot.x, spot.y, spot.w, spot.h), style, ' ');
  const text = lit ? `>${label}` : ` ${label}`;
  const long = text.length + (key === '' ? 1 : key.length + 1);
  const x = spot.x + Math.max(0, (spot.w - long) >> 1);
  view.text(x, spot.y + (spot.h >> 1), text, style, spot.w);
  if (key !== '') view.text(x + text.length + 1, spot.y + (spot.h >> 1), key, { ...style, attrs: (style.attrs ?? 0) & ~Attr.Bold }, spot.w);
}

const tickOf = (ctx: BrawlRenderCtx): number => (ctx.reducedMotion ? 0 : Math.floor(ctx.timeMs / 270));

// ─── The mode menu ───────────────────────────────────────────────────────────────────────────────

export function drawMenu(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const lay = menuLayout(view.width, view.height);
  const w = view.width;
  const floorY = lay.floorRow * 2;
  const still = ctx.reducedMotion;
  const t = ctx.timeMs;
  if (view.width < 30 || view.height < 10) clear(view, inks);
  const board = new Board(view, inks, floorY, 0, Math.max(1, lay.ducks), tickOf(ctx));
  if (lay.ducks > 0) {
    // The two spar: a jab every few seconds, and a wing up in time.
    const beat = still ? 5000 : t % 5200;
    const side = (w - lay.panel.w) >> 1;
    const left: PoseId = beat < 160 ? 'jabWind' : beat < 420 ? 'jab' : restPose(t, still);
    const right: PoseId = beat > 90 && beat < 620 ? 'guard' : restPose(t, still, 900);
    const x = Math.round(side * 0.52);
    board.stand(0, left, x + (beat >= 160 && beat < 420 ? 2 * lay.ducks : 0), floorY, lay.ducks, 1);
    board.stand(1, right, w - x + (beat >= 200 && beat < 520 ? lay.ducks : 0), floorY, lay.ducks, -1, { second: true });
  }
  board.headline('BEAK BRAWL', lay.logoY, lay.logoScale, c(0xf4c531), AMBER);
  board.show();

  const hover = s.hover[ctx.player] ?? Hot.NONE;
  const panel: Style = inks.mono ? { fg: inks.text, bg: inks.bg } : { fg: WORD_INK, bg: WORD_BACK };
  view.fill(rect(lay.panel.x, lay.panel.y, lay.panel.w, lay.panel.h), panel, ' ');
  // Before the first step the terminal has not said what it can do: no refusal is shown on a guess.
  const refused = MODES.map((mode) => (s.frame === 0 ? undefined : mode.unavailable(s, ctx.player)));
  [...MODES.map((mode) => mode.title), 'Controls'].forEach((title, i) => {
    const spot = lay.items[i] ?? lay.controls;
    const lit = s.menuAt === i;
    const style: Style = inks.mono
      ? { fg: inks.text, bg: inks.bg, attrs: lit ? Attr.Bold | Attr.Inverse : 0 }
      : lit
        ? { fg: DARK, bg: GOLD, attrs: Attr.Bold }
        : { fg: hover === spot.id ? GOLD : refused[i] !== undefined ? PALE : WORD_INK, bg: WORD_BACK };
    view.fill(rect(spot.x, spot.y, spot.w, 1), style, ' ');
    view.text(spot.x + 1, spot.y, `${lit ? '>' : ' '} ${title}`, style, spot.w - 1);
    if (lit && title.length + 10 <= spot.w) view.text(spot.x + spot.w - 6, spot.y, 'Enter', { ...style, attrs: (style.attrs ?? 0) & ~Attr.Bold });
  });
  const mode = MODES[s.menuAt];
  plate(view, lay.blurbY, mode === undefined ? 'Every key, for this terminal.' : (refused[s.menuAt] ?? mode.blurb), inks, PALE);
}

// ─── The select screen ───────────────────────────────────────────────────────────────────────────

const STEP_TITLES: readonly string[] = Object.freeze(['YOUR FIGHTER', 'YOUR RIVAL', 'THE STAGE', 'THE LEVEL']);

/** A fighter standing in a tile. `dark`: only its shape. */
export function duckTile(art: Pix, who: number, spot: Spot, inks: Inks, dark = false, variant: number = Variant.COLOR): void {
  const img = sprite(who, 'idle', 1, inks.mono ? Variant.SOLID : variant);
  const x = spot.x + (spot.w >> 1) - ORIGIN_X;
  const y = (spot.y + spot.h - 1) * 2 - SPRITE_H;
  if (dark && !inks.mono) stampFlat(art, img, x, y, false, c(0x05070f));
  else art.stamp(img, x, y);
}

/** The strip of tiles under the floor: `paint` draws each picture, the chosen one is framed. */
export function strip(board: Pick<Board, 'art' | 'inks'>, tiles: readonly Spot[], at: number, m: Motion, key: string, paint: (i: number, tile: Spot, lit: boolean) => void): void {
  const { art, inks } = board;
  tiles.forEach((tile, i) => {
    art.rect(tile.x, tile.y * 2, tile.w, tile.h * 2, inks.mono ? OFF : i === at ? TILE_LIT : TILE);
    paint(i, tile, i === at);
  });
  const tile = tiles[at];
  if (tile === undefined) return;
  const x = Math.round(m.glide(key, tile.x, 140));
  art.frame(x - 1, tile.y * 2 - 1, tile.w + 2, tile.h * 2 + 2, inks.mono ? ON : GOLD);
  art.frame(x - 2, tile.y * 2 - 2, tile.w + 4, tile.h * 2 + 4, inks.mono ? OFF : AMBER);
}

/** The name row of a tile that is a picture. */
export function tileName(view: Surface, tile: Spot, name: string, lit: boolean, hover: boolean, inks: Inks): void {
  const style: Style = inks.mono
    ? { fg: inks.text, bg: inks.bg, attrs: lit ? Attr.Bold | Attr.Inverse : 0 }
    : lit
      ? { fg: DARK, bg: GOLD, attrs: Attr.Bold }
      : { fg: hover ? GOLD : WORD_INK, bg: TILE, attrs: hover ? Attr.Bold : 0 };
  const y = tile.y + tile.h - 1;
  view.fill(rect(tile.x, y, tile.w, 1), style, ' ');
  view.text(tile.x + Math.max(0, (tile.w - name.length) >> 1), y, name, style, tile.w);
}

/** The two keys that choose, at the ends of the tiles. */
export function arrows(view: Surface, tiles: readonly Spot[], inks: Inks): void {
  const first = tiles[0];
  const last = tiles[tiles.length - 1];
  if (first === undefined || last === undefined || first.x < 4) return;
  const style: Style = inks.mono ? { fg: inks.text, bg: inks.bg, attrs: Attr.Bold } : { fg: GOLD, bg: WORD_BACK, attrs: Attr.Bold };
  const y = first.y + (first.h >> 1);
  view.text(first.x - 4, y, inks.blocks ? ' ◄ ' : ' < ', style);
  view.text(last.x + last.w + 1, y, inks.blocks ? ' ► ' : ' > ', style);
}

/** What a tile of a step shows: a duck, a question mark, a stage, or how hot it gets. */
function paintTile(art: Pix, row: number, i: number, spot: Spot, inks: Inks, lit: boolean): void {
  const x = spot.x;
  const y = spot.y * 2;
  const h = (spot.h - 1) * 2;
  const mid = x + (spot.w >> 1);
  if (row === Row.FIGHTER || (row === Row.FOE && i > 0)) duckTile(art, row === Row.FIGHTER ? i : i - 1, spot, inks);
  else if (row === Row.FOE) {
    art.letters('?', mid, y + 3, { scale: 2, color: inks.mono ? ON : lit ? GOLD : PALE, align: 'center' });
  } else if (row === Row.STAGE) {
    if (inks.mono) {
      // The moon over the dock, or the mill's sails over the roof.
      art.rect(x + 3, y + 14, spot.w - 6, 1, ON);
      if (i === 1) {
        art.line(mid - 5, y + 2, mid + 5, y + 11, ON);
        art.line(mid + 5, y + 2, mid - 5, y + 11, ON);
      } else art.ellipse(mid, y + 7, 4, 4, ON);
      return;
    }
    const w = spot.w - 2;
    const sky = i === 1 ? [c(0x33264f), c(0x803f68), c(0xe08a63)] : [c(0x141a36), c(0x2f3a6e), c(0x54508a)];
    art.bands(y + 1, 9, sky, x + 1, w);
    if (i === 1) {
      art.ellipse(x + 8, y + 8, 3, 3, c(0xffd98a));
      art.rect(x + 1, y + 10, w, 4, c(0x2a2140));
      art.rect(mid + 3, y + 4, 5, 10, c(0x1f1830));
      art.line(mid + 1, y + 1, mid + 10, y + 8, c(0x43304f));
      art.line(mid + 10, y + 1, mid + 1, y + 8, c(0x43304f));
      art.rect(x + 1, y + 14, w, h - 14, c(0x8f3f2c));
      art.rect(x + 1, y + 14, w, 1, c(0xe07a5f));
    } else {
      art.ellipse(x + w - 6, y + 5, 2, 2, c(0xf3e6b3));
      art.rect(x + 1, y + 9, w, 5, c(0x1d3a5f));
      for (let k = 0; k < 3; k++) art.rect(x + w - 8 + k, y + 10 + k, 4 - k, 1, c(0x6f86a0));
      art.rect(x + 1, y + 14, w, h - 14, c(0x6f4d33));
      art.rect(x + 1, y + 14, w, 1, c(0xc89b6c));
    }
  } else {
    // One flame for Easy, two for Normal, three for Hard.
    for (let k = 0; k <= i; k++) {
      const fx = mid - i * 3 + k * 6;
      const top = y + 5 + (k === 1 && i === 2 ? -1 : 0);
      if (inks.mono) {
        art.ellipse(fx, top + 6, 2, 3, ON);
        continue;
      }
      art.ellipse(fx, top + 6, 2.4, 3.4, lit ? c(0xff7a3c) : c(0xb5532e));
      art.rect(fx, top, 1, 3, lit ? c(0xff7a3c) : c(0xb5532e));
      art.rect(fx + 1, top + 1, 1, 2, lit ? c(0xff7a3c) : c(0xb5532e));
      art.ellipse(fx, top + 7, 1, 1.6, lit ? GOLD : c(0xd99a3c));
    }
  }
}

/** Two fighters facing each other, as a screen shows them. `foe` -1: anybody. */
export interface FaceOff {
  readonly me: number;
  readonly foe: number;
  readonly alt: boolean;
  /** The rival is not chosen yet: a shape in the dark. */
  readonly dark: boolean;
  /** What changes when a fighter is swapped or a step is taken, for the hop. */
  readonly step: number;
}

/** Draws the two at their places on `board`, with their names in the corners of the sky. */
export function faceOff(board: Board, f: FaceOff, scale: number, m: Motion): void {
  const { art, floorY } = board;
  const w = art.width;
  const still = m.still;
  const t = m.now;
  // Far enough apart for the widest of them, and never over the edge.
  const x = Math.max(14 * scale, Math.min(Math.round(w * 0.27), (w >> 1) - 11 * scale));
  const hop = (key: string, value: number): { readonly in: number; readonly up: number; readonly fresh: boolean } => {
    const age = m.since(key, value);
    const k = easeOutBack(age / 260);
    return { in: Math.round((1 - k) * 22 * scale), up: age < 260 ? Math.round(Math.sin((age / 260) * Math.PI) * 5 * scale) : 0, fresh: age < 900 };
  };
  const mine = hop('me', f.me);
  const cheer = f.step > 0 && m.since('step', f.step) < 520;
  board.stand(f.me, mine.up > 0 ? 'jump' : cheer || mine.fresh ? cheerPose(t, still) : restPose(t, still), x - mine.in, floorY - mine.up, scale, 1);
  const theirs = hop('foe', f.foe);
  // Nobody chosen: every shape in turn.
  const who = f.foe >= 0 ? f.foe : still ? 1 : Math.floor(t / 420) % FIGHTERS.length;
  const dark = f.foe < 0 || f.dark;
  board.stand(who, theirs.up > 0 ? 'jump' : restPose(t, still, 900), w - x + theirs.in, floorY - theirs.up, scale, -1, { second: true, alt: f.alt, dark });
  if (dark) board.say('?', w - x, floorY - 13 * scale, { scale: Math.max(1, scale - 1), color: GOLD, low: AMBER });
}

/** The two names: in the corners of the sky, or on the floor under the ducks where the sky is low. */
export function corners(board: Board, me: number, foe: number | string, big: boolean, floorRow: number, names?: readonly [string, string]): void {
  const w = board.art.width;
  const mine = names?.[0] ?? FIGHTERS[me]!.name;
  const theirs = names?.[1] ?? (typeof foe === 'string' ? foe : FIGHTERS[foe]!.name);
  if (!big) {
    const x = Math.max(14, Math.round(w * 0.27));
    board.say(mine, x, floorRow * 2 + 2, { font: FONT_5, color: WORD_INK });
    if (theirs !== '') board.say(theirs, w - x, floorRow * 2 + 2, { font: FONT_5, color: WORD_INK });
    return;
  }
  board.say(mine, 3, 4, { color: WORD_INK, low: PALE, align: 'left' });
  if (theirs !== '') board.say(theirs, w - 4, 4, { color: WORD_INK, low: PALE, align: 'right' });
  if (w < 140) return;
  board.say(FIGHTERS[me]!.archetype, 3, 13, { font: FONT_5, color: GOLD, align: 'left' });
  if (typeof foe !== 'string') board.say(FIGHTERS[foe]!.archetype, w - 4, 13, { font: FONT_5, color: GOLD, align: 'right' });
}

export function drawSelect(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const lay = selectLayout(view.width, view.height, s.row);
  const w = view.width;
  const hover = s.hover[ctx.player] ?? Hot.NONE;
  const m = motionOf(s, ctx.timeMs, ctx.reducedMotion);
  const board = new Board(view, inks, lay.floorRow * 2, s.stage, lay.scale, tickOf(ctx));
  const foe = s.foe - 1;
  faceOff(board, { me: s.pick, foe, alt: foe === s.pick, dark: s.row < Row.FOE, step: s.row }, lay.scale, m);
  board.say('VS', w / 2, lay.floorRow * 2 - (lay.scale >= 3 ? 20 : 11), { scale: lay.scale >= 3 ? 2 : 1, color: GOLD, low: AMBER });
  // Your name on the left, theirs on the right, what the step asks in the middle.
  const big = lay.pictures;
  const them = FIGHTERS[foe];
  corners(board, s.pick, s.row >= Row.FOE ? (them === undefined ? 'Anyone' : foe) : '', big, lay.floorRow);
  const asked = m.since('row', s.row);
  board.say(STEP_TITLES[s.row]!, w / 2, (big ? 4 : 2) - Math.round((1 - easeOut(asked / 220)) * 6), { font: big && w < 130 ? FONT_5 : titleFace('YOUR FIGHTER', w), color: GOLD, low: AMBER });
  // The tiles, as pictures: the chosen one is lit and its frame glides over from the last one.
  const chosen = chosenTile(s);
  const at = lay.tiles.findIndex((tile) => tile.id === chosen);
  if (lay.pictures) strip(board, lay.tiles, at, m, `tile${s.row}`, (i, tile, lit) => paintTile(board.art, s.row, i, tile, inks, lit));
  board.show();
  lay.tiles.forEach((tile, i) => {
    const lit = i === at;
    const name = tileNames(s.row)[i]!;
    if (lay.pictures) tileName(view, tile, name, lit, hover === tile.id, inks);
    else chip(view, tile, name, lit, hover === tile.id, inks);
  });
  if (s.row === Row.FIGHTER) plate(view, lay.tiles[0]!.y + (lay.pictures ? -2 : 1), FIGHTERS[s.pick]!.blurb, inks);
  // Where you are, and the two ways to go.
  const on = inks.blocks ? '●' : '*';
  const off = inks.blocks ? '○' : '.';
  const first = lay.steps[0]!;
  view.fill(rect(first.x - 1, first.y, lay.steps.length * 3 + 1, 1), inks.mono ? { fg: inks.text, bg: inks.bg } : { fg: PALE, bg: WORD_BACK }, ' ');
  lay.steps.forEach((dot, i) => {
    const here = i <= s.row;
    view.text(dot.x, dot.y, `${here ? on : off} `, inks.mono ? { fg: inks.text, bg: inks.bg } : { fg: here ? GOLD : PALE, bg: WORD_BACK }, 2);
  });
  arrows(view, lay.tiles, inks);
  button(view, lay.back, 'Back', false, hover === Hot.BACK, inks, 'Bksp');
  button(view, lay.start, s.row === Row.LEVEL ? 'FIGHT!' : 'Next', true, hover === Hot.START, inks, 'Enter');
}

// ─── The result ──────────────────────────────────────────────────────────────────────────────────

/** The rows of the table where it has to be narrow. */
const SHORT_STATS: readonly string[] = Object.freeze(['Rounds', 'Hits', 'Combo', 'Perfect']);

export function drawResult(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const f = s.fight;
  const mode = modeOf(s);
  const lay = resultLayout(view.width, view.height);
  const w = view.width;
  const hover = s.hover[ctx.player] ?? Hot.NONE;
  const names = [FIGHTERS[f.who[0]]!.name, FIGHTERS[f.who[1]]!.name];
  const lost = f.winner === 1 && mode.cpu[1];
  const head = f.winner === 2 ? 'DRAW' : mode.cpu[1] ? (f.winner === 0 ? 'YOU WIN' : 'YOU LOSE') : `${names[f.winner === 1 ? 1 : 0]!.toUpperCase()} WINS`;
  const still = ctx.reducedMotion;
  const m = motionOf(s, ctx.timeMs, still);
  const age = m.since('screen', s.screen);
  const floorY = lay.floorRow * 2;
  const board = new Board(view, inks, floorY, f.stage, lay.scale, tickOf(ctx));
  const x = Math.max(11 * lay.scale, Math.round(w * 0.18));
  for (let p = 0; p < 2; p++) {
    const pose: PoseId = f.winner === 2 ? restPose(ctx.timeMs, still, p * 900) : f.winner === p ? cheerPose(ctx.timeMs, still) : 'down';
    const up = f.winner === p && !still ? Math.max(0, Math.round(Math.sin((ctx.timeMs / 380) * Math.PI) * 2 * lay.scale)) : 0;
    board.stand(f.who[p]!, pose, p === 0 ? x : w - x, floorY - up, lay.scale, p === 0 ? 1 : -1, { second: p === 1, alt: p === 1 && f.who[0] === f.who[1] });
  }
  board.headline(head, lay.headY, lay.headScale, lost ? c(0xff9a7a) : GOLD, lost ? c(0xd9566a) : AMBER, (i) => (1 - easeOutBack((age - i * 45) / 300)) * -24);
  board.show();
  const rows: readonly (readonly [string, number, number])[] = [
    ['Rounds', f.p[0].wins, f.p[1].wins],
    ['Hits', f.p[0].hitsLanded, f.p[1].hitsLanded],
    ['Best combo', f.p[0].maxCombo, f.p[1].maxCombo],
    ['Perfect Braces', f.p[0].perfects, f.p[1].perfects],
  ];
  // Between the two ducks; where they leave no room for the whole table, one with short words.
  const boxW = lay.statsW;
  const short = boxW < STATS_W;
  const inset = short ? 3 : 7;
  const bx = (w - boxW) >> 1;
  const base: Style = inks.mono ? { fg: inks.text, bg: inks.bg } : { fg: PALE, bg: WORD_BACK };
  const strong: Style = inks.mono ? { ...base, attrs: Attr.Bold } : { fg: WORD_INK, bg: WORD_BACK, attrs: Attr.Bold };
  const bottom = lay.items[0]!.y - 1;
  const boxH = Math.min(rows.length + 4, bottom - lay.statsY);
  if (boxH > 0) view.fill(rect(bx, lay.statsY, boxW, boxH), base, ' ');
  const line = (y: number, left: string, middle: string, right: string, l: Style, r: Style): void => {
    if (y >= lay.statsY + boxH) return;
    view.text(bx + inset - (short ? Math.min(2, left.length) : left.length), y, left, l);
    view.text(bx + ((boxW - middle.length) >> 1), y, middle, base);
    view.text(bx + boxW - inset - (short ? Math.max(0, right.length - 2) : 0), y, right, r, 6);
  };
  const seat = (p: number): string => (mode.cpu[p] ? 'CPU' : p === 0 ? 'You' : 'P2');
  line(lay.statsY + 1, seat(0), '', seat(1), inks.mono ? strong : { ...strong, fg: GOLD }, inks.mono ? strong : { ...strong, fg: c(0x7ff0e0) });
  rows.forEach(([name, a, b], i) => line(lay.statsY + 3 + i, String(a), short ? SHORT_STATS[i]! : name, String(b), a > b ? strong : base, b > a ? strong : base));
  // While the card ignores presses nothing on it is lit.
  const wait = resultLocked(s);
  lay.items.forEach((spot, i) => button(view, spot, RESULT_ITEMS[i]!, s.resultAt === i && !wait, hover === spot.id && !wait, inks));
}

