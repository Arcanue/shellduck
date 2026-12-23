/**
 * Tic-Tac-Toe board as a pixel canvas: every terminal cell holds two square pixels (a ▀ half block,
 * fg = top pixel, bg = bottom pixel). Marks are drawn from signed-distance shapes, so they are
 * smooth, beveled (lit from the top left), cast a soft shadow on raised tiles, and can be "drawn
 * in" stroke by stroke.
 */
import type { Cell } from '../../ui/Grid.js';
import { colors, mix, shade, tint } from '../../ui/theme.js';
import type { Board, Mark } from './logic.js';

export const MARK_COLOR: Record<Mark, string> = { X: '#6FC3FF', O: '#FF9A5C' };

const SLAB = '#16120F';
const SLAB_HI = '#3A2F28';
const TILE = '#3A2F28';
const SHADOW = '#0B0908';

const RIM = 2;
const GAP = 2;

/** Canvas size in pixels for tile size T (board + drop shadow, rounded to whole terminal rows). */
export function boardPixels(T: number): { w: number; h: number; shadow: number } {
  const shadow = T >= 10 ? 2 : 1;
  const b = 2 * RIM + 3 * T + 2 * GAP + shadow;
  return { w: b, h: b + (b % 2), shadow };
}
/** Board size in terminal columns / rows. */
export const boardCols = (T: number) => boardPixels(T).w;
export const boardRows = (T: number) => boardPixels(T).h / 2;

export interface View {
  board: Board;
  /** Tile size in pixels. */
  T: number;
  /** Cursor tile (human's turn) with a ghost of the human's mark, or null. */
  cursor: number | null;
  ghost: Mark | null;
  /** The newest mark and how many frames ago it was placed (drives the draw-in animation). */
  last: number;
  age: number;
  /** Winning line and frames since the win (drives the beam). */
  win: { line: readonly number[]; mark: Mark; age: number } | null;
  draw: boolean;
  /** A tile Claude is "looking at" while it thinks. */
  scan: number | null;
  /** Show tile numbers (1-9) in empty tiles. */
  numbers: boolean;
  frame: number;
}

type Sdf = (x: number, y: number) => number;

const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const vx = bx - ax;
  const vy = by - ay;
  const l2 = vx * vx + vy * vy;
  const u = l2 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
  return Math.hypot(px - (ax + vx * u), py - (ay + vy * u));
};

/** Signed distance of a mark centered at (cx, cy), drawn in up to `p` (0..1) of the way. */
function markSdf(m: Mark, cx: number, cy: number, T: number, p = 1): Sdf {
  const ht = Math.max(1.05, T * 0.085);
  if (m === 'X') {
    const a = T * 0.27;
    const k1 = Math.min(1, p * 2);
    const k2 = Math.max(0, Math.min(1, p * 2 - 1));
    return (x, y) => {
      let d = Infinity;
      if (k1 > 0) d = Math.min(d, segDist(x, y, cx - a, cy - a, cx - a + 2 * a * k1, cy - a + 2 * a * k1));
      if (k2 > 0) d = Math.min(d, segDist(x, y, cx + a, cy - a, cx + a - 2 * a * k2, cy - a + 2 * a * k2));
      return d - ht;
    };
  }
  const R = T * 0.29;
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    if (p < 1) {
      // Reveal clockwise from 12 o'clock.
      let th = Math.atan2(dx, -dy);
      if (th < 0) th += Math.PI * 2;
      if (th / (Math.PI * 2) > p) {
        // Round cap at the pen's tip so the stroke looks drawn, not clipped.
        const tip = p * Math.PI * 2;
        return Math.hypot(dx - Math.sin(tip) * R, dy + Math.cos(tip) * R) - ht;
      }
    }
    return Math.abs(Math.hypot(dx, dy) - R) - ht;
  };
}

const LX = -0.6;
const LY = -0.8;

/** Color of a beveled shape pixel: vertical gradient body, lit top-left edges, dark bottom-right edges. */
function shapeColor(sd: Sdf, x: number, y: number, base: string, top: number, T: number): string {
  const d = sd(x, y);
  const nx = sd(x + 1, y) - sd(x - 1, y);
  const ny = sd(x, y + 1) - sd(x, y - 1);
  const n = Math.hypot(nx, ny) || 1;
  const lit = (nx * LX + ny * LY) / n;
  let c = mix(tint(base, 0.3), shade(base, 0.12), Math.max(0, Math.min(1, (y - top) / T)));
  const edge = d > -1.1 ? 1 : 0.15;
  if (lit > 0) c = mix(c, '#FFFFFF', 0.55 * lit * edge);
  else c = mix(c, '#000000', 0.32 * -lit * edge);
  return c;
}

export function renderBoard(v: View): Cell[][] {
  const { T, frame: f } = v;
  const { w: W, h: H, shadow } = boardPixels(T);
  const B = W - shadow;
  const px: (string | undefined)[][] = Array.from({ length: H }, () => Array<string | undefined>(W).fill(undefined));
  const set = (x: number, y: number, c: string) => {
    if (y >= 0 && y < H && x >= 0 && x < W) px[y]![x] = c;
  };
  const pulse = (period: number) => (Math.sin((f / period) * Math.PI * 2) + 1) / 2;
  const winColor = v.win ? MARK_COLOR[v.win.mark] : colors.gold;

  // Drop shadow of the slab, then the slab with a lit top/left rim.
  for (let y = shadow; y < B + shadow; y++) for (let x = shadow; x < B + shadow; x++) set(x, y, SHADOW);
  for (let y = 0; y < B; y++)
    for (let x = 0; x < B; x++) {
      let c = SLAB;
      if (y === 0 || x === 0) c = SLAB_HI;
      else if (y === B - 1 || x === B - 1) c = shade(SLAB, 0.35);
      else if (v.win) c = mix(SLAB, winColor, 0.06 + 0.06 * pulse(12));
      set(x, y, c);
    }

  const tileOrigin = (i: number) => ({ x0: RIM + (i % 3) * (T + GAP), y0: RIM + Math.floor(i / 3) * (T + GAP) });
  const overlays: { x: number; y: number; ch: string; fg: string; bold?: boolean }[] = [];

  for (let i = 0; i < 9; i++) {
    const { x0, y0 } = tileOrigin(i);
    const cx = x0 + T / 2;
    const cy = y0 + T / 2;
    const mark = v.board[i];
    const inWin = !!v.win?.line.includes(i);
    const isCursor = v.cursor === i;
    const fresh = i === v.last && v.age < 9;

    // ---- tile face ----
    let face = TILE;
    if (mark) face = mix(TILE, MARK_COLOR[mark], 0.1);
    if (isCursor) face = mix(colors.surfaceHi, MARK_COLOR.X, 0.1 + 0.1 * pulse(14));
    if (v.scan === i) face = mix(TILE, colors.claude, 0.08 + 0.1 * pulse(8));
    if (inWin) face = mix(TILE, winColor, 0.08 + 0.12 * pulse(10));
    else if (v.win && v.win.age > 4) face = shade(face, 0.25);
    if (v.draw) face = mix(face, colors.warning, 0.06 + 0.08 * pulse(16));
    if (fresh && v.age >= 5) face = mix(face, '#FFFFFF', 0.25 * (1 - (v.age - 5) / 4));
    for (let y = 0; y < T; y++)
      for (let x = 0; x < T; x++) {
        let c = face;
        if (y === 0) c = tint(face, isCursor ? 0.3 : 0.16);
        else if (x === 0) c = tint(face, 0.07);
        else if (y === T - 1) c = shade(face, 0.5);
        else if (x === T - 1) c = shade(face, 0.3);
        else c = mix(face, shade(face, 0.18), y / T); // soft top-lit gradient
        set(x0 + x, y0 + y, c);
      }

    // ---- mark (with its shadow), ghost, or tile number ----
    const drawShape = (m: Mark, p: number, ghost: boolean) => {
      const sd = markSdf(m, cx, cy, T, p);
      const sx = T >= 12 ? 2 : 1;
      const sy = T >= 12 ? 2 : 1;
      const base = MARK_COLOR[m];
      const glow = inWin ? 0.5 + 0.5 * pulse(8) : 0;
      for (let y = 1; y < T - 1; y++)
        for (let x = 1; x < T - 1; x++) {
          const X = x0 + x + 0.5;
          const Y = y0 + y + 0.5;
          const d = sd(X, Y);
          let c = px[y0 + y]![x0 + x]!;
          if (ghost) {
            if (d < 0) c = mix(face, base, 0.18 + 0.14 * pulse(14));
          } else if (d < 0) {
            c = shapeColor(sd, X, Y, base, y0 + T * 0.2, T * 0.6);
            if (inWin) c = mix(c, '#FFFFFF', 0.05 + 0.2 * glow);
            if (v.win && !inWin && v.win.age > 4) c = mix(c, face, 0.55);
            if (fresh && v.age >= 4) c = mix(c, '#FFFFFF', 0.6 * Math.max(0, 1 - (v.age - 4) / 4));
          } else {
            if (sd(X - sx, Y - sy) < 0) c = shade(face, 0.45);
            if (inWin && d < 1.6) c = mix(c, tint(base, 0.2), 0.4 * (1 - d / 1.6) * (0.4 + 0.6 * glow));
          }
          px[y0 + y]![x0 + x] = c;
        }
    };
    if (mark) drawShape(mark, fresh ? Math.min(1, (v.age + 1) / 4) : 1, false);
    else if (isCursor && v.ghost) drawShape(v.ghost, 1, true);
    else if (v.numbers) {
      const row = Math.floor((y0 + Math.floor(T / 2)) / 2);
      overlays.push({ x: x0 + Math.floor(T / 2), y: row, ch: String(i + 1), fg: v.scan === i ? colors.claudeLight : colors.dim, bold: v.scan === i });
    }

    // Cursor: bright animated corner brackets. Scan: soft orange corners.
    if (isCursor || v.scan === i) {
      const c = isCursor ? mix(MARK_COLOR.X, '#FFFFFF', 0.25 + 0.5 * pulse(10)) : mix(face, colors.claude, 0.5 + 0.4 * pulse(8));
      const k = Math.max(2, Math.round(T / 4));
      for (let j = 0; j < k; j++)
        for (const [x, y] of [
          [j, 0],
          [0, j],
          [T - 1 - j, 0],
          [T - 1, j],
          [j, T - 1],
          [0, T - 1 - j],
          [T - 1 - j, T - 1],
          [T - 1, T - 1 - j],
        ] as const)
          set(x0 + x, y0 + y, c);
    }
  }

  // ---- winning beam: grows from the first to the last tile, then shimmers ----
  if (v.win) {
    const a = tileOrigin(v.win.line[0]!);
    const z = tileOrigin(v.win.line[2]!);
    const ax = a.x0 + T / 2;
    const ay = a.y0 + T / 2;
    const zx = z.x0 + T / 2;
    const zy = z.y0 + T / 2;
    const ext = 0.32;
    const sx = ax - (zx - ax) * ext * 0.5;
    const sy = ay - (zy - ay) * ext * 0.5;
    const grow = Math.min(1, (v.win.age + 1) / 5);
    const ex = sx + (zx - ax) * (1 + ext) * grow;
    const ey = sy + (zy - ay) * (1 + ext) * grow;
    const core = Math.max(0.6, T * 0.045);
    const halo = core + Math.max(1, T * 0.06);
    const shine = ((v.win.age * 0.07) % 1.6) - 0.3;
    const len = Math.hypot(ex - sx, ey - sy) || 1;
    for (let y = 0; y < B; y++)
      for (let x = 0; x < B; x++) {
        const d = segDist(x + 0.5, y + 0.5, sx, sy, ex, ey);
        if (d > halo) continue;
        const u = ((x + 0.5 - sx) * (ex - sx) + (y + 0.5 - sy) * (ey - sy)) / (len * len);
        const hot = Math.abs(u - shine) < 0.12 ? 1 : 0;
        const old = px[y]![x]!;
        if (d <= core) px[y]![x] = hot ? '#FFFFFF' : mix(tint(winColor, 0.75), '#FFFFFF', 0.3 * pulse(6));
        else px[y]![x] = mix(old, tint(winColor, 0.5), 0.6 * (1 - (d - core) / (halo - core)));
      }
  }

  // ---- pixels → cells ----
  const out: Cell[][] = [];
  for (let y = 0; y < H; y += 2) {
    const t = px[y]!;
    const b = px[y + 1]!;
    out.push(
      t.map((tc, x) => {
        const bc = b[x];
        if (tc === bc) return tc ? { ch: ' ', bg: tc } : { ch: ' ' };
        if (!tc) return { ch: '▄', fg: bc };
        if (!bc) return { ch: '▀', fg: tc };
        return { ch: '▀', fg: tc, bg: bc };
      }),
    );
  }
  for (const o of overlays) {
    const bg = px[o.y * 2]?.[o.x];
    if (bg && out[o.y]?.[o.x]) out[o.y]![o.x] = { ch: o.ch, fg: o.fg, bg, bold: o.bold };
  }
  return out;
}
