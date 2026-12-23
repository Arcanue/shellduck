/**
 * The pond in half-block pixels: water, bank, stones, reeds, the tide, bursts, power-ups, seeds and
 * ducks, painted on the canvas of the whole view.
 *
 * What must be readable at a glance, at every cell size from 3 pixels up:
 * - A seed's fuse: the seed fills with water from the bottom as its 2.5 seconds run, and flashes
 *   white for the last half second. A seed set off by a burst is white at once.
 * - A burst: white for its first ticks, then bright, then a thinning band, along the row and the
 *   column it ran. A chain shows as bursts two ticks apart, each at its own stage: a ripple.
 * - Power-ups: five different shapes on a pale pad, each also its own colour.
 * - Ducks: seat colours, a lighter head and a bill that shows the way the duck faces.
 */

import type { Color } from '../../engine/contracts/index.js';
import { TIDE_ORDER } from './arena.js';
import type { SplashPalette } from './palette.js';
import { FONT_7, clamp01, easeOut, easeOutBack, noise, type Pix } from '../../engine/util/pixkit.js';
import {
  BLAST_TICKS,
  CHAIN_TICKS,
  COUNT_STEP_TICKS,
  DX,
  DY,
  FUSE_TICKS,
  FX_CHAIN,
  FX_PICKUP,
  FX_RETURN,
  FX_SHIELD,
  FX_TICKS,
  GRID_W,
  Item,
  Phase,
  SHRINK_EVERY,
  TIDE_WARN_TICKS,
  Tile,
  WET_COL,
  WET_REED,
  WET_ROW,
  type Duck,
  type SplashState,
} from './rules.js';
import { SEEDS, SEED_SHINE, SEED_SPROUT, artFor, dot, duckFor, fillRect, itemSprite, ring, stamp } from './sprites.js';
import { POND_H, POND_W, type SplashLayout } from './surface-layout.js';

/** Cells the tide marks ahead. */
export const TIDE_AHEAD = Math.ceil(TIDE_WARN_TICKS / SHRINK_EVERY);

/** How far through its move a duck is drawn, 0..1, `alpha` of a step after the last one. */
export function moveProgress(d: Pick<Duck, 'moveT' | 'moveN' | 'moved'>, alpha: number): number {
  const done = (d.moveN - d.moveT) / d.moveN;
  if (d.moved === 0) return d.moveT === 0 ? 1 : done;
  return Math.max(0, Math.min(1, done - (1 - alpha) / d.moveN));
}

/** What the pond's painter needs to know about the frame. */
export interface PondScene {
  readonly lay: SplashLayout;
  readonly state: SplashState;
  readonly pal: SplashPalette;
  /** How far the last step has come, 0..1. */
  readonly alpha: number;
  readonly still: boolean;
  /** Whether the 3, 2, 1 of a round is shown. */
  readonly countdown: boolean;
  /** The duck to point out while the round counts down (-1: none). */
  readonly you: number;
}

/** Paints the meadow over the whole of `cv`: flat grass with a tuft here and there. */
export function paintMeadow(cv: Pix, pal: SplashPalette): void {
  cv.fill(pal.ground);
  for (let y = 2; y < cv.height; y += 8) for (let x = Math.floor(noise(y) * 12); x < cv.width; x += 11 + Math.floor(noise(x, y) * 16)) cv.rect(x, y + Math.floor(noise(y, x) * 4), 1, 2, pal.tuft);
}

/** Paints the pond on `cv`, a canvas of the whole view, at `lay.pond`. */
export function paintPond(cv: Pix, sc: PondScene): void {
  const { lay, state, pal, alpha, still: reducedMotion } = sc;
  const s = lay.s;
  const px0 = lay.pond.x;
  const py0 = lay.pond.y * 2;
  const w = lay.pond.width;
  const h = POND_H * s + 2 * lay.bank;
  /** The pond's first pixel, inside its bank. */
  const left = px0 + lay.bank;
  const topY = py0 + lay.bank;
  if (lay.bank > 0) fillRect(cv, px0, py0, w, h, pal.bank);
  if (lay.bank >= 2) {
    fillRect(cv, px0, py0, w, 1, pal.bankLo);
    fillRect(cv, px0, py0 + h - 1, w, 1, pal.bankLo);
    fillRect(cv, px0, py0, 1, h, pal.bankLo);
    fillRect(cv, px0 + w - 1, py0, 1, h, pal.bankLo);
    fillRect(cv, left - 1, topY - 1, w - 2 * lay.bank + 2, 1, pal.bankHi);
  }
  const art = artFor(s);
  const size = art.m * [3, 5, 7][art.k]!;
  const inset = (s - size) >> 1;
  const duck = duckFor(s);
  const duckInset = (s - duck.size) >> 1;
  const thin1 = Math.min((s - 1) >> 1, Math.ceil(s / 8));
  const thin2 = Math.min((s - 1) >> 1, Math.ceil(s / 4));

  // Which cells the tide takes next.
  let warnFrom = -1;
  let warnTo = -1;
  if (state.sudden !== 0) {
    warnFrom = state.tideN;
    warnTo = Math.min(TIDE_ORDER.length, state.tideN + TIDE_AHEAD);
  }

  for (let gy = 1; gy <= POND_H; gy++) {
    const oy = topY + (gy - 1) * s;
    for (let gx = 1; gx <= POND_W; gx++) {
      const ox = left + (gx - 1) * s;
      const c = gy * GRID_W + gx;
      const tile = state.tiles[c]!;
      if (tile === Tile.Stone) {
        fillRect(cv, ox, oy, s, s, pal.stone);
        fillRect(cv, ox, oy, s, 1, pal.stoneHi);
        fillRect(cv, ox, oy + s - 1, s, 1, pal.stoneLo);
        if (s >= 5) {
          const water = ((gx + gy) & 1) === 0 ? pal.waterA : pal.waterB;
          dot(cv, ox, oy, water);
          dot(cv, ox + s - 1, oy, water);
          dot(cv, ox, oy + s - 1, water);
          dot(cv, ox + s - 1, oy + s - 1, water);
        }
        continue;
      }
      if (tile === Tile.Reed) {
        // A clump of reeds standing in the water: a dark bed, stalks of two heights, pale tips.
        const water = ((gx + gy) & 1) === 0 ? pal.waterA : pal.waterB;
        const edge = s >= 5 ? 1 : 0;
        if (edge === 1) fillRect(cv, ox, oy, s, s, water);
        fillRect(cv, ox + edge, oy + edge, s - 2 * edge, s - edge, pal.reedLo);
        for (let x = edge + ((s - 2 * edge) & 1 ? 0 : 1), j = gx + gy; x < s - edge; x += 2, j++) {
          const top = edge + (j & 1);
          fillRect(cv, ox + x, oy + top, 1, s - top, pal.reed);
          if (s >= 6 && (j & 1) === 0) fillRect(cv, ox + x, oy + top, 1, 2, pal.cattail);
          else if ((j & 1) === 1) dot(cv, ox + x, oy + top, pal.reedHi);
        }
        continue;
      }
      if (tile === Tile.Deep) {
        fillRect(cv, ox, oy, s, s, pal.deep);
        const wave = ((gx * 3 + gy) % 3) + (s > 3 ? 1 : 0);
        fillRect(cv, ox + (gx & 1), oy + (wave % s), s >= 5 ? 2 : 1, 1, pal.deepHi);
        continue;
      }
      let water = ((gx + gy) & 1) === 0 ? pal.waterA : pal.waterB;
      if (warnFrom >= 0) {
        for (let k = warnFrom; k < warnTo; k++) {
          if (TIDE_ORDER[k] !== c) continue;
          water = k === warnFrom && (reducedMotion || (state.tideT & 1) === 0) ? pal.deepHi : pal.tideWarn;
        }
      }
      fillRect(cv, ox, oy, s, s, water);
      const wet = state.wet[c]!;
      if (wet > 0) {
        const k = Math.max(0, Math.min(BLAST_TICKS - 1, BLAST_TICKS - wet));
        const ax = state.wetAx[c]!;
        const body = pal.splash[k]!;
        if (k < 2) {
          fillRect(cv, ox, oy, s, s, body);
        } else {
          if (k < 4) fillRect(cv, ox, oy, s, s, pal.spray[k]!);
          const thin = k < 4 ? thin1 : thin2;
          if ((ax & WET_ROW) !== 0) fillRect(cv, ox, oy + thin, s, s - 2 * thin, body);
          if ((ax & WET_COL) !== 0) fillRect(cv, ox + thin, oy, s - 2 * thin, s, body);
        }
        if ((ax & WET_REED) !== 0 && k < 4) {
          // Bits of reed in the spray (they move with the burst's look, not every tick).
          const j = k >> 1;
          dot(cv, ox + j, oy + s - 1 - j, pal.reed);
          dot(cv, ox + s - 1 - j, oy + j, pal.reedHi);
          if (s >= 5) dot(cv, ox + (s >> 1), oy + (s >> 1) + j, pal.reed);
        }
        continue;
      }
      const item = state.items[c]!;
      if (item !== Item.None) {
        fillRect(cv, ox + inset, oy + inset, size, size, pal.pad);
        if (size >= 5) {
          dot(cv, ox + inset, oy + inset, water);
          dot(cv, ox + inset + size - 1, oy + inset, water);
          dot(cv, ox + inset, oy + inset + size - 1, pal.padLo);
          dot(cv, ox + inset + size - 1, oy + inset + size - 1, pal.padLo);
        }
        stamp(cv, itemSprite(item, art.k), ox + inset, oy + inset, art.m, [0, pal.items[item]!]);
      }
    }
  }

  // Seeds: filling up, sliding when kicked; a new one lands with a little splash.
  const seedArt = SEEDS[art.k]!;
  const bodyTop = art.k === 2 ? 2 : 1;
  const bodyRows = seedArt.size - bodyTop;
  for (const sd of state.seeds) {
    const back = sd.slid === 1 ? 1 - alpha : 0;
    const sx0 = left + Math.round((sd.x - 1 - DX[sd.dir]! * back) * s) + inset;
    const sy0 = topY + Math.round((sd.y - 1 - DY[sd.dir]! * back) * s) + inset;
    const lit = sd.fuse <= CHAIN_TICKS || (sd.fuse <= BLAST_TICKS && (sd.fuse & 1) === 1 && !reducedMotion);
    if (lit) {
      stamp(cv, seedArt, sx0, sy0, art.m, [0, pal.seedHot, pal.seedHot, pal.sprout]);
      continue;
    }
    if (sd.fuse > FUSE_TICKS - 2 && !reducedMotion && s >= 5) ring(cv, sx0 - 1, sy0 - 1, size + 2, pal.splash[2]!, true);
    const filled = Math.max(0, Math.min(bodyRows, Math.round((bodyRows * (FUSE_TICKS - sd.fuse)) / FUSE_TICKS)));
    const n = seedArt.size;
    for (let sy = 0; sy < n; sy++) {
      const under = sy >= n - filled;
      for (let sx = 0; sx < n; sx++) {
        const role = seedArt.data[sy * n + sx]!;
        if (role === 0) continue;
        const color = role === SEED_SPROUT ? pal.sprout : under ? pal.seedFill : role === SEED_SHINE ? pal.seedHi : pal.seed;
        if (art.m === 1) dot(cv, sx0 + sx, sy0 + sy, color);
        else fillRect(cv, sx0 + sx * art.m, sy0 + sy * art.m, art.m, art.m, color);
      }
    }
  }

  // Ducks.
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.on === 0) continue;
    if (d.alive === 0) {
      soaked(cv, sc, i, left + (d.x - 1) * s, topY + (d.y - 1) * s);
      continue;
    }
    const p = moveProgress(d, alpha);
    const dx0 = left + Math.round((d.fx - 1 + (d.x - d.fx) * p) * s) + duckInset;
    const dy0 = topY + Math.round((d.fy - 1 + (d.y - d.fy) * p) * s) + duckInset;
    // Its wake: a V of foam behind it while it swims.
    if (p < 1 && !reducedMotion && s >= 4) wake(cv, dx0, dy0, duck.size, d.face, pal.splash[3]!, p < 0.5 ? 2 : 1);
    if (d.shield === 1) ring(cv, dx0 - 1, dy0 - 1, duck.size + 2, pal.ring, true);
    // Just back, or just saved by the shield: it blinks while nothing can soak it.
    if (d.inv > 0 && !reducedMotion && ((state.tick >> 1) & 1) === 1) continue;
    const pale = d.inv > 0 && reducedMotion;
    stamp(cv, duck.faces[d.face]!, dx0, dy0, duck.m, [0, pale ? pal.duckHi[i]! : pal.duck[i]!, pal.duckHi[i]!, pale ? pal.duck[i]! : pal.duckLo[i]!, pal.beak, pal.eye]);
  }

  // A power-up taken rises from where it lay; rings for a shield gone and a duck back.
  for (const fx of state.fx) {
    if (fx.kind === FX_CHAIN) continue;
    const age = FX_TICKS - fx.t + (reducedMotion ? 0 : alpha);
    const cx = left + (fx.x - 1) * s + (s >> 1);
    const cy = topY + (fx.y - 1) * s + (s >> 1);
    if (fx.kind === FX_PICKUP && s >= 4) {
      if (age > 9) continue;
      // Clear of the duck that took it: over it, or under it at the top of the pond.
      const lift = Math.round((reducedMotion ? 1 : 0.9 + 0.3 * easeOut(age / 6)) * s);
      const y = topY + (fx.y - 1) * s + inset + (fx.y > 2 ? -lift : lift);
      fillRect(cv, left + (fx.x - 1) * s + inset, y, size, size, pal.pad);
      stamp(cv, itemSprite(fx.a, art.k), left + (fx.x - 1) * s + inset, y, art.m, [0, pal.items[fx.a] ?? pal.eye]);
      continue;
    }
    if (age > 6) continue;
    const r = (s >> 1) + (reducedMotion ? 1 : Math.floor(age) >> 1);
    ring(cv, cx - r, cy - r, 2 * r + 1, fx.kind === FX_SHIELD ? pal.ring : fx.kind === FX_RETURN ? pal.splash[1]! : pal.pad, true);
  }

  if (sc.countdown) paintCount(cv, sc);
}

/** Foam at the two back corners of a swimming duck. */
function wake(cv: Pix, x: number, y: number, size: number, face: number, color: Color, far: number): void {
  const bx = -DX[face]!;
  const by = -DY[face]!;
  const mid = (size - 1) / 2;
  for (const side of [-1, 1]) {
    const reach = mid + far;
    dot(cv, Math.round(x + mid + bx * reach + by * side * (mid - 1)), Math.round(y + mid + by * reach + bx * side * (mid - 1)), color);
  }
}

/** A soaked duck: a ring of spray where it stood, and its feathers flying. */
function soaked(cv: Pix, sc: PondScene, i: number, ox: number, oy: number): void {
  const { lay, state, pal, still } = sc;
  const d = state.ducks[i]!;
  if (d.soakT <= 0 || d.soakT > 10) return;
  const s = lay.s;
  const duck = duckFor(s);
  const cx = ox + (s >> 1);
  const cy = oy + (s >> 1);
  const r = (duck.size >> 1) + ((still ? 2 : d.soakT) >> 1);
  ring(cv, cx - r, cy - r, 2 * r + 1, pal.splash[Math.min(5, d.soakT >> 1)]!, true);
  if (d.soakT <= 4) {
    const wet = pal.duckLo[i]!;
    stamp(cv, duck.faces[d.face]!, ox + ((s - duck.size) >> 1), oy + ((s - duck.size) >> 1), duck.m, [0, wet, wet, wet, wet, wet]);
  }
  if (still) return;
  const t = (d.soakT + sc.alpha) / 11;
  const far = (0.5 + easeOut(t)) * s;
  for (let k = 0; k < 6; k++) {
    const a = ((k + 0.3) / 6) * Math.PI * 2;
    dot(cv, Math.round(cx + Math.cos(a) * far), Math.round(cy + Math.sin(a) * far * 0.8 + t * t * s * 0.6), k % 2 === 0 ? pal.duck[i]! : pal.duckHi[i]!);
  }
}

/** Ticks "GO!" stays up when the round starts. */
const GO_TICKS = 6;

/** 3, 2, 1 in the middle of the pond, each landing on it; then GO!; and an arrow over the player's duck. */
function paintCount(cv: Pix, sc: PondScene): void {
  const { lay, state, pal, still, alpha } = sc;
  const w = lay.pond.width;
  const h = lay.pond.height * 2;
  const go = state.phase === Phase.Play && state.tick < GO_TICKS;
  if (state.phase !== Phase.Countdown && !go) return;
  const t = still ? 1 : (go ? state.tick + alpha : (state.phaseT % COUNT_STEP_TICKS) + alpha) / COUNT_STEP_TICKS;
  const text = go ? 'GO!' : String(Math.max(1, 3 - Math.floor(state.phaseT / COUNT_STEP_TICKS)));
  const full = Math.max(1, Math.floor(Math.min((h * (go ? 0.24 : 0.32)) / FONT_7.height, go ? w / 20 : 99)));
  const m = Math.max(1, Math.round(full * (1 + 0.5 * (1 - clamp01(t * 4)))));
  const cy = lay.pond.y * 2 + (h >> 1);
  const x0 = lay.pond.x + (w >> 1);
  const y0 = cy - ((FONT_7.height * m) >> 1);
  const drop = Math.max(1, Math.min(2, m));
  cv.letters(text, x0 + drop, y0 + drop, { scale: m, color: pal.shade, align: 'center' });
  cv.letters(text, x0, y0, { scale: m, color: pal.gold, low: pal.goldLow, align: 'center' });
  const d = state.ducks[sc.you];
  if (go || d === undefined || d.on === 0) return;
  // The arrow bobs over the duck, or under it where the pond ends.
  const s = lay.s;
  const x = lay.pond.x + lay.bank + (d.x - 1) * s + (s >> 1);
  const top = lay.pond.y * 2 + lay.bank + (d.y - 1) * s;
  const up = d.y <= 2;
  const size = Math.max(2, Math.min(5, s >> 1));
  const bob = still ? 0 : Math.round(easeOutBack(Math.abs(((state.phaseT + alpha) % 10) / 5 - 1)) * 2);
  for (let k = 0; k < size; k++) {
    const y = up ? top + s + 1 + bob + k : top - 2 - bob - k;
    fillRect(cv, x - k - 1, y, 2 * k + 3, 1, pal.shade);
    fillRect(cv, x - k, y, 2 * k + 1, 1, pal.gold);
  }
}

/** The view cell a pond cell's top-left pixel falls in. */
export function cellOrigin(lay: SplashLayout, gx: number, gy: number): { x: number; y: number } {
  if (lay.pixels) return { x: lay.pond.x + lay.bank + (gx - 1) * lay.s, y: lay.pond.y + ((lay.bank + (gy - 1) * lay.s) >> 1) };
  return { x: lay.pond.x + lay.frame + (gx - 1) * lay.cw, y: lay.pond.y + lay.frame + (gy - 1) * lay.ch };
}
