import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import type { ActionId, Keymap } from '../../engine/contracts/index.js';
import { defineKeymap } from '../../engine/input/index.js';
import { Box, Column, Input, Text, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';

const item = (id: string, extra: Record<string, unknown> = {}): ReactElement => h(Box, { key: id, focusId: id, focusable: true, width: 4, height: 1, ...extra }, h(Text, null, id));

describe('focus', () => {
  it('moves with Tab and Shift+Tab in tree order and wraps', () => {
    const ui = renderUi(h(Column, null, item('a'), item('b'), item('c')), { width: 10, height: 3 });
    // With nothing asking for focus, the first focusable gets it.
    expect(ui.root.focused()).toBe('a');
    ui.key('tab');
    ui.key('tab');
    expect(ui.root.focused()).toBe('c');
    ui.key('tab');
    expect(ui.root.focused()).toBe('a');
    ui.key('shift+tab');
    expect(ui.root.focused()).toBe('c');
  });

  it('skips disabled and hidden elements', () => {
    const ui = renderUi(h(Column, null, item('a'), item('b', { disabled: true }), h(Box, { key: 'h', display: 'none' }, item('c')), item('d')), { width: 10, height: 4 });
    ui.key('tab');
    expect(ui.root.focused()).toBe('d');
  });

  it('honours autoFocus and focus(id)', () => {
    const ui = renderUi(h(Column, null, item('a'), item('b', { autoFocus: true })), { width: 10, height: 2 });
    expect(ui.root.focused()).toBe('b');
    expect(ui.root.focus('a')).toBe(true);
    expect(ui.root.focused()).toBe('a');
    expect(ui.root.focus('nope')).toBe(false);
  });

  it('calls onFocus and onBlur', () => {
    const log: string[] = [];
    const ui = renderUi(
      h(Column, null, item('a', { onFocus: () => log.push('+a'), onBlur: () => log.push('-a') }), item('b', { onFocus: () => log.push('+b') })),
      { width: 10, height: 2 },
    );
    ui.key('tab');
    expect(log).toEqual(['+a', '-a', '+b']);
  });

  it('moves spatially with arrows and vim keys', () => {
    const grid = h(
      Column,
      null,
      h(Box, { key: 'r1' }, item('a'), item('b')),
      h(Box, { key: 'r2' }, item('c'), item('d')),
    );
    const ui = renderUi(grid, { width: 10, height: 2 });
    ui.root.focus('a');
    ui.key('right');
    expect(ui.root.focused()).toBe('b');
    ui.key('j');
    expect(ui.root.focused()).toBe('d');
    ui.key('h');
    expect(ui.root.focused()).toBe('c');
    ui.key('up');
    expect(ui.root.focused()).toBe('a');
  });

  it('sideways reaches only what stands beside, not a strip over the whole width', () => {
    const ui = renderUi(h(Column, null, h(Box, { key: 'top', focusId: 'top', focusable: true, width: 20, height: 1 }), h(Box, { key: 'r' }, item('a'), h(Box, { key: 'gap', width: 12 }), item('b'))), { width: 20, height: 2 });
    ui.root.focus('b');
    ui.key('right');
    expect(ui.root.focused()).toBe('b');
    ui.key('left');
    expect(ui.root.focused()).toBe('a');
    ui.key('left');
    expect(ui.root.focused()).toBe('a');
    ui.key('up');
    expect(ui.root.focused()).toBe('top');
    ui.key('right');
    expect(ui.root.focused()).toBe('top');
  });

  it('keeps focus inside a scope and restores it when the scope closes', () => {
    function App(props: { open: boolean }): ReactElement {
      return h(
        Column,
        null,
        item('outside'),
        props.open ? h(Box, { key: 'dlg', focusScope: true }, item('yes', { autoFocus: true }), item('no')) : null,
      );
    }
    const ui = renderUi(h(App, { open: false }), { width: 20, height: 3 });
    ui.root.focus('outside');
    ui.render(h(App, { open: true }));
    expect(ui.root.focused()).toBe('yes');
    ui.key('tab');
    ui.key('tab');
    expect(ui.root.focused()).toBe('yes');
    expect(ui.root.focus('outside')).toBe(false);
    ui.render(h(App, { open: false }));
    expect(ui.root.focused()).toBe('outside');
  });

  it('falls back to a neighbour when the focused element goes away', () => {
    const ui = renderUi(h(Column, null, item('a'), item('b')), { width: 10, height: 2 });
    ui.root.focus('b');
    ui.render(h(Column, null, item('a')));
    expect(ui.root.focused()).toBe('a');
  });
});

describe('keys and actions', () => {
  it('bubbles actions from the focused element to its ancestors', () => {
    const log: string[] = [];
    const ui = renderUi(
      h(
        Box,
        { onAction: (a: ActionId) => void log.push(`outer:${a}`) },
        h(Box, { onAction: (a: ActionId) => (a === 'nav.confirm' ? (log.push('inner'), true) : false) }, item('a', { autoFocus: true })),
      ),
      { width: 10, height: 1 },
    );
    ui.key('enter');
    ui.key('esc');
    expect(log).toEqual(['inner', 'outer:nav.back']);
  });

  it('uses the innermost keymap first and reports unhandled actions', () => {
    const local: Keymap = defineKeymap({ context: 'local', actions: [{ id: 'local.go', label: 'Go', group: 'primary', priority: 1, keys: ['g'] }] });
    const ui = renderUi(h(Box, { keymap: local }, item('a', { autoFocus: true })), { width: 10, height: 1 });
    const r = ui.key('g');
    expect(r.actions).toEqual(['local.go']);
    expect(r.handled).toBe(false);
    expect(ui.unhandled).toEqual(['local.go']);
    expect(ui.root.hints().some((c) => c.action === 'local.go' && c.chip === 'G')).toBe(true);
  });

  it('lets onKey take raw keys before the keymap', () => {
    const seen: string[] = [];
    const ui = renderUi(item('a', { autoFocus: true, onKey: (ev: { key: string }) => (seen.push(ev.key), ev.key === 'x') }), { width: 10, height: 1 });
    expect(ui.key('x').handled).toBe(true);
    ui.key('esc');
    expect(seen).toEqual(['x', 'escape']);
    expect(ui.unhandled).toEqual(['nav.back']);
  });

  it('turns Enter into a click on the focused element, or its own action', () => {
    const log: string[] = [];
    const ui = renderUi(h(Column, null, item('a', { autoFocus: true, onClick: () => log.push('click') }), item('b', { action: 'app.help' })), { width: 10, height: 2 });
    ui.key('enter');
    ui.root.focus('b');
    ui.key('space');
    expect(log).toEqual(['click']);
    expect(ui.unhandled).toEqual(['app.help']);
  });

  it('fires actions programmatically', () => {
    let got = '';
    const ui = renderUi(item('a', { autoFocus: true, onAction: (a: ActionId) => ((got = a), true) }), { width: 10, height: 1 });
    expect(ui.root.fire('nav.first').handled).toBe(true);
    expect(got).toBe('nav.first');
  });
});

describe('text input', () => {
  function Field(props: { maxLength?: number; secret?: boolean; onSubmit?: (v: string) => void }): ReactElement {
    const [value, setValue] = useState('');
    return h(Input, { value, onChange: setValue, autoFocus: true, width: 12, placeholder: 'Search', ...props });
  }

  it('edits, moves the cursor and submits', () => {
    const submitted: string[] = [];
    const ui = renderUi(h(Field, { onSubmit: (v) => submitted.push(v) }), { width: 12, height: 1 });
    expect(ui.text()).toBe('Search');
    expect(ui.root.textInputFocused()).toBe(true);
    ui.type('helo');
    ui.key('left');
    ui.type('l');
    expect(ui.text()).toBe('hello');
    expect(ui.paint().cursor).toEqual(expect.objectContaining({ x: 4, y: 0 }));
    ui.key('ctrl+w');
    expect(ui.text()).toBe('o');
    ui.key('end');
    ui.key('backspace');
    ui.type('k');
    ui.key('enter');
    expect(submitted).toEqual(['k']);
  });

  it('pastes without control characters and respects maxLength', () => {
    const ui = renderUi(h(Field, { maxLength: 6 }), { width: 12, height: 1 });
    ui.paste('ab\u001b[31mcd\nefgh');
    expect(ui.text()).toBe('ab[31m');
  });

  it('masks secrets', () => {
    const ui = renderUi(h(Field, { secret: true }), { width: 12, height: 1 });
    ui.type('pw');
    expect(ui.text()).toBe('••');
  });

  it('scrolls sideways to keep the cursor visible', () => {
    const ui = renderUi(h(Field, {}), { width: 12, height: 1 });
    ui.type('abcdefghijklmnop');
    const line = ui.lines()[0]!;
    expect(line.endsWith('mnop')).toBe(true);
    expect(line.length).toBeLessThanOrEqual(12);
  });

  it('gives typing keys to the field, not to shortcuts, and Esc cancels to back', () => {
    const keymap = defineKeymap({ context: 'k', actions: [{ id: 'k.quit', label: 'Quit', group: 'context', priority: 1, keys: ['q'] }] });
    const ui = renderUi(h(Box, { keymap }, h(Field, {})), { width: 12, height: 1 });
    ui.type('q');
    expect(ui.unhandled).toEqual([]);
    expect(ui.root.hints().some((c) => c.action === 'k.quit')).toBe(false);
    ui.key('esc');
    expect(ui.unhandled).toEqual(['nav.back']);
  });
});
