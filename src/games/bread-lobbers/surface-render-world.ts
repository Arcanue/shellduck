/**
 * The picture of the pond: sky, banks, water, reeds, ducks, bread, trails and puffs.
 *
 * Two painters share one camera:
 * - **Pixels** (colour terminals with half blocks): the map is sampled into a pixel buffer at the
 *   layout's scale and goes to the Surface in one half-block blit. Colours are flat on purpose: long
 *   runs of one colour cost a byte a cell on the wire, so a full repaint stays far inside the frame
 *   budget and a turn's frames (a crumb moving, a timer ticking) cost next to nothing.
 * - **Glyphs** (ASCII-only and monochrome terminals): one mark per cell on the terminal's own
 *   background: `#` sand, `%` clay, `=` soaked sand, `~` water, digits for ducks, `o` for bread.
 *
 * Nothing here changes the state, and nothing reads a clock: animation runs on the state's own
 * counters (a puff's age, a phase's frames), plus `timeMs` for what stirs by itself: glints on the
 * pond, clouds and streaks carried by the wind, the dots of the aim. With reduced motion those rest.
 *
 * The buffers are module-level scratch, grown on demand and reused every frame (no per-frame
 * garbage). That is safe although a match and a picker preview share them: rendering is synchronous
 * and every frame writes every pixel it reads. No game state lives here.
 */

import type { Color, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, legibleOn, mix } from '../../engine/contracts/index.js';
import * as paletteModule from './palette.js';
import type { LobArt, LobPalette } from './palette.js';
import { Pix } from '../../engine/util/pixkit.js';
import * as rulesModule from './rules.js';
import { previewArc } from './shot.js';
import { DUCK_LARGE, DUCK_MEDIUM, DUCK_SMALL, paintDuckSprite, type DuckSprite } from './sprites.js';
import type { LobLayout } from './surface-layout.js';
import * as terrainModule from './terrain.js';
import * as typesModule from './types.js';
import type { Blast, Duck, LobGame, Shot } from './types.js';

// Copied once: vitest turns every read of an imported binding into a getter call, which matters in
// these per-pixel loops. Bundled builds are unaffected.
const { ART } = paletteModule;
const { ACORN, AIR, BLAST_FRAMES, BURROW, CLAY, DUCK_H, MAP_H, MAP_W, SAND, SPLASH, TRIPLE, WARP, WET } = rulesModule;
const { surfaceY } = terrainModule;
const { IN_PLAY, OUT_SOAKED, PUFF_OUT, PUFF_PLOP, PUFF_WARP } = typesModule;

/** The camera: screen pixels per map pixel, and the map point at the world rect's top-left corner. */
export interface Camera {
  readonly s: number;
  readonly x: number;
  readonly y: number;
  /** The world rect in half-block pixels. */
  readonly pw: number;
  readonly ph: number;
}

/** What the picture needs besides the state. */
export interface WorldScene {
  readonly timeMs: number;
  readonly reducedMotion: boolean;
  readonly art: LobArt;
  /** Draw the turn's aim (dotted arc, slingshot band). */
  readonly aim: boolean;
  /** Behind a card: the banks without their specks. */
  readonly plain: boolean;
}

/** Dots of the aim preview, and the steps between two of them. */
export const AIM_DOTS = 10;
export const AIM_EVERY = 3;

/** Where the action is, for a cropped view to follow: flying bread, else the last landing, else the turn's duck. */
function focus(st: LobGame): { readonly x: number; readonly y: number } {
  for (const s of st.shots) if (s.live) return { x: s.x / 65536, y: Math.max(0, s.y / 65536) };
  if (st.phase === 'settle' && st.last !== null && st.last.hitX >= 0) return { x: st.last.hitX, y: st.last.hitY };
  const d = st.ducks[st.phase === 'over' && st.winner >= 0 ? st.winner : st.turn] ?? st.ducks[0]!;
  return { x: d.x, y: d.y - 8 };
}

/** The camera for a layout: fixed when the whole map shows, following the action when cropped. */
export function cameraFor(st: LobGame, lay: LobLayout): Camera {
  const s = lay.scale;
  const pw = lay.world.width;
  const ph = lay.world.height * 2;
  if (!lay.crop) return { s, x: -lay.ox / s, y: -lay.oy / s, pw, ph };
  const visW = pw / s;
  const visH = ph / s;
  const f = focus(st);
  const x = visW >= MAP_W ? (MAP_W - visW) / 2 : Math.max(0, Math.min(MAP_W - visW, f.x - visW / 2));
  const y = visH >= MAP_H ? MAP_H - visH : Math.max(0, Math.min(MAP_H - visH, f.y - visH * 0.55));
  return { s, x: Math.round(x), y: Math.round(y), pw, ph };
}

const sx = (cam: Camera, mx: number): number => Math.floor((mx + 0.5 - cam.x) * cam.s);
const sy = (cam: Camera, my: number): number => Math.floor((my + 0.5 - cam.y) * cam.s);

// ─── Scratch ─────────────────────────────────────────────────────────────────────────────────────

const canvas = new Pix(1, 1);
let xMap = new Int16Array(0);
let yMap = new Int16Array(0);

/** Map column and row under the middle of every screen pixel (outside the map: -1 or past the end). */
function mapScreen(cam: Camera): void {
  if (xMap.length < cam.pw) xMap = new Int16Array(cam.pw);
  if (yMap.length < cam.ph) yMap = new Int16Array(cam.ph);
  for (let x = 0; x < cam.pw; x++) xMap[x] = Math.max(-1, Math.min(MAP_W, Math.floor(cam.x + (x + 0.5) / cam.s)));
  for (let y = 0; y < cam.ph; y++) yMap[y] = Math.max(-1, Math.min(MAP_H, Math.floor(cam.y + (y + 0.5) / cam.s)));
}

/** A small stable hash of two integers, for specks and reeds that must not shimmer. */
function speck(x: number, y: number): number {
  let h = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 7, 0x85ebca6b);
  h ^= h >>> 15;
  return Math.imul(h, 0x2c1b3c6d) >>> 0;
}

/** The duck drawn at scale `s`: a little larger than its body on the map, so its beak and eye read. */
function duckSprite(s: number): { readonly duck: DuckSprite; readonly zoom: number } {
  return { duck: s < 0.7 ? DUCK_SMALL : s < 0.9 ? DUCK_MEDIUM : DUCK_LARGE, zoom: s >= 1.8 ? 2 : 1 };
}

// ─── The wind ────────────────────────────────────────────────────────────────────────────────────

/**
 * How far the wind has carried the clouds of a match, in screen pixels. The wind changes from turn to
 * turn, so the way is added up as time passes. Looks only: it hangs on the state, never in it.
 */
const DRIFT = new WeakMap<LobGame, { at: number; x: number }>();

function drifted(st: LobGame, scene: WorldScene): number {
  let d = DRIFT.get(st);
  if (d === undefined) DRIFT.set(st, (d = { at: scene.timeMs, x: 0 }));
  if (!scene.reducedMotion) d.x += (Math.max(0, Math.min(200, scene.timeMs - d.at)) / 1000) * st.wind;
  d.at = scene.timeMs;
  return d.x;
}

// ─── The pixel painter ───────────────────────────────────────────────────────────────────────────

/** The far hills' edge at map column `mx` (rows). */
const hillAt = (mx: number, salt: number): number => 47 + 5 * Math.sin(mx * 0.047 + salt) + 3 * Math.sin(mx * 0.113 + salt * 2);

/** Sky, sun, clouds and far hills: everything behind the banks. */
function paintSky(c: Pix, cam: Camera, st: LobGame, scene: WorldScene): void {
  const { art } = scene;
  const bands = art.sky.length;
  for (let y = 0; y < cam.ph; y++) c.data.fill(art.sky[Math.min(bands - 1, Math.floor((Math.max(0, yMap[y]!) * bands) / 62))]!, y * c.width, y * c.width + cam.pw);
  const sunX = sx(cam, 139);
  const sunY = sy(cam, 11);
  const sunR = Math.max(1.5, 5 * cam.s);
  if (cam.s >= 0.7) c.ellipse(sunX, sunY, sunR + 2.5, sunR + 2.5, art.sunGlow);
  c.ellipse(sunX, sunY, sunR, sunR, art.sun);
  // Three clouds whose places belong to the round, so every round has its own sky; the wind carries them.
  const way = drifted(st, scene);
  const span = cam.pw + 60;
  for (let k = 0; k < 3; k++) {
    const h = speck(st.seed + k * 31, st.round);
    const w = Math.max(3, (9 + ((h >>> 16) % 8)) * cam.s);
    const home = sx(cam, 14 + (h % 118)) + way * (0.5 + k * 0.2);
    const x = Math.round(((((home + 30) % span) + span) % span) - 30);
    const y = sy(cam, 7 + ((h >>> 8) % 14));
    const tall = Math.max(1, 2.4 * cam.s);
    c.ellipse(x - w * 0.35, y - tall * 0.8, w * 0.4, tall * 0.8, art.cloud);
    c.ellipse(x + w * 0.25, y - tall * 1.1, w * 0.45, tall * 1.1, art.cloud);
    c.rect(x - w, y - tall * 0.7, w * 2, Math.max(1, tall * 0.9), art.cloud);
  }
  if (bands > 1) {
    const salt = (st.seed % 97) + st.round * 1.7;
    for (let x = 0; x < cam.pw; x++) {
      const mx = cam.x + x / cam.s;
      const far = sy(cam, hillAt(mx, salt));
      const near = sy(cam, hillAt(mx * 1.6, salt + 2) + 8);
      for (let y = Math.max(0, Math.min(far, near)); y < cam.ph; y++) c.data[y * c.width + x] = y >= near ? art.hillNear : art.hill;
    }
  }
}

/** The wind to be seen: streaks that cross the sky with it, more and faster the harder it blows. */
function paintGusts(c: Pix, cam: Camera, st: LobGame, scene: WorldScene): void {
  if (st.wind === 0 || scene.reducedMotion) return;
  const force = Math.abs(st.wind);
  const span = cam.pw + 20;
  const n = 2 + (force >> 1);
  const t = Math.floor(scene.timeMs / 66) * 0.066;
  for (let k = 0; k < n; k++) {
    const h = speck(k * 17 + 3, st.round * 5 + 1);
    const speed = (6 + force * 2.2) * (0.8 + ((h >>> 5) % 40) / 100);
    const x = ((((h % span) + Math.sign(st.wind) * speed * t) % span) + span) % span;
    const y = sy(cam, 4 + ((h >>> 9) % 38));
    const long = 2 + Math.round(force * 0.5 * Math.max(0.6, cam.s));
    c.rect(Math.round(x) - 10, y, long, 1, scene.art.gust, 0.55);
  }
}

function groundColor(kind: number, mx: number, my: number, top: boolean, art: LobArt, plain: boolean): Color {
  if (kind === SAND) return top ? art.sandTop : !plain && speck(mx, my) % 31 === 0 ? art.sandSpeck : art.sand;
  if (kind === CLAY) return top ? art.clayTop : !plain && speck(mx, my) % 37 === 0 ? art.claySpeck : art.clay;
  return top ? art.wetTop : art.wet;
}

/** Banks and pond, sampled from the map at the camera's scale. */
function paintMap(c: Pix, cam: Camera, st: LobGame, scene: WorldScene): void {
  const { art } = scene;
  const px = c.data;
  const w = c.width;
  const cells = st.cells;
  const waterY = st.waterY;
  // How many map rows a screen pixel spans: a bank's lighter top edge must survive sampling.
  const span = Math.max(1, Math.round(1 / cam.s));
  const glint = scene.reducedMotion ? 0 : Math.floor(scene.timeMs / 700);
  for (let y = 0; y < cam.ph; y++) {
    const my = yMap[y]!;
    if (my < 0) continue;
    const row = y * w;
    for (let x = 0; x < cam.pw; x++) {
      const mx = xMap[x]!;
      const inMap = mx >= 0 && mx < MAP_W && my < MAP_H;
      const kind = inMap ? cells[my * MAP_W + mx]! : AIR;
      if (kind === AIR) {
        if (my < waterY) continue;
        // Open water: a bright surface line with a few slow glints, deeper below.
        if (my - waterY < span) px[row + x] = speck(mx + glint * 5, 3) % 9 === 0 ? art.glint : art.waterTop;
        else px[row + x] = my - waterY < 6 ? art.water : art.waterDeep;
        continue;
      }
      // Ground below the waterline is damp, not water: only open cells down there are pond.
      if (my >= waterY) {
        px[row + x] = kind === CLAY ? art.dampClay : art.dampSand;
        continue;
      }
      let top = false;
      for (let k = 1; k <= span && !top; k++) top = my - k < 0 || cells[(my - k) * MAP_W + mx] === AIR;
      px[row + x] = groundColor(kind, mx, my, top, art, scene.plain);
    }
  }
  // The map's edges: bread that flies past them is gone, so they are marked, faintly.
  for (const edge of [-1, MAP_W]) {
    const x = sx(cam, edge);
    if (x < 0 || x >= cam.pw) continue;
    for (let y = 0; y < cam.ph; y += 3) if (yMap[y]! < waterY) c.set(x, y, art.edge);
  }
}

/** Reeds on sandy tops: a stalk and a brown tip that leans with the wind, standing on whatever the surface is now. */
function paintReeds(c: Pix, cam: Camera, st: LobGame, scene: WorldScene): void {
  const tall = Math.max(2, Math.round(3.4 * cam.s));
  const lean = cam.s < 0.7 ? 0 : st.wind > 3 ? 1 : st.wind < -3 ? -1 : 0;
  for (let mx = 3; mx < MAP_W - 3; mx++) {
    if (speck(mx, st.seed + st.round * 13) % 9 !== 0) continue;
    const top = surfaceY(st.cells, mx);
    if (top >= st.waterY - 1 || st.cells[top * MAP_W + mx] !== SAND) continue;
    const x = sx(cam, mx);
    const y = sy(cam, top) - 1;
    for (let k = 0; k < tall; k++) c.set(x + (k === tall - 1 ? lean : 0), y - k, k === tall - 1 ? scene.art.reedTip : scene.art.reed);
  }
}

/** Where a duck's sprite stands on screen: its middle column and the row just above the ground. */
function duckFeet(cam: Camera, d: Duck): { readonly x: number; readonly y: number } {
  return { x: sx(cam, d.x), y: Math.floor((d.y - cam.y) * cam.s) - 1 };
}

function paintDuck(c: Pix, cam: Camera, st: LobGame, i: number, pal: LobPalette, scene: WorldScene): void {
  const d = st.ducks[i]!;
  const { art, reducedMotion: still } = scene;
  const { duck, zoom } = duckSprite(cam.s);
  const left = d.angle > 90;
  const color = pal.seat[i]!;
  if (d.out === OUT_SOAKED) {
    // Out, but not gone: its head bobs in the pond where it went in.
    const y = sy(cam, st.waterY);
    if (y < 0 || y >= cam.ph) return;
    const ink = { body: mix(color, art.water, 0.45), wing: art.water, eye: art.eye, beak: mix(art.beak, art.water, 0.45) };
    const deep = duck.rows.length - (duck === DUCK_LARGE ? 3 : 2);
    const bob = still ? 0 : (Math.floor(scene.timeMs / 900) + i) & 1;
    paintDuckSprite(c, { cx: duck.cx, rows: duck.rows.slice(0, deep) }, sx(cam, d.x), y - 1 + bob, ink, { left, zoom });
    return;
  }
  if (d.out !== IN_PLAY) return;
  const flashing = d.hurt > 0 && !still && (d.hurt & 2) === 0;
  const body = flashing ? art.white : color;
  const feet = duckFeet(cam, d);
  let x = feet.x;
  let y = feet.y;
  if (!still) {
    const mine = st.turn === i;
    const dir = left ? -1 : 1;
    // It leans back and then into the throw, rocks as it waddles, and a round's winner hops.
    if (mine && st.phase === 'flight') x += st.phaseFrames < 3 ? -dir : st.phaseFrames < 7 ? dir : 0;
    if (mine && st.walk !== 0 && cam.s >= 0.7) y -= d.x & 1;
    if (st.phase === 'over' && st.winner === i) y -= Math.round(Math.abs(Math.sin(Math.min(st.overFrames, 80) * 0.196)) * Math.max(1, 4 * cam.s) * (1 - Math.min(st.overFrames, 80) / 80));
  }
  // A tumble turns the duck upside down every few steps.
  const flip = d.tumble > 0 && !still && ((d.tumble >> 2) & 1) === 1;
  paintDuckSprite(c, duck, x, y, { body, wing: mix(body, art.black, 0.24), eye: art.eye, beak: art.beak }, { left, flip, zoom });
}

function shotColor(kind: number, art: LobArt): Color {
  if (kind === TRIPLE) return art.seed;
  if (kind === ACORN) return art.acorn;
  if (kind === SPLASH) return art.drop;
  if (kind === BURROW) return art.loaf;
  if (kind === WARP) return art.feather;
  return art.crumb;
}

/** Bread in the air: a small piece that turns as it flies, with a dark edge so it reads on the sky. */
function paintShot(c: Pix, cam: Camera, s: Shot, art: LobArt, still: boolean): void {
  const x = sx(cam, s.x / 65536 - 0.5);
  const y = sy(cam, s.y / 65536 - 0.5);
  const color = shotColor(s.kind, art);
  if (cam.s < 0.9) {
    c.set(x, y, color);
    if (s.dig === 0) c.set(x, y - 1, art.eye);
    return;
  }
  if (!still && ((s.age >> 2) & 1) === 1) {
    c.rect(x - 1, y, 3, 1, color);
    c.rect(x, y - 1, 1, 3, color);
  } else c.rect(x - 1, y - 1, 3, 3, color);
  c.rect(x - 1, y + 2, 3, 1, art.eye, 0.5);
}

function paintBlast(c: Pix, cam: Camera, b: Blast, scene: WorldScene): void {
  const { art } = scene;
  const t = b.age / BLAST_FRAMES;
  const x = sx(cam, b.x);
  const y = sy(cam, b.y);
  const r = b.r * cam.s;
  if (b.kind === PUFF_WARP) {
    for (let k = 0; k < 6; k++) {
      if (((k + b.age) & 1) === 0) continue;
      const a = (k * Math.PI) / 3 + b.age * 0.4;
      c.set(x + Math.cos(a) * (2 + r * t), y + Math.sin(a) * (2 + r * t), art.white);
    }
    return;
  }
  if (b.kind === PUFF_OUT) {
    for (let k = 0; k < 5; k++) c.set(x + (k - 2) * 1.5 * Math.max(1, cam.s) + Math.sin(b.age * 0.7 + k) * 1.2, y - r * t * 1.6 - k, art.white);
    return;
  }
  if (b.kind === PUFF_PLOP || b.kind === SPLASH) {
    // Spray: droplets thrown up and out, falling back, over a ring that widens.
    if (cam.s >= 0.7) c.ring(x, y, r * (0.4 + t), r * (0.4 + t) * 0.35, art.spray, 1 - t);
    const n = b.kind === SPLASH ? 14 : 8;
    for (let k = 0; k < n; k++) {
      const spread = ((k + 0.5) / n - 0.5) * 2;
      c.set(x + spread * r * (0.4 + t), y - r * (1.6 * t - 1.7 * t * t) * (1.1 - Math.abs(spread) * 0.5) * 1.4, k % 3 === 0 ? art.drop : art.spray);
    }
    return;
  }
  // A burst of crumbs: a quick pale disc, a ring that runs out from it, then crumbs flying and dropping.
  if (!scene.reducedMotion) {
    const core = Math.max(1, r * [0.35, 0.65, 0.8, 0.55, 0.25][Math.min(4, b.age)]!);
    if (b.age < 5) c.ellipse(x, y, core, core, b.age < 2 ? art.white : art.puff);
    if (b.age >= 2 && cam.s >= 0.7) c.ring(x, y, r * (0.7 + 0.8 * t), r * (0.7 + 0.8 * t), b.age < 6 ? art.puffHot : art.puff, 1.2 - t);
  }
  for (let k = 0; k < 12; k++) {
    const a = (k * Math.PI) / 6 + 0.3;
    const reach = r * (0.5 + 1.1 * t) * (0.7 + (k % 3) * 0.2);
    c.set(x + Math.cos(a) * reach, y + Math.sin(a) * reach * 0.8 + 5 * cam.s * t * t, k % 3 === 0 ? art.sand : k % 2 === 0 ? art.puffHot : art.puff);
  }
}

/** The turn's aim: a dotted arc of the first part of the flight, and the slingshot's band while dragging. */
function paintAim(c: Pix, cam: Camera, st: LobGame, scene: WorldScene): void {
  const { art } = scene;
  const d = st.ducks[st.turn]!;
  const dots = previewArc(st.cells, st.waterY, st.ducks, st.wind, st.turn, d.angle, d.power, d.weapon, AIM_DOTS, AIM_EVERY);
  // Every third dot is pale, and the pale ones run out along the arc.
  const run = scene.reducedMotion ? 0 : Math.floor(scene.timeMs / 140);
  dots.forEach((p, i) => c.set(sx(cam, p & 255), sy(cam, p >> 8), (((i - run) % 3) + 3) % 3 === 0 && !scene.reducedMotion ? art.white : art.eye));
  if (st.pull !== null) {
    const hx = sx(cam, d.x + (st.pull.px - st.pull.ax));
    const hy = sy(cam, d.y - 3 + (st.pull.py - st.pull.ay));
    c.line(sx(cam, d.x), sy(cam, d.y - 3), hx, hy, art.band);
    if (cam.s >= 0.7) c.rect(hx - 1, hy - 1, 3, 3, shotColor(d.weapon, art));
    else c.set(hx, hy, shotColor(d.weapon, art));
  }
}

/**
 * Paints the picture with half-block pixels on a canvas of the whole view, and returns the canvas:
 * what stands over the picture or under it is drawn on the same one.
 */
export function paintWorldPixels(view: Surface, cam: Camera, st: LobGame, pal: LobPalette, scene: WorldScene): Pix {
  const c = canvas.resize(view.width, view.height * 2);
  const { art } = scene;
  mapScreen(cam);
  paintSky(c, cam, st, scene);
  paintGusts(c, cam, st, scene);
  paintMap(c, cam, st, scene);
  paintReeds(c, cam, st, scene);
  // The flight's trail, fading towards where it began.
  for (let i = st.trail.length - 1; i >= 0; i -= 2) {
    const p = st.trail[i]!;
    c.set(sx(cam, p & 255), sy(cam, p >> 8), art.white, 0.35 + (0.65 * (i + 1)) / st.trail.length);
  }
  if (scene.aim && st.phase === 'aim') paintAim(c, cam, st, scene);
  for (let i = 0; i < st.ducks.length; i++) paintDuck(c, cam, st, i, pal, scene);
  for (const s of st.shots) if (s.live) paintShot(c, cam, s, art, scene.reducedMotion);
  for (const b of st.blasts) paintBlast(c, cam, b, scene);
  return c;
}

// ─── The glyph painter ───────────────────────────────────────────────────────────────────────────

/** Colours for the glyph painter (unused in monochrome). */
interface GlyphInk {
  readonly bg: Color;
  readonly sand: Color;
  readonly clay: Color;
  readonly wet: Color;
  readonly water: Color;
  readonly mark: Color;
}

/** Paints the picture with one mark per cell, for terminals without half blocks or without colour. */
export function paintWorldGlyphs(view: Surface, lay: LobLayout, cam: Camera, st: LobGame, pal: LobPalette, scene: WorldScene, mono: boolean, base: Color): void {
  const w = lay.world;
  if (w.width <= 0 || w.height <= 0) return;
  mapScreen(cam);
  const uni = view.caps.glyphTier >= 1;
  const see = (c: Color): Color => legibleOn(c, base, MIN_GLYPH_CONTRAST, [pal.hudText, ART.white, ART.black]);
  const ink: GlyphInk = { bg: base, sand: see(ART.sand), clay: see(ART.clayTop), wet: see(ART.wetTop), water: see(ART.waterTop), mark: see(pal.hudText) };
  const cells = st.cells;
  const kindAt = (px: number, py: number): number => {
    const mx = xMap[px]!;
    const my = yMap[py]!;
    if (mx < 0 || mx >= MAP_W || my < 0) return AIR;
    if (my >= MAP_H) return -1;
    const k = cells[my * MAP_W + mx]!;
    return k === AIR && my >= st.waterY ? -1 : k;
  };
  const style = (fg: Color, bold = false): { fg?: Color; bg?: Color; attrs?: number } => (mono ? (bold ? { attrs: Attr.Bold } : {}) : { fg, bg: ink.bg, ...(bold ? { attrs: Attr.Bold } : {}) });
  for (let y = 0; y < w.height; y++) {
    for (let x = 0; x < w.width; x++) {
      const top = kindAt(x, y * 2);
      const bottom = kindAt(x, y * 2 + 1);
      let glyph = ' ';
      let fg = ink.mark;
      if (bottom === -1 || top === -1) {
        glyph = '~';
        fg = ink.water;
      } else if (bottom !== AIR) {
        const kind = top !== AIR ? top : bottom;
        fg = kind === CLAY ? ink.clay : kind === WET ? ink.wet : ink.sand;
        // A cell whose top half is open is the bank's edge.
        if (top === AIR) glyph = uni ? '▄' : '_';
        else glyph = uni ? '█' : kind === CLAY ? '%' : kind === WET ? '=' : '#';
      } else if (top !== AIR) {
        fg = top === CLAY ? ink.clay : top === WET ? ink.wet : ink.sand;
        glyph = uni ? '▀' : '"';
      }
      view.set(w.x + x, w.y + y, glyph, style(fg));
    }
  }
  const mark = (mx: number, my: number, glyph: string, fg: Color, bold = false): void => {
    const px = sx(cam, mx);
    const py = sy(cam, my);
    if (px < 0 || py < 0 || px >= w.width || py >= w.height * 2) return;
    view.set(w.x + px, w.y + (py >> 1), glyph, style(fg, bold));
  };
  for (let i = st.trail.length - 1; i >= 0; i -= 2) mark(st.trail[i]! & 255, st.trail[i]! >> 8, '.', ink.mark);
  if (scene.aim && st.phase === 'aim') {
    const d = st.ducks[st.turn]!;
    for (const p of previewArc(st.cells, st.waterY, st.ducks, st.wind, st.turn, d.angle, d.power, d.weapon, AIM_DOTS, AIM_EVERY)) mark(p & 255, p >> 8, uni ? '·' : '.', ink.mark, true);
    if (st.pull !== null) mark(d.x + (st.pull.px - st.pull.ax), d.y - 3 + (st.pull.py - st.pull.ay), '+', ink.mark, true);
  }
  for (const b of st.blasts) {
    const r = Math.max(1, b.r * (b.age / BLAST_FRAMES));
    const glyph = b.kind === PUFF_PLOP || b.kind === SPLASH ? "'" : b.kind === PUFF_WARP ? '+' : '*';
    for (let k = 0; k < 6; k++) mark(b.x + Math.cos((k * Math.PI) / 3) * r, b.y + Math.sin((k * Math.PI) / 3) * r * 0.7, glyph, ink.mark, true);
  }
  for (const s of st.shots) if (s.live) mark(s.x / 65536, s.y / 65536, s.dig > 0 ? ':' : 'o', ink.mark, true);
  for (let i = 0; i < st.ducks.length; i++) {
    const d = st.ducks[i]!;
    if (d.out !== IN_PLAY) continue;
    const px = sx(cam, d.x);
    const py = Math.floor((d.y - 1 - cam.y) * cam.s);
    if (px < 0 || py < 0 || px >= w.width || py >= w.height * 2) continue;
    const active = st.turn === i && st.phase !== 'over';
    // A digit is text: it gets a word's contrast, not a mark's.
    const fg = mono ? ink.mark : legibleOn(pal.seat[i]!, base, MIN_TEXT_CONTRAST, [pal.hudText, ART.white, ART.black]);
    view.set(w.x + px, w.y + (py >> 1), String(i + 1), mono ? { attrs: active ? Attr.Bold | Attr.Inverse : Attr.Bold } : { fg, bg: ink.bg, attrs: active ? Attr.Bold | Attr.Inverse : Attr.Bold });
  }
}

/** The view cell just above duck `i`'s head, for its tag (possibly outside the world rect). */
export function tagCell(lay: LobLayout, cam: Camera, d: Duck): { readonly x: number; readonly y: number } {
  const { duck, zoom } = duckSprite(cam.s);
  const feet = duckFeet(cam, d);
  const headY = feet.y - duck.rows.length * zoom;
  return { x: lay.world.x + feet.x, y: lay.world.y + Math.floor((headY - 1) / 2) };
}

/** Rows of map a duck's body covers, for callers placing things beside it. */
export const DUCK_ROWS = DUCK_H;
