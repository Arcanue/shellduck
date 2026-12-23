/**
 * Where the training room's clickable things are: the training card (the room's pause card) and the
 * lesson panel's buttons. Pure functions of the view's size and the room, so the step hit-tests
 * exactly what the renderer draws.
 */

import type { Spot } from '../layout.js';
import { LESSON_DONE } from './lesson.js';
import type { TrainingRoom } from './room.js';

/** Spot ids of the training room (above the Arcade's). */
export const RoomHot = Object.freeze({ ITEM: 700, PANEL: 740 } as const);

/** What a line of the training card does. */
export const Item = Object.freeze({
  RESUME: 0,
  DUMMY: 1,
  RECORD: 2,
  HITBOXES: 3,
  FRAMES: 4,
  INPUTS: 5,
  REFILL: 6,
  FIGHTER: 7,
  FOE: 8,
  MOVES: 9,
  CONTROLS: 10,
  LEAVE: 11,
  SKIP: 12,
  RESTART: 13,
} as const);

const FREE_ITEMS: readonly number[] = Object.freeze([
  Item.RESUME,
  Item.DUMMY,
  Item.RECORD,
  Item.HITBOXES,
  Item.FRAMES,
  Item.INPUTS,
  Item.REFILL,
  Item.FIGHTER,
  Item.FOE,
  Item.MOVES,
  Item.CONTROLS,
  Item.LEAVE,
]);
const LESSON_ITEMS: readonly number[] = Object.freeze([Item.RESUME, Item.SKIP, Item.RESTART, Item.HITBOXES, Item.MOVES, Item.CONTROLS, Item.LEAVE]);

/** The lines of the training card for the room as it is. */
export function cardItems(r: TrainingRoom): readonly number[] {
  return r.lesson > 0 && r.lesson < LESSON_DONE ? LESSON_ITEMS : FREE_ITEMS;
}

export interface RoomCardLayout {
  readonly box: Spot;
  readonly items: readonly Spot[];
}

export function roomCardLayout(w: number, h: number, count: number): RoomCardLayout {
  const bw = Math.min(w, 46);
  const bh = Math.min(h, count + 5);
  const x = (w - bw) >> 1;
  const y = (h - bh) >> 1;
  const room = Math.max(0, bh - 5);
  const items = Array.from({ length: Math.min(count, room) }, (_, i) => ({ id: RoomHot.ITEM + i, x: x + 2, y: y + 3 + i, w: bw - 4, h: 1 }));
  return { box: { id: -1, x, y, w: bw, h: bh }, items };
}

/** The lines of the card that go through a list of values, with an arrow at each side of the value. */
const CYCLES: readonly number[] = Object.freeze([Item.DUMMY, Item.REFILL, Item.FIGHTER, Item.FOE]);

/** What stands at the right of a line of the card. */
export function valueText(item: number, value: string): string {
  return value === '' || !CYCLES.includes(item) ? value : `< ${value} >`;
}

/**
 * What a click at column `x` of a line does: -1 on the left arrow (and the half of the value next to
 * it), 1 anywhere else on a line with a value, 0 on a line that is a button.
 */
export function clickDir(line: Spot, item: number, value: string, x: number): number {
  if (value === '') return 0;
  const text = valueText(item, value);
  const from = line.x + line.w - text.length - 1;
  return CYCLES.includes(item) && x >= from && x < from + (text.length >> 1) ? -1 : 1;
}

/**
 * The buttons over the room: Skip and Leave during a step of the lesson; a real fight and the mode menu
 * when it is done (Training is in that menu); the training menu in the free room.
 */
export const PanelAct = Object.freeze({ SKIP: 0, LEAVE: 1, FIGHT: 2, MENU: 3 } as const);

/** Each button with the key that does the same. */
export function panelActs(r: TrainingRoom): readonly (readonly [act: number, label: string, key: string])[] {
  if (r.lesson === 0) return [[PanelAct.MENU, 'Training menu', 'P']];
  if (r.lesson >= LESSON_DONE)
    return [
      [PanelAct.FIGHT, 'Fight', 'Enter'],
      [PanelAct.LEAVE, 'Mode menu', 'Bksp'],
    ];
  return [
    [PanelAct.SKIP, 'Skip step', 'Enter'],
    [PanelAct.LEAVE, 'Leave', 'Bksp'],
  ];
}

export interface PanelLayout {
  /** The lesson's panel, under the HUD: a dock in the sky of a large view, else across the view. */
  readonly box: Spot;
  readonly buttons: readonly Spot[];
  /** Whether the panel is the dock: its title in pixel letters, its lines in the middle. */
  readonly dock: boolean;
  /** Rows of the title (its first one), of what to do, and of the goals. */
  readonly titleY: number;
  readonly howY: number;
  readonly howRows: number;
  readonly goalsY: number;
}

/** Widest dock, and the width from which what a step says takes two lines at most. */
const DOCK_W = 104;
const TWO_LINES = 100;

/** The panel and the buttons for a view of `w` × `h` cells. */
export function panelLayout(w: number, h: number, r: TrainingRoom): PanelLayout {
  const acts = panelActs(r);
  const top = hudTop(w, h);
  const dock = top >= 7 && r.lesson > 0;
  // Looser where the fighters stand far below it.
  const loose = h >= 44 ? 1 : 0;
  // A button is its name, its key, and a cell of air around them.
  const widths = acts.map(([, label, key]) => label.length + key.length + 4);
  const buttons: Spot[] = [];
  if (dock) {
    const bw = Math.min(w - 4, DOCK_W);
    const howRows = bw >= TWO_LINES ? 2 : 3;
    const titleY = top + 1 + loose;
    const howY = titleY + 4 + loose;
    const goalsY = howY + howRows + loose;
    const y = goalsY + 1 + loose;
    // The other way round from the list: the one Enter presses is the last, as on the select screen.
    let x = (w - widths.reduce((a, b) => a + b, 2 * (widths.length - 1))) >> 1;
    for (let i = acts.length - 1; i >= 0; i--) {
      buttons.unshift({ id: RoomHot.PANEL + i, x, y, w: widths[i]!, h: 1 });
      x += widths[i]! + 2;
    }
    return { box: { id: -1, x: (w - bw) >> 1, y: top + loose, w: bw, h: y + 1 + loose - top - loose }, buttons, dock, titleY, howY, howRows, goalsY };
  }
  let x = w - 1;
  for (let i = acts.length - 1; i >= 0; i--) {
    x -= widths[i]!;
    buttons.unshift({ id: RoomHot.PANEL + i, x, y: top, w: widths[i]!, h: 1 });
    x -= 1;
  }
  // The longest step takes three lines, four in a narrow window.
  const howRows = w >= 72 ? 3 : 4;
  return { box: { id: -1, x: 0, y: top, w, h: howRows + 2 }, buttons, dock, titleY: top, howY: top + 1, howRows, goalsY: top + 1 + howRows };
}

/** Rows of HUD above the fight (layout.ts `hudRows`, kept in step here to avoid importing it). */
export function hudTop(w: number, h: number): number {
  return Math.min(w >= 92 && h >= 34 ? 7 : h >= 26 ? 3 : 2, Math.max(0, h - 4));
}
