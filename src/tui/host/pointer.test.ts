import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { Attr } from '../../engine/contracts/index.js';
import type { UiPointerEvent } from '../../hub/contracts/index.js';
import { Box, Column, Scroll, Slot, Text, h } from '../components/primitives.js';
import { Portal } from '../components/portal.js';
import { renderUi } from '../testing/render.js';

const row = (id: string, extra: Record<string, unknown> = {}): ReactElement =>
  h(Box, { key: id, focusId: id, focusable: true, width: 6, height: 1, hoverStyle: { bold: true }, ...extra }, h(Text, null, id));

describe('pointer', () => {
  it('highlights on hover without selecting', () => {
    const ui = renderUi(h(Column, null, row('a', { autoFocus: true }), row('b')), { width: 8, height: 2 });
    expect(ui.root.wantsHover()).toBe(true);
    ui.move(1, 1);
    expect(ui.cell(0, 1).attrs & Attr.Bold).toBeTruthy();
    expect(ui.root.focused()).toBe('a');
    ui.move(7, 1);
    expect(ui.cell(0, 1).attrs & Attr.Bold).toBeFalsy();
  });

  it('fires enter and leave', () => {
    const log: string[] = [];
    const ui = renderUi(row('a', { onPointerEnter: () => log.push('enter'), onPointerLeave: () => log.push('leave') }), { width: 8, height: 2 });
    ui.move(0, 0);
    ui.move(1, 0);
    ui.move(0, 1);
    expect(log).toEqual(['enter', 'leave']);
  });

  it('focuses on press and clicks with local coordinates', () => {
    const clicks: UiPointerEvent[] = [];
    const ui = renderUi(h(Column, null, row('a'), row('b', { onClick: (e: UiPointerEvent) => clicks.push(e) })), { width: 8, height: 2 });
    ui.click(3, 1);
    expect(ui.root.focused()).toBe('b');
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toEqual(expect.objectContaining({ x: 3, y: 1, localX: 3, localY: 0, clickCount: 1, button: 'left' }));
  });

  it('activates on double click', () => {
    const log: string[] = [];
    const ui = renderUi(row('a', { onClick: () => log.push('click'), onDoubleClick: () => log.push('double') }), { width: 8, height: 1 });
    ui.doubleClick(2, 0);
    // Like the DOM: each click, then the double click.
    expect(log).toEqual(['click', 'click', 'double']);
  });

  it('a double click whose first half opened another page does nothing there; the next click does', () => {
    const log: string[] = [];
    function Pages(): ReactElement {
      const [page, setPage] = useState('list');
      const at = (id: string): ReactElement => row(id, { key: `${page}-${id}`, onClick: () => (log.push(`${page}-${id}`), page === 'list' && setPage('game')) });
      return h(Column, null, page === 'game' ? row('play', { key: 'play', autoFocus: true }) : at('other'), at('b'));
    }
    const ui = renderUi(h(Pages, null), { width: 8, height: 2 });
    ui.doubleClick(2, 1);
    expect(log).toEqual(['list-b']);
    // It did not take the focus either.
    expect(ui.root.focused()).toBe('play');
    ui.click(2, 1);
    expect(log).toEqual(['list-b', 'game-b']);
  });

  it('fast clicks on one element all count', () => {
    let n = 0;
    function Counter(): ReactElement {
      const [value, set] = useState(0);
      return h(Box, { focusId: 'more', focusable: true, width: 6, height: 1, onClick: () => (n++, set((v) => v + 1)) }, h(Text, { key: value }, String(value)));
    }
    const ui = renderUi(h(Counter, null), { width: 8, height: 1 });
    for (let i = 0; i < 5; i++) ui.click(1, 0);
    expect(n).toBe(5);
  });

  it('bubbles clicks until stopped', () => {
    const log: string[] = [];
    const ui = renderUi(
      h(Box, { onClick: () => log.push('outer') }, h(Box, { onClick: (e: UiPointerEvent) => (log.push('inner'), e.stopPropagation()), width: 3, height: 1, bg: 'surface.raised' }), h(Box, { width: 3, height: 1, bg: 'surface.raised' })),
      { width: 6, height: 1 },
    );
    ui.click(1, 0);
    ui.click(4, 0);
    expect(log).toEqual(['inner', 'outer']);
  });

  it('goes back on right click when nothing takes it', () => {
    const ui = renderUi(row('a', { autoFocus: true }), { width: 8, height: 1 });
    ui.click(1, 0, 'right');
    expect(ui.unhandled).toEqual(['nav.back']);
  });

  it('fires a clicked element’s action through the chain', () => {
    const ui = renderUi(h(Box, { action: 'app.help', bg: 'surface.raised', width: 4, height: 1 }), { width: 8, height: 1 });
    const r = ui.click(1, 0);
    expect(r.actions).toEqual(['app.help']);
    expect(ui.unhandled).toEqual(['app.help']);
  });

  it('scrolls the scroll container under the wheel', () => {
    function List(): ReactElement {
      const [offset, setOffset] = useState(0);
      return h(Scroll, { offset, onScroll: setOffset, height: 3, width: 10 }, ...Array.from({ length: 20 }, (_, i) => h(Text, { key: i }, `row ${i}`)));
    }
    const ui = renderUi(h(List, null), { width: 10, height: 3 });
    ui.wheel(2, 1, 'down');
    expect(ui.lines()[0]).toMatch(/^row 3/);
    ui.wheel(2, 1, 'down', 10);
    expect(ui.lines()[0]).toMatch(/^row 17/);
    ui.wheel(2, 1, 'up', 2);
    expect(ui.lines()[0]).toMatch(/^row 11/);
  });

  it('captures a drag on the pressed element', () => {
    const moves: number[] = [];
    let up = -1;
    const ui = renderUi(
      h(Box, { width: 10, height: 1 }, h(Box, { width: 2, height: 1, bg: 'surface.raised', onPointerMove: (e: UiPointerEvent) => void moves.push(e.x), onPointerUp: (e: UiPointerEvent) => void (up = e.x) })),
      { width: 10, height: 1 },
    );
    ui.drag(0, 0, 5, 0);
    expect(moves).toEqual([1, 2, 3, 4, 5]);
    expect(up).toBe(5);
  });

  it('blocks everything under a scrim and keeps clicks inside a focus scope', () => {
    const log: string[] = [];
    function App(props: { open: boolean }): ReactElement {
      return h(
        Column,
        { width: '100%', height: '100%' },
        row('under', { onClick: () => log.push('under') }),
        props.open
          ? h(
              Portal,
              null,
              h(
                Box,
                { layer: 'overlay', scrim: true, position: 'absolute', width: '100%', height: '100%', onClick: () => log.push('scrim') },
                h(Box, { focusScope: true, position: 'absolute', top: 2, left: 0, bg: 'surface.overlay', onClick: (e: UiPointerEvent) => e.stopPropagation() }, row('in', { onClick: () => log.push('in') })),
              ),
            )
          : null,
      );
    }
    const ui = renderUi(h(App, { open: true }), { width: 10, height: 4 });
    // The backdrop takes the click (dialogs close on it); 'under' never sees one.
    ui.click(1, 0);
    ui.click(1, 2);
    expect(log).toEqual(['scrim', 'in']);
    expect(ui.root.hitTest(1, 2)).toEqual({ focusId: 'in' });
    expect(ui.root.focused()).toBe('in');
  });

  it('reports slots in hit tests', () => {
    const ui = renderUi(h(Column, { width: '100%', height: '100%' }, row('a'), h(Slot, { slot: 'game', flexGrow: 1 })), { width: 10, height: 4 });
    expect(ui.root.hitTest(3, 2)).toEqual({ slot: 'game' });
    expect(ui.root.hitTest(1, 0)).toEqual({ focusId: 'a' });
  });

  it('clears hover when the terminal loses focus', () => {
    const ui = renderUi(row('a'), { width: 8, height: 1 });
    ui.move(1, 0);
    expect(ui.cell(0, 0).attrs & Attr.Bold).toBeTruthy();
    ui.root.dispatch({ type: 'focus', focused: false, time: 0 });
    expect(ui.cell(0, 0).attrs & Attr.Bold).toBeFalsy();
  });
});
