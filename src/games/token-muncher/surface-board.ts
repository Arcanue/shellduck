/**
 * The maze, drawn as the original drew it (render.ts `buildFrame`), into a Canvas the size of the
 * maze plus its status row.
 *
 * Two scales from the original and two new ones:
 * - scale 3: a tile is 4 columns × 2 rows. Chunky neon tubes lit from above, pixel-art sprites from
 *   quadrant blocks (bugs with big eyes that look where they walk and wiggling feet, the four-armed
 *   spark), square tokens.
 * - scale 2 (new): the same pixel art in 3 columns × 2 rows, so it fits beside the hub's sessions
 *   sidebar. The tube keeps its thickness (half a cell, a whole cell, half a cell across), the bug
 *   keeps both big eyes (one cell each, the body between them and the feet under them), the star
 *   and the Debugger blob are one pixel narrower.
 * - scale 1: a tile is 2 columns × 1 row. Thin rounded neon lines, `••` bug faces, the `✻` spark.
 * - scale 0 (new): a tile is one cell, for picker previews and small hub views. Scale 1's look,
 *   one glyph per tile.
 *
 * Everything the original does is here: the diagonal wall gradient and the glow it spills onto the
 * floor, the token shimmer, the Debugger pulse and its cold colour grade (flickering back as it runs
 * out), the warm light pool around the spark and the bugs' own glows, the spark's fading trail, the
 * rainbow sweep on a cleared level, the death freeze and burst, score pop-ups, READY!, the bonus
 * chip and the status row. All animation runs on the rules' own clock (`State.time`), so a paused
 * game stands still and a replay draws the same frames.
 *
 * Fallbacks: ASCII terminals get line art from `- | + =` and ASCII sprites; 16-colour terminals lose
 * the soft glows (Canvas `flat`); monochrome terminals tell the bugs apart by letter.
 */

import type { Color } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, mix } from '../../engine/contracts/index.js';
import { BONUSES, BUGS, CLEAR_MS, DYING_MS, VEC, type Bug, type Dir, type Maze, type State } from './logic.js';
import type { TmGame } from './module-state.js';
import type { TmScale } from './surface-layout.js';
import {
  BG,
  BLACK,
  BURST,
  BURST_ASCII,
  BURST_ASCII_3,
  BURST_3,
  CHIP_INK,
  QUAD,
  DEATH_FRAMES,
  DEATH_FRAMES_ASCII,
  DEATH_RED,
  DEATH_WASH,
  DEBUGGER_A,
  DEBUGGER_B,
  DEBUGGER_INK,
  DOOR,
  EYES_BG,
  FRIGHT,
  FRIGHT_END,
  FRIGHT_END_FACE,
  FRIGHT_FACE,
  FRIGHT_WALL,
  INVERSE,
  LIFE,
  PARTY,
  POPUP_INK,
  PUPIL,
  READY,
  SPARK,
  SPARK_ASCII,
  SPARK_ASCII_3,
  SPARK_FRAMES,
  SPARK_HOT,
  SPARK_SPRITES,
  SPARK_SPRITES_3,
  SPARK_WARM,
  TOKEN,
  UI,
  WHITE,
  col,
  drawSprite,
  type Canvas,
  type Ink,
} from './surface-art.js';

/** How to draw the maze this frame. */
export interface BoardOpts {
  readonly scale: TmScale;
  readonly ink: Ink;
  readonly reducedMotion: boolean;
  /** Lives and collected bonuses on the status row (no panel shows them). */
  readonly compact: boolean;
  /** Draw READY! (off while the host's menu covers the frame). */
  readonly prompts: boolean;
  /**
   * Ink for the status row, which sits on the theme's colour under the maze: `fg` if it reads on
   * `bg` at contrast `min`, else a stronger theme colour.
   */
  readonly legible: (fg: Color, bg: Color, min: number) => Color;
}

/** Letters that tell the bugs apart without colour: Segfault, Race Condition, Off-by-One, Heisenbug. */
export const BUG_LETTERS = ['S', 'R', '1', 'H'] as const;
/** ASCII stand-ins for the bonus glyphs. */
const BONUS_ASCII = '$';

// ─── Walls ───────────────────────────────────────────────────────────────────────────────────────

// Bit mask: up 1, right 2, down 4, left 8. Rounded corners for a soft, modern look.
const WALL_GLYPH = [' ', '│', '─', '╰', '│', '│', '╭', '├', '─', '╯', '─', '┴', '╮', '┤', '┬', '┼'];
const WALL_ASCII = [' ', '|', '-', '+', '|', '|', '+', '+', '-', '+', '-', '+', '+', '+', '+', '+'];

const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

/** Per maze: each wall tile's link mask (-1 = not a wall), whether it is inside a thick block, and
 * for each floor tile the first wall next to it (whose colour it glows in), or -1. */
interface WallInfo {
  readonly mask: Int8Array;
  readonly inner: Uint8Array;
  readonly near: Int32Array;
}

/** Layouts never change, so this is computed once per maze (walls and the door only). */
const WALLS = new Map<number, WallInfo>();

/**
 * Walls are drawn as outlines: two neighbouring wall tiles are linked only when the edge between
 * them borders open floor, so thick wall blocks become hollow rounded boxes instead of grids.
 */
export function wallInfo(m: Maze): WallInfo {
  const hit = WALLS.get(m.index);
  if (hit !== undefined) return hit;
  const at = (x: number, y: number): string | undefined => m.tiles[y]?.[x];
  const wallish = (x: number, y: number): boolean => {
    const c = at(x, y);
    return c === '#' || c === '-';
  };
  const open = (x: number, y: number): boolean => {
    const c = at(x, y);
    return c !== undefined && c !== '#' && c !== '-';
  };
  const h = (x: number, y: number): boolean => wallish(x, y) && wallish(x + 1, y) && (open(x, y - 1) || open(x + 1, y - 1) || open(x, y + 1) || open(x + 1, y + 1));
  const v = (x: number, y: number): boolean => wallish(x, y) && wallish(x, y + 1) && (open(x - 1, y) || open(x - 1, y + 1) || open(x + 1, y) || open(x + 1, y + 1));
  const mask = new Int8Array(m.w * m.h);
  const inner = new Uint8Array(m.w * m.h);
  const near = new Int32Array(m.w * m.h).fill(-1);
  for (let y = 0; y < m.h; y++) {
    for (let x = 0; x < m.w; x++) {
      const c = at(x, y)!;
      const i = y * m.w + x;
      if (c !== '#' && c !== '-') mask[i] = -1;
      else if (c === '-') mask[i] = 2 | 8;
      else mask[i] = (v(x, y - 1) ? 1 : 0) | (h(x, y) ? 2 : 0) | (v(x, y) ? 4 : 0) | (h(x - 1, y) ? 8 : 0);
      if (c === '#') {
        let solid = true;
        for (let dy = -1; dy <= 1 && solid; dy++) for (let dx = -1; dx <= 1 && solid; dx++) if (open(x + dx, y + dy)) solid = false;
        inner[i] = solid ? 1 : 0;
      }
    }
  }
  for (let y = 0; y < m.h; y++) {
    for (let x = 0; x < m.w; x++) {
      if (mask[y * m.w + x]! >= 0) continue;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= m.w || ny >= m.h) continue;
        if (mask[ny * m.w + nx]! >= 0 && at(nx, ny) !== '-') {
          near[y * m.w + x] = ny * m.w + nx;
          break;
        }
      }
    }
  }
  const info = { mask, inner, near };
  WALLS.set(m.index, info);
  return info;
}

// ─── Geometry ────────────────────────────────────────────────────────────────────────────────────

/** Columns and rows of one tile. */
function cells(S: TmScale): { tw: number; th: number } {
  return S === 3 ? { tw: 4, th: 2 } : S === 2 ? { tw: 3, th: 2 } : S === 1 ? { tw: 2, th: 1 } : { tw: 1, th: 1 };
}

/** Screen position of an actor's top-left cell, sliding smoothly between tiles. */
function actorPos(S: TmScale, x: number, y: number, dir: Dir, acc: number, moving: boolean): { col: number; row: number } {
  const [dx, dy] = VEC[dir];
  const { tw, th } = cells(S);
  if (!moving) return { col: x * tw, row: y * th };
  const k = Math.max(0, Math.min(0.999, acc));
  return { col: x * tw + dx * Math.floor(k * tw), row: y * th + dy * Math.floor(k * th) };
}

/** Screen position of a bug's top-left cell (pen bugs bob up and down). */
function bugPos(s: State, b: Bug, S: TmScale): { col: number; row: number } {
  const moving = s.phase === 'play' && s.freezeT <= 0;
  if (b.state === 'house') {
    const bob = Math.floor(s.time / 300 + b.id) % 2;
    if (S >= 2) return { col: b.x * (S === 3 ? 4 : 3), row: b.y * 2 - bob };
    if (S === 1) return { col: b.x * 2 + bob - (b.x > s.maze.door.x ? 1 : 0), row: b.y };
    return { col: b.x, row: b.y };
  }
  return actorPos(S, b.x, b.y, b.dir, b.acc, moving);
}

// ─── The frame ───────────────────────────────────────────────────────────────────────────────────

/** Draws the maze, its actors and its status row into `cv` (sized maze cells + 1 row). */
export function drawBoard(cv: Canvas, st: TmGame, o: BoardOpts): void {
  const s = st.core;
  const m = s.maze;
  const S = o.scale;
  const { ascii, mono } = o.ink;
  const { tw, th } = cells(S);
  const mazeRows = m.h * th;
  const t = s.time;
  const calm = o.reducedMotion;
  const over = s.phase === 'over';
  const [wa, wb] = [col(m.def.wall[0]), col(m.def.wall[1])];

  // Walls, with a diagonal gradient and a soft glow; a rainbow sweep on level clear, and a cold
  // blue colour grade while the Debugger runs (flickering back as it runs out).
  const party = s.phase === 'clear' && s.phaseT < CLEAR_MS - 400;
  const flash = party && !calm && Math.floor(s.phaseT / 200) % 2 === 0;
  const sweep = calm ? 0 : Math.floor(s.phaseT / 50);
  const fright = s.frightT > 0 && !over;
  const thaw = fright && !calm && s.frightT < 2000 && Math.floor(t / 180) % 2 === 0;
  const grade = fright ? (thaw ? 0.15 : 0.5) : 0;
  const wallAt = (x: number, y: number): Color => mix(wa, wb, Math.round(((x / m.w) * 0.65 + (y / m.h) * 0.35) * 12) / 12);
  const { mask, inner, near } = wallInfo(m);
  for (let y = 0; y < m.h; y++) {
    for (let x = 0; x < m.w; x++) {
      const i = y * m.w + x;
      const k = mask[i]!;
      const c = m.tiles[y]![x]!;
      const X = x * tw;
      const Y = y * th;
      if (k >= 0) {
        const door = c === '-';
        let fg = door ? DOOR : wallAt(x, y);
        if (grade) fg = mix(fg, FRIGHT_WALL, grade);
        if (party) fg = door ? (flash ? WHITE : DOOR) : mix(fg, PARTY[(((x + y - sweep) % 8) + 8) % 8]!, flash ? 0.85 : 0.6);
        if (over) fg = mix(fg, BG, 0.45);
        const glow = cv.flat ? BG : inner[i] ? mix(BG, fg, 0.07) : mix(BG, fg, k ? 0.13 : 0.07);
        if (S === 0) {
          cv.put(X, Y, door ? (ascii ? '=' : '━') : (ascii ? WALL_ASCII : WALL_GLYPH)[k]!, fg, true, glow);
        } else if (S === 1) {
          const right = (k & 2) !== 0;
          cv.put(X, Y, door ? (ascii ? '=' : '━') : (ascii ? WALL_ASCII : WALL_GLYPH)[k]!, fg, true, glow);
          const glyph = door ? (right ? (ascii ? '=' : '━') : ' ') : right ? (ascii ? '-' : '─') : ' ';
          cv.put(X + 1, Y, glyph, fg, true, right || cv.flat ? glow : mix(BG, fg, inner[i] ? 0.07 : 0.04));
        } else if (door) {
          for (let j = 0; j < tw; j++) {
            cv.put(X + j, Y, ascii ? '=' : '▄', fg, true, BG);
            cv.put(X + j, Y + 1, ' ', fg, false, cv.flat ? BG : mix(BG, fg, 0.06));
          }
        } else if (ascii) {
          drawTubeAscii(cv, X, Y, k, fg, glow, tw);
        } else if (S === 2) {
          drawTube3(cv, X, Y, k, fg, glow);
        } else {
          // A chunky neon tube through the tile centre (2×2 "pixels"), branches to linked neighbours.
          const u = k & 1;
          const r = k & 2;
          const d = k & 4;
          const l = k & 8;
          // Lit from above: the upper half of the tube is brighter than the lower half (a 3D rod).
          const hi = mix(fg, WHITE, 0.22);
          const lo = mix(fg, BLACK, 0.08);
          cv.put(X, Y, l ? '▄' : ' ', hi, false, glow);
          cv.put(X, Y + 1, l ? '▀' : ' ', lo, false, glow);
          cv.put(X + 3, Y, r ? '▄' : ' ', hi, false, glow);
          cv.put(X + 3, Y + 1, r ? '▀' : ' ', lo, false, glow);
          if (k) {
            cv.put(X + 1, Y, u ? '█' : '▄', hi, false, glow);
            cv.put(X + 2, Y, u ? '█' : '▄', mix(hi, BLACK, 0.12), false, glow);
            cv.put(X + 1, Y + 1, d ? '█' : '▀', lo, false, glow);
            cv.put(X + 2, Y + 1, d ? '█' : '▀', mix(lo, BLACK, 0.12), false, glow);
          } else {
            for (let j = 1; j <= 2; j++) {
              cv.put(X + j, Y, ' ', fg, false, glow);
              cv.put(X + j, Y + 1, ' ', fg, false, glow);
            }
          }
        }
        continue;
      }
      // Floor: walls spill a faint neon glow onto the tiles next to them.
      const n = near[i]!;
      if (n >= 0) {
        let spill = wallAt(n % m.w, Math.floor(n / m.w));
        if (grade) spill = mix(spill, FRIGHT_WALL, grade);
        for (let a = 0; a < tw; a++) for (let b = 0; b < th; b++) cv.tint(X + a, Y + b, spill, over ? 0.03 : 0.07);
      }
      if (c === '.') {
        // Tokens shimmer as a slow diagonal wave of light rolls across the maze.
        const wave = calm ? 99 : (((x * 2 + y * 3 - Math.floor(t / 28)) % 110) + 110) % 110;
        const tc = over ? mix(TOKEN, BG, 0.5) : wave < 4 ? mix(TOKEN, WHITE, 0.75 - wave * 0.17) : TOKEN;
        if (S === 0) cv.put(X, Y, ascii ? '.' : '·', tc);
        else if (S === 1) cv.put(X, Y, ascii ? '.' : '•', tc);
        else if (ascii) cv.put(X + 1, Y, '.', tc);
        else if (S === 2) cv.put(X + 1, Y, '▄', tc);
        else {
          cv.put(X + 1, Y, '▗', tc);
          cv.put(X + 2, Y, '▖', mix(tc, BLACK, 0.2));
        }
      } else if (c === 'o') drawDebugger(cv, s, X, Y, S, o);
      else if (c === 'n') for (let a = 0; a < tw; a++) for (let b = 0; b < th; b++) cv.tint(X + a, Y + b, DOOR, 0.05);
    }
  }

  drawBonus(cv, s, S, o);

  // Lighting: the spark is a warm light source, every bug glows in its own colour.
  const showBugs = !over && !(s.phase === 'dying' && s.phaseT > 600) && !(s.phase === 'clear' && s.phaseT > 500);
  const rx = S === 3 ? 12 : S === 2 ? 9 : S === 1 ? 6 : 3.5;
  const ry = S >= 2 ? 5.5 : S === 1 ? 3.2 : 2.2;
  if (showBugs)
    for (const b of s.bugs) {
      if (b.state === 'eyes' || b.state === 'entering') continue;
      const q = bugPos(s, b, S);
      const c = b.frightened && s.frightT > 0 ? FRIGHT : col(BUGS[b.id]!.color);
      cv.light(q.col + tw / 2 - 0.5, q.row + (th - 1) / 2, c, rx * 0.65, ry * 0.7, 0.1, mazeRows);
    }
  if (!over) {
    const p = s.player;
    const moving = p.moving && s.phase === 'play' && s.freezeT <= 0;
    const q = s.phase === 'dying' ? { col: p.x * tw, row: p.y * th } : actorPos(S, p.x, p.y, p.dir, p.acc, moving);
    const dying = s.phase === 'dying';
    const amt = dying ? Math.max(0, 0.3 * (1 - s.phaseT / DYING_MS)) : fright ? 0.2 : 0.14;
    const c = dying ? DEATH_RED : fright ? mix(SPARK, DEBUGGER_B, 0.45) : SPARK;
    cv.light(q.col + tw / 2 - 0.5, q.row + (th - 1) / 2, c, rx * (dying ? 1.3 : 1), ry * (dying ? 1.3 : 1), amt, mazeRows);
  }

  if (showBugs) for (const b of s.bugs) drawBug(cv, s, b, S, o);
  if (!over) drawPlayer(cv, st, S, o);

  if (s.phase === 'ready' && o.prompts) {
    const label = ' READY! ';
    const f = m.feature;
    const c0 = f.x * tw + Math.floor(tw / 2) - Math.floor(label.length / 2);
    const lit = calm ? label.length : Math.floor(s.phaseT / 90);
    const row = f.y * th + (th === 2 ? 1 : 0);
    [...label].forEach((ch, i) => {
      const on = i <= lit;
      cv.put(c0 + i, row, on ? ch : ' ', on ? mix(READY, WHITE, !calm && i === lit % 12 ? 0.6 : 0) : BG, true, on ? (cv.flat ? BG : mix(BG, READY, 0.18)) : undefined);
    });
  }

  // Score pop-ups float up and fade.
  for (const p of s.popups) {
    const age = t - p.born;
    const label = ` ${p.text} `;
    const c0 = p.x * tw + Math.floor(tw / 2) - Math.floor(label.length / 2);
    const rise = Math.min(th, Math.floor(age / 350));
    const row = Math.max(0, p.y * th - rise);
    const fade = p.t < 300 ? 0.5 : 0;
    const pc = col(p.color);
    cv.text(Math.max(0, Math.min(cv.w - label.length, c0)), row, label, mix(POPUP_INK, BG, fade), true, mix(pc, BG, fade));
    if (mono) for (let i = 0; i < label.length; i++) markInverse(cv, Math.max(0, Math.min(cv.w - label.length, c0)) + i, row);
  }

  drawStatus(cv, s, mazeRows, o);

  // Screen-wide flashes: the Debugger kicking in, a squash, a death. Each fades in two steps rather
  // than every frame: a wash repaints the whole board (about 58 KB at scale 3), so a smooth fade was
  // seven such frames in a row.
  if (!calm) {
    const sinceFright = s.frightTotal - s.frightT;
    if (s.frightT > 0 && sinceFright < 220) cv.wash(mazeRows, DEBUGGER_A, sinceFright < 110 ? 0.16 : 0.08);
    if (s.freezeT > 300) cv.wash(mazeRows, WHITE, 0.06);
    if (s.phase === 'dying' && s.phaseT < 500) cv.wash(mazeRows, DEATH_WASH, s.phaseT < 250 ? 0.12 : 0.06);
  }
}

function markInverse(cv: Canvas, c: number, row: number): void {
  if (cv.inside(c, row)) cv.at[row * cv.w + c] = cv.at[row * cv.w + c]! | INVERSE;
}

/** ASCII walls at scales 2 and 3: '=' runs along the top row of a tile, '|' columns down it. */
function drawTubeAscii(cv: Canvas, X: number, Y: number, k: number, fg: Color, glow: Color, tw: number): void {
  const u = (k & 1) !== 0;
  const r = (k & 2) !== 0;
  const d = (k & 4) !== 0;
  const l = (k & 8) !== 0;
  const vert = u || d;
  const horiz = l || r;
  const mid = k === 0 ? ' ' : vert && horiz ? '+' : vert ? '|' : '=';
  if (tw === 3) {
    cv.put(X, Y, l ? '=' : ' ', fg, true, glow);
    cv.put(X + 1, Y, mid, fg, true, glow);
    cv.put(X + 2, Y, r ? '=' : ' ', fg, true, glow);
    cv.put(X, Y + 1, ' ', fg, false, glow);
    cv.put(X + 1, Y + 1, d ? '|' : ' ', fg, true, glow);
    cv.put(X + 2, Y + 1, ' ', fg, false, glow);
    return;
  }
  cv.put(X, Y, l ? '=' : ' ', fg, true, glow);
  cv.put(X + 1, Y, mid, fg, true, glow);
  cv.put(X + 2, Y, mid === '|' ? '|' : mid, fg, true, glow);
  cv.put(X + 3, Y, r ? '=' : ' ', fg, true, glow);
  cv.put(X, Y + 1, ' ', fg, false, glow);
  cv.put(X + 1, Y + 1, d ? '|' : ' ', fg, true, glow);
  cv.put(X + 2, Y + 1, d ? '|' : ' ', fg, true, glow);
  cv.put(X + 3, Y + 1, ' ', fg, false, glow);
}

/**
 * A 3×2 tile of neon tube, as a 6×4 grid of quadrant pixels: the tube is the middle two pixel rows
 * across and the middle four pixel columns down (half a cell, a cell, half a cell: as thick on screen
 * as the 4×2 tube), with an arm to each linked neighbour. Lit from above like the big tube.
 */
function drawTube3(cv: Canvas, X: number, Y: number, k: number, fg: Color, glow: Color): void {
  const u = (k & 1) !== 0;
  const r = (k & 2) !== 0;
  const d = (k & 4) !== 0;
  const l = (k & 8) !== 0;
  const hi = mix(fg, WHITE, 0.22);
  const lo = mix(fg, BLACK, 0.08);
  if (k === 0) {
    for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) cv.put(X + j, Y + i, ' ', fg, false, glow);
    return;
  }
  const on = (px: number, py: number): boolean => {
    if (py >= 1 && py <= 2) return (px >= 1 && px <= 4) || (px === 0 && l) || (px === 5 && r);
    return px >= 1 && px <= 4 && (py === 0 ? u : d);
  };
  for (let c = 0; c < 3; c++) {
    for (let row = 0; row < 2; row++) {
      const px = c * 2;
      const py = row * 2;
      const bits = (on(px, py) ? 1 : 0) | (on(px + 1, py) ? 2 : 0) | (on(px, py + 1) ? 4 : 0) | (on(px + 1, py + 1) ? 8 : 0);
      // The right edge of a vertical run falls into shade, as on the big tube.
      const base = row === 0 ? hi : lo;
      const shade = c === 2 && !r ? mix(base, BLACK, 0.12) : base;
      cv.put(X + c, Y + row, QUAD[bits]!, shade, false, glow);
    }
  }
}

function drawDebugger(cv: Canvas, s: State, X: number, Y: number, S: TmScale, o: BoardOpts): void {
  const t = s.time;
  const calm = o.reducedMotion;
  const on = calm || s.phase !== 'play' || Math.floor(t / 260) % 3 !== 0;
  const c = !on ? mix(DEBUGGER_A, BG, 0.5) : calm ? mix(DEBUGGER_A, DEBUGGER_B, 0.5) : mix(DEBUGGER_A, DEBUGGER_B, (Math.sin(t / 180) + 1) / 2);
  const halo = cv.flat ? BG : mix(BG, DEBUGGER_A, on ? 0.16 : 0.06);
  const ascii = o.ink.ascii;
  if (S < 2) {
    cv.put(X, Y, ascii ? (on ? 'O' : 'o') : '●', c, true, halo);
    if (S === 1) {
      cv.tint(X + 1, Y, DEBUGGER_A, on ? 0.1 : 0.04);
      cv.tint(X - 1, Y, DEBUGGER_A, on ? 0.1 : 0.04);
    }
    return;
  }
  for (let i = 0; i < S + 1; i++) for (let j = 0; j < 2; j++) cv.tint(X + i, Y + j, DEBUGGER_A, on ? 0.14 : 0.05);
  if (S === 2) {
    // 3×2: a round blob (the middle column full height, the sides its middle half), a white glint.
    if (ascii) {
      cv.put(X + 1, Y, on ? 'O' : 'o', c, true);
      cv.put(X + 1, Y + 1, on ? 'O' : 'o', c, true);
    } else if (on) {
      cv.put(X, Y, '▗', c, true);
      cv.put(X + 1, Y, '▘', WHITE, true, c);
      cv.put(X + 2, Y, '▖', mix(c, DEBUGGER_A, 0.4), true);
      cv.put(X, Y + 1, '▝', mix(c, DEBUGGER_A, 0.5), true);
      cv.put(X + 1, Y + 1, '█', mix(c, DEBUGGER_A, 0.4), true);
      cv.put(X + 2, Y + 1, '▘', mix(c, DEBUGGER_A, 0.7), true);
    } else {
      cv.put(X + 1, Y, '▄', c);
      cv.put(X + 1, Y + 1, '▀', c);
    }
    return;
  }
  if (ascii) {
    for (const [dx, dy] of [
      [1, 0],
      [2, 0],
      [1, 1],
      [2, 1],
    ] as const)
      cv.put(X + dx, Y + dy, on ? 'O' : 'o', c, true);
    return;
  }
  if (on) {
    cv.put(X, Y, '▗', c, true);
    cv.put(X + 1, Y, '█', c, true);
    cv.put(X + 2, Y, '█', mix(c, DEBUGGER_A, 0.4), true);
    cv.put(X + 3, Y, '▖', mix(c, DEBUGGER_A, 0.4), true);
    cv.put(X, Y + 1, '▝', mix(c, DEBUGGER_A, 0.5), true);
    cv.put(X + 1, Y + 1, '█', mix(c, DEBUGGER_A, 0.4), true);
    cv.put(X + 2, Y + 1, '█', mix(c, DEBUGGER_A, 0.7), true);
    cv.put(X + 3, Y + 1, '▘', mix(c, DEBUGGER_A, 0.7), true);
    cv.put(X + 1, Y, '▀', WHITE, true, c);
  } else {
    cv.put(X + 1, Y, '▄', c);
    cv.put(X + 2, Y, '▄', c);
    cv.put(X + 1, Y + 1, '▀', c);
    cv.put(X + 2, Y + 1, '▀', c);
  }
}

/** The bonus item: a coloured chip that blinks before it expires. */
function drawBonus(cv: Canvas, s: State, S: TmScale, o: BoardOpts): void {
  const t = s.time;
  if (!s.bonus || !(o.reducedMotion || s.bonus.t > 2000 || Math.floor(t / 150) % 2 === 0)) return;
  const info = BONUSES[s.bonus.kind]!;
  const ic = col(info.color);
  const { tw, th } = cells(S);
  const X = s.bonus.x * tw;
  const Y = s.bonus.y * th;
  const bob = o.reducedMotion ? 0 : Math.floor(t / 200) % 2;
  const glyph = o.ink.ascii ? BONUS_ASCII : info.glyph;
  if (S < 2) {
    cv.put(X, Y, glyph, ic, true, cv.flat ? BG : mix(BG, ic, 0.22 + bob * 0.08), o.ink.mono ? INVERSE : 0);
    if (S === 1) cv.tint(X + 1, Y, ic, 0.12);
    return;
  }
  for (let i = 0; i < tw; i++) for (let j = 0; j < 2; j++) cv.tint(X + i, Y + j, ic, 0.12);
  if (S === 2) {
    // 3×2: the chip is one cell, its shadow under it, the sparkle beside it.
    cv.put(X + 1, Y, glyph, CHIP_INK, true, ic, o.ink.mono ? INVERSE : 0);
    cv.put(X + 1, Y + 1, o.ink.ascii ? ' ' : '▀', mix(ic, BLACK, 0.4), false);
    if (bob) cv.put(X + 2, Y, o.ink.ascii ? '*' : '✦', WHITE);
    return;
  }
  cv.put(X + 1, Y, glyph, CHIP_INK, true, ic, o.ink.mono ? INVERSE : 0);
  cv.put(X + 2, Y, ' ', CHIP_INK, true, ic, o.ink.mono ? INVERSE : 0);
  cv.put(X + 1, Y + 1, o.ink.ascii ? ' ' : '▀', mix(ic, BLACK, 0.4), false);
  cv.put(X + 2, Y + 1, o.ink.ascii ? ' ' : '▀', mix(ic, BLACK, 0.4), false);
  if (bob) cv.put(X + 3, Y, o.ink.ascii ? '*' : '✦', WHITE);
}

/** Where the trail sample `q` (quarter-tile progress) of a tile is drawn at scale S. */
function trailPos(S: TmScale, x: number, y: number, dir: Dir, q: number): { col: number; row: number } {
  const [dx, dy] = VEC[dir];
  if (S === 3) return { col: x * 4 + dx * q, row: y * 2 + dy * Math.floor(q / 2) };
  if (S === 2) return { col: x * 3 + dx * Math.floor((q * 3) / 4), row: y * 2 + dy * Math.floor(q / 2) };
  if (S === 1) return { col: x * 2 + dx * Math.floor(q / 2), row: y };
  return { col: x, row: y };
}

function drawPlayer(cv: Canvas, st: TmGame, S: TmScale, o: BoardOpts): void {
  const s = st.core;
  const p = s.player;
  const t = s.time;
  const { tw, th } = cells(S);
  const { ascii, mono } = o.ink;
  const calm = o.reducedMotion;
  if (s.phase === 'dying') {
    const X = p.x * tw;
    const Y = p.y * th;
    const k = s.phaseT - 600;
    if (k < 0) {
      // Frozen for a beat, flickering.
      const hot = calm || Math.floor(s.phaseT / 80) % 2 === 0;
      if (S < 2) cv.put(X, Y, ascii ? '*' : '✻', hot ? SPARK_HOT : SPARK, true);
      else drawSprite(cv, X, Y, sparkSprites(S, ascii)[0]!, hot ? SPARK_HOT : SPARK, SPARK_HOT);
      return;
    }
    const span = DYING_MS - 900;
    const fade = Math.min(1, k / span);
    if (S < 2) {
      const frames = ascii ? DEATH_FRAMES_ASCII : DEATH_FRAMES;
      const i = Math.min(frames.length - 1, Math.floor((k / span) * frames.length));
      cv.put(X, Y, frames[i]!, mix(SPARK_HOT, SPARK, fade), true);
    } else {
      const burst = S === 2 ? (ascii ? BURST_ASCII_3 : BURST_3) : ascii ? BURST_ASCII : BURST;
      const i = Math.min(burst.length - 1, Math.floor(fade * burst.length));
      if (fade < 1) drawSprite(cv, X, Y, burst[i]!, mix(SPARK_HOT, SPARK, fade), mix(SPARK_HOT, BG, fade));
    }
    // Sparks flying out in four directions.
    if (k < span) {
      const r = 1 + Math.floor((k / span) * 4);
      const sc = mix(SPARK_HOT, BG, fade);
      const glyph = fade < 0.5 ? (ascii ? '*' : '✦') : ascii ? '.' : '·';
      const spark = (x: number, y: number): void => {
        const c = s.maze.tiles[y]?.[x];
        if (c !== undefined && c !== '#' && c !== '-') cv.put(x * tw + (S >= 2 ? 1 : 0), y * th, glyph, sc, true);
      };
      spark(p.x + r, p.y);
      spark(p.x - r, p.y);
      if (r <= 2) {
        spark(p.x, p.y - r);
        spark(p.x, p.y + r);
      }
    }
    return;
  }
  const moving = p.moving && s.phase === 'play' && s.freezeT <= 0;
  const pos = actorPos(S, p.x, p.y, p.dir, p.acc, moving);
  const fright = s.frightT > 0;
  // Trail: the last few distinct places the spark was, fading out behind it.
  const marks: { col: number; row: number }[] = [];
  for (const q of st.trail) {
    const at = trailPos(S, q.x, q.y, q.dir, q.q);
    const last = marks[marks.length - 1];
    if (last !== undefined && last.col === at.col && last.row === at.row) continue;
    if (at.col === pos.col && at.row === pos.row) continue;
    marks.push(at);
  }
  const shown = marks.slice(-4);
  shown.forEach((q, i, arr) => {
    const a = ((i + 1) / (arr.length + 1)) * (fright ? 0.28 : 0.16);
    for (let dx = 0; dx < tw; dx++) for (let dy = 0; dy < th; dy++) cv.tint(q.col + dx, q.row + dy, fright ? DEBUGGER_A : SPARK, a);
  });
  let fg = SPARK;
  if (fright) fg = calm || Math.floor(t / 140) % 2 === 0 ? SPARK_HOT : SPARK_WARM;
  if (s.phase === 'clear') fg = calm ? mix(SPARK, WHITE, 0.33) : mix(SPARK, WHITE, (Math.sin(t / 90) + 1) / 3);
  if (S < 2) {
    const glyph = ascii ? '*' : moving && !calm ? SPARK_FRAMES[Math.floor(t / 70) % SPARK_FRAMES.length]! : '✻';
    cv.put(pos.col, pos.row, glyph, fg, true, cv.flat ? undefined : mix(cv.bgAt(pos.col, pos.row), SPARK, 0.32), mono ? INVERSE : 0);
    // Keep the cell after the star blank: some fonts draw these symbols wider than one cell.
    if (S === 1) cv.put(pos.col + 1, pos.row, ' ', fg, false, cv.flat ? undefined : mix(cv.bgAt(pos.col + 1, pos.row), SPARK, 0.2));
    return;
  }
  const f = (moving || s.phase === 'clear') && !calm ? Math.floor(t / 80) % SPARK_SPRITES.length : 0;
  drawSprite(cv, pos.col, pos.row, sparkSprites(S, ascii)[f]!, fg, fright ? WHITE : SPARK_HOT);
}

/** The spark's frames at a pixel-art scale. */
function sparkSprites(S: TmScale, ascii: boolean): readonly string[][][] {
  if (S === 2) return ascii ? SPARK_ASCII_3 : SPARK_SPRITES_3;
  return ascii ? SPARK_ASCII : SPARK_SPRITES;
}

function drawBug(cv: Canvas, s: State, b: Bug, S: TmScale, o: BoardOpts): void {
  const t = s.time;
  const info = BUGS[b.id]!;
  const { ascii, mono } = o.ink;
  const calm = o.reducedMotion;
  const { col: c0, row } = bugPos(s, b, S);
  const [ddx] = VEC[b.dir];
  const letter = BUG_LETTERS[b.id]!;

  if (b.state === 'eyes' || b.state === 'entering') {
    if (S >= 2 && !ascii) {
      const pupil = ddx < 0 ? '▌' : ddx > 0 ? '▐' : '▄';
      // The eyes sit where the bug's own eyes are: the middle two cells (4×2) or the outer two (3×2).
      cv.put(c0 + (S === 3 ? 1 : 0), row, pupil, PUPIL, true, WHITE);
      cv.put(c0 + 2, row, pupil, PUPIL, true, WHITE);
    } else {
      const eye = ascii ? 'o' : '•';
      const at = S === 3 ? c0 + 1 : c0;
      cv.put(at, row, S === 0 ? (ascii ? '"' : '¨') : eye, UI.cream, true, EYES_BG);
      if (S > 0) cv.put(at + (S === 2 ? 2 : 1), row, eye, UI.cream, true, EYES_BG);
    }
    return;
  }
  let body = col(info.color);
  let scared = false;
  let ending = false;
  if (b.frightened && s.frightT > 0) {
    scared = true;
    ending = s.frightT < Math.min(2000, s.frightTotal * 0.4) && !calm && Math.floor(t / 180) % 2 === 0;
    body = ending ? FRIGHT_END : FRIGHT;
  } else if (b.id === 3 && b.state === 'active' && s.phase === 'play' && !calm) {
    // The Heisenbug flickers when you get close: observe it and it starts to vanish.
    const d2 = (b.x - s.player.x) ** 2 + (b.y - s.player.y) ** 2;
    if (d2 <= 36 && Math.floor(t / 110) % 3 === 0) body = mix(body, BG, 0.6);
  }
  const wig = calm ? 0 : Math.floor(t / (scared ? 90 : 150) + b.id) % 2;
  const face = scared ? (ending ? FRIGHT_END_FACE : FRIGHT_FACE) : WHITE;

  if (mono) {
    // No colour: the bug's letter, solid (reverse video); a scared bug is a wavy outline.
    const inv = scared ? 0 : INVERSE;
    if (S === 0) cv.put(c0, row, scared ? '~' : letter, face, true, body, inv);
    else if (S === 1) {
      cv.put(c0, row, scared ? '~' : letter, face, true, body, inv);
      cv.put(c0 + 1, row, scared ? '~' : ascii ? 'o' : '•', face, true, body, inv);
    } else if (S === 2) {
      [...(scared ? '(~)' : `(${letter})`)].forEach((ch, i) => cv.put(c0 + i, row, ch, face, true, body, inv));
      [...(scared ? (wig ? '/\\/' : '\\/\\') : wig ? '/ \\' : '| |')].forEach((ch, i) => cv.put(c0 + i, row + 1, ch, face, true, body, inv));
    } else {
      [...(scared ? '(..)' : `(${letter}${letter})`)].forEach((ch, i) => cv.put(c0 + i, row, ch, face, true, body, inv));
      [...(scared ? (wig ? '/\\/\\' : '\\/\\/') : wig ? '/  \\' : '|  |')].forEach((ch, i) => cv.put(c0 + i, row + 1, ch, face, true, body, inv));
    }
    return;
  }
  if (S === 0) {
    cv.put(c0, row, ascii ? (scared ? '~' : '"') : scared ? '~' : '¨', scared ? face : PUPIL, true, body);
    return;
  }
  if (S === 1) {
    // Two cells of body colour with eyes; scared bugs look worried.
    const dot = ascii ? 'o' : '•';
    const small = ascii ? '.' : '·';
    const eyes = scared ? [dot, dot] : ddx < 0 ? [dot, small] : ddx > 0 ? [small, dot] : [dot, dot];
    cv.put(c0, row, eyes[0]!, face, true, body);
    cv.put(c0 + 1, row, eyes[1]!, face, true, body);
    return;
  }
  if (S === 2) {
    drawBug3(cv, c0, row, body, face, scared, wig, ddx, b.dir, ascii);
    return;
  }
  if (ascii) {
    const eye = scared ? '.' : 'o';
    const left = ddx < 0 ? 'o' : ddx > 0 ? '.' : eye;
    const right = ddx > 0 ? 'o' : ddx < 0 ? '.' : eye;
    cv.put(c0, row, '/', body, true);
    cv.put(c0 + 1, row, scared ? eye : left, scared ? face : PUPIL, true, scared ? body : WHITE);
    cv.put(c0 + 2, row, scared ? eye : right, scared ? face : PUPIL, true, scared ? body : WHITE);
    cv.put(c0 + 3, row, '\\', body, true);
    [...(scared ? (wig ? '/\\/\\' : '\\/\\/') : wig ? '/||\\' : '|/\\|')].forEach((ch, i) => cv.put(c0 + i, row + 1, ch, scared ? face : PUPIL, true, body));
    return;
  }
  // 4×2: rounded body, two big eyes on top, wiggling feet.
  cv.put(c0, row, '▟', body, true);
  cv.put(c0 + 3, row, '▙', body, true);
  if (scared) {
    cv.put(c0 + 1, row, '•', face, true, body);
    cv.put(c0 + 2, row, '•', face, true, body);
    const mouth = wig ? ['▚', '▞', '▚', '▞'] : ['▞', '▚', '▞', '▚'];
    mouth.forEach((ch, i) => cv.put(c0 + i, row + 1, ch, face, true, body));
    return;
  }
  const pupil = ddx < 0 ? '▌' : ddx > 0 ? '▐' : b.dir === 'up' ? '▀' : '▄';
  cv.put(c0 + 1, row, pupil, PUPIL, true, WHITE);
  cv.put(c0 + 2, row, pupil, PUPIL, true, WHITE);
  const feet = wig ? ['█', '▛', '▜', '█'] : ['▛', '█', '█', '▜'];
  const shade = mix(body, BLACK, 0.18);
  feet.forEach((ch, i) => cv.put(c0 + i, row + 1, ch, i === 0 || i === 3 ? shade : body, true));
}

/**
 * A 3×2 bug: the same character as the 4×2 one in one column less. Two big eyes (a whole white cell
 * each, the pupil a dark half looking where it walks) on the outer columns with the body between
 * them, and the wiggling feet under all three; a scared bug shows worried dots and a wavy mouth.
 */
function drawBug3(cv: Canvas, c0: number, row: number, body: Color, face: Color, scared: boolean, wig: number, ddx: number, dir: Dir, ascii: boolean): void {
  const shade = mix(body, BLACK, 0.18);
  if (scared) {
    cv.put(c0, row, ascii ? '.' : '•', face, true, body);
    cv.put(c0 + 1, row, ' ', face, false, body);
    cv.put(c0 + 2, row, ascii ? '.' : '•', face, true, body);
    const mouth = ascii ? (wig ? ['/', '\\', '/'] : ['\\', '/', '\\']) : wig ? ['▚', '▞', '▚'] : ['▞', '▚', '▞'];
    mouth.forEach((ch, i) => cv.put(c0 + i, row + 1, ch, face, true, body));
    return;
  }
  if (ascii) {
    const left = ddx < 0 ? 'o' : ddx > 0 ? '.' : 'o';
    const right = ddx > 0 ? 'o' : ddx < 0 ? '.' : 'o';
    cv.put(c0, row, left, PUPIL, true, WHITE);
    cv.put(c0 + 1, row, '^', body, true);
    cv.put(c0 + 2, row, right, PUPIL, true, WHITE);
    [...(wig ? '/ \\' : '| |')].forEach((ch, i) => cv.put(c0 + i, row + 1, ch, PUPIL, true, body));
    return;
  }
  const pupil = ddx < 0 ? '▌' : ddx > 0 ? '▐' : dir === 'up' ? '▀' : '▄';
  cv.put(c0, row, pupil, PUPIL, true, WHITE);
  cv.put(c0 + 1, row, '█', body, true);
  cv.put(c0 + 2, row, pupil, PUPIL, true, WHITE);
  // Feet: the outer pair and the inner pair take turns (pixel rows 'X.XX.X' and 'XX..XX').
  const feet = wig ? ['▛', '█', '▜'] : ['█', '▀', '█'];
  feet.forEach((ch, i) => cv.put(c0 + i, row + 1, ch, i === 1 ? body : shade, true));
}

/** The status row: lives and bonuses (compact layouts), and the level, Debugger or death message. */
function drawStatus(cv: Canvas, s: State, row: number, o: BoardOpts): void {
  const cols = cv.w;
  const { ascii, mono } = o.ink;
  const under = cv.bgAt(0, row);
  if (o.compact) {
    const life = o.legible(LIFE, under, MIN_GLYPH_CONTRAST);
    for (let i = 0; i < Math.min(s.lives, 6); i++) cv.put(i * 2, row, ascii ? '*' : '✻', life, true);
    if (s.lives > 6) cv.text(12, row, `+${s.lives - 6}`, o.legible(LIFE, under, MIN_TEXT_CONTRAST));
    const got = s.collected.slice(-7);
    got.forEach((k, i) => {
      const info = BONUSES[k]!;
      cv.put(cols - (got.length - i) * 2 + 1, row, ascii ? BONUS_ASCII : info.glyph, o.legible(col(info.color), under, MIN_GLYPH_CONTRAST), true);
    });
  }
  // Centre: level banner, Debugger meter or squash chain.
  let msg = '';
  let color = UI.cream;
  let bg: Color | undefined;
  const wide = cols >= 40;
  if (s.phase === 'ready') msg = wide ? `LEVEL ${s.level} ${ascii ? '-' : '·'} ${s.maze.def.name}` : `LEVEL ${s.level}`;
  else if (s.phase === 'clear') {
    const star = ascii ? '*' : '✦';
    msg = wide ? ` ${star} LEVEL ${s.level} CLEAR! ${star} ` : ` CLEAR! `;
    color = CHIP_INK;
    bg = mix(READY, WHITE, o.reducedMotion ? 0.33 : (Math.sin(s.time / 120) + 1) / 3);
  } else if (s.phase === 'dying') {
    msg = wide ? (s.lives > 1 ? 'SQUASHED BY A BUG' : 'LAST LIFE LOST') : s.lives > 1 ? 'SQUASHED' : 'LAST LIFE';
    color = UI.danger;
  } else if (s.frightT > 0) {
    const n = wide ? 12 : 6;
    const filled = Math.ceil((s.frightT / s.frightTotal) * n);
    const ending = s.frightT < 2000 && !o.reducedMotion && Math.floor(s.time / 180) % 2 === 0;
    msg = ` ${wide ? 'DEBUGGER ' : ''}${(ascii ? '#' : '▰').repeat(filled)}${(ascii ? '-' : '▱').repeat(n - filled)} `;
    color = ending ? CHIP_INK : DEBUGGER_INK;
    bg = ending ? FRIGHT_END : DEBUGGER_A;
    if (s.chain > 0) msg += ` x${2 ** Math.min(s.chain, 3)} `;
  }
  if (!msg) return;
  const x0 = Math.max(0, Math.floor((cols - [...msg].length) / 2));
  cv.text(x0, row, msg, bg === undefined ? o.legible(color, under, MIN_TEXT_CONTRAST) : color, true, bg);
  if (mono && bg !== undefined) for (let i = 0; i < [...msg].length; i++) markInverse(cv, x0 + i, row);
}
