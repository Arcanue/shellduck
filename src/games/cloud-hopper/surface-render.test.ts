import { describe, expect, it } from 'vitest';
import type { GlyphTier, PixelMode, RenderCtx, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { ColorKind } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { cloudHopper } from './engine.js';
import { drainHopper, initHopper, stepHopper, type HopperState } from './module-state.js';
import { calloutRow, layoutFor, MIN_VIEW_UNITS, worldX } from './surface-render-layout.js';
import { bigLines, fontBitmap, fontWidth, miniLines } from './surface-render-font.js';
import { PIP_X, SPAWN_X } from './module-state.js';
import { SKY_FADE_STEPS } from './palette.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

const SIZES = [
  [32, 11],
  [80, 24],
  [120, 40],
  [160, 48],
] as const;
const HARD: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'hard' }];
const NORMAL: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'normal' }];
/** A glyph no renderer draws, so leftovers show cells the frame did not cover. */
const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, pixelModes: readonly PixelMode[] = ['cell', 'half', 'quadrant']): RootSurface {
  const s = createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
  s.fill({ x: 0, y: 0, width, height }, {}, SENTINEL);
  return s;
}

function ctx(over: Partial<RenderCtx> = {}): RenderCtx {
  return { alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, ...over };
}

/** Every phase worth drawing, from real play. */
function phases(): Record<string, HopperState> {
  const ready = initHopper(7, { best: 12 });
  for (let i = 0; i < 40; i++) stepHopper(ready, []);
  drainHopper(ready);
  const play = runSimulation({ game: cloudHopper, seed: 0x5eed, steps: 60 * 19, opts: { seats: HARD, best: 6 } }).state;
  const night = runSimulation({ game: cloudHopper, seed: 3, steps: 60 * 44, opts: { seats: HARD } }).state;
  const paused = structuredClone(play);
  paused.paused = true;
  let crash: HopperState | undefined;
  let over: HopperState | undefined;
  runSimulation({
    game: cloudHopper,
    seed: 0x5eed,
    steps: 60 * 26,
    opts: { seats: NORMAL, best: 6 },
    onStep: (s) => {
      if (crash === undefined && s.flash > 0.5) crash = structuredClone(s);
      if (over === undefined && s.over && s.overT > 0.5) over = structuredClone(s);
    },
  });
  if (crash === undefined || over === undefined) throw new Error('the demo seed should crash');
  return { ready, play, night, paused, crash, over };
}

const STATES = phases();

describe('render smoke tests', () => {
  for (const [w, h] of SIZES) {
    for (const [name, state] of Object.entries(STATES)) {
      it(`draws every cell of a ${w}×${h} view (${name})`, () => {
        const s = surface(w, h);
        cloudHopper.render(state, s, ctx());
        expect(s.toText()).not.toContain(SENTINEL);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      });
    }
  }

  it('does not change the state', () => {
    for (const state of Object.values(STATES)) {
      const before = canonicalHash(state);
      cloudHopper.render(state, surface(80, 24), ctx());
      cloudHopper.render(state, surface(160, 48), ctx({ reducedMotion: true }));
      expect(canonicalHash(state)).toBe(before);
    }
  });

  it('draws the same frame for the same state (no clock, no randomness)', () => {
    const a = surface(120, 40);
    const b = surface(120, 40);
    cloudHopper.render(STATES['night']!, a, ctx({ timeMs: 10 }));
    cloudHopper.render(STATES['night']!, b, ctx({ timeMs: 99_999 }));
    for (let y = 0; y < 40; y++) for (let x = 0; x < 120; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });

  it('survives views below the minimum size', () => {
    for (const [w, h] of [
      [1, 1],
      [10, 4],
      [31, 10],
      [400, 3],
      [5, 120],
    ] as const) {
      for (const state of Object.values(STATES)) expect(() => cloudHopper.render(state, surface(w, h), ctx())).not.toThrow();
    }
  });

  it('draws into a sub-view without touching the cells around it', () => {
    const root = surface(100, 30);
    cloudHopper.render(STATES['play']!, root.view({ x: 10, y: 3, width: 80, height: 24 }), ctx());
    expect(root.rowText(0)).toBe(SENTINEL.repeat(100));
    expect(root.rowText(29)).toBe(SENTINEL.repeat(100));
    expect(root.rowText(10).slice(0, 10)).toBe(SENTINEL.repeat(10));
    expect(root.rowText(10).slice(90)).toBe(SENTINEL.repeat(10));
    expect(root.rowText(10).slice(10, 90)).not.toContain(SENTINEL);
  });
});

describe('what each screen shows', () => {
  const text = (state: HopperState, w: number, h: number, over: Partial<RenderCtx> = {}): string => {
    const s = surface(w, h);
    cloudHopper.render(state, s, ctx(over));
    return s.toText();
  };

  it('shows GET READY with the flap keys and the best', () => {
    const t = text(STATES['ready']!, 80, 24);
    expect(t).toContain('GET READY');
    expect(t).toContain('Space');
    expect(t).toContain('to flap');
    expect(t).toContain('BEST 12');
    // The medals come one at a time, in the corner while flying.
    expect(t).not.toMatch(/Copper|Starfire|Cinder/);
  });

  it('hides prompts in attract mode', () => {
    const t = text(STATES['ready']!, 80, 24, { mode: 'attract' });
    expect(t).not.toContain('GET READY');
    expect(t).not.toContain('to flap');
    const over = text(STATES['over']!, 80, 24, { mode: 'attract' });
    expect(over).not.toContain('fly again');
    expect(over).toContain('SCORE');
  });

  it('falls back to a text title where the pixel logo does not fit', () => {
    expect(text(STATES['ready']!, 32, 11)).toContain('CLOUD HOPPER');
    expect(text(STATES['ready']!, 80, 24)).not.toContain('CLOUD HOPPER');
  });

  it('shows the pause card with its keys', () => {
    for (const [w, h] of SIZES) {
      const t = text(STATES['paused']!, w, h, {});
      expect(t).toMatch(/P\s+resume/);
      expect(t).toMatch(/R\s+(restart|new)/);
      expect(t).not.toMatch(/menu|quit/);
    }
  });

  it('keeps the letters of a callout sharp in a preview, which flattens the sky behind them', () => {
    const state = structuredClone(STATES['play']!);
    state.callouts = [{ text: 'SUNSET!', sub: '', color: 0xff9a5c, to: 0xfff6e0, life: 1, max: 2 }];
    const s = surface(80, 24);
    cloudHopper.render(state, s, ctx({ mode: 'attract', reducedMotion: true }));
    const lay = layoutFor(80, 24);
    const bm = fontBitmap('SUNSET!', true);
    const rows = s.toText().split('\n');
    const left = Math.floor((lay.cols - bm.w) / 2);
    let halves = 0;
    let cells = 0;
    for (let y = 0; y < bm.h; y += 2) {
      for (let x = 0; x < bm.w; x++) {
        if (bm.bits[y * bm.w + x] === bm.bits[(y + 1) * bm.w + x]) continue;
        halves++;
        if ([...rows[calloutRow(lay) + y / 2]!][left + x] !== ' ') cells++;
      }
    }
    expect(halves).toBeGreaterThan(20);
    expect(cells).toBe(halves);
  });

  // GM-03: a bot's run showed a made-up record ("BEST n", "NEW BEST") in the picker preview.
  it('never shows a best score in attract mode (a bot has no record)', () => {
    for (const [w, h] of SIZES) {
      for (const name of ['ready', 'play', 'night', 'over']) {
        const t = text(STATES[name]!, w, h, { mode: 'attract' });
        expect(t, `${name} ${w}x${h}`).not.toMatch(/BEST|best \d/);
      }
    }
    // A player's run still shows the record.
    expect(text(STATES['play']!, 80, 24)).toContain('NEW BEST');
    const night = STATES['night']!;
    expect(text({ ...night, best: 99 }, 160, 48)).toContain('BEST 99');
    // And no "BEST 0" on a first flight.
    expect(text({ ...night, best: 0 }, 160, 48)).not.toContain('BEST');
  });

  // GM-07: the game's own Get Ready card, cards and callouts peeked out from under the hub menu.
  it('draws only the world while the host menu is open: no Get Ready, cards or chips', () => {
    for (const [w, h] of SIZES) {
      const ready = text(STATES['ready']!, w, h, { menuOpen: true });
      expect(ready).not.toContain('GET READY');
      expect(ready).not.toContain('to flap');
      expect(ready).not.toContain('BEST 12');
      const paused = text(STATES['paused']!, w, h, { menuOpen: true });
      expect(paused).not.toContain('resume');
      const over = text(STATES['over']!, w, h, { menuOpen: true });
      expect(over).not.toContain('fly again');
      expect(over).not.toContain('SCORE 10');
    }
    // The same frames with the menu closed do show them.
    expect(text(STATES['ready']!, 160, 48, {})).toContain('GET READY');
  });

  it('shows the game-over card with score, medal and how to fly again', () => {
    for (const [w, h] of SIZES) {
      const t = text(STATES['over']!, w, h);
      expect(t).toContain('SCORE 10');
      expect(t).toContain('Copper Feather medal');
      expect(t).toContain('fly again');
    }
  });

  it('keeps the game-over title inside its card in narrow views', () => {
    // 34 columns: tall enough for the mini-font title, but GAME OVER is wider than the card there.
    const s = surface(34, 20);
    cloudHopper.render(STATES['over']!, s, ctx());
    const rows = s.toText().split('\n');
    const top = rows.findIndex((r) => r.includes('╭'));
    const bottom = rows.findIndex((r) => r.includes('╰'));
    expect(top).toBeGreaterThanOrEqual(0);
    const left = rows[top]!.indexOf('╭');
    const right = rows[top]!.indexOf('╮');
    // Every row inside the card keeps its side borders: nothing drew over them.
    for (let y = top + 1; y < bottom; y++) {
      expect([...rows[y]!][left]).toBe('│');
      expect([...rows[y]!][right]).toBe('│');
    }
    expect(rows.join('\n')).toMatch(/GAME OVER|NEW BEST!/);
  });

  it('shows the medal chip and best in play ', () => {
    const t = text(STATES['play']!, 80, 24);
    expect(t).toMatch(/\d+\/10 Copper Feather/);
    expect(t).toContain('NEW BEST');
  });

  it('has the picture over the whole view at every size: no panel, and no ladder, sky or speed in words', () => {
    for (const [w, h] of [[80, 24], [160, 48], [200, 60]] as const) {
      const s = surface(w, h);
      cloudHopper.render(STATES['night']!, s, ctx());
      // The ground runs to the right edge.
      expect(s.cellAt(w - 1, h - 1)?.bg).not.toBe(TEST_THEME.surface.raised);
      expect(s.toText()).not.toMatch(/LADDER|SPEED|SKY|MEDAL|Night Flight/);
      expect(s.toText()).toMatch(/\d+\/\d+ \w+/);
    }
  });

  it('stays in ASCII at glyph tier 0, with text standing in for the pixel fonts', () => {
    for (const state of Object.values(STATES)) {
      for (const [w, h] of [
        [32, 11],
        [120, 30],
      ] as const) {
        const s = surface(w, h, 0, ['cell']);
        cloudHopper.render(state, s, ctx());
        // Spaces (pixel cells) and ASCII only: nothing that could render two columns wide.
        expect(s.toText()).toMatch(/^[\x20-\x7e\n]*$/);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
    const s = surface(80, 24, 0, ['cell']);
    cloudHopper.render(STATES['play']!, s, ctx());
    expect(s.rowText(0)).toMatch(/ \d+ /);
  });

  it('paints the sky in RGB half blocks', () => {
    const s = surface(80, 24);
    cloudHopper.render(STATES['play']!, s, ctx());
    const cell = s.cellAt(40, 12)!;
    expect(cell.bg >>> 24).toBe(ColorKind.Rgb);
    expect(['▀', ' ']).toContain(cell.glyph);
  });

  it('holds still under reduced motion: no shake or flash after a crash', () => {
    const crash = STATES['crash']!;
    const calm = surface(80, 24);
    cloudHopper.render(crash, calm, ctx({ reducedMotion: true }));
    const settled = structuredClone(crash);
    settled.flash = 0;
    settled.shake = 0;
    const ref = surface(80, 24);
    cloudHopper.render(settled, ref, ctx({ reducedMotion: true }));
    expect(calm.toText()).toBe(ref.toText());
    const loud = surface(80, 24);
    cloudHopper.render(crash, loud, ctx());
    expect(loud.cellAt(5, 5)).not.toEqual(calm.cellAt(5, 5));
  });

  it('draws a title card', () => {
    const s = surface(40, 12);
    cloudHopper.titleCard?.(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(s.toText()).not.toContain(SENTINEL);
    expect(s.toText()).not.toContain('GET READY');
  });
});

describe('layout', () => {
  it('fits the world to the sky, or to the width on narrow views', () => {
    const wide = layoutFor(160, 48);
    expect(wide.scale).toBeCloseTo((45 * 2) / 100);
    expect(wide.oy).toBe(0);
    const narrow = layoutFor(40, 40);
    expect(narrow.scale).toBeCloseTo(40 / MIN_VIEW_UNITS);
    expect(narrow.oy).toBeGreaterThan(0);
    expect(narrow.viewUnits).toBeCloseTo(MIN_VIEW_UNITS);
  });

  it('keeps Cinder 30% in from the left of the view', () => {
    for (const [w, h] of SIZES) {
      const lay = layoutFor(w, h);
      expect(worldX(lay, PIP_X) / lay.cols).toBeCloseTo(0.3, 1);
    }
  });

  it('grows spires in only when they appear inside the view', () => {
    expect(layoutFor(160, 48).spawnInView).toBe(false);
    expect(layoutFor(300, 40).spawnInView).toBe(true);
    expect(SPAWN_X).toBeGreaterThan(PIP_X);
  });
});

describe('fonts', () => {
  it('builds rows of equal width', () => {
    for (const lines of [bigLines('CLOUD HOPPER 0123456789!'), miniLines('NEW BEST! 42')]) {
      const widths = new Set(lines.map((l) => [...l].length));
      expect(widths.size).toBe(1);
    }
    expect(fontWidth('8')).toBe(3);
  });

  it('marks the outside of glyphs without leaking into counters', () => {
    const bm = fontBitmap('0', true);
    expect(bm.h).toBe(6);
    // The hole of the 0 is not reachable from outside.
    const hole = (2 + 1) * (bm.w + 2) + 1 + 1;
    expect(bm.bits[2 * bm.w + 1]).toBe(0);
    expect(bm.outside[hole]).toBe(0);
    expect(bm.outside[0]).toBe(1);
    expect(fontBitmap('0', true)).toBe(bm);
  });
});

describe('render cost', () => {
  it('rasterizes a 160×48 frame in a millisecond or two', () => {
    const s = surface(160, 48);
    const state = STATES['night']!;
    for (let i = 0; i < 20; i++) cloudHopper.render(state, s, ctx());
    const n = 60;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) cloudHopper.render(state, s, ctx());
    const ms = (performance.now() - t0) / n;
    // The budget is 1 ms on the reference machine; vitest's module getters and CI noise get headroom.
    expect(ms).toBeLessThan(4 * TIME_SLACK);
  });
});

describe('the sky fades in coarse steps (review: every cell changed every frame for 1.7 s)', () => {
  /** Background colours of every cell, as one string, for a state with the given skyK. */
  function skyCells(skyK: number): string {
    const state = initHopper(7, {});
    state.skyK = skyK;
    const s = surface(80, 24);
    cloudHopper.render(state, s, ctx());
    const words: number[] = [];
    for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) words.push(s.cellAt(x, y)?.bg ?? 0);
    return words.join(',');
  }

  it('frames inside one fade step draw the same sky', () => {
    // 1/30 s of fade at 0.6 units per second is 0.02: both frames are inside the same tenth.
    expect(skyCells(0.31)).toBe(skyCells(0.33));
    expect(skyCells(1.52)).toBe(skyCells(1.54));
  });

  it('still fades: a whole step later the sky has moved', () => {
    expect(skyCells(0.3)).not.toBe(skyCells(0.4));
  });

  it('a transition draws at most SKY_FADE_STEPS + 1 different skies', () => {
    const seen = new Set<string>();
    for (let k = 0; k <= 1; k += 1 / 60) seen.add(skyCells(k));
    expect(seen.size).toBeLessThanOrEqual(SKY_FADE_STEPS + 1);
    expect(seen.size).toBeGreaterThan(5);
  });
});

describe('the game-over card (review: two ways to say retry, a cause the player just saw)', () => {
  const at = (overT: number, over: Partial<RenderCtx> = {}, patch: Partial<HopperState> = {}): string => {
    const st = Object.assign(structuredClone(STATES['over']!), { overT, best: 40, newBest: false }, patch);
    const s = surface(120, 40);
    cloudHopper.render(st, s, ctx(over));
    return s.toText();
  };

  it('counts the score up, and wins the medal as the count reaches it', () => {
    expect(at(0.05)).toMatch(/SCORE [0-9]\b/);
    expect(at(0.05)).toContain('no medal yet');
    expect(at(2)).toContain('SCORE 10');
    expect(at(2)).toContain('Copper Feather medal');
    expect(at(0.05, { reducedMotion: true })).toContain('SCORE 10');
  });

  it('has one way on, and says by how much a record fell', () => {
    expect(at(2)).toMatch(/Space\s+fly again/);
    expect(at(2)).not.toMatch(/retry|menu|quit|Cinder/);
    expect(at(2, {}, { best: 7, newBest: true })).toContain('beat 7 by 3');
  });
});
