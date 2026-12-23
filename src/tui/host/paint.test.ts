import { describe, expect, it } from 'vitest';

import type { Surface } from '../../engine/contracts/index.js';
import { Attr, rgb } from '../../engine/contracts/index.js';
import { Box, Canvas, Column, Text, Slot, h } from '../components/primitives.js';
import { PixelPainter } from '../pixel/index.js';
import { Portal } from '../components/portal.js';
import { renderUi } from '../testing/render.js';
import { builtinTheme } from '../themes/index.js';
import { dimCells } from './paint.js';

/** Fills a slot with '#' (what a game would draw). */
const fillHash = (_slot: string, view: Surface): void => view.fill({ x: 0, y: 0, width: view.width, height: view.height }, {}, '#');

describe('paint', () => {
  it('draws borders with titles and fills backgrounds', () => {
    const ui = renderUi(h(Box, { width: 12, height: 3, border: 'rounded', title: 'Hi', bg: 'surface.raised' }, h(Text, null, 'inside')), { width: 12, height: 3 });
    expect(ui.lines()).toEqual(['╭─ Hi ─────╮', '│inside    │', '╰──────────╯']);
    expect(ui.styles({ x: 0, y: 0, width: 12, height: 2 })).toMatchInlineSnapshot(`
      "aabbbbaaaaaa
      acccccccccca
      --
      a: border.normal on surface.raised
      b: text.secondary on surface.raised bold
      c: text.primary on surface.raised"
    `);
  });

  it('uses ASCII glyphs at tier 0', () => {
    const ui = renderUi(h(Box, { width: 6, height: 3, border: 'rounded' }), { width: 6, height: 3, tier: 0 });
    expect(ui.lines()).toEqual(['+----+', '|    |', '+----+']);
  });

  it('applies text attributes', () => {
    const ui = renderUi(h(Box, null, h(Text, { bold: true, italic: true, underline: true }, 'x'), h(Text, { dim: true, inverse: true, strike: true }, 'y')), { width: 4, height: 1 });
    const a = ui.cell(0, 0).attrs;
    const b = ui.cell(1, 0).attrs;
    expect(a & Attr.Bold).toBeTruthy();
    expect(a & Attr.Italic).toBeTruthy();
    expect(b & Attr.Dim).toBeTruthy();
    expect(b & Attr.Inverse).toBeTruthy();
    expect(b & Attr.Strike).toBeTruthy();
  });

  it('draws wide characters across two cells', () => {
    const ui = renderUi(h(Text, null, '漢字ok'), { width: 8, height: 1 });
    expect(ui.lines()).toEqual(['漢字ok']);
    expect(ui.find('ok')).toEqual({ x: 4, y: 0 });
  });

  it('repaints only damage and reports no change when idle', () => {
    const ui = renderUi(h(Text, null, 'static'), { width: 10, height: 2 });
    expect(ui.paint().changed).toBe(false);
    ui.render(h(Text, null, 'changed'));
    expect(ui.paint().changed).toBe(true);
    expect(ui.paint().changed).toBe(false);
    expect(ui.lines()[0]).toBe('changed');
  });

  it('clears what a removed node drew', () => {
    const ui = renderUi(h(Column, null, h(Text, null, 'one'), h(Text, null, 'two')), { width: 10, height: 2 });
    ui.render(h(Column, null, h(Text, null, 'one')));
    expect(ui.lines()).toEqual(['one', '']);
  });

  // Regression (SH-21): React gives every element of a re-rendered component a new props object, and
  // each one damaged its whole box, so any state change repainted the screen (48 of 48 rows at 160×48).
  it('repaints nothing when a re-render changes no painted prop (new handlers, equal styles)', () => {
    const tree = (): ReturnType<typeof h> =>
      h(Column, { width: '100%', height: '100%', keymap: { context: 'k', actions: [], bindings: [] }, onAction: () => false }, h(Box, { hoverStyle: { bold: true }, onClick: () => undefined }, h(Text, { fg: 'text.muted' }, 'one')), h(Text, null, 'two'));
    const ui = renderUi(tree(), { width: 10, height: 3 });
    ui.surface.storage.damage.reset();
    ui.render(tree());
    expect(ui.root.dirty).toBe(true);
    expect(ui.paint().changed).toBe(false);
    expect(ui.surface.storage.damage.any).toBe(false);
  });

  it('repaints only the node whose painted prop changed', () => {
    const tree = (bold: boolean): ReturnType<typeof h> => h(Column, { width: '100%', height: '100%' }, h(Text, null, 'one'), h(Text, { bold }, 'two'), h(Text, null, 'three'));
    const ui = renderUi(tree(false), { width: 10, height: 3 });
    ui.surface.storage.damage.reset();
    ui.render(tree(true));
    expect(ui.paint().changed).toBe(true);
    const d = ui.surface.storage.damage;
    expect([0, 1, 2].map((y) => d.end[y]! > d.start[y]! && d.start[y]! >= 0)).toEqual([false, true, false]);
    expect(ui.cell(0, 1).attrs & Attr.Bold).toBeTruthy();
    // A style a box passes down repaints the text inside it; a prop that goes away counts too.
    const boxed = (fg?: 'status.danger'): ReturnType<typeof h> => h(Box, { width: 6, height: 1, ...(fg !== undefined ? { fg } : {}) }, h(Text, null, 'x'));
    const b = renderUi(boxed('status.danger'), { width: 6, height: 1 });
    const red = b.cell(0, 0).fg;
    b.render(boxed());
    expect(b.cell(0, 0).fg).not.toBe(red);
  });

  it('repaints a node that moved in front of its sibling without changing place', () => {
    const at = { position: 'absolute', top: 0, left: 0, width: 3, height: 1 } as const;
    const a = h(Box, { key: 'a', ...at, bg: 'surface.raised' }, h(Text, null, 'AAA'));
    const b = h(Box, { key: 'b', ...at, bg: 'surface.raised' }, h(Text, null, 'BBB'));
    const ui = renderUi(h(Box, { width: 3, height: 1 }, a, b), { width: 3, height: 1 });
    expect(ui.lines()).toEqual(['BBB']);
    ui.render(h(Box, { width: 3, height: 1 }, b, a));
    expect(ui.lines()).toEqual(['AAA']);
  });

  it('repaints everything after a theme change', () => {
    const ui = renderUi(h(Text, null, 'x'), { width: 4, height: 1 });
    const before = ui.cell(0, 0).bg;
    ui.setTheme(builtinTheme('gameboy').tokens);
    expect(ui.paint().changed).toBe(true);
    expect(ui.cell(0, 0).bg).not.toBe(before);
  });
});

describe('slots', () => {
  const layout = (extra?: unknown) =>
    h(Column, { width: '100%', height: '100%' }, h(Text, null, 'header'), h(Slot, { slot: 'game', flexGrow: 1, placeholder: { text: 'loading' } }), extra as never);

  it('never paints inside a slot after its placeholder', () => {
    const ui = renderUi(layout(), { width: 12, height: 5, slotOwner: fillHash });
    expect(ui.lines()).toEqual(['header', '############', '############', '############', '############']);
    ui.render(layout(h(Box, { key: 'x', position: 'absolute', top: 0, left: 8 }, h(Text, null, 'hey'))));
    ui.paint();
    expect(ui.lines()[1]).toBe('############');
    expect(ui.lines()[0]).toBe('header  hey');
  });

  it('paints the placeholder once, then reports the slot only when it moves', () => {
    const ui = renderUi(layout(), { width: 12, height: 5 });
    expect(ui.text()).toContain('loading');
    const first = ui.paint();
    expect(first.changed).toBe(false);
    expect(first.damagedSlots.size).toBe(0);
    ui.resize(14, 6);
    const moved = ui.paint();
    expect(moved.damagedSlots.has('game')).toBe(true);
    expect(moved.slots.get('game')).toEqual({ x: 0, y: 1, width: 14, height: 5 });
  });

  // The slot's owner painted; a re-render with an equal placeholder must not paint over its frame
  // (a preview demo would flash its placeholder until its next tick).
  it('leaves the owner’s cells alone when a re-render passes an equal placeholder', () => {
    const ui = renderUi(layout(), { width: 12, height: 5 });
    const rect = ui.paint().slots.get('game')!;
    fillHash('game', ui.surface.view(rect));
    ui.render(layout());
    const again = ui.paint();
    expect(again.damagedSlots.size).toBe(0);
    expect(ui.lines().slice(1)).toEqual(['############', '############', '############', '############']);
    // A different placeholder is painted, and the owner is told.
    ui.render(h(Column, { width: '100%', height: '100%' }, h(Text, null, 'header'), h(Slot, { slot: 'game', flexGrow: 1, placeholder: { text: 'paused' } })));
    expect(ui.paint().damagedSlots.has('game')).toBe(true);
    expect(ui.text()).toContain('paused');
    expect(ui.text()).not.toContain('#');
  });

  // Nobody but the UI can wipe what an overlay drew inside a slot whose owner has no frame yet (a
  // game still loading): the placeholder comes back when the overlay closes.
  it('wipes what an overlay left in a slot when it closes, with or without an owner', () => {
    const placeholder = { text: 'loading' };
    const tree = (extra?: unknown): ReturnType<typeof h> => h(Column, { width: '100%', height: '100%' }, h(Text, null, 'header'), h(Slot, { slot: 'game', flexGrow: 1, placeholder }), extra as never);
    const toast = h(Portal, { key: 'p' }, h(Box, { layer: 'overlay', position: 'absolute', right: 0, bottom: 0, bg: 'surface.overlay' }, h(Text, null, 'TOAST')));
    const ui = renderUi(tree(toast), { width: 12, height: 5 });
    expect(ui.lines()[4]).toBe('       TOAST');
    ui.render(tree());
    const closed = ui.paint();
    expect(closed.damagedSlots.has('game')).toBe(true);
    expect(ui.text()).not.toContain('TOAST');
    expect(ui.text()).toContain('loading');
    // Later re-renders leave the slot alone again.
    ui.render(tree());
    expect(ui.paint().damagedSlots.size).toBe(0);
  });

  it('keeps overlays above slots with paintOverlays', () => {
    const toast = h(Portal, { key: 'p' }, h(Box, { layer: 'overlay', position: 'absolute', right: 0, bottom: 0, bg: 'surface.overlay' }, h(Text, null, 'TOAST')));
    const ui = renderUi(layout(toast), { width: 12, height: 5, slotOwner: fillHash });
    expect(ui.lines()).toEqual(['header', '############', '############', '############', '#######TOAST']);
    expect(ui.root.overlaysOverSlots()).toBe(true);
    // The game repaints its slot every frame; the cached overlay comes back.
    for (let i = 0; i < 3; i++) ui.paint();
    expect(ui.lines()[4]).toBe('#######TOAST');
    // Removing the overlay damages the slot so the game knows to repaint it.
    ui.render(layout());
    const result = ui.root.paint(ui.surface);
    expect(result.damagedSlots.has('game')).toBe(true);
    expect(ui.root.overlaysOverSlots()).toBe(false);
  });

  // CR-07: a command palette over the Games preview lost its left border and rows when its filter
  // shrank the list. Only the rows changed (the damage), but the slot's placeholder wiped the whole
  // slot, and the overlay was repainted inside the damage only: the rest of it inside the slot was
  // gone, and the overlay cache saved the holes for every later frame.
  it('an overlay whose content changes over a slot keeps every cell inside the slot', () => {
    let frame = 0;
    const owner = (_slot: string, view: Surface): void => view.fill({ x: 0, y: 0, width: view.width, height: view.height }, {}, String(frame % 10));
    const tree = (rows: number): ReturnType<typeof h> =>
      h(
        Box,
        { width: '100%', height: '100%', flexDirection: 'row' },
        h(Slot, { slot: 'game', width: 10, height: 10 }),
        h(Text, null, 'list'),
        h(
          Portal,
          { key: 'p' },
          h(
            Box,
            { layer: 'overlay', position: 'absolute', left: 5, top: 1, width: 16, height: 8, border: 'rounded', bg: 'surface.overlay', flexDirection: 'column' },
            ...Array.from({ length: rows }, (_, i) => h(Box, { key: String(i), flexDirection: 'row' }, h(Text, { flexGrow: 1 }, `item${i}`), h(Text, null, 'G'))),
          ),
        ),
      );
    const ui = renderUi(tree(6), { width: 24, height: 10, slotOwner: owner });
    expect(ui.lines()[2]).toBe('00000│item0        G│');
    frame++;
    ui.render(tree(2));
    ui.paint();
    const want = ['11111╭──────────────╮', '11111│item0        G│', '11111│item1        G│', '11111│              │', '11111╰──────────────╯'];
    expect([1, 2, 3, 4, 8].map((y) => ui.lines()[y])).toEqual(want);
    // And every later frame of the owner keeps it (the cache holds the whole overlay).
    frame = 3;
    ui.paint();
    ui.paint();
    expect([1, 2, 3, 4, 8].map((y) => ui.lines()[y])).toEqual(want.map((l) => l.replace('11111', '33333')));
  });

  // The owner's report: leaving a finished game, its page's demo went blank and came back seven
  // times a second while the result toast lay over a corner of it. Every tick of the pond around the
  // slot wiped the slot to its placeholder, and the demo draws on its own clock.
  describe('an owner that draws on its own clock', () => {
    const red = rgb(200, 0, 0);
    const toast = (text: string, right = 0): ReturnType<typeof h> => h(Portal, { key: 'p' }, h(Box, { layer: 'overlay', position: 'absolute', right, bottom: 0, bg: 'surface.overlay' }, h(Text, null, text)));
    /** A picture behind everything (the pond) with the slot on it. */
    const tree = (rev: number, extra?: unknown): ReturnType<typeof h> =>
      h(Box, { width: '100%', height: '100%' }, h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, rev, draw: (p) => p.fill(red) }), h(Slot, { slot: 'game', position: 'absolute', left: 0, top: 1, width: 12, height: 3, placeholder: { text: 'loading' } }), extra as never);
    const own = (ui: ReturnType<typeof renderUi>, glyph: string): void => {
      const r = ui.root.slots().get('game')!;
      ui.surface.view(r).fill({ x: 0, y: 0, width: r.width, height: r.height }, {}, glyph);
      ui.root.paintOverlays(ui.surface);
    };
    /** The slot's rows as they are on the surface now (no paint of their own). */
    const rows = (ui: ReturnType<typeof renderUi>): string[] => [1, 2, 3].map((y) => Array.from({ length: 12 }, (_, x) => ui.surface.cellAt(x, y)!.glyph).join(''));

    it('keeps its picture while the UI around it moves under a toast', () => {
      const ui = renderUi(tree(0, toast('TOAST')), { width: 12, height: 4 });
      own(ui, '#');
      expect(rows(ui)).toEqual(['############', '############', '#######TOAST']);
      for (let rev = 1; rev < 4; rev++) {
        ui.render(tree(rev, toast('TOAST')));
        const paint = ui.root.paint(ui.surface);
        expect(rows(ui)).toEqual(['############', '############', '#######TOAST']);
        // Nothing of the owner's is lost, so it is not asked for another frame.
        expect(paint.damagedSlots.size).toBe(0);
      }
    });

    it('is back at once where a toast closed, moved or got shorter, with its latest frame', () => {
      const ui = renderUi(tree(0, toast('TOAST')), { width: 12, height: 4 });
      own(ui, '#');
      own(ui, '+');
      ui.render(tree(0, toast('HI')));
      ui.root.paint(ui.surface);
      expect(rows(ui)).toEqual(['++++++++++++', '++++++++++++', '++++++++++HI']);
      ui.render(tree(0, toast('HI', 4)));
      expect(ui.root.paint(ui.surface).damagedSlots.has('game')).toBe(true);
      expect(rows(ui)).toEqual(['++++++++++++', '++++++++++++', '++++++HI++++']);
      own(ui, '-');
      ui.render(tree(0));
      expect(ui.root.paint(ui.surface).damagedSlots.has('game')).toBe(true);
      expect(rows(ui)).toEqual(['------------', '------------', '------------']);
    });

    it('is back undimmed when a dialog with a scrim closes, also where it painted under the scrim', () => {
      const dialog = h(Portal, { key: 'm' }, h(Box, { layer: 'overlay', scrim: true, position: 'absolute', width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }, h(Box, { bg: 'surface.overlay' }, h(Text, null, 'OK?'))));
      const ui = renderUi(tree(0), { width: 12, height: 4 });
      own(ui, '#');
      const before = ui.cell(0, 1);
      ui.render(tree(0, dialog));
      ui.root.paint(ui.surface);
      expect(ui.cell(0, 1).attrs & Attr.Dim).toBeTruthy();
      // A frame of the owner that paints one row only.
      ui.surface.view(ui.root.slots().get('game')!).fill({ x: 0, y: 0, width: 12, height: 1 }, {}, '+');
      ui.root.paintOverlays(ui.surface);
      ui.render(tree(1, dialog));
      ui.root.paint(ui.surface);
      ui.render(tree(1));
      ui.root.paint(ui.surface);
      expect(rows(ui)).toEqual(['++++++++++++', '############', '############']);
      expect(ui.cell(0, 2)).toEqual({ ...before, char: '#' });
      expect(ui.cell(0, 1).attrs & Attr.Dim).toBeFalsy();
    });

    it('a slot that moves with a toast over it leaves nothing behind', () => {
      const at = (top: number, extra?: unknown): ReturnType<typeof h> => h(Box, { width: '100%', height: '100%' }, h(Slot, { slot: 'game', position: 'absolute', left: 0, top, width: 12, height: 2, placeholder: { text: 'loading' } }), extra as never);
      const ui = renderUi(at(0, toast('T')), { width: 12, height: 5 });
      own(ui, '#');
      ui.render(at(3, toast('T')));
      const paint = ui.root.paint(ui.surface);
      expect(paint.damagedSlots.has('game')).toBe(true);
      const all = Array.from({ length: 5 }, (_, y) => Array.from({ length: 12 }, (_u, x) => ui.surface.cellAt(x, y)!.glyph).join('').trimEnd());
      expect(all).toEqual(['', '', '', '  loading', '           T']);
    });
  });

  it('dims slots under a scrim', () => {
    const modal = h(
      Portal,
      { key: 'm' },
      h(Box, { layer: 'overlay', scrim: true, position: 'absolute', width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }, h(Box, { bg: 'surface.overlay' }, h(Text, null, 'OK?'))),
    );
    const ui = renderUi(layout(modal), { width: 12, height: 5, slotOwner: fillHash });
    expect(ui.lines()[2]).toBe('#####OK?####');
    expect(ui.cell(0, 1).attrs & Attr.Dim).toBeTruthy();
    expect(ui.cell(5, 2).attrs & Attr.Dim).toBeFalsy();
    expect(ui.cell(0, 0).attrs & Attr.Dim).toBeTruthy();
  });

  // A dialog's card is a picture: the cache must put it back over a game that draws every frame.
  it('keeps a picture over a slot whose owner repaints it every frame', () => {
    const red = rgb(200, 0, 0);
    const card = h(Portal, { key: 'p' }, h(Box, { layer: 'overlay', position: 'absolute', left: 2, top: 1, width: 4, height: 2 }, h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, rev: 1, draw: (p) => p.fill(red) })));
    const ui = renderUi(layout(card), { width: 12, height: 5, slotOwner: fillHash });
    for (let i = 0; i < 3; i++) {
      ui.paint();
      for (let y = 1; y <= 2; y++) for (let x = 2; x < 6; x++) expect(ui.surface.pixelAt(x, 2 * y), `${x},${y} frame ${i}`).toBe(red);
      expect(ui.lines()[1]!.startsWith('##')).toBe(true);
      expect(ui.lines()[1]!.slice(6)).toBe('######');
    }
  });
});

describe('dimming', () => {
  const [red, blue, scrim] = [rgb(200, 0, 0), rgb(0, 0, 200), rgb(0, 0, 0)];
  const surface = (): Surface => {
    const ui = renderUi(h(Box, null), { width: 8, height: 3 });
    ui.surface.fill({ x: 0, y: 0, width: 8, height: 3 }, { fg: red, bg: blue }, 'a');
    ui.surface.fill({ x: 4, y: 0, width: 4, height: 3 }, { fg: red, bg: blue }, '▀');
    return ui.surface;
  };

  // Dim fades only the foreground: on a half block that is the upper of its two pixels.
  it('pulls both pixels of a half block alike and leaves Dim to letters; doing it again changes nothing', () => {
    const root = surface();
    const view = surface().view({ x: 0, y: 0, width: 8, height: 3 });
    for (const [name, target] of [['root', root], ['view', view]] as const) {
      dimCells(target, 0, 0, 8, 3, scrim);
      const letter = target.cellAt(1, 1)!;
      const picture = target.cellAt(5, 1)!;
      expect(letter.attrs & Attr.Dim, name).toBeTruthy();
      expect(picture.attrs & Attr.Dim, name).toBeFalsy();
      expect(picture.fg, name).toBe(letter.fg);
      expect(picture.bg, name).toBe(letter.bg);
      expect(picture.fg, name).not.toBe(red);
      dimCells(target, 0, 0, 8, 3, scrim);
      expect(target.cellAt(1, 1), name).toEqual(letter);
      expect(target.cellAt(5, 1), name).toEqual(picture);
      // What its owner repaints is dimmed once more.
      target.fill({ x: 5, y: 1, width: 1, height: 1 }, { fg: red, bg: blue }, '▀');
      dimCells(target, 0, 0, 8, 3, scrim);
      expect(target.cellAt(5, 1), name).toEqual(picture);
    }
    // The same cells on a view as on the root.
    for (let x = 0; x < 8; x++) expect(view.cellAt(x, 1)).toEqual(root.cellAt(x, 1));
  });

  it('without colours to pull, everything gets Dim', () => {
    const target = surface();
    dimCells(target, 0, 0, 8, 3);
    for (const x of [1, 5]) expect(target.cellAt(x, 1)!.attrs & Attr.Dim).toBeTruthy();
    expect(target.cellAt(5, 1)!.fg).toBe(red);
  });

  it('a painter draws on a view as on the root, inside the view only', () => {
    const root = surface();
    const painter = new PixelPainter();
    const view = root.view({ x: 2, y: 1, width: 4, height: 1 });
    painter.load(view, 1, 0, 6, 1);
    // What was there reads back: an upper half block, then nothing past the view.
    expect(painter.get(1, 0)).toBe(red);
    expect(painter.get(1, 1)).toBe(blue);
    painter.fill(scrim);
    painter.flush(view, 1, 0, { x0: 0, y0: 0, x1: 4, y1: 1 });
    const black = (x: number, y: number): boolean => root.pixelAt(x, 2 * y) === scrim && root.pixelAt(x, 2 * y + 1) === scrim;
    expect(Array.from({ length: 8 }, (_, x) => black(x, 1))).toEqual([false, false, false, true, true, true, false, false]);
    expect([0, 2].some((y) => Array.from({ length: 8 }, (_, x) => black(x, y)).some(Boolean))).toBe(false);
  });
});
