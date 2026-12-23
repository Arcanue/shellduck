import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { Attr } from '../../engine/contracts/index.js';
import type { Toast } from '../../hub/contracts/index.js';
import { Column, Text, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import { Button } from './controls.js';
import { fuzzyFilter, fuzzyMatch } from './fuzzy.js';
import { Confirm, Modal } from './modal.js';
import { CommandPalette, type PaletteCommand } from './palette.js';
import { ToastStack } from './toast.js';

describe('Modal and Confirm', () => {
  function App(props: { danger?: boolean }): ReactElement {
    const [open, setOpen] = useState(false);
    const [said, setSaid] = useState('-');
    return h(
      Column,
      { width: '100%', height: '100%' },
      h(Button, { label: 'Quit', onPress: () => setOpen(true), focusId: 'quit', autoFocus: true }),
      h(Text, null, `said ${said}`),
      open
        ? h(Confirm, {
            title: 'Quit?',
            message: 'Leave the pond?',
            confirmLabel: 'Quit',
            onConfirm: () => (setSaid('yes'), setOpen(false)),
            onCancel: () => (setSaid('no'), setOpen(false)),
            width: 30,
            ...(props.danger === true ? { danger: true } : {}),
          })
        : null,
    );
  }

  it('opens over a dimmed screen with focus inside, and Esc restores focus', () => {
    const ui = renderUi(h(App, {}), { width: 40, height: 12 });
    ui.key('enter');
    expect(ui.text()).toContain('Leave the pond?');
    expect(ui.root.focused()).not.toBe('quit');
    expect(ui.cell(0, 1).attrs & Attr.Dim).toBeTruthy();
    // Tab cycles inside the dialog only.
    for (let i = 0; i < 4; i++) ui.key('tab');
    expect(ui.root.focused()).not.toBe('quit');
    ui.key('esc');
    expect(ui.lines()[1]).toBe('said no');
    expect(ui.root.focused()).toBe('quit');
    expect(ui.cell(0, 1).attrs & Attr.Dim).toBeFalsy();
  });

  it('confirms with Enter, focuses Cancel first when dangerous, closes on a backdrop click', () => {
    const ui = renderUi(h(App, {}), { width: 40, height: 12 });
    ui.key('enter');
    ui.key('enter');
    expect(ui.lines()[1]).toBe('said yes');

    const risky = renderUi(h(App, { danger: true }), { width: 40, height: 12 });
    risky.key('enter');
    expect(risky.text()).toContain('[Cancel]');
    risky.click(0, 11);
    expect(risky.lines()[1]).toBe('said no');
  });

  it('closes on a right click inside', () => {
    let closed = 0;
    const ui = renderUi(h(Modal, { title: 'Hi', onClose: () => closed++, width: 20 }, h(Text, null, 'Body')), { width: 30, height: 9 });
    const at = ui.find('Body')!;
    ui.click(at.x, at.y, 'right');
    expect(closed).toBe(1);
  });
});

describe('ToastStack', () => {
  const toast = (id: string, text: string, level: Toast['level'] = 'info', sessionKey?: string): Toast => ({ id, text, level, createdAt: 0, ttlMs: 5000, ...(sessionKey !== undefined ? { sessionKey } : {}) });

  it('stacks the newest MAX_TOASTS in the bottom-right corner', () => {
    const toasts = [toast('1', 'one'), toast('2', 'two'), toast('3', 'three'), toast('4', 'four', 'needs-you')];
    const ui = renderUi(h(ToastStack, { toasts, width: 20 }), { width: 30, height: 12 });
    const text = ui.text();
    expect(text).not.toContain('one');
    expect(text).toContain('four');
    const four = ui.find('four')!;
    expect(four.y).toBe(12 - 1 - 2);
    expect(four.x).toBeGreaterThan(10);
  });

  it('opens a session toast on click and dismisses on right click', () => {
    const opened: string[] = [];
    const dismissed: string[] = [];
    const ui = renderUi(h(ToastStack, { toasts: [toast('a', 'approve edit?', 'needs-you', 's1'), toast('b', 'saved', 'success')], onOpen: (t) => opened.push(t.id), onDismiss: (id) => dismissed.push(id), width: 20 }), { width: 30, height: 10 });
    const a = ui.find('approve')!;
    ui.click(a.x, a.y);
    const b = ui.find('saved')!;
    ui.click(b.x, b.y, 'right');
    ui.click(b.x, b.y);
    expect(opened).toEqual(['a']);
    expect(dismissed).toEqual(['b', 'b']);
  });
});

describe('CommandPalette', () => {
  const COMMANDS: PaletteCommand[] = [
    { id: 'play:snake', label: 'Play Snake', group: 'Games' },
    { id: 'play:hopper', label: 'Play Cloud Hopper', group: 'Games' },
    { id: 'go:settings', label: 'Open Settings', group: 'Go to', keys: '6' },
    { id: 'quit', label: 'Quit Ducky Games', group: 'App', keys: 'q', keywords: 'exit leave' },
  ];

  function App(): ReactElement {
    const [open, setOpen] = useState(true);
    const [ran, setRan] = useState('-');
    return h(Column, null, h(Text, null, `ran ${ran}`), open ? h(CommandPalette, { commands: COMMANDS, onRun: (id) => (setRan(id), setOpen(false)), onClose: () => setOpen(false), width: 40 }) : null);
  }

  it('filters fuzzily as you type and runs the selection on Enter', () => {
    const ui = renderUi(h(App, null), { width: 50, height: 14 });
    expect(ui.text()).toContain('Play Cloud Hopper');
    ui.type('ext');
    expect(ui.text()).toContain('Quit Ducky Games');
    expect(ui.text()).not.toContain('Play Snake');
    ui.key('enter');
    expect(ui.lines()[0]).toBe('ran quit');
  });

  it('moves with arrows and closes on Esc', () => {
    const ui = renderUi(h(App, null), { width: 50, height: 14 });
    ui.type('play');
    ui.key('down');
    ui.key('enter');
    expect(ui.lines()[0]).toBe('ran play:hopper');
    const again = renderUi(h(App, null), { width: 50, height: 14 });
    again.key('esc');
    expect(again.text()).toBe('ran -');
  });

  it('runs a clicked command', () => {
    const ui = renderUi(h(App, null), { width: 50, height: 14 });
    const at = ui.find('Open Settings')!;
    ui.click(at.x + 1, at.y);
    ui.doubleClick(at.x + 1, at.y);
    expect(ui.lines()[0]).toBe('ran go:settings');
  });
});

describe('fuzzy', () => {
  it('matches characters in order, case-insensitively', () => {
    expect(fuzzyMatch('pcs', 'Play Cloud Snake')?.positions).toEqual([0, 5, 11]);
    expect(fuzzyMatch('xyz', 'Play')).toBeNull();
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, positions: [] });
  });

  it('ranks prefixes, then word starts, shorter texts first among equals', () => {
    const items = ['Toggle sessions sidebar', 'Play Snake', 'Settings', 'Sudoku'];
    expect(fuzzyFilter(items, 's', (s) => s).map((r) => r.item)).toEqual(['Sudoku', 'Settings', 'Play Snake', 'Toggle sessions sidebar']);
    expect(fuzzyFilter(['b', 'a'], '', (s) => s).map((r) => r.item)).toEqual(['b', 'a']);
    expect(fuzzyFilter(items, 'sna', (s) => s)[0]!.item).toBe('Play Snake');
  });
});
