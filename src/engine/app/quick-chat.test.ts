/** The quick chat's card: whole in every view, and reachable by keys and mouse alike. */

import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, Rect } from '../contracts/index.js';
import { key, mouse } from '../game/testing/fakes.js';
import { createSurface } from '../render/surface.js';
import { defaultMeasure } from '../render/text-measure.js';
import { QUICK_SAYS } from '../util/quick-says.js';
import { createQuickChat } from './quick-chat.js';
import { DUCK_THEME } from './theme.js';

const ctx = { theme: DUCK_THEME.tokens, reducedMotion: true, timeMs: 0 };
const view = (width: number, height: number, colorDepth: ColorDepth = 'truecolor', glyphTier: GlyphTier = 2) => createSurface({ size: { width, height }, caps: { colorDepth, glyphTier, pixelModes: glyphTier >= 1 ? ['cell', 'half'] : ['cell'] }, measure: defaultMeasure });
const words = (s: ReturnType<typeof view>): string => Array.from({ length: s.height }, (_, y) => Array.from({ length: s.width }, (__, x) => s.cellAt(x, y)?.glyph || ' ').join('')).join('\n');
const spot = (w: number, h: number): Rect => ({ x: w - 26, y: h - 12, width: 24, height: 8 });

describe('the card', () => {
  it('shows every phrase whole in every size a game runs in', () => {
    for (const [w, h] of [[60, 20], [80, 24], [100, 30], [160, 48]] as const) {
      for (const [depth, tier] of [['truecolor', 2], ['mono', 2], ['16', 0]] as const) {
        const s = view(w, h, depth, tier);
        createQuickChat().draw(s, ctx, spot(w, h));
        for (const q of QUICK_SAYS) if (q.emote === undefined) expect(words(s), `${w}x${h} ${depth}`).toContain(q.text);
      }
    }
  });

  it('reaches every entry with the arrows and says it with Enter', () => {
    const card = createQuickChat();
    card.draw(view(160, 48), ctx, spot(160, 48));
    const seen = new Set<number>();
    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 6; i++) {
        seen.add(card.selected);
        card.input(key('right'));
      }
      card.input(key('down'));
    }
    expect(seen.size).toBe(QUICK_SAYS.length);
    const on = card.selected;
    expect(card.input(key('enter'))).toBe(on);
  });

  it('takes a number, a click on an entry, and closes on Escape or a click beside it', () => {
    const card = createQuickChat();
    const s = view(160, 48);
    card.draw(s, ctx, spot(160, 48));
    expect(card.input(key('3'))).toBe(2);
    expect(card.input(key('9'))).toBeUndefined();
    expect(card.input(key('escape'))).toBe('close');
    expect(card.input(mouse('click', 2, 2))).toBe('close');
    const rows = words(s).split('\n');
    const y = rows.findIndex((r) => r.includes('Quack!'));
    expect(card.input(mouse('click', rows[y]!.indexOf('Quack!'), y))).toBe(7);
  });

  it('keeps the light on what was said last', () => {
    const card = createQuickChat();
    card.draw(view(160, 48), ctx, spot(160, 48));
    card.input(key('4'));
    expect(card.selected).toBe(3);
  });
});
