/**
 * The garden itself: floor, hedge-free interior, stones, apples and the snake, painted into the
 * board rect of a SnakeLayout. Two painters share one occupancy grid:
 * - `paintGardenPixels` (half blocks): little sprites per cell, sized by the layout's scale (a tube
 *   body with joints, a head with eyes, round fruit with a stem and glint, bevelled stones).
 * - `paintGardenGlyphs` (whole cells): coloured cells with ASCII marks, or marks alone on monochrome
 *   terminals, so the garden reads at glyph tier 0 too.
 * Both read only; module-level scratch buffers are rewritten in full on every call.
 */

import type { Color, PixelBuffer, Surface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR, MIN_GLYPH_CONTRAST, legibleOn, mix } from '../../engine/contracts/index.js';
import type { Dir, SnakeState } from './logic.js';
import { WORLD_H, WORLD_W } from './module-state.js';
import { ART, BODY_SHADES, type SnakePalette } from './palette.js';
import type { SnakeLayout } from './surface-layout.js';

/** Occupancy codes: 0 floor, n > 0 snake segment n-1 (0 = head), negatives for items. */
const APPLE = -1;
const GOLDEN = -2;
const STONE = -3;

/** What one frame of the garden shows besides the rules state. */
export interface GardenScene {
  readonly rules: SnakeState;
  readonly cam: { readonly x: number; readonly y: number };
  /** Segments from the head already greyed out by the crash. */
  readonly dead: number;
  /** Draw the golden apple this frame (it blinks while it wilts). */
  readonly showGolden: boolean;
  /** Steps since the last apple (the head flushes for a moment). */
  readonly eatAge: number;
  /** Cosmetic time, for the golden glint. */
  readonly timeMs: number;
  readonly reducedMotion: boolean;
  /** Pixels the head is drawn short of its cell, back along the way it came (it glides from cell to cell). */
  readonly back: number;
  /** Pixels already gone from the tail's cell, which the next move leaves. */
  readonly tailCut: number;
  /** The segment an apple is passing (it swells), or -1. */
  readonly bulge: number;
  /** How far a new apple has grown, 0..1, and a new golden one. */
  readonly grown: number;
  readonly goldGrown: number;
}

let grid = new Int16Array(WORLD_W * WORLD_H);

/** Fills the occupancy grid for `rules` (later entries win: items, then the snake head-last). */
function fillGrid(rules: SnakeState, showGolden: boolean): Int16Array {
  if (grid.length !== WORLD_W * WORLD_H) grid = new Int16Array(WORLD_W * WORLD_H);
  grid.fill(0);
  const put = (x: number, y: number, v: number): void => {
    if (x >= 0 && y >= 0 && x < WORLD_W && y < WORLD_H) grid[y * WORLD_W + x] = v;
  };
  for (const o of rules.obstacles) put(o.x, o.y, STONE);
  if (rules.apple !== null) put(rules.apple.x, rules.apple.y, APPLE);
  if (rules.golden !== null && showGolden) put(rules.golden.pos.x, rules.golden.pos.y, GOLDEN);
  for (let i = rules.snake.length - 1; i >= 0; i--) put(rules.snake[i]!.x, rules.snake[i]!.y, i + 1);
  return grid;
}

/** Body colour of segment `i` of a `len`-long snake. */
function bodyColor(pal: SnakePalette, i: number, len: number, dead: number): Color {
  if (i < dead) return pal.dead;
  const shade = len <= 1 ? 0 : Math.min(BODY_SHADES - 1, Math.round((i / Math.max(1, len - 1)) * (BODY_SHADES - 1)));
  return i % 3 === 2 ? pal.bodyStripe[shade]! : pal.body[shade]!;
}

/** Bit mask of the sides of segment `i` joined to its neighbours: 1 left, 2 right, 4 up, 8 down. */
function joins(snake: readonly { x: number; y: number }[], i: number): number {
  let m = 0;
  const at = snake[i]!;
  for (const j of [i - 1, i + 1]) {
    const n = snake[j];
    if (n === undefined) continue;
    if (n.x === at.x - 1 && n.y === at.y) m |= 1;
    else if (n.x === at.x + 1 && n.y === at.y) m |= 2;
    else if (n.y === at.y - 1 && n.x === at.x) m |= 4;
    else if (n.y === at.y + 1 && n.x === at.x) m |= 8;
  }
  return m;
}

/** Eye pixels of a head facing right in an s×s cell, before rotation. */
function eyesRight(s: number): readonly (readonly [number, number])[] {
  if (s >= 5) return [
    [s - 2, 1],
    [s - 2, s - 2],
  ];
  if (s === 4) return [
    [2, 0],
    [2, 3],
  ];
  return [
    [s - 1, 0],
    [s - 1, s - 1],
  ];
}

/** Rotates a right-facing (u, v) to face `dir`. */
function rotate(u: number, v: number, s: number, dir: Dir): readonly [number, number] {
  switch (dir) {
    case 'right':
      return [u, v];
    case 'left':
      return [s - 1 - u, v];
    case 'down':
      return [v, u];
    case 'up':
      return [v, s - 1 - u];
  }
}

let pixels: PixelBuffer = { width: 0, height: 0, data: new Uint32Array(0), stride: 0 };

function scratch(width: number, height: number): PixelBuffer {
  if (pixels.data.length < width * height) pixels = { width, height, data: new Uint32Array(width * height), stride: width };
  else pixels = { width, height, data: pixels.data, stride: width };
  return pixels;
}

/** Paints the garden in half-block pixels (the layout's `cw` = `chHalf` = scale). */
export function paintGardenPixels(view: Surface, lay: SnakeLayout, scene: GardenScene, pal: SnakePalette): void {
  const s = lay.cw;
  const w = lay.visW * s;
  const h = lay.visH * s;
  const buf = scratch(w, h);
  const data = buf.data;
  const stride = buf.stride;
  const rules = scene.rules;
  const g = fillGrid(rules, scene.showGolden);
  const len = rules.snake.length;
  const head = rules.snake[0]!;
  const block = (x0: number, y0: number, c: Color): void => {
    for (let v = 0; v < s; v++) data.fill(c, (y0 + v) * stride + x0, (y0 + v) * stride + x0 + s);
  };
  const px = (x0: number, y0: number, u: number, v: number, c: Color): void => {
    if (u >= 0 && v >= 0 && u < s && v < s) data[(y0 + v) * stride + x0 + u] = c;
  };
  /** Buffer pixel (x, y), in garden pixels, when it is in view. */
  const at = (x: number, y: number, c: Color): void => {
    const bx = x - scene.cam.x * s;
    const by = y - scene.cam.y * s;
    if (bx >= 0 && by >= 0 && bx < w && by < h) data[by * stride + bx] = c;
  };
  /** Nothing lies on the garden cell under garden pixel (x, y). */
  const floorFree = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < WORLD_W * s && y < WORLD_H * s && g[Math.floor(y / s) * WORLD_W + Math.floor(x / s)] === 0;
  /** The golden apple's time left, as a ring around it that runs out clockwise. */
  const ring = (gold: NonNullable<SnakeState['golden']>, free: (x: number, y: number) => boolean): void => {
    const n = 4 * (s + 1);
    const lit = Math.ceil((Math.min(gold.ttl, gold.max) / Math.max(1, gold.max)) * n);
    const c = mix(pal.gold, pal.floorA, 0.35);
    for (let k = n - lit; k < n; k++) {
      // Clockwise from the middle of the top side, one pixel outside the cell.
      const q = (k + Math.floor((s + 1) / 2)) % n;
      const side = Math.floor(q / (s + 1));
      const along = q % (s + 1);
      const [u, v] = side === 0 ? [along - 1, -1] : side === 1 ? [s, along - 1] : side === 2 ? [s - along, s] : [-1, s - along];
      const x = gold.pos.x * s + u;
      const y = gold.pos.y * s + v;
      if (free(x, y)) at(x, y, c);
    }
  };
  const drawHead = (): void => {
    const c = scene.dead > 0 ? pal.dead : scene.eatAge < 6 ? mix(pal.head, ART.white, 0.35) : pal.head;
    const neck = rules.snake[1];
    const x0 = head.x * s - (neck === undefined ? 0 : Math.sign(head.x - neck.x) * scene.back);
    const y0 = head.y * s - (neck === undefined ? 0 : Math.sign(head.y - neck.y) * scene.back);
    for (let v = 0; v < s; v++) for (let u = 0; u < s; u++) at(x0 + u, y0 + v, c);
    if (s < 3) return;
    for (const [u, v] of eyesRight(s)) {
      const [ru, rv] = rotate(u, v, s, rules.dir);
      at(x0 + ru, y0 + rv, pal.eye);
    }
  };
  const glintAt = scene.reducedMotion ? 0 : Math.floor(scene.timeMs / 280) % 4;
  for (let wy = 0; wy < lay.visH; wy++) {
    const gy = scene.cam.y + wy;
    for (let wx = 0; wx < lay.visW; wx++) {
      const gx = scene.cam.x + wx;
      const x0 = wx * s;
      const y0 = wy * s;
      const floor = (gx + gy) & 1 ? pal.floorA : pal.floorB;
      const k = g[gy * WORLD_W + gx]!;
      if (k === 0) {
        block(x0, y0, floor);
        // Sparse tufts of moss give big gardens texture; fixed per cell, so nothing flickers.
        if (s >= 4 && (gx * 7 + gy * 13) % 11 === 0) px(x0, y0, (gx * 5 + gy) % s, (gx + gy * 3) % s, mix(floor, ART.moss, 0.55));
        continue;
      }
      if (k === STONE) {
        block(x0, y0, pal.stone);
        if (s >= 2) {
          for (let i = 0; i < s; i++) {
            px(x0, y0, i, 0, pal.stoneHi);
            px(x0, y0, 0, i, pal.stoneHi);
            px(x0, y0, i, s - 1, pal.stoneLo);
            px(x0, y0, s - 1, i, pal.stoneLo);
          }
        }
        if (s >= 3) for (const [u, v] of [[0, 0], [s - 1, 0], [0, s - 1], [s - 1, s - 1]] as const) px(x0, y0, u, v, floor);
        continue;
      }
      if (k === APPLE || k === GOLDEN) {
        const gold = k === GOLDEN;
        const body = gold ? pal.gold : pal.apple;
        const hi = gold ? pal.goldHi : pal.appleHi;
        const lo = gold ? pal.goldLo : pal.appleLo;
        if (s <= 2) {
          block(x0, y0, body);
          if (s === 2) px(x0, y0, 1, 0, gold && glintAt % 2 === 0 ? hi : pal.leaf);
          continue;
        }
        block(x0, y0, floor);
        const grown = gold ? scene.goldGrown : scene.grown;
        const r2 = (s >= 4 ? s * s : s * s + s) * grown * grown;
        const ripe = grown >= 1;
        for (let v = 0; v < s; v++) {
          for (let u = 0; u < s; u++) {
            const du = 2 * u - (s - 1);
            const dv = 2 * v - (s - 1) + (s >= 5 ? 1 : 0);
            const d = du * du + dv * dv;
            if (d > r2) continue;
            px(x0, y0, u, v, ripe && d > r2 - 2 * s && (gold || v > s / 2) ? lo : body);
          }
        }
        if (!ripe) continue;
        const glint = s >= 4 ? Math.max(1, Math.floor(s / 3)) : 0;
        px(x0, y0, glint + (gold ? glintAt % 2 : 0), glint + (s >= 5 ? 1 : 0), hi);
        if (s >= 4) px(x0, y0, Math.floor(s / 2), 0, gold ? pal.goldLo : pal.leaf);
        if (s >= 6) px(x0, y0, Math.floor(s / 2) + 1, 0, pal.leaf);
        continue;
      }
      // A snake segment.
      const i = k - 1;
      if (i === 0) {
        // The head goes on top of everything, once the garden is laid.
        block(x0, y0, floor);
        continue;
      }
      let c = bodyColor(pal, i, len, scene.dead);
      const tail = i === len - 1;
      if (tail && scene.dead === 0) c = mix(c, floor, 0.25);
      const swell = i === scene.bulge && !tail;
      if (swell) c = mix(c, ART.white, 0.22);
      const m = swell ? 0 : Math.floor(s / 4);
      const cut = tail ? scene.tailCut : 0;
      const next = rules.snake[i - 1]!;
      if (m === 0 && cut === 0) block(x0, y0, c);
      else {
        block(x0, y0, floor);
        const j = joins(rules.snake, i);
        for (let v = 0; v < s; v++) {
          for (let u = 0; u < s; u++) {
            const inU = u >= m && u < s - m;
            const inV = v >= m && v < s - m;
            const ink = (inU && inV) || (inV && ((j & 1 && u < m) || (j & 2 && u >= s - m))) || (inU && ((j & 4 && v < m) || (j & 8 && v >= s - m)));
            // How deep this pixel is into the cell, from the end the tail leaves first.
            const deep = next.x > gx ? u : next.x < gx ? s - 1 - u : next.y > gy ? v : s - 1 - v;
            if (ink && deep >= cut) px(x0, y0, u, v, c);
          }
        }
      }
    }
  }
  const golden = rules.golden;
  if (golden !== null && s >= 2) ring(golden, floorFree);
  drawHead();
  view.blit(buf, lay.board.x, lay.board.y * 2, { mode: 'half', transparent: false });
  if (s === 2 && scene.cam.x <= head.x && scene.cam.y <= head.y) {
    // Two columns by one row: eyes as glyphs read better than two dark pixels.
    const hx = lay.board.x + (head.x - scene.cam.x) * 2;
    const hy = lay.board.y + (head.y - scene.cam.y);
    const bg = scene.dead > 0 ? pal.dead : pal.head;
    // Dark eyes, unless the head is too dark for them to show (a crash's grey under a dimmed card).
    const eye = legibleOn(pal.eye, bg, MIN_GLYPH_CONTRAST, [ART.white]);
    const [a, b] = eyeGlyphs(rules.dir);
    if (hx + 1 < lay.board.x + lay.board.width && hy < lay.board.y + lay.board.height) {
      view.set(hx, hy, a, { fg: eye, bg });
      view.set(hx + 1, hy, b, { fg: eye, bg });
    }
  }
}

/** Two columns of eyes for a head facing `dir` (ASCII, so every glyph tier can show them). */
export function eyeGlyphs(dir: Dir): readonly [string, string] {
  switch (dir) {
    case 'up':
      return ["'", "'"];
    case 'down':
      return ['.', '.'];
    case 'left':
      return [':', ' '];
    case 'right':
      return [' ', ':'];
  }
}

const ARROW: Readonly<Record<Dir, string>> = Object.freeze({ up: '^', down: 'v', left: '<', right: '>' });

/**
 * Paints the garden in whole cells: each world cell is `cw` columns by `chHalf / 2` rows. With
 * colour, cells are filled and items get an ASCII mark; on monochrome terminals the marks carry
 * everything (`@` head, `o` body, `*` apple, `$` golden apple, `#` stone).
 */
export function paintGardenGlyphs(view: Surface, lay: SnakeLayout, scene: GardenScene, pal: SnakePalette, mono: boolean): void {
  const rules = scene.rules;
  const g = fillGrid(rules, scene.showGolden);
  const len = rules.snake.length;
  const rowsPerCell = lay.chHalf / 2;
  const cw = lay.cw;
  const none = { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR };
  for (let cy = 0; cy < lay.board.height; cy++) {
    const wy = Math.floor(cy / rowsPerCell);
    const ri = cy - wy * rowsPerCell;
    const gy = scene.cam.y + wy;
    for (let cx = 0; cx < lay.board.width; cx++) {
      const wx = Math.floor(cx / cw);
      const ui = cx - wx * cw;
      const gx = scene.cam.x + wx;
      const x = lay.board.x + cx;
      const y = lay.board.y + cy;
      if (gx >= WORLD_W || gy >= WORLD_H) {
        view.set(x, y, ' ', mono ? none : { bg: pal.base });
        continue;
      }
      const k = g[gy * WORLD_W + gx]!;
      const floor = (gx + gy) & 1 ? pal.floorA : pal.floorB;
      const mid = ui === Math.floor((cw - 1) / 2) && ri === Math.floor((rowsPerCell - 1) / 2);
      if (k === 0) {
        view.set(x, y, ' ', mono ? none : { bg: floor });
      } else if (k === STONE) {
        view.set(x, y, '#', mono ? none : { fg: pal.stoneLo, bg: pal.stone });
      } else if (k === APPLE) {
        view.set(x, y, mono || mid ? '*' : ' ', mono ? none : { fg: pal.appleHi, bg: pal.apple });
      } else if (k === GOLDEN) {
        view.set(x, y, mono || mid ? '$' : ' ', mono ? none : { fg: pal.goldLo, bg: pal.gold });
      } else {
        const i = k - 1;
        if (i === 0) {
          const bg = scene.dead > 0 ? pal.dead : pal.head;
          view.set(x, y, headGlyph(rules.dir, ui, cw, ri, rowsPerCell, mono), mono ? none : { fg: pal.eye, bg });
        } else {
          view.set(x, y, mono ? (i === len - 1 ? '.' : 'o') : ' ', mono ? none : { bg: bodyColor(pal, i, len, scene.dead) });
        }
      }
    }
  }
}

/** The glyph for column `ui` / row `ri` of a head cell `cw` × `rows` big. */
function headGlyph(dir: Dir, ui: number, cw: number, ri: number, rows: number, mono: boolean): string {
  if (cw === 1) return mono ? '@' : ARROW[dir];
  if (mono) return '@';
  const midRow = Math.floor((rows - 1) / 2);
  switch (dir) {
    case 'up':
      return ri === 0 && (ui === 0 || ui === cw - 1) ? "'" : ' ';
    case 'down':
      return ri === rows - 1 && (ui === 0 || ui === cw - 1) ? '.' : ' ';
    case 'left':
      return ri === midRow && ui === 0 ? ':' : ' ';
    case 'right':
      return ri === midRow && ui === cw - 1 ? ':' : ' ';
  }
}
