/**
 * Board rendering into a Grid cell buffer.
 *
 * Big boards are drawn as a pixel canvas: every terminal cell holds two square "pixels" (a ▀ half
 * block with fg = top pixel, bg = bottom pixel), so pieces are hand-drawn pixel-art sprites that
 * don't depend on the terminal font having chess glyphs. Small boards fall back to ♞ glyphs.
 */
import type { Cell } from '../../ui/Grid.js';
import { PARTY, colors, mix, shade, tint } from '../../ui/theme.js';
import type { Position } from './logic.js';

export const GLYPH = ['', '♟', '♞', '♝', '♜', '♛', '♚'];
/** Warm mid-tone wood: both cream and ebony pieces read well on either square. */
export const LIGHT = '#CDA678';
export const DARK = '#8C6142';
const FRAME = '#4A3021';
const FRAME_HI = '#5E3E2B';
const FRAME_LO = '#3A2418';
const SHADOW = '#0A0705';
const FRAME_TEXT = '#E9D6B6';

/** Piece palettes: fill, highlight (lit edge), shade (far edge), detail (eyes, slits). */
const PAL = {
  w: { fill: '#F7EEDD', hi: '#FFFFFF', shade: '#D3BE9C', detail: '#4A3324', rim: '#3A2619' },
  b: { fill: '#2F2520', hi: '#5E4D42', shade: '#1B1411', detail: '#D9C2A0', rim: '#1B1411' },
};
export const WHITE_PIECE = PAL.w.fill;
export const BLACK_PIECE = '#1A110B';
/** Colors for pieces drawn on the terminal background (captured lists, menus). */
export const WHITE_ON_TERM = colors.cream;
export const BLACK_ON_TERM = '#A8968A';

const TINT_LAST = '#F0C945';
const TINT_SELECTED = colors.claude;
const TINT_CURSOR = '#7FD0FF';
const TINT_CHECK = '#FF2E3C';
const TINT_CAPTURE = '#E8453A';
const TINT_GLOW = colors.gold;
const DOT = '#24170E';

/**
 * A board size. `sw` = square width in columns, `hh` = square height in half-rows (pixels).
 * `pixel` boards draw sprites; glyph boards shift by half a row so the glyph sits in the middle.
 */
export interface BoardSize {
  sw: number;
  hh: number;
  pixel: boolean;
}
export const SIZES: BoardSize[] = [
  { sw: 11, hh: 10, pixel: true },
  { sw: 9, hh: 8, pixel: true },
  { sw: 7, hh: 6, pixel: true },
  { sw: 5, hh: 4, pixel: false },
  { sw: 3, hh: 2, pixel: false },
];
const offOf = (hh: number) => ((hh / 2) % 2 === 0 ? 1 : 0);
/** Terminal lines used by the squares (glyph boards, without the file-label row). */
const glyphLines = (s: BoardSize) => 4 * s.hh + offOf(s.hh);
export const boardWidth = (s: BoardSize) => (s.pixel ? 5 + 8 * s.sw : 2 + 8 * s.sw);
export const boardHeight = (s: BoardSize) => (s.pixel ? 4 * s.hh + 2 : glyphLines(s) + 1);

// ---------------------------------------------------------------------------
// Sprites. '.' = empty, '#' = body (auto-shaded), 'o' = detail, '+' = highlight, '-' = shade.
// One set per pixel size (sw × hh). Knights face left.
// ---------------------------------------------------------------------------
type Sprite = string[];
const SPRITES: Record<string, Sprite[]> = {
  '7x6': [
    [],
    // pawn
    ['.......', '..###..', '..###..', '...#...', '..###..', '.#####.'],
    // knight
    ['..##...', '.#o##..', '######.', '...###.', '..####.', '.#####.'],
    // bishop
    ['...#...', '..##o..', '..###..', '...#...', '..###..', '.#####.'],
    // rook
    ['.#.#.#.', '.#####.', '..###..', '..###..', '.#####.', '.#####.'],
    // queen
    ['#.#.#.#', '#######', '.#####.', '..###..', '..###..', '.#####.'],
    // king
    ['...#...', '..###..', '...#...', '.#####.', '..###..', '.#####.'],
  ],
  '9x8': [
    [],
    ['.........', '....#....', '...###...', '...###...', '....#....', '...###...', '..#####..', '.#######.'],
    ['...#.#...', '..#####..', '.##o####.', '########.', '###.####.', '...#####.', '..######.', '.#######.'],
    ['....#....', '...#o#...', '..##o##..', '..#####..', '...###...', '....#....', '..#####..', '.#######.'],
    ['.##.#.##.', '.#######.', '..#####..', '...###...', '...###...', '..#####..', '.#######.', '.#######.'],
    ['#...#...#', '##.###.##', '.#######.', '..#####..', '...###...', '...###...', '..#####..', '.#######.'],
    ['....#....', '...###...', '.##.#.##.', '.#######.', '..#####..', '...###...', '..#####..', '.#######.'],
  ],
  '11x10': [
    [],
    ['...........', '...........', '.....#.....', '....###....', '....###....', '.....#.....', '....###....', '...#####...', '..#######..', '..#######..'],
    ['....#.#....', '...#####...', '..##o####..', '.#########.', '##########.', '###..#####.', '.....#####.', '....######.', '...#######.', '..#########'],
    ['.....#.....', '....###....', '...##o##...', '...#o###...', '...#####...', '....###....', '.....#.....', '...#####...', '..#######..', '..#######..'],
    ['.##.###.##.', '.#########.', '..#######..', '...#####...', '...#####...', '...#####...', '...#####...', '..#######..', '.#########.', '.#########.'],
    ['#....#....#', '##..###..##', '.#########.', '..#######..', '...#####...', '....###....', '....###....', '...#####...', '..#######..', '.#########.'],
    ['.....#.....', '....###....', '.....#.....', '.###.#.###.', '.#########.', '.#########.', '..#######..', '...#####...', '..#######..', '.#########.'],
  ],
};

/**
 * Paint one piece sprite into a pixel canvas at (x0, y0). `under` gives the background there.
 * Pieces are lit from the upper left: a bright left/top edge, a shaded right edge, a soft outline
 * and a drop shadow on the square. `lift` raises the piece (picked up) and pushes the shadow out.
 */
function paintSprite(
  px: string[][],
  x0: number,
  y0: number,
  sprite: Sprite,
  white: boolean,
  under: (x: number, y: number) => string,
  opts: { lift?: number; glow?: string; clip?: [number, number, number, number] } = {},
) {
  const pal = white ? PAL.w : PAL.b;
  const lift = opts.lift ?? 0;
  const at = (x: number, y: number) => sprite[y]?.[x] ?? '.';
  const solid = (x: number, y: number) => at(x, y) !== '.';
  const H = sprite.length;
  const Wd = sprite[0]?.length ?? 0;
  const inClip = (X: number, Y: number) =>
    Y >= 0 && Y < px.length && X >= 0 && X < px[0]!.length && (!opts.clip || (X >= opts.clip[0] && Y >= opts.clip[1] && X < opts.clip[2] && Y < opts.clip[3]));
  const sdx = 1 + lift;
  const sdy = 1 + lift;
  // Drop shadow and outline, around (not under) the sprite.
  for (let y = -1; y <= H + sdy; y++)
    for (let x = -1; x <= Wd + sdx; x++) {
      if (solid(x, y)) continue;
      const X = x0 + x;
      const Y = y0 + y;
      if (!inClip(X, Y)) continue;
      const near = solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1);
      const shadowed = solid(x - sdx, y - sdy) || solid(x - sdx + 1, y - sdy);
      const bg = under(X, Y);
      if (lift && near && opts.glow) px[Y]![X] = mix(bg, opts.glow, 0.75);
      else if (near && white && Wd >= 9) px[Y]![X] = mix(bg, pal.rim, 0.3);
      else if (shadowed && !near) px[Y]![X] = mix(bg, '#000000', lift ? 0.3 : 0.2);
    }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < Wd; x++) {
      const ch = at(x, y);
      if (ch === '.') continue;
      const X = x0 + x;
      const Y = y0 + y - lift;
      if (!inClip(X, Y) && !(lift && inClip(X, Y + lift))) continue;
      if (Y < 0 || Y >= px.length || X < 0 || X >= px[0]!.length) continue;
      // Body: a soft top-to-bottom gradient; the right-hand edge falls into shade.
      let c = mix(pal.fill, pal.shade, H > 1 ? (y / (H - 1)) * 0.3 : 0);
      if (ch === 'o') c = pal.detail;
      else if (ch === '+') c = pal.hi;
      else if (ch === '-') c = pal.shade;
      else if (solid(x - 1, y) && solid(x - 2, y) && !solid(x + 1, y)) c = pal.shade;
      else if (y === 0 || !solid(x, y - 1)) c = mix(c, pal.hi, 0.6);
      px[Y]![X] = c;
    }
}

/** A lone piece as cells (for menus, promotion choices): sprite on `bg`, 2 pixels per cell. */
export function pieceTile(type: number, white: boolean, bg: string, sw = 7, hh = 6): Cell[][] {
  const sprite = SPRITES[`${sw}x${hh}`]![type]!;
  const px = Array.from({ length: hh }, () => Array.from({ length: sw }, () => bg));
  paintSprite(px, 0, 0, sprite, white, () => bg);
  return pixelsToCells(px);
}

/** A tiny tile of a piece for menus: like pieceTile but with a raised plinth and glow ring. */
export function pieceShowcase(type: number, white: boolean, bg: string, sw: number, hh: number, glow?: string): Cell[][] {
  const sprite = SPRITES[`${sw}x${hh}`]![type]!;
  const W = sw + 6;
  const H = hh + 4;
  const cx = W / 2;
  const cy = H / 2;
  const px = Array.from({ length: H }, (_, y) =>
    Array.from({ length: W }, (_, x) => {
      let c = mix(tint(bg, 0.12), shade(bg, 0.25), y / H);
      // A soft spotlight behind the piece (brighter when it glows), and a plinth under it.
      const d = Math.hypot((x + 0.5 - cx) / (W / 2), (y + 0.5 - cy) / (H / 2));
      if (glow && d < 1) c = mix(c, glow, 0.28 * (1 - d));
      if (Math.hypot((x + 0.5 - cx) / (sw / 2 + 1), (y + 0.5 - (H - 1.6)) / 1.4) < 1) c = shade(bg, 0.45);
      return c;
    }),
  );
  const under = px.map((r) => [...r]);
  paintSprite(px, 3, 1, sprite, white, (x, y) => under[y]![x]!, glow ? { glow, lift: 1 } : {});
  return pixelsToCells(px);
}

function pixelsToCells(px: string[][]): Cell[][] {
  const out: Cell[][] = [];
  for (let y = 0; y < px.length; y += 2) {
    const top = px[y]!;
    const bot = px[y + 1];
    out.push(top.map((t, x) => (bot && bot[x] !== t ? { ch: '▀', fg: t, bg: bot[x] } : { ch: ' ', bg: t })));
  }
  return out;
}

export interface BoardView {
  pos: Position;
  size: BoardSize;
  flipped: boolean;
  cursor: number | null;
  selected: number | null;
  /** Legal destinations to mark: 'move' = dot, 'capture' = corner marks. */
  targets: Map<number, 'move' | 'capture'>;
  /** Targets are just a hover preview (fainter). */
  preview: boolean;
  lastMove: [number, number] | null;
  /** Make the last-move highlight pulse (Claude just moved). */
  flash: boolean;
  checkSq: number | null;
  /** A square to glow gold (the winning king). */
  glowSq?: number | null;
  /** Animation frame counter, for pulsing. */
  frame: number;
  /** A piece sliding from one square to another (t = 0..1). Its target square is drawn empty. */
  slide?: { from: number; to: number; piece: number; t: number } | null;
  /** A capture burst on a square (t = 0..1): sparks fly out of the captured piece. */
  burst?: { sq: number; t: number; color: string } | null;
  /** Confetti falling over the board (ms since it started), for a win. */
  confetti?: number | null;
  /** Claude is thinking: a slow light sweeps along the frame. */
  thinking?: boolean;
}

/** Wood grain: a gentle, deterministic streak pattern so squares don't look like flat plastic. */
const grain = (x: number, y: number, dark: boolean) => {
  const g = Math.sin(y * 1.9 + Math.sin(x * 0.45 + y * 0.3) * 1.6) * 0.5 + 0.5;
  return dark ? g * 0.07 : g * 0.055;
};

export function renderBoard(v: BoardView): Cell[][] {
  return v.size.pixel ? renderPixelBoard(v) : renderGlyphBoard(v);
}

const isLight = (sq: number) => ((sq >> 3) + (sq & 7)) % 2 === 0;

/** Square color with highlights blended in. */
function squareColor(v: BoardView, sq: number): string {
  let c = isLight(sq) ? LIGHT : DARK;
  if (v.lastMove && (sq === v.lastMove[0] || sq === v.lastMove[1])) c = mix(c, TINT_LAST, v.flash ? 0.7 : 0.4);
  if (sq === v.selected) c = mix(c, TINT_SELECTED, 0.42);
  if (sq === v.checkSq) c = mix(c, TINT_CHECK, 0.45 + 0.4 * ((Math.sin(v.frame * 1.1) + 1) / 2));
  if (sq === v.glowSq) c = mix(c, TINT_GLOW, 0.55);
  return c;
}

function renderPixelBoard(v: BoardView): Cell[][] {
  const { sw, hh } = v.size;
  const PW = 8 * sw;
  const PH = 8 * hh;
  const sprites = SPRITES[`${sw}x${hh}`]!;
  const sqAt = (dr: number, dc: number) => (v.flipped ? (7 - dr) * 8 + (7 - dc) : dr * 8 + dc);
  const dispOf = (sq: number) => (v.flipped ? [7 - (sq >> 3), 7 - (sq & 7)] : [sq >> 3, sq & 7]) as [number, number];
  const px: string[][] = Array.from({ length: PH }, () => Array<string>(PW).fill(LIGHT));
  const base: string[][] = Array.from({ length: PH }, () => Array<string>(PW).fill(LIGHT));
  const pulse = (Math.sin(v.frame * 0.9) + 1) / 2;
  const dots: { line: number; x: number; fg: string }[] = [];

  for (let dr = 0; dr < 8; dr++)
    for (let dc = 0; dc < 8; dc++) {
      const sq = sqAt(dr, dc);
      const c = squareColor(v, sq);
      const x0 = dc * sw;
      const y0 = dr * hh;
      const t = v.targets.get(sq);
      const light = isLight(sq);
      for (let y = 0; y < hh; y++)
        for (let x = 0; x < sw; x++) {
          let p = mix(c, shade(c, 0.9), grain(x0 + x, y0 + y, !light));
          const edgeX = x === 0 || x === sw - 1;
          const edgeY = y === 0 || y === hh - 1;
          // Capture targets: red corner brackets.
          if (t === 'capture') {
            const cx = Math.min(x, sw - 1 - x);
            const cy = Math.min(y, hh - 1 - y);
            if (cx + cy <= (sw >= 11 ? 2 : 1)) p = mix(c, TINT_CAPTURE, v.preview ? 0.55 : 0.9);
          }
          // Cursor: a bright ring around the square; selected: a solid orange ring.
          if (sq === v.cursor && (edgeX || edgeY)) p = mix(TINT_CURSOR, colors.white, 0.35 * pulse);
          else if (sq === v.selected && (edgeX || edgeY)) p = TINT_SELECTED;
          px[y0 + y]![x0 + x] = p;
          base[y0 + y]![x0 + x] = p;
        }
      // Quiet-move targets: a round dot in the middle of the square (a ● glyph when a text line
      // sits exactly in the middle, else a small pixel blob).
      if (t === 'move' && !v.pos.b[sq]) {
        const dotC = mix(c, DOT, v.preview ? 0.35 : 0.6);
        if ((hh / 2) % 2 === 1 && sw < 11) dots.push({ line: (y0 + hh / 2 - 1) / 2, x: x0 + Math.floor(sw / 2), fg: dotC });
        else {
          const blob = sw >= 11 ? ['.###.', '#####', '#####', '.###.'] : ['.#.', '###', '.#.'];
          const bx = x0 + Math.floor((sw - blob[0]!.length) / 2);
          const by = y0 + Math.floor((hh - blob.length) / 2);
          blob.forEach((r, yy) => [...r].forEach((ch, xx) => ch === '#' && (px[by + yy]![bx + xx] = dotC)));
        }
      }
    }

  // Pieces, top rows first so lifted pieces overlap the row above cleanly.
  const order = Array.from({ length: 64 }, (_, i) => i).sort((a, b) => dispOf(a)[0] - dispOf(b)[0]);
  let lifted: number | null = null;
  for (const sq of order) {
    const p = v.pos.b[sq]!;
    if (!p) continue;
    if (v.slide && sq === v.slide.to) continue;
    if (sq === v.selected) {
      lifted = sq;
      continue;
    }
    const [dr, dc] = dispOf(sq);
    paintSprite(px, dc * sw, dr * hh, sprites[Math.abs(p)]!, p > 0, (x, y) => base[y]![x]!, { clip: [dc * sw, dr * hh, dc * sw + sw, dr * hh + hh] });
  }
  // The selected piece is picked up: raised a pixel, with a glowing outline and a longer shadow.
  if (lifted !== null) {
    const p = v.pos.b[lifted]!;
    const [dr, dc] = dispOf(lifted);
    paintSprite(px, dc * sw, dr * hh, sprites[Math.abs(p)]!, p > 0, (x, y) => base[y]![x]!, {
      lift: 1,
      glow: mix(TINT_SELECTED, colors.white, 0.3 * pulse),
      clip: [dc * sw, dr * hh, dc * sw + sw, dr * hh + hh],
    });
  }
  if (v.slide) {
    const [r0, c0] = dispOf(v.slide.from);
    const [r1, c1] = dispOf(v.slide.to);
    const e = 1 - (1 - v.slide.t) ** 3; // ease out
    const x = Math.round((c0 + (c1 - c0) * e) * sw);
    const y = Math.round((r0 + (r1 - r0) * e) * hh);
    const p = v.slide.piece;
    paintSprite(px, x, y, sprites[Math.abs(p)]!, p > 0, (xx, yy) => base[yy]![xx]!, { lift: v.slide.t < 0.85 ? 1 : 0 });
  }

  // Capture burst: sparks fly outward from the square's center and fade.
  if (v.burst) {
    const [br, bc] = dispOf(v.burst.sq);
    const cx = bc * sw + sw / 2;
    const cy = br * hh + hh / 2;
    const t = v.burst.t;
    const dist = 1 + t * Math.max(sw, hh) * 0.9;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2 + 0.3;
      const d = dist * (k % 2 ? 0.75 : 1);
      const X = Math.round(cx + Math.cos(a) * d * 1.1);
      const Y = Math.round(cy + Math.sin(a) * d);
      if (Y < 0 || Y >= PH || X < 0 || X >= PW) continue;
      const c = k % 3 === 0 ? colors.white : k % 3 === 1 ? v.burst.color : colors.gold;
      px[Y]![X] = mix(c, px[Y]![X]!, t * t * 0.85);
    }
  }

  // Confetti: party-colored flecks drifting down over the board.
  if (v.confetti != null) {
    const T = v.confetti / 1000;
    for (let k = 0; k < 46; k++) {
      const seed = (k * 9301 + 49297) % 233280;
      const sx = (seed / 233280) * PW;
      const speed = 6 + (k % 7) * 2.2;
      const Y = Math.floor(((T * speed + (k * 37) % PH) % (PH + 6)) - 3);
      const X = Math.floor((sx + Math.sin(T * 2 + k) * 2.5 + PW) % PW);
      if (Y < 0 || Y >= PH) continue;
      px[Y]![X] = PARTY[k % PARTY.length]!;
    }
  }

  // Squares → cells, inside a wooden frame with coordinates on all four sides.
  const sqCells = pixelsToCells(px);
  for (const d of dots) sqCells[d.line]![d.x] = { ch: '●', fg: d.fg, bg: px[d.line * 2]![d.x], bold: true };
  const W = PW + 4;
  const sweep = v.thinking ? (v.frame * 3) % (W + 20) - 10 : -99;
  const frameAt = (x: number, c: string) => (Math.abs(x - sweep) < 3 ? mix(c, colors.claude, 0.7 - Math.abs(x - sweep) * 0.2) : c);
  const curRank = v.cursor !== null ? 8 - (v.cursor >> 3) : -1;
  const curFile = v.cursor !== null ? v.cursor & 7 : -1;
  const label = (ch: string, on: boolean, bg = FRAME): Cell => ({ ch, fg: on ? colors.gold : FRAME_TEXT, bg, bold: true });
  const plain = (bg = FRAME): Cell => ({ ch: ' ', bg });
  // Beveled frame: lit top and left rails, darker bottom and right rails, a drop shadow on the right.
  const fileRow = (top: boolean): Cell[] => {
    const row: Cell[] = Array.from({ length: W }, (_, x) => plain(frameAt(x, top ? FRAME_HI : FRAME_LO)));
    for (let dc = 0; dc < 8; dc++) {
      const f = v.flipped ? 7 - dc : dc;
      const x = 2 + dc * sw + Math.floor(sw / 2);
      row[x] = label('abcdefgh'[f]!, f === curFile, frameAt(x, top ? FRAME_HI : FRAME_LO));
    }
    return row;
  };

  const rows: Cell[][] = [[...fileRow(true), { ch: ' ' }]];
  const lines = sqCells.length;
  const half = hh / 2;
  for (let y = 0; y < lines; y++) {
    const dr = Math.floor(y / half);
    const rank = v.flipped ? dr + 1 : 8 - dr;
    const isLabel = y === dr * half + Math.floor((half - 1) / 2);
    const l = isLabel ? label(String(rank), rank === curRank, FRAME) : plain(FRAME);
    const r = isLabel ? label(String(rank), rank === curRank, FRAME_LO) : plain(FRAME_LO);
    rows.push([plain(FRAME_HI), l, ...sqCells[y]!, r, plain(shade(FRAME_LO, 0.25)), { ch: y === 0 ? '▄' : ' ', fg: SHADOW, bg: y === 0 ? undefined : SHADOW }]);
  }
  rows.push([...fileRow(false), { ch: ' ', bg: SHADOW }]);
  return rows;
}

function renderGlyphBoard(v: BoardView): Cell[][] {
  const { sw, hh } = v.size;
  const off = offOf(hh);
  const L = glyphLines(v.size);
  const W = boardWidth(v.size);
  const sqAt = (dr: number, dc: number) => (v.flipped ? (7 - dr) * 8 + (7 - dc) : dr * 8 + dc);

  const bg: string[] = [];
  for (let dr = 0; dr < 8; dr++)
    for (let dc = 0; dc < 8; dc++) {
      const sq = sqAt(dr, dc);
      let c = squareColor(v, sq);
      const t = v.targets.get(sq);
      if (t === 'capture') c = mix(c, TINT_CAPTURE, v.preview ? 0.3 : 0.55);
      if (sq === v.cursor) c = mix(c, TINT_CURSOR, 0.55);
      bg.push(c);
    }

  const rowOfHalf = (h: number) => {
    const r = h - off;
    return r >= 0 && r < 8 * hh ? Math.floor(r / hh) : -1;
  };
  const glyphLine = (dr: number) => (dr * hh + off + hh / 2 - 1) / 2;
  const mid = Math.floor(sw / 2);
  const curRank = v.cursor !== null ? 8 - (v.cursor >> 3) : -1;

  const rows: Cell[][] = [];
  for (let y = 0; y < L; y++) {
    const row: Cell[] = [];
    const top = rowOfHalf(2 * y);
    const bot = rowOfHalf(2 * y + 1);
    const labelRow = top === bot && top >= 0 && glyphLine(top) === y ? top : -1;
    if (labelRow >= 0) {
      const rank = v.flipped ? labelRow + 1 : 8 - labelRow;
      row.push({ ch: String(rank), fg: rank === curRank ? colors.gold : colors.soft, bold: true }, { ch: ' ' });
    } else row.push({ ch: ' ' }, { ch: ' ' });

    for (let dc = 0; dc < 8; dc++) {
      if (top === bot && top >= 0) {
        const dr = top;
        const sq = sqAt(dr, dc);
        const c = bg[dr * 8 + dc]!;
        const isGlyphLine = glyphLine(dr) === y;
        for (let x = 0; x < sw; x++) {
          let cell: Cell = { ch: ' ', bg: c };
          if (isGlyphLine && x === mid) {
            const p = v.pos.b[sq]!;
            if (p) cell = { ch: GLYPH[Math.abs(p)]!, fg: p > 0 ? colors.white : BLACK_PIECE, bg: c, bold: true };
            else if (v.targets.get(sq) === 'move') cell = { ch: '•', fg: mix(c, DOT, v.preview ? 0.35 : 0.65), bg: c, bold: true };
          }
          if (sq === v.cursor && sw >= 5 && (x === 0 || x === sw - 1)) cell = { ch: x === 0 ? '▐' : '▌', fg: colors.white, bg: c };
          row.push(cell);
        }
      } else {
        const ct = top >= 0 ? bg[top * 8 + dc] : undefined;
        const cb = bot >= 0 ? bg[bot * 8 + dc] : undefined;
        for (let x = 0; x < sw; x++) {
          if (ct) row.push({ ch: '▀', fg: ct, bg: cb });
          else if (cb) row.push({ ch: '▄', fg: cb });
          else row.push({ ch: ' ' });
        }
      }
    }
    rows.push(row);
  }

  const files: Cell[] = Array.from({ length: W }, () => ({ ch: ' ' }));
  const curFile = v.cursor !== null ? v.cursor & 7 : -1;
  for (let dc = 0; dc < 8; dc++) {
    const f = v.flipped ? 7 - dc : dc;
    files[2 + dc * sw + mid] = { ch: 'abcdefgh'[f]!, fg: f === curFile ? colors.gold : colors.soft, bold: true };
  }
  rows.push(files);
  return rows;
}

/** Captured pieces as a compact, value-sorted glyph string. */
export function capturedGlyphs(pieces: number[]): string {
  const order = [5, 4, 3, 2, 1];
  // Each glyph is followed by a space: many fonts draw chess pieces two columns wide.
  return order.map((t) => `${GLYPH[t]!} `.repeat(pieces.filter((p) => Math.abs(p) === t).length)).join('');
}

