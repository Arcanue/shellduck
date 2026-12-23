// The renderer: every screen at every size and colour depth, without touching the state.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { CAR } from './cars.js';
import { DETAIL_COARSE, DETAIL_FULL, DETAIL_PLAIN } from './detail.js';
import { puddletonCaper } from './engine.js';
import { newCar } from './sim-traffic.js';
import { BTN, JOB, PANEL, WHO, type CaperState } from './sim-types.js';
import { mapLayout } from './surface-hud.js';
import { mapPixel, mapPoint } from './surface-map.js';
import { renderCaper, resetDetailLadders } from './surface-render.js';
import { driveFrom, hold, longStreet, scenes, standAt, started, tap } from './test-bench.js';

const SENTINEL = '¤';
const SIZES = [
  [1, 1],
  [32, 11],
  [60, 18],
  [80, 23],
  [120, 35],
  [160, 47],
  [200, 59],
] as const;

function surface(width: number, height: number, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes = colorDepth === 'mono' ? (['cell'] as const) : (['cell', 'half', 'quadrant'] as const);
  const s = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes, colorDepth }, measure: defaultMeasure });
  s.fill({ x: 0, y: 0, width, height }, {}, SENTINEL);
  return s;
}
function ctx(over: Partial<RenderCtx> = {}): RenderCtx {
  return { alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over };
}
function draw(state: CaperState, w = 160, h = 47, over: Partial<RenderCtx> = {}, depth: ColorDepth = 'truecolor'): string {
  const s = surface(w, h, depth);
  renderCaper(state, s, ctx(over), { detail: DETAIL_FULL });
  return s.toText();
}
const ALL = scenes();
const scene = (name: string): CaperState => ALL.find((s) => s[0] === name)![1];

describe('every screen', { timeout: 60_000 }, () => {
  it.each(ALL.map(([name, state]) => [name, state] as const))('%s: fills every size at every colour depth and leaves the state alone', (_, state) => {
    const before = canonicalHash(state);
    for (const [w, h] of SIZES) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        const s = surface(w, h, depth);
        renderCaper(state, s, ctx(), { detail: DETAIL_FULL });
        expect(checkSurfaceInvariants(s.storage), `${w}×${h} ${depth}`).toEqual([]);
        expect(s.toText(), `${w}×${h} ${depth}: every cell drawn`).not.toContain(SENTINEL);
      }
    }
    const calm = surface(120, 35);
    renderCaper(state, calm, ctx({ reducedMotion: true }), { detail: DETAIL_FULL });
    expect(calm.toText()).not.toContain(SENTINEL);
    expect(canonicalHash(state)).toBe(before);
  });

  it('draws the same frame for the same state, whatever the clock says', () => {
    for (const [name, state] of ALL) expect(draw(state, 120, 35, { timeMs: 99_999 }), name).toBe(draw(state, 120, 35));
  });
});

describe('few words', () => {
  /** Cells with letters or digits in them: the city itself has none. */
  const letters = (text: string): number => (text.match(/[A-Za-z0-9]/g) ?? []).length;

  it('driving leaves the city to itself: a goal, a place, the crumbs', () => {
    const text = draw(scene('driving by day'));
    expect(letters(text)).toBeGreaterThan(8);
    expect(letters(text)).toBeLessThan(110);
    expect(letters(draw(scene('driving by day'), 80, 23))).toBeLessThan(80);
  });

  it('says what the use key does, where it does something', () => {
    expect(draw(scene('on foot'), 160, 47)).not.toMatch(/undefined|NaN/);
    const s = started(7, 1);
    const road = longStreet(7);
    driveFrom(s, CAR.VAN, road.x, road.y, road.a);
    hold(s, 5);
    tap(s, BTN.USE);
    hold(s, 20);
    expect(draw(s)).toMatch(/E\s+hop in/);
  });

  it('offers a failed job again even where something else could be done', () => {
    const s = started(7, 2);
    standAt(s, 'home-1');
    newCar(s, CAR.SCOOTER, 0, s.player.x + 7, s.player.y, 1024, WHO.NONE);
    s.retry = { kind: JOB.MISSION, id: 1, stage: 0, t: 900, tries: 1 };
    for (const [w, h] of [[60, 18], [80, 23], [160, 47]] as const) expect(draw(s, w, h)).toMatch(/R\s+try again\s+E\s+hop on/);
  });

  it('never writes a hole into a sentence', () => {
    for (const [name, state] of ALL) for (const [w, h] of SIZES) expect(draw(state, w, h), name).not.toMatch(/undefined|NaN|\[object|null/);
  });

  it('a preview and a menu on top show the city and no words', () => {
    for (const mode of [{ mode: 'attract' as const }, { menuOpen: true }]) {
      const text = draw(scene('driving at night, chased'), 160, 47, mode);
      expect(letters(text)).toBe(0);
    }
  });
});

describe('the picture', () => {
  const cells = (state: CaperState, w: number, h: number): Set<string> => {
    const s = surface(w, h);
    renderCaper(state, s, ctx({ mode: 'attract' }), { detail: DETAIL_FULL });
    const out = new Set<string>();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.add(`${s.cellAt(x, y)!.fg},${s.cellAt(x, y)!.bg}`);
    return out;
  };

  it('dusk and night are other colours than day', () => {
    const s = scene('driving by day');
    const noon = cells(s, 80, 23);
    const late = structuredClone(s);
    late.clock = 23 * 60;
    const night = cells(late, 80, 23);
    const both = [...noon].filter((c) => night.has(c));
    expect(both.length).toBeLessThan(noon.size * 0.2);
  });

  it('a lower detail level has fewer colours beside each other', () => {
    const edges = (detail: number): number => {
      const s = surface(160, 47);
      renderCaper(scene('driving by day'), s, ctx({ mode: 'solo', menuOpen: true }), { detail });
      let n = 0;
      for (let y = 0; y < 47; y++) for (let x = 1; x < 160; x++) if (s.cellAt(x, y)!.fg !== s.cellAt(x - 1, y)!.fg || s.cellAt(x, y)!.bg !== s.cellAt(x - 1, y)!.bg) n++;
      return n;
    };
    resetDetailLadders();
    expect(edges(DETAIL_PLAIN)).toBeLessThan(edges(DETAIL_FULL) * 0.95);
    expect(edges(DETAIL_COARSE)).toBeLessThan(edges(DETAIL_FULL) * 0.95);
  });
});

describe('the map', () => {
  it('a pixel of the map is a place in the city, and back', () => {
    for (const [w, h] of [[80, 23], [160, 47], [200, 59]] as const) {
      const box = mapLayout(w, h);
      for (const at of [{ x: 300, y: 300 }, { x: 900, y: 700 }, { x: 1500, y: 1100 }]) {
        const px = mapPixel(box, at.x, at.y);
        const back = mapPoint(box, px.x, px.y)!;
        expect(Math.abs(back.x - at.x)).toBeLessThanOrEqual(8 / box.scale + 1);
        expect(Math.abs(back.y - at.y)).toBeLessThanOrEqual(8 / box.scale + 1);
      }
    }
  });

  it('opens over everything: the districts, what the marks mean, how to leave', () => {
    const s = scene('map');
    expect(s.panel).toBe(PANEL.MAP);
    const text = draw(s);
    for (const word of ['Harbor', 'Old Town', 'Downtown', 'Park', 'Mill', 'Suburbs', 'Pond Spa', 'mark a place', 'back']) expect(text).toContain(word);
  });
});

describe('the title card', () => {
  it('fills any slot', () => {
    for (const [w, h] of SIZES) {
      const s = surface(w, h);
      puddletonCaper.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      expect(s.toText()).not.toContain(SENTINEL);
    }
  });
});
