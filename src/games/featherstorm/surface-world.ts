/**
 * The world painter: turns a game state into a framebuffer of palette codes (palette.ts), one code
 * per pixel. Nothing here knows about terminals; surface-render.ts turns the codes into cells.
 *
 * One frame:
 * 1. Cast the columns (raycast.ts), once.
 * 2. Per column: ceiling above the wall, the textured wall strip, floor below it (stone or water).
 * 3. Billboards (pickups, pests, pellets, effects) from far to near, clipped against the columns.
 * 4. Overlays: the stream or the muzzle puff, the blaster in hand, the crosshair, the hit marker,
 *    and the map when it is open.
 *
 * What keeps frames small and still:
 * - **Shading is anchored to the world.** A wall's shade comes from the straight-line distance to
 *   the viewer, which turning does not change, so walls do not flicker between shades as the view
 *   turns. Floor and ceiling use the same distance, which makes their bands circles around the
 *   viewer: they never move on screen at all, whatever the player does.
 * - **Texture detail follows texel size.** A wall is drawn with the largest version of its texture
 *   whose texels are at least a pixel wide where the wall is seen most squarely (textures.ts), so no
 *   texel is ever skipped. The measure uses the straight-line distance and the slant of the face,
 *   both unchanged by turning, so the level of detail is anchored to the world too.
 * - **No dithering, no noise, nothing on a timer.** A state always paints the same pixels.
 */

import { F_WATER, PICKUP_KINDS, T_DOOR, T_EXIT, T_GATE, T_OPEN, T_SECRET, type Level } from './level.js';
import { NONE, SHADE_MAX, colorId } from './palette.js';
import { PLANE, cameraAt, cameraX, castColumns, createColumns, type Camera, type Columns } from './raycast.js';
import { LIGHT_STEPS, lightingOf } from './lamps.js';
import { noise, textWidth, type Face } from '../../engine/util/pixkit.js';
import { DOOR, W_CANNON, W_POPPER } from './sim-tuning.js';
import { MODE, type FsState } from './sim-types.js';
import { ALERT_MARK, ENEMY_SPRITES, FX_SPRITES, GUN_H, GUN_MUZZLE, PELLET_SPRITE, PICKUP_SPRITES, gunFrame, type Frame, type Sprite } from './sprites.js';
import { DECOR, HUNG, LOD_FLAT, TEX, TEXTURES, TEX_SIZES } from './textures.js';

/** How a frame is to be drawn (detail.ts turns a detail level into most of this). */
export interface Quality {
  /** Added to every wall's level of detail (4: always flat). */
  readonly lodBias: number;
  /** Columns per ray. */
  readonly stride: 1 | 2;
  /**
   * Wall shading. 'bands': eight shades by distance. 'plain': the face's side only (no distance
   * bands on walls), for the attract preview, where a wall that changes shade as the viewer walks
   * would repaint whole columns every few frames.
   */
  readonly walls: 'bands' | 'plain';
  /** Draw the blaster in hand, the crosshair and the hit marker. */
  readonly overlays: boolean;
  /**
   * Lamplight, what hangs on the walls, flagstones, ribs of the vault, light on the water and
   * shadows under things. Off for the glyph depths, where a sign a cell cannot show them.
   */
  readonly rich: boolean;
  /** The view is turning fast: no seams, ribs or glints, which nobody could follow anyway. */
  readonly fast?: boolean;
  /** Nothing moves by itself: no bob, no drifting light on the water (reduced motion). */
  readonly still?: boolean;
}

/** Distances (tiles) at which the shade steps from 0 up to 7. */
export const SHADE_AT: readonly number[] = Object.freeze([1.6, 2.6, 3.8, 5.2, 6.8, 8.8, 11.5]);

/** The shade (0..7) of something `d` tiles away. */
export function shadeOf(d: number): number {
  let s = 0;
  while (s < SHADE_MAX && d >= SHADE_AT[s]!) s++;
  return s;
}

// ─── Geometry of a view size ─────────────────────────────────────────────────────────────────────

/** Everything about a framebuffer size that does not depend on the state. Cached. */
export interface Geometry {
  readonly w: number;
  readonly h: number;
  /** Pixels a tile spans at distance 1, across and down. */
  readonly scaleH: number;
  readonly scaleV: number;
  /** Per column: the camera-plane coordinate and the ray's length (1 at the centre). */
  readonly camX: Float64Array;
  readonly rayLen: Float64Array;
  /** Per row: the distance at which a ray through that row meets the floor (or ceiling). */
  readonly rowDist: Float64Array;
  /** Per pixel: the shade of floor or ceiling there. */
  readonly shade: Uint8Array;
}

const geometries = new Map<string, Geometry>();
const GEOMETRY_CACHE = 6;

/**
 * The geometry of a `w × h` pixel view whose pixels are `aspect` times as wide as they are tall
 * (1 for half blocks in a 1:2 cell, 0.5 for whole cells).
 */
export function geometryFor(w: number, h: number, aspect: number): Geometry {
  const key = `${w}x${h}@${Math.round(aspect * 1000)}`;
  const cached = geometries.get(key);
  if (cached !== undefined) return cached;
  const scaleH = w / (2 * PLANE);
  const scaleV = scaleH * aspect;
  const camX = new Float64Array(w);
  const rayLen = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    camX[x] = cameraX(x, w);
    rayLen[x] = Math.sqrt(1 + PLANE * PLANE * camX[x]! * camX[x]!);
  }
  const rowDist = new Float64Array(h);
  const shade = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const off = Math.abs(y + 0.5 - h / 2);
    rowDist[y] = (0.5 * scaleV) / off;
    for (let x = 0; x < w; x++) shade[y * w + x] = shadeOf(rowDist[y]! * rayLen[x]!);
  }
  const geo: Geometry = { w, h, scaleH, scaleV, camX, rayLen, rowDist, shade };
  if (geometries.size >= GEOMETRY_CACHE) geometries.delete(geometries.keys().next().value!);
  geometries.set(key, geo);
  return geo;
}

// ─── Scratch ─────────────────────────────────────────────────────────────────────────────────────
// Module-level, grown on demand, reused every frame. Safe although several renders (a match and a
// picker preview) share them: rendering is synchronous, every frame writes each pixel it reads, and
// nothing keeps a reference past the frame. No game state lives here.

let fbScratch = new Uint16Array(0);
let columnScratch: Columns = createColumns(0);

/** A framebuffer of at least `n` codes. */
export function frameCodes(n: number): Uint16Array {
  if (fbScratch.length < n) fbScratch = new Uint16Array(n);
  return fbScratch;
}

function columnsFor(n: number): Columns {
  if (columnScratch.dist.length < n) columnScratch = createColumns(n);
  return columnScratch;
}

// ─── Colour codes used directly ──────────────────────────────────────────────────────────────────

const CEILING = colorId('ceiling') * 8;
const STONE = colorId('stone') * 8;
const WATER = colorId('water') * 8;
const SEAM = colorId('stoneSeam') * 8;
const RIB = colorId('rib') * 8;
const GLINT = colorId('waterLight') * 8;
const WHITE = colorId('white') * 8;
const DROP = colorId('drop') * 8;
const CAN = colorId('can') * 8;
const OUCH = colorId('ouch') * 8;
const GOLD = colorId('gold') * 8;
const SPARK = colorId('lamp') * 8;
const MAP_BACK = colorId('mapBack') * 8;
const MAP_WALL = colorId('mapWall') * 8;
const MAP_FLOOR = colorId('mapFloor') * 8;
const MAP_YOU = colorId('mapYou') * 8;
const MAP_DOOR = colorId('wood') * 8;
const MAP_GATE = colorId('socket') * 8;
const MAP_EXIT = colorId('hatch') * 8;

// ─── The frame ───────────────────────────────────────────────────────────────────────────────────

/** What `paintWorld` leaves behind for whoever wants to look (tests, the sprite clipper). */
export interface Painted {
  readonly fb: Uint16Array;
  readonly columns: Columns;
  readonly geometry: Geometry;
  readonly camera: Camera;
}

/**
 * Paints `state` into a `w × h` framebuffer of codes and returns it (scratch: valid until the next
 * call). `aspect` is a pixel's width over its height.
 */
export function paintWorld(state: FsState, level: Level, w: number, h: number, aspect: number, quality: Quality): Painted {
  const geo = geometryFor(w, h, aspect);
  const fb = frameCodes(w * h);
  const cols = columnsFor(w);
  const p = state.player;
  const cam = cameraAt(p.x, p.y, p.angle);
  castColumns(level, state.doorOpen, cam, w, cols, quality.stride);
  paintColumns(level, fb, cols, geo, cam, quality, quality.still === true ? 0 : state.frame);
  paintBillboards(state, level, fb, cols, geo, cam, quality);
  if (quality.overlays) paintOverlays(state, fb, geo, quality);
  return { fb, columns: cols, geometry: geo, camera: cam };
}

/** `c`, `by` shades further into the gloom. */
function darker(c: number, by: number): number {
  const s = (c & 7) + by;
  return (c & ~7) | (s > SHADE_MAX ? SHADE_MAX : s);
}

/** Texels of the full texture per pixel column, per tile of distance, for a wall seen squarely. */
function texelRate(w: number): number {
  return (TEX * 2 * PLANE) / w;
}

/** The level of detail for a wall `dist` tiles away (straight line) seen at `slant`; half a `bias` is a level sooner, not half a level. */
export function lodFor(dist: number, slant: number, w: number, bias: number): number {
  const whole = Math.floor(bias);
  const density = dist * slant * texelRate(w) * (whole === bias ? 1 : 2 ** (bias - whole));
  const lod = (density <= 1 ? 0 : density <= 2 ? 1 : density <= 4 ? 2 : density <= 8 ? 3 : 4) + whole;
  return lod > LOD_FLAT ? LOD_FLAT : lod < 0 ? 0 : lod;
}

/** How many shades the gloom takes from everything no lamp reaches. */
const GLOOM = 1;
/** Seams and ribs show this far (tiles), and light on the water a little farther. */
const SEAMS_TO = 2.8;
const RIBS_TO = 3.6;
const GLINTS_TO = 5;
/** Plain walls (the preview) have a texture up to here. */
const PLAIN_TO = 2;

function paintColumns(level: Level, fb: Uint16Array, cols: Columns, geo: Geometry, cam: Camera, quality: Quality, frame: number): void {
  const { w, h, scaleV, shade: shadeMap, rowDist, camX, rayLen } = geo;
  const half = h / 2;
  const floorKind = level.floor;
  const lw = level.w;
  const lh = level.h;
  const plain = quality.walls === 'plain';
  const rich = quality.rich;
  const seamsTo = quality.fast === true ? 0 : SEAMS_TO;
  const ribsTo = quality.fast === true ? 0 : RIBS_TO;
  const lit = lightingOf(level);
  const { light, hung } = lit;
  const gridW = lit.w;
  // The light on the water drifts a step at a time.
  const drift = (frame >> 4) & 1023;
  for (let x = 0; x < w; x++) {
    const dist = cols.dist[x]!;
    const lineH = scaleV / dist;
    const startF = half - lineH / 2;
    let top = Math.floor(startF + 0.5);
    let bot = Math.floor(half + lineH / 2 + 0.5);
    if (top < 0) top = 0;
    if (bot > h) bot = h;
    const rdx = cam.dirX + cam.planeX * camX[x]!;
    const rdy = cam.dirY + cam.planeY * camX[x]!;

    // Ceiling.
    if (rich) {
      for (let y = 0, i = x; y < top; y++, i += w) {
        const d = rowDist[y]!;
        const wx = cam.x + d * rdx;
        const wy = cam.y + d * rdy;
        const inside = wx > 0 && wy > 0 && wx < lw && wy < lh;
        const gain = inside && !plain ? light[((wy * LIGHT_STEPS) | 0) * gridW + ((wx * LIGHT_STEPS) | 0)]! : 0;
        let s = shadeMap[i]! + GLOOM - (gain >> 1);
        if (s < 0) s = 0;
        else if (s > SHADE_MAX) s = SHADE_MAX;
        fb[i] = (inside && d < ribsTo && wx - (wx | 0) < 0.14 ? RIB : CEILING) + s;
      }
    } else for (let y = 0, i = x; y < top; y++, i += w) fb[i] = CEILING + shadeMap[i]!;

    // The wall strip.
    const side = cols.side[x]!;
    const straight = dist * rayLen[x]!;
    let shade = plain ? side * 2 : shadeOf(straight) + side;
    let texture = TEXTURES[cols.tile[x]!]!;
    if (rich) {
      // Lamplight where the wall stands, sampled a hand's width in front of it.
      const wx = cam.x + (dist - 0.12) * rdx;
      const wy = cam.y + (dist - 0.12) * rdy;
      const gain = wx > 0 && wy > 0 && wx < lw && wy < lh ? light[((wy * LIGHT_STEPS) | 0) * gridW + ((wx * LIGHT_STEPS) | 0)]! : 0;
      shade += GLOOM - (plain ? 0 : gain);
      if (shade < 0) shade = 0;
      const what = hung[cols.face[x]!]!;
      if (what !== DECOR.NONE) texture = HUNG[what]![cols.tile[x]!] ?? texture;
    }
    if (shade > SHADE_MAX) shade = SHADE_MAX;
    const lod = plain && straight > PLAIN_TO ? LOD_FLAT : lodFor(straight, cols.slant[x]!, w, quality.lodBias);
    const size = TEX_SIZES[lod]!;
    const map = texture.maps[lod]!;
    const base = texture.base;
    if (size === 1) {
      const c = base[map[0]!]! + shade;
      for (let y = top, i = top * w + x; y < bot; y++, i += w) fb[i] = c;
    } else {
      let tu = Math.floor(cols.u[x]! * size);
      if (tu >= size) tu = size - 1;
      const stepV = size / lineH;
      let tv = (top + 0.5 - startF) * stepV;
      for (let y = top, i = top * w + x; y < bot; y++, i += w) {
        let v = tv | 0;
        if (v >= size) v = size - 1;
        fb[i] = base[map[v * size + tu]!]! + shade;
        tv += stepV;
      }
    }
    // The wall is darkest where it meets the floor and the vault.
    if (rich && !plain && straight < 6 && lineH > 10) {
      const edge = Math.max(1, Math.round(lineH / 40));
      for (let y = top; y < bot && y < startF + edge; y++) fb[y * w + x] = darker(fb[y * w + x]!, 2);
      for (let y = Math.max(top, Math.ceil(startF + lineH - edge)); y < bot; y++) fb[y * w + x] = darker(fb[y * w + x]!, 2);
    }

    // Floor: stone, or water where the level says so.
    for (let y = bot, i = bot * w + x; y < h; y++, i += w) {
      const d = rowDist[y]!;
      const wx = cam.x + d * rdx;
      const wy = cam.y + d * rdy;
      const inside = wx > 0 && wy > 0 && wx < lw && wy < lh;
      const water = inside && floorKind[(wy | 0) * lw + (wx | 0)] === F_WATER;
      if (!rich) {
        fb[i] = (water ? WATER : STONE) + shadeMap[i]!;
        continue;
      }
      const gain = inside && !plain ? light[((wy * LIGHT_STEPS) | 0) * gridW + ((wx * LIGHT_STEPS) | 0)]! : 0;
      let s = shadeMap[i]! + GLOOM - gain;
      if (s < 0) s = 0;
      else if (s > SHADE_MAX) s = SHADE_MAX;
      if (water) {
        // Short bright dashes across the channel, a few to a tile.
        const row = (wy * 6) | 0;
        const dash = (((wx * 3 + row * 0.7) | 0) * 7 + row * 5 + drift) % 11;
        fb[i] = (d < GLINTS_TO && dash === 0 && wy * 6 - row < 0.45 ? GLINT : WATER) + s;
      } else {
        const seam = d < seamsTo && (wx - (wx | 0) < 0.05 || wy - (wy | 0) < 0.05);
        fb[i] = (seam ? SEAM : STONE) + s;
      }
    }
  }
}

// ─── Billboards ──────────────────────────────────────────────────────────────────────────────────

interface Item {
  depth: number;
  /** Screen x of its centre, in pixels. */
  sx: number;
  sprite: Sprite;
  frame: Frame;
  /** Extra height above its own lift, in tiles (the alert mark sits over a head). */
  raise: number;
  shade: number;
  /** Drawn all white for a moment: it was just hit. */
  flash: boolean;
  /** Casts a shadow on the floor under it. */
  grounded: boolean;
}

const FLOAT: readonly number[] = [0, 0.015, 0.03, 0.04, 0.045, 0.04, 0.03, 0.015];

const items: Item[] = [];
let itemCount = 0;

function addItem(cam: Camera, geo: Geometry, wx: number, wy: number, sprite: Sprite, frame: Frame, raise: number, flash: boolean, grounded: boolean, gain: number): void {
  const relX = wx - cam.x;
  const relY = wy - cam.y;
  const inv = 1 / (cam.planeX * cam.dirY - cam.dirX * cam.planeY);
  const depth = inv * (-cam.planeY * relX + cam.planeX * relY);
  if (depth < 0.12) return;
  const across = inv * (cam.dirY * relX - cam.dirX * relY);
  const sx = (geo.w / 2) * (1 + across / depth);
  const halfW = (sprite.width * geo.scaleH) / depth / 2;
  if (sx + halfW < 0 || sx - halfW >= geo.w) return;
  let item = items[itemCount];
  if (item === undefined) {
    item = { depth, sx, sprite, frame, raise, shade: 0, flash, grounded };
    items.push(item);
  }
  item.depth = depth;
  item.sx = sx;
  item.sprite = sprite;
  item.frame = frame;
  item.raise = raise;
  item.shade = Math.max(0, shadeOf(Math.sqrt(relX * relX + relY * relY)) + gain);
  if (item.shade > SHADE_MAX) item.shade = SHADE_MAX;
  item.flash = flash;
  item.grounded = grounded;
  itemCount++;
}

function paintBillboards(state: FsState, level: Level, fb: Uint16Array, cols: Columns, geo: Geometry, cam: Camera, quality: Quality): void {
  itemCount = 0;
  const lit = lightingOf(level);
  /** Shades a thing at (x, y) loses to the gloom (less than nothing under a lamp). */
  const gloom = (x: number, y: number): number => (quality.rich ? GLOOM - (lit.light[((y * LIGHT_STEPS) | 0) * lit.w + ((x * LIGHT_STEPS) | 0)] ?? 0) : 0);
  // Things to pick up float a little, up and down.
  const float = quality.still === true || !quality.rich ? 0 : FLOAT[(state.frame >> 3) & 7]!;
  for (let i = 0; i < level.pickups.length; i++) {
    if (state.taken[i]) continue;
    const pickup = level.pickups[i]!;
    const sprite = PICKUP_SPRITES[PICKUP_KINDS.indexOf(pickup.kind)]!;
    const x = pickup.x + 0.5;
    const y = pickup.y + 0.5;
    addItem(cam, geo, x, y, sprite, sprite.frames[0]!, float, false, quality.rich, gloom(x, y) - 1);
  }
  for (const e of state.enemies) {
    if (e.mode === MODE.GONE) continue;
    const sprite = ENEMY_SPRITES[e.kind]!;
    const frame = sprite.frames[e.mode === MODE.WINDUP ? 2 : (e.phase >> 3) & 1]!;
    const ex = e.x / 65536;
    const ey = e.y / 65536;
    const dark = gloom(ex, ey);
    addItem(cam, geo, ex, ey, sprite, frame, 0, e.hurt > 0, quality.rich, dark);
    if (e.mode === MODE.ALERT) addItem(cam, geo, ex, ey, ALERT_MARK, ALERT_MARK.frames[0]!, sprite.lift + sprite.height + 0.06, false, false, 0);
  }
  for (const pellet of state.pellets) addItem(cam, geo, pellet.x / 65536, pellet.y / 65536, PELLET_SPRITE, PELLET_SPRITE.frames[0]!, 0, false, quality.rich, 0);
  for (const f of state.fx) {
    const sprite = FX_SPRITES[f.kind];
    if (sprite === undefined) continue;
    const at = Math.min(sprite.frames.length - 1, Math.floor((f.t * sprite.frames.length) / Math.max(1, f.max)));
    addItem(cam, geo, f.x / 65536, f.y / 65536, sprite, sprite.frames[at]!, 0, false, false, 0);
  }
  // Far to near (an insertion sort: a handful of items, nearly sorted from frame to frame).
  for (let i = 1; i < itemCount; i++) {
    const item = items[i]!;
    let j = i - 1;
    while (j >= 0 && items[j]!.depth < item.depth) {
      items[j + 1] = items[j]!;
      j--;
    }
    items[j + 1] = item;
  }
  for (let i = 0; i < itemCount; i++) paintItem(items[i]!, fb, cols, geo);
}

function paintItem(item: Item, fb: Uint16Array, cols: Columns, geo: Geometry): void {
  const { w, h, scaleH, scaleV } = geo;
  const { sprite, frame, depth } = item;
  const widthPx = (sprite.width * scaleH) / depth;
  const heightPx = (sprite.height * scaleV) / depth;
  // The floor at this depth, then up by the sprite's lift.
  const feet = h / 2 + (0.5 * scaleV) / depth - ((sprite.lift + item.raise) * scaleV) / depth;
  const x0f = item.sx - widthPx / 2;
  const y0f = feet - heightPx;
  let x0 = Math.floor(x0f + 0.5);
  let x1 = Math.floor(x0f + widthPx + 0.5);
  let y0 = Math.floor(y0f + 0.5);
  let y1 = Math.floor(feet + 0.5);
  // Far away it is still a dot: a pickup across the basin must not vanish between pixels.
  if (x1 <= x0) x1 = x0 + 1;
  if (y1 <= y0) y1 = y0 + 1;
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > w) x1 = w;
  if (y1 > h) y1 = h;
  const fw = frame.w;
  const fh = frame.h;
  const px = frame.px;
  const shade = item.shade;
  if (item.grounded) {
    // A soft dark patch on the floor (on nothing else), so the thing stands somewhere.
    const floorY = h / 2 + (0.5 * scaleV) / depth;
    const rx = widthPx * 0.42;
    const ry = Math.max(0.6, (0.07 * scaleV) / depth);
    for (let y = Math.max(0, Math.floor(floorY - ry)); y < Math.min(h, Math.ceil(floorY + ry)); y++) {
      for (let x = Math.max(0, Math.floor(item.sx - rx)); x < Math.min(w, Math.ceil(item.sx + rx)); x++) {
        if (depth >= cols.dist[x]! || ((x + 0.5 - item.sx) / rx) ** 2 + ((y + 0.5 - floorY) / ry) ** 2 > 1) continue;
        const c = fb[y * w + x]!;
        const kind = c & ~7;
        if (kind === STONE || kind === SEAM || kind === WATER || kind === GLINT) fb[y * w + x] = darker(c, 2);
      }
    }
  }
  for (let x = x0; x < x1; x++) {
    if (depth >= cols.dist[x]!) continue;
    let fu = Math.floor(((x + 0.5 - x0f) / widthPx) * fw);
    if (fu < 0) fu = 0;
    else if (fu >= fw) fu = fw - 1;
    for (let y = y0; y < y1; y++) {
      let fv = Math.floor(((y + 0.5 - y0f) / heightPx) * fh);
      if (fv < 0) fv = 0;
      else if (fv >= fh) fv = fh - 1;
      const id = px[fv * fw + fu]!;
      if (id === NONE) continue;
      fb[y * w + x] = item.flash ? WHITE : id * 8 + shade;
    }
  }
}

// ─── Overlays ────────────────────────────────────────────────────────────────────────────────────

/** Pixels a unit of the blaster takes, across and down; `share` of its full size. */
export function gunUnits(geo: Geometry, share = 1): { readonly ux: number; readonly uy: number } {
  const square = geo.scaleV / geo.scaleH;
  const ux = Math.max(0.3, share * Math.min((geo.w * 0.3) / 46, (geo.h * 0.42) / (GUN_H * square)));
  return { ux, uy: ux * square };
}

function paintOverlays(state: FsState, fb: Uint16Array, geo: Geometry, quality: Quality): void {
  const { w, h } = geo;
  const p = state.player;
  // A slow link gets a smaller one: it is the most detailed thing on the screen.
  const { ux, uy } = gunUnits(geo, quality.rich ? 1 : 0.55);
  const cannon = p.weapon === W_CANNON;
  const frame = gunFrame(cannon ? W_CANNON : W_POPPER, cannon ? p.water : p.crumbs, ux, uy);
  const cx = w >> 1;
  const horizon = h >> 1;
  const still = quality.still === true;
  // Walking swings it from side to side; a shot kicks it down and it comes back.
  const walking = state.phase === 'play' && Math.abs(p.vx) + Math.abs(p.vy) > 0x700;
  const swing = walking && !still ? SWING[(state.frame >> 3) & 7]! : 0;
  const kick = state.phase !== 'play' || p.flash <= 0 ? 0 : cannon ? (still ? 0 : (state.frame >> 1) & 1) * 0.5 : [0, 1, 1.6, 2.2, 2.8, 3][p.flash] ?? 3;
  const gunX = Math.round(cx - GUN_MUZZLE * ux + swing * ux);
  const gunY = Math.round(h - GUN_H * uy + (Math.abs(swing) * 0.6 + kick) * uy);
  const muzzleX = gunX + GUN_MUZZLE * ux;
  const muzzleY = gunY + 3 * uy;

  if (state.phase === 'play' && p.flash > 0) {
    if (cannon) {
      // The stream: a rope of water that narrows towards the crosshair, drops flying off it.
      const from = horizon + Math.max(1, uy);
      const span = Math.max(1, muzzleY - from);
      const phase = still ? 0 : state.frame >> 1;
      for (let y = Math.max(0, Math.floor(from)); y < muzzleY && y < h; y++) {
        const t = (y - from) / span;
        const mid = cx + (muzzleX - cx) * t;
        const halfWidth = 0.8 + t * 3.4 * ux;
        for (let x = Math.floor(mid - halfWidth); x <= mid + halfWidth; x++) {
          if (x < 0 || x >= w) continue;
          const across = Math.abs(x + 0.5 - mid) / halfWidth;
          fb[y * w + x] = across < 0.35 && ((y + phase * 2) >> 1) % 3 !== 0 ? WHITE : across < 0.75 ? DROP : CAN;
        }
        if ((y * 5 + phase * 3) % 7 === 0) {
          const out = Math.round(mid + (((y + phase) & 1) === 0 ? -1 : 1) * (halfWidth + 1.5 * ux));
          if (out >= 0 && out < w) fb[y * w + out] = DROP;
        }
      }
    } else if (p.flash > 1) {
      // The puff at the muzzle: a star that is gone before the next step.
      const r = (p.flash >= 4 ? 7 : 4.6) * ux;
      const k = uy / ux;
      for (let y = Math.max(0, Math.floor(muzzleY - r * k)); y < Math.min(h, muzzleY + r * k); y++) {
        for (let x = Math.max(0, Math.floor(muzzleX - r)); x < Math.min(w, muzzleX + r); x++) {
          const dx = Math.abs(x + 0.5 - muzzleX) / r;
          const dy = Math.abs(y + 0.5 - muzzleY) / (r * k);
          // Long points along the axes, short ones between.
          const reach = dx + dy + 2.6 * dx * dy;
          if (reach < 0.45) fb[y * w + x] = WHITE;
          else if (reach < 0.95) fb[y * w + x] = SPARK;
        }
      }
    }
  }
  for (let y = 0; y < frame.h; y++) {
    const ty = gunY + y;
    if (ty < 0 || ty >= h) continue;
    for (let x = 0; x < frame.w; x++) {
      const id = frame.px[y * frame.w + x]!;
      if (id !== NONE && gunX + x >= 0 && gunX + x < w) fb[ty * w + gunX + x] = id * 8;
    }
  }

  if (state.phase !== 'play' || state.paused) return;

  // The crosshair: a dot with four ticks around it; they close in and turn gold on a hit.
  const hit = state.enemies.some((e) => e.hurt > 0 && e.mode !== MODE.GONE);
  const put = (x: number, y: number, c: number): void => {
    if (x >= 0 && y >= 0 && x < w && y < h) fb[y * w + x] = c;
  };
  const midY = Math.max(0, horizon - 1);
  put(cx - 1, midY, WHITE);
  put(cx, midY, WHITE);
  if (w >= 60) {
    const color = hit ? GOLD : WHITE;
    const gap = hit ? 2 : 3;
    const long = w >= 120 ? 2 : 1;
    for (let i = 0; i < long; i++) {
      put(cx - 1 - gap - i, midY, color);
      put(cx + gap + i, midY, color);
      put(cx - 1, midY - gap - i, color);
      put(cx, midY - gap - i, color);
      put(cx - 1, midY + gap + i, color);
      put(cx, midY + gap + i, color);
    }
  }

  // The hit marker: a red crescent on the side the hit came from (never a flash of the whole view).
  if (p.hurt > 0) {
    const from = ((p.hurtFrom + 512) >> 10) & 3;
    const deep = Math.max(1.5, w * 0.045) * (0.5 + 0.5 * Math.min(1, p.hurt / 12));
    const tall = Math.max(1.5, h * 0.07) * (0.5 + 0.5 * Math.min(1, p.hurt / 12));
    const side = (left: boolean): void => {
      for (let y = 0; y < h; y++) {
        const in_ = deep * (1 - ((y + 0.5) / h - 0.5) ** 2 * 5);
        for (let x = 0; x < in_; x++) fb[y * w + (left ? x : w - 1 - x)] = OUCH + (x < in_ * 0.45 ? 0 : 3);
      }
    };
    if (from === 3 || from === 2) side(true);
    if (from === 1 || from === 2) side(false);
    if (from === 0) {
      for (let x = 0; x < w; x++) {
        const in_ = tall * (1 - ((x + 0.5) / w - 0.5) ** 2 * 7);
        for (let y = 0; y < in_; y++) fb[y * w + x] = OUCH + (y < in_ * 0.45 ? 0 : 3);
      }
    }
  }
}

/** The blaster's swing over one stride, in units. */
const SWING: readonly number[] = [0, 0.7, 1.1, 0.7, 0, -0.7, -1.1, -0.7];

// ─── Over a card ─────────────────────────────────────────────────────────────────────────────────

/** Large letters in the middle of a painted frame, `top` pixels down: gold, or water. */
export function paintTitle(fb: Uint16Array, w: number, h: number, text: string, top: number, scale: number, font: Face, wet: boolean): void {
  const ky = scale;
  const x0 = Math.round((w - textWidth(text, font, scale)) / 2);
  const glyph = (dx: number, dy: number, high: number, low: number): void => {
    let at = x0 + dx;
    for (const ch of text) {
      const rows = font.glyphs.get(ch);
      rows?.forEach((row, r) => {
        for (let q = 0; q < row.length; q++) {
          if (row[q] !== '#') continue;
          for (let y = 0; y < ky; y++) {
            for (let x = 0; x < scale; x++) {
              const px = at + q * scale + x;
              const py = top + dy + r * ky + y;
              if (px >= 0 && py >= 0 && px < w && py < h) fb[py * w + px] = r * 2 < font.height ? high : low;
            }
          }
        }
      });
      at += ((rows?.[0]?.length ?? font.gap) + 1) * scale;
    }
  };
  const dark = colorId('outline') * 8;
  // A dark edge all round, and a shadow, so they read on anything.
  const e = Math.max(1, scale >> 1);
  for (const [dx, dy] of [[-e, 0], [e, 0], [0, -e], [0, e], [scale, scale]] as const) glyph(dx, dy, dark, dark);
  glyph(0, 0, wet ? DROP : GOLD, wet ? CAN : colorId('orange') * 8);
}

/** Frames things fall behind an end card. */
const FALL_FRAMES = 150;

/** What falls while an end card opens: confetti for a win, water running down the view for a loss. */
export function paintFalling(fb: Uint16Array, w: number, h: number, t: number, wet: boolean): void {
  if (t >= FALL_FRAMES) return;
  const size = Math.max(1, Math.round(w / 90));
  const colors = wet ? [DROP, CAN, DROP] : [GOLD, colorId('pink') * 8, colorId('lime') * 8, DROP, WHITE];
  for (let i = 0; i < 46; i++) {
    const speed = 0.006 + noise(i, 3) * 0.008;
    const y = Math.floor((t * speed + noise(i, 7) * 0.8 - 0.8) * h);
    const x = Math.floor((noise(i, 5) + (wet ? 0 : Math.sin(t * 0.08 + i) * 0.012)) * w);
    const tall = wet ? size * (2 + (i % 3)) : i % 2 === 0 ? size : size * 2;
    for (let dy = 0; dy < tall; dy++) for (let dx = 0; dx < size; dx++) if (y + dy >= 0 && y + dy < h && x + dx < w) fb[(y + dy) * w + x + dx] = colors[i % colors.length]!;
  }
}

// ─── The map ─────────────────────────────────────────────────────────────────────────────────────

/** The code a tile shows on the map, or -1 for a tile not seen yet. */
export function mapCode(state: FsState, level: Level, tx: number, ty: number): number {
  const i = ty * level.w + tx;
  if (state.seen[i] !== 1) return -1;
  const tile = level.tiles[i]!;
  if (tile === T_OPEN) return level.floor[i] === F_WATER ? WATER + 2 : MAP_FLOOR;
  if (tile === T_EXIT) return MAP_EXIT;
  if (tile >= T_DOOR) {
    const open = state.doorOpen[level.doorAt[i]!]! >= DOOR.pass;
    if (open) return MAP_FLOOR;
    // The loose reeds look like any wall until they have been opened.
    return tile === T_GATE ? MAP_GATE : tile === T_SECRET ? MAP_WALL : MAP_DOOR;
  }
  return MAP_WALL;
}

/**
 * Lays the map over a painted frame: the view behind it goes dark, each seen tile is a square of
 * `k` pixels, and the player is a bright dot with a pixel of heading.
 */
export function paintMap(state: FsState, level: Level, fb: Uint16Array, w: number, h: number, aspect: number): void {
  for (let i = 0; i < w * h; i++) {
    const c = fb[i]!;
    const s = (c & 7) + 4;
    fb[i] = (c & ~7) | (s > SHADE_MAX ? SHADE_MAX : s);
  }
  // Pixels per tile: across, and down by the pixel shape so tiles come out square.
  const kx = Math.max(1, Math.min(Math.floor((w - 2) / level.w), Math.floor((h - 2) / (level.h * aspect))));
  const ky = Math.max(1, Math.round(kx * aspect));
  const mw = level.w * kx;
  const mh = level.h * ky;
  const x0 = Math.max(0, (w - mw) >> 1);
  const y0 = Math.max(0, (h - mh) >> 1);
  for (let ty = 0; ty < level.h; ty++) {
    for (let tx = 0; tx < level.w; tx++) {
      const c = mapCode(state, level, tx, ty);
      const code = c < 0 ? MAP_BACK : c;
      for (let y = 0; y < ky; y++) {
        const py = y0 + ty * ky + y;
        if (py >= h) break;
        for (let x = 0; x < kx; x++) {
          const px = x0 + tx * kx + x;
          if (px < w) fb[py * w + px] = code;
        }
      }
    }
  }
  const p = state.player;
  const cam = cameraAt(p.x, p.y, p.angle);
  const youX = x0 + Math.floor(cam.x * kx);
  const youY = y0 + Math.floor(cam.y * ky);
  const dot = (px: number, py: number): void => {
    if (px >= 0 && py >= 0 && px < w && py < h) fb[py * w + px] = MAP_YOU;
  };
  dot(youX, youY);
  if (kx >= 4) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) dot(youX + dx, youY + dy);
  // A pixel or two ahead of the dot, so the heading reads even at two pixels a tile.
  const reach = kx >= 4 ? 3 : 1;
  for (let i = 1; i <= reach; i++) dot(youX + Math.round(cam.dirX * 1.3 * i), youY + Math.round((cam.dirY * 1.3 * i * ky) / kx));
}

/** Codes the tests look for in a painted frame. */
export const WORLD_CODES = Object.freeze({ CEILING, RIB, STONE, SEAM, WATER, GLINT, WHITE, MAP_BACK, MAP_WALL, MAP_FLOOR, MAP_YOU });
