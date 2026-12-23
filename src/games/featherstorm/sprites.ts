/**
 * Sprite art: the pests, the pickups, the effects and the two blasters, painted with a few shapes
 * each (paint.ts). Every design here is Featherstorm's own: clockwork and creatures of a waterworks,
 * popped into confetti, never hurt.
 *
 * A sprite is one or more frames of colour ids (palette.ts; NONE is see-through) plus its size in
 * the world. The renderer scales frames to their distance and clips them against the walls. The
 * blasters are painted at the size of the view instead, so their edges are as fine as its pixels.
 */

import { W_CANNON, W_POPPER, WEAPONS } from './sim-tuning.js';
import { IdPix, type Frame } from './paint.js';
import { NONE } from './palette.js';

export type { Frame } from './paint.js';

export interface Sprite {
  readonly frames: readonly Frame[];
  /** Width and height in tiles, and how far its feet are above the floor. */
  readonly width: number;
  readonly height: number;
  readonly lift: number;
}

type Draw = (p: IdPix) => void;

function sprite(w: number, h: number, width: number, height: number, lift: number, outlined: boolean, ...draws: readonly Draw[]): Sprite {
  const frames = draws.map((draw) => {
    const p = new IdPix(w, h);
    draw(p);
    if (outlined) p.outline();
    return Object.freeze({ w, h, px: p.px });
  });
  return Object.freeze({ frames: Object.freeze(frames), width, height, lift });
}

// ─── The pests ───────────────────────────────────────────────────────────────────────────────────
// Frames: 0 and 1 alternate while it lives, 2 is the telegraph before it attacks.

/** Gnatling: a fuzzy plum gnat that hovers at chest height. */
const gnat =
  (pose: 'up' | 'down' | 'bite'): Draw =>
  (p) => {
    const wingY = pose === 'down' ? 13 : 5;
    for (const side of [-1, 1]) {
      p.ellipse(14 + side * 8.5, wingY, 5, pose === 'down' ? 2.6 : 3.8, 'wing');
      p.ellipse(14 + side * 8.5, wingY, 2.6, 1.4, 'white');
      p.line(14 + side * 3, 18, 14 + side * 5, 21.5, 1.2, 'outline');
    }
    p.ellipse(14, 13, 7, 7, 'plum');
    p.ellipse(13.5, 11, 5.5, 4.4, 'plumLight');
    for (const side of [-1, 1]) {
      p.line(14 + side * 2, 6, 14 + side * 3.6, 3, 1, 'outline');
      p.ellipse(14 + side * 3.1, 10.6, 2.4, 2.6, 'white');
      p.rect(14 + side * 2.6 - 1, 10, 2, 2.4, 'eye');
      // Brows: it is cross.
      p.line(14 + side * 1.2, 8.8, 14 + side * 5, 7.4, 1.2, 'outline');
    }
    if (pose === 'bite') {
      p.ellipse(14, 16.2, 4.2, 2.8, 'outline');
      for (let i = 0; i < 4; i++) p.rect(10.8 + i * 1.8, 14, 1, 1.6, 'white');
    } else p.rect(12.4, 15, 3.2, 1.2, 'outline');
  };
export const GNATLING = sprite(28, 23, 0.56, 0.46, 0.3, true, gnat('up'), gnat('down'), gnat('bite'));

/** Snapjaw: a wind-up turtle bot with a key in its shell. */
const snap =
  (pose: 'left' | 'right' | 'bite'): Draw =>
  (p) => {
    // The key turns: seen flat, then from its edge.
    p.rect(18, 1, 2, 5, 'tin');
    if (pose === 'right') p.rect(17.4, 0, 3.2, 3, 'tinLight');
    else {
      p.ellipse(15, 2, 3, 2, 'tinLight');
      p.ellipse(23, 2, 3, 2, 'tinLight');
    }
    p.ellipse(19, 15.5, 16.5, 11, 'brass');
    p.clear(0, 17, 38, 8);
    for (const [i, x] of [7, 14, 24, 31].entries()) p.ellipse(x, 21.6 + ((i % 2 === 0) === (pose === 'left') ? -0.8 : 0.4), 3, 2.4, 'olive');
    p.rect(6, 17, 26, 4, 'brassDark');
    p.ellipse(15, 10.5, 9, 4.5, 'brassLight');
    p.ellipse(15.6, 11.6, 8.4, 4, 'brass');
    // The plates of the shell.
    p.line(12, 5.6, 9, 16, 1.1, 'brassDark');
    p.line(26, 5.6, 29, 16, 1.1, 'brassDark');
    p.line(5.5, 11.6, 32.5, 11.6, 1.1, 'brassDark');
    p.rect(3, 16, 32, 1.6, 'brassDark');
    for (const x of [6, 13, 24, 31]) p.rect(x, 16, 1.2, 1.2, 'brassLight');
    // The head under the rim.
    if (pose === 'bite') {
      p.ellipse(19, 18, 11, 6, 'olive');
      p.ellipse(19, 18.4, 8.6, 4, 'eye');
      for (let i = 0; i < 6; i++) {
        p.poly([11 + i * 2.8, 14.6, 13.8 + i * 2.8, 14.6, 12.4 + i * 2.8, 17.4], 'white');
        p.poly([11 + i * 2.8, 22.4, 13.8 + i * 2.8, 22.4, 12.4 + i * 2.8, 19.6], 'white');
      }
    } else {
      p.ellipse(19, 18.4, 9, 4.4, 'olive');
      p.ellipse(19, 17.4, 7.4, 2.4, 'oliveLight');
      p.line(12, 20.2, 26, 20.2, 1, 'outline');
    }
    for (const x of [13, 25]) {
      p.ellipse(x, pose === 'bite' ? 13 : 16.6, 2.4, 2.2, 'white');
      p.rect(x - 0.9, pose === 'bite' ? 12.4 : 16.2, 1.8, 2, 'eye');
    }
  };
export const SNAPJAW = sprite(38, 25, 0.78, 0.5, 0, true, snap('left'), snap('right'), snap('bite'));

/** Heron Sentry: a tin heron at its post; it rears back with a ball of mud before it throws. */
const heron =
  (pose: 'still' | 'blink' | 'throw'): Draw =>
  (p) => {
    for (const x of [10, 15]) {
      p.line(x, 30, x, 42, 1.4, 'orangeDark');
      p.line(x - 2, 42.6, x + 2.4, 42.6, 1.4, 'orange');
      p.rect(x - 1, 35.4, 2, 1.6, 'orange');
    }
    p.ellipse(12.5, 24, 8, 8.4, 'tin');
    p.ellipse(11, 21.4, 5.4, 5, 'tinLight');
    p.poly([4.8, 21, 20.6, 21, 17, 33, 9, 33], 'tinDark');
    p.poly([7, 21, 18.4, 21, 15.6, 30, 10, 30], 'tin');
    for (const y of [23, 26, 29]) p.line(8.4, y, 17, y, 0.9, 'tinDark');
    const back = pose === 'throw' ? -3.4 : 0;
    p.line(12.6, 18, 12 + back * 0.6, 12, 3.4, 'tin');
    p.line(12 + back * 0.6, 12, 13 + back, 7, 3, 'tinLight');
    p.ellipse(13.4 + back, 5.6, 4.4, 3.8, 'tin');
    p.ellipse(12.8 + back, 4.4, 3, 2, 'tinLight');
    p.line(10 + back, 3, 5.4 + back, 1.4, 1.2, 'tinDark');
    if (pose === 'throw') {
      p.poly([16.6 + back, 3, 23 + back, 0.8, 17 + back, 5.4], 'beak');
      p.poly([16.6 + back, 6, 22 + back, 9, 16 + back, 8.4], 'beak');
      p.ellipse(21.4 + back, 4.8, 3.6, 3.6, 'mudDark');
      p.ellipse(20.8 + back, 4, 2.2, 2, 'mud');
    } else p.poly([16.6, 4.4, 25, 6.4, 16.6, 8.2], 'beak');
    p.rect(14.4 + back, 4, 2.2, pose === 'blink' ? 1 : 2.2, 'eye');
  };
export const HERON = sprite(26, 44, 0.54, 0.92, 0, true, heron('still'), heron('blink'), heron('throw'));

/** Sprites by enemy kind index (level.ts ENEMY_KINDS: gnatling, snapjaw, heron). */
export const ENEMY_SPRITES: readonly Sprite[] = Object.freeze([GNATLING, SNAPJAW, HERON]);

/** The "it has seen you" mark over an enemy's head. */
export const ALERT_MARK = sprite(6, 13, 0.1, 0.22, 0, true, (p) => {
  p.rect(1, 1, 4, 7, 'gold');
  p.rect(1, 9, 4, 3, 'gold');
});

// ─── Pickups ─────────────────────────────────────────────────────────────────────────────────────

const BREAD = sprite(22, 14, 0.42, 0.27, 0.03, true, (p) => {
  p.ellipse(11, 7.4, 9.6, 5.6, 'breadDark');
  p.ellipse(10.6, 6.2, 8.8, 4.4, 'bread');
  for (const x of [6.4, 10.4, 14.4]) p.line(x, 4, x + 1.8, 7, 1.3, 'crumb');
});

const CANISTER = sprite(14, 22, 0.24, 0.37, 0.02, true, (p) => {
  p.rect(5, 1, 4, 3, 'tinLight');
  p.rect(1.6, 4, 10.8, 17, 'can');
  p.rect(3, 5, 2, 15, 'canLight');
  p.rect(1.6, 4, 10.8, 1.4, 'canLight');
  p.ellipse(7.6, 14, 2.6, 2.6, 'white');
  p.poly([5.4, 13, 9.8, 13, 7.6, 8.4], 'white');
});

const VALVE = sprite(24, 24, 0.44, 0.44, 0.12, true, (p) => {
  p.ellipse(12, 12, 11, 11, 'gold');
  p.ellipse(12, 12, 11, 11, 'orange');
  p.ellipse(11.6, 11.4, 10.4, 10.4, 'gold');
  const hole = new IdPix(24, 24);
  hole.ellipse(12, 12, 7.4, 7.4, 'gold');
  for (let i = 0; i < hole.px.length; i++) if (hole.px[i] !== NONE) p.px[i] = NONE;
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI) / 3 + 0.26;
    p.line(12 - Math.cos(a) * 8, 12 - Math.sin(a) * 8, 12 + Math.cos(a) * 8, 12 + Math.sin(a) * 8, 1.9, 'gold');
  }
  p.ellipse(12, 12, 3, 3, 'orange');
  p.ellipse(11.6, 11.6, 1.6, 1.6, 'white');
});

const CANNON_PICKUP = sprite(30, 17, 0.58, 0.33, 0.05, true, (p) => {
  p.ellipse(12, 5, 6, 3.8, 'orangeDark');
  p.ellipse(11.4, 4.4, 5, 2.8, 'orange');
  p.rect(2, 6.4, 24, 5, 'teal');
  p.rect(2, 9.8, 24, 1.6, 'tealDark');
  p.rect(4, 7, 18, 1.2, 'canLight');
  p.rect(25, 5.4, 4, 7, 'tinDark');
  p.poly([6, 11.4, 11, 11.4, 9, 16, 5, 16], 'tealDark');
  p.rect(14, 11.4, 4, 3, 'orangeDark');
});

const GOLDEN_CRUMB = sprite(14, 14, 0.26, 0.26, 0.16, true, (p) => {
  p.poly([7, 1, 9.2, 5, 13, 7, 9.2, 9, 7, 13, 4.8, 9, 1, 7, 4.8, 5], 'gold');
  p.ellipse(6.6, 6.6, 1.8, 1.8, 'white');
});

/** Sprites by pickup kind index (level.ts PICKUP_KINDS: bread, canister, valve, cannon, crumb). */
export const PICKUP_SPRITES: readonly Sprite[] = Object.freeze([BREAD, CANISTER, VALVE, CANNON_PICKUP, GOLDEN_CRUMB]);

// ─── Shots and effects ───────────────────────────────────────────────────────────────────────────

/** A Heron's ball of mud in flight. */
export const PELLET_SPRITE = sprite(12, 12, 0.2, 0.2, 0.39, true, (p) => {
  p.ellipse(6, 6, 4.8, 4.8, 'mudDark');
  p.ellipse(5.2, 5, 3, 2.8, 'mud');
});

const CONFETTI = ['pink', 'lime', 'gold', 'white', 'orange', 'drop'];
/** Confetti `t` of the way out: feathers and springs flying off, falling a little, getting fewer. */
const burst =
  (t: number, still: number): Draw =>
  (p) => {
    if (t < 0.3) {
      p.ellipse(15, 15, 5 + t * 14, 5 + t * 14, 'gold');
      p.ellipse(15, 15, 3 + t * 9, 3 + t * 9, 'white');
    }
    for (let i = 0; i < still; i++) {
      const a = i * 2.399;
      const r = (6 + ((i * 7) % 9)) * (0.4 + t);
      const x = 15 + Math.cos(a) * r;
      const y = 15 + Math.sin(a) * r * 0.9 + t * t * 5;
      p.rect(x - 1, y - 1, i % 3 === 0 ? 3 : 2, i % 3 === 0 ? 1 : 2, CONFETTI[i % CONFETTI.length]!);
    }
  };
const POP = sprite(30, 30, 0.86, 0.86, 0.02, false, burst(0, 8), burst(0.25, 16), burst(0.55, 18), burst(0.8, 14), burst(1, 9));

const PUFF = sprite(
  12,
  12,
  0.28,
  0.28,
  0.35,
  false,
  (p) => {
    p.ellipse(6, 6, 4, 4, 'crumb');
    p.ellipse(5.6, 5.6, 2.2, 2.2, 'white');
  },
  (p) => {
    for (const [x, y] of [[2, 3], [8, 1], [10, 6], [3, 9], [7, 10], [5, 5]] as const) p.rect(x, y, 2, 1, 'crumb');
  },
);

const SPLASH = sprite(
  18,
  14,
  0.42,
  0.33,
  0.28,
  false,
  (p) => {
    p.ellipse(9, 8, 6, 4.4, 'can');
    p.ellipse(8.6, 7.4, 4, 2.6, 'drop');
    p.ellipse(8, 6.8, 1.8, 1.4, 'white');
  },
  (p) => {
    for (const [x, y] of [[1, 5], [4, 1], [8, 3], [12, 0], [15, 4], [16, 9], [3, 10], [12, 11], [7, 9]] as const) p.rect(x, y, 2, 2, x % 2 === 0 ? 'drop' : 'canLight');
  },
);

/** Sprites by effect kind (sim-types.ts FX: POP, PUFF, SPLASH); frames play once over the effect's life. */
export const FX_SPRITES: readonly Sprite[] = Object.freeze([POP, PUFF, SPLASH]);

// ─── The blasters in hand ────────────────────────────────────────────────────────────────────────
// Painted in units: 58 across and 34 down, the muzzle at (GUN_MUZZLE, 3), the wing that holds it
// running out of the picture at the bottom right.

export const GUN_W = 58;
export const GUN_H = 34;
/** Where the muzzle is, in units from the left: the crosshair is straight above it. */
export const GUN_MUZZLE = 15;

/** The wing around the grip: it comes up from the bottom right and folds its feathers round the tube. */
function wing(p: IdPix, ux: number, uy: number): void {
  p.ellipse(41 * ux, 34 * uy, 17 * ux, 13 * uy, 'downDark');
  p.ellipse(40 * ux, 32.4 * uy, 15.4 * ux, 11 * uy, 'down');
  p.ellipse(44 * ux, 36 * uy, 11 * ux, 7 * uy, 'downDark');
  for (let i = 0; i < 3; i++) {
    p.ellipse((24.4 + i * 1.8) * ux, (24.6 + i * 3.7) * uy, 6 * ux, 2.5 * uy, 'downDark');
    p.ellipse((24.8 + i * 1.8) * ux, (24 + i * 3.7) * uy, 5.4 * ux, 1.9 * uy, 'down');
  }
}

function popper(p: IdPix, ux: number, uy: number, crumbs: number): void {
  p.poly([11 * ux, 4 * uy, 19 * ux, 4 * uy, 32 * ux, 34 * uy, 13 * ux, 34 * uy], 'brass');
  p.poly([12 * ux, 4 * uy, 14.4 * ux, 4 * uy, 19 * ux, 34 * uy, 15 * ux, 34 * uy], 'brassLight');
  p.poly([17.4 * ux, 4 * uy, 19 * ux, 4 * uy, 32 * ux, 34 * uy, 26 * ux, 34 * uy], 'brassDark');
  p.ellipse(15 * ux, 4 * uy, 5.2 * ux, 2.6 * uy, 'tin');
  p.ellipse(15 * ux, 3.6 * uy, 4.2 * ux, 1.8 * uy, 'tinLight');
  p.ellipse(15 * ux, 3.8 * uy, 3 * ux, 1.2 * uy, 'outline');
  // The glass hopper, with as many crumbs in it as there are.
  p.ellipse(20 * ux, 16 * uy, 6.2 * ux, 6.2 * uy, 'brassDark');
  p.ellipse(20 * ux, 15.4 * uy, 5.4 * ux, 5.6 * uy, 'glass');
  const full = crumbs / WEAPONS[W_POPPER]!.capacity;
  const top = 21 - full * 10;
  const inside = new IdPix(p.w, p.h);
  inside.ellipse(20 * ux, 15.4 * uy, 4.6 * ux, 4.8 * uy, 'crumb');
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      const i = y * p.w + x;
      if (inside.px[i] === NONE || (y + 0.5) / uy < top) continue;
      p.px[i] = inside.px[i]!;
      if ((Math.floor(x / Math.max(1, ux * 1.6)) * 5 + Math.floor(y / Math.max(1, uy * 1.4)) * 3) % 4 === 0) p.set(x, y, 'bread');
    }
  }
  p.ellipse(18 * ux, 12.6 * uy, 1.5 * ux, 1.1 * uy, 'white');
}

function cannon(p: IdPix, ux: number, uy: number, water: number): void {
  for (const x of [9.6, 23]) {
    p.ellipse(x * ux, 24 * uy, 5.4 * ux, 9.5 * uy, 'orangeDark');
    p.ellipse((x - 0.6) * ux, 23.4 * uy, 4.2 * ux, 8.4 * uy, 'orange');
  }
  p.poly([9.4 * ux, 5 * uy, 20.6 * ux, 5 * uy, 26 * ux, 34 * uy, 8 * ux, 34 * uy], 'teal');
  p.poly([17.8 * ux, 5 * uy, 20.6 * ux, 5 * uy, 26 * ux, 34 * uy, 20 * ux, 34 * uy], 'tealDark');
  p.ellipse(15 * ux, 5 * uy, 6.8 * ux, 3.2 * uy, 'tealDark');
  p.ellipse(15 * ux, 4.4 * uy, 6 * ux, 2.4 * uy, 'canLight');
  p.ellipse(15 * ux, 4.6 * uy, 4.4 * ux, 1.6 * uy, 'outline');
  // The gauge: how much water is left.
  p.rect(12.6 * ux, 12 * uy, 5 * ux, 18 * uy, 'outline');
  const full = Math.min(1, water / WEAPONS[W_CANNON]!.capacity);
  const tall = 16.4 * full;
  if (water > 0) {
    p.rect(13.4 * ux, (29.2 - tall) * uy, 3.4 * ux, tall * uy, 'can');
    p.rect(13.4 * ux, (29.2 - tall) * uy, 3.4 * ux, Math.max(1, 1.2 * uy), 'canLight');
  }
}

const guns = new Map<string, Frame>();
const GUNS_KEPT = 90;

/** The blaster of slot `weapon` with `ammo` left, painted with `ux` × `uy` pixels a unit. */
export function gunFrame(weapon: number, ammo: number, ux: number, uy: number): Frame {
  const key = `${weapon}:${ammo}:${ux.toFixed(3)}:${uy.toFixed(3)}`;
  const kept = guns.get(key);
  if (kept !== undefined) return kept;
  const p = new IdPix(Math.ceil(GUN_W * ux), Math.ceil(GUN_H * uy));
  if (weapon === W_CANNON) cannon(p, ux, uy, ammo);
  else popper(p, ux, uy, ammo);
  wing(p, ux, uy);
  p.outline();
  const frame = Object.freeze({ w: p.w, h: p.h, px: p.px });
  if (guns.size >= GUNS_KEPT) guns.delete(guns.keys().next().value!);
  guns.set(key, frame);
  return frame;
}
