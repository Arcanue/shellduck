// The card dialogs are drawn on: it closes the ways a dialog closes, keeps the focus, pops in
// quickly without holding back a key, and stays inside every window.
import { afterEach, describe, expect, it } from 'vitest';

import { Box, BUILTIN_THEMES, Button, contrastRatio, h, TEXT_CONTRAST, Text } from '../../../tui/index.js';
import type { Color } from '../../../engine/contracts/index.js';
import type { TestUi } from '../../../tui/testing/render.js';
import { renderPart } from '../testing/hub-ui.js';
import { Dialog, dialogHeadRows, PillList, pillCount, pillRows, popInset, POP_MS, type PillRow } from './card.js';

let ui: TestUi | undefined;
afterEach(() => {
  ui?.unmount();
  ui = undefined;
});

const dialog = (closed: () => void, width = 40, height = 10) => h(Dialog, { width, height, onClose: closed, focusId: 'card' }, h(Text, null, 'Inside'));

describe('the dialog', () => {
  it('closes on Esc, Backspace, a right click and a click beside it, never on a click on it', () => {
    let closed = 0;
    ui = renderPart(dialog(() => closed++), { width: 80, height: 24 });
    const at = ui.find('Inside')!;
    ui.click(at.x, at.y);
    expect(closed).toBe(0);
    ui.click(at.x, at.y, 'right');
    ui.click(1, 1);
    ui.key('escape');
    ui.key('backspace');
    expect(closed).toBe(4);
  });

  it('keeps the focus inside: Tab goes round its own buttons', () => {
    const pressed: string[] = [];
    const button = (label: string, autoFocus = false) => h(Button, { key: label, label, autoFocus, onPress: () => void pressed.push(label) });
    ui = renderPart(h(Dialog, { width: 40, height: 10, onClose: () => undefined }, button('One', true), button('Two')), { width: 80, height: 24 });
    for (const k of ['enter', 'tab', 'enter', 'tab', 'enter']) ui.key(k);
    expect(pressed).toEqual(['One', 'Two', 'One']);
  });

  it('pops in within 160 ms without ever growing past its size; its words and keys are there from the first frame', () => {
    expect(POP_MS).toBeLessThanOrEqual(160);
    const steps = Array.from({ length: 21 }, (_, i) => popInset(i / 20));
    expect(steps[0]).toBeGreaterThan(0);
    expect(steps.at(-1)).toBe(0);
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeLessThanOrEqual(steps[i - 1]!);
    let closed = 0;
    ui = renderPart(dialog(() => closed++), { width: 80, height: 24 });
    expect(ui.text()).toContain('Inside');
    ui.key('escape');
    expect(closed).toBe(1);
    ui.advance(POP_MS + 40);
    ui.paint();
    ui.paint();
    expect(ui.root.dirty).toBe(false);
  });

  // The high-contrast theme: the card is as black as the dimmed screen, so its picture changes no colour there.
  it('no letter of what lies under it shows through, in any theme', () => {
    for (const theme of BUILTIN_THEMES) {
      const under = h(Box, { flexGrow: 1, flexDirection: 'column' }, ...Array.from({ length: 24 }, (_, i) => h(Text, { key: i }, 'x'.repeat(80))), dialog(() => undefined));
      ui = renderPart(under, { width: 80, height: 24, theme: theme.tokens });
      ui.advance(POP_MS + 40);
      ui.paint();
      ui.paint();
      const lines = ui.lines();
      const at = ui.find('Inside')!;
      // The card is 40 × 10 in the middle: its edge, then only its own words.
      for (let y = 8; y < 16; y++) expect(lines[y]!.slice(21, 59), `${theme.id} row ${y}`).not.toContain('x');
      expect(at.x).toBeGreaterThan(20);
      expect(lines[1]).toContain('xxxx');
      ui.unmount();
    }
    ui = undefined;
  });

  it('fits a window smaller than itself, with pictures and without', () => {
    for (const tier of [0, 1] as const) {
      for (const [width, height] of [[60, 20], [30, 8], [12, 5]] as const) {
        ui = renderPart(dialog(() => undefined, 200, 100), { width, height, tier });
        expect(ui.lines()).toHaveLength(height);
        if (tier === 0) for (const l of ui.lines()) expect(l).toMatch(/^[\x20-\x7e]*$/);
        ui.unmount();
      }
    }
    ui = undefined;
  });

  it('its head is one plain line where there are no pictures or no room for them', () => {
    expect(dialogHeadRows({ width: 160, height: 48 }, true)).toBe(5);
    expect(dialogHeadRows({ width: 160, height: 48 }, false)).toBe(2);
    expect(dialogHeadRows({ width: 80, height: 24 }, true)).toBe(2);
  });
});

describe('the list with a lit pill', () => {
  const items = Array.from({ length: 12 }, (_, i) => `Row ${i}`);
  const list = (selected: number, on: { select?: (i: number) => void; run?: (i: number) => void } = {}, pitch: 1 | 2 = 1) =>
    h(PillList<string>, { items, selected, getKey: (x: string) => x, onSelect: on.select ?? (() => undefined), onActivate: on.run ?? (() => undefined), render: (x: string, r: PillRow) => h(Text, { fg: r.fg, bold: r.lit }, x), width: 30, rows: pillRows(5, pitch), pitch });

  it('counts its rows the way it asks for them', () => {
    for (const pitch of [1, 2] as const) for (const n of [1, 5, 9]) expect(pillCount(pillRows(n, pitch), pitch)).toBe(n);
  });

  it('always shows the chosen row, the first and the last too', () => {
    for (const pitch of [1, 2] as const) {
      for (const selected of [0, 1, 5, 10, 11]) {
        ui = renderPart(list(selected, {}, pitch), { width: 40, height: 14 });
        expect(ui.text(), `${pitch} ${selected}`).toContain(`Row ${selected}`);
        ui.unmount();
      }
    }
    ui = undefined;
  });

  it('a click chooses a row, a click on the lit one runs it, the wheel moves', () => {
    const log: string[] = [];
    ui = renderPart(list(1, { select: (i) => log.push(`select ${i}`), run: (i) => log.push(`run ${i}`) }), { width: 40, height: 14 });
    const three = ui.find('Row 3')!;
    ui.click(three.x, three.y);
    const one = ui.find('Row 1')!;
    ui.click(one.x, one.y);
    ui.wheel(one.x, one.y, 'down');
    ui.wheel(one.x, one.y, 'up');
    expect(log).toEqual(['select 3', 'run 1', 'select 2', 'select 0']);
    // A swipe on a trackpad is one event with many notches, and stops at the end of the list.
    log.length = 0;
    ui.wheel(one.x, one.y, 'down', 4);
    ui.wheel(one.x, one.y, 'down', 400);
    ui.wheel(one.x, one.y, 'up', 400);
    expect(log).toEqual(['select 5', expect.stringMatching(/^select \d+$/), 'select 0']);
    expect(log[1]).not.toBe('select 5');
  });

  it('the lit row reads in every theme (4.5:1), and has a mark where there are no pictures', () => {
    for (const theme of BUILTIN_THEMES) {
      ui = renderPart(list(2), { width: 40, height: 14, theme: theme.tokens });
      const at = ui.find('Row 2')!;
      const c = ui.cell(at.x, at.y);
      expect(contrastRatio(c.fg as Color, c.bg as Color), theme.id).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      ui.unmount();
    }
    ui = renderPart(list(2), { width: 40, height: 14, tier: 0 });
    expect(ui.lines().find((l) => l.includes('Row 2'))).toMatch(/^>/);
    expect(ui.lines().filter((l) => l.startsWith('>'))).toHaveLength(1);
  });
});
