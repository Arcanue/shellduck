/**
 * Merge Up board drawing. The board is painted into a pixel framebuffer with twice the vertical
 * resolution of the terminal (packed 0xRRGGBB numbers, -1 = transparent), then folded into
 * half-block cells. Glyph sparkles and small-tile labels are laid over the cells afterwards.
 */
import { blockLines, miniLines } from '../../ui/BlockFont.js';
import type { Cell } from '../../ui/Grid.js';
import { SIZE, type Board, type Dir } from './logic.js';

type RGB = number;
const NONE = -1;

// ── color helpers ───────────────────────────────────────────────────────────────

export function lerp(a: RGB, b: RGB, t: number): RGB {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const r = (ar + (((b >> 16) & 255) - ar) * t) | 0;
  const g = (ag + (((b >> 8) & 255) - ag) * t) | 0;
  const bl = (ab + ((b & 255) - ab) * t) | 0;
  return (r << 16) | (g << 8) | bl;
}
const lighten = (c: RGB, t: number) => lerp(c, 0xffffff, t);
const darken = (c: RGB, t: number) => lerp(c, 0x000000, t);

const HEX = new Map<number, string>();
export function hex(c: RGB): string {
  let s = HEX.get(c);
  if (s === undefined) {
    s = `#${c.toString(16).padStart(6, '0')}`;
    if (HEX.size > 40000) HEX.clear();
    HEX.set(c, s);
  }
  return s;
}
const num = (h: string): RGB => parseInt(h.slice(1), 16);

export const PARTY: RGB[] = [0xff5c57, 0xff9f43, 0xffe066, 0x5fd97a, 0x5ee0d6, 0x6c9bff, 0xc792ea, 0xff8fc8];

// ── tile palette ────────────────────────────────────────────────────────────────

export interface TileStyle {
  base: RGB;
  /** Label color. */
  ink: RGB;
  /** Tiles from 128 up glow and shine. */
  glow: number;
}

// Cream and sand, a hot ember ramp, molten gold, then neon pink, violet and rainbow gold.
const TILES: Record<number, TileStyle> = {
  2: { base: 0xf6eee0, ink: 0x6b5444, glow: 0 },
  4: { base: 0xf3dcae, ink: 0x6b4a32, glow: 0 },
  8: { base: 0xffad66, ink: 0xfffaf2, glow: 0 },
  16: { base: 0xff8c42, ink: 0xfffaf2, glow: 0 },
  32: { base: 0xff6a4a, ink: 0xfffaf2, glow: 0 },
  64: { base: 0xec4436, ink: 0xfffaf2, glow: 0.15 },
  128: { base: 0xf5c84c, ink: 0x3a2200, glow: 0.45 },
  256: { base: 0xffb21f, ink: 0x3a2200, glow: 0.6 },
  512: { base: 0xff4f9a, ink: 0xfff6fb, glow: 0.75 },
  1024: { base: 0xa45cff, ink: 0xfff8e0, glow: 0.9 },
  2048: { base: 0xffd84a, ink: 0x2b1600, glow: 1 },
  4096: { base: 0x3fd9cc, ink: 0x06302c, glow: 1 },
  8192: { base: 0x5b8cff, ink: 0xffffff, glow: 1 },
};
export const tileStyle = (v: number): TileStyle => TILES[v] ?? { base: 0x7fe0ff, ink: 0x062030, glow: 1 };
export const tileHex = (v: number): [bg: string, fg: string] => {
  const s = tileStyle(v);
  return [hex(s.base), hex(s.ink)];
};

const BOARD_TOP = 0x3a2d26;
const BOARD_BOT = 0x221a16;
const RIM_A = 0xf4b392;
const RIM_B = 0xb05a36;
const RIM_DARK = 0x0d0a08;
const SLOT = 0x1a1411;
const SLOT_TOP = 0x0d0a08;
const SLOT_LIP = 0x46382f;

// ── geometry ────────────────────────────────────────────────────────────────────

export interface Geo {
  /** Tile width in columns and height in pixel rows. */
  tw: number;
  th: number;
  padX: number;
  padY: number;
  gapX: number;
  gapY: number;
  /** Buffer width in columns, height in pixels and rows. */
  w: number;
  hPx: number;
  rows: number;
}

/** Board geometry for tiles `tw` columns wide and `rows` terminal rows tall. */
export function geometry(tw: number, rows: number): Geo {
  const th = rows * 2;
  const padX = 2;
  const padY = 2;
  const gapX = tw >= 10 ? 2 : 1;
  const gapY = 2;
  const w = padX * 2 + SIZE * tw + (SIZE - 1) * gapX;
  const hPx = padY * 2 + SIZE * th + (SIZE - 1) * gapY;
  return { tw, th, padX, padY, gapX, gapY, w, hPx, rows: hPx / 2 };
}

const tileX = (g: Geo, c: number) => g.padX + c * (g.tw + g.gapX);
const tileY = (g: Geo, r: number) => g.padY + r * (g.th + g.gapY);

// ── slide tracking (display only; mirrors logic.slideLine) ───────────────────────

export interface Track {
  from: [number, number];
  to: [number, number];
  v: number;
}

function lineCells(k: number, dir: Dir): [number, number][] {
  const idx = Array.from({ length: SIZE }, (_, i) => i);
  switch (dir) {
    case 'left':
      return idx.map((i) => [k, i]);
    case 'right':
      return idx.map((i) => [k, SIZE - 1 - i]);
    case 'up':
      return idx.map((i) => [i, k]);
    case 'down':
      return idx.map((i) => [SIZE - 1 - i, k]);
  }
}

/** Where every tile of `board` travels when it slides toward `dir`. */
export function tracksFor(board: Board, dir: Dir): Track[] {
  const out: Track[] = [];
  for (let k = 0; k < SIZE; k++) {
    const cells = lineCells(k, dir);
    const tiles = cells.filter(([r, c]) => board[r]![c]! !== 0);
    let p = 0;
    for (let i = 0; i < tiles.length; i++) {
      const [r, c] = tiles[i]!;
      const v = board[r]![c]!;
      const to = cells[p]!;
      out.push({ from: [r, c], to, v });
      if (i + 1 < tiles.length && board[tiles[i + 1]![0]]![tiles[i + 1]![1]] === v) {
        out.push({ from: tiles[i + 1]!, to, v });
        i++;
      }
      p++;
    }
  }
  return out;
}

// ── framebuffer ─────────────────────────────────────────────────────────────────

interface FB {
  w: number;
  h: number;
  px: Int32Array;
}

function set(f: FB, x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= f.w || y >= f.h) return;
  f.px[y * f.w + x] = c;
}

function blend(f: FB, x: number, y: number, c: RGB, t: number): void {
  if (x < 0 || y < 0 || x >= f.w || y >= f.h || t <= 0) return;
  const i = y * f.w + x;
  const cur = f.px[i]!;
  if (cur === NONE) return;
  f.px[i] = lerp(cur, c, t);
}

interface Bitmap {
  w: number;
  h: number;
  bits: Uint8Array;
}

const BITMAPS = new Map<string, Bitmap>();
/** The shared block fonts as pixels: big glyph cells are 1×2 px, mini half blocks 1×1 px. */
function bitmap(text: string, mini: boolean): Bitmap {
  const key = `${mini ? 'm' : 'b'}${text}`;
  const hit = BITMAPS.get(key);
  if (hit) return hit;
  const lines = (mini ? miniLines(text) : blockLines(text)).map((l) => [...l]);
  const w = lines[0]!.length;
  const h = lines.length * 2;
  const bits = new Uint8Array(w * h);
  lines.forEach((line, r) =>
    line.forEach((ch, x) => {
      if (ch === '█' || ch === '▀') bits[r * 2 * w + x] = 1;
      if (ch === '█' || ch === '▄') bits[(r * 2 + 1) * w + x] = 1;
    }),
  );
  const bm = { w, h, bits };
  BITMAPS.set(key, bm);
  return bm;
}
// Bold 5×7 pixel digits for roomy tiles (two-pixel strokes read well at any terminal font).
const DIGITS: Record<string, string[]> = {
  '0': [' ### ', '## ##', '## ##', '## ##', '## ##', '## ##', ' ### '],
  '1': [' ### ', '#### ', '  ## ', '  ## ', '  ## ', '  ## ', '#####'],
  '2': [' ### ', '## ##', '   ##', '  ## ', ' ##  ', '##   ', '#####'],
  '3': ['#### ', '   ##', '   ##', ' ### ', '   ##', '   ##', '#### '],
  '4': ['   ##', '  ###', ' ####', '## ##', '#####', '   ##', '   ##'],
  '5': ['#####', '##   ', '#### ', '   ##', '   ##', '## ##', ' ### '],
  '6': [' ### ', '##   ', '#### ', '## ##', '## ##', '## ##', ' ### '],
  '7': ['#####', '   ##', '  ## ', '  ## ', ' ##  ', ' ##  ', ' ##  '],
  '8': [' ### ', '## ##', '## ##', ' ### ', '## ##', '## ##', ' ### '],
  '9': [' ### ', '## ##', '## ##', '## ##', ' ####', '   ##', ' ### '],
};

function digitBitmap(text: string): Bitmap {
  const key = `d${text}`;
  const hit = BITMAPS.get(key);
  if (hit) return hit;
  const chars = [...text];
  const w = chars.length * 6 - 1;
  const h = 7;
  const bits = new Uint8Array(w * h);
  chars.forEach((ch, i) =>
    (DIGITS[ch] ?? DIGITS['0']!).forEach((line, y) => [...line].forEach((p, x) => p === '#' && (bits[y * w + i * 6 + x] = 1))),
  );
  const bm = { w, h, bits };
  BITMAPS.set(key, bm);
  return bm;
}

/** A bitmap scaled up k× in both directions. */
function scaled(bm: Bitmap, k: number): Bitmap {
  if (k <= 1) return bm;
  const w = bm.w * k;
  const h = bm.h * k;
  const bits = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bits[y * w + x] = bm.bits[Math.floor(y / k) * bm.w + Math.floor(x / k)]!;
  return { w, h, bits };
}

const on = (bm: Bitmap, x: number, y: number) => x >= 0 && y >= 0 && x < bm.w && y < bm.h && bm.bits[y * bm.w + x] === 1;

/** Glyph pixels with a soft drop shadow one pixel down (and an optional dark outline). */
function paintBitmap(f: FB, x0: number, y0: number, bm: Bitmap, color: (x: number, y: number) => RGB, shadow: RGB, outline?: RGB): void {
  if (outline !== undefined)
    for (let y = -1; y <= bm.h; y++)
      for (let x = -1; x <= bm.w; x++) {
        if (on(bm, x, y)) continue;
        if (on(bm, x - 1, y) || on(bm, x + 1, y) || on(bm, x, y - 1) || on(bm, x, y + 1)) blend(f, x0 + x, y0 + y, outline, 0.85);
      }
  for (let y = 0; y < bm.h; y++)
    for (let x = 0; x < bm.w; x++) if (on(bm, x, y) && !on(bm, x, y + 1)) blend(f, x0 + x, y0 + y + 1, shadow, 0.7);
  for (let y = 0; y < bm.h; y++) for (let x = 0; x < bm.w; x++) if (on(bm, x, y)) set(f, x0 + x, y0 + y, color(x, y));
}

// ── tiles ───────────────────────────────────────────────────────────────────────

interface TileFx {
  /** 0..1 white flash. */
  flash?: number;
  /** Shine streak position along the tile diagonal, or undefined. */
  shine?: number;
  /** Rainbow edge phase for 2048+. */
  rainbow?: number;
  label?: boolean;
}

interface Label {
  x: number;
  row: number;
  text: string;
  fg: string;
  bg: string;
}

function paintTile(f: FB, x0: number, y0: number, w: number, h: number, v: number, fx: TileFx, labels: Label[]): void {
  const st = tileStyle(v);
  const base = st.base;
  const top = lighten(base, 0.2);
  const bot = darken(base, 0.1);
  // Drop shadow on the board below and to the right.
  for (let x = 1; x <= w; x++) blend(f, x0 + x, y0 + h, 0x000000, 0.45);
  for (let y = 1; y < h; y++) blend(f, x0 + w, y0 + y, 0x000000, 0.3);
  const flash = fx.flash ?? 0;
  for (let y = 0; y < h; y++) {
    const t = h > 1 ? y / (h - 1) : 0;
    for (let x = 0; x < w; x++) {
      const corner = (x === 0 || x === w - 1) && (y === 0 || y === h - 1);
      if (corner && w >= 4 && h >= 4) continue;
      let c = lerp(top, bot, t);
      if (y === 0) c = lighten(base, 0.5);
      else if (y === h - 1) c = darken(base, 0.4);
      else if (y === h - 2 && h >= 6) c = darken(base, 0.22);
      if (x === 0 && y > 0 && y < h - 1) c = lighten(c, 0.18);
      else if (x === w - 1 && y > 0 && y < h - 1) c = darken(c, 0.18);
      if (fx.rainbow !== undefined && (x === 0 || x === w - 1 || y === 0 || y === h - 1)) {
        const k = (x + y + fx.rainbow) / 3;
        c = lerp(c, PARTY[Math.floor(k) % PARTY.length]!, 0.75);
      }
      if (fx.shine !== undefined && y > 0 && y < h - 1) {
        const d = Math.abs(x - (h - y) * 0.9 - fx.shine);
        if (d < 1.6) c = lighten(c, 0.45 * (1 - d / 1.6));
      }
      if (flash > 0) c = lighten(c, flash);
      set(f, x0 + x, y0 + y, c);
    }
  }
  if (fx.label === false) return;
  const label = String(v);
  const inkC = lerp(st.ink, 0xffffff, flash * 0.6);
  const shadowC = luminance(base) > 0.6 ? lighten(base, 0.55) : darken(base, 0.5);
  const big = digitBitmap(label);
  const mini = bitmap(label, true);
  const room = (bm: Bitmap, margin: number) => bm.w <= w - margin && bm.h + 3 <= h;
  const bm = room(big, label.length >= 3 ? 4 : 2) ? big : room(mini, 2) ? mini : null;
  if (bm) {
    const bx = x0 + Math.floor((w - bm.w) / 2);
    const by = y0 + Math.floor((h - 1 - bm.h) / 2);
    paintBitmap(f, bx, by, bm, (_x, y) => (y === 0 ? lighten(inkC, 0.15) : inkC), shadowC);
  } else {
    // Too small for pixel digits: a bold text label on the tile's mid color.
    const rows = Math.floor(h / 2);
    const row = Math.floor((y0 + (rows > 1 ? Math.floor((rows - 1) / 2) * 2 : 0)) / 2);
    const s = label;
    labels.push({ x: x0 + Math.floor((w - s.length) / 2), row, text: s, fg: hex(inkC), bg: hex(lerp(top, bot, 0.4)) });
  }
}

function luminance(c: RGB): number {
  return (0.299 * ((c >> 16) & 255) + 0.587 * ((c >> 8) & 255) + 0.114 * (c & 255)) / 255;
}

// ── the board ───────────────────────────────────────────────────────────────────

export interface Anim {
  at: number;
  tracks: Track[];
  /** Board indexes (r * SIZE + c) of freshly merged tiles. */
  merged: number[];
  spawns: number[];
  /** Board flash color when a new top tile appeared, else -1. */
  big: RGB;
}

export const SLIDE_MS = 105;
export const POP_MS = 190;
export const SPAWN_MS = 170;
const SPARK_MS = 520;
const WAVE_MS = 380;

const easeOut = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

export interface DrawOpts {
  board: Board;
  geo: Geo;
  anim: Anim;
  now: number;
  /** Intro overlay (before the first move). */
  intro: boolean;
  /** Dim the board (e.g. behind a card). */
  dim?: number;
}

export function drawBoard({ board, geo: g, anim, now, intro, dim = 0 }: DrawOpts): Cell[][] {
  const f: FB = { w: g.w, h: g.hPx, px: new Int32Array(g.w * g.hPx) };
  const age = now - anim.at;
  const sliding = age < SLIDE_MS && anim.tracks.length > 0;
  const after = sliding ? -1 : age - (anim.tracks.length ? SLIDE_MS : 0);
  const bigFlash = anim.big >= 0 && after >= 0 && after < 420 ? 1 - after / 420 : 0;
  const breathe = (Math.sin(now / 420) + 1) / 2;

  // Board body: a raised slab with a lit top rim and a deep bottom edge.
  for (let y = 0; y < g.hPx; y++) {
    const t = y / Math.max(1, g.hPx - 1);
    for (let x = 0; x < g.w; x++) {
      const corner = (x === 0 || x === g.w - 1) && (y === 0 || y === g.hPx - 1);
      if (corner) {
        f.px[y * g.w + x] = NONE;
        continue;
      }
      // A faint warm vignette: brighter in the upper middle.
      const vx = Math.abs(x / Math.max(1, g.w - 1) - 0.5) * 2;
      let c = lerp(lerp(BOARD_TOP, BOARD_BOT, t), BOARD_BOT, vx * vx * 0.6);
      // Lit rim: a warm gradient along the top edge fading down the sides.
      const rim = lerp(RIM_A, RIM_B, x / Math.max(1, g.w - 1));
      if (y === 0) c = rim;
      else if (y === 1) c = lerp(rim, c, 0.55);
      else if (y === g.hPx - 1) c = RIM_DARK;
      else if (y === g.hPx - 2) c = lerp(c, RIM_DARK, 0.5);
      else if (x === 0) c = lerp(lerp(RIM_A, c, 0.35), RIM_DARK, t * 0.9);
      else if (x === g.w - 1) c = lerp(lerp(RIM_B, c, 0.4), RIM_DARK, t * 0.9);
      if (bigFlash > 0 && (y === 0 || y === g.hPx - 1 || x === 0 || x === g.w - 1)) c = lerp(c, anim.big, bigFlash);
      f.px[y * g.w + x] = c;
    }
  }

  // Recessed empty slots.
  for (let r = 0; r < SIZE; r++)
    for (let c = 0; c < SIZE; c++) {
      const x0 = tileX(g, c);
      const y0 = tileY(g, r);
      for (let y = 0; y < g.th; y++)
        for (let x = 0; x < g.tw; x++) {
          const corner = (x === 0 || x === g.tw - 1) && (y === 0 || y === g.th - 1);
          if (corner && g.tw >= 4 && g.th >= 4) continue;
          let col = SLOT;
          if (y === 0) col = SLOT_TOP;
          else if (y === g.th - 1) col = SLOT_LIP;
          else if (x === 0) col = lerp(SLOT, SLOT_TOP, 0.6);
          set(f, x0 + x, y0 + y, col);
        }
    }

  // Halos under hot tiles (drawn first so tiles sit on top of their glow).
  if (!sliding)
    board.forEach((row, r) =>
      row.forEach((v, c) => {
        const st = tileStyle(v);
        if (!v || st.glow <= 0) return;
        const x0 = tileX(g, c);
        const y0 = tileY(g, r);
        const reachX = g.gapX + 1;
        const reachY = g.gapY + 2;
        const a = st.glow * (0.32 + 0.2 * breathe);
        for (let y = y0 - reachY; y < y0 + g.th + reachY; y++)
          for (let x = x0 - reachX; x < x0 + g.tw + reachX; x++) {
            const dx = x < x0 ? (x0 - x) / reachX : x >= x0 + g.tw ? (x - x0 - g.tw + 1) / reachX : 0;
            const dy = y < y0 ? (y0 - y) / reachY : y >= y0 + g.th ? (y - y0 - g.th + 1) / reachY : 0;
            const d = Math.max(dx, dy);
            if (d <= 0 || d > 1) continue;
            blend(f, x, y, st.base, a * (1 - d) * (1 - d));
          }
      }),
    );

  const labels: Label[] = [];
  const shineFor = (v: number, idx: number): number | undefined => {
    if (tileStyle(v).glow < 0.4) return undefined;
    const period = 2600;
    const p = ((now + idx * 330) % period) / period;
    return p < 0.4 ? -3 + (p / 0.4) * (g.tw + g.th + 6) : undefined;
  };
  const rainbowFor = (v: number) => (v >= 2048 ? Math.floor(now / 70) : undefined);

  if (sliding) {
    const k = easeOut(age / SLIDE_MS);
    // Tiles that stay put first, so movers pass over them.
    const ordered = [...anim.tracks].sort((a, b) => Number(a.from[0] !== a.to[0] || a.from[1] !== a.to[1]) - Number(b.from[0] !== b.to[0] || b.from[1] !== b.to[1]));
    for (const tr of ordered) {
      const x = Math.round(tileX(g, tr.from[1]) + (tileX(g, tr.to[1]) - tileX(g, tr.from[1])) * k);
      const y = Math.round(tileY(g, tr.from[0]) + (tileY(g, tr.to[0]) - tileY(g, tr.from[0])) * k);
      paintTile(f, x, y, g.tw, g.th, tr.v, { rainbow: rainbowFor(tr.v) }, labels);
    }
  } else {
    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++) {
        const v = board[r]![c]!;
        if (!v) continue;
        const idx = r * SIZE + c;
        let x0 = tileX(g, c);
        let y0 = tileY(g, r);
        let w = g.tw;
        let h = g.th;
        const fx: TileFx = { shine: shineFor(v, idx), rainbow: rainbowFor(v) };
        if (anim.merged.includes(idx) && after < POP_MS) {
          // Pop: bulge out over the gaps and flash white.
          const p = after / POP_MS;
          const e = Math.sin(p * Math.PI);
          const ex = Math.round(e * Math.min(g.gapX, 1));
          const ey = Math.round(e * 2);
          x0 -= ex;
          w += ex * 2;
          y0 -= ey;
          h += ey * 2;
          fx.flash = 0.75 * (1 - p);
        } else if (anim.spawns.includes(idx) && after < SPAWN_MS) {
          // Spawn: grow out of the slot.
          const s = 0.25 + 0.75 * easeOut(after / SPAWN_MS);
          const nw = Math.max(2, Math.round(g.tw * s));
          const nh = Math.max(2, Math.round(g.th * s));
          x0 += Math.floor((g.tw - nw) / 2);
          y0 += Math.floor((g.th - nh) / 2);
          w = nw;
          h = nh;
          fx.flash = 0.5 * (1 - after / SPAWN_MS);
          fx.label = s > 0.8;
        }
        paintTile(f, x0, y0, w, h, v, fx, labels);
      }

    // Shockwave rings around big merges.
    for (const idx of anim.merged) {
      if (after < 0 || after > WAVE_MS) continue;
      const v = board[Math.floor(idx / SIZE)]![idx % SIZE]!;
      if (v < 32) continue;
      const p = after / WAVE_MS;
      const x0 = tileX(g, idx % SIZE);
      const y0 = tileY(g, Math.floor(idx / SIZE));
      const rx = 1 + Math.round(p * (g.tw * 0.5));
      const ry = 1 + Math.round(p * g.th * 0.6);
      const col = lighten(tileStyle(v).base, 0.35);
      const a = 0.85 * (1 - p);
      for (let x = x0 - rx; x < x0 + g.tw + rx; x++) {
        blend(f, x, y0 - ry, col, a);
        blend(f, x, y0 + g.th - 1 + ry, col, a);
      }
      for (let y = y0 - ry; y < y0 + g.th + ry; y++) {
        blend(f, x0 - rx, y, col, a);
        blend(f, x0 + g.tw - 1 + rx, y, col, a);
      }
    }
  }

  if (bigFlash > 0) for (let i = 0; i < f.px.length; i++) if (f.px[i] !== NONE) f.px[i] = lerp(f.px[i]!, 0xfff6e0, bigFlash * 0.22);

  // Intro: veil the board and stamp the title on it.
  let introY = -1;
  if (intro || dim > 0) {
    const veil = intro ? 0.66 : dim;
    for (let i = 0; i < f.px.length; i++) if (f.px[i] !== NONE) f.px[i] = lerp(f.px[i]!, 0x0a0706, veil);
  }
  if (intro) {
    const bigT = bitmap('MERGE UP', false);
    const miniT = bitmap('MERGE UP', true);
    const huge = bigT.w * 2 <= g.w - 6 && g.hPx >= 56 ? scaled(bigT, 2) : null;
    const bm = huge ?? (bigT.w <= g.w - 4 && g.hPx >= 30 ? bigT : miniT.w <= g.w - 2 ? miniT : null);
    if (bm) {
      const x0 = Math.floor((g.w - bm.w) / 2);
      const y0 = Math.max(2, Math.floor(g.hPx * 0.3 - bm.h / 2)) & ~1;
      const shine = ((now / 28) % (bm.w + 40)) - 20;
      // Warm glow behind the title.
      for (let y = y0 - 4; y < y0 + bm.h + 4; y++)
        for (let x = x0 - 6; x < x0 + bm.w + 6; x++) {
          const dx = x < x0 ? (x0 - x) / 6 : x >= x0 + bm.w ? (x - x0 - bm.w + 1) / 6 : 0;
          const dy = y < y0 ? (y0 - y) / 4 : y >= y0 + bm.h ? (y - y0 - bm.h + 1) / 4 : 0;
          const d = Math.min(1, Math.hypot(dx, dy));
          blend(f, x, y, 0xff7a3a, 0.22 * (1 - d));
        }
      paintBitmap(
        f,
        x0,
        y0,
        bm,
        (x, y) => {
          let c = lerp(lerp(0xfff1c2, 0xffb85c, y / bm.h), lerp(0xffb06a, 0xff5f6d, y / bm.h), x / bm.w);
          const d = Math.abs(x - y - shine);
          if (d < 3) c = lighten(c, (3 - d) / 3.5);
          return c;
        },
        0x1a0d08,
        0x050302,
      );
      introY = (y0 + bm.h) / 2 + 2;
    } else introY = 1;
  }

  // ── fold pixels into cells ──
  const cells: Cell[][] = [];
  for (let row = 0; row < g.rows; row++) {
    const line: Cell[] = new Array(g.w);
    for (let x = 0; x < g.w; x++) {
      const a = f.px[row * 2 * g.w + x]!;
      const b = f.px[(row * 2 + 1) * g.w + x]!;
      if (a === NONE && b === NONE) line[x] = { ch: ' ' };
      else if (a === NONE) line[x] = { ch: '▄', fg: hex(b) };
      else if (b === NONE) line[x] = { ch: '▀', fg: hex(a) };
      else if (a === b) line[x] = { ch: ' ', bg: hex(a) };
      else line[x] = { ch: '▀', fg: hex(a), bg: hex(b) };
    }
    cells.push(line);
  }
  const bgOf = (x: number, row: number): string | undefined => {
    const c = cells[row]?.[x];
    if (!c) return undefined;
    if (c.ch === ' ') return c.bg;
    const lo = f.px[(row * 2 + 1) * g.w + x]!;
    const hi = f.px[row * 2 * g.w + x]!;
    return lo === NONE ? (hi === NONE ? undefined : hex(hi)) : hi === NONE ? hex(lo) : hex(lerp(hi, lo, 0.5));
  };
  const put = (x: number, row: number, ch: string, fg: string, bold = true, bg?: string) => {
    if (row < 0 || row >= g.rows || x < 0 || x >= g.w) return;
    cells[row]![x] = { ch, fg, bg: bg ?? bgOf(x, row), bold };
  };

  if (!intro)
    for (const l of labels) {
      if (dim > 0) continue;
      [...l.text].forEach((ch, i) => put(l.x + i, l.row, ch, l.fg, true, l.bg));
    }

  // Sparks fly out of fresh merges (safe single-width glyphs only).
  if (!sliding && after >= 0 && after < SPARK_MS && !intro)
    for (const idx of anim.merged) {
      const v = board[Math.floor(idx / SIZE)]![idx % SIZE]!;
      const st = tileStyle(v);
      const cx = tileX(g, idx % SIZE) + g.tw / 2;
      const cy = (tileY(g, Math.floor(idx / SIZE)) + g.th / 2) / 2;
      const p = after / SPARK_MS;
      const n = v >= 64 ? 8 : 6;
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2 + idx * 0.7;
        const dist = 0.6 + easeOut(p) * (g.tw * 0.5 + 2);
        const x = Math.round(cx + Math.cos(ang) * dist);
        const row = Math.round(cy + Math.sin(ang) * dist * 0.45);
        const bg = bgOf(x, row);
        if (!bg) continue;
        const col = v >= 128 ? PARTY[(i + idx) % PARTY.length]! : lighten(st.base, 0.5);
        const glyph = p < 0.35 ? '✦' : p < 0.7 ? '•' : '·';
        put(x, row, glyph, hex(lerp(num(bg), col, 1 - p * 0.7)));
      }
    }

  if (intro && introY >= 0) {
    const chip = (row: number, parts: [string, string, string?][]) => {
      const len = parts.reduce((n, [s]) => n + [...s].length, 0);
      let x = Math.floor((g.w - len) / 2);
      for (const [s, fg, bg] of parts) for (const ch of s) put(x++, row, ch, fg, true, bg);
    };
    const r1 = Math.min(g.rows - 3, introY);
    const pulseOn = Math.floor(now / 450) % 2 === 0;
    if (g.w >= 30) chip(r1, [['slide', '#FAF6EE'], [' · ', '#A39A8F'], ['merge', '#FFAD66'], [' · ', '#A39A8F'], ['climb', '#FF4F9A']]);
    const keyRow = r1 + (g.w >= 30 ? 2 : 0);
    const kb = '#3D3028';
    chip(keyRow, [
      [' ← ', '#FAF6EE', kb],
      [' ', '#FAF6EE', undefined],
      [' ↑ ', '#FAF6EE', kb],
      [' ', '#FAF6EE', undefined],
      [' ↓ ', '#FAF6EE', kb],
      [' ', '#FAF6EE', undefined],
      [' → ', '#FAF6EE', kb],
      ['  to start', pulseOn ? '#FFC857' : '#FAF6EE', undefined],
    ]);
    // The goal by its colour, not by its number: as a word in a sentence the number is another
    // game's name (BORROWED_NAME_PATTERN, CL-09). The tiles themselves still count up to it.
    if (keyRow + 2 < g.rows - 1) chip(keyRow + 2, [['equal tiles merge · reach the ', '#C9C0B4', undefined], ['gold tile', '#FFD84A', undefined]]);
  }

  return cells;
}

/** Final-board thumbnail rows for the result card: 4 rows of colored number chips. */
export function thumbnail(board: Board, cw = 5): { text: string; bg: string; fg: string }[][] {
  return board.map((row) =>
    row.map((v) => {
      if (!v) return { text: '·'.padStart(Math.ceil(cw / 2)).padEnd(cw), bg: '#1B1613', fg: '#5E5650' };
      const [bg, fg] = tileHex(v);
      const s = String(v);
      const left = Math.floor((cw - s.length) / 2);
      return { text: (' '.repeat(Math.max(0, left)) + s).padEnd(cw).slice(0, cw), bg, fg };
    }),
  );
}
