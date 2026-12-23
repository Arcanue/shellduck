/**
 * Where everything goes in a view of any size, shared by the renderer and by `input()`: the picture,
 * the controls under it, and the setup card.
 *
 * The picture fills the view down to a bar of controls: the six kinds of bread, then one row each
 * for waddling, the angle and the power, then the throw. Who plays, the wind and the clock stand in
 * the sky. The bar is three rows high, or five where the picture leaves them over. A view too small
 * for the whole map is a preview: picture alone, following the action.
 *
 * Pure functions of the view's size, so a click means the same in the step as on the screen.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { rectContains } from '../../engine/contracts/index.js';
import { MAP_H, MAP_W, MAX_POWER, MIN_POWER, WEAPON_COUNT } from './rules.js';
import {
  SETUP_DUCKS,
  SETUP_LESS,
  SETUP_LEVEL,
  SETUP_MORE,
  SETUP_MOVE,
  SETUP_ROWS,
  SETUP_START,
  SETUP_TIMER,
  TAP_BACK,
  TAP_BREADS,
  TAP_GO_ON,
  TAP_NEXT,
  TAP_SETUP,
  setupPick,
} from './types.js';

/** The smallest scale the whole map is drawn at (screen pixels per map pixel). */
export const MIN_SCALE = 0.35;
/** The scale of a cropped view. */
export const PREVIEW_SCALE = 0.5;
/** The largest scale used; a bigger view letterboxes. */
export const MAX_SCALE = 2;
/** Rows of the bar of controls: where room is short, and where the picture leaves some over. */
export const BAR_ROWS = 3;
export const BAR_ROWS_BIG = 5;
/** From this size on, what stands in the sky is drawn large. */
export const BIG_COLS = 112;
export const BIG_ROWS = 34;

/** One view's layout. */
export interface LobLayout {
  readonly cols: number;
  readonly rows: number;
  /** The controls and the sky's signs are drawn (false in views too small for them). */
  readonly hud: boolean;
  readonly big: boolean;
  /** The cells the map and its sky are drawn in. */
  readonly world: Rect;
  /** Screen pixels per map pixel. */
  readonly scale: number;
  /**
   * Where map pixel (0, 0) is, in half-block pixels from the world rect's top-left corner, when the
   * whole map shows (`crop` false). Cropped views take their offset from the camera instead.
   */
  readonly ox: number;
  readonly oy: number;
  /** The map does not fit: the view shows part of it and follows the action. */
  readonly crop: boolean;
  /** The bar of controls under the picture. */
  readonly bar: Rect | undefined;
  /** In the bar: the six kinds of bread. */
  readonly chips: readonly Rect[];
  /** The gauges for waddling, the angle and the power, and the keys at both ends of each. */
  readonly gauges: readonly Rect[];
  readonly walkLeft: Rect | undefined;
  readonly walkRight: Rect | undefined;
  readonly aimLeft: Rect | undefined;
  readonly aimRight: Rect | undefined;
  readonly powerDown: Rect | undefined;
  readonly powerUp: Rect | undefined;
  readonly fire: Rect | undefined;
}

const NONE: readonly Rect[] = Object.freeze([]);

/** Cells of the bar's parts for a view `c` columns wide. */
function barParts(c: number): { readonly key: number; readonly gauge: number; readonly fire: number; readonly gap: number; readonly slot: number } {
  const [key, gauge, fire, gap] = c >= BIG_COLS ? [3, 19, 25, 3] : c >= 70 ? [3, 13, 11, 2] : [1, 13, 7, 1];
  const room = c - 2 * key - gauge - fire - 2 * gap;
  return { key, gauge, fire, gap, slot: Math.max(5, Math.min(13, Math.floor(room / WEAPON_COUNT))) };
}

/** The layout for a `cols × rows` view. */
export function lobLayout(cols: number, rows: number): LobLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const spare = r - Math.ceil((Math.min(MAX_SCALE, c / MAP_W) * MAP_H) / 2);
  const barRows = spare >= BAR_ROWS_BIG ? BAR_ROWS_BIG : BAR_ROWS;
  const full = Math.min(c / MAP_W, ((r - barRows) * 2) / MAP_H);
  if (full < MIN_SCALE) {
    // A preview: all of the view is map, at a scale a duck can still be seen at.
    const scale = Math.max(PREVIEW_SCALE, Math.min(c / MAP_W, (r * 2) / MAP_H));
    return {
      cols: c, rows: r, hud: false, big: false, world: { x: 0, y: 0, width: c, height: r }, scale, ox: 0, oy: 0, crop: true, bar: undefined, chips: NONE, gauges: NONE,
      walkLeft: undefined, walkRight: undefined, aimLeft: undefined, aimRight: undefined, powerDown: undefined, powerUp: undefined, fire: undefined,
    };
  }
  const scale = Math.min(MAX_SCALE, full);
  const world: Rect = { x: 0, y: 0, width: c, height: r - barRows };
  const ox = Math.floor((world.width - MAP_W * scale) / 2);
  // The map sits on the bottom of the world rect: spare room becomes sky.
  const oy = Math.floor(world.height * 2 - MAP_H * scale);
  const p = barParts(c);
  const y = r - barRows;
  let x = Math.max(0, Math.floor((c - WEAPON_COUNT * p.slot - 2 * p.gap - 2 * p.key - p.gauge - p.fire) / 2));
  const chips: Rect[] = [];
  for (let i = 0; i < WEAPON_COUNT; i++, x += p.slot) chips.push({ x, y, width: p.slot, height: barRows });
  x += p.gap;
  const row = (i: number): number => (barRows === BAR_ROWS ? y + i : y + 2 * i);
  const at = (dx: number, width: number, i: number): Rect => ({ x: x + dx, y: row(i), width, height: 1 });
  const right = p.key + p.gauge;
  return {
    cols: c,
    rows: r,
    hud: true,
    big: c >= BIG_COLS && r >= BIG_ROWS,
    world,
    scale,
    ox,
    oy,
    crop: false,
    bar: { x: 0, y, width: c, height: barRows },
    chips,
    gauges: [0, 1, 2].map((i) => at(p.key, p.gauge, i)),
    walkLeft: at(0, p.key, 0),
    walkRight: at(right, p.key, 0),
    aimLeft: at(0, p.key, 1),
    aimRight: at(right, p.key, 1),
    powerDown: at(0, p.key, 2),
    powerUp: at(right, p.key, 2),
    fire: { x: x + right + p.key + p.gap, y, width: p.fire, height: barRows },
  };
}

/** True when cell `(x, y)` lies in `rect`. */
export function inRect(rect: Rect | undefined, x: number, y: number): boolean {
  return rect !== undefined && rectContains(rect, x, y);
}

/**
 * The map pixel under the middle of view cell `(x, y)` of an uncropped layout. Cells outside the
 * world rect map to pixels outside the map, so a slingshot drag can run off the edge.
 */
export function mapAt(layout: LobLayout, x: number, y: number): { readonly x: number; readonly y: number } {
  const sx = x - layout.world.x + 0.5;
  const sy = (y - layout.world.y) * 2 + 1;
  return { x: Math.floor((sx - layout.ox) / layout.scale), y: Math.floor((sy - layout.oy) / layout.scale) };
}

/** The view cell that shows map pixel `(mx, my)` of an uncropped layout (possibly outside the view). */
export function cellOfMap(layout: LobLayout, mx: number, my: number): { readonly x: number; readonly y: number } {
  return {
    x: layout.world.x + Math.floor(layout.ox + (mx + 0.5) * layout.scale),
    y: layout.world.y + Math.floor((layout.oy + (my + 0.5) * layout.scale) / 2),
  };
}

/** The power a pointer at column `x` stands for: the gauge fills up to the pointer, and stops at its ends. */
export function powerAt(layout: LobLayout, x: number): number | undefined {
  const r = layout.gauges[2];
  if (r === undefined) return undefined;
  return Math.max(MIN_POWER, Math.min(MAX_POWER, Math.round(((x - r.x + 1) * MAX_POWER) / r.width)));
}

// ─── The match-setup card ────────────────────────────────────────────────────────────────────────

/** Cells of the setup card, and from its left edge: the label or duck, and the row's choices. */
const CARD_W = 48;
const CARD_CHIP_X = 15;

/** The chips of each setup row: their text and the value a click sets. */
export const SETUP_DUCK_CHIPS: readonly string[] = Object.freeze([' 2 ', ' 3 ', ' 4 ']);
export const SETUP_LEVEL_CHIPS: readonly string[] = Object.freeze([' Easy ', ' Normal ', ' Hard ']);
export const SETUP_TIMER_CHIPS: readonly string[] = Object.freeze([' 20s ', ' 30s ', ' 45s ', ' 60s ', ' none ']);

/** One clickable setup chip: setup `item` (types.ts SETUP_*) set to `value`. */
export interface SetupChip {
  readonly rect: Rect;
  readonly item: number;
  readonly value: number;
  readonly text: string;
}

/** Where the setup card and its chips are in a view (a pure function of the view's size, like `lobLayout`). */
export interface SetupLayout {
  /** The title above the card: its first row and the rows it has. */
  readonly titleY: number;
  readonly titleRows: number;
  readonly box: Rect;
  readonly labelX: number;
  /** The view row of each setup row (types.ts SETUP_*). */
  readonly rowY: readonly number[];
  readonly start: Rect;
  readonly chips: readonly SetupChip[];
  /** The arrows at the ends of each row (drawn on the focused one), and the `↑ ↓` chip beside START. */
  readonly less: readonly Rect[];
  readonly more: readonly Rect[];
  readonly moves: Rect;
}

/**
 * The setup card's layout for a `cols × rows` view, or undefined when the view cannot hold it
 * (previews). It stays clear of the bar of controls, whose clicks mean something else.
 */
export function setupLayout(cols: number, rows: number): SetupLayout | undefined {
  const lay = lobLayout(cols, rows);
  if (lay.crop) return undefined;
  const width = Math.min(CARD_W, lay.cols);
  // Three rows to a choice where there is room (a duck's picture is that tall), and a title twice as large.
  const room = lay.world.height;
  const airy = room >= 30;
  const step = airy ? 3 : 1;
  const startRows = airy ? 3 : 1;
  const boxH = 1 + (SETUP_ROWS - 1) * step + 1 + 1 + startRows + 1;
  const titleRows = Math.min(airy && lay.cols >= 150 ? 9 : 5, room - boxH);
  const top = Math.max(0, (room - titleRows - boxH) >> 1);
  const box: Rect = { x: (lay.cols - width) >> 1, y: top + titleRows, width, height: boxH };
  const rowY = Array.from({ length: SETUP_ROWS }, (_, i) => box.y + 1 + i * step);
  const chips: SetupChip[] = [];
  const row = (item: number, texts: readonly string[]): void => {
    let x = box.x + CARD_CHIP_X;
    texts.forEach((text, i) => {
      chips.push({ rect: { x, y: rowY[item]!, width: text.length, height: 1 }, item, value: item === SETUP_DUCKS ? i + 2 : i, text });
      x += text.length + 1;
    });
  };
  row(SETUP_DUCKS, SETUP_DUCK_CHIPS);
  for (let seat = 0; seat < SETUP_TIMER - SETUP_LEVEL; seat++) row(SETUP_LEVEL + seat, SETUP_LEVEL_CHIPS);
  row(SETUP_TIMER, SETUP_TIMER_CHIPS);
  const ends = rowY.map((_, item) => {
    const last = chips.filter((c) => c.item === item).at(-1)!.rect;
    return last.x + last.width;
  });
  const start: Rect = { x: box.x + CARD_CHIP_X, y: rowY[SETUP_ROWS - 1]! + 2, width: 18, height: startRows };
  return {
    titleY: top,
    titleRows,
    box,
    labelX: box.x + 2,
    rowY,
    start,
    chips,
    less: rowY.map((y) => ({ x: box.x + CARD_CHIP_X - 1, y, width: 1, height: 1 })),
    more: rowY.map((y, i) => ({ x: ends[i]!, y, width: 1, height: 1 })),
    moves: { x: start.x + start.width + 2, y: start.y + (startRows >> 1), width: 5, height: 1 },
  };
}

/** What a press on view cell `(x, y)` hits on the setup card (`setupPick`), or undefined for nothing. */
export function setupPickAt(layout: SetupLayout | undefined, x: number, y: number): number | undefined {
  if (layout === undefined) return undefined;
  const chip = layout.chips.find((c) => inRect(c.rect, x, y));
  if (chip !== undefined) return setupPick(chip.item, chip.value);
  if (inRect(layout.start, x, y)) return setupPick(SETUP_START, 0);
  if (inRect(layout.moves, x, y) && x !== layout.moves.x + 2) return setupPick(SETUP_MOVE, x < layout.moves.x + 2 ? 0 : 1);
  const less = layout.less.findIndex((r) => inRect(r, x, y));
  if (less >= 0) return setupPick(SETUP_LESS, less);
  const more = layout.more.findIndex((r) => inRect(r, x, y));
  return more >= 0 ? setupPick(SETUP_MORE, more) : undefined;
}

// ─── The other cards ─────────────────────────────────────────────────────────────────────────────

/** Where a card stands: the title above it and the panel. */
export interface CardLayout {
  readonly titleY: number;
  readonly titleRows: number;
  readonly box: Rect;
}

/** A card of `height` rows and `width` cells under its title, in the middle of the view; its last row but one stays clear of the bar. */
export function cardLayout(lay: LobLayout, width: number, height: number): CardLayout {
  const titleRows = Math.max(0, Math.min(lay.rows >= 40 ? 9 : 5, lay.rows - height));
  const clear = (lay.bar?.y ?? lay.rows) - titleRows - height + 1;
  const top = Math.max(0, Math.min((lay.rows - titleRows - height) >> 1, clear));
  return { titleY: top, titleRows, box: { x: Math.max(0, (lay.cols - width) >> 1), y: top + titleRows, width: Math.min(width, lay.cols), height } };
}

const middle = (lay: LobLayout, width: number, y: number, height = 1): Rect => ({ x: Math.max(0, (lay.cols - width) >> 1), y, width: Math.min(width, lay.cols), height });

/** Rows of a card's button. */
export const buttonRows = (lay: LobLayout): number => (lay.big ? 3 : 1);

export function pauseLayout(lay: LobLayout): CardLayout & { readonly goOn: Rect; readonly breads: Rect } {
  const at = cardLayout(lay, 18, 5);
  const row = (i: number): Rect => ({ x: at.box.x, y: at.box.y + 1 + i * 2, width: at.box.width, height: 1 });
  return { ...at, goOn: row(0), breads: row(1) };
}

/** Cells of a bread's name and of what it does; `pictures` stand before them where rows are apart. */
const BREAD_TEXT = 16 + 34;

export function breadsLayout(lay: LobLayout, pictures: boolean): CardLayout & { readonly step: number; readonly nameX: number; readonly back: Rect } {
  const rows = buttonRows(lay);
  const step = lay.rows >= 40 ? 3 : lay.rows >= 22 && lay.cols >= 64 ? 2 : 1;
  const nameX = pictures && step >= 2 ? 12 : 5;
  const at = cardLayout(lay, nameX + BREAD_TEXT, 1 + WEAPON_COUNT * step + rows + 1 + (step === 1 ? 1 : 0));
  return { ...at, step, nameX, back: middle(lay, 18, at.box.y + at.box.height - 1 - rows, rows) };
}

/** Rows the winner takes above the panel in large views. */
const WINNER_ROWS = 10;

/**
 * The end of a round: the winner's name, the winner, and a panel with the rounds won, the button to
 * go on and, under it, the way back to the setup. `width` is what the panel's words need.
 */
export function overLayout(lay: LobLayout, width = 28): CardLayout & { readonly duckRows: number; readonly next: Rect; readonly setup: Rect } {
  const rows = buttonRows(lay);
  const duckRows = lay.big ? WINNER_ROWS : 0;
  const height = 7 + rows;
  const at = cardLayout(lay, Math.max(28, Math.min(lay.cols, width)), duckRows + height);
  const y = at.box.y + duckRows;
  return { ...at, duckRows, box: { ...at.box, y, height }, next: middle(lay, 24, y + 4, rows), setup: middle(lay, 11, y + 5 + rows) };
}

/** What a press on view cell `(x, y)` hits on the cards that may be up (TAP_*), 0 for nothing. */
export function cardTapAt(lay: LobLayout, x: number, y: number): number {
  if (lay.crop) return 0;
  const pause = pauseLayout(lay);
  const over = overLayout(lay);
  const hits: readonly (readonly [Rect, number])[] = [
    [pause.goOn, TAP_GO_ON],
    [pause.breads, TAP_BREADS],
    [breadsLayout(lay, false).back, TAP_BACK],
    [over.next, TAP_NEXT],
    [over.setup, TAP_SETUP],
  ];
  return hits.reduce((bits, [r, bit]) => (inRect(r, x, y) ? bits | bit : bits), 0);
}
