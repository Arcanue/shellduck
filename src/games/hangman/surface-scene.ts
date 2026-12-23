/**
 * Hangman's picture: the balloon ride. No gallows and no figure.
 *
 * A duckling rides a wicker basket under seven balloons, over a pond at dusk. Every lost balloon
 * (a wrong letter, or the hint) pops with a small burst and the basket settles lower. With the last
 * balloon gone the basket lands on the pond with a splash and floats there: ducks swim, so nobody
 * comes to harm. A solved word lifts the basket back up among sparkles.
 *
 * Two drawings of the same scene:
 * - half-block pixels where the terminal has them and colour: sky, sun, far bank, water, reeds,
 *   round balloons on strings, the basket and the duckling's head;
 * - a text picture everywhere else (no colour, ASCII-only terminals): `O` balloons over a `\___/`
 *   basket above `~` water, in two sizes.
 *
 * The picture reads only public round facts (balloons lost, the round's outcome and its timers),
 * never the secret. All motion comes from the simulation's own timers, so a frame is a pure
 * function of the state; reduced motion shows each change at once, without bursts or easing.
 */

import type { Color, Rect, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, hex, mix } from '../../engine/contracts/index.js';
import { END_ANIM, MAX_BALLOONS, POP_ANIM, SINK_ANIM } from './module-state.js';
import type { HmPalette } from './palette.js';

/** The order the balloon slots pop in: the outer ones first, the middle of the lower row last. */
export const POP_ORDER: readonly number[] = Object.freeze([0, 3, 4, 6, 1, 2, 5]);

/** True while the balloon in `slot` (0–6) is still up after `lost` pops. */
export function balloonUp(slot: number, lost: number): boolean {
  return POP_ORDER.indexOf(slot) >= lost;
}

/** What the picture shows of a round. */
export interface SceneFacts {
  /** Balloons popped, 0–7. */
  readonly lost: number;
  /** Steps since the last pop (255 = long ago). */
  readonly popFrames: number;
  /** The round has ended, and the guesser solved the word. */
  readonly over: boolean;
  readonly solved: boolean;
  readonly overFrames: number;
}

export interface SceneLook {
  readonly pal: HmPalette;
  readonly mono: boolean;
  /** Half-block pixels and colour: the pixel picture. */
  readonly half: boolean;
  readonly tier: number;
  readonly reduced: boolean;
}

/** Draws the picture into `rect` of `view`. */
export function drawScene(view: Surface, rect: Rect, look: SceneLook, facts: SceneFacts): void {
  if (rect.width <= 0 || rect.height <= 0) return;
  const v = view.view(rect);
  if (look.half) pixelScene(v, look, facts);
  else textScene(v, look, facts);
}

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// ─── The pixel picture ───────────────────────────────────────────────────────────────────────────

/** Balloon slots in the cluster: four above, three below, in balloon radii from the cluster's top centre. */
const SLOT_X: readonly number[] = [-3, -1, 1, 3, -2, 0, 2];
const SLOT_ROW: readonly number[] = [0, 0, 0, 0, 1, 1, 1];
/** A balloon is a little taller than wide; the lower row sits this far under the upper one. */
const TALL = 1.12;
const ROW_STEP = 1.58;

/** Sizes of the picture's parts for a `pw × ph` pixel area. */
export interface SceneGeometry {
  readonly pw: number;
  readonly ph: number;
  /** First water row. */
  readonly waterY: number;
  /** Balloon radius. */
  readonly r: number;
  readonly cx: number;
  /** Rows from the top of the balloons to the basket's rim, and the basket's size. */
  readonly rimDrop: number;
  readonly basketW: number;
  readonly basketH: number;
  /** The rig's top row with every balloon up, and with none (the basket in the water). */
  readonly topHigh: number;
  readonly topLow: number;
}

export function sceneGeometry(pw: number, ph: number): SceneGeometry {
  const waterY = Math.max(1, Math.min(ph - 1, Math.round(ph * 0.8)));
  const r = Math.max(1.5, Math.min(pw * 0.095, waterY * 0.07, 9));
  const strings = Math.max(3, Math.round(r * 2.2));
  const basketH = Math.max(2, Math.round(r * 1.7));
  const basketW = Math.max(5, Math.round(r * 3.4) | 1);
  const rimDrop = Math.ceil(r * (2 * TALL + ROW_STEP)) + strings;
  // Sunk, the basket sits two fifths under the water line.
  const sunk = Math.max(1, Math.round(basketH * 0.4));
  const topLow = waterY + sunk - rimDrop - basketH;
  const topHigh = Math.min(Math.round(ph * 0.04), topLow - sunk - 1);
  return { pw, ph, waterY, r, cx: Math.floor(pw / 2), rimDrop, basketW, basketH, topHigh, topLow };
}

/** The rig's top row after `lost` balloons (fractions while the basket is settling). */
export function rigTop(g: SceneGeometry, lost: number): number {
  const k = Math.max(0, Math.min(1, lost / MAX_BALLOONS));
  return Math.round(g.topHigh + (g.topLow - g.topHigh) * k);
}

/** Centre of the balloon in `slot`, for a rig whose top row is `top`. */
function balloonAt(g: SceneGeometry, top: number, slot: number): { readonly x: number; readonly y: number } {
  return { x: g.cx + 0.5 + SLOT_X[slot]! * g.r * 0.98, y: top + g.r * TALL + SLOT_ROW[slot]! * g.r * ROW_STEP };
}

const BLACK = hex('#000000');

/** A filled ellipse; rows in its lower part take `shade` when one is given. */
function disc(v: Surface, cx: number, cy: number, rx: number, ry: number, color: Color, shade?: Color): void {
  const y0 = Math.floor(cy - ry);
  const y1 = Math.ceil(cy + ry);
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5 - cy) / ry;
    if (dy < -1 || dy > 1) continue;
    const hw = rx * Math.sqrt(1 - dy * dy);
    const x0 = Math.round(cx - hw);
    const x1 = Math.round(cx + hw);
    if (x1 > x0) v.fillPixels({ x: x0, y, width: x1 - x0, height: 1 }, shade !== undefined && dy > 0.5 ? shade : color);
  }
}

function line(v: Surface, x0: number, y0: number, x1: number, y1: number, color: Color): void {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
  for (let s = 0; s <= steps; s++) v.plot(Math.round(x0 + ((x1 - x0) * s) / steps), Math.round(y0 + ((y1 - y0) * s) / steps), color);
}

/** A small fixed scatter for glints: the same row always gets the same dashes. */
function scatter(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Eight directions of a pop burst and of the splash. */
const BURST: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.7, 0.7],
  [0, 1],
  [-0.7, 0.7],
  [-1, 0],
  [-0.7, -0.7],
  [0, -1],
  [0.7, -0.7],
];

/** Sparkles around the balloons after a solved word, in balloon radii from the cluster's centre. */
const SPARKLES: readonly (readonly [number, number])[] = [
  [-4.8, -0.6],
  [4.6, 0.2],
  [-3.4, 2.9],
  [3.8, 3.1],
  [-5.6, 1.8],
  [5.6, -1.4],
  [0.4, -1.9],
  [-1.8, 4.4],
];

function pixelScene(v: Surface, look: SceneLook, f: SceneFacts): void {
  const { pal, reduced } = look;
  const art = pal.art;
  const pw = v.width;
  const ph = v.height * 2;
  const g = sceneGeometry(pw, ph);
  const wy = g.waterY;

  // Sky: a dusk gradient (bands of exact palette colours below truecolor).
  if (art.flat) {
    const b1 = Math.round(wy * 0.45);
    const b2 = Math.round(wy * 0.75);
    v.fillPixels({ x: 0, y: 0, width: pw, height: b1 }, art.skyTop);
    v.fillPixels({ x: 0, y: b1, width: pw, height: b2 - b1 }, art.skyMid);
    v.fillPixels({ x: 0, y: b2, width: pw, height: wy - b2 }, art.skyLow);
  } else {
    for (let y = 0; y < wy; y++) {
      const t = y / wy;
      v.fillPixels({ x: 0, y, width: pw, height: 1 }, t < 0.55 ? mix(art.skyTop, art.skyMid, t / 0.55) : mix(art.skyMid, art.skyLow, (t - 0.55) / 0.45));
    }
  }
  // A low sun, half behind the far bank, and two flat clouds.
  const sunX = Math.round(pw * 0.8);
  const sunR = Math.max(2, Math.min(12, Math.min(pw, ph) * 0.1));
  disc(v, sunX, wy, sunR, sunR, art.sun);
  if (ph >= 24) {
    disc(v, pw * 0.2, wy * 0.22, pw * 0.13, Math.max(1, pw * 0.028), art.cloud);
    disc(v, pw * 0.72, wy * 0.4, pw * 0.1, Math.max(1, pw * 0.022), art.cloud);
  }
  const bankH = Math.max(1.5, ph * 0.045);
  for (let x = 0; x < pw; x++) {
    const hb = Math.max(1, Math.round(bankH * (0.6 + 0.4 * Math.sin(x * 0.19 + 0.7) * Math.cos(x * 0.053 + 2))));
    v.fillPixels({ x, y: wy - hb, width: 1, height: hb }, art.bank);
  }
  // The pond, with the sun's path and a few glints on it.
  for (let y = wy; y < ph; y++) {
    v.fillPixels({ x: 0, y, width: pw, height: 1 }, art.flat ? art.water : mix(art.water, art.waterDeep, (y - wy) / Math.max(1, ph - wy)));
  }
  for (let y = wy + 1; y < ph; y += 2) {
    const k = (y - wy - 1) / 2;
    const half = Math.round(sunR * (1 - k * 0.22));
    if (half >= 1) v.fillPixels({ x: sunX - half, y, width: half * 2, height: 1 }, art.sun);
    const h = scatter(y * 31 + pw);
    v.fillPixels({ x: h % pw, y, width: 2 + (h >>> 8) % 3, height: 1 }, art.glint);
  }
  if (pw >= 24) {
    // Reeds on the near shore and a lily pad.
    const reeds: readonly (readonly [number, number])[] = [
      [2, 0.14],
      [4, 0.08],
      [7, 0.17],
    ];
    for (const [x, tall] of reeds) {
      const top = wy - Math.round(ph * tall);
      v.fillPixels({ x, y: top, width: 1, height: ph - top }, art.reed);
      v.fillPixels({ x: x - 1, y: top, width: 2, height: Math.max(2, Math.round(ph * 0.04)) }, art.reed);
    }
    disc(v, pw * 0.88, wy + (ph - wy) * 0.6, Math.max(2, pw * 0.045), 1, art.pad);
  }

  // The rig: where it hangs now.
  const settle = reduced || f.popFrames >= SINK_ANIM || f.lost <= 0 ? 0 : 1 - smooth(f.popFrames / SINK_ANIM);
  let top = rigTop(g, f.lost - settle);
  if (f.over && f.solved) {
    // Solved: the balloons that are left carry the basket back up.
    const rise = reduced ? 1 : smooth(f.overFrames / END_ANIM);
    top = Math.round(top + (g.topHigh - top) * rise);
  }
  const rimY = top + g.rimDrop;
  const halfW = Math.floor(g.basketW / 2);
  const cx = g.cx;

  // Strings first, then the balloons over their upper ends.
  for (let slot = 0; slot < MAX_BALLOONS; slot++) {
    if (!balloonUp(slot, f.lost)) continue;
    const b = balloonAt(g, top, slot);
    line(v, b.x - 0.5, b.y + g.r * TALL, cx + SLOT_X[slot]! * 0.4 * Math.min(2, halfW / 3), rimY, art.string);
  }
  for (let slot = 0; slot < MAX_BALLOONS; slot++) {
    if (!balloonUp(slot, f.lost)) continue;
    const b = balloonAt(g, top, slot);
    const c = art.balloons[slot]!;
    disc(v, b.x, b.y, g.r, g.r * TALL, c, art.flat ? undefined : mix(c, BLACK, 0.22));
    if (g.r >= 2) v.fillPixels({ x: Math.round(b.x - g.r * 0.45), y: Math.round(b.y - g.r * 0.6), width: g.r >= 4 ? 2 : 1, height: 1 }, art.shine);
  }
  // A pop: a short burst where the balloon was.
  if (!reduced && f.lost > 0 && f.popFrames < POP_ANIM) {
    const slot = POP_ORDER[f.lost - 1]!;
    const b = balloonAt(g, top, slot);
    const t = (f.popFrames + 1) / POP_ANIM;
    const d = g.r * (0.5 + 1.1 * t);
    for (const [dx, dy] of BURST) v.plot(Math.round(b.x - 0.5 + dx * d), Math.round(b.y - 0.5 + dy * d), t < 0.5 ? art.balloons[slot]! : art.shine);
  }

  // The duckling's head over the rim, then the basket in front of it.
  const headR = Math.max(1.5, Math.min(6, g.r * 0.8));
  const headY = rimY - headR * 0.55;
  if (headY + headR <= wy + 1 || rimY <= wy) {
    disc(v, cx + 0.5, headY, headR, headR, pal.duck, art.flat ? undefined : pal.duckShade);
    v.fillPixels({ x: Math.round(cx + 0.5 + headR), y: Math.round(headY - 0.5), width: Math.max(1, Math.round(headR * 0.6)), height: headR >= 4 ? 2 : 1 }, pal.beak);
    v.plot(Math.round(cx + headR * 0.35), Math.round(headY - headR * 0.3 - 0.5), art.eye);
  }
  for (let k = 0; k < g.basketH; k++) {
    const y = rimY + k;
    // What is under the water line is under water.
    if (y >= wy) break;
    const inset = Math.floor((k * g.basketW * 0.18) / g.basketH);
    const x0 = cx - halfW + inset;
    const w = g.basketW - 2 * inset;
    if (k === 0) v.fillPixels({ x: x0, y, width: w, height: 1 }, art.basketRim);
    else if (art.flat) v.fillPixels({ x: x0, y, width: w, height: 1 }, k % 2 === 0 ? art.basket : art.basketDark);
    else for (let x = x0; x < x0 + w; x++) v.plot(x, y, (x + k) % 2 === 0 ? art.basket : art.basketDark);
  }

  if (f.over && !f.solved) {
    // Landed: ripples either side of the basket, and for a moment the splash.
    if (wy < ph) {
      v.fillPixels({ x: cx - halfW - 4, y: wy, width: 3, height: 1 }, art.splash);
      v.fillPixels({ x: cx + halfW + 2, y: wy, width: 3, height: 1 }, art.splash);
    }
    if (wy + 2 < ph) {
      v.fillPixels({ x: cx - halfW - 8, y: wy + 2, width: 4, height: 1 }, art.splash);
      v.fillPixels({ x: cx + halfW + 5, y: wy + 2, width: 4, height: 1 }, art.splash);
    }
    if (!reduced && f.overFrames < END_ANIM) {
      const t = f.overFrames / END_ANIM;
      for (let i = 0; i < 6; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const reach = (halfW + 1 + (i >> 1) * 2) * (0.4 + 0.9 * t);
        const up = (2 + (i >> 1) * 1.6) * g.r * 4 * t * (1 - t);
        v.plot(Math.round(cx + side * reach), Math.round(wy - 1 - up), art.splash);
      }
    }
  }
  if (f.over && f.solved) {
    const midY = top + g.r * (TALL + ROW_STEP / 2);
    SPARKLES.forEach(([dx, dy], i) => {
      if (!reduced && f.overFrames < END_ANIM && ((f.overFrames >> 2) + i) % 3 === 0) return;
      const x = Math.round(cx + dx * g.r);
      const y = Math.round(midY + dy * g.r);
      v.plot(x, y, art.sun);
      if (g.r >= 3) {
        v.plot(x - 1, y, art.sun);
        v.plot(x + 1, y, art.sun);
        v.plot(x, y - 1, art.sun);
        v.plot(x, y + 1, art.sun);
      }
    });
  }
}

// ─── The text picture ────────────────────────────────────────────────────────────────────────────

interface Sprite {
  readonly w: number;
  readonly h: number;
  /** Where each balloon slot sits, and what one looks like. */
  readonly balloons: readonly (readonly [number, number])[];
  readonly balloon: (tier: number) => string;
  /** Rows of strings, the duckling's head, rows of basket: [row, column, text]. */
  readonly strings: readonly (readonly [number, number, string])[];
  readonly head: readonly [number, number, string];
  readonly basket: readonly (readonly [number, number, string])[];
}

const SMALL: Sprite = {
  w: 9,
  h: 5,
  balloons: [
    [1, 0],
    [3, 0],
    [5, 0],
    [7, 0],
    [2, 1],
    [4, 1],
    [6, 1],
  ],
  balloon: (tier) => (tier >= 1 ? '●' : 'O'),
  strings: [[2, 3, '\\|/']],
  head: [3, 3, '(o>'],
  basket: [[4, 2, '\\___/']],
};

const BIG: Sprite = {
  w: 15,
  h: 7,
  balloons: [
    [0, 0],
    [4, 0],
    [8, 0],
    [12, 0],
    [2, 1],
    [6, 1],
    [10, 1],
  ],
  balloon: () => '(_)',
  strings: [
    [2, 4, '\\  |  /'],
    [3, 5, '\\ | /'],
  ],
  head: [4, 6, '(o>'],
  basket: [
    [5, 4, '\\-----/'],
    [6, 5, '\\___/'],
  ],
};

/** The text picture's sprite and where its top row sits, for a `w × h` cell area. */
export function textRig(w: number, h: number, lost: number, solved: boolean): { readonly big: boolean; readonly x: number; readonly top: number; readonly waterRows: number } {
  const big = w >= 23 && h >= 12;
  const sprite = big ? BIG : SMALL;
  const waterRows = h >= 8 ? 2 : 1;
  // Sunk, the basket's last row lies on the first row of water.
  const low = h - waterRows - sprite.h + 1;
  const high = Math.min(0, low - 1);
  const top = solved ? high : lost >= MAX_BALLOONS ? low : high + Math.round(((low - 1 - high) * Math.max(0, lost)) / (MAX_BALLOONS - 1));
  return { big, x: Math.floor((w - sprite.w) / 2), top, waterRows };
}

function textScene(v: Surface, look: SceneLook, f: SceneFacts): void {
  const { pal, mono, reduced } = look;
  const w = v.width;
  const h = v.height;
  const rig = textRig(w, h, f.lost, f.over && f.solved);
  const sprite = rig.big ? BIG : SMALL;
  const style = (fg: Color, attrs = 0): Style => (mono ? (attrs !== 0 ? { attrs } : {}) : { fg, bg: pal.base, ...(attrs !== 0 ? { attrs } : {}) });

  for (let k = 0; k < rig.waterRows; k++) {
    const y = h - rig.waterRows + k;
    for (let x = 0; x < w; x++) if (k === 0 || (x + k) % 4 < 2) v.set(x, y, '~', style(pal.waterMark));
  }
  const x0 = rig.x;
  const y0 = rig.top;
  const up = f.lost < MAX_BALLOONS;
  if (up) for (const [row, col, text] of sprite.strings) v.text(x0 + col, y0 + row, text, style(pal.muted));
  for (let slot = 0; slot < MAX_BALLOONS; slot++) {
    if (!balloonUp(slot, f.lost)) continue;
    const [bx, by] = sprite.balloons[slot]!;
    v.text(x0 + bx, y0 + by, sprite.balloon(look.tier), style(pal.balloonMarks[slot]!, Attr.Bold));
  }
  if (!reduced && f.lost > 0 && f.popFrames < POP_ANIM) {
    const [bx, by] = sprite.balloons[POP_ORDER[f.lost - 1]!]!;
    v.set(x0 + bx + (rig.big ? 1 : 0), y0 + by, '*', style(pal.text, Attr.Bold));
  }
  v.text(x0 + sprite.head[1], y0 + sprite.head[0], sprite.head[2], style(pal.duckMark, Attr.Bold));
  for (const [row, col, text] of sprite.basket) v.text(x0 + col, y0 + row, text, style(pal.soft));

  if (f.over && !f.solved && !reduced && f.overFrames < END_ANIM) {
    // The splash: drops either side of the basket.
    const [row, col, text] = sprite.basket[0]!;
    v.set(x0 + col - 2, y0 + row - 1, "'", style(pal.waterMark));
    v.set(x0 + col + text.length + 1, y0 + row - 1, "'", style(pal.waterMark));
  }
  if (f.over && f.solved) {
    const marks: readonly (readonly [number, number])[] = [
      [-2, 0],
      [sprite.w + 1, 1],
      [-3, 2],
      [sprite.w + 2, 3],
    ];
    marks.forEach(([dx, dy], i) => {
      if (!reduced && f.overFrames < END_ANIM && ((f.overFrames >> 2) + i) % 3 === 0) return;
      v.set(x0 + dx, y0 + dy, '*', style(pal.accent, Attr.Bold));
    });
  }
}
