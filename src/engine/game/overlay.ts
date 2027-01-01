/**
 * The pause overlay hook. While the pause menu is open the game is paused ('menu'), its last frame is
 * drawn underneath, and every key and mouse event goes to the overlay instead of the game (so menu
 * keys never reach the game's held state). The overlay answers with a command; the host acts on it.
 *
 * The hub replaces the default with its own menu (Resume · Restart · Sessions · Options · Exit game) and handles its extra items itself through the GameSession it
 * holds; `sudocade play` uses `defaultPauseOverlay()`.
 */

import type { DrawCtx, GameMeta, InputEvent, Rect, Surface } from '../contracts/index.js';
import { Attr, COMMAND_MODS, LOCK_MODS, Mod, rect } from '../contracts/index.js';
import { centerText } from './cards.js';

/** What an overlay can ask the host to do. */
export type PauseCommand = 'resume' | 'restart' | 'quit';

/** What the overlay draws with. */
export interface PauseOverlayCtx extends DrawCtx {
  readonly meta: GameMeta;
}

/** A pause menu drawn over the paused game. */
export interface PauseOverlay {
  /** Draws over the game's frame in the game's view (the host drew the game first). */
  draw(view: Surface, ctx: PauseOverlayCtx): void;
  /** Handles one key, mouse or paste event (mouse coordinates relative to the view). */
  input(event: InputEvent): PauseCommand | undefined;
  /**
   * Esc (or whatever pauses) was pressed while the menu is open: true when the menu went back a page
   * itself, else the session closes it.
   */
  back?(): boolean;
  /** The menu opened (reset selection here). */
  onOpen?(): void;
  /** The menu closed, whatever the reason (command, host, session end). */
  onClose?(): void;
  /**
   * The rect (view coordinates) the last `draw` covered with its menu, if any. The session draws the
   * control-scheme help below it, so the help never covers the menu (the hub's box is taller than this
   * overlay's). Left out: the default box height is assumed.
   */
  boxRect?(): Rect | undefined;
  /** The last `draw` showed something still moving (a gliding row): the session draws again a frame later. */
  animating?(): boolean;
}

interface Item {
  readonly label: string;
  readonly key: string;
  readonly command: PauseCommand;
}

const ITEMS: readonly Item[] = Object.freeze([
  { label: 'Resume', key: 'Esc', command: 'resume' },
  { label: 'Restart', key: 'R', command: 'restart' },
  { label: 'Quit', key: 'Q', command: 'quit' },
]);

/** The default overlay plus its selection, for tests. */
export interface DefaultPauseOverlay extends PauseOverlay {
  readonly selected: number;
}

/**
 * A small centred menu: Resume, Restart, Quit. Keys: ↑/↓ or k/j move, Enter or Space picks, Esc or p
 * resumes, r restarts, q quits; a click on a row picks it and the wheel moves the selection. The game
 * underneath is dimmed. In a view too small for the box it shows a single line.
 */
export function defaultPauseOverlay(): DefaultPauseOverlay {
  let selected = 0;
  // Rows of the items in view coordinates, from the last draw, for mouse hits.
  let itemRows: number[] = [];
  let box: Rect | undefined;
  let itemX0 = 0;
  let itemX1 = 0;

  const move = (delta: number): void => {
    selected = (selected + delta + ITEMS.length) % ITEMS.length;
  };

  return {
    get selected() {
      return selected;
    },
    onOpen() {
      selected = 0;
    },
    boxRect: () => box,
    draw(view, ctx) {
      const t = ctx.theme;
      const w = view.width;
      const h = view.height;
      box = undefined;
      if (w <= 0 || h <= 0) return;
      view.restyle(rect(0, 0, w, h), { attrs: Attr.Dim });
      const boxW = Math.min(w, 26);
      const boxH = Math.min(h, ITEMS.length + 4);
      itemRows = [];
      if (boxW < 12 || boxH < ITEMS.length + 2) {
        const row = Math.floor(h / 2);
        view.fill(rect(0, row, w, 1), { bg: t.surface.overlay, fg: t.text.primary });
        centerText(view, row, w >= 18 ? 'Paused - Esc resume' : 'Paused', { fg: t.text.primary, attrs: Attr.Bold });
        box = rect(0, row, w, 1);
        return;
      }
      const x = Math.floor((w - boxW) / 2);
      const y = Math.floor((h - boxH) / 2);
      box = rect(x, y, boxW, boxH);
      view.box(rect(x, y, boxW, boxH), {
        border: 'rounded',
        style: { fg: t.border.strong, bg: t.surface.overlay },
        fill: { bg: t.surface.overlay, fg: t.text.primary },
        title: 'Paused',
        titleStyle: { fg: t.accent.primary, bg: t.surface.overlay, attrs: Attr.Bold },
        titleAlign: 'center',
      });
      const firstRow = y + Math.max(1, Math.floor((boxH - ITEMS.length) / 2));
      itemX0 = x + 1;
      itemX1 = x + boxW - 1;
      const inner = boxW - 4;
      ITEMS.forEach((item, i) => {
        const row = firstRow + i;
        itemRows.push(row);
        const on = i === selected;
        const style = on ? { fg: t.focus.selectionFg, bg: t.focus.selectionBg, attrs: Attr.Bold } : { fg: t.text.primary, bg: t.surface.overlay };
        view.fill(rect(x + 1, row, boxW - 2, 1), style);
        view.text(x + 2, row, `${on ? '>' : ' '} ${item.label}`, style, inner);
        const keyX = x + boxW - 2 - view.measure.width(item.key);
        view.text(keyX, row, item.key, on ? style : { fg: t.text.muted, bg: t.surface.overlay });
      });
    },
    input(event) {
      if (event.type === 'mouse') {
        if (event.action === 'wheel') {
          move(event.wheel === 'up' || event.wheel === 'left' ? -1 : 1);
          return undefined;
        }
        const hit = itemRows.indexOf(event.y);
        if (hit < 0 || event.x < itemX0 || event.x >= itemX1) return undefined;
        if (event.action === 'move' || event.action === 'down') selected = hit;
        if (event.action === 'click' && event.button === 'left') return ITEMS[hit]!.command;
        return undefined;
      }
      if (event.type !== 'key' || event.action === 'release') return undefined;
      const mods = event.mods & ~LOCK_MODS;
      if ((mods & COMMAND_MODS) !== 0) return undefined;
      const shift = (mods & Mod.Shift) !== 0;
      switch (event.key) {
        case 'up':
        case 'k':
          move(-1);
          return undefined;
        case 'down':
        case 'j':
          move(1);
          return undefined;
        case 'tab':
          move(shift ? -1 : 1);
          return undefined;
      }
      if (event.action === 'repeat') return undefined;
      switch (event.key) {
        case 'enter':
        case 'kpenter':
        case 'space':
          return ITEMS[selected]!.command;
        case 'escape':
        case 'p':
          return 'resume';
        case 'r':
          return 'restart';
        case 'q':
          return 'quit';
        default:
          return undefined;
      }
    },
  };
}
