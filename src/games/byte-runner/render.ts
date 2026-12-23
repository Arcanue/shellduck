/**
 * Byte Runner drawing: builds a cell buffer for one frame (background, tiles, entities, hero,
 * particles). Pure functions over the game state; no React.
 *
 * The world is drawn at a horizontal scale `sc` (1 or 2 columns per tile). At scale 2 every tile is
 * a square-ish 2×1 block, so sprites get twice the detail and motion is smoother (half-tile steps).
 * Physics never sees the scale: it only changes how many tiles fit on screen.
 */
import type { Cell } from '../../ui/Grid.js';
import { mix } from '../../ui/theme.js';
import { bigLines, bigWidth } from './font.js';
import { THEMES, type Theme } from './levels.js';
import { firewallState, isSolid, tileAt, type Game, type World } from './logic.js';

export const HERO = { head: '#EAF2FF', eye: '#4FF0FF', body: '#5B8DEF', bodyDark: '#3B63C4', bodyLight: '#8FB4FF', visor: '#0B2140' };
export const BIT = '#7CFFB2';
export const CHIP = '#F2D45C';
const BUG = '#FFA94D';
const BUG_DARK = '#9A4214';
const FLY = '#D68CFF';
const FLY_DARK = '#7A3FA8';
const SPIKE = '#FF4D6A';

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  ch: string;
  fg: string;
  grav: number;
}

export interface Popup {
  x: number;
  y: number;
  text: string;
  fg: string;
  life: number;
  max: number;
  /** Draw on a solid chip (for big scores). */
  bg?: string;
}

/** Camera in screen units: `x` in columns (already multiplied by the scale), `y` in rows. */
export interface Cam {
  x: number;
  y: number;
  sc: number;
}

export type Pose = 'stand' | 'run' | 'rise' | 'fall' | 'squash' | 'tiny' | 'dot' | 'hidden';

export function hash(x: number, y: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

export function newBuffer(w: number, h: number): Cell[][] {
  return Array.from({ length: h }, () => Array.from({ length: w }, () => ({ ch: ' ' }) as Cell));
}

export function put(buf: Cell[][], x: number, y: number, cell: Cell): void {
  const row = buf[y];
  if (!row || x < 0 || x >= row.length) return;
  row[x] = cell;
}

/** Draw a glyph over whatever is there, keeping the existing background. */
export function over(buf: Cell[][], x: number, y: number, ch: string, fg: string, bold = false): void {
  const row = buf[y];
  if (!row || x < 0 || x >= row.length) return;
  row[x] = { ch, fg, bg: row[x]!.bg, bold };
}

/** Tint a cell's background (glow), keeping its glyph. */
function glow(buf: Cell[][], x: number, y: number, color: string, amount: number): void {
  const row = buf[y];
  if (!row || x < 0 || x >= row.length) return;
  const c = row[x]!;
  row[x] = { ...c, bg: mix(c.bg ?? '#000000', color, amount) };
}

export function text(buf: Cell[][], x: number, y: number, s: string, fg: string, bg?: string, bold = false): void {
  [...s].forEach((ch, i) => {
    const row = buf[y];
    if (!row || x + i < 0 || x + i >= row.length) return;
    row[x + i] = { ch, fg, bg: bg ?? row[x + i]!.bg, bold };
  });
}

export function centered(buf: Cell[][], y: number, s: string, fg: string, bg?: string, bold = false): void {
  const w = buf[0]?.length ?? 0;
  text(buf, Math.floor((w - [...s].length) / 2), y, s, fg, bg, bold);
}

/** Fill a rectangle's background. */
export function fill(buf: Cell[][], x: number, y: number, w: number, h: number, bg: string): void {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) put(buf, i, j, { ch: ' ', bg });
}

/** Big block letters with a horizontal gradient, an optional moving shine and drop shadow. */
export function big(
  buf: Cell[][],
  y: number,
  s: string,
  from: string,
  to: string,
  shine?: number,
  bg?: string,
  shadow?: string,
  x?: number,
): void {
  const lines = bigLines(s);
  const w = bigWidth(s);
  const x0 = x ?? Math.floor(((buf[0]?.length ?? 0) - w) / 2);
  if (shadow)
    lines.forEach((line, dy) =>
      [...line].forEach((ch, dx) => {
        if (ch === ' ') return;
        const row = buf[y + dy + 1];
        const cx = x0 + dx + 1;
        if (!row || cx < 0 || cx >= row.length) return;
        row[cx] = { ch: '█', fg: shadow, bg: row[cx]!.bg };
      }),
    );
  lines.forEach((line, dy) => {
    [...line].forEach((ch, dx) => {
      if (ch === ' ') return;
      let c = mix(from, to, w > 1 ? dx / (w - 1) : 0);
      if (dy === 0) c = mix(c, '#FFFFFF', 0.18);
      if (shine !== undefined) {
        const d = Math.abs(dx - dy * 2 - shine);
        if (d < 4) c = mix(c, '#FFFFFF', (4 - d) / 5);
      }
      const row = buf[y + dy];
      if (!row || x0 + dx < 0 || x0 + dx >= row.length) return;
      row[x0 + dx] = { ch, fg: c, bg: bg ?? row[x0 + dx]!.bg };
    });
  });
}

/** A filled card with a rounded border and an optional title chip in the top edge. */
export function panel(buf: Cell[][], x: number, y: number, w: number, h: number, border: string, bg: string, title?: string, border2 = border): void {
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const top = j === 0;
      const bot = j === h - 1;
      const left = i === 0;
      const right = i === w - 1;
      let ch = ' ';
      if (top && left) ch = '╭';
      else if (top && right) ch = '╮';
      else if (bot && left) ch = '╰';
      else if (bot && right) ch = '╯';
      else if (top || bot) ch = '─';
      else if (left || right) ch = '│';
      const edge = mix(border, border2, w > 1 ? i / (w - 1) : 0);
      put(buf, x + i, y + j, { ch, fg: top || left ? edge : mix(edge, bg, 0.35), bg });
    }
  // A soft drop shadow on the right and bottom edges.
  for (let j = 1; j <= h; j++) glow(buf, x + w, y + j, '#000000', 0.45);
  for (let i = 1; i < w; i++) glow(buf, x + i, y + h, '#000000', 0.45);
  if (title) {
    const t = ` ${title} `;
    text(buf, x + 2, y, t, '#10131C', border, true);
  }
}

/** A key drawn as a keycap chip, followed by its label. Returns the width used. */
export function keycap(buf: Cell[][], x: number, y: number, key: string, label: string, bg: string): number {
  const k = ` ${key} `;
  text(buf, x, y, k, '#FAF6EE', '#3D3028', true);
  text(buf, x + [...k].length + 1, y, label, '#C9C0B4', bg);
  return [...k].length + 1 + [...label].length;
}

/** Keycaps for a row of hints, centred. */
export function keycaps(buf: Cell[][], y: number, hints: [string, string][], bg: string): void {
  const W = buf[0]?.length ?? 0;
  const width = hints.reduce((a, [k, l], i) => a + k.length + 3 + l.length + (i ? 3 : 0), 0);
  let x = Math.floor((W - width) / 2);
  hints.forEach(([k, l]) => (x += keycap(buf, x, y, k, l, bg) + 3));
}

/**
 * A soft pool of light around a point, in 3 quantized rings (so neighbouring cells share colors
 * and the Grid can still merge them into runs). `rx`/`ry` are radii in cells.
 */
export function light(buf: Cell[][], cx: number, cy: number, color: string, rx: number, ry: number, amount: number): void {
  if (amount <= 0) return;
  for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(buf.length - 1, Math.ceil(cy + ry)); y++) {
    const row = buf[y]!;
    for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(row.length - 1, Math.ceil(cx + rx)); x++) {
      const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      if (d >= 1) continue;
      const k = Math.ceil((1 - Math.sqrt(d)) * 3) / 3;
      const c = row[x]!;
      row[x] = { ...c, bg: mix(c.bg ?? '#000000', color, amount * k) };
    }
  }
}

/** Dim everything (background and glyphs) toward black, e.g. behind a card. */
export function dim(buf: Cell[][], amount: number): void {
  if (amount <= 0) return;
  for (const row of buf)
    for (let i = 0; i < row.length; i++) {
      const c = row[i]!;
      row[i] = { ...c, bg: mix(c.bg ?? '#000000', '#000000', amount), fg: c.fg ? mix(c.fg, '#000000', amount * 0.8) : c.fg };
    }
}

/** Darken the outer columns and top rows a little: a cheap lens vignette that adds depth. */
export function vignette(buf: Cell[][]): void {
  const H = buf.length;
  const W = buf[0]?.length ?? 0;
  const steps = [0.3, 0.18, 0.08];
  for (let y = 0; y < H; y++) {
    const row = buf[y]!;
    for (let i = 0; i < steps.length; i++) {
      const a = Math.max(steps[i]!, y < steps.length ? steps[y]! : 0);
      for (const x of [i, W - 1 - i]) {
        const c = row[x];
        if (c) row[x] = { ...c, bg: mix(c.bg ?? '#000000', '#000000', a), fg: c.fg ? mix(c.fg, '#000000', a * 0.6) : c.fg };
      }
    }
    if (y < steps.length)
      for (let x = steps.length; x < W - steps.length; x++) {
        const c = row[x]!;
        row[x] = { ...c, bg: mix(c.bg ?? '#000000', '#000000', steps[y]! * 0.7) };
      }
  }
}

export function flash(buf: Cell[][], color: string, amount: number): void {
  if (amount <= 0) return;
  for (const row of buf)
    for (let i = 0; i < row.length; i++) {
      const c = row[i]!;
      row[i] = { ...c, bg: mix(c.bg ?? '#000000', color, amount), fg: c.fg ? mix(c.fg, '#FFFFFF', amount * 0.5) : c.fg };
    }
}

// ---------------------------------------------------------------- background

const skyCache = new Map<string, string[]>();
export function skyRows(th: Theme, h: number): string[] {
  const key = `${th.skyTop}${th.accent}${h}`;
  let rows = skyCache.get(key);
  if (!rows) {
    rows = Array.from({ length: h }, (_, y) => {
      const t = h > 1 ? y / (h - 1) : 0;
      const base = mix(th.skyTop, th.skyBottom, t);
      // A faint horizon glow in the level's accent color.
      return t > 0.55 ? mix(base, th.accent, (t - 0.55) * 0.12) : base;
    });
    skyCache.set(key, rows);
  }
  return rows;
}

/**
 * Parallax sky: twinkling stars, a far "circuit city" skyline, nearer server racks (or soft
 * clouds up in the cloud layer), drifting data rain and, in the firewall, rising embers.
 */
export function drawBackground(buf: Cell[][], th: Theme, camX: number, camY: number, frame: number, sc = 1): void {
  const h = buf.length;
  const w = buf[0]?.length ?? 0;
  const rowBg = skyRows(th, h);
  const starX = Math.floor(camX * 0.06);
  const starY = Math.floor(camY * 0.12);
  const cityX = Math.floor(camX * 0.16);
  const rackX = Math.floor(camX * 0.36);
  const cityW = 5 * sc;
  const rackW = 4 + 3 * sc;
  const cityMax = Math.max(4, Math.floor(h * 0.62));
  const rackMax = Math.max(3, Math.floor(h * 0.42));
  const cityCol = mix(th.far, th.skyBottom, 0.5);
  const cityTop = mix(cityCol, th.farLit[0]!, 0.12);
  const ember = th === THEMES.FIRE;
  for (let y = 0; y < h; y++) {
    const row = buf[y]!;
    const bg = rowBg[y]!;
    for (let x = 0; x < w; x++) {
      let cell: Cell = { ch: ' ', bg };
      const hs = hash(x + starX, y + starY);
      if (hs % 61 === 0) cell = { ch: '·', fg: th.star, bg };
      else if (hs % 211 === 1) cell = { ch: (frame + hs) % 90 < 70 ? '•' : '·', fg: mix(th.star, '#FFFFFF', 0.35), bg };
      else if (hs % 509 === 2) cell = { ch: (frame >> 3) % 4 === hs % 4 ? '✦' : '+', fg: mix(th.star, '#FFFFFF', 0.2), bg };
      if (th.backdrop === 'racks') {
        // Far skyline: tall towers with an antenna light on top.
        const cx = x + cityX;
        const b = Math.floor(cx / cityW);
        const col = ((cx % cityW) + cityW) % cityW;
        const tall = hash(b, 31) % 3 === 0;
        const height = 4 + (hash(b, 77) % cityMax) + (tall ? 3 : 0);
        const top = h - height;
        const towerW = cityW - 1 - (hash(b, 5) % 2);
        if (col < towerW && y >= top) {
          if (y === top) cell = { ch: '▄', fg: cityTop, bg };
          else if ((y - top) % 3 === 1 && col % 2 === 1 && hash(cx, y) % 4 === 0)
            cell = { ch: '▪', fg: mix(th.farLit[hash(cx, y) % th.farLit.length]!, cityCol, 0.6), bg: cityCol };
          else cell = { ch: ' ', bg: cityCol };
        } else if (tall && col === 1 && y === top - 1) {
          const on = (frame >> 3) % 4 !== 0;
          cell = { ch: '╻', fg: on ? mix('#FF6B6B', bg, 0.3) : mix('#FF6B6B', bg, 0.75), bg };
        }
        // Near layer: server racks with blinking lights.
        const sx = x + rackX;
        const rb = Math.floor(sx / rackW);
        const rc = ((sx % rackW) + rackW) % rackW;
        const rh = 3 + (hash(rb, 99) % rackMax);
        const rtop = h - rh;
        if (rc !== rackW - 1 && rc !== rackW - 2 + (sc === 1 ? 1 : 0) && y >= rtop) {
          const fb = mix(th.far, '#FFFFFF', 0.025);
          if (y === rtop) cell = { ch: '▄', fg: mix(th.far, '#FFFFFF', 0.08), bg };
          else if (rc === 0) cell = { ch: '▏', fg: mix(th.far, '#FFFFFF', 0.1), bg: fb };
          else if ((y - rtop) % 2 === 0) {
            const lh = hash(sx, y);
            if (lh % 3 === 0) {
              const lit = th.farLit[lh % th.farLit.length]!;
              const on = (Math.floor(frame / 6) + lh) % 13 !== 0;
              cell = { ch: '▪', fg: on ? mix(lit, th.far, 0.35) : mix(lit, th.far, 0.85), bg: fb };
            } else cell = { ch: '─', fg: mix(th.far, '#FFFFFF', 0.07), bg: fb };
          } else cell = { ch: ' ', bg: fb };
        }
        // Slow binary rain in the far sky.
        const rx = x + cityX;
        if (hash(rx, 5) % 23 === 0 && cell.ch === ' ' && cell.bg === bg) {
          const len = h + 10;
          const head = Math.floor(frame * 0.3 + (hash(rx, 9) % len)) % len;
          const d = head - y;
          if (d >= 0 && d < 5) cell = { ch: hash(rx, y + (frame >> 4)) % 2 ? '1' : '0', fg: mix(th.farLit[0]!, bg, 0.55 + d * 0.09), bg };
        }
      } else {
        // Two layers of soft clouds.
        for (const [layer, p, color] of [
          [1, 0.18, th.far],
          [2, 0.4, mix(th.far, th.skyBottom, 0.25)],
        ] as const) {
          const sx = (x + Math.floor(camX * p)) / sc;
          const S = 26;
          const ci = Math.floor(sx / S);
          for (let k = ci - 1; k <= ci + 1; k++) {
            const cx = k * S + (hash(k, layer) % 10);
            const cy = 2 + (hash(k, layer + 7) % Math.max(1, Math.floor(h * 0.65)));
            const rw = 5 + (hash(k, layer + 3) % 7);
            const rh = 1.1 + (hash(k, layer + 5) % 3) * 0.5;
            const d = ((sx - cx) / rw) ** 2 + ((y - cy) / rh) ** 2;
            const cc = layer === 1 ? color : mix(color, '#FFFFFF', 0.06);
            if (d < 1) cell = { ch: ' ', bg: y <= Math.floor(cy - rh) + 1 ? mix(cc, '#FFFFFF', 0.05) : cc };
            else if (d < 1.6 && y === Math.floor(cy - rh)) cell = { ch: '▄', fg: mix(cc, '#FFFFFF', 0.05), bg: cell.bg };
          }
        }
        // Slow data rain.
        const rx = x + Math.floor(camX * 0.25);
        if (hash(rx, 5) % 17 === 0) {
          const len = h + 8;
          const head = Math.floor(frame * 0.35 + (hash(rx, 9) % len)) % len;
          const d = head - y;
          if (d >= 0 && d < 4) cell = { ch: d === 0 ? '╎' : '│', fg: mix(th.farLit[0]!, cell.bg ?? bg, 0.45 + d * 0.13), bg: cell.bg };
        }
      }
      if (ember && cell.ch === ' ') {
        // Embers drifting up from the fire below.
        const ex = x + Math.floor(camX * 0.5);
        if (hash(ex, 17) % 29 === 0) {
          const len = h + 6;
          const py = len - 1 - ((Math.floor(frame * 0.4) + (hash(ex, 3) % len)) % len);
          if (py === y) cell = { ch: (frame + ex) % 8 < 4 ? '•' : '·', fg: mix('#FFB36B', cell.bg ?? bg, 0.35), bg: cell.bg };
        }
      }
      row[x] = cell;
    }
  }
}

// ---------------------------------------------------------------- tiles

function depthBelowSurface(w: World, x: number, y: number): number {
  let d = 0;
  while (d < 6 && isSolid(tileAt(w, x, y - d - 1))) d++;
  return d;
}

const openAt = (w: World, x: number, y: number) => {
  const t = tileAt(w, x, y);
  return !isSolid(t);
};

/** One screen cell of tile (wx, wy); `sub` is the column within the tile at scale `sc`. */
function tileCell(g: Game, th: Theme, wx: number, wy: number, sub: number, sc: number, frame: number, bg: string): Cell | null {
  const w = g.world;
  const t = tileAt(w, wx, wy);
  const wide = sc > 1;
  const edgeL = sub === 0;
  const edgeR = sub === sc - 1;
  switch (t) {
    case '#': {
      const d = depthBelowSurface(w, wx, wy);
      const base = mix(th.ground.bg, '#000000', Math.min(0.5, d * 0.08));
      if (d === 0) {
        // Glowing top edge with a bevel below; a bright notch where the trace meets an open edge.
        const lip = edgeL && openAt(w, wx - 1, wy) ? mix(th.ground.top, '#FFFFFF', 0.35) : edgeR && openAt(w, wx + 1, wy) ? mix(th.ground.top, '#000000', 0.2) : th.ground.top;
        return { ch: '▀', fg: lip, bg: wide ? mix(base, th.ground.top, 0.22) : base };
      }
      // Side bevels where the block faces open air.
      if (wide && edgeL && openAt(w, wx - 1, wy)) return { ch: '▌', fg: mix(base, th.ground.top, 0.18), bg: base };
      if (wide && edgeR && openAt(w, wx + 1, wy)) return { ch: '▐', fg: mix(base, '#000000', 0.3), bg: base };
      const hs = hash(wx, wy);
      if (hs % 31 === 0 && (!wide || sub === 0)) return { ch: wide ? '◉' : '•', fg: th.ground.via, bg: base };
      if (wide && hs % 31 === 0) return { ch: '─', fg: mix(th.ground.fg, base, Math.min(0.5, d * 0.06)), bg: base };
      const horiz = wy % 3 === 1 && hs % 7 !== 0;
      const vert = (wx + Math.floor(wy / 3) * 5) % 9 === 0 && (!wide || sub === 0);
      const ch = horiz && vert ? '┼' : horiz ? '─' : vert ? '│' : wide && hs % 97 === 5 && sub === 1 ? '▪' : ' ';
      const fg = ch === '▪' ? mix(th.ground.via, base, 0.4) : mix(th.ground.fg, base, Math.min(0.5, d * 0.06));
      return { ch, fg, bg: base };
    }
    case 'S': {
      const top = !isSolid(tileAt(w, wx, wy - 1));
      const { bg: rb, fg, led } = th.rack;
      if (top) return { ch: '▀', fg: mix(fg, '#FFFFFF', 0.35), bg: wide ? mix(rb, fg, 0.3) : rb };
      if (wide && edgeL && openAt(w, wx - 1, wy)) return { ch: '▌', fg: mix(rb, fg, 0.5), bg: rb };
      if (wy % 2 === 0) return { ch: '━', fg, bg: rb };
      const hs = hash(wx * 2 + sub, wy);
      if (hs % 3 === 0) {
        const on = (Math.floor(frame / 4) + hs) % 9 > 1;
        return { ch: '•', fg: on ? led[hs % led.length]! : mix(fg, rb, 0.5), bg: rb };
      }
      return { ch: wide ? '░' : '·', fg: mix(fg, rb, 0.45), bg: rb };
    }
    case '=': {
      const top = !isSolid(tileAt(w, wx, wy - 1));
      if (top) return { ch: '▀', fg: th.girder.top, bg: wide ? mix(th.girder.bg, th.girder.top, 0.2) : th.girder.bg };
      const k = (wx * sc + sub + wy) % 2;
      return { ch: k === 0 ? '╲' : '╱', fg: th.girder.fg, bg: th.girder.bg };
    }
    case '<':
    case '>': {
      const dir = t === '>' ? 1 : -1;
      const ph = Math.floor(g.t * 6 * sc);
      const m = (((wx * sc + sub - dir * ph) % (3 * sc)) + 3 * sc) % (3 * sc);
      return m === 0
        ? { ch: dir > 0 ? '▸' : '◂', fg: th.accent2, bg: mix(th.girder.bg, th.accent2, 0.15), bold: true }
        : { ch: '▀', fg: mix(th.girder.top, th.girder.bg, 0.3), bg: th.girder.bg };
    }
    case '-': {
      const pulse = (((wx * sc + sub + Math.floor(g.t * 14 * sc)) % (16 * sc)) + 16 * sc) % (16 * sc) < sc;
      const end = (edgeL && tileAt(w, wx - 1, wy) !== '-') || (edgeR && tileAt(w, wx + 1, wy) !== '-');
      return { ch: '▀', fg: pulse ? '#FFFFFF' : end ? mix(th.platform, '#FFFFFF', 0.3) : th.platform, bg };
    }
    case '^': {
      const hs = hash(wx * 7 + sub + Math.floor(frame / 2), wy);
      const glitch = hs % 23 === 0;
      return {
        ch: glitch ? '◆▴◢◣'[hs % 4]! : '▲',
        fg: glitch ? '#FF79F2' : mix(SPIKE, '#FF9AAE', (Math.sin(g.t * 6 + wx) + 1) / 4),
        bg: mix(bg, '#FF0040', 0.16),
      };
    }
    case '|': {
      const st = firewallState(g.t, wx);
      if (st === 'on') {
        const hs = hash(wx + frame * 13, wy + sub);
        const fg = mix('#FF5A2E', '#FFD04A', (hs % 100) / 100);
        if (wide) return { ch: edgeL ? '▐' : '▌', fg, bg: mix(bg, '#FF3000', 0.35) };
        return { ch: '█▓▒'[hs % 3]!, fg, bg: mix(bg, '#FF3000', 0.3) };
      }
      if (st === 'warn') {
        const fg = frame % 4 < 2 ? '#FF8A50' : mix(bg, '#FF5A2E', 0.3);
        return { ch: wide ? (edgeL ? '▕' : '▏') : '┊', fg, bg: wide ? mix(bg, '#FF5A2E', 0.08) : bg };
      }
      return { ch: wide ? (edgeL ? '▕' : '▏') : '┊', fg: mix(bg, '#FF5A2E', 0.2), bg };
    }
    case 's': {
      const last = w.springs.get(wy * w.w + wx);
      const squashed = last !== undefined && g.t - last < 0.18;
      return { ch: squashed ? '▂' : '═', fg: CHIP, bg: mix(bg, CHIP, 0.12), bold: true };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- world

export function drawWorld(buf: Cell[][], g: Game, cam: Cam, frame: number): void {
  const th = g.world.def.theme;
  const w = g.world;
  const sc = cam.sc;
  drawBackground(buf, th, cam.x, cam.y, frame, sc);
  const H = buf.length;
  const W = buf[0]?.length ?? 0;
  for (let y = 0; y < H; y++) {
    const wy = y + cam.y;
    if (wy < 0 || wy >= w.h) continue;
    const row = buf[y]!;
    for (let x = 0; x < W; x++) {
      const px = x + cam.x;
      const wx = Math.floor(px / sc);
      if (wx < 0 || wx >= w.w) continue;
      const c = tileCell(g, th, wx, wy, px - wx * sc, sc, frame, row[x]!.bg ?? th.skyTop);
      if (c) row[x] = c;
    }
  }
  const sx = (x: number) => Math.round(x * sc) - cam.x;

  // Moving platforms: a glowing slab with bright end caps.
  for (const pl of w.platforms) {
    const x0 = sx(pl.x);
    const y0 = Math.round(pl.y) - cam.y;
    const n = 4 * sc;
    for (let i = 0; i < n; i++) {
      const end = i === 0 || i === n - 1;
      const shine = (Math.floor(g.t * 10) + i) % (n + 6) === 0;
      put(buf, x0 + i, y0, { ch: '▀', fg: shine ? '#FFFFFF' : end ? th.accent : th.accent2, bg: mix(th.accent2, '#000000', 0.55), bold: true });
    }
    if (pl.kind === 'v') for (let i = 1; i < n - 1; i += 2 * sc) over(buf, x0 + i, y0 + 1, '╵', mix(th.accent, th.skyBottom, 0.4));
  }

  // Checkpoints: a flag pole; the flag is raised and waves once you pass it.
  for (const cp of w.checkpoints) {
    const x0 = sx(cp.x);
    const y0 = cp.y - cam.y;
    const pulse = (Math.sin(g.t * 6) + 1) / 2;
    const flagC = cp.active ? mix(th.accent2, '#FFFFFF', pulse * 0.3) : '#6B6B7B';
    over(buf, x0, y0, '┃', cp.active ? '#D8DEE9' : '#7A7A8A');
    over(buf, x0, y0 - 1, '┃', cp.active ? '#D8DEE9' : '#7A7A8A');
    over(buf, x0, y0 - 2, '•', cp.active ? mix(th.accent, '#FFFFFF', pulse * 0.6) : '#8A8A9A', true);
    if (sc > 1) {
      const wave = Math.floor(g.t * 6) % 2;
      const fy = cp.active ? y0 - 1 : y0;
      over(buf, x0 + 1, fy, '▀', flagC, true);
      over(buf, x0 + 2, fy, cp.active ? (wave ? '▀' : '▔') : '▘', flagC, true);
      if (cp.active) glow(buf, x0, y0 - 1, th.accent2, 0.12 + pulse * 0.1);
    } else over(buf, x0 + 1, y0 - 1, cp.active ? '▶' : '▸', flagC, cp.active);
  }

  // Pickups.
  for (const k of w.pickups) {
    if (k.taken) continue;
    const x0 = sx(k.x);
    const y0 = k.y - cam.y;
    if (k.kind === 'bit') drawBit(buf, x0, y0, k.x, k.y, frame, sc);
    else {
      const on = frame % 10 < 5;
      if (sc > 1) {
        put(buf, x0, y0, { ch: '+', fg: '#3A2A00', bg: on ? CHIP : '#FFE58A', bold: true });
        put(buf, x0 + 1, y0, { ch: '1', fg: '#3A2A00', bg: on ? CHIP : '#FFE58A', bold: true });
        glow(buf, x0 - 1, y0, CHIP, 0.2);
        glow(buf, x0 + 2, y0, CHIP, 0.2);
      } else over(buf, x0, y0, '▣', on ? CHIP : '#FFF3B0', true);
      const tw = (frame >> 2) % 8;
      if (tw === 0) over(buf, x0 + sc, y0 - 1, '✦', '#FFF3B0');
      if (tw === 4) over(buf, x0 - 1, y0 + 1, '·', '#FFF3B0');
      if (tw === 2) over(buf, x0 - 1, y0 - 1, '·', '#FFF3B0');
    }
  }

  drawPortal(buf, g, cam, frame);

  // Bugs.
  for (const e of w.enemies) {
    const x0 = sx(e.x);
    const y0 = Math.round(e.y) - cam.y;
    if (!e.alive) {
      if (e.deadT < 0.35) {
        const c = mix(e.kind === 'walker' ? BUG : FLY, '#FFFFFF', 0.3);
        for (let i = 0; i < 2 * sc; i++) over(buf, x0 + i, y0, '▁', c);
      }
      continue;
    }
    if (sc > 1) {
      light(buf, x0 + 1.5, y0, e.kind === 'walker' ? BUG : FLY, 4.5, 1.8, 0.14);
      if (e.kind === 'walker') walker2(buf, x0, y0, e.vx < 0, Math.floor(g.t * 8 + e.phase) % 2);
      else flyer2(buf, x0, y0, e.vx < 0, Math.floor(g.t * 10 + e.phase) % 2);
      continue;
    }
    if (e.kind === 'walker') {
      const f = Math.floor(g.t * 8 + e.phase) % 2;
      const left = e.vx < 0;
      const shell = { fg: BUG_DARK, bg: BUG };
      put(buf, x0, y0, left ? { ch: '•', fg: '#FFFFFF', bg: BUG, bold: true } : { ch: f ? '▖' : '▗', ...shell });
      put(buf, x0 + 1, y0, left ? { ch: f ? '▗' : '▖', ...shell } : { ch: '•', fg: '#FFFFFF', bg: BUG, bold: true });
    } else {
      const f = Math.floor(g.t * 10 + e.phase) % 2;
      over(buf, x0, y0, f ? '◥' : '◢', FLY, true);
      over(buf, x0 + 1, y0, f ? '◤' : '◣', FLY, true);
    }
  }
}

/** A bit: a spinning mint coin (face-on, then edge-on) with a shimmer sweeping along each row. */
function drawBit(buf: Cell[][], x0: number, y0: number, wx: number, wy: number, frame: number, sc: number): void {
  const v = (Math.floor(frame / 5) + wx * 2 + wy) % 8;
  const shine = (frame - wx * 2 + 400) % 48 < 3;
  const face = shine ? '#E8FFF2' : BIT;
  if (sc > 1) {
    glow(buf, x0 - 1, y0, BIT, 0.08);
    glow(buf, x0 + 2, y0, BIT, 0.08);
    const edge = v === 3;
    const half = v === 2 || v === 4;
    const l = edge ? '▕' : half ? '▐' : '▐';
    const r = edge ? '▏' : half ? '▏' : '▌';
    over(buf, x0, y0, l, face, true);
    over(buf, x0 + 1, y0, r, mix(face, '#2FBF71', 0.45), true);
  } else put(buf, x0, y0, { ch: v < 4 ? '1' : '0', fg: '#08301B', bg: face, bold: true });
}

/** HUD icon for a bit: a mint coin. */
export function bitIcon(buf: Cell[][], x: number, y: number, bg: string): void {
  put(buf, x, y, { ch: '▐', fg: BIT, bg, bold: true });
  put(buf, x + 1, y, { ch: '▌', fg: mix(BIT, '#2FBF71', 0.45), bg, bold: true });
}

/** HUD icon for a life: a tiny robot head (white face, cyan eye). */
export function lifeIcon(buf: Cell[][], x: number, y: number, bg: string, lost = false): void {
  put(buf, x, y, { ch: '▐', fg: lost ? '#4A4A55' : HERO.head, bg });
  put(buf, x + 1, y, lost ? { ch: '▌', fg: '#4A4A55', bg } : { ch: '•', fg: HERO.visor, bg: HERO.eye, bold: true });
}

export function walker2(buf: Cell[][], x0: number, y0: number, left: boolean, f: number): void {
  const shell = BUG;
  const eye: Cell = { ch: '•', fg: '#FFFFFF', bg: BUG_DARK, bold: true };
  const legA: Cell = { ch: f ? '▖' : '▗', fg: BUG_DARK, bg: shell };
  const legB: Cell = { ch: f ? '▗' : '▖', fg: BUG_DARK, bg: shell };
  const row = buf[y0];
  const back: Cell = { ch: left ? '▌' : '▐', fg: mix(shell, '#000000', 0.15), bg: row?.[left ? x0 + 3 : x0]?.bg };
  const cells = left ? [eye, legA, legB, back] : [back, legB, legA, eye];
  cells.forEach((c, i) => put(buf, x0 + i, y0, c));
  // Antennae.
  over(buf, left ? x0 : x0 + 3, y0 - 1, left ? '╲' : '╱', mix(BUG, '#FFFFFF', 0.2));
}

export function flyer2(buf: Cell[][], x0: number, y0: number, left: boolean, f: number): void {
  over(buf, x0, y0, f ? '◥' : '◢', mix(FLY, '#FFFFFF', 0.25), true);
  put(buf, x0 + 1, y0, left ? { ch: '•', fg: '#FFFFFF', bg: FLY_DARK, bold: true } : { ch: '▐', fg: FLY, bg: FLY_DARK });
  put(buf, x0 + 2, y0, left ? { ch: '▌', fg: FLY, bg: FLY_DARK } : { ch: '•', fg: '#FFFFFF', bg: FLY_DARK, bold: true });
  over(buf, x0 + 3, y0, f ? '◤' : '◣', mix(FLY, '#FFFFFF', 0.25), true);
}

function drawPortal(buf: Cell[][], g: Game, cam: Cam, frame: number): void {
  const o = g.world.portal;
  const th = g.world.def.theme;
  const sc = cam.sc;
  const x0 = Math.round(o.x * sc) - cam.x;
  const y0 = o.y - 3 - cam.y;
  const hue = [th.accent, '#C48DE0', '#5FC4C4', th.accent2];
  const at = (i: number) => hue[(Math.floor(frame / 3) + i) % hue.length]!;
  const n = 4 * sc;
  // Glow around the ring.
  const pulse = (Math.sin(g.t * 4) + 1) / 2;
  for (let j = -1; j <= 4; j++)
    for (let i = -sc; i < n + sc; i++) {
      const inside = j >= 0 && j <= 3 && i >= 0 && i < n;
      if (!inside) glow(buf, x0 + i, y0 + j, '#B07CFF', 0.1 + pulse * 0.08);
    }
  for (let i = 1; i < n - 1; i++) {
    over(buf, x0 + i, y0, '▄', at(i), true);
    over(buf, x0 + i, y0 + 3, '▀', at(n - i), true);
  }
  for (let j = 1; j <= 2; j++) {
    over(buf, x0, y0 + j, '▐', at(j), true);
    over(buf, x0 + n - 1, y0 + j, '▌', at(j + 2), true);
    for (let i = 1; i < n - 1; i++) {
      const k = (Math.floor(frame / 2) + i + j * 2) % 6;
      const core = Math.abs(i - (n - 1) / 2) < sc * 0.6;
      put(buf, x0 + i, y0 + j, {
        ch: core ? '▓' : '░▒▓█▓▒'[k]!,
        fg: core ? mix('#FFFFFF', at(i), 0.3 + pulse * 0.3) : hue[(k + i) % hue.length]!,
        bg: mix('#1A0F2E', th.accent, 0.12 * pulse),
      });
    }
  }
  if (sc > 1) {
    const label = 'DEPLOY';
    const lx = x0 + Math.floor((n - label.length) / 2);
    [...label].forEach((ch, i) => over(buf, lx + i, y0 - 2, ch, mix(th.accent2, '#FFFFFF', (Math.floor(g.t * 8) - i) % 8 === 0 ? 0.8 : 0.2), true));
  }
  // Sparkles orbiting the ring.
  for (let k = 0; k < (sc > 1 ? 2 : 1); k++) {
    const a = g.t * 3 + k * Math.PI;
    const px = Math.round(x0 + (n - 1) / 2 + Math.cos(a) * (n / 2 + 1.5));
    const py = Math.round(y0 + 1.5 + Math.sin(a) * 2.4);
    over(buf, px, py, frame % 6 < 3 ? '✦' : '·', '#FFFFFF');
  }
}

// ---------------------------------------------------------------- hero

/** The robot. At scale 1 it is 2×2 cells; at scale 2 it is 4×2 with an antenna, eye and stride. */
export function drawHero(buf: Cell[][], sx: number, sy: number, pose: Pose, facing: -1 | 1, runPhase: number, sc = 1, frame = 0): void {
  if (sc > 1) return drawHero2(buf, sx, sy, pose, facing, runPhase, frame);
  const bgAt = (x: number, y: number) => buf[y]?.[x]?.bg;
  const set = (x: number, y: number, ch: string, fg: string, bg?: string) => put(buf, x, y, { ch, fg, bg: bg ?? bgAt(x, y) });
  const { head, eye, body } = HERO;
  if (pose === 'hidden') return;
  if (pose === 'dot') return set(sx, sy + 1, '·', head);
  if (pose === 'tiny') return set(sx, sy + 1, '▪', eye);
  if (pose === 'squash') {
    set(sx, sy, '▄', facing > 0 ? head : eye);
    set(sx + 1, sy, '▄', facing > 0 ? eye : head);
    set(sx, sy + 1, '█', body);
    set(sx + 1, sy + 1, '█', body);
    return;
  }
  if (facing > 0) {
    set(sx, sy, '█', head);
    set(sx + 1, sy, '▀', head, eye);
  } else {
    set(sx, sy, '▀', head, eye);
    set(sx + 1, sy, '█', head);
  }
  let legs: [string, string];
  if (pose === 'rise') legs = ['▜', '▛'];
  else if (pose === 'fall') legs = ['▛', '▜'];
  else if (pose === 'run') legs = ([['▛', '▜'], ['▀', '▜'], ['▜', '▛'], ['▛', '▀']] as [string, string][])[runPhase % 4]!;
  else legs = ['▛', '▜'];
  set(sx, sy + 1, legs[0], body);
  set(sx + 1, sy + 1, legs[1], body);
}

// Leg quadrants under the body row, for the 4-column robot: each entry is 4 glyphs (upper half = body).
const LEGS: Record<string, string[]> = {
  stand: ['▀', '▛', '▜', '▀'],
  rise: ['▀', '▜', '▛', '▀'],
  fall: ['▛', '▀', '▀', '▜'],
};
const RUN = [
  ['▜', '▀', '▀', '▛'],
  ['▀', '▛', '▀', '▛'],
  ['▀', '▜', '▛', '▀'],
  ['▜', '▀', '▜', '▀'],
];

function drawHero2(buf: Cell[][], sx: number, sy: number, pose: Pose, facing: -1 | 1, runPhase: number, frame: number): void {
  const bgAt = (x: number, y: number) => buf[y]?.[x]?.bg;
  const set = (x: number, y: number, ch: string, fg: string, bg?: string, bold = false) => put(buf, x, y, { ch, fg, bg: bg ?? bgAt(x, y), bold });
  const { head, eye, body, bodyDark, bodyLight, visor } = HERO;
  if (pose === 'hidden') return;
  if (pose === 'dot') return set(sx + 1, sy + 1, '•', head, undefined, true);
  if (pose === 'tiny') {
    set(sx + 1, sy + 1, '▄', head);
    set(sx + 2, sy + 1, '▄', eye);
    return;
  }
  const r = facing > 0;
  const blink = frame % 90 < 3;
  const eyeCell = (x: number, y: number) => (blink ? set(x, y, '▄', visor, head) : set(x, y, '•', visor, eye, true));
  const shadeCols = r ? [bodyDark, body, body, bodyLight] : [bodyLight, body, body, bodyDark];
  if (pose === 'squash') {
    set(sx, sy, '▗', head);
    set(sx + 1, sy, '▄', r ? head : eye);
    set(sx + 2, sy, '▄', r ? eye : head);
    set(sx + 3, sy, '▖', head);
    for (let i = 0; i < 4; i++) set(sx + i, sy + 1, '█', shadeCols[i]!);
    return;
  }
  // Antenna with a blinking tip.
  set(r ? sx + 1 : sx + 2, sy - 1, '╻', frame % 24 < 12 ? '#FF6B7A' : '#9AA8C8', undefined, true);
  // Head: rounded white block with a big cyan eye on the side it faces.
  set(sx, sy, '▐', head);
  if (r) {
    set(sx + 1, sy, ' ', head, head);
    eyeCell(sx + 2, sy);
  } else {
    eyeCell(sx + 1, sy);
    set(sx + 2, sy, ' ', head, head);
  }
  set(sx + 3, sy, '▌', head);
  // Body with shading, legs in the lower quadrants.
  let legs = LEGS.stand!;
  if (pose === 'rise') legs = LEGS.rise!;
  else if (pose === 'fall') legs = LEGS.fall!;
  else if (pose === 'run') legs = RUN[runPhase % 4]!;
  if (!r) legs = [...legs].reverse().map((c) => (c === '▛' ? '▜' : c === '▜' ? '▛' : c));
  for (let i = 0; i < 4; i++) set(sx + i, sy + 1, legs[i]!, shadeCols[i]!);
}

// ---------------------------------------------------------------- particles & popups

export function drawParticles(buf: Cell[][], parts: Particle[], cam: Cam): void {
  for (const p of parts) {
    const x = Math.round(p.x * cam.sc) - cam.x;
    const y = Math.round(p.y) - cam.y;
    const row = buf[y];
    if (!row || x < 0 || x >= row.length) continue;
    const bg = row[x]!.bg ?? '#000000';
    row[x] = { ch: p.ch, fg: mix(p.fg, bg, 1 - Math.min(1, (p.life / p.max) * 1.6)), bg };
  }
}

export function drawPopups(buf: Cell[][], popups: Popup[], cam: Cam): void {
  for (const p of popups) {
    const s = p.bg ? [...` ${p.text} `] : [...p.text];
    const x0 = Math.round(p.x * cam.sc - s.length / 2) - cam.x;
    const y = Math.round(p.y) - cam.y;
    const row = buf[y];
    if (!row) continue;
    const fade = 1 - Math.min(1, (p.life / p.max) * 2);
    s.forEach((ch, i) => {
      const x = x0 + i;
      if (x < 0 || x >= row.length) return;
      const bg = row[x]!.bg ?? '#000000';
      row[x] = p.bg
        ? { ch, fg: mix(p.fg, p.bg, fade), bg: mix(p.bg, bg, fade), bold: true }
        : { ch, fg: mix(p.fg, bg, fade), bg, bold: true };
    });
  }
}
