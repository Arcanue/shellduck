/**
 * The fight as a picture: the stage, both fighters, shots, sparks and the big words, painted into
 * a pixel canvas at half-block resolution. surface-render.ts puts the canvas on the surface (as
 * colours, or as one-colour glyphs) and draws the HUD rows above it.
 *
 * The camera: at one pixel per world pixel (two from 152 columns) the view shows what fits, centred
 * between the fighters and stopped at the stage's ends, moving in steps of four world pixels so the
 * floor does not repaint on every frame. In a view too narrow for the two fighters at their widest
 * (a picker preview) it pulls the two together instead of cutting one off: close up, everything is
 * at its true distance.
 */

import type { Color } from '../../engine/contracts/index.js';
import { rgb } from '../../engine/contracts/index.js';
import { INTRO_FIGHT_AT, MAX_SEPARATION, Phase, SUB, St, type PoseId } from './data.js';
import { banner, canvas, dot, ellipse, fillRect, shade, stamp, stampFlat, stroke, wordWidth, type Canvas } from './paint.js';
import { FONT_7, Pix, easeOutBack, textWidth } from '../../engine/util/pixkit.js';
import { ON, OFF, ORIGIN_X, SPRITE_H, Variant, drawSeatMark, sprite } from './sprites.js';
import { backdrop, liven } from './stage-art.js';
import { BANNER_FRAMES, Banner, FX_FIELDS, FX_LIFE, FX_MAX, Fx, defOf, stageOf, type Fight } from './state.js';

const c = (hex: number): Color => rgb((hex >> 16) & 255, (hex >> 8) & 255, hex & 255);

/** Room kept at each side of the picture for the back half of a fighter (no pose is wider behind). */
export const MARGIN = 10;
/** World pixels kept above the floor line when the picture has them: the ceiling plus the tallest pose in the air. */
const HEADROOM = 38;
/** How high feet get, and how tall the tallest pose in the air is (world pixels). */
const PEAK = 20;
const TALLEST = 17;
/** How far past a stage end the camera goes, so whatever reaches into the corner is whole (the longest is a parasol thrust). */
export const OVERSCROLL = 8;
/** World pixels of floor below the floor line, at least. */
const GROUND = 2;
/** Rows of picture above the floor line (in world pixels) from which the small words are drawn. */
const SMALL_WORDS_FROM = 28;
/** The camera moves in steps of this many world pixels. */
const CAMERA_STEP = 4;

/** How the world lies in a picture. */
export interface Camera {
  readonly scale: number;
  /** World pixel at the left edge (the floor's seams follow it). */
  readonly left: number;
  /** Picture row of the floor line. */
  readonly floorY: number;
  /** The fighters are drawn closer together than they are, by this factor (1: true distance). */
  readonly pinch: number;
  /** World x that is drawn at the picture's middle when pinched. */
  readonly mid: number;
  /** Jumps are drawn lower than they are, by this factor, in a picture too low for them (1: true height). */
  readonly lift: number;
}

export function cameraFor(f: Fight, width: number, height: number, scale: number): Camera {
  const visible = width / scale;
  const x0 = f.p[0].x / SUB;
  const x1 = f.p[1].x / SUB;
  const mid = (x0 + x1) / 2;
  const stage = stageOf(f).width;
  // The floor line: low in the picture, with the tallest jump still inside it when there is room.
  const floorY = height - Math.max(GROUND * scale, Math.min(8 * scale, Math.floor(height * 0.14), height - HEADROOM * scale));
  const lift = Math.max(0.3, Math.min(1, (floorY / scale - TALLEST) / PEAK));
  if (visible - 2 * MARGIN < MAX_SEPARATION / SUB) {
    // Too narrow for both at their farthest. One more pixel each: whoever lies down here may point outwards.
    const edge = MARGIN + 1;
    const room = visible - 2 * edge;
    const gap = Math.abs(x1 - x0);
    const snapped = Math.round(mid / CAMERA_STEP) * CAMERA_STEP - visible / 2;
    const left = Math.max(Math.ceil(Math.max(x0, x1) + edge - visible), Math.min(Math.floor(Math.min(x0, x1) - edge), Math.round(snapped)));
    return { scale, left, floorY, pinch: gap > room ? Math.max(0.05, room / gap) : 1, mid, lift };
  }
  let left: number;
  if (visible >= stage) left = Math.round((stage - visible) / 2);
  else left = Math.max(-OVERSCROLL, Math.min(stage - visible + OVERSCROLL, Math.round((mid - visible / 2) / CAMERA_STEP) * CAMERA_STEP));
  return { scale, left, floorY, pinch: 1, mid, lift };
}

/** Picture x of a world x. */
export function screenX(cam: Camera, width: number, worldX: number): number {
  if (cam.pinch < 1) return Math.round(width / 2 + (worldX - cam.mid) * cam.pinch * cam.scale);
  return Math.round((worldX - cam.left) * cam.scale);
}

/** Picture row of a world height above the floor. */
export function screenY(cam: Camera, worldY: number): number {
  return cam.floorY - Math.round(worldY * cam.lift * cam.scale);
}

/** Where a fighter's feet are in the picture. */
export function fighterSpot(f: Fight, p: number, cam: Camera, width: number): { readonly x: number; readonly y: number } {
  const me = f.p[p]!;
  return { x: screenX(cam, width, me.x / SUB), y: screenY(cam, me.y / SUB) };
}

/** The pose a fighter is drawn in. */
export function poseOf(f: Fight, p: number): PoseId {
  const me = f.p[p];
  switch (me.st) {
    case St.STAND:
      if (me.walk === 0) {
        // Standing: breathing, each at its own pace, and now and then a blink.
        const t = f.frame + p * 47;
        return t % 211 < 7 ? 'blink' : t % 72 > 40 ? 'breathe' : 'idle';
      }
      return ((f.frame >> 3) & 1) === 0 ? 'walk1' : 'walk2';
    case St.PREJUMP:
    case St.LAND:
      return 'crouch';
    case St.AIR:
      return me.vy > 0 ? 'jump' : 'fall';
    case St.ATTACK: {
      const m = defOf(f, p).moves[me.slot];
      if (m === undefined) return 'idle';
      return me.t <= m.startup ? m.pose[0] : me.t <= m.startup + m.active ? m.pose[1] : m.pose[2];
    }
    case St.HITSTUN:
    case St.PARRIED:
      return 'hit';
    case St.AIRHIT:
      return 'airHit';
    case St.GUARD:
    case St.GUARDSTUN:
      return 'guard';
    case St.GUARDREC:
      return 'idle';
    case St.KNOCKDOWN:
    case St.KO:
      return me.y > 0 ? 'airHit' : 'down';
    case St.GETUP:
      return 'getup';
    case St.THROWN:
      return 'thrown';
    case St.WIN:
      return 'win';
    default:
      return 'idle';
  }
}

/** What the picture shows besides the fight itself. */
export interface SceneLook {
  readonly mono: boolean;
  /** No words (a host menu covers the middle). */
  readonly bare: boolean;
  /** Names for the "… WINS" banner. */
  readonly names: readonly [string, string];
  /** Reduced motion: no jolt, no flash. */
  readonly still?: boolean;
  /** Pixel rows at the top that a HUD covers: the small words start under them. */
  readonly top?: number;
  /** The same for the big line, where words stand under the plates. */
  readonly bigTop?: number;
  /** No small words: something else stands where they go (the tiles of Tactics). */
  readonly quiet?: boolean;
}

const WHITE = c(0xffffff);
const SHADOW = c(0x10121c);
const GOLD = c(0xffd75e);

const BANNER_WORDS: readonly string[] = Object.freeze(['', 'COUNTER!', 'PERFECT!', 'ARMOR!', 'BURST!', 'TECH!']);

/**
 * How far the place goes dark at a knockout, in steps of IMPACT_STEP frames: down and back up, never at
 * once (docs/architecture/ui.md, Motion). Few steps, because each one repaints the whole picture.
 */
export const IMPACT_LEVELS: readonly number[] = Object.freeze([0.2, 0.4, 0.4, 0.4, 0.2]);
const IMPACT_STEP = 4;
const IMPACT_DARK = 0x1d070e;
/** Frames a struck fighter flashes. */
const FLASH_FRAMES = 3;

/** A hit landed in the last few frames. */
function freshHit(f: Fight): boolean {
  for (let i = 0; i < FX_MAX; i++) {
    const kind = f.fx[i * FX_FIELDS]!;
    if ((kind === Fx.HIT || kind === Fx.BIG_HIT) && f.fx[i * FX_FIELDS + 3]! < FLASH_FRAMES) return true;
  }
  return false;
}

let frameCanvas: Canvas | undefined;

/** Paints the fight into a canvas of `width` × `height` pixels and returns it (reused between calls). */
export function paintScene(f: Fight, width: number, height: number, scale: number, look: SceneLook): { readonly art: Canvas; readonly cam: Camera } {
  const cam = cameraFor(f, width, height, scale);
  const back = backdrop({ stage: f.stage, width, height, scale, left: cam.left, floorY: cam.floorY, mono: look.mono });
  if (frameCanvas === undefined || frameCanvas.width !== width || frameCanvas.height !== height) frameCanvas = canvas(width, height);
  const art = frameCanvas;
  const s = scale;
  const mono = look.mono;
  const lively = look.still !== true && !mono;
  art.data.set(back.data);
  liven(art, { stage: f.stage, width, height, scale, left: cam.left, floorY: cam.floorY, mono }, lively ? f.frame >> 4 : 0);
  // The blow that ends a round: the light goes down on everything but the two of them.
  const impact = lively && f.phase === Phase.KO && f.timeUp === 0 ? (IMPACT_LEVELS[Math.floor(f.phaseT / IMPACT_STEP)] ?? 0) : 0;
  if (impact > 0) shade(art, IMPACT_DARK, impact);
  const ink = mono ? ON : WHITE;
  const mirror = f.who[0] === f.who[1];

  // Shadows first, then the fighter who is not attacking, then the one who is.
  const order = f.p[0].st === St.ATTACK && f.p[1].st !== St.ATTACK ? [1, 0] : [0, 1];
  for (const p of order) {
    const me = f.p[p]!;
    const x = screenX(cam, width, me.x / SUB);
    if (!mono && me.y > 0) fillRect(art, x - 3 * s, cam.floorY, 6 * s, s, c(0x2a1c14));
  }
  for (const p of order) {
    const me = f.p[p]!;
    const { x, y } = fighterSpot(f, p, cam, width);
    const variant = mono ? (p === 0 ? Variant.SOLID : Variant.OUTLINE) : mirror && p === 1 ? Variant.ALT : Variant.COLOR;
    const img = sprite(f.who[p]!, poseOf(f, p), s, variant);
    const flip = me.face < 0;
    // While a hit holds both of them still, the one who took it rattles, and flashes at the first contact.
    const struck = lively && (me.st === St.HITSTUN || me.st === St.AIRHIT || me.st === St.KO || (me.st === St.KNOCKDOWN && me.y > 0));
    const jolt = struck && f.hitstop > 0 ? ((f.hitstop >> 1) & 1 ? s : -s) : 0;
    const dx = (flip ? x - (img.width - ORIGIN_X * s) : x - ORIGIN_X * s) + jolt;
    stamp(art, img, dx, y - SPRITE_H * s, flip);
    if (struck && f.hitstop > 0 && freshHit(f)) stampFlat(art, img, dx, y - SPRITE_H * s, flip, WHITE);
    // Without colour (or in a mirror match) a mark over the head says who is who.
    if (mono) drawSeatMark(art, x, Math.max(0, y - (defOf(f, p).height + 7) * s), p, ink);
  }

  // Shots: a crumb, or whatever the move throws, in its owner's colour.
  for (let p = 0; p < 2; p++) {
    const shot = f.shot[p]!;
    if (shot.live === 0) continue;
    const def = defOf(f, p).moves[shot.slot]?.shot;
    const hw = (def?.size[0] ?? 1) * s;
    const hh = (def?.size[1] ?? 1) * s;
    const x = screenX(cam, width, shot.x / SUB);
    const y = screenY(cam, shot.y / SUB);
    ellipse(art, x, y, Math.max(s, hw), Math.max(s, hh), mono ? ON : c(0xf0d9a0));
    if (!mono) dot(art, x - Math.sign(shot.vx) * (hw + 1), y, c(0xb89a62));
  }

  // Sparks, dust and feathers.
  for (let i = 0; i < FX_MAX; i++) {
    const o = i * FX_FIELDS;
    const kind = f.fx[o]!;
    if (kind === 0) continue;
    const age = f.fx[o + 3]!;
    const x = screenX(cam, width, f.fx[o + 1]!);
    const y = screenY(cam, f.fx[o + 2]!);
    paintFx(art, kind, x, y, age, f.fx[o + 4]!, s, mono);
  }

  if (!look.bare) paintWords(art, f, cam, width, look);
  return { art, cam };
}

function paintFx(art: Canvas, kind: number, x: number, y: number, age: number, dir: number, s: number, mono: boolean): void {
  const life = FX_LIFE[kind] ?? 10;
  const k = Math.min(1, age / Math.max(1, life));
  const pick = (color: number): Color => (mono ? ON : c(color));
  switch (kind) {
    case Fx.HIT:
    case Fx.BIG_HIT: {
      // Four rays flying apart.
      const r = (kind === Fx.BIG_HIT ? 3 : 2) * s + Math.round(k * 4 * s);
      const len = Math.max(1, Math.round((1 - k) * 3 * s));
      const color = pick(kind === Fx.BIG_HIT ? 0xffe066 : 0xfff2b0);
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [-1, -1],
        [1, -1],
        [-1, 1],
      ] as const) {
        if (kind === Fx.HIT && dx !== 0 && dy !== 0) continue;
        stroke(art, x + dx * r, y + dy * r, x + dx * (r + len), y + dy * (r + len), 0.5 * s, color);
      }
      break;
    }
    case Fx.GUARD:
    case Fx.ARMOR: {
      // A short wall where the hit stopped.
      const color = pick(kind === Fx.ARMOR ? 0xffa94d : 0x9fd8ff);
      fillRect(art, x + dir * s, y - 3 * s, s, 6 * s, color);
      fillRect(art, x + dir * 3 * s, y - 2 * s, s, 4 * s, color);
      break;
    }
    case Fx.PERFECT:
    case Fx.BURST: {
      // A ring growing outwards.
      const r = (kind === Fx.BURST ? 4 : 2) * s + k * (kind === Fx.BURST ? 14 : 6) * s;
      const color = pick(kind === Fx.BURST ? 0xffffff : 0x7ff0e0);
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        fillRect(art, Math.round(x + Math.cos(ang) * r), Math.round(y + Math.sin(ang) * r * 0.8), s, s, color);
      }
      break;
    }
    case Fx.DUST: {
      const color = pick(0xb7a58c);
      const spread = Math.round(k * 4 * s);
      fillRect(art, x - spread - s, y - s, s, s, color);
      fillRect(art, x + spread, y - s - Math.round(k * s), s, s, color);
      break;
    }
    case Fx.FEATHERS: {
      const color = pick(0xfdf6e3);
      for (let j = 0; j < 4; j++) {
        const fx = x + Math.round((j - 1.5) * (2 + k * 5) * s);
        const fy = y - Math.round((3 - j) * 2 * s) + Math.round(k * k * 8 * s);
        fillRect(art, fx, fy, s, s, color);
      }
      break;
    }
    case Fx.SPLASH: {
      const color = pick(0x8fc7ee);
      for (let j = -1; j <= 1; j++) fillRect(art, x + j * 2 * s, y - Math.round(Math.sin(k * Math.PI) * (4 - Math.abs(j)) * s), s, s, color);
      break;
    }
    default:
      break;
  }
}

/** The words over the fight: the round, FIGHT!, KO, who won, and what just happened. */
/** The words over a fight: one big line, and small ones on the side of whoever they are about. */
export interface SceneWords {
  /** '' when there is none. `call`: a round call (plain), not an ending (gold). */
  readonly big: string;
  readonly call: boolean;
  /** `line` 0: what just happened; 1: the combo counter under it. `warm`: a counter hit. */
  readonly side: readonly { readonly text: string; readonly seat: number; readonly line: number; readonly warm: boolean }[];
}

export function wordsOf(f: Fight, names: readonly [string, string]): SceneWords {
  let big = '';
  if (f.phase === Phase.INTRO) big = f.phaseT < INTRO_FIGHT_AT ? (f.p[0].wins === 1 && f.p[1].wins === 1 ? 'FINAL ROUND' : `ROUND ${f.round}`) : 'FIGHT!';
  else if (f.phase === Phase.KO) big = f.roundWinner === 2 ? (f.timeUp === 1 ? 'TIME UP - DRAW' : 'DOUBLE KO') : f.timeUp === 1 ? 'TIME UP' : 'KO!';
  else if (f.phase === Phase.MATCH_END) big = f.winner === 2 ? 'DRAW' : `${names[f.winner === 1 ? 1 : 0]} WINS`;
  const side: { text: string; seat: number; line: number; warm: boolean }[] = [];
  // What just happened, on the side of whoever did it; it blinks away at the end.
  if (f.banner !== Banner.NONE && (f.bannerT < BANNER_FRAMES - 12 || (f.bannerT & 2) === 0)) {
    side.push({ text: BANNER_WORDS[f.banner] ?? '', seat: f.bannerP === 0 ? 0 : 1, line: 0, warm: f.banner === Banner.COUNTER });
  }
  // Combo counters: hits taken in a row, shown on the hitter's side.
  for (let p = 0; p < 2; p++) {
    const hits = f.p[1 - p]!.combo;
    if (hits >= 2) side.push({ text: `${hits} HITS`, seat: p, line: 1, warm: false });
  }
  return { big, call: f.phase === Phase.INTRO && f.phaseT < INTRO_FIGHT_AT, side };
}

/** The scale the big line gets in the 7-pixel face, 0 when it does not fit (the small face takes over). */
function fitBig(text: string, s: number, width: number): number {
  for (let k = s >= 2 ? s + 1 : 2; k >= 1; k--) if (textWidth(text, FONT_7, k) + 6 <= width) return k;
  return 0;
}

let sheet: Pix | undefined;
/** The same pixels as `art`, as a canvas that can write letters. */
export function lettersOn(art: Canvas): Pix {
  sheet ??= new Pix(1, 1);
  sheet.width = sheet.stride = art.width;
  sheet.height = art.height;
  sheet.data = art.data;
  return sheet;
}

function paintWords(art: Canvas, f: Fight, cam: Camera, width: number, look: SceneLook): void {
  const s = cam.scale;
  const mono = look.mono;
  const main = mono ? ON : WHITE;
  const dark = mono ? OFF : SHADOW;
  const words = wordsOf(f, look.names);
  // The big line, as large as fits. `taken`: its box (left, top, right, bottom), which stays clear.
  let taken: readonly [number, number, number, number] | undefined;
  if (words.big !== '' && !mono && fitBig(words.big, s, width) > 0) {
    const scale = fitBig(words.big, s, width);
    // The line drops in and settles.
    const drop = look.still === true ? 1 : easeOutBack((f.phase === Phase.INTRO && f.phaseT >= INTRO_FIGHT_AT ? f.phaseT - INTRO_FIGHT_AT : f.phaseT) / 14);
    const h = FONT_7.height * scale;
    const y = Math.max(1 + (look.bigTop ?? 0), Math.round(cam.floorY * 0.36 - h / 2)) - Math.round((1 - drop) * 10 * s);
    const w = textWidth(words.big, FONT_7, scale);
    taken = [Math.round(width / 2 - w / 2) - 2, y - 1, Math.round(width / 2 + w / 2) + 2, y + h + scale];
    lettersOn(art).letters(words.big, width / 2, y, { scale, color: words.call ? WHITE : GOLD, low: words.call ? c(0xc9d4ee) : c(0xf2a33a), shadow: SHADOW, align: 'center' });
  } else if (words.big !== '') {
    let scale = 2 * s;
    while (scale > 1 && wordWidth(words.big, scale) > width - 4) scale--;
    const y = Math.max(1, Math.floor(Math.round(cam.floorY * 0.3) - (5 * scale) / 2));
    const w = wordWidth(words.big, scale);
    taken = [Math.round(width / 2 - w / 2) - 2, y - 1, Math.round(width / 2 + w / 2) + 2, y + 5 * scale + 1];
    // In one colour the backdrop's lines would run through the letters: the word gets a clear plate.
    if (mono) fillRect(art, taken[0], taken[1] - 1, taken[2] - taken[0] + 1, taken[3] - taken[1] + 3, OFF);
    banner(art, words.big, width / 2, y, scale, words.call ? main : mono ? ON : GOLD, dark);
  }
  // In a picture with no sky above the fighters (a small preview) the small words would cover them.
  if (look.quiet === true || cam.floorY < SMALL_WORDS_FROM * s) return;
  for (const word of words.side) {
    const w = wordWidth(word.text, s);
    const x = word.seat === 0 ? 3 * s : width - 3 * s - w;
    const y = Math.max(look.top ?? 0, Math.round(cam.floorY * 0.12)) + word.line * 7 * s;
    // A small word that would run into the big line waits: the round call is the one to read.
    if (taken !== undefined && x < taken[2] && x + w > taken[0] && y < taken[3] && y + 5 * s + 1 > taken[1]) continue;
    const color = mono ? ON : word.line === 1 ? WHITE : word.warm ? c(0xff8a5c) : c(0x7ff0e0);
    if (mono) fillRect(art, x - 2, y - 1, w + 4, 5 * s + 3, OFF);
    banner(art, word.text, x + w / 2, y, s, color, dark);
  }
}
