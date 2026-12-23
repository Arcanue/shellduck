import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { Column, Text, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import { Grid, gridColumns } from './grid.js';
import { List, followSelection } from './list.js';
import { Shelf, Tabs, type TabItem } from './tabs.js';

const NAMES = Array.from({ length: 50 }, (_, i) => `item ${i}`);

function TestList(props: { items?: readonly string[]; height?: number; onActivate?: (i: number) => void }): ReactElement {
  const [selected, setSelected] = useState(0);
  return h(List<string>, {
    items: props.items ?? NAMES,
    selected,
    onSelect: setSelected,
    renderItem: (s: string) => s,
    getKey: (s: string) => s,
    height: props.height ?? 5,
    autoFocus: true,
    ...(props.onActivate !== undefined ? { onActivate: props.onActivate } : {}),
  });
}

describe('List', () => {
  it('renders only the visible rows (virtualised)', () => {
    const ui = renderUi(h(TestList, {}), { width: 20, height: 5 });
    expect(ui.lines()[0]).toMatch(/^▌item 0/);
    expect(ui.lines()[4]).toMatch(/^ item 4/);
    let rows = 0;
    const count = (n: typeof ui.root.container): void => {
      if (n.kind === 'raw' && String(n.text).startsWith('item ')) rows++;
      for (const c of n.children) count(c);
    };
    count(ui.root.container);
    expect(rows).toBe(5);
  });

  it('moves the selection with keys and keeps it in view', () => {
    const ui = renderUi(h(TestList, {}), { width: 20, height: 5 });
    for (let i = 0; i < 6; i++) ui.key('down');
    expect(ui.lines()[4]).toMatch(/^▌item 6/);
    ui.key('end');
    expect(ui.lines()[4]).toMatch(/^▌item 49/);
    ui.key('home');
    expect(ui.lines()[0]).toMatch(/^▌item 0/);
    ui.key('pgdn');
    expect(ui.text()).toContain('▌item 4');
  });

  it('scrolls with the wheel without moving the selection', () => {
    const ui = renderUi(h(TestList, {}), { width: 20, height: 5 });
    ui.wheel(3, 2, 'down');
    expect(ui.lines()[0]).toMatch(/^ item 3/);
    expect(ui.text()).not.toContain('▌');
  });

  it('selects on click and activates on double click or Enter', () => {
    const activated: number[] = [];
    const ui = renderUi(h(TestList, { onActivate: (i) => activated.push(i) }), { width: 20, height: 5 });
    ui.click(3, 2);
    expect(ui.lines()[2]).toMatch(/^▌item 2/);
    ui.doubleClick(3, 3);
    ui.key('enter');
    expect(activated).toEqual([3, 3]);
  });

  it('keeps the selected item selected when items are inserted above it', () => {
    function Moving(props: { items: readonly string[] }): ReactElement {
      const [selected, setSelected] = useState(1);
      return h(List<string>, { items: props.items, selected, onSelect: setSelected, renderItem: (s: string) => s, getKey: (s: string) => s, height: 4 });
    }
    const ui = renderUi(h(Moving, { items: ['a', 'b', 'c'] }), { width: 10, height: 4 });
    expect(ui.text()).toContain('▌b');
    ui.render(h(Moving, { items: ['new', 'a', 'b', 'c'] }));
    expect(ui.text()).toContain('▌b');
  });

  it('moves with keys and clicks when the parent rebuilds its items every render (selection by key)', () => {
    // Like the Games picker: a fresh filtered array each render, the index derived from a stored key.
    function Rebuilt(): ReactElement {
      const [key, setKey] = useState('b');
      const items = ['a', 'b', 'c', 'd'].filter(() => true);
      const at = items.indexOf(key);
      return h(List<string>, { items, selected: at >= 0 ? at : 0, onSelect: (i: number) => setKey(items[i]!), renderItem: (s: string) => s, getKey: (s: string) => s, height: 4, autoFocus: true });
    }
    const ui = renderUi(h(Rebuilt, {}), { width: 10, height: 4 });
    expect(ui.text()).toContain('▌b');
    ui.key('down');
    expect(ui.text()).toContain('▌c');
    ui.key('up');
    ui.key('up');
    expect(ui.text()).toContain('▌a');
    ui.click(1, 3);
    expect(ui.text()).toContain('▌d');
  });

  it('shows the empty text', () => {
    const ui = renderUi(h(List<string>, { items: [], selected: 0, onSelect: () => undefined, renderItem: (s: string) => s, emptyText: 'Nothing here', height: 3 }), { width: 20, height: 3 });
    expect(ui.text()).toBe('Nothing here');
  });

  // Regression (SH-22): the empty Sessions explanation was cut at the end of its first row.
  it('wraps a long empty text over the rows it has', () => {
    const text = 'No sessions yet. Start Claude Code or Codex with the Shellduck plugin and they show up here.';
    const ui = renderUi(h(List<string>, { items: [], selected: 0, onSelect: () => undefined, renderItem: (s: string) => s, emptyText: text, height: 5 }), { width: 30, height: 5 });
    expect(ui.lines().join(' ').replace(/\s+/g, ' ').trim()).toBe(text);
  });

  it('follows the selection with the smallest scroll', () => {
    expect(followSelection(0, 3, 5, 50)).toBe(0);
    expect(followSelection(0, 7, 5, 50)).toBe(3);
    expect(followSelection(10, 4, 5, 50)).toBe(4);
    expect(followSelection(0, -1, 5, 50)).toBe(0);
  });
});

describe('Grid', () => {
  function TestGrid(): ReactElement {
    const [selected, setSelected] = useState(0);
    return h(Grid<string>, {
      items: NAMES.slice(0, 10),
      selected,
      onSelect: setSelected,
      renderCell: (s: string, st) => h(Text, { fg: st.selected ? 'accent.primary' : 'text.primary' }, st.selected ? `>${s}` : s),
      cellWidth: 9,
      cellHeight: 1,
      autoFocus: true,
      height: 3,
    });
  }

  it('fits columns to the width and moves in two dimensions', () => {
    expect(gridColumns(30, 9, 1)).toBe(3);
    expect(gridColumns(5, 9, 1)).toBe(1);
    const ui = renderUi(h(TestGrid, null), { width: 30, height: 3 });
    expect(ui.lines()[0]).toMatch(/^>item 0/);
    ui.key('right');
    ui.key('down');
    expect(ui.lines()[1]).toContain('>item 4');
    ui.key('down');
    ui.key('down');
    expect(ui.text()).toContain('>item 9'.slice(0, 7));
  });
});

describe('Tabs and Shelf', () => {
  const TABS: TabItem[] = [
    { id: 'games', label: 'Games', hotkey: '1' },
    { id: 'sessions', label: 'Sessions', hotkey: '2', badge: 3 },
    { id: 'settings', label: 'Settings', hotkey: '3' },
  ];

  function TestTabs(props: { passive?: boolean }): ReactElement {
    const [active, setActive] = useState('games');
    return h(Column, null, h(Tabs, { items: TABS, active, onChange: setActive, autoFocus: true, ...(props.passive === true ? { passive: true } : {}) }), h(Text, null, `on ${active}`));
  }

  it('switches with arrows and clicks', () => {
    const ui = renderUi(h(TestTabs, {}), { width: 50, height: 2 });
    expect(ui.lines()[0]).toBe(' 1 Games   2 Sessions 3   3 Settings');
    ui.key('right');
    expect(ui.lines()[1]).toBe('on sessions');
    const at = ui.find('Settings')!;
    ui.click(at.x, at.y);
    expect(ui.lines()[1]).toBe('on settings');
  });

  it('can be passive (not focusable, clicks still work)', () => {
    const ui = renderUi(h(TestTabs, { passive: true }), { width: 50, height: 2 });
    expect(ui.root.focused()).toBeUndefined();
    const at = ui.find('Sessions')!;
    ui.click(at.x, at.y);
    expect(ui.lines()[1]).toBe('on sessions');
  });

  it('scrolls the shelf to keep the active chip visible', () => {
    const many: TabItem[] = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, label: `Cat${i}` }));
    function TestShelf(): ReactElement {
      const [active, setActive] = useState('c0');
      return h(Shelf, { items: many, active, onChange: setActive, autoFocus: true });
    }
    const ui = renderUi(h(TestShelf, null), { width: 30, height: 1 });
    expect(ui.lines()[0]).toMatch(/^ Cat0 /);
    expect(ui.lines()[0]).toMatch(/▶$/);
    for (let i = 0; i < 8; i++) ui.key('right');
    expect(ui.lines()[0]).toMatch(/^◀/);
    expect(ui.lines()[0]).toContain('Cat8');
  });
});
