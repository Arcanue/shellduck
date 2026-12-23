import { describe, expect, it } from 'vitest';

import type { Color, HintChip } from '../../engine/contracts/index.js';
import { BUILTIN_THEMES, contrastRatio, progressTrack } from '../themes/index.js';
import { Box, Column, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import { Badge, Card, KeyChip, ProgressBar, Sparkline, Spinner, StateIcon, barCells, sparkText } from './display.js';
import { HintBar, layoutHints } from './hint-bar.js';

const chip = (action: string, key: string, label: string, priority: number, group: HintChip['group'] = 'primary'): HintChip => ({ action, chip: key, label, priority, group });

describe('display widgets', () => {
  it('draws key chips and badges with their tokens', () => {
    const ui = renderUi(h(Box, { columnGap: 1 }, h(KeyChip, { legend: 'Enter', label: 'Play' }), h(Badge, { text: '3', tone: 'danger' })), { width: 20, height: 1 });
    expect(ui.lines()[0]).toBe(' Enter  Play  3');
    expect(ui.styles({ x: 0, y: 0, width: 16, height: 1 })).toMatchInlineSnapshot(`
      "aaaaaaabbbbbcddd
      --
      a: surface.base on chip.keyBg bold
      b: chip.label on surface.base
      c: text.primary on surface.base
      d: text.onAccent on status.danger bold"
    `);
  });

  it('draws state icons by tier, shape and colour', () => {
    const icons = (tier: 0 | 1 | 2) =>
      renderUi(h(Column, null, ...(['needsYou', 'working', 'done', 'idle', 'error'] as const).map((s) => h(StateIcon, { key: s, state: s }))), { width: 4, height: 5, tier }).lines();
    expect(icons(1)).toEqual(['◆', '~', '✓', '·', '✗']);
    expect(icons(0).every((l) => /^[\x20-\x7e]$/.test(l))).toBe(true);
  });

  it('computes bar cells with eighths at G2', () => {
    expect(barCells(0.5, 10, 1)).toEqual({ full: 5, partial: '', empty: 5 });
    expect(barCells(0.55, 10, 2)).toEqual({ full: 5, partial: '▌', empty: 4 });
    expect(barCells(Number.NaN, 4, 2)).toEqual({ full: 0, partial: '', empty: 4 });
    expect(barCells(2, 4, 1)).toEqual({ full: 4, partial: '', empty: 0 });
  });

  it('draws a progress bar with a percentage', () => {
    const ui = renderUi(h(ProgressBar, { value: 0.5, width: 10, showPercent: true }), { width: 20, height: 1, tier: 0 });
    expect(ui.lines()[0]).toBe('#####----- 50%');
  });

  // Regression (SH-18): the empty track used border.subtle, 1.2–1.7:1 against the surface.
  it('draws the empty track in a colour that reads (3:1) on every built-in theme', () => {
    for (const theme of BUILTIN_THEMES) {
      const ui = renderUi(h(ProgressBar, { value: 0.5, width: 10 }), { width: 20, height: 1, tier: 0 });
      ui.setTheme(theme.tokens);
      ui.paint();
      expect(ui.cell(8, 0).fg, theme.id).toBe(progressTrack(theme.tokens));
      expect(contrastRatio(ui.cell(8, 0).fg as Color, theme.tokens.surface.base), theme.id).toBeGreaterThanOrEqual(3);
      ui.unmount();
    }
  });

  it('draws sparklines scaled to their range', () => {
    expect(sparkText([0, 1, 2, 3, 4, 5, 6, 7], 8, 2)).toBe('▁▂▃▄▅▆▇█');
    expect(sparkText([1, 1], 4, 0)).toBe('  __');
    expect(sparkText([0, 10], 2, 2, 0, 20)).toBe('▁▅');
    const ui = renderUi(h(Sparkline, { values: [0, 5, 10] }), { width: 5, height: 1, tier: 2 });
    expect(ui.lines()[0]).toBe('▁▅█');
  });

  it('animates spinners on frame time, and holds still with reduced motion', () => {
    const ui = renderUi(h(Spinner, { label: 'Working', intervalMs: 100 }), { width: 20, height: 1, tier: 2 });
    const first = ui.lines()[0];
    expect(ui.paint().animating).toBe(true);
    ui.advance(100);
    ui.paint();
    expect(ui.lines()[0]).not.toBe(first);
    expect(ui.lines()[0]).toMatch(/ Working$/);
    const still = renderUi(h(Spinner, { label: 'Working' }), { width: 20, height: 1, tier: 2, reducedMotion: true });
    expect(still.lines()[0]).toBe('• Working');
    expect(still.paint().animating).toBe(false);
  });

  it('draws cards and presses them', () => {
    let pressed = 0;
    const ui = renderUi(h(Card, { title: 'Snake', subtitle: 'Arcade', width: 14, height: 4, onPress: () => pressed++ }), { width: 14, height: 4 });
    expect(ui.lines()).toEqual(['╭─ Snake ────╮', '│ Arcade     │', '│            │', '╰────────────╯']);
    ui.click(3, 2);
    expect(pressed).toBe(1);
  });
});

describe('HintBar', () => {
  const chips = [chip('nav.confirm', 'Enter', 'Select', 10), chip('nav.back', 'Esc', 'Back', 10, 'back'), chip('picker.favourite', 'F', 'Favorite', 30, 'context'), chip('app.help', '?', 'Help', 90, 'help')];

  it('keeps help chips last and drops the least important first', () => {
    expect(layoutHints(chips, 200).map((c) => c.action)).toEqual(['nav.confirm', 'nav.back', 'picker.favourite', 'app.help']);
    const narrow = layoutHints(chips, 30).map((c) => c.action);
    expect(narrow.at(-1)).toBe('app.help');
    expect(narrow).not.toContain('picker.favourite');
  });

  it('never wraps and fires a chip’s action on click', () => {
    const ui = renderUi(h(Box, { width: '100%' }, h(HintBar, { chips })), { width: 40, height: 2 });
    expect(ui.lines()[1]).toBe('');
    expect(ui.lines()[0]).toBe('  Enter  Select   Esc  Back   ?  Help');
    const at = ui.find('Esc')!;
    ui.click(at.x, at.y);
    expect(ui.unhandled).toEqual(['nav.back']);
  });

  it('shows the focus chain’s chips by default', () => {
    const ui = renderUi(h(Column, { width: '100%' }, h(Box, { focusable: true, autoFocus: true, height: 1 }), h(HintBar, {})), { width: 80, height: 2 });
    expect(ui.lines()[1]).toContain('Select');
    expect(ui.lines()[1]).toContain('Back');
    expect(ui.lines()[1]).toMatch(/Help$/);
  });
});
