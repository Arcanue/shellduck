// Splash Arena's words and marks read on every built-in theme: the HUD, every card, the labels on
// the pond, the glyph-cell pond (every mark on its own background) and the title card; in play, in
// a preview, in pixels and in glyph cells, from the minimum size to 200×60.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface, ThemeTokens } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, colorContrast } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { splashArena } from './engine.js';
import { ART, SEAT_APART, colourDistance, seatColours, splashPalette } from './palette.js';
import { scenes } from './testing.js';

const SIZES = [
  [30, 13],
  [44, 18],
  [60, 28],
  [80, 24],
  [120, 40],
  [200, 60],
] as const;

function surface(width: number, height: number, glyphTier: GlyphTier, colorDepth: ColorDepth): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ALL = scenes();
const MODES: readonly RenderCtx['mode'][] = ['vs-ai', 'attract'];

describe('splash arena: contrast on every built-in theme', () => {
  it('there are themes to check', () => {
    expect(BUILTIN_THEMES.length).toBeGreaterThanOrEqual(3);
  });

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and marks 3:1 in pixels (every screen, every size, play and preview)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state] of ALL) {
          for (const mode of MODES) {
            const s = surface(w, h, 1, 'truecolor');
            splashArena.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h} ${mode}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
      }
    });

    it(`${theme.id}: the same in glyph cells with colour (ASCII terminals), where every thing in the pond is a mark`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state] of ALL) {
          for (const mode of MODES) {
            const s = surface(w, h, 0, 'truecolor');
            splashArena.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h} ${mode}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
      }
    });

    it(`${theme.id}: the title card and the host-menu frame`, () => {
      for (const [w, h] of SIZES) {
        for (const tier of [0, 1] as const) {
          const t = surface(w, h, tier, 'truecolor');
          splashArena.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card ${w}×${h} G${tier}: ${describeViolations(bad)}`).toEqual([]);
          for (const [name, state] of ALL) {
            const s = surface(w, h, tier, 'truecolor');
            splashArena.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai', quitKey: 'menu', menuOpen: true });
            const under = contrastViolations(s);
            expect(under, `${name} under the host menu ${w}×${h} G${tier}: ${describeViolations(under)}`).toEqual([]);
          }
        }
      }
    });

    it(`${theme.id}: the palette itself: every mark colour against the background it is drawn on`, () => {
      for (const dim of [0, 1]) {
        const pal = splashPalette(theme.tokens, dim);
        const text = (fg: Parameters<typeof colorContrast>[0], bg: Parameters<typeof colorContrast>[1], what: string): void => {
          const ratio = colorContrast(fg, bg);
          expect(ratio, `${what} (dim ${dim})`).toBeDefined();
          expect(ratio!, `${what} (dim ${dim})`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        };
        const mark = (fg: Parameters<typeof colorContrast>[0], bg: Parameters<typeof colorContrast>[1], what: string): void => {
          const ratio = colorContrast(fg, bg);
          expect(ratio!, `${what} (dim ${dim})`).toBeGreaterThanOrEqual(MIN_GLYPH_CONTRAST);
        };
        // Digits and letters in the pond: ducks' numbers on their seat colour, fuse seconds on the seed.
        for (let i = 0; i < 4; i++) text(pal.onDuck[i]!, pal.duck[i]!, `duck ${i + 1}'s number`);
        for (let i = 0; i < 4; i++) text(pal.onDuckHi[i]!, pal.duckHi[i]!, `duck ${i + 1}'s number while it blinks`);
        text(pal.onSeed, pal.seed, 'fuse seconds');
        text(pal.onSeedHot, pal.seedHot, 'fuse about to burst');
        // Marks.
        for (let k = 0; k < 6; k++) mark(pal.onSplash[k]!, pal.splash[k]!, `burst stage ${k}`);
        for (let item = 1; item <= 5; item++) text(pal.onPad[item]!, pal.pad, `power-up ${item} on its pad`);
        mark(pal.onReed, pal.reedLo, 'reeds');
        mark(pal.onDeep, pal.deep, 'deep water');
        mark(pal.onWarn, pal.tideWarn, 'tide warning');
        mark(pal.frame, pal.base, 'the frame');
        // Words.
        text(pal.text, pal.base, 'HUD text');
        text(pal.muted, pal.base, 'HUD muted text');
        text(pal.accent, pal.base, 'HUD accent');
        text(pal.danger, pal.base, 'HUD tide warning');
        text(pal.good, pal.base, 'HUD good');
        text(pal.cardText, pal.overlay, 'card text');
        text(pal.cardMuted, pal.overlay, 'card muted text');
        text(pal.cardTitle, pal.overlay, 'card title');
        text(pal.cardGood, pal.overlay, 'card good');
        text(pal.selFg, pal.selBg, 'the highlighted row');
      }
    });
  }

  it('the four ducks are four colours far from each other and from the water, on every theme and its 16-colour tokens', () => {
    const tokenSets: (readonly [string, ThemeTokens])[] = [];
    for (const theme of BUILTIN_THEMES) {
      tokenSets.push([theme.id, theme.tokens]);
      if (theme.tokens16 !== undefined) tokenSets.push([`${theme.id} (16 colours)`, theme.tokens16]);
    }
    expect(tokenSets.length).toBeGreaterThan(BUILTIN_THEMES.length);
    for (const [id, tokens] of tokenSets) {
      const seats = seatColours(tokens);
      expect(seats, id).toHaveLength(4);
      for (let i = 0; i < 4; i++) {
        expect(colourDistance(seats[i]!, ART.water), `${id} duck ${i + 1} and the water`).toBeGreaterThanOrEqual(SEAT_APART);
        expect(colourDistance(seats[i]!, ART.waterDark), `${id} duck ${i + 1} and the water`).toBeGreaterThanOrEqual(SEAT_APART);
        for (let j = 0; j < i; j++) expect(colourDistance(seats[i]!, seats[j]!), `${id} ducks ${j + 1} and ${i + 1}`).toBeGreaterThanOrEqual(SEAT_APART);
      }
      const pal = splashPalette(tokens);
      expect(pal.duck.slice(0, 4), id).toEqual(seats);
      // A burst is far brighter than the water it runs over.
      expect(colorContrast(pal.splash[0]!, pal.waterA)!, id).toBeGreaterThanOrEqual(1.8);
    }
  });

  it('a seat colour that works in a pond is kept: on the default theme you are still yellow', () => {
    const duck = BUILTIN_THEMES.find((t) => t.id === 'duck')!;
    const seats = seatColours(duck.tokens);
    expect(seats[0]).toBe(duck.tokens.players[0]);
    expect(seats[2]).toBe(duck.tokens.players[2]);
    expect(seats[3]).toBe(duck.tokens.players[3]);
    // Its second seat is the pond's own teal: that duck would vanish, so it wears a spare.
    expect(seats[1]).not.toBe(duck.tokens.players[1]);
    // A theme with two seat colours for four seats still gives four ducks.
    const gameboy = BUILTIN_THEMES.find((t) => t.id === 'gameboy')!;
    expect(new Set(gameboy.tokens.players).size).toBeLessThan(4);
    expect(new Set(seatColours(gameboy.tokens)).size).toBe(4);
  });
});
