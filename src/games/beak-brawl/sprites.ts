/**
 * The four ducks, drawn from one rig: a body, a head, a beak, two legs and a wing that reaches
 * where a pose says, plus what makes each fighter itself (Quill's scarf, Bruna's bulk and belt, Zip's
 * crest and goggles, Mandy's long neck and parasol). A pose is a handful of numbers, so every
 * fighter has every pose, at any scale, and a new fighter is a row in two tables.
 *
 * Sprites are cached by fighter, pose, scale and variant. Looks only; the simulation never sees them.
 */

import type { Color } from '../../engine/contracts/index.js';
import { TRANSPARENT, mix, rgb } from '../../engine/contracts/index.js';
import type { PoseId } from './data.js';
import { canvas, dot, ellipse, fillRect, stroke, type Canvas } from './paint.js';

/** Sprite box in units (one unit is one pixel at scale 1): the feet stand at (ORIGIN_X, 0) on its bottom row. */
export const SPRITE_W = 46;
export const SPRITE_H = 28;
export const ORIGIN_X = 23;

/** Drawn as: the fighter's colours, the second player's colours in a mirror match, one-colour solid, one-colour outline. */
export const Variant = Object.freeze({ COLOR: 0, ALT: 1, SOLID: 2, OUTLINE: 3 } as const);

/** The two colours of the one-colour path. */
export const ON: Color = rgb(255, 255, 255);
export const OFF: Color = rgb(0, 0, 0);

interface Look {
  readonly body: Color;
  readonly wing: Color;
  readonly belly: Color;
  readonly beak: Color;
  readonly feet: Color;
  readonly eye: Color;
  /** What marks the fighter: scarf, belt, crest, parasol. */
  readonly mark: Color;
  readonly mark2: Color;
}

interface Rig {
  readonly rx: number;
  readonly ry: number;
  readonly head: number;
  readonly neck: number;
  readonly leg: number;
  readonly beak: number;
  readonly looks: readonly [Look, Look];
  /** 0 scarf, 1 belt, 2 crest and goggles, 3 parasol. */
  readonly kit: number;
}

const c = (hex: number): Color => rgb((hex >> 16) & 255, (hex >> 8) & 255, hex & 255);
const INK = c(0x1c1a24);

const RIGS: readonly Rig[] = Object.freeze([
  // Quill: the yellow all-rounder with a red scarf.
  {
    rx: 4.6,
    ry: 4.2,
    head: 3.2,
    neck: 0,
    leg: 2.5,
    beak: 2.4,
    kit: 0,
    looks: [
      { body: c(0xf4c531), wing: c(0xd99a1c), belly: c(0xf9df7a), beak: c(0xee7a22), feet: c(0xee7a22), eye: INK, mark: c(0xd63b2f), mark2: c(0xa82a22) },
      { body: c(0xf6efd0), wing: c(0xcbbf95), belly: c(0xffffff), beak: c(0xee7a22), feet: c(0xee7a22), eye: INK, mark: c(0x2f6fd8), mark2: c(0x1f4fa0) },
    ],
  },
  // Bruna: the big brown grappler with a teal belt.
  {
    rx: 6.2,
    ry: 5.0,
    head: 3.4,
    neck: 0,
    leg: 2.5,
    beak: 2.4,
    kit: 1,
    looks: [
      { body: c(0x9a6238), wing: c(0x6f4526), belly: c(0xe9d3a4), beak: c(0xe9982c), feet: c(0xe9982c), eye: INK, mark: c(0x2fb3a6), mark2: c(0x1f7f76) },
      { body: c(0x6d7684), wing: c(0x4a515c), belly: c(0xd9dee6), beak: c(0xe9982c), feet: c(0xe9982c), eye: INK, mark: c(0xe0457b), mark2: c(0xa82f5a) },
    ],
  },
  // Zip: the small teal rushdown with a pink crest and goggles.
  {
    rx: 3.6,
    ry: 3.2,
    head: 2.8,
    neck: 0,
    leg: 2,
    beak: 2,
    kit: 2,
    looks: [
      { body: c(0x35b8cc), wing: c(0x1f8597), belly: c(0x9fe3ee), beak: c(0xf6a21e), feet: c(0xf6a21e), eye: INK, mark: c(0xf2558f), mark2: c(0x2b2f57) },
      { body: c(0x8fd651), wing: c(0x5fa02f), belly: c(0xd3f2ad), beak: c(0xf6a21e), feet: c(0xf6a21e), eye: INK, mark: c(0xf2a13a), mark2: c(0x2b2f57) },
    ],
  },
  // Mandy: the long-necked fencer in cream and plum with a rose parasol.
  {
    rx: 4.0,
    ry: 3.6,
    head: 2.7,
    neck: 1.8,
    leg: 3,
    beak: 2.2,
    kit: 3,
    looks: [
      { body: c(0xf3ecdd), wing: c(0xe0762e), belly: c(0x7355ad), beak: c(0xe9503a), feet: c(0xe9982c), eye: INK, mark: c(0xe84a70), mark2: c(0xfff4f6) },
      { body: c(0xcfe4f3), wing: c(0x3f8fc2), belly: c(0x35507f), beak: c(0xe9503a), feet: c(0xe9982c), eye: INK, mark: c(0x3fae6f), mark2: c(0xf0fff4) },
    ],
  },
]);

/** How a pose bends the rig. Units; x is forward, y is up. */
interface Bend {
  /** Body offset. */
  readonly bx: number;
  readonly by: number;
  /** Body width and height, as multiples. */
  readonly wide: number;
  readonly tall: number;
  /** Head offset. */
  readonly hx: number;
  readonly hy: number;
  /** Where the wing tip is, from the body's middle; undefined folds it. */
  readonly wing?: readonly [number, number];
  readonly wing2?: readonly [number, number];
  /** 0 standing, 1 and 2 the two walking steps, 3 tucked in the air, 4 wide. */
  readonly legs: number;
  /** A leg stretched to here, from the body's middle. */
  readonly kick?: readonly [number, number];
  readonly beakOpen: boolean;
  /** 0 open, 1 shut. */
  readonly eye: number;
  /** Lying on the floor; upside-down. */
  readonly lie: boolean;
  readonly flip: boolean;
  /** Mandy's parasol: 0 shouldered, 1 along the wing, 2 open in front. */
  readonly prop: number;
}

const REST: Bend = Object.freeze({ bx: 0, by: 0, wide: 1, tall: 1, hx: 0, hy: 0, legs: 0, beakOpen: false, eye: 0, lie: false, flip: false, prop: 0 });
const bend = (over: Partial<Bend>): Bend => Object.freeze({ ...REST, ...over });

const BENDS: Readonly<Record<PoseId, Bend>> = Object.freeze({
  idle: REST,
  /** Standing, further down in the breath; and with the eye shut. */
  breathe: bend({ by: -0.5, tall: 0.95, wide: 1.04, hy: -0.35 }),
  blink: bend({ eye: 1 }),
  walk1: bend({ legs: 1 }),
  walk2: bend({ legs: 2, by: 0.6 }),
  crouch: bend({ by: -1.6, tall: 0.8, wide: 1.1, hy: -0.4, legs: 4 }),
  jump: bend({ legs: 3, wing: [-3.5, -1.5], hy: 0.6, tall: 1.06, wide: 0.95 }),
  fall: bend({ legs: 4, wing: [-4.5, 5], wing2: [3.5, 5.5], hy: -0.3 }),
  jabWind: bend({ wing: [-3, 1.5], hx: -0.6 }),
  jab: bend({ wing: [7, 1.2], hx: 0.8, bx: 0.6, prop: 1 }),
  heavyWind: bend({ wing: [-4, 4.5], hx: -1, bx: -0.6 }),
  heavy: bend({ wing: [9, 2], hx: 1.6, bx: 1.4, legs: 1, beakOpen: true, prop: 1 }),
  sweep: bend({ by: -1.8, tall: 0.8, hx: -1.2, hy: -0.6, kick: [9, -1.6], legs: 4, prop: 1 }),
  airKick: bend({ legs: 3, kick: [7, -4], wing: [-3, 4], prop: 1 }),
  grab: bend({ wing: [6.5, 2.4], wing2: [6.5, -0.8], hx: 1.4, bx: 1, beakOpen: true, legs: 1 }),
  thrown: bend({ flip: true, eye: 1, beakOpen: true, wing: [-4, 2] }),
  guard: bend({ wing: [3.4, 3.6], hx: -0.8, hy: -0.5, tall: 0.94, legs: 4, prop: 2 }),
  hit: bend({ hx: -2.6, hy: -0.4, bx: -0.8, wing: [-4.5, 3.5], eye: 1, beakOpen: true }),
  airHit: bend({ hx: -2.6, hy: 0.2, wing: [-4.5, 3.5], kick: [4.5, 1], legs: 3, eye: 1, beakOpen: true }),
  down: bend({ lie: true, eye: 1 }),
  getup: bend({ by: -1.4, tall: 0.85, hx: 0.8, hy: -0.6, legs: 4 }),
  toss: bend({ wing: [6, 4.6], hx: 0.8, beakOpen: true }),
  rise: bend({ wing: [2.5, 7.5], wing2: [-3, 6.5], by: 0.8, legs: 0, beakOpen: true, prop: 1 }),
  lunge: bend({ wing: [8.5, 0.4], hx: 2.4, bx: 1.8, legs: 1, prop: 1 }),
  dash: bend({ wing: [-5.5, 1.2], hx: 2.6, hy: -0.8, bx: 0.8, tall: 0.86, wide: 1.12, legs: 1 }),
  spin: bend({ wing: [8, 1.4], wing2: [-8, 1.4], beakOpen: true }),
  belly: bend({ bx: 2.6, wide: 1.22, hx: -2.2, wing: [-3.5, 2.5], legs: 1, beakOpen: true }),
  thrust: bend({ wing: [7.5, 1.4], hx: 1.8, bx: 1.2, legs: 1, prop: 1 }),
  stance: bend({ wing: [3.2, 2.2], hx: -0.4, legs: 4, prop: 2 }),
  flurry: bend({ hx: 3.2, hy: -0.6, bx: 0.8, wing: [-4, 2.6], beakOpen: true, legs: 1 }),
  burst: bend({ wing: [7, 5.5], wing2: [-7, 5.5], by: 0.8, beakOpen: true }),
  win: bend({ wing: [3, 7.5], wing2: [-3.5, 7], by: 0.8, beakOpen: true }),
});

const CACHE = new Map<number, Canvas>();
/** Every pose there is. */
export const POSE_IDS: readonly PoseId[] = Object.freeze(Object.keys(BENDS) as PoseId[]);

/** The sprite of a fighter in a pose: SPRITE_W × SPRITE_H units at `scale`, facing right. */
export function sprite(fighter: number, pose: PoseId, scale: number, variant: number): Canvas {
  const key = ((fighter * 64 + POSE_IDS.indexOf(pose)) * 8 + scale) * 4 + variant;
  let made = CACHE.get(key);
  if (made === undefined) {
    made = draw(RIGS[fighter] ?? RIGS[0]!, BENDS[pose] ?? REST, scale, variant);
    CACHE.set(key, made);
  }
  return made;
}

function draw(rig: Rig, b: Bend, s: number, variant: number): Canvas {
  const out = canvas(SPRITE_W * s, SPRITE_H * s);
  const mono = variant >= Variant.SOLID;
  const look = rig.looks[variant === Variant.ALT ? 1 : 0];
  const body = mono ? ON : look.body;
  const wing = mono ? ON : look.wing;
  const belly = mono ? ON : look.belly;
  const beak = mono ? ON : look.beak;
  const feet = mono ? ON : look.feet;
  const eye = mono ? OFF : look.eye;
  const mark = mono ? ON : look.mark;
  const mark2 = mono ? OFF : look.mark2;
  // Units to pixels: x forward from the feet, y up from the floor.
  const X = (u: number): number => (ORIGIN_X + u) * s;
  const Y = (u: number): number => (SPRITE_H - u) * s;
  const oval = (ux: number, uy: number, rx: number, ry: number, color: Color): void => ellipse(out, X(ux), Y(uy), rx * s, ry * s, color);
  const line = (x0: number, y0: number, x1: number, y1: number, r: number, color: Color): void => stroke(out, X(x0), Y(y0), X(x1), Y(y1), r * s, color);

  if (b.lie) {
    // On its back: the body along the floor, the head behind, the feet in the air.
    // Drawn around the middle, so that it is no wider behind than a standing fighter's reach in front.
    const ry = rig.ry * 0.62;
    const o = rig.head * 0.55 + rig.beak * 0.3;
    oval(o + 0.5, ry, rig.rx * 1.15, ry, body);
    oval(o + 1, ry * 0.9, rig.rx * 0.6, ry * 0.55, belly);
    oval(o - rig.rx - rig.head * 0.45, rig.head * 0.85, rig.head * 0.9, rig.head * 0.85, body);
    line(o - rig.rx - rig.head * 1.2, rig.head * 0.9, o - rig.rx - rig.head * 1.2 - rig.beak * 0.6, rig.head * 1.5, 0.6, beak);
    line(o + rig.rx * 0.7, ry * 1.6, o + rig.rx * 0.9, ry * 2 + 1.6, 0.55, feet);
    line(o + rig.rx * 0.2, ry * 1.6, o + rig.rx * 0.3, ry * 2 + 1.2, 0.55, feet);
    if (rig.kit === 3) line(o - rig.rx, 0.6, o + rig.rx + 3, 0.6, 0.5, mark);
    return finish(out, variant);
  }

  const rx = rig.rx * b.wide;
  const ry = rig.ry * b.tall;
  const air = b.legs === 3;
  const cx = b.bx;
  const cy = rig.leg + ry + b.by;
  const hip = cy - ry * 0.75;
  // Legs: from the hips to the feet. In the air they hang short.
  const foot = (hx: number, fx: number, fy: number): void => {
    line(hx, hip, fx, fy + 0.5, 0.55, feet);
    fillRect(out, X(fx - 0.4), Y(fy + 0.9), Math.ceil(2.2 * s), Math.max(1, Math.round(0.9 * s)), feet);
  };
  const step = b.legs === 1 ? 1.8 : b.legs === 2 ? -1.2 : b.legs === 4 ? 2.2 : 0;
  const ground = air ? hip - rig.leg * 0.55 : 0;
  if (b.kick === undefined) foot(cx - 1.3, cx - 1.3 - step, ground);
  foot(cx + 1.3, cx + 1.3 + (b.legs === 4 ? step : step * 0.8), ground);
  if (b.kick !== undefined) {
    const kx = cx + b.kick[0];
    const ky = Math.max(0.6, cy + b.kick[1]);
    line(cx + 0.5, hip + 0.4, kx, ky, 0.75, feet);
    oval(kx + 0.4, ky, 1.3, 0.9, feet);
  }
  // Tail, body, belly.
  oval(cx - rx * 0.95, cy + ry * 0.45, 1.5, 1.2, wing);
  // From twice the size on the underside is in its own shadow.
  if (!mono && s >= 2) oval(cx, cy, rx, ry, mix(body, INK, 0.22));
  oval(cx, cy + (!mono && s >= 2 ? ry * 0.09 : 0), rx, ry * (!mono && s >= 2 ? 0.93 : 1), body);
  oval(cx + rx * 0.3, cy - ry * 0.2, rx * 0.55, ry * 0.6, belly);
  if (rig.kit === 1) fillRect(out, X(cx - rx * 0.92), Y(cy - ry * 0.05), Math.round(rx * 1.84 * s), Math.max(1, Math.round(1.1 * s)), mark);
  if (rig.kit === 3) oval(cx - rx * 0.55, cy + ry * 0.75, 1.6, 2.4, wing);
  // Head and neck.
  const hx = cx + rx * 0.5 + b.hx;
  const hy = cy + ry * 0.55 + rig.head * 0.75 + rig.neck + b.hy;
  if (rig.neck > 0) line(cx + rx * 0.4, cy + ry * 0.5, hx - 0.3, hy - rig.head * 0.5, 1.15, body);
  oval(hx, hy, rig.head, rig.head, body);
  if (rig.kit === 0) {
    // The scarf: a band under the head and an end that trails behind.
    line(hx - rig.head * 0.85, hy - rig.head * 0.9, hx + rig.head * 0.6, hy - rig.head * 0.95, 0.7, mark);
    line(hx - rig.head * 0.8, hy - rig.head * 0.9, hx - rig.head * 0.8 - 2.6 - Math.abs(b.hx) * 0.4, hy - rig.head * 0.9 - (air ? -1.4 : 1.2), 0.6, mark);
  }
  if (rig.kit === 2) {
    // The crest: three spikes swept back; and the goggles' strap.
    for (let i = 0; i < 3; i++) line(hx - 0.4 - i * 0.9, hy + rig.head * 0.8, hx - 1.6 - i * 1.1, hy + rig.head * 0.8 + 1.9 - i * 0.3, 0.5, mark);
    // Without colour the strap would cut the head in two: there it is part of the silhouette.
    fillRect(out, X(hx - rig.head * 0.95), Y(hy + rig.head * 0.45), Math.round(rig.head * 1.9 * s), Math.max(1, Math.round(0.8 * s)), mono ? ON : mark2);
  }
  // Beak: one wedge, or two halves when open.
  const bx0 = hx + rig.head * 0.75;
  const beakY = hy - rig.head * 0.15;
  if (b.beakOpen) {
    line(bx0, beakY + 0.5, bx0 + rig.beak, beakY + 1.2, 0.5, beak);
    line(bx0, beakY - 0.5, bx0 + rig.beak, beakY - 1.2, 0.5, beak);
  } else {
    line(bx0, beakY, bx0 + rig.beak, beakY - 0.2, 0.7, beak);
  }
  // Eye: a dot, or a dash when shut.
  const ex = hx + rig.head * 0.3;
  const ey = hy + rig.head * 0.3;
  if (b.eye === 1) fillRect(out, X(ex - 0.6), Y(ey), Math.max(2, Math.round(1.6 * s)), Math.max(1, Math.round(0.5 * s)), eye);
  else {
    fillRect(out, X(ex - 0.2), Y(ey + 0.4), Math.max(1, Math.round(0.9 * s)), Math.max(1, Math.round(0.9 * s)), eye);
    // From twice the size on there is room for the light in it.
    if (!mono && s >= 2) fillRect(out, X(ex - 0.2) + Math.round(0.45 * s), Y(ey + 0.4), Math.max(1, Math.round(0.35 * s)), Math.max(1, Math.round(0.35 * s)), rgb(255, 255, 255));
  }
  // Wings: folded on the side, or stretched to where the pose says.
  const sx = cx + rx * 0.15;
  const sy = cy + ry * 0.25;
  if (b.wing2 !== undefined) {
    line(sx - 1, sy, cx + b.wing2[0], cy + b.wing2[1], 0.9, wing);
    oval(cx + b.wing2[0], cy + b.wing2[1], 1.25, 1.25, wing);
  }
  if (b.wing === undefined) oval(cx - rx * 0.15, cy + ry * 0.05, rx * 0.55, ry * 0.5, wing);
  else {
    line(sx, sy, cx + b.wing[0], cy + b.wing[1], 1, wing);
    oval(cx + b.wing[0], cy + b.wing[1], 1.35, 1.35, wing);
  }
  if (rig.kit === 3) parasol(b, cx, cy, rx, mark, mark2, line, oval);
  if (b.flip) {
    // Thrown: the same drawing, turned over.
    const d = out.data;
    const h = out.height;
    const w = out.width;
    for (let y = 0; y < h >> 1; y++) {
      for (let x = 0; x < w; x++) {
        const a = y * w + x;
        const z = (h - 1 - y) * w + x;
        const t = d[a]!;
        d[a] = d[z]!;
        d[z] = t;
      }
    }
    // The feet were on the floor; now the head is. Lift it so it floats where the thrower holds it.
    const lift = (SPRITE_H - Math.ceil(hy + rig.head + 2)) * s;
    d.copyWithin(lift * w, 0, (h - lift) * w);
    d.fill(TRANSPARENT, 0, lift * w);
  }
  return finish(out, variant);
}

/** Mandy's parasol: shouldered, pointed along her wing, or open in front of her. */
function parasol(
  b: Bend,
  cx: number,
  cy: number,
  rx: number,
  mark: Color,
  rib: Color,
  line: (x0: number, y0: number, x1: number, y1: number, r: number, color: Color) => void,
  oval: (ux: number, uy: number, rx: number, ry: number, color: Color) => void,
): void {
  if (b.prop === 2) {
    // Open towards the opponent: a canopy standing on its edge.
    const px = cx + rx + 2.4;
    oval(px, cy + 1.4, 1.6, 5.2, mark);
    line(px - 0.2, cy + 1.4, px - 2.6, cy + 1.4, 0.4, rib);
    return;
  }
  if (b.prop === 1 && b.wing !== undefined) {
    // Closed, pointed where the wing points and reaching well past it.
    const wx = cx + b.wing[0];
    const wy = cy + b.wing[1];
    const len = Math.hypot(b.wing[0], b.wing[1]) || 1;
    const ux = b.wing[0] / len;
    const uy = b.wing[1] / len;
    line(wx - ux * 2, wy - uy * 2, wx + ux * 6.5, wy + uy * 6.5, 0.6, mark);
    line(wx + ux * 6.5, wy + uy * 6.5, wx + ux * 7.6, wy + uy * 7.6, 0.35, rib);
    return;
  }
  // Closed, over the shoulder.
  line(cx + 0.5, cy - 0.5, cx - rx - 2.2, cy + 7.2, 0.55, mark);
}

/** The one-colour outline: keeps the edge of the shape and what is dark inside it. */
function finish(out: Canvas, variant: number): Canvas {
  if (variant !== Variant.OUTLINE) return out;
  const { width: w, height: h, data: d } = out;
  const src = d.slice();
  const lit = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && src[y * w + x] !== TRANSPARENT;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (src[i] === TRANSPARENT) continue;
      const edge = !lit(x - 1, y) || !lit(x + 1, y) || !lit(x, y - 1) || !lit(x, y + 1);
      d[i] = edge ? ON : OFF;
    }
  }
  return out;
}

/** A small mark above a fighter's head in the one-colour path: `1` or `2`. */
export function drawSeatMark(c: Canvas, x: number, y: number, seat: number, color: Color): void {
  if (seat === 0) {
    fillRect(c, x, y, 1, 3, color);
  } else {
    fillRect(c, x - 1, y, 1, 3, color);
    fillRect(c, x + 1, y, 1, 3, color);
  }
  dot(c, x, y + 4, color);
}
