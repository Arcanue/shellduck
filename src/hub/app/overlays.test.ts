// The `?` sheet's words and size, and the toasts as cards.
import { afterEach, describe, expect, it } from 'vitest';

import type { Keymap, Size } from '../../engine/contracts/index.js';
import type { Toast } from '../contracts/index.js';
import { h } from '../../tui/index.js';
import type { TestUi } from '../../tui/testing/render.js';
import { chainFor, GAME_KEYMAP, PLAY_HELP_KEYMAP, SESSIONS_KEYMAP } from './keymaps.js';
import { helpLayout, HelpOverlay, hubHelp, playHelp, shortHelp, ToastLayer, type HelpKeys } from './overlays.js';
import { renderPart } from './testing/hub-ui.js';

let ui: TestUi | undefined;
afterEach(() => {
  ui?.unmount();
  ui = undefined;
});

const SIZES: readonly Size[] = [[60, 20], [70, 22], [80, 24], [100, 30], [120, 36], [160, 48], [200, 60]].map(([width, height]) => ({ width: width!, height: height! }));

/** A game with more keys than most. */
const BUSY: Keymap = {
  context: 'game.busy',
  actions: Array.from({ length: 18 }, (_, i) => ({ id: `a${i}`, label: `Action ${i}`, description: `Does the thing number ${i} (only in the hub). And a second sentence.`, group: 'primary' as const })),
  bindings: Array.from({ length: 18 }, (_, i) => ({ action: `a${i}`, chords: [{ kind: 'key' as const, key: String.fromCharCode(97 + i) }, { kind: 'key' as const, key: 'enter' }] })),
} as unknown as Keymap;

describe('what the sheet lists', () => {
  it("is the screen's own keys, and a short group that works everywhere", () => {
    const keys = hubHelp(chainFor(SESSIONS_KEYMAP), 1);
    expect(keys.here.map((l) => l.keys)).toEqual(['Enter', '↑↓', 'x', 'u']);
    expect(keys.everywhere.map((l) => l.keys)).toEqual(['Esc', '/', 'J', '1–7', 'q']);
    // No key twice, and a few words for each.
    const all = [...keys.here, ...keys.everywhere];
    expect(new Set(all.map((l) => l.keys)).size).toBe(all.length);
    for (const l of all) expect(l.text.length, l.text).toBeLessThanOrEqual(36);
  });

  it('says how to go back to a paused game only while there is one, and Back only where there is somewhere to go', () => {
    const keys = (options: Parameters<typeof hubHelp>[2]): string[] => hubHelp(chainFor(undefined, true), 1, options).everywhere.map((l) => l.keys);
    expect(keys({ paused: true })).toContain('G');
    expect(keys({})).not.toContain('G');
    expect(keys({})).toContain('Esc');
    expect(keys({ atRoot: true })).not.toContain('Esc');
  });

  it('has a line for the arrows and Enter where the screen is made of buttons', () => {
    const here = hubHelp(chainFor(GAME_KEYMAP), 1).here.map((l) => l.keys);
    expect(here.some((k) => k.includes('Enter'))).toBe(true);
    expect(here.some((k) => /[↑←]/.test(k))).toBe(true);
    for (const l of [...hubHelp(chainFor(GAME_KEYMAP), 0).here, ...hubHelp(chainFor(GAME_KEYMAP), 0).everywhere]) expect(`${l.keys} ${l.text}`).toMatch(/^[\x20-\x7e]*$/);
  });

  it("over a game: the game's keys, then the hub's that work while it runs", () => {
    const keys = playHelp(BUSY, 1);
    expect(keys.here).toHaveLength(18);
    expect(keys.here[0]).toEqual({ keys: 'a Enter', text: 'Does the thing number 0' });
    expect(keys.everywhere).toHaveLength(PLAY_HELP_KEYMAP.actions.length);
    // Until its module is there, the hub's alone.
    expect(playHelp(undefined, 1).here).toEqual([]);
  });

  it('a description is cut to its first few words', () => {
    expect(shortHelp('Flap once (click works too)')).toBe('Flap once');
    expect(shortHelp('Pick a square. Then press again to move.')).toBe('Pick a square');
    expect(shortHelp('In the hub: opens the menu')).toBe('Opens the menu');
    expect(shortHelp('Move the piece to the left, or the one beside it when there is none')).toBe('Move the piece to the left');
  });
});

describe('how the sheet fits', () => {
  const sheets: [string, HelpKeys][] = [
    ['Sessions', hubHelp(chainFor(SESSIONS_KEYMAP), 1)],
    ['A busy game', playHelp(BUSY, 1)],
  ];
  it.each(sheets)('%s: inside every window, with every line on screen or a scroll away', (place, keys) => {
    for (const size of SIZES) {
      for (const tier of [1, 0] as const) {
        const l = helpLayout(size, keys, tier > 0);
        expect(l.width, `${size.width}`).toBeLessThanOrEqual(size.width - 2);
        expect(l.height, `${size.height}`).toBeLessThanOrEqual(size.height - 2);
        // Side by side, no word is cut.
        if (l.split) for (const [c, lines] of [[l.here, keys.here], [l.everywhere, keys.everywhere]] as const) for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(c.text);
        let closed = 0;
        ui = renderPart(h(HelpOverlay, { place, keys, onClose: () => void closed++ }), { ...size, tier });
        ui.advance(400);
        const seen = new Set<string>();
        const look = (): void => {
          const text = ui!.text();
          for (const line of [...keys.here, ...keys.everywhere]) if (text.includes(line.text)) seen.add(line.text);
        };
        look();
        for (let i = 0; i < l.total; i++) {
          ui.key('down');
          look();
        }
        expect(seen.size, `${place} ${size.width}×${size.height} tier ${tier}`).toBe(new Set([...keys.here, ...keys.everywhere].map((x) => x.text)).size);
        ui.key('enter');
        expect(closed).toBe(1);
        ui.key('escape');
        expect(closed).toBe(2);
        ui.unmount();
        ui = undefined;
      }
    }
  });
});

describe('toasts', () => {
  const toast = (id: string, text: string, extra: Partial<Toast> = {}): Toast => ({ id, level: 'info', text, createdAt: 1000, ttlMs: 4000, ...extra });
  const layer = (toasts: readonly Toast[], extra: object = {}) => h(ToastLayer, { toasts, top: 2, right: 0, onOpen: () => undefined, onDismiss: () => undefined, ...extra });

  it('a card slides in from the edge, then stands still; under reduced motion it is there at once', () => {
    ui = renderPart(layer([toast('a', 'Saved')]), { width: 80, height: 24 });
    ui.paint();
    expect(ui.find('Saved')).toBeUndefined();
    ui.advance(400);
    ui.paint();
    const at = ui.find('Saved')!;
    expect(at.x).toBeGreaterThan(30);
    expect(ui.root.dirty).toBe(false);
    ui.unmount();
    ui = renderPart(layer([toast('a', 'Saved')]), { width: 80, height: 24, reducedMotion: true });
    expect(ui.find('Saved')).toEqual(at);
  });

  it('over a game they are flat, stand still and take no focus', () => {
    ui = renderPart(layer([toast('a', 'Saved')], { collapse: true, keyHint: false }), { width: 80, height: 24 });
    const at = ui.find('Saved')!;
    expect(at).toBeDefined();
    ui.advance(500);
    ui.paint();
    expect(ui.find('Saved')).toEqual(at);
    expect(ui.key('enter').handled).toBe(false);
    expect(ui.text()).not.toMatch(/[▀▄]/);
  });
});
