/**
 * Beak Brawl's words and marks read on every built-in theme: the HUD, the menus, the select and
 * result screens, the pause and help cards, the words over a fight where they are text, and the
 * title card. Text reaches 4.5:1 and glyphs 3:1 (the picture itself, half blocks and spaces, is art).
 */

import { describe, expect, it } from 'vitest';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { BUILTIN_THEMES, tokensFor } from '../../tui/themes/index.js';
import { drawBrawlTitleCard, renderBrawl } from './surface-render.js';
import { TIERS, VIEW_SIZES, drawCtx, gallery, makeView } from './test-view.js';

describe('beak brawl: contrast on every built-in theme', () => {
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: every screen at every size, with half blocks and without`, () => {
      let checked = 0;
      for (const tier of ['full', 'c256', 'cells'] as const) {
        const tokens = tokensFor(theme, TIERS[tier].colorDepth);
        for (const [w, h] of [...VIEW_SIZES, [44, 18], [60, 28]] as const) {
          for (const { name, state, attract } of gallery()) {
            const view = makeView(w, h, TIERS[tier]);
            renderBrawl(state, view, drawCtx(attract ? { mode: 'attract' } : {}, tokens));
            const bad = contrastViolations(view);
            expect(bad, `${name} ${w}×${h} ${tier}: ${describeViolations(bad)}`).toEqual([]);
            checked++;
          }
          const card = makeView(w, h, TIERS[tier]);
          drawBrawlTitleCard(card, drawCtx({}, tokens));
          const bad = contrastViolations(card);
          expect(bad, `title card ${w}×${h} ${tier}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
      expect(checked).toBeGreaterThan(300);
    });
  }
});
