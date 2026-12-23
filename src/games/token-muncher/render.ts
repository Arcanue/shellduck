/**
 * Builds one frame of Token Muncher as a Cell buffer for <Grid>.
 *
 * Two scales: at scale 1 a maze tile is 2 columns × 1 row (neon line walls, glyph sprites); at
 * scale 2 it is 4 columns × 2 rows (chunky glowing tubes, pixel-art sprites from quadrant blocks).
 * The last row of the buffer is a status line.
 */
import type { Cell } from '../../ui/Grid.js';
import { miniLines } from '../../ui/BlockFont.js';
import { mix, PARTY } from '../../ui/theme.js';
import type { MazeDef } from './mazes.js';
import { BONUSES, BUGS, CLEAR_MS, DYING_MS, VEC, type Bug, type Dir, type Maze, type State } from './logic.js';

export const BG = '#100E16';
const PANEL_BG = '#1E1A26';
const TOKEN = '#C9B79C';
const DEBUGGER_A = '#5EE0F0';
const DEBUGGER_B = '#E9FBFF';
const DOOR = '#FF8FC8';
export const SPARK = '#FF9A5C';
export const SPARK_HOT = '#FFD9B8';
const FRIGHT = '#3E63E8';
const FRIGHT_FACE = '#C9D6FF';
const FRIGHT_END = '#F4F6FF';
const PUPIL = '#1B1838';
const FRIGHT_WALL = '#4F7BFF';
const NEIGHBOURS: [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];
const CREAM = '#FAF6EE';
const DIM = '#A39A8F';
const READY = '#FFE066';
export const LIFE = '#FF9A5C';

// Only symbols that every terminal font draws one cell wide (see the glyph-width notes in the UI brief).
export const SPARK_FRAMES = ['✻', '✻', '✦', '✻', '✻', '✦'];
const DEATH_FRAMES = ['✻', '✦', '✦', '+', '+', '·', '·', ' '];

/** Buffer size for a maze at a scale (plus the status row). */
export const frameSize = (m: { w: number; h: number }, scale = 1) =>
  scale > 1 ? { cols: m.w * 4, rows: m.h * 2 + 1 } : { cols: m.w * 2 - 1, rows: m.h + 1 };

// ─── Walls ─────────────────────────────────────────────────────────────────────

// Bit mask: up 1, right 2, down 4, left 8. Rounded corners for a soft, modern look.
const WALL_GLYPH = [' ', '│', '─', '╰', '│', '│', '╭', '├', '─', '╯', '─', '┴', '╮', '┤', '┬', '┼'];

/** Per wall tile: link mask (-1 = not a wall), plus whether it is an "inner" tile of a thick block. */
interface WallInfo {
  mask: number[][];
  inner: boolean[][];
}

const wallCache = new WeakMap<MazeDef, WallInfo>();

/**
 * Walls are drawn as outlines: two neighbouring wall tiles are linked only when the edge between
 * them borders open floor, so thick wall blocks become hollow rounded boxes instead of grids.
 */
export function wallInfo(m: Maze): WallInfo {
  const hit = wallCache.get(m.def);
  if (hit) return hit;
  const wallish = (x: number, y: number) => {
    const c = m.tiles[y]?.[x];
    return c === '#' || c === '-';
  };
  const open = (x: number, y: number) => {
    const c = m.tiles[y]?.[x];
    return c !== undefined && c !== '#' && c !== '-';
  };
  const h = (x: number, y: number) =>
    wallish(x, y) && wallish(x + 1, y) && (open(x, y - 1) || open(x + 1, y - 1) || open(x, y + 1) || open(x + 1, y + 1));
  const v = (x: number, y: number) =>
    wallish(x, y) && wallish(x, y + 1) && (open(x - 1, y) || open(x - 1, y + 1) || open(x + 1, y) || open(x + 1, y + 1));
  const mask = m.tiles.map((row, y) =>
    row.map((c, x) => {
      if (c !== '#' && c !== '-') return -1;
      if (c === '-') return 2 | 8;
      return (v(x, y - 1) ? 1 : 0) | (h(x, y) ? 2 : 0) | (v(x, y) ? 4 : 0) | (h(x - 1, y) ? 8 : 0);
    }),
  );
  // Inner tiles: walls with no open neighbour at all (the inside of thick blocks).
  const inner = m.tiles.map((row, y) =>
    row.map((c, x) => {
      if (c !== '#') return false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (open(x + dx, y + dy)) return false;
      return true;
    }),
  );
  const info = { mask, inner };
  wallCache.set(m.def, info);
  return info;
}

// ─── Drawing helpers ───────────────────────────────────────────────────────────

type Buf = Cell[][];

export function put(buf: Buf, col: number, row: number, ch: string, fg: string, bold = false, bg?: string): void {
  const r = buf[row];
  if (!r || col < 0 || col >= r.length) return;
  r[col] = { ch, fg, bold, bg: bg ?? r[col]!.bg };
}

export function tint(buf: Buf, col: number, row: number, color: string, amount: number): void {
  const r = buf[row];
  if (!r || col < 0 || col >= r.length) return;
  const c = r[col]!;
  r[col] = { ...c, bg: mix(c.bg ?? BG, color, amount) };
}

export function text(buf: Buf, col: number, row: number, s: string, fg: string, bold = false, bg?: string): void {
  [...s].forEach((ch, i) => put(buf, col + i, row, ch, fg, bold, bg));
}

/**
 * A soft pool of light around a point (screen cells). Quantized into 3 rings so neighbouring
 * cells share colors and the Grid can still merge them into a few runs.
 */
export function light(buf: Buf, cx: number, cy: number, color: string, rx: number, ry: number, amount: number, maxRow = buf.length, minRow = 0): void {
  if (amount <= 0) return;
  for (let y = Math.max(minRow, Math.floor(cy - ry)); y <= Math.min(maxRow - 1, Math.ceil(cy + ry)); y++) {
    const r = buf[y]!;
    for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(r.length - 1, Math.ceil(cx + rx)); x++) {
      const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      if (d >= 1) continue;
      const k = Math.ceil((1 - Math.sqrt(d)) * 3) / 3;
      r[x] = { ...r[x]!, bg: mix(r[x]!.bg ?? BG, color, amount * k) };
    }
  }
}

// Quadrant blocks by bits: upper-left 1, upper-right 2, lower-left 4, lower-right 8.
const QUAD = [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█'];

/** An 8×4 bitmap ('X' = on) as 2 rows × 4 columns of quadrant glyphs. */
function sprite(rows: string[]): string[][] {
  return [0, 1].map((r) =>
    [0, 1, 2, 3].map((c) => {
      const at = (y: number, x: number) => (rows[y]![x] === 'X' ? 1 : 0);
      const y = r * 2;
      const x = c * 2;
      return QUAD[at(y, x) | (at(y, x + 1) << 1) | (at(y + 1, x) << 2) | (at(y + 1, x + 1) << 3)]!;
    }),
  );
}

// The spark: a little four-armed star that twinkles as it moves (original to this game).
export const SPARK_SPRITES = [
  sprite(['...XX...', 'XXXXXXXX', 'XXXXXXXX', '...XX...']),
  sprite(['X..XX..X', '.XXXXXX.', '.XXXXXX.', 'X..XX..X']),
  sprite(['XX....XX', '..XXXX..', '..XXXX..', 'XX....XX']),
  sprite(['X..XX..X', '.XXXXXX.', '.XXXXXX.', 'X..XX..X']),
];
const SPARK_SMALL = sprite(['........', '...XX...', '...XX...', '........']);
const SPARK_MID = sprite(['...XX...', '..XXXX..', '..XXXX..', '...XX...']);
const BURST = [
  sprite(['X..XX..X', '.X.XX.X.', '.X.XX.X.', 'X..XX..X']),
  sprite(['X.....X.', '........', '........', '.X.....X']),
  sprite(['........', '...X....', '....X...', '........']),
];

const fmt = (n: number) => n.toLocaleString('en-US');

// Render-side memory (never touches game rules): recent player spots.
const trails = new WeakMap<State, { col: number; row: number }[]>();

// ─── Frame ─────────────────────────────────────────────────────────────────────

export interface View {
  paused: boolean;
  best: number;
  newBest: boolean;
  scale: number;
  /** Show lives / bonuses on the status row (when there is no side panel). */
  compact: boolean;
}

export function buildFrame(s: State, view: View): Buf {
  const m = s.maze;
  const S = view.scale > 1 ? 2 : 1;
  const { cols, rows } = frameSize(m, S);
  const mazeRows = rows - 1;
  const buf: Buf = Array.from({ length: rows }, (_, y) =>
    Array.from({ length: cols }, () => ({ ch: ' ', bg: y < mazeRows ? BG : undefined })),
  );
  const t = s.time;
  const over = s.phase === 'over';
  const [wa, wb] = m.def.wall;
  const tw = S * 2;

  // Walls, with a diagonal gradient and a soft glow; a rainbow sweep on level clear, and a cold
  // blue color grade while the Debugger runs (flickering back as it runs out).
  const party = s.phase === 'clear' && s.phaseT < CLEAR_MS - 400;
  const flash = party && Math.floor(s.phaseT / 200) % 2 === 0;
  const fright = s.frightT > 0 && !over;
  const thaw = fright && s.frightT < 2000 && Math.floor(t / 180) % 2 === 0;
  const grade = fright ? (thaw ? 0.15 : 0.5) : 0;
  const wallAt = (x: number, y: number) => mix(wa, wb, Math.round(((x / m.w) * 0.65 + (y / m.h) * 0.35) * 12) / 12);
  const { mask, inner } = wallInfo(m);
  for (let y = 0; y < m.h; y++) {
    for (let x = 0; x < m.w; x++) {
      const k = mask[y]![x]!;
      const c = m.tiles[y]![x]!;
      const X = x * tw;
      const Y = y * S;
      if (k >= 0) {
        const door = c === '-';
        let fg = door ? DOOR : wallAt(x, y);
        if (grade) fg = mix(fg, FRIGHT_WALL, grade);
        if (party) fg = door ? (flash ? '#FFFFFF' : DOOR) : mix(fg, PARTY[(((x + y - Math.floor(s.phaseT / 50)) % 8) + 8) % 8]!, flash ? 0.85 : 0.6);
        if (over) fg = mix(fg, BG, 0.45);
        const glow = inner[y]![x] ? mix(BG, fg, 0.07) : mix(BG, fg, k ? 0.13 : 0.07);
        if (S === 1) {
          const right = (k & 2) !== 0;
          put(buf, X, Y, door ? '━' : WALL_GLYPH[k]!, fg, true, glow);
          if (X + 1 < cols) put(buf, X + 1, Y, door ? (right ? '━' : ' ') : right ? '─' : ' ', fg, true, right ? glow : mix(BG, fg, inner[y]![x] ? 0.07 : 0.04));
        } else if (door) {
          for (let i = 0; i < 4; i++) {
            put(buf, X + i, Y, '▄', fg, true, BG);
            put(buf, X + i, Y + 1, ' ', fg, false, mix(BG, fg, 0.06));
          }
        } else {
          // A chunky neon tube through the tile centre (2×2 "pixels"), branches to linked neighbours.
          const u = k & 1;
          const r = k & 2;
          const d = k & 4;
          const l = k & 8;
          // Lit from above: the upper half of the tube is brighter than the lower half (a 3D rod).
          const hi = mix(fg, '#FFFFFF', 0.22);
          const lo = mix(fg, '#000000', 0.08);
          put(buf, X, Y, l ? '▄' : ' ', hi, false, glow);
          put(buf, X, Y + 1, l ? '▀' : ' ', lo, false, glow);
          put(buf, X + 3, Y, r ? '▄' : ' ', hi, false, glow);
          put(buf, X + 3, Y + 1, r ? '▀' : ' ', lo, false, glow);
          if (k) {
            put(buf, X + 1, Y, u ? '█' : '▄', hi, false, glow);
            put(buf, X + 2, Y, u ? '█' : '▄', mix(hi, '#000000', 0.12), false, glow);
            put(buf, X + 1, Y + 1, d ? '█' : '▀', lo, false, glow);
            put(buf, X + 2, Y + 1, d ? '█' : '▀', mix(lo, '#000000', 0.12), false, glow);
          } else {
            for (let i = 1; i <= 2; i++) {
              put(buf, X + i, Y, ' ', fg, false, glow);
              put(buf, X + i, Y + 1, ' ', fg, false, glow);
            }
          }
        }
      } else {
        // Floor: walls spill a faint neon glow onto the tiles next to them.
        let near = -1;
        for (const [dx, dy] of NEIGHBOURS) if ((mask[y + dy]?.[x + dx] ?? -1) >= 0 && m.tiles[y + dy]![x + dx] !== '-') near = near < 0 ? (x + dx) * 1000 + y + dy : near;
        if (near >= 0) {
          let spill = wallAt(Math.floor(near / 1000), near % 1000);
          if (grade) spill = mix(spill, FRIGHT_WALL, grade);
          for (let i = 0; i < tw; i++) for (let j = 0; j < S; j++) tint(buf, X + i, Y + j, spill, over ? 0.03 : 0.07);
        }
      }
      if (k >= 0) continue;
      if (c === '.') {
        // Tokens shimmer as a slow diagonal wave of light rolls across the maze.
        const wave = ((((x * 2 + y * 3 - Math.floor(t / 28)) % 110) + 110) % 110);
        const tc = over ? mix(TOKEN, BG, 0.5) : wave < 4 ? mix(TOKEN, '#FFFFFF', 0.75 - wave * 0.17) : TOKEN;
        if (S === 1) put(buf, X, Y, '•', tc);
        else {
          put(buf, X + 1, Y, '▗', tc);
          put(buf, X + 2, Y, '▖', mix(tc, '#000000', 0.2));
        }
      } else if (c === 'o') drawDebugger(buf, s, X, Y, S);
      else if (c === 'n') for (let i = 0; i < tw; i++) for (let j = 0; j < S; j++) tint(buf, X + i, Y + j, DOOR, 0.05);
    }
  }

  // Bonus item: a colored chip that blinks before it expires.
  if (s.bonus && (s.bonus.t > 2000 || Math.floor(t / 150) % 2 === 0)) {
    const info = BONUSES[s.bonus.kind]!;
    const X = s.bonus.x * tw;
    const Y = s.bonus.y * S;
    const bob = Math.floor(t / 200) % 2;
    if (S === 1) {
      put(buf, X, Y, info.glyph, info.color, true, mix(BG, info.color, 0.22 + bob * 0.08));
      tint(buf, X + 1, Y, info.color, 0.12);
    } else {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) tint(buf, X + i, Y + j, info.color, 0.12);
      put(buf, X + 1, Y, info.glyph, '#1A1410', true, info.color);
      put(buf, X + 2, Y, ' ', '#1A1410', true, info.color);
      put(buf, X + 1, Y + 1, '▀', mix(info.color, '#000000', 0.4), false);
      put(buf, X + 2, Y + 1, '▀', mix(info.color, '#000000', 0.4), false);
      if (bob) put(buf, X + 3, Y, '✦', '#FFFFFF');
    }
  }

  // Player trail (a fading glow where the spark just was).
  const trail = trails.get(s) ?? [];
  trails.set(s, trail);

  // Lighting: the spark is a warm light source, every bug glows in its own color.
  const showBugs = !over && !(s.phase === 'dying' && s.phaseT > 600) && !(s.phase === 'clear' && s.phaseT > 500);
  const rx = S === 1 ? 6 : 12;
  const ry = S === 1 ? 3.2 : 5.5;
  if (showBugs)
    for (const b of s.bugs) {
      if (b.state === 'eyes' || b.state === 'entering') continue;
      const q = bugPos(s, b, S);
      const c = b.frightened && s.frightT > 0 ? FRIGHT : BUGS[b.id]!.color;
      light(buf, q.col + tw / 2 - 0.5, q.row + (S - 1) / 2, c, rx * 0.65, ry * 0.7, 0.1, mazeRows);
    }
  if (!over) {
    const p = s.player;
    const moving = p.moving && s.phase === 'play' && s.freezeT <= 0;
    const q = s.phase === 'dying' ? { col: p.x * tw, row: p.y * S } : actorPos(S, p.x, p.y, p.dir, p.acc, moving);
    const dying = s.phase === 'dying';
    const amt = dying ? Math.max(0, 0.3 * (1 - s.phaseT / DYING_MS)) : fright ? 0.2 : 0.14;
    const c = dying ? '#FF5A3C' : fright ? mix(SPARK, DEBUGGER_B, 0.45) : SPARK;
    light(buf, q.col + tw / 2 - 0.5, q.row + (S - 1) / 2, c, rx * (dying ? 1.3 : 1), ry * (dying ? 1.3 : 1), amt, mazeRows);
  }

  // Bugs.
  if (showBugs) for (const b of s.bugs) drawBug(buf, s, b, S);

  // Player.
  if (!over) drawPlayer(buf, s, S, trail);

  if (s.phase === 'ready') {
    const label = ' READY! ';
    const f = m.feature;
    const col = f.x * tw + Math.floor(tw / 2) - Math.floor(label.length / 2);
    const lit = Math.floor(s.phaseT / 90);
    const row = f.y * S + (S > 1 ? 1 : 0);
    [...label].forEach((ch, i) =>
      put(buf, col + i, row, ch, i <= lit ? mix(READY, '#FFFFFF', i === lit % 12 ? 0.6 : 0) : BG, true, i <= lit ? mix(BG, READY, 0.18) : undefined),
    );
  }

  // Score pop-ups float up and fade.
  for (const p of s.popups) {
    const age = t - p.born;
    const label = ` ${p.text} `;
    const col = p.x * tw + Math.floor(tw / 2) - Math.floor(label.length / 2);
    const rise = Math.min(S, Math.floor(age / 350));
    const row = Math.max(0, p.y * S - rise);
    const fade = p.t < 300 ? 0.5 : 0;
    text(buf, Math.max(0, Math.min(cols - label.length, col)), row, label, mix('#14101C', BG, fade), true, mix(p.color, BG, fade));
  }

  drawStatus(buf, s, mazeRows, view.compact);

  // Screen-wide flashes: the Debugger kicking in, a squash, a death.
  const sinceFright = s.frightTotal - s.frightT;
  if (s.frightT > 0 && sinceFright < 220) wash(buf, mazeRows, DEBUGGER_A, 0.16 * (1 - sinceFright / 220));
  if (s.freezeT > 300) wash(buf, mazeRows, '#FFFFFF', 0.06);
  if (s.phase === 'dying' && s.phaseT < 500) wash(buf, mazeRows, '#FF3355', 0.12 * (1 - s.phaseT / 500));

  if (!over && view.paused) drawPaused(buf, mazeRows, t);
  return buf;
}

function wash(buf: Buf, rows: number, color: string, amount: number): void {
  for (let y = 0; y < rows; y++) {
    const r = buf[y]!;
    for (let x = 0; x < r.length; x++) r[x] = { ...r[x]!, bg: mix(r[x]!.bg ?? BG, color, amount) };
  }
}

function drawDebugger(buf: Buf, s: State, X: number, Y: number, S: number): void {
  const t = s.time;
  const on = s.phase !== 'play' || Math.floor(t / 260) % 3 !== 0;
  const c = on ? mix(DEBUGGER_A, DEBUGGER_B, (Math.sin(t / 180) + 1) / 2) : mix(DEBUGGER_A, BG, 0.5);
  const halo = mix(BG, DEBUGGER_A, on ? 0.16 : 0.06);
  if (S === 1) {
    put(buf, X, Y, '●', c, true, halo);
    tint(buf, X + 1, Y, DEBUGGER_A, on ? 0.1 : 0.04);
    tint(buf, X - 1, Y, DEBUGGER_A, on ? 0.1 : 0.04);
    return;
  }
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) tint(buf, X + i, Y + j, DEBUGGER_A, on ? 0.14 : 0.05);
  if (on) {
    put(buf, X, Y, '▗', c, true);
    put(buf, X + 1, Y, '█', c, true);
    put(buf, X + 2, Y, '█', mix(c, DEBUGGER_A, 0.4), true);
    put(buf, X + 3, Y, '▖', mix(c, DEBUGGER_A, 0.4), true);
    put(buf, X, Y + 1, '▝', mix(c, DEBUGGER_A, 0.5), true);
    put(buf, X + 1, Y + 1, '█', mix(c, DEBUGGER_A, 0.4), true);
    put(buf, X + 2, Y + 1, '█', mix(c, DEBUGGER_A, 0.7), true);
    put(buf, X + 3, Y + 1, '▘', mix(c, DEBUGGER_A, 0.7), true);
    put(buf, X + 1, Y, '▀', '#FFFFFF', true, c);
  } else {
    put(buf, X + 1, Y, '▄', c);
    put(buf, X + 2, Y, '▄', c);
    put(buf, X + 1, Y + 1, '▀', c);
    put(buf, X + 2, Y + 1, '▀', c);
  }
}

/** Screen position of an actor's top-left cell, sliding smoothly between tiles. */
function actorPos(S: number, x: number, y: number, dir: Dir, acc: number, moving: boolean): { col: number; row: number } {
  const [dx, dy] = VEC[dir];
  const tw = S * 2;
  if (!moving) return { col: x * tw, row: y * S };
  const k = Math.max(0, Math.min(0.999, acc));
  return { col: x * tw + dx * Math.floor(k * tw), row: y * S + dy * Math.floor(k * S) };
}

function drawPlayer(buf: Buf, s: State, S: number, trail: { col: number; row: number }[]): void {
  const p = s.player;
  const t = s.time;
  const tw = S * 2;
  if (s.phase === 'dying') {
    trail.length = 0;
    const X = p.x * tw;
    const Y = p.y * S;
    const k = s.phaseT - 600;
    if (k < 0) {
      // Frozen for a beat, flickering.
      const hot = Math.floor(s.phaseT / 80) % 2 === 0;
      if (S === 1) put(buf, X, Y, '✻', hot ? SPARK_HOT : SPARK, true);
      else drawSprite(buf, X, Y, SPARK_SPRITES[0]!, hot ? SPARK_HOT : SPARK, SPARK_HOT);
      return;
    }
    const span = DYING_MS - 900;
    const fade = Math.min(1, k / span);
    if (S === 1) {
      const n = DEATH_FRAMES.length;
      const i = Math.min(n - 1, Math.floor((k / span) * n));
      put(buf, X, Y, DEATH_FRAMES[i]!, mix(SPARK_HOT, SPARK, fade), true);
    } else {
      const i = Math.min(BURST.length - 1, Math.floor(fade * BURST.length));
      if (fade < 1) drawSprite(buf, X, Y, BURST[i]!, mix(SPARK_HOT, SPARK, fade), mix(SPARK_HOT, BG, fade));
    }
    // Sparks flying out in four directions.
    if (k < span) {
      const r = 1 + Math.floor((k / span) * 4);
      const sc = mix(SPARK_HOT, BG, fade);
      const glyph = fade < 0.5 ? '✦' : '·';
      const spark = (x: number, y: number) => {
        const c = s.maze.tiles[y]?.[x];
        if (c !== undefined && c !== '#' && c !== '-') put(buf, x * tw + (S > 1 ? 1 : 0), y * S, glyph, sc, true);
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
  // Trail: remember the last few distinct positions.
  const last = trail[trail.length - 1];
  if (!last || last.col !== pos.col || last.row !== pos.row) {
    trail.push(pos);
    if (trail.length > 5) trail.shift();
  }
  const fright = s.frightT > 0;
  trail.slice(0, -1).forEach((q, i, arr) => {
    const a = ((i + 1) / (arr.length + 1)) * (fright ? 0.28 : 0.16);
    for (let dx = 0; dx < tw; dx++) for (let dy = 0; dy < S; dy++) tint(buf, q.col + dx, q.row + dy, fright ? DEBUGGER_A : SPARK, a);
  });
  let fg = SPARK;
  if (fright) fg = Math.floor(t / 140) % 2 === 0 ? SPARK_HOT : '#FFB27E';
  if (s.phase === 'clear') fg = mix(SPARK, '#FFFFFF', (Math.sin(t / 90) + 1) / 3);
  if (S === 1) {
    const glyph = moving ? SPARK_FRAMES[Math.floor(t / 70) % SPARK_FRAMES.length]! : '✻';
    put(buf, pos.col, pos.row, glyph, fg, true, mix(buf[pos.row]?.[pos.col]?.bg ?? BG, SPARK, 0.32));
    // Keep the cell after the star blank: some fonts draw these symbols wider than one cell.
    put(buf, pos.col + 1, pos.row, ' ', fg, false, mix(buf[pos.row]?.[pos.col + 1]?.bg ?? BG, SPARK, 0.2));
    return;
  }
  const f = moving || s.phase === 'clear' ? Math.floor(t / 80) % SPARK_SPRITES.length : 0;
  drawSprite(buf, pos.col, pos.row, SPARK_SPRITES[f]!, fg, fright ? '#FFFFFF' : SPARK_HOT);
}

/** Draw a 4×2 quadrant sprite; the middle two columns use the `core` color. */
function drawSprite(buf: Buf, X: number, Y: number, spr: string[][], fg: string, core: string): void {
  spr.forEach((line, r) =>
    line.forEach((ch, c) => {
      if (ch === ' ') return;
      put(buf, X + c, Y + r, ch, c === 1 || c === 2 ? core : fg, true);
    }),
  );
}

/** Screen position of a bug's top-left cell (nest bugs bob up and down). */
function bugPos(s: State, b: Bug, S: number): { col: number; row: number } {
  const moving = s.phase === 'play' && s.freezeT <= 0;
  if (b.state === 'house') {
    const bob = Math.floor(s.time / 300 + b.id) % 2;
    return S === 1 ? { col: b.x * 2 + bob - (b.x > s.maze.door.x ? 1 : 0), row: b.y } : { col: b.x * 4, row: b.y * 2 - bob };
  }
  return actorPos(S, b.x, b.y, b.dir, b.acc, moving);
}

function drawBug(buf: Buf, s: State, b: Bug, S: number): void {
  const t = s.time;
  const info = BUGS[b.id]!;
  const tw = S * 2;
  const { col, row } = bugPos(s, b, S);
  const [ddx] = VEC[b.dir];

  if (b.state === 'eyes' || b.state === 'entering') {
    if (S === 1) {
      put(buf, col, row, '•', CREAM, true, '#2A2840');
      put(buf, col + 1, row, '•', CREAM, true, '#2A2840');
    } else {
      put(buf, col + 1, row, ddx < 0 ? '▌' : ddx > 0 ? '▐' : '▄', PUPIL, true, '#FFFFFF');
      put(buf, col + 2, row, ddx < 0 ? '▌' : ddx > 0 ? '▐' : '▄', PUPIL, true, '#FFFFFF');
    }
    return;
  }
  let body = info.color;
  let scared = false;
  if (b.frightened && s.frightT > 0) {
    scared = true;
    const ending = s.frightT < Math.min(2000, s.frightTotal * 0.4);
    body = ending && Math.floor(t / 180) % 2 === 0 ? FRIGHT_END : FRIGHT;
  } else if (b.id === 3 && b.state === 'active' && s.phase === 'play') {
    // The Heisenbug flickers when you get close: observe it and it starts to vanish.
    const d2 = (b.x - s.player.x) ** 2 + (b.y - s.player.y) ** 2;
    if (d2 <= 36 && Math.floor(t / 110) % 3 === 0) body = mix(body, BG, 0.6);
  }
  const wig = Math.floor(t / (scared ? 90 : 150) + b.id) % 2;
  if (S === 1) {
    // Two cells of body color with eyes; frightened bugs look worried.
    const face = scared ? (body === FRIGHT_END ? '#C4283F' : FRIGHT_FACE) : '#FFFFFF';
    const eyes = scared ? ['•', '•'] : ddx < 0 ? ['•', '·'] : ddx > 0 ? ['·', '•'] : ['•', '•'];
    put(buf, col, row, eyes[0]!, face, true, body);
    put(buf, col + 1, row, eyes[1]!, face, true, body);
    return;
  }
  // 4×2: rounded body, two big eyes on top, wiggling feet.
  put(buf, col, row, '▟', body, true);
  put(buf, col + 3, row, '▙', body, true);
  if (scared) {
    const face = body === FRIGHT_END ? '#C4283F' : FRIGHT_FACE;
    put(buf, col + 1, row, '•', face, true, body);
    put(buf, col + 2, row, '•', face, true, body);
    const mouth = wig ? ['▚', '▞', '▚', '▞'] : ['▞', '▚', '▞', '▚'];
    mouth.forEach((ch, i) => put(buf, col + i, row + 1, ch, face, true, body));
    return;
  }
  const pupil = ddx < 0 ? '▌' : ddx > 0 ? '▐' : b.dir === 'up' ? '▀' : '▄';
  put(buf, col + 1, row, pupil, PUPIL, true, '#FFFFFF');
  put(buf, col + 2, row, pupil, PUPIL, true, '#FFFFFF');
  const feet = wig ? ['█', '▛', '▜', '█'] : ['▛', '█', '█', '▜'];
  const shade = mix(body, '#000000', 0.18);
  feet.forEach((ch, i) => put(buf, col + i, row + 1, ch, i === 0 || i === 3 ? shade : body, true));
}

function drawStatus(buf: Buf, s: State, row: number, compact: boolean): void {
  const cols = buf[0]!.length;
  if (compact) {
    // Lives on the left.
    for (let i = 0; i < Math.min(s.lives, 6); i++) put(buf, i * 2, row, '✻', LIFE, true);
    if (s.lives > 6) text(buf, 12, row, `+${s.lives - 6}`, LIFE);
    // Collected bonus items on the right.
    const got = s.collected.slice(-7);
    got.forEach((k, i) => {
      const info = BONUSES[k]!;
      put(buf, cols - (got.length - i) * 2 + 1, row, info.glyph, info.color, true);
    });
  }

  // Centre: level banner, Debugger meter or squash chain.
  let msg = '';
  let color = CREAM;
  let bg: string | undefined;
  if (s.phase === 'ready') msg = `LEVEL ${s.level} · ${s.maze.def.name}`;
  else if (s.phase === 'clear') {
    msg = ` ✦ LEVEL ${s.level} CLEAR! ✦ `;
    color = '#1A1410';
    bg = mix(READY, '#FFFFFF', (Math.sin(s.time / 120) + 1) / 3);
  } else if (s.phase === 'dying') {
    msg = s.lives > 1 ? 'SQUASHED BY A BUG' : 'LAST LIFE LOST';
    color = '#FF6B7A';
  } else if (s.frightT > 0) {
    const n = 12;
    const filled = Math.ceil((s.frightT / s.frightTotal) * n);
    const ending = s.frightT < 2000 && Math.floor(s.time / 180) % 2 === 0;
    msg = ` DEBUGGER ${'▰'.repeat(filled)}${'▱'.repeat(n - filled)} `;
    color = ending ? '#1A1410' : '#08262B';
    bg = ending ? FRIGHT_END : DEBUGGER_A;
    if (s.chain > 0) msg += ` x${2 ** Math.min(s.chain, 3)} `;
  }
  if (msg) text(buf, Math.floor((cols - [...msg].length) / 2), row, msg, color, true, bg);
}

/** The pause card: the maze dims behind a rounded card with a big block-letter title. */
function drawPaused(buf: Buf, rows: number, t: number): void {
  const cols = buf[0]!.length;
  wash(buf, rows, '#000000', 0.55);
  for (let y = 0; y < rows; y++) for (const c of buf[y]!) if (c.fg) c.fg = mix(c.fg, BG, 0.5);
  const title = miniLines('PAUSED');
  const tw = title[0]!.length;
  const big = rows >= 13 && cols >= tw + 8;
  const width = Math.min(cols - 2, Math.max(34, tw + 10));
  const h = big ? 10 : 7;
  const top = Math.max(0, Math.floor((rows - h) / 2));
  const left = Math.floor((cols - width) / 2);
  card(buf, left, top, width, h, READY, PANEL_BG);
  let y = top + 2;
  if (big) {
    const x0 = left + Math.floor((width - tw) / 2);
    const shine = Math.floor(t / 40) % (tw + 30) - 10;
    title.forEach((line, r) =>
      [...line].forEach((ch, i) => {
        if (ch === ' ') return;
        let c = mix(READY, SPARK, i / Math.max(1, tw - 1));
        if (Math.abs(i - r * 2 - shine) < 3) c = mix(c, '#FFFFFF', 0.6);
        put(buf, x0 + i, y + r, ch, c, true, PANEL_BG);
      }),
    );
    y += 4;
  } else {
    const l = 'P A U S E D';
    text(buf, left + Math.floor((width - l.length) / 2), y, l, READY, true, PANEL_BG);
    y += 2;
  }
  const sub = 'the bugs will wait';
  text(buf, left + Math.floor((width - sub.length) / 2), y, sub, '#C9C0B4', false, PANEL_BG);
  // Keycaps.
  const keys: [string, string][] = [
    ['p', 'resume'],
    ['q', 'menu'],
  ];
  const kw = keys.reduce((a, [k, l], i) => a + k.length + 3 + l.length + (i ? 3 : 0), 0);
  let x = left + Math.floor((width - kw) / 2);
  for (const [k, l] of keys) {
    text(buf, x, top + h - 2, ` ${k} `, CREAM, true, '#3D3028');
    text(buf, x + k.length + 3, top + h - 2, l, '#C9C0B4', false, PANEL_BG);
    x += k.length + 3 + l.length + 3;
  }
}

/** A filled rounded card with a bright top-left edge, a darker bottom-right edge and a drop shadow. */
export function card(buf: Buf, left: number, top: number, width: number, h: number, edge: string, bg: string): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < width; x++) {
      const edgeY = y === 0 || y === h - 1;
      const edgeX = x === 0 || x === width - 1;
      let ch = ' ';
      if (edgeY && edgeX) ch = y === 0 ? (x === 0 ? '╭' : '╮') : x === 0 ? '╰' : '╯';
      else if (edgeY) ch = '─';
      else if (edgeX) ch = '│';
      const lit = y === 0 || x === 0;
      put(buf, left + x, top + y, ch, lit ? edge : mix(edge, bg, 0.45), false, bg);
    }
  }
  for (let y = 1; y <= h; y++) {
    const r = buf[top + y];
    const c = r?.[left + width];
    if (r && c) r[left + width] = { ...c, bg: mix(c.bg ?? BG, '#000000', 0.5) };
  }
  const r = buf[top + h];
  if (r) for (let x = 1; x <= width; x++) if (r[left + x]) r[left + x] = { ...r[left + x]!, bg: mix(r[left + x]!.bg ?? BG, '#000000', 0.5) };
}

export { fmt };
