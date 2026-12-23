import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { Attr } from '../../engine/contracts/index.js';
import { Column, Text, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import { Button, Slider, Toggle, snapValue } from './controls.js';
import { ScrollView } from './scroll-view.js';
import { TextInput } from './text-input.js';

describe('Button', () => {
  it('shows brackets when focused and presses on Enter, Space and click', () => {
    let presses = 0;
    const ui = renderUi(h(Column, null, h(Button, { label: 'Play', onPress: () => presses++, focusId: 'play' }), h(Button, { label: 'Quit', focusId: 'quit' })), { width: 10, height: 2 });
    expect(ui.lines()).toEqual(['[Play]', ' Quit']);
    ui.key('enter');
    ui.key('space');
    ui.click(7, 1);
    ui.click(2, 0);
    expect(presses).toBe(3);
    expect(ui.cell(1, 0).attrs & Attr.Bold).toBeTruthy();
  });

  it('fires its action when it has no handler', () => {
    const ui = renderUi(h(Button, { label: 'Help', action: 'app.help', autoFocus: true }), { width: 10, height: 1 });
    ui.key('enter');
    expect(ui.unhandled).toEqual(['app.help']);
  });

  it('cannot be focused or pressed when disabled', () => {
    let presses = 0;
    const ui = renderUi(h(Button, { label: 'Nope', onPress: () => presses++, disabled: true }), { width: 10, height: 1 });
    ui.click(2, 0);
    ui.key('enter');
    expect(presses).toBe(0);
    expect(ui.root.focused()).toBeUndefined();
  });
});

describe('Toggle', () => {
  function T(): ReactElement {
    const [on, setOn] = useState(false);
    return h(Toggle, { label: 'Music', value: on, onChange: setOn, autoFocus: true, onText: 'on', offText: 'off' });
  }

  it('flips on Enter, click and arrows', () => {
    const ui = renderUi(h(T, null), { width: 20, height: 1 });
    expect(ui.lines()[0]).toBe('[ ] Music off');
    ui.key('enter');
    expect(ui.lines()[0]).toBe('[x] Music on');
    ui.click(1, 0);
    expect(ui.lines()[0]).toBe('[ ] Music off');
    ui.key('right');
    expect(ui.lines()[0]).toBe('[x] Music on');
    ui.key('left');
    expect(ui.lines()[0]).toBe('[ ] Music off');
  });
});

describe('Slider', () => {
  function S(): ReactElement {
    const [v, setV] = useState(50);
    return h(Column, null, h(Slider, { label: 'Vol', value: v, onChange: setV, width: 11, step: 10 }), h(Text, null, `v=${v}`));
  }

  it('steps with keys, clicks and drags', () => {
    const ui = renderUi(h(S, null), { width: 30, height: 2 });
    expect(ui.lines()[1]).toBe('v=50');
    ui.key('right');
    expect(ui.lines()[1]).toBe('v=60');
    ui.key('end');
    expect(ui.lines()[1]).toBe('v=100');
    ui.key('pgdn');
    expect(ui.lines()[1]).toBe('v=0');
    const track = 4; // after 'Vol' and the gap
    ui.click(track + 5, 0);
    expect(ui.lines()[1]).toBe('v=50');
    ui.drag(track + 5, 0, track + 10, 0);
    expect(ui.lines()[1]).toBe('v=100');
  });

  it('snaps values', () => {
    expect(snapValue(47, 0, 100, 10)).toBe(50);
    expect(snapValue(-5, 0, 100, 10)).toBe(0);
    expect(snapValue(0.30000000000000004, 0, 1, 0.1)).toBe(0.3);
  });
});

describe('TextInput', () => {
  it('labels a field and edits it', () => {
    function F(): ReactElement {
      const [v, setV] = useState('');
      return h(TextInput, { label: 'Name', value: v, onChange: setV, placeholder: 'your name', autoFocus: true, width: 20 });
    }
    const ui = renderUi(h(F, null), { width: 20, height: 1 });
    expect(ui.lines()[0]).toBe('Name your name');
    ui.type('Quack');
    expect(ui.lines()[0]).toBe('Name Quack');
  });
});

describe('ScrollView', () => {
  it('scrolls with keys and clamps at the end', () => {
    const ui = renderUi(h(ScrollView, { height: 3, focusable: true, scrollbar: false }, ...Array.from({ length: 6 }, (_, i) => h(Text, { key: i }, `line ${i}`))), { width: 10, height: 3 });
    ui.key('tab');
    ui.key('down');
    expect(ui.lines()[0]).toBe('line 1');
    for (let i = 0; i < 10; i++) ui.key('down');
    expect(ui.lines()[0]).toBe('line 3');
    ui.key('up');
    expect(ui.lines()[0]).toBe('line 2');
    ui.key('home');
    expect(ui.lines()[0]).toBe('line 0');
  });
});
