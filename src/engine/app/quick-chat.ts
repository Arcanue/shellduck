/**
 * The quick chat: a small card over the running game with six emotes and eight phrases, opened with
 * `/` or a click on your own duck. Arrows and Enter, a number, or a click says one. Against a bot the
 * game waits under it, a match with a friend goes on; what is said shows in the bubble of the player's
 * duck (talk.ts) and, in a match with a friend, on their screen.
 */

import type { DrawCtx, InputEvent, Rect, Surface } from '../contracts/index.js';
import { Attr, COMMAND_MODS, LOCK_MODS, Mod } from '../contracts/index.js';
import type { ChatCard } from '../game/index.js';
import { EMOTE_SIZE, drawEmote } from '../util/emotes.js';
import { Pix } from '../util/pixkit.js';
import { QUICK_SAYS } from '../util/quick-says.js';

const ids = QUICK_SAYS.map((_, i) => i);
const EMOTES = ids.filter((i) => QUICK_SAYS[i]!.emote !== undefined);
const PHRASES = ids.filter((i) => QUICK_SAYS[i]!.emote === undefined);

/** A phrase with its number: " 1 Good luck!    ". */
const PHRASE_WIDTH = 4 + Math.max(...PHRASES.map((i) => QUICK_SAYS[i]!.text.length));
const TILE = EMOTE_SIZE.width;

interface Cell extends Rect {
  readonly id: number;
}

interface Grid {
  readonly width: number;
  readonly height: number;
  /** In rows, as the arrows walk them. */
  readonly rows: readonly (readonly Cell[])[];
  /** The emotes are drawn, not written. */
  readonly pictures: boolean;
}

/** The card for a view: pictures where it is high and wide enough, two or four phrases in a row. */
function gridFor(view: Pick<Surface, 'width' | 'height' | 'caps'>): Grid | undefined {
  const { caps } = view;
  const canDraw = caps.colorDepth !== 'mono' && caps.glyphTier >= 1 && caps.pixelModes.includes('half');
  const pictures = canDraw && view.width >= EMOTES.length * TILE + 4 && view.height >= 18;
  const columns = view.width >= 4 * PHRASE_WIDTH + 4 ? 4 : 2;
  const width = Math.max(columns * PHRASE_WIDTH, pictures ? EMOTES.length * TILE : 0) + 2;
  if (view.width < width) return undefined;
  const rows: Cell[][] = [];
  let y = 1;
  const place = (of: readonly number[], perRow: number, w: number, h: number): void => {
    for (let i = 0; i < of.length; i += perRow) {
      const row = of.slice(i, i + perRow);
      const step = Math.floor((width - 2) / perRow);
      rows.push(row.map((id, k) => ({ id, x: 1 + k * step + ((step - w) >> 1), y, width: w, height: h })));
      y += h;
    }
  };
  if (pictures) place(EMOTES, EMOTES.length, TILE, EMOTE_SIZE.height / 2 + 1);
  else place(EMOTES, Math.min(EMOTES.length, Math.floor((width - 2) / 9)), 9, 1);
  place(PHRASES, columns, PHRASE_WIDTH, 1);
  const height = y + 1;
  return height > view.height ? undefined : { width, height, rows, pictures };
}

/** Rows the card takes in this view; 0 where it has no room. */
export const quickChatRows = (view: Pick<Surface, 'width' | 'height' | 'caps'>): number => gridFor(view)?.height ?? 0;

/** Where the card stands: over the player's picture (`down`: under it), else beside it, always whole in the view. */
function cardAt(view: Pick<Surface, 'width' | 'height'>, grid: Grid, spot: Rect, opens: 'up' | 'down'): { x: number; y: number } {
  const clampX = (x: number): number => Math.max(0, Math.min(view.width - grid.width, x));
  const clampY = (y: number): number => Math.max(0, Math.min(view.height - grid.height, y));
  const middle = spot.x + (spot.width >> 1) - (grid.width >> 1);
  const ys = [spot.y - grid.height, spot.y + spot.height];
  const y = (opens === 'down' ? ys.reverse() : ys).find((at) => at >= 0 && at + grid.height <= view.height);
  if (y !== undefined) return { x: clampX(middle), y };
  const right = spot.x + spot.width + 1;
  return { x: spot.x - grid.width - 1 >= 0 ? spot.x - grid.width - 1 : clampX(right), y: clampY(spot.y + spot.height - grid.height) };
}

export interface QuickChat extends ChatCard {
  /** The entry the light is on, for tests. */
  readonly selected: number;
}

export function createQuickChat(): QuickChat {
  // What was said last is under the light when the card opens again: `/`, Enter says it once more.
  let selected = PHRASES[0]!;
  let cells: readonly Cell[] = [];
  let rows: readonly (readonly Cell[])[] = [];
  let card: Rect | undefined;

  const at = (x: number, y: number): Cell | undefined => cells.find((c) => x >= c.x && y >= c.y && x < c.x + c.width && y < c.y + c.height);

  const move = (dx: number, dy: number): void => {
    const row = rows.findIndex((r) => r.some((c) => c.id === selected));
    if (row < 0) return;
    const here = rows[row]!;
    const col = here.findIndex((c) => c.id === selected);
    if (dy === 0) {
      selected = here[(col + dx + here.length) % here.length]!.id;
      return;
    }
    const next = rows[(row + dy + rows.length) % rows.length]!;
    const middle = here[col]!.x + here[col]!.width / 2;
    selected = next.reduce((best, c) => (Math.abs(c.x + c.width / 2 - middle) < Math.abs(best.x + best.width / 2 - middle) ? c : best)).id;
  };

  return {
    get selected() {
      return selected;
    },
    fits: (view) => gridFor(view) !== undefined,
    draw(view, ctx: DrawCtx, spot, opens = 'up') {
      const grid = gridFor(view);
      cells = [];
      rows = [];
      card = undefined;
      if (grid === undefined) return;
      const { x, y } = cardAt(view, grid, spot, opens);
      const t = ctx.theme;
      const mono = view.caps.colorDepth === 'mono';
      const paper = { bg: t.surface.overlay, fg: t.text.primary };
      card = { x, y, width: grid.width, height: grid.height };
      view.fill(card, paper, ' ');
      if (mono) view.box(card, { border: view.caps.glyphTier >= 1 ? 'rounded' : 'ascii', style: paper });
      rows = grid.rows.map((r) => r.map((c) => ({ ...c, x: c.x + x, y: c.y + y })));
      cells = rows.flat();
      for (const c of cells) {
        const what = QUICK_SAYS[c.id]!;
        const on = c.id === selected;
        const style = on ? (mono ? { attrs: Attr.Inverse | Attr.Bold } : { fg: t.focus.selectionFg, bg: t.focus.selectionBg, attrs: Attr.Bold }) : paper;
        if (on) view.fill(c, style, ' ');
        if (what.emote === undefined) {
          const number = String(PHRASES.indexOf(c.id) + 1);
          view.text(c.x + 1, c.y, number, on ? style : { ...paper, fg: t.text.muted });
          view.text(c.x + 3, c.y, what.text, style, c.width - 3);
        } else if (grid.pictures) {
          const art = new Pix(c.width, c.height * 2);
          drawEmote(art, what.emote, 0, 1, t, t.surface.sunken, on ? t.focus.selectionFg : t.text.primary);
          art.put(view, c.x, c.y);
        } else view.text(c.x + 1, c.y, what.text, style, c.width - 1);
      }
    },
    input(event: InputEvent) {
      if (event.type === 'mouse') {
        const hit = at(event.x, event.y);
        if (hit !== undefined && (event.action === 'move' || event.action === 'down')) selected = hit.id;
        if (event.action !== 'click' || event.button !== 'left') return undefined;
        if (hit !== undefined) return (selected = hit.id);
        return card !== undefined && event.x >= card.x && event.y >= card.y && event.x < card.x + card.width && event.y < card.y + card.height ? undefined : 'close';
      }
      if (event.type !== 'key' || event.action === 'release') return undefined;
      const mods = event.mods & ~LOCK_MODS;
      if ((mods & COMMAND_MODS) !== 0) return undefined;
      switch (event.key) {
        case 'left':
          return void move(-1, 0);
        case 'right':
          return void move(1, 0);
        case 'up':
          return void move(0, -1);
        case 'down':
          return void move(0, 1);
        case 'tab':
          return void move((mods & Mod.Shift) !== 0 ? -1 : 1, 0);
      }
      if (event.action === 'repeat') return undefined;
      if (event.key === 'enter' || event.key === 'kpenter' || event.key === 'space') return selected;
      if (event.key === 'escape' || event.key === 'backspace') return 'close';
      const digit = /^(?:kp)?([1-9])$/.exec(event.key)?.[1];
      const id = digit === undefined ? undefined : PHRASES[Number(digit) - 1];
      return id === undefined ? undefined : (selected = id);
    },
  };
}
