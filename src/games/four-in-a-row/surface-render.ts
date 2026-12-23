/**
 * Four in a Row's renderer: the board, the discs, the waiting disc over the aimed column, the
 * falling disc and the round's end, drawn into any view.
 *
 * Two looks, picked from the terminal:
 * - **Pixels** (half blocks, any colour depth but mono): a moss-green lattice with round pond-dark
 *   holes; cream and plum discs shaded as real counters; the dropped disc falls behind the face and
 *   shows through the holes on its way down and bounces once; a winning line glows mint and gets a
 *   stroke while the other discs step back.
 * - **Text** (ASCII terminals, mono, and ambiguous-wide terminals without half blocks): `(X)` and
 *   `(O)` in their holes, `.` for empty ones, `[X]` on a winning line, inverse video without colour.
 *
 * Over the board stands the score, one seat at each end with the mover's lit; under it one line.
 * Seat names come from the render context: "You" for the local seat, the other seat's own name (from
 * `ctx.seats`; "Bot" or "Rival" when the host gives none), and just the disc colours in attract
 * previews. Text comes from palette.ts, checked against the surface (4.5:1 on every built-in theme).
 * Rendering reads the state and never changes it.
 */

import type { Color, DrawCtx, RenderCtx, SeatInfo, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_TEXT_CONTRAST, legibleOn, mix } from '../../engine/contracts/index.js';
import { drawAcross, drawTalk, talkAcross, talkBeside } from '../../engine/util/talk-bubble.js';
import { COLS, ROWS, dropRow, type Piece } from './logic.js';
import { LINE_ANIM, NEXT_DELAY, emptyCells, fallFrames, initFiar, type FiarGame } from './module-state.js';
import { ART, DISC_NAME, paletteFor, type Art, type FiarPalette } from './palette.js';
import { cellRect, colX, fiarLayout, type FiarLayout } from './surface-layout.js';

/** What the renderer reads from the context (`chrome: false` draws the board alone, for the title card). */
export type FiarRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player' | 'seats'> & Partial<Pick<RenderCtx, 'quitKey' | 'menuOpen' | 'talk' | 'me'>> & { readonly chrome?: boolean };

interface Look {
  readonly mono: boolean;
  readonly half: boolean;
  readonly tier: number;
  readonly pal: FiarPalette;
  readonly reduced: boolean;
}

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const mono = view.caps.colorDepth === 'mono';
  return {
    mono,
    half: !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half'),
    tier: view.caps.glyphTier,
    pal: paletteFor(ctx.theme, view.caps.colorDepth),
    reduced: ctx.reducedMotion,
  };
}

/**
 * Seat names for the labels (none in attract previews, where the colours say it all): "You" for the
 * local seat, the other seat's own name when the host gave seats, else "Bot" ("Rival" over LAN).
 */
export function seatNames(mode: RenderCtx['mode'], local: number, seats?: readonly SeatInfo[]): readonly [string, string] {
  if (mode === 'attract') return ['', ''];
  const otherSeat = local === 1 ? 0 : 1;
  const given = seats?.[otherSeat]?.name.trim();
  const other = given !== undefined && given !== '' ? given : mode === 'lan' ? 'Rival' : 'Bot';
  return local === 1 ? [other, 'You'] : ['You', other];
}

/** Disc letters in text mode (and in the agent's text board): X for cream, O for plum. */
const LETTER = ['X', 'O'] as const;

/**
 * How the labels name each seat's discs: by colour on the pixel board; with the letter too where
 * the board shows letters ("cream X"); by the letter alone without colour, where "cream" would name
 * nothing on screen.
 */
export function discNames(mono: boolean, pixels: boolean): readonly [string, string] {
  if (mono) return LETTER;
  if (pixels) return DISC_NAME;
  return [`${DISC_NAME[0]} ${LETTER[0]}`, `${DISC_NAME[1]} ${LETTER[1]}`];
}

/** The bullet before a seat's name: a dot in its colour, or its letter where the board shows letters. */
function bulletOf(seat: number, discs: readonly [string, string], tier: number): string {
  return discs === DISC_NAME ? (tier >= 1 ? '●' : 'o') : LETTER[seat]!;
}

/** Steps of the small bounce after a disc has landed. */
const BOUNCE = 6;

/** What is moving or waiting on the board this frame (derived from the state, nothing stored). */
interface Motion {
  /** The disc still falling: its column, seat, target cell and current row (float, -1 = drop zone). */
  readonly fall: { readonly col: number; readonly seat: number; readonly cell: number; readonly row: number } | undefined;
  /** The waiting disc over a column, and whose. */
  readonly hover: { readonly col: number; readonly seat: number } | undefined;
  /** The cell a local drop would land in (ghost), or -1. */
  readonly ghost: number;
  /** Seat of the ghost. */
  readonly ghostSeat: number;
}

function motionOf(state: FiarGame, local: number, attract: boolean, reduced: boolean): Motion {
  let fall: Motion['fall'];
  if (state.lastCell >= 0 && !reduced) {
    const row = Math.floor(state.lastCell / COLS);
    const frames = fallFrames(row);
    const v = state.board[state.lastCell]!;
    if (v !== 0 && state.lastFrames < frames + BOUNCE) {
      const k = state.lastFrames / frames;
      // Down as heavy things fall, then up once by a little: more after a long fall.
      const b = (state.lastFrames - frames) / BOUNCE;
      const at = k < 1 ? -1 + (row + 1) * k * k : row - (0.1 + 0.05 * row) * 4 * b * (1 - b);
      fall = { col: state.lastCell % COLS, seat: v - 1, cell: state.lastCell, row: at };
    }
  }
  let hover: Motion['hover'];
  let ghost = -1;
  if (state.phase === 'play') {
    const seat = attract ? state.turn : local;
    if (seat === 0 || seat === 1) {
      const col = state.cursor[seat]!;
      if (attract || state.turn === local) {
        hover = { col, seat };
        const r = dropRow(state.board, col);
        if (!attract && r >= 0) ghost = r * COLS + col;
      }
    }
  }
  return { fall, hover, ghost, ghostSeat: hover?.seat ?? 0 };
}

/** `GameModule.render`. */
export function renderFiar(state: FiarGame, view: Surface, ctx: FiarRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const look = lookFor(view, ctx);
  const lay = fiarLayout(view.width, view.height);
  const attract = ctx.mode === 'attract';
  const local = attract ? -1 : ctx.player;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.pal.base, fg: look.pal.text });
  const motion = motionOf(state, local, attract, look.reduced);
  const pixels = look.half && lay.cw >= 2;
  if (pixels) drawPixelBoard(view, lay, look, state, motion);
  else drawTextBoard(view, lay, look, state, motion);
  if (lay.zone > 0) drawStand(view, lay, look, motion.hover?.col ?? -1);
  if (ctx.chrome === false) return;
  const names = seatNames(ctx.mode, ctx.player, ctx.seats);
  const discs = discNames(look.mono, pixels);
  if (lay.header !== undefined) drawScore(view, lay, look, state, names, discs);
  if (ctx.me !== undefined) {
    // The two who play sit across the board from each other, each on the side of their name. In small
    // windows a line each: over the score and under the status, or else in a gap next to the board.
    const { board: b, header = b.y, status = b.y + b.height } = lay;
    const free = (row: number): boolean => row !== lay.header && row !== lay.status && (row < b.y || row >= b.y + b.height);
    drawAcross(view, talkAcross(view, b, ctx.me.seat, [header - 1, b.y - 1].filter(free), [status + 1, b.y + b.height].filter(free)), ctx.me.seat, ctx);
  } else if (ctx.talk !== undefined) drawTalk(view, talkBeside(view, lay.board, lay.header ?? 0), ctx, { centre: view.width >> 1 });
  if (lay.status !== undefined && ctx.menuOpen !== true) {
    const text = statusText(state, names, local, attract, view.width, look.tier >= 1, discs);
    centreText(view, lay.status, text.text, styleOf(look, text.kind), 0, view.width);
  }
}

// ─── Pixel board ─────────────────────────────────────────────────────────────────────────────────

/** Hole (and disc) radius in pixels for a cell of `cw × ph` pixels. */
export function holeRadius(cw: number, ph: number): number {
  const m = Math.min(cw, ph);
  // Small cells: as round as the pixels allow. Larger ones keep a band of face between holes.
  return Math.max(0.8, m / 2 - (m >= 8 ? 1.1 : m >= 6 ? 0.8 : m >= 4 ? 0.38 : 0.55));
}

/** Hole radius in compact (4 × 4 pixel) cells: the 3 × 3 square round the hole's centre pixel. */
export const COMPACT_R = 1.45;

function discPixel(A: Art, dx: number, dy: number, r: number, base: Color, glow: number): Color {
  if (A.flat) {
    // Two tones: the body and a highlight spot, no blends.
    if (r >= 2.4 && Math.hypot(dx + r * 0.42, dy + r * 0.42) < 0.8) return A.white;
    // The win glow is a ring round the disc, never the whole disc: the winner's colour stays
    // visible (a small disc keeps its colour; the lattice round it glows instead).
    return glow > 0.3 && r >= 2 && Math.hypot(dx, dy) > r - 1 ? A.mint : base;
  }
  const d = Math.sqrt(dx * dx + dy * dy);
  let c = mix(mix(base, A.white, 0.14), mix(base, A.black, 0.22), Math.max(0, Math.min(1, (dy / r + 1) / 2)));
  if (r >= 2 && d > r - 1) c = dx + dy < -r * 0.5 ? mix(base, A.white, 0.28) : mix(base, A.black, 0.32);
  else if (r >= 3 && Math.abs(d - r * 0.55) < 0.45) c = mix(c, A.black, 0.12);
  if (r >= 2.4 && Math.hypot(dx + r * 0.42, dy + r * 0.42) < 0.8) c = mix(base, A.white, 0.75);
  return glow > 0 ? mix(c, A.mint, glow) : c;
}

function holePixel(A: Art, dy: number, d: number, r: number, ghost: Color | undefined): Color {
  const c = r >= 2 && d > r - 1 && dy < 0 ? A.holeLip : A.hole;
  if (ghost === undefined) return c;
  return A.flat ? A.rim : mix(c, ghost, 0.3);
}

function drawPixelBoard(view: Surface, lay: FiarLayout, look: Look, state: FiarGame, m: Motion): void {
  const A = look.pal.art;
  const cw = lay.cw;
  const ph = 2 * lay.ch;
  // Compact cells (4 × 4 pixels, the 2-row cells of 60x24 windows and picker previews): a 3 × 3
  // disc or hole in the lower-right of each cell, so a one-pixel band of face runs between every
  // two holes, across and down; centred round holes would fill the cell and stacked discs merge.
  const compact = ph === 4 && cw === 4;
  const r = compact ? COMPACT_R : holeRadius(cw, ph);
  const cx = compact ? 2 : (cw - 1) / 2;
  const cy = compact ? 2 : (ph - 1) / 2;
  const gx = lay.grid.x;
  const gy = lay.grid.y * 2;
  const gh = ROWS * ph;
  const b = lay.board;
  const over = state.phase === 'over' && state.winner >= 0 && state.line !== null;
  const lineK = look.reduced ? 1 : Math.min(1, state.overFrames / LINE_ANIM);
  const pulse = look.reduced ? 0.35 : 0.22 + 0.2 * Math.abs(((state.overFrames % 36) / 18) - 1);
  const onLine = new Uint8Array(COLS * ROWS);
  if (over) for (const i of state.line!) onLine[i] = 1;
  const fallCy = m.fall === undefined ? 0 : gy + m.fall.row * ph + cy;
  const ghostColour = m.ghost >= 0 ? A.disc[m.ghostSeat] : undefined;

  // The face, the rims and the holes, row by row of pixels.
  for (let py = gy; py < gy + gh; py++) {
    const ly = py - gy;
    const row = Math.floor(ly / ph);
    const dy = ly - row * ph - cy;
    const shade = ly / gh;
    const faceRow = A.flat ? A.face : mix(A.face, A.faceLo, shade * 0.45);
    for (let px = b.x; px < b.x + b.width; px++) {
      const lx = px - gx;
      if (lx < 0 || lx >= COLS * cw) {
        view.plot(px, py, lx < 0 && !A.flat ? mix(A.rim, A.faceHi, 0.25) : A.rim);
        continue;
      }
      const col = Math.floor(lx / cw);
      const dx = lx - col * cw - cx;
      const d = Math.sqrt(dx * dx + dy * dy);
      const i = row * COLS + col;
      if (d <= r) {
        let colour: Color;
        const v = m.fall !== undefined && i === m.fall.cell ? 0 : state.board[i]!;
        if (v !== 0) {
          colour = discPixel(A, dx, dy, r, A.disc[v - 1]!, onLine[i] === 1 ? (A.flat ? pulse + 0.12 : pulse * 0.5) * lineK : 0);
          // The discs beside a winning line step back.
          if (over && onLine[i] === 0 && !A.flat) colour = mix(colour, A.hole, 0.4 * lineK);
        }
        else colour = holePixel(A, dy, d, r, i === m.ghost ? ghostColour : undefined);
        if (m.fall !== undefined && col === m.fall.col) {
          const fdy = py - fallCy;
          if (dx * dx + fdy * fdy <= r * r) colour = discPixel(A, dx, fdy, r, A.disc[m.fall.seat]!, 0);
        }
        // Soften the rim: the outermost band of a hole (or disc) shares a little of the face.
        if (!A.flat && r >= 2 && d > r - 0.35) colour = mix(colour, faceRow, 0.4);
        // Compact cells: round off the 3 × 3 square's corners the same way.
        else if (compact && !A.flat && d > 1.2) colour = mix(colour, faceRow, 0.45);
        view.plot(px, py, colour);
        continue;
      }
      let colour = faceRow;
      // A bevel round each hole: lit from above, so the lower rim catches the light.
      if (d <= r + 1 && r >= 2.8 && !A.flat) colour = dy > 0.5 ? mix(faceRow, A.faceHi, 0.6) : dy < -0.5 ? mix(faceRow, A.faceLo, 0.7) : faceRow;
      if (onLine[i] === 1 && d <= r + 1.1) colour = A.flat ? (lineK >= 1 ? A.mint : colour) : mix(colour, A.mint, 0.55 * lineK);
      view.plot(px, py, colour);
    }
  }

  // The drop zone: the waiting disc and a disc on its way in.
  const zy0 = b.y * 2;
  for (let py = zy0; py < gy; py++) {
    for (let px = gx; px < gx + COLS * cw; px++) {
      const lx = px - gx;
      const col = Math.floor(lx / cw);
      const dx = lx - col * cw - cx;
      let colour: Color | undefined;
      if (m.hover !== undefined && col === m.hover.col) {
        // Compact cells have a two-pixel drop zone: the waiting disc shows as a 3 × 2 counter there.
        const hdy = py - (compact ? gy - 1.5 : gy - r - 0.5);
        if (dx * dx + hdy * hdy <= r * r) colour = discPixel(A, dx, hdy, r, A.disc[m.hover.seat]!, 0);
      }
      if (m.fall !== undefined && col === m.fall.col) {
        const fdy = py - fallCy;
        if (dx * dx + fdy * fdy <= r * r) colour = discPixel(A, dx, fdy, r, A.disc[m.fall.seat]!, 0);
      }
      if (colour !== undefined) view.plot(px, py, colour);
    }
  }

  // The winning stroke, once the glow has come up: centre of the first disc to the last.
  if (over && lineK >= 1 && r >= 2) {
    const line = [...state.line!].sort((p, q) => p - q);
    const a = line[0]!;
    const z = line[line.length - 1]!;
    const ax = gx + (a % COLS) * cw + cx;
    const ay = gy + Math.floor(a / COLS) * ph + cy;
    const zx = gx + (z % COLS) * cw + cx;
    const zy = gy + Math.floor(z / COLS) * ph + cy;
    const steps = Math.ceil(Math.max(Math.abs(zx - ax), Math.abs(zy - ay)));
    for (let s = 0; s <= steps; s++) {
      const t = steps === 0 ? 0 : s / steps;
      view.plot(Math.round(ax + (zx - ax) * t), Math.round(ay + (zy - ay) * t), A.mint);
    }
  }
}

// ─── Text board ──────────────────────────────────────────────────────────────────────────────────

function token(v: Piece | number, wide: boolean, win: boolean): string {
  if (v === 0) return wide ? ' . ' : '.';
  const l = LETTER[v - 1]!;
  return wide ? (win ? `[${l}]` : `(${l})`) : l;
}

function drawTextBoard(view: Surface, lay: FiarLayout, look: Look, state: FiarGame, m: Motion): void {
  const pal = look.pal;
  const A = pal.art;
  const b = lay.board;
  const onLine = new Set(state.phase === 'over' && state.winner >= 0 ? (state.line ?? []) : []);
  const tiny = lay.zone === 0;
  const g1 = look.tier >= 1;
  const face: Style = look.mono ? {} : { fg: pal.rimGlyph, bg: A.rim };
  if (!tiny) {
    // The lattice: a rule at every column edge, and under every row of cells when they are tall
    // enough to keep one row for the disc.
    const vbar = g1 ? '│' : '|';
    const hbar = g1 ? '─' : '-';
    const cross = g1 ? '┼' : '+';
    const ruled = lay.ch >= 2;
    view.fill({ x: b.x, y: lay.grid.y, width: b.width, height: lay.grid.height }, look.mono ? {} : { bg: A.rim, fg: pal.rimGlyph });
    for (let y = lay.grid.y; y < lay.grid.y + lay.grid.height; y++) {
      const ry = y - lay.grid.y;
      const rule = ruled && ry % lay.ch === lay.ch - 1;
      if (rule) for (let x = lay.grid.x; x < lay.grid.x + lay.grid.width; x++) view.set(x, y, hbar, face);
      // Column c's rule is its own first column; colX(COLS) is the right rim.
      for (let c = 0; c <= COLS; c++) view.set(colX(lay, c), y, !rule ? vbar : c === 0 ? (g1 ? '├' : '+') : c === COLS ? (g1 ? '┤' : '+') : cross, face);
    }
  }
  const wide = lay.cw >= 4;
  for (let i = 0; i < COLS * ROWS; i++) {
    const rc = cellRect(lay, i);
    const v = state.board[i]!;
    const win = onLine.has(i);
    const t = token(v, wide, win);
    // The cell's room: right of its column rule, above its row rule.
    const innerX = tiny ? rc.x : rc.x + 1;
    const innerW = tiny ? rc.width : rc.width - 1;
    const innerH = tiny || lay.ch < 2 ? rc.height : rc.height - 1;
    const tx = innerX + Math.floor((innerW - t.length) / 2);
    const ty = rc.y + Math.floor((innerH - 1) / 2);
    let style: Style;
    if (look.mono) style = v === 0 ? { attrs: Attr.Dim } : { attrs: win ? Attr.Bold | Attr.Inverse : Attr.Bold };
    else if (v === 0) style = { fg: i === m.ghost ? legibleOn(A.disc[m.ghostSeat]!, A.hole, 3, [A.white]) : pal.holeDot, bg: A.hole };
    else style = { fg: win ? A.black : pal.discOnHole[v - 1]!, bg: win ? A.mint : A.hole, attrs: Attr.Bold };
    if (!look.mono && !tiny) view.fill({ x: innerX, y: rc.y, width: innerW, height: innerH }, { bg: A.hole, fg: pal.holeDot });
    view.text(tx, ty, i === m.ghost && v === 0 ? (wide ? ' + ' : '+') : t, style);
  }
  // The waiting disc, in the drop zone's last row.
  if (m.hover !== undefined && lay.zone > 0) {
    const t = token(m.hover.seat + 1, wide, false);
    const x = colX(lay, m.hover.col) + 1 + Math.floor((lay.cw - 1 - t.length) / 2);
    view.text(x, lay.grid.y - 1, t, look.mono ? { attrs: Attr.Bold } : { fg: pal.seatText[m.hover.seat]!, bg: pal.base, attrs: Attr.Bold });
  }
}

/** The stand under the board: the column numbers (the 1–7 keys), the aimed one lit. */
function drawStand(view: Surface, lay: FiarLayout, look: Look, aim: number): void {
  const b = lay.board;
  const y = lay.base;
  if (y >= view.height) return;
  const pal = look.pal;
  const A = pal.art;
  view.fill({ x: b.x, y, width: b.width, height: 1 }, look.mono ? {} : { bg: A.stand, fg: pal.standText }, look.mono ? '=' : ' ');
  for (let c = 0; c < COLS; c++) {
    const x = colX(lay, c) + Math.floor((lay.cw - 1) / 2);
    const on = c === aim;
    view.set(x, y, String(c + 1), look.mono ? { attrs: on ? Attr.Bold | Attr.Inverse : 0 } : { fg: on ? pal.standAim : pal.standText, bg: A.stand, attrs: on ? Attr.Bold : 0 });
  }
}

// ─── Text ────────────────────────────────────────────────────────────────────────────────────────

type Kind = 'text' | 'muted' | 'accent' | 'seat0' | 'seat1';

function styleOf(look: Look, kind: Kind): Style {
  if (look.mono) return kind === 'accent' ? { attrs: Attr.Bold } : {};
  const p = look.pal;
  const fg = kind === 'muted' ? p.muted : kind === 'accent' ? p.accent : kind === 'seat0' ? p.seatText[0] : kind === 'seat1' ? p.seatText[1] : p.text;
  return { fg, bg: p.base, ...(kind === 'accent' || kind === 'seat0' || kind === 'seat1' ? { attrs: Attr.Bold } : {}) };
}

function centreText(view: Surface, y: number, text: string, style: Style, x0: number, width: number): void {
  const w = Math.min(view.measure.width(text), width);
  view.text(x0 + Math.max(0, Math.floor((width - w) / 2)), y, text, style, width);
}

const seatKind = (seat: number): Kind => (seat === 0 ? 'seat0' : 'seat1');
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The status line: whose turn, or how the round ended. */
export function statusText(state: FiarGame, names: readonly [string, string], local: number, attract: boolean, width: number, unicode = true, discs: readonly [string, string] = DISC_NAME): { text: string; kind: Kind } {
  const short = width < 44;
  const sep = unicode ? '·' : '|';
  if (state.phase === 'over') {
    const name = names[state.winner] ?? '';
    const colour = discs[state.winner] ?? '';
    const head = state.winner < 0 ? 'Draw: the board is full' : name === 'You' ? 'You win!' : name === '' ? `${cap(colour)} wins` : `${name} wins`;
    // The hint only once Enter would be taken (the last disc has landed and the line lit up).
    if (attract || short || state.overFrames < NEXT_DELAY) return { text: head, kind: 'accent' };
    return { text: `${head} ${sep} Enter: next round`, kind: 'accent' };
  }
  const colour = discs[state.turn]!;
  // How to drop, until the first disc is in.
  const how = `Your move ${sep} 1-7, or ${unicode ? '←→' : 'arrows'} and Enter`;
  if (state.turn === local) return { text: state.round === 0 && !state.board.includes((local + 1) as Piece) && how.length <= width ? how : 'Your move', kind: seatKind(state.turn) };
  if (attract) return { text: `${cap(colour)} to move`, kind: seatKind(state.turn) };
  const dots = '.'.repeat(1 + (Math.floor(state.turnFrames / 8) % 3));
  return { text: `${names[state.turn]!} is thinking${dots}`, kind: 'muted' };
}

/** The score: a seat at each end of the board, its disc (or letter) first; draws between once there is one. */
function drawScore(view: Surface, lay: FiarLayout, look: Look, state: FiarGame, names: readonly [string, string], discs: readonly [string, string]): void {
  const y = lay.header!;
  const { x, width } = lay.board;
  const room = Math.max(1, Math.floor(width / 2) - 5);
  for (const seat of [0, 1] as const) {
    const bullet = bulletOf(seat, discs, look.tier);
    const count = String(state.tally[seat]!);
    // A name too long for its half gives way to its disc.
    const name = names[seat] === '' || view.measure.width(names[seat]) + count.length + 5 > room ? '' : `${names[seat]}  `;
    const mirror = seat === 1;
    const text = mirror ? `${count}  ${name === '' ? '' : `${names[seat]}  `}${bullet}` : `${bullet}  ${name}${count}`;
    const w = view.measure.width(text);
    const x0 = mirror ? x + width - w : x;
    // The mover is lit, and the winner at the end; the other waits.
    const lit = state.phase === 'over' ? state.winner === seat : state.turn === seat;
    view.text(x0, y, text, styleOf(look, lit ? seatKind(seat) : 'muted'), room);
    if (discs === DISC_NAME) view.text(mirror ? x0 + w - 1 : x0, y, bullet, { fg: legibleOn(look.pal.art.disc[seat]!, look.pal.base, 3, [mix(look.pal.art.disc[seat]!, look.pal.art.white, 0.3), look.pal.text]), bg: look.pal.base, attrs: Attr.Bold });
  }
  if (state.tally[2] > 0) centreText(view, y, `${state.tally[2]} drawn`, styleOf(look, 'muted'), x, width);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** The title card's finished round: cream wins on a rising diagonal. */
const TITLE_DROPS: readonly number[] = Object.freeze([3, 4, 4, 5, 6, 5, 5, 6, 6, 2, 6]);

/** `GameModule.titleCard`: a finished round under the game's name. */
export function drawFiarTitleCard(view: Surface, ctx: DrawCtx): void {
  const st = initFiar(0, { mode: 'attract' });
  st.board = emptyCells();
  TITLE_DROPS.forEach((col, k) => {
    const r = dropRow(st.board, col);
    if (r >= 0) st.board[r * COLS + col] = k % 2 === 0 ? 1 : 2;
  });
  st.phase = 'over';
  st.winner = 0;
  // Rising diagonal: bottom row col 3, then col 4 row 4, col 5 row 3, col 6 row 2.
  st.line = [5 * COLS + 3, 4 * COLS + 4, 3 * COLS + 5, 2 * COLS + 6];
  st.overFrames = LINE_ANIM;
  renderFiar(st, view, { ...ctx, mode: 'attract', player: 0, chrome: false });
  const title = 'FOUR IN A ROW';
  if (view.width >= title.length + 2 && view.height >= 3) {
    const lay = fiarLayout(view.width, view.height);
    const y = lay.header ?? Math.max(0, lay.board.y - 1);
    const look = lookFor(view, ctx);
    const x = Math.max(0, Math.floor((view.width - title.length - 2) / 2));
    const accent = ART.mint;
    const fg = legibleOn(ART.black, accent, MIN_TEXT_CONTRAST, [ctx.theme.text.onAccent, ART.white]);
    view.text(x, y, ` ${title} `, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: accent, attrs: Attr.Bold });
  }
}
