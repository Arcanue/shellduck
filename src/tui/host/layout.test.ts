import { describe, expect, it } from 'vitest';

import { Box, Column, Scroll, Slot, Text, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import type { UiNode } from './node.js';

/** The rect of the first node with `focusId` (layout results, root cells). */
function rectOf(root: UiNode, id: string): { x: number; y: number; width: number; height: number } | undefined {
  if (root.props.focusId === id) return { x: root.x, y: root.y, width: root.width, height: root.height };
  for (const c of root.children) {
    const r = rectOf(c, id);
    if (r !== undefined) return r;
  }
  return undefined;
}

describe('layout', () => {
  it('lays boxes out in a row by default, columns on request', () => {
    const ui = renderUi(
      h(Column, { width: 20 }, h(Box, null, h(Text, null, 'a'), h(Text, null, 'b')), h(Text, null, 'c')),
      { width: 20, height: 3 },
    );
    expect(ui.lines()).toEqual(['ab', 'c', '']);
  });

  it('grows, shrinks, pads and gaps', () => {
    const ui = renderUi(
      h(
        Box,
        { width: 30, height: 3, padding: 1, columnGap: 2 },
        h(Box, { width: 4, focusId: 'fixed' }),
        h(Box, { flexGrow: 1, focusId: 'grow' }),
        h(Box, { flexGrow: 2, focusId: 'grow2' }),
      ),
      { width: 30, height: 3 },
    );
    const root = ui.root.container;
    expect(rectOf(root, 'fixed')).toEqual({ x: 1, y: 1, width: 4, height: 1 });
    // 20 free cells split 1:2 (Yoga rounds edges to the cell grid, so widths add up exactly).
    const grow = rectOf(root, 'grow')!;
    const grow2 = rectOf(root, 'grow2')!;
    expect(grow.x).toBe(7);
    expect(grow2.x).toBe(grow.x + grow.width + 2);
    expect(grow.width + grow2.width).toBe(20);
    expect(grow2.x + grow2.width).toBe(29);
  });

  it('resolves percentages and borders', () => {
    const ui = renderUi(h(Box, { width: '50%', height: '100%', border: 'single', focusId: 'half' }, h(Box, { flexGrow: 1, focusId: 'inner' })), { width: 40, height: 10 });
    expect(rectOf(ui.root.container, 'half')).toEqual({ x: 0, y: 0, width: 20, height: 10 });
    expect(rectOf(ui.root.container, 'inner')).toEqual({ x: 1, y: 1, width: 18, height: 8 });
  });

  it('positions absolute boxes against their parent', () => {
    const ui = renderUi(h(Box, { width: 20, height: 5 }, h(Box, { position: 'absolute', right: 1, bottom: 1, width: 3, height: 1, focusId: 'abs' })), { width: 20, height: 5 });
    expect(rectOf(ui.root.container, 'abs')).toEqual({ x: 16, y: 3, width: 3, height: 1 });
  });

  it('hides display: none subtrees', () => {
    const ui = renderUi(h(Column, null, h(Text, null, 'one'), h(Box, { display: 'none' }, h(Text, null, 'two')), h(Text, null, 'three')), { width: 10, height: 3 });
    expect(ui.lines()).toEqual(['one', 'three', '']);
  });

  it('re-lays out on resize', () => {
    const ui = renderUi(h(Box, { width: '100%', height: '100%', focusId: 'all' }), { width: 20, height: 5 });
    ui.resize(30, 7);
    ui.paint();
    expect(rectOf(ui.root.container, 'all')).toEqual({ x: 0, y: 0, width: 30, height: 7 });
  });

  it('clips children of overflow: hidden boxes', () => {
    const ui = renderUi(h(Box, { width: 5, height: 1, overflow: 'hidden' }, h(Text, { wrap: 'clip', flexShrink: 0 }, 'abcdefgh')), { width: 10, height: 1 });
    expect(ui.text()).toBe('abcde');
  });

  it('scrolls content and clamps the offset', () => {
    const lines = Array.from({ length: 10 }, (_, i) => h(Text, { key: i }, `line ${i}`));
    const ui = renderUi(h(Scroll, { offset: 3, onScroll: () => undefined, height: 4, width: 12 }, ...lines), { width: 12, height: 4 });
    // Thumb: 4 of 10 rows visible, offset 3 of 6 → rows 1–2 of the track.
    expect(ui.lines()).toEqual(['line 3     │', 'line 4     ┃', 'line 5     ┃', 'line 6     │']);
    ui.render(h(Scroll, { offset: 99, onScroll: () => undefined, height: 4, width: 12, scrollbar: false }, ...lines));
    expect(ui.lines()).toEqual(['line 6', 'line 7', 'line 8', 'line 9']);
  });

  it('never squeezes column rows below their content (CSS min-height: auto)', () => {
    const lines = Array.from({ length: 20 }, (_, i) => h(Text, { key: i }, `s${i}`));
    const tall = (clip: boolean) =>
      h(
        Column,
        { width: '100%', height: '100%' },
        h(Text, null, 'a'),
        h(Box, null, h(Text, null, 'b')),
        h(Box, { flexGrow: 1, ...(clip ? { overflow: 'hidden' as const } : {}) }, h(Scroll, { offset: 0, onScroll: () => undefined, flexGrow: 1, scrollbar: false }, ...lines)),
      );
    // A clipping box gives up height, so the scroll view fits what is left.
    const ui = renderUi(tall(true), { width: 10, height: 6 });
    expect(ui.lines()).toEqual(['a', 'b', 's0', 's1', 's2', 's3']);
    // Without it the content overflows the screen, but 'a' and 'b' keep their rows.
    const over = renderUi(tall(false), { width: 10, height: 6 });
    expect(over.lines().slice(0, 3)).toEqual(['a', 'b', 's0']);
  });

  it('reports slot rects', () => {
    const ui = renderUi(h(Column, { width: '100%', height: '100%' }, h(Text, null, 'title'), h(Slot, { slot: 'game', flexGrow: 1 })), { width: 20, height: 6 });
    expect(ui.root.slots().get('game')).toEqual({ x: 0, y: 1, width: 20, height: 5 });
    expect(ui.paint().slots.get('game')).toEqual({ x: 0, y: 1, width: 20, height: 5 });
  });

  it('calls onLayout when a rect changes', () => {
    const seen: unknown[] = [];
    const ui = renderUi(h(Box, { width: '50%', height: 2, onLayout: (r) => seen.push(r) }), { width: 20, height: 4 });
    ui.resize(40, 4);
    ui.paint();
    ui.paint();
    expect(seen).toEqual([
      { x: 0, y: 0, width: 10, height: 2 },
      { x: 0, y: 0, width: 20, height: 2 },
    ]);
  });

  // Regression (SH-21): a screen kept mounted under display: none got onLayout with yoga's zero rect,
  // re-rendered to that size, and again to its real size when shown: two extra renders per switch.
  it('reports no rect while a node is hidden, and none again when it comes back unchanged', () => {
    const seen: unknown[] = [];
    const tree = (shown: boolean) => h(Column, { width: 20, height: 4 }, h(Column, { display: shown ? 'flex' : 'none' }, h(Box, { height: 2, onLayout: (r) => seen.push(r) }, h(Text, { focusId: 'inner' }, 'hi'))));
    const ui = renderUi(tree(true), { width: 20, height: 4 });
    ui.paint();
    expect(seen).toEqual([{ x: 0, y: 0, width: 20, height: 2 }]);
    const before = rectOf(ui.root.container, 'inner');
    ui.render(tree(false));
    ui.paint();
    expect(seen).toHaveLength(1);
    expect(ui.lines()[0]).toBe('');
    // Hidden over several layouts (its subtree is not walked again), then shown: laid out as before.
    ui.resize(20, 4);
    ui.paint();
    ui.render(tree(true));
    ui.paint();
    expect(ui.lines()[0]).toBe('hi');
    expect(rectOf(ui.root.container, 'inner')).toEqual(before);
    expect(seen).toEqual([
      { x: 0, y: 0, width: 20, height: 2 },
      { x: 0, y: 0, width: 20, height: 2 },
    ]);
  });

  it('lays out a node mounted inside a hidden subtree once the subtree shows', () => {
    const tree = (shown: boolean, child: boolean) => h(Column, { width: 20, height: 4 }, h(Column, { display: shown ? 'flex' : 'none' }, h(Text, null, 'top'), child ? h(Text, { focusId: 'late' }, 'late') : null));
    const ui = renderUi(tree(false, false), { width: 20, height: 4 });
    ui.paint();
    ui.render(tree(false, true));
    ui.paint();
    expect(ui.text()).not.toContain('late');
    ui.render(tree(true, true));
    ui.paint();
    expect(ui.lines().slice(0, 2)).toEqual(['top', 'late']);
    expect(rectOf(ui.root.container, 'late')).toEqual({ x: 0, y: 1, width: 20, height: 1 });
  });
});
