/**
 * Tic-Tac-Toe's renderer: the grid, the marks, the cursor and the round's end, drawn into any view.
 *
 * Marks come in three sizes: half-block pixel shapes (an X of two thick strokes, an O ring) when the
 * terminal has half blocks and the cells are at least three rows tall; three-row ASCII art on plain
 * terminals; a bold letter in small cells. X wears seat 1's theme colour and O seat 2's. The local
 * seat's cursor shows as a highlighted cell with a faint mark in it; empty cells carry their digit
 * (the 1–9 quick keys). Marks are written like by hand: the X stroke by stroke, the O around. A win
 * draws its line across the three cells and lets the others fade. Reduced motion shows the ends only.
 *
 * Over the board stands the score, one seat at each end with the mover's lit; under it one line.
 * Seat names come from the render context: "You" for the local seat, the other seat's own name (from
 * `ctx.seats`; "Bot" or "Rival" when the host gives none), and just X and O in attract previews.
 * Text comes from theme tokens checked against the surface (4.5:1 on every built-in theme): seat
 * colours name the seats where they read as text, else the primary text colour does.
 * Rendering reads the state and never changes it.
 */

import type { Color, DrawCtx, RenderCtx, SeatInfo, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_TEXT_CONTRAST, hex, legibleOn, mix } from '../../engine/contracts/index.js';
import { drawAcross, drawTalk, talkAcross, talkBeside } from '../../engine/util/talk-bubble.js';
import { LINE_ANIM, NEXT_DELAY, PLACE_ANIM, initTtt, type TttGame } from './module-state.js';
import { cellRect, tttLayout, type TttLayout } from './surface-layout.js';

/** What the renderer reads from the context (`chrome: false` draws the board alone, for the title card). */
export type TttRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player' | 'seats'> & Partial<Pick<RenderCtx, 'quitKey' | 'menuOpen' | 'talk' | 'me'>> & { readonly chrome?: boolean };

const WHITE = hex('#FFFFFF');
const BLACK = hex('#000000');

interface Look {
  readonly mono: boolean;
  readonly half: boolean;
  readonly tier: number;
  readonly base: Color;
  readonly line: Color;
  readonly text: Color;
  readonly hover: Color;
  readonly mark: readonly [Color, Color];
  readonly accent: Color;
  /** Text forms of the seat colours, the muted level and the accent (each 4.5:1 on `base`). */
  readonly markText: readonly [Color, Color];
  readonly mutedText: Color;
  readonly accentText: Color;
}

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const t = ctx.theme;
  const mono = view.caps.colorDepth === 'mono';
  const text = (c: Color): Color => legibleOn(c, t.surface.base, MIN_TEXT_CONTRAST, [t.text.secondary, t.text.primary]);
  return {
    mono,
    half: !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half'),
    tier: view.caps.glyphTier,
    base: t.surface.base,
    line: t.border.strong,
    text: t.text.primary,
    hover: t.focus.hoverBg,
    mark: [t.players[0], t.players[1]],
    accent: t.accent.primary,
    markText: [legibleOn(t.players[0], t.surface.base, MIN_TEXT_CONTRAST, [t.text.primary]), legibleOn(t.players[1], t.surface.base, MIN_TEXT_CONTRAST, [t.text.primary])],
    mutedText: text(t.text.muted),
    accentText: text(t.accent.primary),
  };
}

/**
 * Seat names for the labels (none in attract previews, where the marks say it all): "You" for the
 * local seat, the other seat's own name when the host gave seats, else "Bot" ("Rival" over LAN).
 */
export function seatNames(mode: RenderCtx['mode'], local: number, seats?: readonly SeatInfo[]): readonly [string, string] {
  if (mode === 'attract') return ['', ''];
  const otherSeat = local === 1 ? 0 : 1;
  const given = seats?.[otherSeat]?.name.trim();
  const other = given !== undefined && given !== '' ? given : mode === 'lan' ? 'Rival' : 'Bot';
  return local === 1 ? [other, 'You'] : ['You', other];
}

const MARK = ['X', 'O'] as const;

/** `GameModule.render`. */
export function renderTtt(state: TttGame, view: Surface, ctx: TttRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const look = lookFor(view, ctx);
  const lay = tttLayout(view.width, view.height);
  const attract = ctx.mode === 'attract';
  const local = attract ? -1 : ctx.player;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.base, fg: look.text });
  drawGrid(view, lay, look);
  const cursorOn = state.phase === 'play' && state.turn === local;
  for (let i = 0; i < 9; i++) drawCell(view, lay, look, state, i, cursorOn && state.cursor[local]! === i, local, ctx.reducedMotion);
  if (state.line !== null && look.half && lay.ch >= 2) drawWinStroke(view, lay, look, state, ctx.reducedMotion);
  if (ctx.chrome === false) return;
  const names = seatNames(ctx.mode, ctx.player, ctx.seats);
  if (lay.header !== undefined) drawScore(view, lay, look, state, names);
  if (ctx.me !== undefined) {
    // The two who play sit across the board from each other, each on the side of their name. In small
    // windows a line each: over the score and under the status, or else in the gaps next to the board.
    const { board: b, header = 0, status = view.height } = lay;
    drawAcross(view, talkAcross(view, b, ctx.me.seat, [header - 1, b.y - 1], [status + 1, b.y + b.height]), ctx.me.seat, ctx);
  } else if (ctx.talk !== undefined) drawTalk(view, talkBeside(view, lay.board, lay.header ?? 0), ctx, { centre: view.width >> 1 });
  if (lay.status !== undefined && ctx.menuOpen !== true) {
    const text = statusText(state, names, local, attract, view.width, look.tier >= 1 ? '·' : '|');
    centreText(view, lay.status, text.text, styleOf(look, text.kind), 0, view.width);
  }
}

// ─── Grid and cells ──────────────────────────────────────────────────────────────────────────────

function drawGrid(view: Surface, lay: TttLayout, look: Look): void {
  const b = lay.board;
  const g1 = look.tier >= 1;
  const v = g1 ? '│' : '|';
  const h = g1 ? '─' : '-';
  const x = g1 ? '┼' : '+';
  const style: Style = look.mono ? {} : { fg: look.line, bg: look.base };
  for (let k = 1; k <= 2; k++) {
    const gx = b.x + k * (lay.cw + 1) - 1;
    const gy = b.y + k * (lay.ch + 1) - 1;
    for (let yy = b.y; yy < b.y + b.height; yy++) view.set(gx, yy, v, style);
    for (let xx = b.x; xx < b.x + b.width; xx++) view.set(xx, gy, h, style);
  }
  for (let ky = 1; ky <= 2; ky++) for (let kx = 1; kx <= 2; kx++) view.set(b.x + kx * (lay.cw + 1) - 1, b.y + ky * (lay.ch + 1) - 1, x, style);
}

function drawCell(view: Surface, lay: TttLayout, look: Look, state: TttGame, i: number, cursor: boolean, local: number, reduced: boolean): void {
  const r = cellRect(lay, i);
  const v = state.board[i]!;
  const onLine = state.line?.includes(i) === true;
  const ended = reduced ? 1 : Math.min(1, state.overFrames / LINE_ANIM);
  const pulse = reduced ? 0.5 : 0.35 + 0.25 * Math.abs(((state.overFrames % 30) / 15) - 1);
  let bg = look.base;
  if (onLine && state.winner >= 0) bg = mix(look.base, look.mark[state.winner]!, ended * pulse);
  else if (cursor) bg = look.hover;
  else if (i === state.lastCell && state.lastFrames < PLACE_ANIM && !reduced) bg = mix(look.base, WHITE, 0.08 * (1 - state.lastFrames / PLACE_ANIM));
  if (!look.mono) view.fill(r, { bg });
  else if (cursor || onLine) view.fill(r, { attrs: Attr.Inverse });
  if (v >= 0) {
    const drawn = reduced || i !== state.lastCell ? 1 : Math.min(1, (state.lastFrames + 1) / PLACE_ANIM);
    // Marks off the winning line step back; after a draw all do, a little.
    const back = state.phase === 'over' && !onLine ? ended * (state.line === null ? 0.35 : 0.6) : 0;
    drawMark(view, r, look, v, bg, drawn, back, false);
  } else if (cursor && local >= 0) {
    drawMark(view, r, look, local, bg, 1, 0, true);
  } else if (state.phase === 'play' && lay.cw >= 3 && local >= 0) {
    // The digit that places here, in the corner (centred in one-row cells).
    const dx = lay.ch >= 2 ? r.x : r.x + Math.floor(r.width / 2);
    view.set(dx, r.y, String(i + 1), look.mono ? { attrs: Attr.Dim } : { fg: legibleOn(look.mutedText, bg, MIN_TEXT_CONTRAST, [look.text]), bg });
  }
}

/** A mark in rect `r`: pixel shape, ASCII art or a letter, by size and terminal. */
function drawMark(view: Surface, r: { x: number; y: number; width: number; height: number }, look: Look, seat: number, bg: Color, drawn: number, back: number, ghost: boolean): void {
  const colour = ghost ? mix(bg, look.mark[seat]!, 0.35) : mix(look.mark[seat]!, bg, back);
  if (look.half && r.height >= 3) {
    pixelMark(view, r, seat, colour, drawn);
    return;
  }
  const style: Style = look.mono ? { attrs: ghost ? Attr.Dim : Attr.Bold } : { fg: ghost ? colour : legibleOn(colour, bg, 3, [look.mark[seat]!, look.text]), bg, attrs: ghost ? 0 : Attr.Bold };
  if (r.height >= 3 && r.width >= 5) {
    const art = seat === 0 ? ['\\ /', ' X ', '/ \\'] : ['.-.', '| |', "'-'"];
    const x = r.x + Math.floor((r.width - 3) / 2);
    const y = r.y + Math.floor((r.height - 3) / 2);
    art.forEach((row, k) => view.text(x, y + k, row, style));
    return;
  }
  view.set(r.x + Math.floor(r.width / 2), r.y + Math.floor(r.height / 2), MARK[seat]!, style);
}

/**
 * X as two thick diagonals, O as a ring, in half-block pixels. `drawn` (0–1) is how far the pen has
 * come: down one stroke of the X and then the other, or around the O from the top.
 */
function pixelMark(view: Surface, r: { x: number; y: number; width: number; height: number }, seat: number, colour: Color, drawn: number): void {
  const pw = r.width;
  const ph = r.height * 2;
  const cx = (pw - 1) / 2;
  const cy = (ph - 1) / 2;
  const size = Math.min(pw, ph) * 0.38;
  const thick = Math.max(0.75, Math.min(pw, ph) * 0.09);
  // Where the pen is on each stroke, from the top (-size) to the bottom (+size).
  const pen = (part: number): number => (part >= 1 ? Infinity : -size - 0.5 + (2 * size + 1) * Math.max(0, part));
  const [first, second] = [pen(drawn * 2), pen(drawn * 2 - 1)];
  const turned = drawn >= 1 ? Infinity : drawn * 2 * Math.PI;
  for (let py = 0; py < ph; py++) {
    for (let px = 0; px < pw; px++) {
      const dx = px - cx;
      const dy = py - cy;
      let ink: boolean;
      if (seat === 0) {
        const inBox = Math.abs(dx) <= size + 0.5 && Math.abs(dy) <= size + 0.5;
        ink = inBox && ((Math.abs(dx - dy) <= thick * 1.42 && dy <= first) || (Math.abs(dx + dy) <= thick * 1.42 && dy <= second && drawn > 0.5));
      } else {
        const d = Math.sqrt(dx * dx + dy * dy);
        ink = Math.abs(d - size) <= thick && (turned === Infinity || (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI) <= turned);
      }
      if (ink) view.plot(r.x + px, r.y * 2 + py, colour);
    }
  }
}

/** The win line: a bright stroke from the first cell's centre to the last, drawn over time. */
function drawWinStroke(view: Surface, lay: TttLayout, look: Look, state: TttGame, reduced: boolean): void {
  const line = state.line!;
  const a = cellRect(lay, line[0]!);
  const b = cellRect(lay, line[2]!);
  const ax = a.x + (a.width - 1) / 2;
  const ay = a.y * 2 + a.height - 0.5;
  const bx = b.x + (b.width - 1) / 2;
  const by = b.y * 2 + b.height - 0.5;
  const k = reduced ? 1 : Math.min(1, state.overFrames / LINE_ANIM);
  const colour = mix(look.mark[state.winner]!, WHITE, 0.45);
  const steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * k);
  const wide = lay.ch >= 5 ? 2 : 1;
  for (let s = 0; s <= steps; s++) {
    const t = steps === 0 ? 0 : (s / steps) * k;
    view.fillPixels({ x: Math.round(ax + (bx - ax) * t), y: Math.round(ay + (by - ay) * t), width: wide, height: wide }, colour);
  }
}

// ─── Text ────────────────────────────────────────────────────────────────────────────────────────

type Kind = 'text' | 'muted' | 'accent' | 'x' | 'o';

function styleOf(look: Look, kind: Kind): Style {
  if (look.mono) return kind === 'accent' ? { attrs: Attr.Bold } : {};
  const fg = kind === 'muted' ? look.mutedText : kind === 'accent' ? look.accentText : kind === 'x' ? look.markText[0] : kind === 'o' ? look.markText[1] : look.text;
  return { fg, bg: look.base, ...(kind === 'accent' || kind === 'x' || kind === 'o' ? { attrs: Attr.Bold } : {}) };
}

function centreText(view: Surface, y: number, text: string, style: Style, x0: number, width: number): void {
  const w = Math.min(view.measure.width(text), width);
  view.text(x0 + Math.max(0, Math.floor((width - w) / 2)), y, text, style, width);
}

/** The status line: whose turn, or how the round ended. */
export function statusText(state: TttGame, names: readonly [string, string], local: number, attract: boolean, viewW: number, sep = '·'): { text: string; kind: Kind } {
  const short = viewW < 34;
  if (state.phase === 'over') {
    const name = names[state.winner] ?? '';
    const head = state.winner < 0 ? 'Draw' : name === 'You' ? 'You win!' : name === '' ? `${MARK[state.winner]!} wins` : `${name} wins`;
    if (attract) return { text: head, kind: 'accent' };
    // The hint once Enter works, and only when the whole line fits: a long name must not cut it mid-word.
    const full = `${head} ${sep} Enter: next round`;
    return { text: short || state.overFrames < NEXT_DELAY || full.length > viewW ? head : full, kind: 'accent' };
  }
  const mover = names[state.turn]!;
  // How to place, until the first mark is down.
  const how = `Your move ${sep} 1-9, or arrows and Enter`;
  if (state.turn === local) return { text: state.round === 0 && !state.board.includes(local) && how.length <= viewW ? how : 'Your move', kind: state.turn === 0 ? 'x' : 'o' };
  if (attract) return { text: `${MARK[state.turn]!} to move`, kind: state.turn === 0 ? 'x' : 'o' };
  const dots = '.'.repeat(1 + (Math.floor(state.turnFrames / 8) % 3));
  return { text: `${mover} is thinking${dots}`, kind: 'muted' };
}

/** The score: X's seat at the left end, O's at the right, draws between once there is one. */
function drawScore(view: Surface, lay: TttLayout, look: Look, state: TttGame, names: readonly [string, string]): void {
  const y = lay.header!;
  const { x, width } = lay.score;
  const room = Math.max(1, Math.floor(width / 2) - 6);
  const sides = names.map((n, seat) => {
    const name = view.measure.width(n) > room - 6 ? '' : n;
    const parts = [MARK[seat]!, name, String(state.tally[seat]!)].filter((p) => p !== '');
    return (seat === 0 ? parts : parts.reverse()).join('  ');
  });
  for (const seat of [0, 1] as const) {
    const text = sides[seat]!;
    // The mover is lit, and the winner at the end; the other waits.
    const lit = state.phase === 'over' ? state.winner === seat : state.turn === seat;
    view.text(seat === 0 ? x : x + width - view.measure.width(text), y, text, styleOf(look, lit ? (seat === 0 ? 'x' : 'o') : 'muted'), room);
  }
  if (state.tally[2] > 0) centreText(view, y, `${state.tally[2]} drawn`, styleOf(look, 'muted'), x, width);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** `GameModule.titleCard`: a finished round (X's diagonal) under the game's name. */
export function drawTttTitleCard(view: Surface, ctx: DrawCtx): void {
  const st = initTtt(0, { mode: 'attract' });
  st.board = [0, 1, -1, -1, 0, 1, -1, -1, 0];
  st.phase = 'over';
  st.winner = 0;
  st.line = [0, 4, 8];
  st.overFrames = LINE_ANIM;
  renderTtt(st, view, { ...ctx, mode: 'attract', player: 0, chrome: false });
  const title = 'TIC-TAC-TOE';
  if (view.width >= title.length + 2 && view.height >= 3) {
    const lay = tttLayout(view.width, view.height);
    const y = lay.header ?? Math.max(0, lay.board.y - 2);
    const look = lookFor(view, ctx);
    const x = Math.max(0, Math.floor((view.width - title.length - 2) / 2));
    const fg = legibleOn(mix(look.accent, BLACK, 0.75), look.accent, MIN_TEXT_CONTRAST, [ctx.theme.text.onAccent, BLACK, WHITE]);
    view.text(x, y, ` ${title} `, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: look.accent, attrs: Attr.Bold });
  }
}
