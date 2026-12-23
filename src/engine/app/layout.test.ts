import { describe, expect, it } from 'vitest';
import { SIDEBAR_PANEL_MAX, SIDEBAR_PANEL_MIN, SIDEBAR_STRIP_COLS, playLayout, sidebarPanelCols } from './layout.js';

const HOPPER = { width: 32, height: 11 };

describe('playLayout', () => {
  it('keeps the collapsed sidebar visible as an icon strip (O4; regression: collapsed used to hide it)', () => {
    const l = playLayout({ width: 120, height: 40 }, 'collapsed', HOPPER);
    expect(l.sidebarMode).toBe('strip');
    expect(l.sidebar).toEqual({ x: 120 - SIDEBAR_STRIP_COLS, y: 0, width: SIDEBAR_STRIP_COLS, height: 40 });
    expect(l.viewport).toEqual({ x: 0, y: 0, width: 120 - SIDEBAR_STRIP_COLS, height: 39 });
    expect(l.hints).toEqual({ x: 0, y: 39, width: 120 - SIDEBAR_STRIP_COLS, height: 1 });
  });

  it('keeps a hint row under the game only when the game still gets its minimum height', () => {
    expect(playLayout({ width: 80, height: HOPPER.height + 1 }, 'collapsed', HOPPER).hints).toEqual({ x: 0, y: HOPPER.height, width: 80 - SIDEBAR_STRIP_COLS, height: 1 });
    const tight = playLayout({ width: 80, height: HOPPER.height }, 'collapsed', HOPPER);
    expect(tight.hints).toBeUndefined();
    expect(tight.viewport.height).toBe(HOPPER.height);
    expect(playLayout({ width: 80, height: 40 }, 'collapsed', HOPPER, { hints: false }).viewport.height).toBe(40);
  });

  it('hides the collapsed strip only when the game would not fit beside it', () => {
    expect(playLayout({ width: HOPPER.width + SIDEBAR_STRIP_COLS, height: 30 }, 'collapsed', HOPPER).sidebarMode).toBe('strip');
    const tight = playLayout({ width: HOPPER.width + SIDEBAR_STRIP_COLS - 1, height: 30 }, 'collapsed', HOPPER);
    expect(tight.sidebarMode).toBe('hidden');
    expect(tight.viewport.width).toBe(HOPPER.width + SIDEBAR_STRIP_COLS - 1);
  });

  it('puts the panel on the right edge when expanded', () => {
    const l = playLayout({ width: 120, height: 40 }, 'expanded', HOPPER);
    expect(l.sidebarMode).toBe('panel');
    expect(l.sidebar).toEqual({ x: 120 - l.sidebar!.width, y: 0, width: sidebarPanelCols(120), height: 40 });
    expect(l.viewport).toEqual({ x: 0, y: 0, width: 120 - sidebarPanelCols(120), height: 39 });
  });

  it('never overlaps: viewport and sidebar tile the window', () => {
    for (const setting of ['collapsed', 'expanded'] as const) {
      for (let width = 0; width <= 200; width++) {
        const l = playLayout({ width, height: 30 }, setting, HOPPER);
        const side = l.sidebar?.width ?? 0;
        expect(l.viewport.width + side).toBe(width);
        if (l.sidebar !== undefined) expect(l.sidebar.x).toBe(l.viewport.width);
        if (l.sidebar !== undefined) expect(l.viewport.width).toBeGreaterThanOrEqual(HOPPER.width);
      }
    }
  });

  it('falls back to a strip, then hides, rather than shrinking the game below its minimum', () => {
    expect(playLayout({ width: 52, height: 30 }, 'expanded', HOPPER).sidebarMode).toBe('panel');
    const strip = playLayout({ width: 40, height: 30 }, 'expanded', HOPPER);
    expect(strip.sidebarMode).toBe('strip');
    expect(strip.sidebar!.width).toBe(SIDEBAR_STRIP_COLS);
    expect(strip.viewport.width).toBe(37);
    expect(playLayout({ width: 34, height: 30 }, 'expanded', HOPPER).sidebarMode).toBe('hidden');
    expect(playLayout({ width: 10, height: 5 }, 'expanded', HOPPER).viewport).toEqual({ x: 0, y: 0, width: 10, height: 5 });
  });

  it('floors fractional and negative sizes', () => {
    expect(playLayout({ width: 80.7, height: -3 }, 'collapsed', HOPPER).viewport).toEqual({ x: 0, y: 0, width: 80 - SIDEBAR_STRIP_COLS, height: 0 });
    expect(playLayout({ width: 80.7, height: 30.9 }, 'collapsed', HOPPER).hints?.y).toBe(29);
    expect(playLayout({ width: -4, height: 2.5 }, 'collapsed', HOPPER).viewport).toEqual({ x: 0, y: 0, width: 0, height: 2 });
  });
});

describe('sidebarPanelCols', () => {
  it('takes about a quarter of the width, within bounds', () => {
    expect(sidebarPanelCols(40)).toBe(SIDEBAR_PANEL_MIN);
    expect(sidebarPanelCols(100)).toBe(24);
    expect(sidebarPanelCols(400)).toBe(SIDEBAR_PANEL_MAX);
  });
});
