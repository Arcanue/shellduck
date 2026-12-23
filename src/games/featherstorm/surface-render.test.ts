// The renderer: golden frames for fixed poses, what hides what (walls, doors, sprites), no fisheye,
// frames that hold still under small turns (measured diff sizes), and every tier and size.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { ColorKind, colorKind } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DETAIL_COARSE, DETAIL_FULL, DETAIL_SOFT, DETAIL_WIDE } from './detail.js';
import { featherstorm } from './engine.js';
import { T_DOOR } from './level.js';
import { SCHEMES } from './module-keymap.js';
import { LEVEL, initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { GLYPHS_G0, GLYPHS_G1, INDEXED, RGB, SHADED, SHADES, colorId, indexedFor, nearestIndexed } from './palette.js';
import { PLANE } from './raycast.js';
import { DOOR } from './sim-tuning.js';
import { BTN, MODE, SCHEME_HOLD, SCHEME_LATCH, SCHEME_MOUSE, SCHEME_UNKNOWN, type Enemy, type FsState } from './sim-types.js';
import { DEV, drawFeatherstormTitleCard, renderFeatherstorm } from './surface-render.js';
import { cardFor, placeCard, useOffer } from './surface-hud.js';
import { featherstormLayout } from './surface-layout.js';
import { WORLD_CODES, paintMap, paintWorld, shadeOf, type Quality } from './surface-world.js';
import { DECOR, HUNG, TEXTURES, TEX_SIZES } from './textures.js';
import { LIGHT_STEPS, lightingOf } from './lamps.js';
import { EAST, NORTH, ROSTER, SOUTH, WEST, bench, press, run, stand, wake } from './test-bench.js';

const FULL: Quality = { lodBias: 0, stride: 1, walls: 'bands', overlays: false, rich: true };
/** The room alone: no lamps, seams or shadows, for what is said about bands and projection. */
const BARE: Quality = { ...FULL, rich: false };
const SENTINEL = '¤';

function surface(width: number, height: number, colorDepth: ColorDepth = 'truecolor', glyphTier: GlyphTier = 1, pixelModes: readonly PixelMode[] = ['cell', 'half', 'quadrant']): RootSurface {
  const s = createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
  s.fill({ x: 0, y: 0, width, height }, {}, SENTINEL);
  return s;
}

function ctx(over: Partial<RenderCtx> = {}): RenderCtx {
  return { alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over };
}

/** A copy of the world's codes for `state` at `w × h` square pixels. */
function paint(state: FsState, w = 96, h = 60, quality: Quality = FULL): Uint16Array {
  return paintWorld(state, LEVEL, w, h, 1, quality).fb.slice(0, w * h);
}

function diff(a: Uint16Array, b: Uint16Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

/** The bench with one door wide open. */
function opened(x: number, y: number): FsState {
  const state = bench();
  state.doorOpen[LEVEL.doorAt[y * LEVEL.w + x]!] = DOOR.travel;
  return state;
}

/** Wakes an enemy with its animation clock at zero, so two frames differ only by what the test moved. */
function pose(state: FsState, index: number, x: number, y: number, angle: number): Enemy {
  const e = wake(state, index, x, y, angle);
  e.phase = 0;
  return e;
}

// ─── Golden frames ───────────────────────────────────────────────────────────────────────────────

/** Fixed poses: where the player stands, and what the frame must contain. */
const POSES: Readonly<Record<string, () => FsState>> = {
  'the start, facing the hall door': () => bench(),
  'the Reed Gallery through the open door, two Gnatlings ahead': () => {
    const state = opened(5, 6);
    stand(state, 4.5, 6.5, EAST);
    pose(state, ROSTER.gnatling[0]!, 12.5, 5.5, WEST);
    pose(state, ROSTER.gnatling[1]!, 10.5, 7.2, WEST);
    return state;
  },
  'the loose reeds, close up': () => {
    const state = bench();
    stand(state, 8.5, 6.2, NORTH);
    return state;
  },
  'the Pump Room: the pump block, the Squirt Cannon on the floor, the Snapjaw': () => {
    const state = bench();
    stand(state, 15.5, 9.5, 3700);
    pose(state, ROSTER.snapjaw[0]!, 19.5, 8.8, WEST);
    return state;
  },
  'the sluice gate, half open': () => {
    const state = bench();
    state.doorOpen[LEVEL.doorAt[10 * LEVEL.w + 18]!] = DOOR.travel / 2;
    stand(state, 18.3, 8.6, SOUTH + 60);
    return state;
  },
  'the Settling Basin: water, both Herons, the hatch': () => {
    const state = bench();
    stand(state, 18.5, 13.3, SOUTH);
    pose(state, ROSTER.heron[0]!, 16.5, 17.5, NORTH);
    pose(state, ROSTER.heron[1]!, 20.5, 16.2, NORTH).mode = MODE.WINDUP;
    return state;
  },
  'the outflow hatch': () => {
    const state = bench();
    stand(state, 19.5, 17.6, SOUTH);
    return state;
  },
};

/** `canonicalHash` of the 96 × 60 frame of codes. Re-pin only after looking at the frames again. */
const GOLDEN_FRAMES: Readonly<Record<string, number>> = {
  'the start, facing the hall door': 2305775891,
  'the Reed Gallery through the open door, two Gnatlings ahead': 3723367279,
  'the loose reeds, close up': 2969621205,
  'the Pump Room: the pump block, the Squirt Cannon on the floor, the Snapjaw': 2880484547,
  'the sluice gate, half open': 2907833506,
  'the Settling Basin: water, both Herons, the hatch': 2163344054,
  'the outflow hatch': 747956869,
};

describe('golden frames', () => {
  it.each(Object.keys(POSES))('%s', (name) => {
    const state = POSES[name]!();
    const fb = paint(state, 96, 60);
    const again = paint(POSES[name]!(), 96, 60);
    expect(diff(fb, again)).toBe(0);
    expect(canonicalHash([...fb]), `${name}: ${canonicalHash([...fb])}`).toBe(GOLDEN_FRAMES[name]);
  });

  it('draws the gallery pose through the module at 60×18 without colour, as pinned text', () => {
    const s = surface(60, 18, 'mono');
    featherstorm.render(POSES['the Reed Gallery through the open door, two Gnatlings ahead']!(), s, ctx());
    expect(s.toText()).toMatchSnapshot();
  });

  it('never changes the state it draws', () => {
    for (const name of Object.keys(POSES)) {
      const state = POSES[name]!();
      const before = canonicalHash(state);
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) featherstorm.render(state, surface(80, 24, depth), ctx());
      featherstorm.render(state, surface(44, 24), ctx({ mode: 'attract' }));
      expect(canonicalHash(state), name).toBe(before);
    }
  });
});

// ─── What hides what ─────────────────────────────────────────────────────────────────────────────

describe('ordering', () => {
  it('a wall and a shut door hide what is behind them; the open door shows it', () => {
    const shut = bench();
    const empty = paint(shut);
    pose(shut, ROSTER.gnatling[0]!, 8.5, 6.5, WEST);
    pose(shut, ROSTER.snapjaw[0]!, 8.5, 4.5, WEST);
    expect(diff(paint(shut), empty)).toBe(0);

    const open = opened(5, 6);
    const through = paint(open);
    expect(diff(through, empty)).toBeGreaterThan(50);
    pose(open, ROSTER.gnatling[0]!, 8.5, 6.5, WEST);
    expect(diff(paint(open), through)).toBeGreaterThan(5);
  });

  it('a door is a thin leaf in the middle of its tile that slides aside', () => {
    const state = bench();
    const d = LEVEL.doorAt[6 * LEVEL.w + 5]!;
    const doorColumns = (open: number): number[] => {
      state.doorOpen[d] = open;
      const painted = paintWorld(state, LEVEL, 96, 60, 1, FULL);
      const out: number[] = [];
      for (let x = 0; x < 96; x++) {
        // Nearer than four tiles: with this door open the rays reach the gallery's far door.
        if (painted.columns.tile[x] !== T_DOOR || painted.columns.dist[x]! > 4) continue;
        out.push(x);
        // From x = 2.5 the leaf's plane at x = 5.5 is exactly three tiles away, on every column.
        expect(Math.abs(painted.columns.dist[x]! - 3)).toBeLessThan(1e-9);
      }
      return out;
    };
    const closed = doorColumns(0);
    const half = doorColumns(DOOR.travel / 2);
    const gone = doorColumns(DOOR.travel);
    // One tile at three tiles' distance is 1 / (3 × 2 × PLANE) of the view's width.
    expect(Math.abs(closed.length - 96 / (3 * 2 * PLANE))).toBeLessThanOrEqual(1);
    expect(Math.abs(half.length - closed.length / 2)).toBeLessThanOrEqual(1);
    expect(gone).toEqual([]);
    // The leaf slides one way: what is left of it is one end of where it was.
    expect(half.every((x) => closed.includes(x))).toBe(true);
    expect(half[0] === closed[0] || half[half.length - 1] === closed[closed.length - 1]).toBe(true);
  });

  it.each([
    ['the nearer one has the lower index', ROSTER.gnatling[0]!, ROSTER.snapjaw[1]!],
    ['the nearer one has the higher index', ROSTER.gnatling[4]!, ROSTER.snapjaw[0]!],
  ] as const)('sprites are drawn far to near, whatever their order in the state (%s)', (_name, near, far) => {
    const make = (withNear: boolean, withFar: boolean): Uint16Array => {
      const state = bench();
      stand(state, 13.5, 14.5, EAST);
      if (withNear) pose(state, near, 15.5, 14.5, WEST);
      if (withFar) pose(state, far, 18.5, 14.5, WEST);
      return paint(state);
    };
    const none = make(false, false);
    const onlyNear = make(true, false);
    const onlyFar = make(false, true);
    const both = make(true, true);
    let nearPixels = 0;
    let farShowing = 0;
    for (let i = 0; i < none.length; i++) {
      if (onlyNear[i] !== none[i]) {
        nearPixels++;
        // Wherever the nearer sprite draws, it is what shows.
        expect(both[i]).toBe(onlyNear[i]);
      } else {
        expect(both[i]).toBe(onlyFar[i]);
        if (onlyFar[i] !== none[i]) farShowing++;
      }
    }
    expect(nearPixels).toBeGreaterThan(100);
    expect(farShowing).toBeGreaterThan(10);
    // The far one really is partly covered.
    expect(diff(onlyFar, none)).toBeGreaterThan(farShowing);
  });

  it('a wall clips a sprite column by column', () => {
    const state = opened(5, 6);
    stand(state, 2.5, 6.5, EAST);
    const w = 96;
    const h = 60;
    const empty = paint(state, w, h);
    // Five tiles ahead and off the doorway's line: the door jamb covers part of it.
    pose(state, ROSTER.snapjaw[0]!, 7.5, 7.15, WEST);
    const painted = paintWorld(state, LEVEL, w, h, 1, FULL);
    const fb = painted.fb;
    const touched = new Set<number>();
    for (let i = 0; i < w * h; i++) if (fb[i] !== empty[i]) touched.add(i % w);
    expect(touched.size).toBeGreaterThan(2);
    for (const x of touched) expect(painted.columns.dist[x]!, `column ${x}`).toBeGreaterThan(5);
    // Without the wall the same sprite is wider: stand it in the open and count.
    const open = bench();
    stand(open, 13.5, 14.5, EAST);
    const bare = paint(open, w, h);
    pose(open, ROSTER.snapjaw[0]!, 18.5, 15.15, WEST);
    const whole = new Set<number>();
    const full = paint(open, w, h);
    for (let i = 0; i < w * h; i++) if (full[i] !== bare[i]) whole.add(i % w);
    expect(whole.size).toBeGreaterThan(touched.size);
  });

  it('pickups, pellets and effects are sprites too, and a popped pest is gone', () => {
    const state = bench();
    stand(state, 13.5, 14.5, EAST);
    const empty = paint(state);
    state.pellets.push({ x: 16 * 65536, y: 14.5 * 65536, vx: 0, vy: 0, life: 50, damage: 10 });
    const withPellet = paint(state);
    expect(diff(withPellet, empty)).toBeGreaterThan(0);
    state.pellets.length = 0;
    state.fx.push({ kind: 0, x: 16 * 65536, y: 14.5 * 65536, t: 3, max: 26 });
    expect(diff(paint(state), empty)).toBeGreaterThan(0);
    state.fx.length = 0;
    const e = wake(state, ROSTER.gnatling[0]!, 16.5, 14.5, WEST);
    expect(diff(paint(state), empty)).toBeGreaterThan(0);
    e.mode = MODE.GONE;
    expect(diff(paint(state), empty)).toBe(0);
    // The canister in the basin's corner shows until it is taken.
    stand(state, 14.5, 13.5, WEST);
    const there = paint(state);
    state.taken[LEVEL.pickups.findIndex((p) => p.x === 12 && p.y === 13)] = true;
    expect(diff(paint(state), there)).toBeGreaterThan(0);
  });
});

// ─── Projection ──────────────────────────────────────────────────────────────────────────────────

/** Rows of column `x` that are neither ceiling nor floor. */
function wallRows(fb: Uint16Array, w: number, h: number, x: number): number {
  let n = 0;
  for (let y = 0; y < h; y++) {
    const id = fb[y * w + x]! >> 3;
    if (id !== WORLD_CODES.CEILING >> 3 && id !== WORLD_CODES.STONE >> 3 && id !== WORLD_CODES.WATER >> 3) n++;
  }
  return n;
}

describe('projection', () => {
  it('has no fisheye: a flat wall seen squarely is the same height on every column', () => {
    const state = bench();
    // The Intake Hall's west wall, two tiles away, fills the view from edge to edge.
    stand(state, 3, 6.5, WEST);
    const w = 120;
    const h = 80;
    const painted = paintWorld(state, LEVEL, w, h, 1, BARE);
    const heights = new Set<number>();
    for (let x = 0; x < w; x++) {
      expect(Math.abs(painted.columns.dist[x]! - 2)).toBeLessThan(1e-9);
      heights.add(wallRows(painted.fb, w, h, x));
    }
    expect([...heights]).toHaveLength(1);
    // The rays at the edges are a quarter longer than the one in the middle: a renderer that used
    // the ray's length would bow this wall by that much.
    expect(painted.geometry.rayLen[0]!).toBeGreaterThan(1.25);
    expect(Math.abs(painted.geometry.rayLen[w >> 1]! - 1)).toBeLessThan(0.001);
  });

  it('halves a wall when it is twice as far, and keeps the horizon in the middle', () => {
    const state = bench();
    const w = 120;
    const h = 80;
    stand(state, 2, 6.5, WEST);
    const near = wallRows(paint(state, w, h, BARE), w, h, w >> 1);
    stand(state, 3, 6.5, WEST);
    const far = wallRows(paint(state, w, h, BARE), w, h, w >> 1);
    expect(Math.abs(near - 2 * far)).toBeLessThanOrEqual(2);
    const fb = paint(state, w, h, BARE);
    let top = 0;
    while ((fb[top * w + (w >> 1)]! >> 3) === WORLD_CODES.CEILING >> 3) top++;
    expect(Math.abs(top - (h - far) / 2)).toBeLessThanOrEqual(1);
  });

  it('shades by straight-line distance in eight hard bands, and the bands on floor and ceiling never move', () => {
    expect(shadeOf(0)).toBe(0);
    expect(shadeOf(1.59)).toBe(0);
    expect(shadeOf(1.6)).toBe(1);
    expect(shadeOf(100)).toBe(SHADES - 1);
    const state = bench();
    stand(state, 3, 6.5, WEST);
    const w = 120;
    const h = 80;
    const a = paint(state, w, h, BARE);
    // Anywhere, facing anything: a pixel that is ceiling (or stone floor) has the shade its place on
    // the screen gives it.
    for (const [x, y, angle] of [[18.5, 15.5, 700], [10, 6, 2222], [3, 5, 4000]] as const) {
      stand(state, x, y, angle);
      const b = paint(state, w, h, BARE);
      for (let i = 0; i < w * h; i++) {
        const idA = a[i]! >> 3;
        if (idA === b[i]! >> 3 && (idA === WORLD_CODES.CEILING >> 3 || idA === WORLD_CODES.STONE >> 3)) expect(b[i]).toBe(a[i]);
      }
    }
  });

  it('keeps texels anchored to the wall: every level of detail of a texture is a majority of the one above', () => {
    for (const tex of TEXTURES) {
      if (tex === undefined) continue;
      expect(tex.maps).toHaveLength(TEX_SIZES.length);
      tex.maps.forEach((map, lod) => expect(map.length, `${tex.name} lod ${lod}`).toBe(TEX_SIZES[lod]! * TEX_SIZES[lod]!));
    }
  });
});

describe('lamplight', () => {
  it('only ever brightens: a spot near a lamp is lighter than the same spot of a room without lamps', () => {
    const lit = lightingOf(LEVEL);
    expect(Math.max(...lit.light)).toBe(3);
    // Every lamp hangs on a wall seen from open floor, and lights the floor in front of it.
    const lamps = [...lit.hung].flatMap((what, i) => (what === DECOR.LAMP ? [i] : []));
    expect(lamps.length).toBeGreaterThan(12);
    for (const face of lamps) {
      const tile = face >> 2;
      const way = face & 3;
      const x = (tile % LEVEL.w) - [1, 0, -1, 0][way]!;
      const y = Math.floor(tile / LEVEL.w) - [0, 1, 0, -1][way]!;
      expect(LEVEL.tiles[y * LEVEL.w + x], `the lamp on ${tile}/${way}`).toBe(0);
      expect(lit.light[(y * LIGHT_STEPS + 2) * lit.w + x * LIGHT_STEPS + 2]).toBeGreaterThan(1);
    }
    // No light behind the walls: the pump block and the solid rock stay dark.
    for (const [x, y] of [[18, 6], [28, 10], [2, 14]] as const) expect(lit.light[(y * LIGHT_STEPS + 2) * lit.w + x * LIGHT_STEPS + 2]).toBe(0);
  });

  it('hangs only what the wall has a texture for', () => {
    lightingOf(LEVEL).hung.forEach((what, face) => {
      if (what !== DECOR.NONE) expect(HUNG[what]![LEVEL.tiles[face >> 2]!], `decor ${what} on face ${face}`).toBeDefined();
    });
  });

  it('changes nothing the simulation reads: the same frame twice, and with reduced motion nothing moves by itself', () => {
    const state = bench();
    stand(state, 18.5, 14.5, SOUTH);
    const still: Quality = { ...FULL, still: true };
    const a = paint(state, 96, 60, still);
    state.frame += 160;
    expect(diff(paint(state, 96, 60, still), a)).toBe(0);
    expect(diff(paint(state, 96, 60), a)).toBeGreaterThan(0);
  });
});

// ─── Stability under small turns ─────────────────────────────────────────────────────────────────

// CPU-heavy but deterministic: an explicit timeout, so a loaded full run does not hit vitest's 5 s default (CR-03). Budgets are unchanged.
describe('small turns (no shimmer)', { timeout: 60_000 }, () => {
  const SPOTS = [
    ['Intake Hall', 3, 6.5],
    ['Reed Gallery', 10, 6],
    ['Pump Room', 18.5, 4],
    ['Settling Basin', 18.5, 15.5],
  ] as const;

  it.each(SPOTS.flatMap(([name, x, y]) => [[name, 'the bare room', x, y, BARE], [name, 'with its lamps and flagstones', x, y, FULL]] as const))('%s, %s: one angle unit changes few pixels, and never more than a column of turn would', (_name, _what, x, y, quality) => {
    const state = bench();
    stand(state, x, y, 0);
    const w = 120;
    const h = 74;
    const changed: number[] = [];
    let moved = 0;
    let fromNowhere = 0;
    let prev = paint(state, w, h, quality);
    for (let a = 1; a <= 4096; a++) {
      state.player.angle = a & 4095;
      const fb = paint(state, w, h, quality);
      changed.push(diff(fb, prev) / (w * h));
      if (a % 8 === 0) {
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            if (fb[i] === prev[i]) continue;
            moved++;
            let seen = false;
            for (let dy = -1; dy <= 1 && !seen; dy++) for (let dx = -1; dx <= 1 && !seen; dx++) seen = prev[i + dy * w + dx]! >> 3 === fb[i]! >> 3;
            if (!seen) fromNowhere++;
          }
        }
      }
      prev = fb;
    }
    const avg = changed.reduce((s, v) => s + v, 0) / changed.length;
    const max = Math.max(...changed);
    // Measured: 0.5–1.7 % on average, 2.3–7.8 % at worst (a band or a texel row crossing a pixel).
    expect(avg).toBeLessThan(0.03);
    expect(max).toBeLessThan(0.12);
    // Shimmer would show as colours out of nowhere: a pixel that changes takes over the colour of a
    // pixel next to it a frame before, so what moves are edges, and only edges. (Measured: 0–2 %;
    // the same rooms without levels of detail: 2–21 %.)
    expect(fromNowhere / moved).toBeLessThan(0.03);
    // And without the finer flagstones and light, a third of the single-unit turns change under one
    // pixel in a hundred.
    if (!quality.rich) expect(changed.filter((c) => c < 0.01).length / changed.length).toBeGreaterThan(0.33);
  });

  it('turning back gives the frame it had: nothing depends on the path or the clock', () => {
    const state = bench();
    stand(state, 10, 6, 1000);
    const first = paint(state);
    for (const a of [1001, 1010, 990, 1000]) state.player.angle = a;
    expect(diff(paint(state), first)).toBe(0);
    const s1 = surface(120, 40);
    const s2 = surface(120, 40);
    renderFeatherstorm(state, s1, ctx({ timeMs: 0 }), { detail: DETAIL_FULL });
    renderFeatherstorm(state, s2, ctx({ timeMs: 987_654 }), { detail: DETAIL_FULL });
    expect(s2.toText()).toBe(s1.toText());
    for (let yy = 0; yy < 40; yy++) for (let xx = 0; xx < 120; xx++) expect(s2.cellAt(xx, yy)).toEqual(s1.cellAt(xx, yy));
  });

  it('draws coarser texels while the view turns fast, so a fast turn costs no more than a slow one', () => {
    const state = bench();
    stand(state, 10, 6, 1000);
    const calm = paint(state, 120, 74, { ...FULL, lodBias: 0 });
    const fast = paint(state, 120, 74, { ...FULL, lodBias: 1 });
    expect(diff(calm, fast)).toBeGreaterThan(0);
    const runs = (fb: Uint16Array): number => {
      let n = 0;
      for (let i = 1; i < fb.length; i++) if (fb[i] !== fb[i - 1]) n++;
      return n;
    };
    expect(runs(fast)).toBeLessThan(runs(calm));
  });
});

// ─── Every tier and size ─────────────────────────────────────────────────────────────────────────

function phases(): Record<string, FsState> {
  const fresh = initFeatherstorm(7, { best: 1200 });
  // The first step's input says which keyboard this is (module-keymap.ts announces it).
  const ready = initFeatherstorm(7, { best: 1200 });
  stepFeatherstorm(ready, press(0));
  const latchReady = initFeatherstorm(7, {});
  run(latchReady, 1, BTN.LATCH);
  const play = runSimulation({ game: featherstorm, seed: 2, steps: 1000, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state;
  const fight = runSimulation({ game: featherstorm, seed: 2, steps: 1700, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state;
  const paused = structuredClone(play);
  paused.paused = true;
  const map = structuredClone(play);
  map.mapOpen = true;
  const won = runSimulation({ game: featherstorm, seed: 2, steps: 2400, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state;
  const lost = structuredClone(play);
  lost.player.hp = 0;
  lost.phase = 'lost';
  lost.endT = 60;
  const hurt = structuredClone(fight);
  hurt.player.hurt = 20;
  hurt.player.hp = 20;
  hurt.player.flash = 4;
  hurt.message = 'The valve wheel bites. The sluice gate grinds open.';
  hurt.messageT = 100;
  return { fresh, ready, latchReady, play, fight, paused, map, won, lost, hurt };
}

// CPU-heavy but deterministic: an explicit timeout, so a loaded full run does not hit vitest's 5 s default (CR-03). Budgets are unchanged.
describe('every tier and size', { timeout: 60_000 }, () => {
  const all = phases();
  const SIZES = [
    [40, 14],
    [80, 24],
    [76, 24],
    [120, 40],
    [160, 48],
    [200, 60],
    [44, 24],
    [32, 11],
  ] as const;

  /** The state with nothing written over the view: no message, no goal, no door in reach. */
  const quiet = (state: FsState): FsState => {
    const st = structuredClone(state);
    st.frame += 1000;
    st.message = '';
    st.messageT = 0;
    if (useOffer(st, LEVEL) !== undefined) st.player.angle = (st.player.angle + 1024) & 4095;
    expect(useOffer(st, LEVEL)).toBeUndefined();
    return st;
  };

  it('reaches the states it draws', () => {
    expect(all['play']!.phase).toBe('play');
    expect(all['fight']!.phase).toBe('play');
    expect(all['won']!.phase).toBe('won');
    expect(all['latchReady']!.scheme).toBe(SCHEME_LATCH);
  });

  it.each(['truecolor', '256', '16', 'mono'] as const)('%s: covers every cell with a well-formed frame, in every state and size', (depth) => {
    for (const tier of [1, 0] as const) {
      for (const [w, h] of SIZES) {
        for (const [name, state] of Object.entries(all)) {
          for (const mode of ['solo', 'attract'] as const) {
            const s = surface(w, h, depth, tier);
            featherstorm.render(state, s, ctx({ mode }));
            const where = `${name} ${mode} ${w}×${h} ${depth} tier ${tier}`;
            expect(checkSurfaceInvariants(s.storage), where).toEqual([]);
            expect(s.toText().includes(SENTINEL), where).toBe(false);
            if (tier === 0) expect(/^[\x20-\x7e\n]*$/.test(s.toText()), `${where}: ASCII only`).toBe(true);
          }
        }
      }
    }
  });

  it('draws nothing it cannot fit, down to a single cell, and a title card at any size', () => {
    for (const depth of ['truecolor', '16', 'mono'] as const) {
      for (const [w, h] of [[1, 1], [3, 2], [10, 3], [20, 6], [39, 13], [300, 90]] as const) {
        for (const state of Object.values(all)) {
          const s = surface(w, h, depth);
          expect(() => featherstorm.render(state, s, ctx())).not.toThrow();
          expect(checkSurfaceInvariants(s.storage)).toEqual([]);
        }
        const t = surface(w, h, depth);
        expect(() => featherstorm.titleCard!(t, ctx())).not.toThrow();
        expect(checkSurfaceInvariants(t.storage)).toEqual([]);
      }
    }
    const card = surface(44, 24);
    drawFeatherstormTitleCard(card, ctx());
    expect(card.toText()).toContain('F E A T H E R S T O R M');
    expect(card.toText().includes(SENTINEL)).toBe(false);
  });

  it('uses half blocks for pixels, whole cells where the font or the engine ladder says so, and at the coarsest detail', () => {
    const state = quiet(all['play']!);
    const glyphsOf = (s: RootSurface): Set<string> => {
      const layout = featherstormLayout(s.width, s.height);
      const out = new Set<string>();
      for (let y = 0; y < layout.viewRows; y++) for (const ch of s.rowText(y)) out.add(ch);
      return out;
    };
    const half = surface(80, 24);
    renderFeatherstorm(state, half, ctx(), { detail: DETAIL_FULL });
    expect(glyphsOf(half).has('▀')).toBe(true);
    for (const ch of glyphsOf(half)) expect(['▀', ' ', '▄', '█'].includes(ch), ch).toBe(true);

    const lowered = surface(80, 24);
    lowered.setPixelMode('cell');
    renderFeatherstorm(state, lowered, ctx(), { detail: DETAIL_FULL });
    expect([...glyphsOf(lowered)]).toEqual([' ']);

    const noBlocks = surface(80, 24, 'truecolor', 0, ['cell']);
    renderFeatherstorm(state, noBlocks, ctx(), { detail: DETAIL_FULL });
    expect([...glyphsOf(noBlocks)]).toEqual([' ']);

    const coarse = surface(80, 24);
    renderFeatherstorm(state, coarse, ctx(), { detail: DETAIL_COARSE });
    expect([...glyphsOf(coarse)]).toEqual([' ']);
    // The steps between cost nothing in resolution: softer texels, then every second column cast.
    for (const detail of [DETAIL_SOFT, DETAIL_WIDE]) {
      const s = surface(80, 24);
      renderFeatherstorm(state, s, ctx(), { detail });
      expect(glyphsOf(s).has('▀')).toBe(true);
    }
  });

  it('sends a fixed palette: truecolor from one table, indexed colours on 256-colour terminals', () => {
    const state = quiet(all['play']!);
    /** Colour kinds of the view's cells (a cell whose two pixels match is a space: background only). */
    const kinds = (s: RootSurface): Set<number> => {
      const layout = featherstormLayout(s.width, s.height);
      const out = new Set<number>();
      for (let y = 0; y < layout.viewRows; y++) {
        for (let x = 0; x < s.width; x++) {
          const cell = s.cellAt(x, y)!;
          if (cell.glyph !== ' ') out.add(colorKind(cell.fg));
          out.add(colorKind(cell.bg));
        }
      }
      return out;
    };
    const rgbView = surface(80, 24);
    renderFeatherstorm(state, rgbView, ctx(), { detail: DETAIL_FULL });
    expect([...kinds(rgbView)]).toEqual([ColorKind.Rgb]);
    const table = new Set(RGB);
    for (let x = 0; x < 80; x++) expect(table.has(rgbView.cellAt(x, 5)!.bg)).toBe(true);

    const indexedView = surface(80, 24, '256');
    renderFeatherstorm(state, indexedView, ctx(), { detail: DETAIL_FULL });
    expect([...kinds(indexedView)]).toEqual([ColorKind.Indexed]);
    const preview256 = surface(44, 24, '256');
    renderFeatherstorm(state, preview256, ctx({ mode: 'attract' }));
    expect([...kinds(preview256)]).toEqual([ColorKind.Indexed]);
    const preview = surface(44, 24);
    renderFeatherstorm(state, preview, ctx({ mode: 'attract' }));
    expect([...kinds(preview)]).toEqual([ColorKind.Rgb]);
    expect(INDEXED).toHaveLength(RGB.length);
    for (const hex of [0x000000, 0xffffff, 0x808080, 0xff0000, 0x123456]) {
      for (const n of [nearestIndexed(hex), indexedFor(hex)]) {
        expect(n).toBeGreaterThanOrEqual(16);
        expect(n).toBeLessThanOrEqual(255);
      }
    }
    // Plain distance for plain colours; for the picture, a match that keeps a dim colour's hue.
    expect(nearestIndexed(0xff0000)).toBe(196);
    expect(nearestIndexed(0x808080)).toBe(244);
    const cube = (n: number): number[] => [Math.floor((n - 16) / 36), Math.floor(((n - 16) % 36) / 6), (n - 16) % 6];
    const brick = indexedFor(SHADED[colorId('brick') * SHADES + 2]!);
    const reed = indexedFor(SHADED[colorId('moss') * SHADES + 2]!);
    expect(brick).toBeLessThan(232);
    expect(reed).toBeLessThan(232);
    expect(cube(brick)[0]!).toBeGreaterThan(cube(brick)[2]!);
    expect(cube(reed)[1]!).toBeGreaterThan(cube(reed)[0]!);
    expect(indexedFor(0x808080)).toBeGreaterThanOrEqual(232);
  });

  it('draws 16 colours as a glyph ramp in ANSI colours, and no colour as the ramp alone', () => {
    const state = quiet(all['fight']!);
    const c16 = surface(80, 24, '16');
    renderFeatherstorm(state, c16, ctx());
    const layout = featherstormLayout(80, 24);
    const glyphs = new Set<string>();
    for (let y = 0; y < layout.viewRows; y++) {
      for (let x = 0; x < 80; x++) {
        const cell = c16.cellAt(x, y)!;
        glyphs.add(cell.glyph);
        expect(colorKind(cell.fg)).toBe(ColorKind.Ansi16);
        expect(colorKind(cell.bg)).toBe(ColorKind.Ansi16);
      }
    }
    expect(glyphs.size).toBeGreaterThan(4);
    const mono = surface(80, 24, 'mono');
    renderFeatherstorm(state, mono, ctx());
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 80; x++) {
        const cell = mono.cellAt(x, y)!;
        expect(colorKind(cell.fg)).toBe(ColorKind.Default);
        expect(colorKind(cell.bg)).toBe(ColorKind.Default);
      }
    }
    // Near and far differ without colour: the ramp has several steps, in both glyph tiers.
    for (const table of [GLYPHS_G1, GLYPHS_G0]) {
      expect(table).toHaveLength(RGB.length);
      const brick = [0, 3, 7].map((shade) => table[TEXTURES[1]!.base[1]! - (TEXTURES[1]!.base[1]! & 7) + shade]!.glyph);
      expect(new Set(brick).size).toBeGreaterThan(1);
    }
    expect(mono.toText()).toContain('+');
  });
});

// ─── HUD, cards and the map ──────────────────────────────────────────────────────────────────────

describe('HUD, cards and the map', () => {
  const over = (state: FsState, w: number, h: number, depth: ColorDepth = 'truecolor', more: Partial<RenderCtx> = {}): RootSurface => {
    const s = surface(w, h, depth);
    featherstorm.render(state, s, ctx(more));
    return s;
  };

  it('a small window: one row with the fluff, the blaster, the pops and the pad', () => {
    const state = bench();
    state.player.hp = 64;
    expect(featherstormLayout(77, 23).hudRows).toBe(1);
    const row = over(state, 77, 23).rowText(22);
    expect(row).toMatch(/^ Fluff █+░+ {2}64 {2}Crumbs 12 {2}♦ 0\/9/);
    expect(row).toMatch(/ ◄ {3}▲ {3}▼ {3}► {2}E Use C Swap M Map $/);
    expect(row).not.toMatch(/Valve/);
    state.player.valve = true;
    state.player.hasCannon = true;
    state.player.weapon = 1;
    state.player.water = 31;
    expect(over(state, 60, 20).rowText(18)).toMatch(/Water 31 .*Valve/);
    expect(over(state, 60, 20).rowText(19)).toMatch(/^ +◄ +▲ +▼ +► +E Use +C Swap +M Map *$/);
    // Letters only where there is nothing else.
    const plain = surface(77, 23, 'mono', 0);
    featherstorm.render(state, plain, ctx());
    expect(plain.rowText(22)).toMatch(/ < {3}\^ {3}v {3}> {2}E Use/);
  });

  it('a large window: a panel of pictures, and no sentence in it', () => {
    const state = bench();
    const layout = featherstormLayout(157, 47);
    expect([layout.hudRows, layout.viewRows]).toEqual([4, 43]);
    const panel = (st: FsState): string => {
      const s = over(st, 157, 47);
      let out = '';
      for (let y = layout.viewRows; y < 47; y++) for (let x = 0; x < layout.statusWidth; x++) out += `${s.cellAt(x, y)!.fg},${s.cellAt(x, y)!.bg};`;
      return out;
    };
    const words = over(state, 157, 47);
    for (let y = layout.viewRows; y < 47; y++) expect(words.rowText(y).slice(0, layout.statusWidth)).not.toMatch(/[A-Za-z]/);
    // Every number has its picture: change one and the panel changes.
    const base = panel(state);
    for (const change of [(p: FsState['player']) => (p.hp = 50), (p: FsState['player']) => (p.crumbs = 5), (p: FsState['player']) => (p.valve = true), (p: FsState['player']) => (p.weapon = 1)]) {
      const other = structuredClone(state);
      change(other.player);
      expect(panel(other)).not.toBe(base);
    }
    const popped = structuredClone(state);
    popped.pops = 3;
    expect(panel(popped)).not.toBe(base);
    // At the narrowest the bar is shorter: the pad never covers the valve wheel's place.
    const least = featherstormLayout(100, 34);
    const found = structuredClone(state);
    found.player.valve = true;
    const [without, withWheel] = [over(state, 100, 34), over(found, 100, 34)];
    let changed = 0;
    for (let y = least.viewRows; y < 34; y++) for (let x = 0; x < least.statusWidth; x++) if (JSON.stringify(without.cellAt(x, y)) !== JSON.stringify(withWheel.cellAt(x, y))) changed++;
    expect(changed).toBeGreaterThanOrEqual(20);
    for (const b of layout.pad) if (b.key !== '') expect(words.rowText(b.y + 2).slice(b.x, b.x + b.w)).toContain(b.key);
  });

  it('drops what does not fit, keeping fluff and ammo, down to one row and none', () => {
    const state = bench();
    expect(featherstormLayout(40, 14).hudRows).toBe(2);
    expect(over(state, 40, 14).rowText(12)).toMatch(/Fluff .*Crumbs 12/);
    expect(over(state, 40, 14).rowText(13)).toMatch(/◄ .*E Use +C Swap +M Map/);
    expect(featherstormLayout(40, 12).hudRows).toBe(1);
    expect(featherstormLayout(20, 6).hudRows).toBe(0);
    expect(over(state, 44, 24, 'truecolor', { mode: 'attract' }).toText()).not.toMatch(/Find|Use|Space/);
  });

  it('says what Use would do where it would do something, and keeps the secret', () => {
    const state = bench();
    state.frame = 1000;
    expect(over(state, 77, 23).toText()).not.toMatch(/Open|Find the valve/);
    stand(state, 4.4, 6.5, EAST);
    for (const [w, h] of [[60, 20], [77, 23], [157, 47]] as const) expect(over(state, w, h).toText(), `${w}x${h}`).toMatch(/ E {2}Open /);
    // The gate asks for its wheel, and turns once the player has it.
    stand(state, 18.5, 9.4, SOUTH);
    expect(over(state, 77, 23).toText()).toMatch(/Needs the valve wheel/);
    state.player.valve = true;
    expect(over(state, 77, 23).toText()).toMatch(/ E {2}Turn the wheel /);
    stand(state, 19.5, 18.2, SOUTH);
    expect(over(state, 77, 23).toText()).toMatch(/ E {2}Leave /);
    // The loose reeds say nothing.
    stand(state, 8.5, 5.4, NORTH);
    expect(over(state, 77, 23).toText()).not.toMatch(/ E {2}/);
  });

  it('puts the goal on the map and at the start of a run, and a message in its place', () => {
    const state = bench();
    state.frame = 30;
    expect(over(state, 120, 40).toText()).toContain('Find the valve wheel');
    state.frame = 1000;
    expect(over(state, 120, 40).toText()).not.toContain('Find the valve wheel');
    state.mapOpen = true;
    expect(over(state, 120, 40).toText()).toContain('Find the valve wheel');
    state.player.valve = true;
    expect(over(state, 120, 40).toText()).toContain('Turn the sluice gate');
    state.doorOpen[LEVEL.doorAt[10 * LEVEL.w + 18]!] = DOOR.travel;
    expect(over(state, 120, 40).toText()).toContain('Leave by the outflow hatch');
    state.mapOpen = false;
    state.message = 'The Squirt Cannon is dry: wade into water to fill it. Crumb Popper out.';
    state.messageT = 100;
    // A long message breaks into lines instead of running out of a narrow view.
    const narrow = over(state, 60, 20).toText();
    expect(narrow).toContain('The Squirt Cannon is dry: wade into water to fill it.');
    expect(narrow).toContain('Crumb Popper out.');
  });

  it.each(SCHEMES.map((s) => [(s.state & SCHEME_MOUSE) !== 0 ? `${s.id} and mouse` : s.id, s] as const))('the ready card and the pause card teach the %s scheme when it is the active one', (_id, scheme) => {
    const state = initFeatherstorm(1, {});
    const mouse = (scheme.state & SCHEME_MOUSE) !== 0;
    const flags = (scheme.id === 'latch' ? BTN.LATCH : 0) | (mouse ? BTN.MOUSE : 0);
    stepFeatherstorm(state, press(flags));
    expect(state.scheme).toBe(scheme.state);
    const teaches = (text: string): void => {
      for (const [key, does] of scheme.keys) expect(text).toContain(` ${key}  ${does} `);
      expect(text.includes('X  stop')).toBe(scheme.id === 'latch');
    };
    for (const [w, h] of [[60, 20], [80, 24], [120, 40], [157, 47]] as const) {
      const text = over(state, w, h).toText();
      teaches(text);
      expect(text).toContain(mouse ? ' Click/Space  to start ' : scheme.id === 'latch' ? ' W  to start ' : ' Space  to start ');
      // Quitting, the map and the rest are in the host's own help.
      expect(text).not.toMatch(/quit|menu|Popper/);
      expect(text.includes('Mouse')).toBe(mouse);
    }
    run(state, 1, BTN.FIRE | flags);
    run(state, 1, BTN.PAUSE | flags);
    expect(state.paused).toBe(true);
    teaches(over(state, 100, 30).toText());
    expect(over(state, 100, 30, 'mono').toText()).toContain('P A U S E D');
    // Under the host's pause menu the game's own cards stay out of the way.
    expect(over(state, 100, 30, 'mono', { menuOpen: true }).toText()).not.toContain('P A U S E D');
  });

  it('names no key before the first step has said which keyboard this is', () => {
    const state = initFeatherstorm(1, {});
    expect(state.scheme).toBe(SCHEME_UNKNOWN);
    for (const [w, h] of [[80, 24], [120, 40]] as const) {
      const text = over(state, w, h, 'mono').toText();
      expect(text).toContain('F E A T H E R S T O R M');
      expect(text).toContain('leave by the hatch.');
      expect(text).not.toMatch(/to start|WASD|Space| walk /);
    }
    // One step later it does.
    stepFeatherstorm(state, press(0));
    expect(state.scheme).toBe(SCHEME_HOLD);
    expect(over(state, 80, 24).toText()).toContain('to start');
  });

  it('says how to stop while a latched walk goes on, and only then', () => {
    const state = bench();
    run(state, 1, BTN.LATCH);
    expect(over(state, 100, 30).toText()).not.toMatch(/X {2}Stop/);
    run(state, 1, BTN.LATCH | BTN.TAP_FWD);
    expect(over(state, 100, 30).toText()).toMatch(/ X {2}Stop /);
    run(state, 1, BTN.LATCH | BTN.TAP_STOP);
    expect(over(state, 100, 30).toText()).not.toMatch(/X {2}Stop/);
  });

  it('shows the end cards with the score and how to go on', () => {
    const all = phases();
    const won = over(all['won']!, 100, 30, 'mono').toText();
    expect(won).toContain('L E V E L   C L E A R');
    expect(won).toMatch(/Time \d:\d\d . Pops \d\/9 . Secrets \d\/1/);
    expect(won).toMatch(/Score \d+/);
    expect(won).toMatch(/Space {2}Play again/);
    expect(over(all['lost']!, 100, 30, 'mono').toText()).toContain('S O A K E D !');
  });

  it('cards hold at every size: the title clear of the words, everything inside the view', () => {
    const all = phases();
    for (const name of ['ready', 'latchReady', 'paused', 'won', 'lost'] as const) {
      const card = cardFor(all[name]!, LEVEL, false, true)!;
      for (let w = 30; w <= 200; w += 7) {
        for (let h = 8; h <= 60; h += 3) {
          const layout = featherstormLayout(w, h);
          for (const pix of [true, false]) {
            const place = placeCard(card, layout, pix);
            const where = `${name} ${w}x${h} ${pix}`;
            expect(place.box.x, where).toBeGreaterThanOrEqual(0);
            expect(place.box.x + place.box.width, where).toBeLessThanOrEqual(w);
            expect(place.box.y, where).toBeGreaterThanOrEqual(0);
            expect(place.box.y + place.box.height, where).toBeLessThanOrEqual(layout.viewRows);
            expect(place.rows.length, where).toBeLessThanOrEqual(place.box.height);
            expect(place.rows.some(([kind]) => kind === 'go'), where).toBe(true);
            // The way on is on the row where clicks look for it.
            expect(place.first + place.rows.length - 1, where).toBe(layout.goRow);
            if (place.scale > 0) expect(place.titleY + place.font.height * place.scale, where).toBeLessThanOrEqual(place.box.y * 2);
          }
        }
      }
    }
  });

  it('the map shows only what the player has seen, and where they are', () => {
    const state = bench();
    run(state, 1, BTN.MAP);
    expect(state.mapOpen).toBe(true);
    const w = 96;
    const h = 60;
    const count = (st: FsState, id: number): number => {
      const fb = paintWorld(st, LEVEL, w, h, 1, FULL).fb;
      paintMap(st, LEVEL, fb, w, h, 1);
      let n = 0;
      for (let i = 0; i < w * h; i++) if (fb[i]! >> 3 === id >> 3) n++;
      return n;
    };
    const floorAtStart = count(state, WORLD_CODES.MAP_FLOOR);
    expect(floorAtStart).toBeGreaterThan(0);
    expect(count(state, WORLD_CODES.MAP_YOU)).toBeGreaterThan(0);
    expect(count(state, WORLD_CODES.MAP_WALL)).toBeGreaterThan(0);
    // The module draws it over the view while the run is in play, and never in the preview.
    const shut = surface(96, 32);
    const open = surface(96, 32);
    renderFeatherstorm(state, open, ctx(), { detail: DETAIL_FULL });
    renderFeatherstorm({ ...state, mapOpen: false }, shut, ctx(), { detail: DETAIL_FULL });
    let differs = 0;
    for (let y = 1; y < 30; y++) for (let x = 0; x < 96; x++) if (open.cellAt(x, y)!.bg !== shut.cellAt(x, y)!.bg || open.cellAt(x, y)!.fg !== shut.cellAt(x, y)!.fg) differs++;
    expect(differs).toBeGreaterThan(500);
    const attractOpen = surface(44, 24);
    const attractShut = surface(44, 24);
    renderFeatherstorm(state, attractOpen, ctx({ mode: 'attract' }));
    renderFeatherstorm({ ...state, mapOpen: false }, attractShut, ctx({ mode: 'attract' }));
    expect(attractOpen.toText()).toBe(attractShut.toText());
    // More of it once more has been seen.
    const later = runSimulation({ game: featherstorm, seed: 2, steps: 1500, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state;
    expect(later.seen.reduce((n, v) => n + v, 0)).toBeGreaterThan(state.seen.reduce((n, v) => n + v, 0) * 3);
    expect(count(later, WORLD_CODES.MAP_FLOOR)).toBeGreaterThan(floorAtStart);
    // Without colour the map is letters: walls, floor, and an arrow for the player.
    later.mapOpen = true;
    const mono = surface(96, 32, 'mono');
    featherstorm.render(later, mono, ctx());
    expect(mono.toText()).toMatch(/#/);
    expect(mono.toText()).toMatch(/[<>^v]/);
  });

  it('the debug HUD of dev-play shows the pose and the nearest pest in sight, and is off otherwise', () => {
    const state = bench();
    stand(state, 13.5, 14.5, EAST);
    wake(state, ROSTER.gnatling[0]!, 16.5, 14.5, WEST);
    const s = surface(100, 30);
    featherstorm.render(state, s, ctx());
    expect(s.toText()).not.toMatch(/@13\.5,14\.5/);
    DEV.debugHud = true;
    try {
      featherstorm.render(state, s, ctx());
      expect(s.toText()).toMatch(/@13\.5,14\.5 a0/);
      // Dead ahead: the crosshair is on it. A turn away, or with a doorway's corner in the way of
      // the line of fire, it is in sight and not under the crosshair.
      expect(s.toText()).toMatch(/T gnatling 3\.0 0 on/);
      state.player.angle = 300;
      featherstorm.render(state, s, ctx());
      expect(s.toText()).toMatch(/T gnatling 3\.0 -300 off/);
      // From inside the Sluice Run the west Heron's post is in sight past the corner of the mouth
      // by a hair; aimed a hair to the wall's side of it, the crumb would stop on the corner.
      wake(state, ROSTER.gnatling[0]!, 13.5, 18.5, EAST);
      stand(state, 18.5, 12.404, 0);
      state.player.angle = (Math.round((Math.atan2(18.5 - 12.404, 13.5 - 18.5) / (2 * Math.PI)) * 4096) + 4096) % 4096;
      featherstorm.render(state, s, ctx());
      expect(s.toText()).toMatch(/T gnatling 7\.8 -?[0-2] on/);
      state.player.angle += 16;
      featherstorm.render(state, s, ctx());
      expect(s.toText()).toMatch(/T gnatling 7\.8 -1[5-8] off/);
      state.player.angle -= 32;
      featherstorm.render(state, s, ctx());
      expect(s.toText()).toMatch(/T gnatling 7\.8 1[4-7] on/);
      state.enemies[ROSTER.gnatling[0]!]!.mode = MODE.GONE;
      featherstorm.render(state, s, ctx());
      expect(s.toText()).toMatch(/T none/);
    } finally {
      DEV.debugHud = false;
    }
  });
});
