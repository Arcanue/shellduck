/**
 * Roofs, painted once per building and tile size, and the walls under them.
 *
 * A building is drawn as its footprint pushed away from the middle of the screen by its height, the
 * way a camera above a street sees it: the roof slides over, and the wall that faces the camera
 * comes into view. The roof keeps its size, so its picture is a plain copy; the walls are the sweep
 * of the footprint's edge from the ground to the roof.
 */

import { STYLE, TILE, type Building } from './city-types.js';
import { clamp, hash2 } from './math.js';
import { C, HUE, NONE } from './palette.js';

/** Height of the camera above the street, in units. Lower: buildings lean more. */
export const EYE = 190;

export interface Roof {
  readonly w: number;
  readonly h: number;
  readonly data: Uint16Array;
}

const cache = new Map<number, WeakMap<Building, Roof>>();

export function roofOf(b: Building, ts: number): Roof {
  let set = cache.get(ts);
  if (set === undefined) {
    if (cache.size >= 4) cache.delete(cache.keys().next().value!);
    set = new WeakMap();
    cache.set(ts, set);
  }
  let roof = set.get(b);
  if (roof === undefined) {
    roof = paintRoof(b, ts);
    set.set(b, roof);
  }
  return roof;
}

/** The main colour of a building's roof (the map uses it too). */
export function roofHue(b: Building): number {
  switch (b.style) {
    case STYLE.TOWER:
      return [HUE.SLATE, HUE.STEEL, HUE.CREAMR, HUE.TEALM, HUE.PLUM][b.v % 5]!;
    case STYLE.RIDGE:
      return [HUE.TERRACOTTA, HUE.TERRACOTTA, HUE.RUST, HUE.MUSTARD, HUE.BRICK][b.v % 5]!;
    case STYLE.SHED:
      return [HUE.TEALM, HUE.STEEL, HUE.NAVY, HUE.RUST][b.v % 4]!;
    case STYLE.CONTAINER:
      return [HUE.RED, HUE.BLUE, HUE.MUSTARD, HUE.MINT, HUE.ORANGE, HUE.WHITER][b.v % 6]!;
    case STYLE.HALL:
      return [HUE.BRICK, HUE.RUST, HUE.STEEL][b.v % 3]!;
    case STYLE.SILO:
      return b.v === 0 ? HUE.CREAMR : HUE.STEEL;
    case STYLE.CHIMNEY:
      return HUE.BRICK;
    case STYLE.HOUSE:
      return [HUE.SALMON, HUE.SKY, HUE.MUSTARD, HUE.SAGE, HUE.PINK][b.v % 5]!;
    case STYLE.FACTORY:
      return HUE.GOLDR;
    case STYLE.WINDMILL:
      return HUE.CREAMR;
    case STYLE.LIGHTHOUSE:
      return HUE.RED;
    case STYLE.BANDSTAND:
      return HUE.PINK;
    case STYLE.SPA:
      return HUE.MINT;
    case STYLE.HQ:
      return HUE.NAVY;
    case STYLE.BAKERY:
      return HUE.ORANGE;
    case STYLE.GARAGE:
      return HUE.RUST;
    default:
      return HUE.WHITER;
  }
}

/** The colours of a building's walls: sunny side, shaded side. */
export function wallColors(b: Building): readonly [lit: number, dark: number] {
  switch (b.style) {
    case STYLE.TOWER:
      return b.v % 5 === 2 ? [C.PLASTER, C.PLASTER_D] : [C.GLASS, C.GLASS_D];
    case STYLE.RIDGE:
      return b.id % 3 === 0 ? [HUE.PINK + 1, HUE.PINK + 2] : b.id % 3 === 1 ? [C.PLASTER, C.PLASTER_D] : [HUE.STRAW + 1, HUE.STRAW + 2];
    case STYLE.SHED:
    case STYLE.SILO:
      return [C.METAL, C.METAL_D];
    case STYLE.CONTAINER: {
      const h = roofHue(b);
      return [h, h + 2];
    }
    case STYLE.HALL:
    case STYLE.CHIMNEY:
    case STYLE.GARAGE:
      return [C.BRICKW, C.BRICKW_D];
    case STYLE.FACTORY:
      return [HUE.CREAMR + 1, HUE.CREAMR + 2];
    case STYLE.HQ:
      return [HUE.SKY + 1, HUE.SKY + 2];
    case STYLE.LIGHTHOUSE:
      return [HUE.WHITER + 1, HUE.WHITER + 2];
    case STYLE.SPA:
      return [HUE.WHITER, HUE.WHITER + 2];
    default:
      return [C.PLASTER, C.PLASTER_D];
  }
}

function paintRoof(b: Building, ts: number): Roof {
  const w = b.w * ts;
  const h = b.h * ts;
  const data = new Uint16Array(w * h).fill(NONE);
  const u = ts / TILE;
  const hue = roofHue(b);
  const put = (x: number, y: number, c: number): void => {
    if (x >= 0 && y >= 0 && x < w && y < h) data[y * w + x] = c;
  };
  const box = (x: number, y: number, bw: number, bh: number, c: number): void => {
    for (let j = Math.max(0, y); j < Math.min(h, y + bh); j++) for (let i = Math.max(0, x); i < Math.min(w, x + bw); i++) data[j * w + i] = c;
  };
  /** A raised box on the roof: lit and dark edges, and its shadow. */
  const unit = (x: number, y: number, bw: number, bh: number, c: number): void => {
    box(x + 1, y + 1, bw, bh, hue + 2);
    box(x, y, bw, bh, c);
    box(x, y, bw, 1, c + 1);
    box(x, y + bh - 1, bw, 1, c + 2);
  };
  if (b.round) {
    const rx = w / 2 - ts * 0.35;
    const ry = h / 2 - ts * 0.35;
    const r = Math.min(rx, ry);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x + 0.5 - w / 2;
        const dy = y + 0.5 - h / 2;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > r) continue;
        const k = (dx + dy) / r;
        let c = k < -0.55 ? hue + 1 : k > 0.6 ? hue + 2 : hue;
        if (b.style === STYLE.CHIMNEY && d < r * 0.5) c = C.INK;
        if (b.style === STYLE.BANDSTAND || b.style === STYLE.WINDMILL) {
          // Slices, like a tent.
          const slice = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (Math.PI * 2)) * 8) & 1;
          c = slice === 0 ? (k > 0.5 ? hue + 2 : hue) : b.style === STYLE.BANDSTAND ? (k > 0.5 ? C.CREAM : C.WHITE) : k > 0.5 ? hue : hue + 1;
          if (d < r * 0.2) c = HUE.GOLDR;
        }
        if (b.style === STYLE.SILO && Math.abs(dx) < 0.6) c = hue + 2;
        if (b.style === STYLE.LIGHTHOUSE) c = d < r * 0.4 ? C.LAMP : d < r * 0.72 ? (k > 0.3 ? HUE.WHITER + 2 : HUE.WHITER) : c;
        put(x, y, c);
      }
    }
    return { w, h, data };
  }
  box(0, 0, w, h, hue);
  switch (b.style) {
    case STYLE.TOWER: {
      // A parapet, a panel, machinery, now and then a helipad or a garden.
      const m = Math.max(1, Math.round(1.6 * u));
      box(m, m, w - 2 * m, h - 2 * m, hue + 2);
      box(m + 1, m + 1, w - 2 * m - 1, h - 2 * m - 1, hue);
      const kind = b.id % 5;
      const cx = w >> 1;
      const cy = h >> 1;
      if (kind === 0 && b.w >= 5 && b.h >= 5) {
        const r = Math.round(ts * 1.5);
        for (let y = -r; y <= r; y++) {
          for (let x = -r; x <= r; x++) {
            const d = Math.sqrt(x * x + y * y);
            if (d <= r && d > r - 1.3) put(cx + x, cy + y, C.WHITE);
            else if (d <= r - 1.3) put(cx + x, cy + y, hue + 2);
          }
        }
        // Not a letter: a duck's foot.
        for (let k = 0; k <= Math.round(ts * 0.8); k++) {
          put(cx, cy - Math.round(ts * 0.4) + k, C.CREAM);
          if (k > ts * 0.3) {
            put(cx - Math.round((k - ts * 0.3) * 0.9), cy - Math.round(ts * 0.4) + k, C.CREAM);
            put(cx + Math.round((k - ts * 0.3) * 0.9), cy - Math.round(ts * 0.4) + k, C.CREAM);
          }
        }
      } else if (kind === 1) {
        box(m + 2, m + 2, w - 2 * m - 4, h - 2 * m - 4, C.GARDEN);
        for (let k = 0; k < b.w + b.h; k++) {
          const q = hash2(b.id, k, 3);
          const x = m + 3 + (q % Math.max(1, w - 2 * m - 8));
          const y = m + 3 + ((q >> 8) % Math.max(1, h - 2 * m - 8));
          box(x, y, 2, 2, C.LEAF);
          put(x, y, C.LEAF_L);
        }
      } else {
        unit(Math.round(w * 0.2), Math.round(h * 0.22), Math.max(3, Math.round(w * 0.28)), Math.max(3, Math.round(h * 0.24)), HUE.STEEL);
        unit(Math.round(w * 0.6), Math.round(h * 0.55), Math.max(2, Math.round(ts * 0.9)), Math.max(2, Math.round(ts * 0.9)), HUE.STEEL);
        if (b.w >= 6) {
          // A row of skylights.
          for (let k = 0; k < 3; k++) box(Math.round(w * 0.2) + k * Math.round(ts * 0.9), Math.round(h * 0.7), Math.max(2, Math.round(ts * 0.6)), Math.max(1, Math.round(ts * 0.4)), C.WIN_LIT);
        }
      }
      break;
    }
    case STYLE.RIDGE:
    case STYLE.BAKERY:
    case STYLE.HOUSE:
    case STYLE.MANSION: {
      // Two slopes along the longer side: the one facing the sun is light. Rows of tiles.
      const flat = w >= h;
      const mid = flat ? h >> 1 : w >> 1;
      const step = Math.max(3, Math.round(3.4 * u));
      const hip = b.style === STYLE.HOUSE || b.style === STYLE.MANSION;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const a = flat ? y : x;
          const l = flat ? x : y;
          const len = flat ? w : h;
          let lit = a < mid;
          let k = lit ? a : (flat ? h : w) - 1 - a;
          // A hipped roof slopes at its ends as well.
          if (hip) {
            const end = Math.min(l, len - 1 - l);
            if (end < k) {
              lit = l < len / 2;
              k = end;
            }
          }
          let c = lit ? hue + 1 : hue;
          if (k % step === step - 1) c = lit ? hue : hue + 2;
          put(x, y, c);
        }
      }
      if (flat) box(hip ? mid : 0, mid, hip ? w - 2 * mid : w, 1, hue + 2);
      else box(mid, hip ? mid : 0, 1, hip ? h - 2 * mid : h, hue + 2);
      // A chimney, a skylight.
      const q = hash2(b.id, 7);
      const c = Math.max(2, Math.round(1.8 * u));
      unit(clamp(Math.round(w * 0.2) + (q % Math.max(1, w >> 1)), 1, w - c - 1), Math.round(h * 0.26), c, c, HUE.BRICK);
      if (b.style === STYLE.BAKERY) loaf(put, w, h, u);
      if (b.style === STYLE.MANSION) {
        for (let x = 0; x < w; x += Math.max(3, Math.round(ts * 0.8))) put(x, 0, HUE.GOLDR);
        box(Math.round(w / 2 - ts * 0.8), Math.round(h / 2 - ts * 0.8), Math.round(ts * 1.6), Math.round(ts * 1.6), HUE.GOLDR);
        box(Math.round(w / 2 - ts * 0.4), Math.round(h / 2 - ts * 0.4), Math.round(ts * 0.8), Math.round(ts * 0.8), HUE.GOLDR + 1);
      }
      break;
    }
    case STYLE.SHED:
    case STYLE.CONTAINER: {
      // Corrugated: light ribs.
      const flat = w >= h;
      const rib = Math.max(3, Math.round((b.style === STYLE.SHED ? 4 : 2.6) * u));
      for (let k = 1; k < (flat ? w : h); k += rib) flat ? box(k, 0, 1, h, hue + 1) : box(0, k, w, 1, hue + 1);
      if (b.style === STYLE.SHED) {
        if (flat) box(0, h >> 1, w, 1, hue + 2);
        else box(w >> 1, 0, 1, h, hue + 2);
        for (let k = 0; k < 3; k++) if (hash2(b.id, k) % 3 !== 0) box(Math.round(w * (0.18 + k * 0.28)), Math.round(h * 0.2), Math.max(2, Math.round(ts * 0.9)), Math.max(2, Math.round(ts * 0.5)), C.WIN_LIT);
      }
      break;
    }
    case STYLE.HALL:
    case STYLE.FACTORY: {
      // Saw teeth: a strip of glass, then a slope.
      const tooth = Math.max(5, Math.round((b.style === STYLE.FACTORY ? 14 : 11) * u));
      for (let x = 0; x < w; x += tooth) {
        box(x, 0, Math.max(1, Math.round(tooth * 0.24)), h, C.WIN_LIT);
        box(x + Math.max(1, Math.round(tooth * 0.24)), 0, 1, h, hue + 1);
        box(x + tooth - 1, 0, 1, h, hue + 2);
      }
      for (let y = Math.round(ts * 1.2); y < h; y += Math.max(4, Math.round(ts * 1.6))) for (let x = 0; x < w; x++) if (data[y * w + x] === C.WIN_LIT) put(x, y, hue + 2);
      if (b.style === STYLE.FACTORY) loaf(put, w, h, u * 1.6);
      break;
    }
    case STYLE.SPA: {
      // Water on the roof, and bubbles.
      const m = Math.max(2, Math.round(ts * 0.6));
      box(m, m, w - 2 * m, h - 2 * m, C.POOL_EDGE);
      box(m + 1, m + 1, w - 2 * m - 2, h - 2 * m - 2, C.POOL);
      for (let k = 0; k < 9; k++) {
        const q = hash2(b.id, k, 21);
        const x = m + 3 + (q % Math.max(1, w - 2 * m - 7));
        const y = m + 3 + ((q >> 9) % Math.max(1, h - 2 * m - 7));
        box(x, y, k % 3 === 0 ? 2 : 1, k % 3 === 0 ? 2 : 1, C.WHITE);
      }
      break;
    }
    case STYLE.HQ: {
      const m = Math.max(1, Math.round(1.6 * u));
      box(m, m, w - 2 * m, h - 2 * m, hue + 1);
      box(m + 1, m + 1, w - 2 * m - 1, h - 2 * m - 1, hue);
      // The badge: a white goose on a gold disc.
      const r = ts * 1.7;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = x + 0.5 - w / 2;
          const dy = y + 0.5 - h / 2;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < r) put(x, y, d > r - 1.4 ? HUE.GOLDR + 2 : HUE.GOLDR);
        }
      }
      goose(put, Math.round(w / 2), Math.round(h / 2), Math.max(1, Math.round(u)));
      break;
    }
    case STYLE.GARAGE: {
      const step = Math.max(3, Math.round(4 * u));
      for (let y = 0; y < h; y += step) box(0, y, w, 1, hue + 2);
      box(Math.round(w * 0.3), Math.round(h * 0.3), Math.round(w * 0.4), Math.round(h * 0.4), hue + 1);
      box(Math.round(w * 0.34), Math.round(h * 0.36), Math.round(w * 0.32), Math.round(h * 0.28), C.CREAM);
      // A wing, crossed with a spanner: the gang's mark, very small.
      box(Math.round(w * 0.4), Math.round(h * 0.48), Math.round(w * 0.2), Math.max(1, Math.round(h * 0.05)), HUE.RED);
      break;
    }
    default:
  }
  // The rim: the sun catches the top and left edges.
  box(0, 0, w, 1, hue + 1);
  box(0, 0, 1, h, hue + 1);
  box(0, h - 1, w, 1, hue + 2);
  box(w - 1, 0, 1, h, hue + 2);
  return { w, h, data };
}

type Put = (x: number, y: number, c: number) => void;

/** The great loaf on a roof. */
function loaf(put: Put, w: number, h: number, u: number): void {
  const rx = 13 * u;
  const ry = 7.5 * u;
  const cx = w / 2;
  const cy = h / 2;
  for (let y = Math.floor(cy - ry - 2); y <= cy + ry + 2; y++) {
    for (let x = Math.floor(cx - rx - 2); x <= cx + rx + 2; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      const d = dx * dx * dx * dx + dy * dy;
      if (d > 1.12) continue;
      if (d > 0.92) {
        put(x, y, C.LOAF_D);
        continue;
      }
      // Three cuts across the crust.
      const cut = ((x + 0.5 - cx) + (y + 0.5 - cy) * 0.6) / (6.2 * u);
      const f = cut - Math.floor(cut);
      put(x, y, Math.abs(dx) < 0.75 && Math.abs(dy) < 0.62 && f < 0.3 ? C.CREAM : dy < -0.25 ? C.LOAF_L : dy > 0.5 ? C.LOAF_D : C.LOAF);
    }
  }
}

const GOOSE_ROWS = ['..ww......', '.kwwo.....', '..ww......', '..ww......', '..wwwwwww.', '..wwwwwwww', '...wwwwww.', '....o.o...'] as const;

/** A goose in profile. */
export function goose(put: Put, cx: number, cy: number, scale: number): void {
  GOOSE_ROWS.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '.') continue;
      const c = ch === 'w' ? C.GOOSE : ch === 'k' ? C.INK : C.BEAK;
      for (let b = 0; b < scale; b++) for (let a = 0; a < scale; a++) put(cx + (i - 5) * scale + a, cy + (j - 4) * scale + b, c);
    }
  });
}
