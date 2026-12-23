import { describe, expect, it } from 'vitest';

import { UNDERLINE_MASK } from '../../engine/contracts/index.js';
import { SLOT_PREVIEW } from '../../hub/contracts/index.js';
import { h } from '../components/primitives.js';
import { renderUi } from './render.js';
import { ChromeStory, GalleryStory } from './stories.js';

const SIZES = [
  [80, 24],
  [120, 36],
  [160, 48],
] as const;

describe('chrome story layout', () => {
  for (const [width, height] of SIZES) {
    it(`fits ${width}×${height}`, () => {
      const ui = renderUi(h(ChromeStory, {}), { width, height });
      const lines = ui.lines();
      expect(lines).toHaveLength(height);
      // Header on the first row, hint bar on the last, nothing wraps past the width.
      expect(lines[0]).toMatch(/^ Ducky Games/);
      expect(lines[0]).toContain('needs you');
      expect(lines[height - 1]).toMatch(/Help$/);
      for (const l of lines) expect([...l].length).toBeLessThanOrEqual(width);
      // The preview slot sits right of the grid, inside the screen, below the shelf.
      const slot = ui.root.slots().get(SLOT_PREVIEW)!;
      expect(slot.x + slot.width).toBeLessThanOrEqual(width);
      expect(slot.y).toBeGreaterThanOrEqual(2);
      expect(slot.y + slot.height).toBeLessThan(height - 1);
      expect(slot.width).toBeGreaterThanOrEqual(24);
      // Sidebar rows and the grid's first card are visible; the toast floats bottom-right.
      expect(ui.find('api-server')).toBeDefined();
      expect(ui.find('Cloud Hopper')).toBeDefined();
      const toast = ui.find('needs you: approve')!;
      expect(toast.x).toBeGreaterThan(width / 2);
      expect(ui.root.focused()).toBe('games');
    });
  }

  it('matches the 80×24 snapshot', () => {
    const ui = renderUi(h(ChromeStory, { toasts: [] }), { width: 80, height: 24 });
    expect(ui.text()).toMatchSnapshot();
  });
});

describe('chrome story flows', () => {
  it('opens the palette with Ctrl+K and runs a command', () => {
    const commands: string[] = [];
    const ui = renderUi(h(ChromeStory, { onCommand: (id) => commands.push(id) }), { width: 120, height: 36 });
    ui.key('ctrl+k');
    expect(ui.text()).toContain('Commands');
    ui.type('theme');
    ui.key('enter');
    expect(commands).toEqual(['theme:next']);
    expect(ui.text()).not.toContain('Type a command');
    expect(ui.root.focused()).toBe('games');
  });

  it('plays the selected game with Enter and switches sections with number keys', () => {
    const ui = renderUi(h(ChromeStory, { toasts: [] }), { width: 120, height: 36 });
    ui.key('right');
    ui.key('enter');
    expect(ui.text()).toContain('Launching snake...');
    // The active section's label is underlined.
    const sessions = ui.find('2 Sessions')!;
    expect(ui.cell(sessions.x + 2, 0).attrs & UNDERLINE_MASK).toBeFalsy();
    ui.key('2');
    expect(ui.cell(sessions.x + 2, 0).attrs & UNDERLINE_MASK).toBeTruthy();
  });

  it('confirms quit with a danger dialog that starts on Cancel', () => {
    const commands: string[] = [];
    const ui = renderUi(h(ChromeStory, { onCommand: (id) => commands.push(id) }), { width: 120, height: 36 });
    ui.key('q');
    expect(ui.text()).toContain('Quit Ducky Games?');
    expect(ui.text()).toContain('[Cancel]');
    ui.key('enter');
    expect(commands).toEqual([]);
    ui.key('q');
    ui.key('right');
    ui.key('enter');
    expect(commands).toEqual(['quit']);
  });

  it('opens a session from its toast', () => {
    const ui = renderUi(h(ChromeStory, {}), { width: 120, height: 36 });
    const at = ui.find('needs you: approve')!;
    ui.click(at.x, at.y);
    expect(ui.text()).not.toContain('needs you: approve');
  });

  it('offers the picker hints without shadowed keys', () => {
    const ui = renderUi(h(ChromeStory, {}), { width: 160, height: 48 });
    const hints = ui.root.hints().map((c) => `${c.chip} ${c.label}`);
    expect(hints).toContain('Enter Play');
    expect(hints).not.toContain('Enter Select');
    expect(hints.at(-1)).toMatch(/Help$/);
  });
});

describe('gallery story', () => {
  it('renders every widget at 100×30 and tabs through the controls', () => {
    const ui = renderUi(h(GalleryStory, null), { width: 100, height: 30 });
    const text = ui.text();
    for (const s of ['[Primary]', 'Secondary', '[x] Sound', 'Volume', 'Name', 'friend code', '42%', 'NEW', 'Enter', 'Line 1 of scrolling']) expect(text).toContain(s);
    expect(ui.root.focused()).toBe('b1');
    const order: (string | undefined)[] = [];
    for (let i = 0; i < 9; i++) {
      ui.key('tab');
      order.push(ui.root.focused());
    }
    expect(order).toEqual(['b2', 'b3', 'sound', 'motion', 'volume', 'name', 'code', 'card', 'scroll']);
  });
});
