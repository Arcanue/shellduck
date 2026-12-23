/**
 * Four in a Row board as a pixel canvas: each terminal cell is two square pixels (▀ with fg = top,
 * bg = bottom), so discs are real shaded circles sitting in round holes of a blue board.
 */
import type { Cell } from '../../ui/Grid.js';
import { colors, mix, shade, tint } from '../../ui/theme.js';
import { COLS, ROWS, type Board } from './logic.js';

export const DISC: Record<1 | 2, string> = { 1: '#FFCF33', 2: '#F2603A' };
export const BOARD = '#2458D6';
const BOARD_HI = '#4A7BF0';
const BOARD_LO = '#173C9E';
const HOLE = '#0C1638';
const HOLE_LIP = '#07102A';
const STAND = '#102C78';

/** Pixel size of one board cell: `cw` columns wide, `ph` pixels (half rows) tall. */
export interface CellSize {
  cw: number;
  ph: number;
}
export const SIZES: CellSize[] = [
  { cw: 11, ph: 10 },
  { cw: 9, ph: 8 },
  { cw: 7, ph: 6 },
  { cw: 6, ph: 4 },
];
/** Board columns: 7 cells plus a one-pixel rim each side. */
export const boardCols = (s: CellSize) => COLS * s.cw + 2;
/** Terminal lines: hover zone + 6 rows + the stand/number line. */
export const boardLines = (s: CellSize) => (s.ph / 2) * (ROWS + 1) + 1;

export interface View {
  board: Board;
  size: CellSize;
  /** Column the hover disc sits over (and the colour), or null. `bob` is a 0..1 bounce. */
  hover: { col: number; player: 1 | 2; dim?: boolean } | null;
  /** Ghost disc in the hole the hover disc would land in. */
  ghost: { col: number; row: number; player: 1 | 2 } | null;
  /** A disc in flight: row as a float (-1 = hover zone). */
  falling: { col: number; row: number; player: 1 | 2 } | null;
  /** Winning cells, glowing. */
  win: Set<number>;
  /** The most recently dropped disc (small marker). */
  last: number | null;
  /** Highlighted column number in the stand. */
  cursorCol: number | null;
  frame: number;
  /** The disc that just landed and how long ago (ms): drives the bounce and shockwave. */
  landed?: { i: number; ms: number } | null;
  /** Ms since the game ended with a win (the beam grows across the line). */
  winMs?: number;
  /** Board full, nobody won. */
  draw?: boolean;
  /** Ms clock for the slow glint that sweeps across the board face. */
  clock?: number;
}

const SHADOW = '#07090F';

/** Colour of a disc pixel at offset (dx, dy) from the disc centre, or null if outside. */
function discPixel(dx: number, dy: number, r: number, base: string, glow = 0): string | null {
  const d = Math.hypot(dx, dy);
  if (d > r) return null;
  // Top-lit body gradient, a darker rim (lit on the upper left), a pressed inner ring and a gloss spot.
  let c = mix(tint(base, 0.12), shade(base, 0.18), (dy / r + 1) / 2);
  if (d > r - 1) c = dx + dy < -r * 0.5 ? tint(base, 0.2) : shade(base, 0.32);
  else if (r >= 3.5 && Math.abs(d - r * 0.55) < 0.5) c = shade(c, 0.12);
  if (d <= r - 1 && dx + dy < -r * 0.7) c = tint(base, 0.45);
  if (r >= 3.5 && Math.hypot(dx + r * 0.42, dy + r * 0.42) < 0.75) c = tint(base, 0.8); // specular
  if (glow) c = mix(c, '#FFFFFF', glow);
  return c;
}

export function renderBoard(v: View): Cell[][] {
  const { cw, ph } = v.size;
  const W = boardCols(v.size);
  const top = ph; // hover zone height in pixels
  const H = top + ROWS * ph;
  const px: string[][] = Array.from({ length: H }, () => Array<string | undefined>(W).fill(undefined) as string[]);
  // Small cells: a 2-4-2 disc sitting high in a 4-pixel cell, leaving a board gap below it.
  const r = ph >= 6 ? Math.min(cw, ph) / 2 - 0.9 : 1.6;
  const cyOff = ph >= 6 ? ph / 2 : ph / 2 - 0.5;
  const holeMask: boolean[][] = Array.from({ length: H }, () => Array<boolean>(W).fill(false));
  const glow = (Math.sin(v.frame * 0.55) + 1) / 2;

  // Board body with bevel: lighter top rim, darker bottom rim, a top-lit gradient, the cursor column
  // lit a touch, and a slow diagonal glint sweeping across the plastic every few seconds.
  const clock = v.clock ?? 0;
  const glintAt = ((clock / 12) % (W + H + 260)) - 40;
  const face = v.draw ? mix(BOARD, colors.warning, 0.18 + 0.12 * glow) : BOARD;
  for (let y = top; y < H; y++)
    for (let x = 0; x < W; x++) {
      const col = Math.floor((x - 1) / cw);
      const t = (y - top) / (H - top);
      let c = mix(mix(face, BOARD_HI, 0.22), mix(face, BOARD_LO, 0.4), t);
      if (v.cursorCol !== null && col === v.cursorCol && x > 0 && x < W - 1) c = mix(c, BOARD_HI, 0.4);
      const g = x + (y - top) * 0.8 - glintAt;
      if (g >= 0 && g < 4) c = mix(c, '#FFFFFF', g < 1 || g >= 3 ? 0.08 : 0.16);
      if (y === top) c = tint(BOARD_HI, 0.15);
      else if (y === top + 1) c = mix(c, BOARD_HI, 0.5);
      else if (y === H - 1) c = BOARD_LO;
      else if (x === 0) c = mix(c, BOARD_HI, 0.5);
      else if (x === W - 1) c = BOARD_LO;
      px[y]![x] = c;
    }

  // Shockwave ring around a disc that just landed.
  if (v.landed && v.landed.ms < 520) {
    const lr = Math.floor(v.landed.i / COLS);
    const lc = v.landed.i % COLS;
    const cx = 1 + lc * cw + cw / 2;
    const cy = top + lr * ph + cyOff;
    const rad = r + 0.5 + (v.landed.ms / 520) * Math.max(3, cw * 0.55);
    const k = 0.55 * (1 - v.landed.ms / 520);
    for (let y = Math.max(top, Math.floor(cy - rad - 2)); y < Math.min(H, cy + rad + 2); y++)
      for (let x = Math.max(0, Math.floor(cx - rad - 2)); x < Math.min(W, cx + rad + 2); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (Math.abs(d - rad) < 0.9) px[y]![x] = mix(px[y]![x]!, '#FFFFFF', k);
      }
  }

  // Halo around winning discs, in a bright tint of the winner's colour.
  const winner = v.win.size ? (v.board[[...v.win][0]!] as 1 | 2) : 1;
  const halo = tint(DISC[winner] ?? colors.gold, 0.3);
  if (v.win.size)
    for (const i of v.win) {
      const row = Math.floor(i / COLS);
      const col = i % COLS;
      const cx = 1 + col * cw + cw / 2;
      const cy = top + row * ph + cyOff;
      for (let y = Math.floor(cy - ph / 2); y < cy + ph / 2; y++)
        for (let x = Math.floor(cx - cw / 2); x < cx + cw / 2; x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          if (d > r && d <= r + 1.3 && px[y]?.[x]) px[y]![x] = mix(px[y]![x]!, halo, 0.7 + 0.3 * glow);
        }
    }

  // Holes and discs.
  for (let row = 0; row < ROWS; row++)
    for (let col = 0; col < COLS; col++) {
      const i = row * COLS + col;
      const p = v.board[i] as 0 | 1 | 2;
      const x0 = 1 + col * cw;
      const y0 = top + row * ph;
      const isGhost = v.ghost && v.ghost.col === col && v.ghost.row === row;
      for (let y = 0; y < ph; y++)
        for (let x = 0; x < cw; x++) {
          const dx = x + 0.5 - cw / 2;
          const dy = y + 0.5 - cyOff;
          if (Math.hypot(dx, dy) > r) continue;
          holeMask[y0 + y]![x0 + x] = true;
          let c: string | null = null;
          if (p) {
            const fresh = v.landed && v.landed.i === i && v.landed.ms < 260 ? 0.55 * (1 - v.landed.ms / 260) : 0;
            c = discPixel(dx, dy, r, DISC[p], v.win.has(i) ? 0.15 + 0.35 * glow : fresh);
            if (c && v.win.size && !v.win.has(i) && (v.winMs ?? 0) > 400) c = mix(c, HOLE, 0.35);
          }
          else if (isGhost) {
            // Drop preview: a translucent ring of the player's colour.
            const d = Math.hypot(dx, dy);
            c = d > r - 1.1 ? mix(HOLE, DISC[v.ghost!.player], 0.55 + 0.25 * glow) : mix(HOLE, DISC[v.ghost!.player], 0.12);
          }
          // Recessed hole: dark upper lip in shadow, lower lip catching light.
          if (!c) c = dy < -r + 1.2 ? HOLE_LIP : dy > r - 1 && ph >= 6 ? mix(HOLE, BOARD_LO, 0.6) : HOLE;
          px[y0 + y]![x0 + x] = c;
        }
      // Last move: a small bright pip in the disc centre.
      if (p && v.last === i && !v.win.size && ph >= 6) {
        const cx = x0 + Math.floor(cw / 2);
        const cy = y0 + Math.floor(ph / 2);
        px[cy]![cx] = tint(DISC[p], 0.75);
      }
    }

  // Hover disc above the board (bobbing), and the falling disc, seen through the holes.
  const drawDisc = (col: number, yTop: number, color: string, onlyHoles: boolean) => {
    const x0 = 1 + col * cw;
    for (let y = 0; y < ph; y++)
      for (let x = 0; x < cw; x++) {
        const Y = Math.round(yTop) + y;
        if (Y < 0 || Y >= H) continue;
        const c = discPixel(x + 0.5 - cw / 2, y + 0.5 - cyOff, r, color);
        if (!c) continue;
        if (Y >= top && onlyHoles && !holeMask[Y]![x0 + x]) continue;
        px[Y]![x0 + x] = c;
      }
  };
  if (v.hover) {
    const bob = ph >= 6 ? Math.round((Math.sin(v.frame * 0.6) + 1) / 2) : 0;
    drawDisc(v.hover.col, -bob, v.hover.dim ? shade(DISC[v.hover.player], 0.45) : DISC[v.hover.player], false);
    // A little arrow under the hover disc pointing into the column.
  }
  if (v.falling) {
    // Motion trail: two fading echoes above the disc, then the disc itself.
    if (v.falling.row > 0) {
      drawDisc(v.falling.col, top + (v.falling.row - 0.7) * ph, mix(HOLE, DISC[v.falling.player], 0.25), true);
      drawDisc(v.falling.col, top + (v.falling.row - 0.35) * ph, mix(HOLE, DISC[v.falling.player], 0.5), true);
    }
    drawDisc(v.falling.col, top + v.falling.row * ph, DISC[v.falling.player], true);
  }

  // Winning beam: grows from one end of the line to the other, then shimmers.
  if (v.win.size >= 2) {
    const cells = [...v.win].sort((a, b) => a - b);
    const ctr = (i: number) => ({ x: 1 + (i % COLS) * cw + cw / 2, y: top + Math.floor(i / COLS) * ph + cyOff });
    const a = ctr(cells[0]!);
    const z = ctr(cells[cells.length - 1]!);
    const grow = Math.min(1, (v.winMs ?? 1000) / 600);
    const ex = a.x + (z.x - a.x) * grow;
    const ey = a.y + (z.y - a.y) * grow;
    const L2 = (ex - a.x) ** 2 + (ey - a.y) ** 2 || 1;
    const core = ph >= 8 ? 0.6 : 0.45;
    const beam = core + (ph >= 8 ? 1.1 : 0.7);
    const shine = (((v.winMs ?? 0) / 900) % 1.6) - 0.3;
    for (let y = top; y < H; y++)
      for (let x = 0; x < W; x++) {
        const u = Math.max(0, Math.min(1, ((x + 0.5 - a.x) * (ex - a.x) + (y + 0.5 - a.y) * (ey - a.y)) / L2));
        const d = Math.hypot(x + 0.5 - (a.x + (ex - a.x) * u), y + 0.5 - (a.y + (ey - a.y) * u));
        if (d > beam) continue;
        const hot = Math.abs(u - shine) < 0.1;
        px[y]![x] = d <= core ? (hot ? '#FFFFFF' : mix(tint(DISC[winner], 0.55), '#FFFFFF', 0.35 * glow)) : mix(px[y]![x]!, tint(DISC[winner], 0.4), 0.45 * (1 - (d - core) / (beam - core)));
      }
  }

  // Pixels → cells (transparent pixels show the terminal background).
  const out: Cell[][] = [];
  for (let y = 0; y < H; y += 2) {
    const a = px[y]!;
    const b = px[y + 1]!;
    out.push(
      a.map((t, x) => {
        const u = b[x];
        if (t === u) return t ? { ch: ' ', bg: t } : { ch: ' ' };
        if (!t) return { ch: '▄', fg: u };
        if (!u) return { ch: '▀', fg: t };
        return { ch: '▀', fg: t, bg: u };
      }),
    );
  }
  // Stand with column numbers.
  const stand: Cell[] = Array.from({ length: W + 2 }, (_, x) => (x === 0 || x === W + 1 ? { ch: '▀', fg: STAND } : { ch: ' ', bg: STAND }));
  for (let c = 0; c < COLS; c++) {
    const x = 1 + 1 + c * cw + Math.floor(cw / 2);
    const on = c === v.cursorCol;
    stand[x] = { ch: String(c + 1), fg: on ? '#1A1410' : colors.soft, bg: on ? DISC[1] : STAND, bold: true };
    if (on && cw >= 5) {
      stand[x - 1] = { ch: ' ', bg: DISC[1] };
      stand[x + 1] = { ch: ' ', bg: DISC[1] };
    }
  }
  const firstBoardLine = top / 2;
  return [
    ...out.map((row, y) => [{ ch: ' ' } as Cell, ...row, (y > firstBoardLine ? { ch: ' ', bg: SHADOW } : y === firstBoardLine ? { ch: '▄', fg: SHADOW } : { ch: ' ' }) as Cell]),
    stand,
  ];
}
