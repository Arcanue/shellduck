/**
 * Chess's renderer: the board, the men, the side panel (players, clocks, captured men, the score
 * sheet, the buttons), one line of words under the board (whose move, the move being typed, how it
 * ended), the setup card and the promotion choice, in any view.
 *
 * Three looks, picked from the terminal and the room there is (surface-layout.ts decides the room,
 * and never looks at the terminal, so a click lands on what was drawn):
 * - **Pixels** (half blocks, colour, squares of 8 pixels or more): the game's own sprites
 *   (pieces.ts), outlined so cream and ink men both stand out on sage and teal squares.
 * - **Glyphs** (colour, smaller squares): the chess glyphs on the same squares, cream for White and
 *   ink for Black. On ASCII-only terminals: letters on a tile of the man's colour.
 * - **Letters** (no colour): K Q R B N P for White and k q r b n p for Black, dark squares hatched,
 *   and every state as a mark around the letter: `[K]` the cursor, `<K>` the piece in hand, `*` a
 *   square it can go to, `>k<` a capture on offer, `+K+` a king in check.
 *
 * Seat names come from the render context ("You" for the local seat). Rendering reads the state and
 * never changes it.
 */

import type { Color, DrawCtx, Rect, RenderCtx, SeatInfo, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, mix } from '../../engine/contracts/index.js';
import { drawOwnTalk, drawTalk, talkHeight, talkPictured } from '../../engine/util/talk-bubble.js';
import { BISHOP, BLACK, FLAG_EP, KING, KNIGHT, PAWN, QUEEN, ROOK, WHITE, moveFlags, moveFrom, moveTo, type Side } from './logic.js';
import { clockText } from './module-agent.js';
import {
  BUMP_FRAMES,
  BUTTONS,
  MOVE_ANIM,
  NEXT_DELAY,
  PROMO_PIECES,
  SETUP_ROWS,
  SIM_HZ,
  canUndo,
  cellOfSquare,
  clockOn,
  initChess,
  loadPosition,
  seatOf,
  sideOf,
  turnSeat,
  typedMatches,
  typedMove,
  whiteAtBottom,
  type ChessGame,
  type EndReason,
} from './module-state.js';
import { blend, glyphOn, markOn, paletteFor, squareColour, type Art, type ChessPalette, type Tint } from './palette.js';
import { CELL_BODY, CELL_LIT, CELL_NONE, CELL_OUTLINE, CELL_SHADE, sprite, spriteFor } from './pieces.js';
import { CYCLE_PREV, SETUP_LABELS, SETUP_TITLES, cellRect, chessLayout, setupLayout, type ChessLayout } from './surface-layout.js';

/** What the renderer reads from the context (`chrome: false` draws the board alone, for the title card). */
export type ChessRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player'> & Partial<Pick<RenderCtx, 'seats' | 'alpha' | 'menuOpen' | 'talk' | 'me'>> & { readonly chrome?: boolean };

interface Look {
  readonly mono: boolean;
  readonly half: boolean;
  readonly tier: number;
  readonly pal: ChessPalette;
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

/** How the men are drawn. */
export type BoardLook = 'pixels' | 'glyphs' | 'tiles' | 'letters';

/** The look for a terminal and a square width (see the file comment). */
export function boardLook(mono: boolean, half: boolean, tier: number, sw: number): BoardLook {
  if (mono) return 'letters';
  if (half && sw >= 8) return 'pixels';
  return tier >= 1 ? 'glyphs' : 'tiles';
}

/** Filled chess glyphs by piece type; both sides use them, in their own colour. */
const GLYPH = ['', '♟', '♞', '♝', '♜', '♛', '♚'] as const;
const LETTER = ['', 'P', 'N', 'B', 'R', 'Q', 'K'] as const;

/** A man as a letter: uppercase White, lowercase Black. */
export function pieceLetter(piece: number): string {
  const l = LETTER[Math.abs(piece)] ?? '?';
  return piece > 0 ? l : l.toLowerCase();
}

// ─── What is on each square this frame ───────────────────────────────────────────────────────────

/** One board cell as drawn (index = row × 8 + column from the top left of the picture). */
interface CellView {
  piece: number;
  tint: Tint;
  cursor: boolean;
  /** A square the piece in hand (or the typed move) can go to. */
  target: boolean;
  /** The piece here is the one in hand. */
  held: boolean;
}

interface Scene {
  readonly cells: CellView[];
  /** White at the bottom of the picture. */
  readonly whiteDown: boolean;
  /** The seat whose view this is (-1 in previews). */
  readonly local: number;
  /** The piece sliding to its square: its cell, where it came from, and how far along it is (0..1). */
  readonly slide: { readonly cell: number; readonly from: number; readonly t: number } | undefined;
  /** The man just taken there, still to be seen while the other arrives. */
  readonly taken: number;
  /** Pixels the men in hand are off by: a refused move shakes its square. */
  readonly shake: number;
}

function sceneOf(state: ChessGame, local: number, alpha: number, reduced: boolean): Scene {
  const viewer: number = local === 0 || local === 1 ? local : -1;
  const whiteDown = viewer < 0 ? true : whiteAtBottom(state, viewer);
  const cellOf = (sq: number): number => (whiteDown ? sq : 63 - sq);
  const cells: CellView[] = [];
  for (let cell = 0; cell < 64; cell++) cells.push({ piece: state.board[whiteDown ? cell : 63 - cell] ?? 0, tint: 'none', cursor: false, target: false, held: false });
  const playing = state.phase === 'play';
  if (state.lastFrom >= 0 && state.lastTo >= 0 && state.moves.length > 0) {
    cells[cellOf(state.lastFrom)]!.tint = 'last';
    cells[cellOf(state.lastTo)]!.tint = 'last';
  }
  if (state.check && state.phase !== 'setup') {
    const king = state.board.indexOf(KING * state.side);
    if (king >= 0) cells[cellOf(king)]!.tint = 'check';
  }
  if (viewer >= 0 && playing) {
    const myTurn = turnSeat(state) === viewer;
    let held = state.selected[viewer]!;
    const typed = state.typed[viewer]!;
    const mark = (from: number): void => {
      for (const m of state.legal) {
        if (moveFrom(m) !== from) continue;
        const c = cells[cellOf(moveTo(m))]!;
        c.target = true;
        if (c.piece !== 0 || (moveFlags(m) & FLAG_EP) !== 0) c.tint = 'capture';
      }
    };
    if (typed !== '' && myTurn) {
      // A typed move previews itself: its piece when the letters so far name one, and where it could go.
      const matches = typedMatches(state, typed);
      const froms = new Set(matches.map(moveFrom));
      held = froms.size === 1 ? moveFrom(matches[0]!) : -1;
      for (const m of matches) {
        const c = cells[cellOf(moveTo(m))]!;
        c.target = true;
        if (c.piece !== 0 || (moveFlags(m) & FLAG_EP) !== 0) c.tint = 'capture';
      }
    } else if (held >= 0 && myTurn) mark(held);
    if (held >= 0) {
      const c = cells[cellOf(held)]!;
      c.held = true;
      c.tint = 'select';
      // A piece being dragged shows on the square it is over.
      const over = state.dragOver[viewer]!;
      if (state.dragFrom[viewer] === held && over >= 0 && over !== held) {
        const to = cells[cellOf(over)]!;
        if (to.target || to.piece === 0) {
          to.piece = c.piece;
          to.held = true;
          c.piece = 0;
          c.held = false;
        }
      }
    }
    cells[cellOf(state.cursor[viewer]!)]!.cursor = true;
  }
  let slide: Scene['slide'];
  if (!reduced && state.phase !== 'setup' && state.lastTo >= 0 && state.moveFrames < MOVE_ANIM && state.moves.length > 0) {
    const k = Math.min(1, (state.moveFrames + alpha) / MOVE_ANIM);
    slide = { cell: cellOf(state.lastTo), from: cellOf(state.lastFrom), t: 1 - (1 - k) * (1 - k) };
  }
  const san = state.sans[state.sans.length - 1] ?? '';
  // En passant takes a man from another square: that one just goes.
  const passed = (moveFlags(state.moves[state.moves.length - 1] ?? 0) & FLAG_EP) !== 0;
  const taken = slide !== undefined && san.includes('x') && !passed ? (state.captured[state.captured.length - 1] ?? 0) : 0;
  const bump = viewer >= 0 && !reduced && playing ? BUMP_FRAMES - state.bump[viewer]! : BUMP_FRAMES;
  return { cells, whiteDown, local: viewer, slide, taken, shake: state.phase === 'play' && bump < SHAKE.length ? SHAKE[bump]! : 0 };
}

/** Columns a refused square is off by, step by step. */
const SHAKE: readonly number[] = Object.freeze([1, 1, -1, -1, 1, 1, -1, -1]);

const isDark = (cell: number): boolean => (((cell >> 3) + (cell & 7)) & 1) === 1;

// ─── The board ───────────────────────────────────────────────────────────────────────────────────

/** The row a square's glyph sits on. */
export function glyphRow(lay: ChessLayout, row: number): number {
  return lay.board.y + row * lay.sh + (lay.shift ? 1 : Math.floor((lay.sh - 1) / 2));
}

/** The column a square's glyph sits on. */
export function glyphCol(lay: ChessLayout, col: number): number {
  return lay.board.x + col * lay.sw + (lay.sw >= 4 ? Math.floor((lay.sw - 1) / 2) : 0);
}

function drawPixelBoard(view: Surface, lay: ChessLayout, look: Look, scene: Scene): void {
  const A = look.pal.art;
  const s = lay.sw;
  const x0 = lay.board.x;
  const y0 = lay.board.y * 2;
  const sp = spriteFor(s);
  for (let cell = 0; cell < 64; cell++) {
    const c = scene.cells[cell]!;
    const px = x0 + (cell & 7) * s;
    const py = y0 + (cell >> 3) * s;
    const dark = isDark(cell);
    const bg = squareColour(A, dark, c.tint);
    // On large squares a soft bevel: the top and left edge a touch lighter, the others a touch darker.
    const bevel = s >= 12;
    const hi = bevel ? blend(A, bg, A.paper, 0.1) : bg;
    const lo = bevel ? blend(A, bg, A.ink, 0.14) : bg;
    for (let dy = 0; dy < s; dy++) {
      for (let dx = 0; dx < s; dx++) view.plot(px + dx, py + dy, dy === 0 || dx === 0 ? hi : dy === s - 1 || dx === s - 1 ? lo : bg);
    }
    if (c.target && c.piece === 0) {
      // A dot in the middle: this square is on offer.
      const dot = dark ? A.dotOnDark : A.dotOnLight;
      const r = s >= 12 ? 2 : 1;
      const m = s / 2;
      for (let dy = -r; dy < r; dy++) {
        for (let dx = -r; dx < r; dx++) {
          if (r === 2 && (dx === -2 || dx === 1) && (dy === -2 || dy === 1)) continue;
          view.plot(px + m + dx, py + m + dy, dot);
        }
      }
    }
  }
  /** `gone` (0–1) is how much of the man has crumbled away. */
  const drawSprite = (piece: number, px: number, py: number, gone = 0): void => {
    if (piece === 0 || sp === undefined) return;
    const white = piece > 0;
    const grid = sprite(Math.abs(piece), sp.size);
    for (let dy = 0; dy < sp.size; dy++) {
      for (let dx = 0; dx < sp.size; dx++) {
        const code = grid[dy * sp.size + dx]!;
        if (code === CELL_NONE || (code === CELL_OUTLINE && !sp.outline)) continue;
        if (gone > 0 && ((dx * 7 + dy * 13 + dx * dy * 3) % 16) / 16 < gone) continue;
        let colour: Color;
        if (code === CELL_OUTLINE) colour = white ? A.whiteEdge : A.blackEdge;
        else if (code === CELL_LIT) colour = white ? A.whiteLit : A.blackLit;
        else if (code === CELL_SHADE) colour = white ? A.whiteShade : A.blackShade;
        else colour = white ? A.white : A.black;
        view.plot(px + sp.inset + dx, py + sp.inset + dy, colour);
      }
    }
  };
  for (let cell = 0; cell < 64; cell++) {
    if (scene.slide?.cell === cell) continue;
    const c = scene.cells[cell]!;
    drawSprite(c.piece, x0 + (cell & 7) * s + (c.cursor ? scene.shake : 0), y0 + (cell >> 3) * s);
  }
  if (scene.slide !== undefined) {
    const { cell, from, t } = scene.slide;
    if (scene.taken !== 0) drawSprite(scene.taken, x0 + (cell & 7) * s, y0 + (cell >> 3) * s, t);
    const fx = (from & 7) + ((cell & 7) - (from & 7)) * t;
    const fy = (from >> 3) + ((cell >> 3) - (from >> 3)) * t;
    drawSprite(scene.cells[cell]!.piece, x0 + Math.round(fx * s), y0 + Math.round(fy * s));
  }
  // The cursor: a frame round its square, drawn last so that nothing hides it.
  for (let cell = 0; cell < 64; cell++) {
    if (!scene.cells[cell]!.cursor) continue;
    const px = x0 + (cell & 7) * s;
    const py = y0 + (cell >> 3) * s;
    for (let d = 0; d < s; d++) {
      view.plot(px + d, py, A.cursor);
      view.plot(px + d, py + s - 1, A.cursor);
      view.plot(px, py + d, A.cursor);
      view.plot(px + s - 1, py + d, A.cursor);
    }
  }
}

function dimBoard(view: Surface, lay: ChessLayout, look: Look): void {
  const b = lay.board;
  for (let py = b.y * 2; py < (b.y + b.height) * 2; py++) for (let px = b.x; px < b.x + b.width; px++) view.plot(px, py, mix(view.pixelAt(px, py), look.pal.base, 0.62));
}

/** The three cells round a square's glyph: what stands left of it, on it and right of it. */
function token(c: CellView, kind: BoardLook, tier: number): readonly [string, string, string] {
  const man = c.piece === 0 ? '' : kind === 'glyphs' ? GLYPH[Math.abs(c.piece)]! : pieceLetter(c.piece);
  const dot = tier >= 1 ? '•' : '*';
  const mid = man !== '' ? man : c.target ? dot : ' ';
  if (c.cursor) return ['[', mid, ']'];
  if (kind !== 'letters') return [' ', mid, ' '];
  // Without colour every state is a pair of marks round the letter.
  if (c.held) return ['<', mid, '>'];
  if (c.tint === 'check') return ['+', mid, '+'];
  if (c.tint === 'capture') return ['>', mid, '<'];
  return [' ', mid, ' '];
}

function drawCellBoard(view: Surface, lay: ChessLayout, look: Look, scene: Scene, kind: BoardLook): void {
  const A = look.pal.art;
  const b = lay.board;
  const mono = kind === 'letters';
  const bgOf = (cell: number): Color => squareColour(A, isDark(cell), scene.cells[cell]!.tint);
  const hatch = look.tier >= 1 ? '░' : ':';
  // A man on his way is drawn last, over the squares he passes; until then the man he takes still stands.
  const slide = mono ? undefined : scene.slide;
  for (let cell = 0; cell < 64; cell++) {
    const c = slide?.cell === cell ? { ...scene.cells[cell]!, piece: scene.taken } : scene.cells[cell]!;
    const col = cell & 7;
    const row = cell >> 3;
    const x = b.x + col * lay.sw;
    const y = b.y + row * lay.sh;
    const gy = glyphRow(lay, row);
    const gx = glyphCol(lay, col);
    const bg = bgOf(cell);
    if (mono) {
      // Dark squares are hatched on every row but the one the letter stands on.
      if (isDark(cell)) {
        if (lay.sw < 4) {
          if (c.piece === 0 && !c.target && !c.cursor) view.set(x, y, look.tier >= 1 ? '·' : '.', { attrs: Attr.Dim });
        } else {
          for (let dy = 0; dy < lay.sh; dy++) if (y + dy !== gy) view.fill({ x, y: y + dy, width: lay.sw, height: 1 }, { attrs: Attr.Dim }, hatch);
        }
      }
    } else if (lay.shift && look.half) {
      // Half a row down: the row above the glyph is shared with the square over it.
      const over = row === 0 ? look.pal.base : bgOf(cell - 8);
      view.fill({ x, y, width: lay.sw, height: 1 }, { fg: bg, bg: over }, '▄');
      view.fill({ x, y: y + 1, width: lay.sw, height: 1 }, { bg });
      if (row === 7) view.fill({ x, y: y + 2, width: lay.sw, height: 1 }, { fg: bg, bg: look.pal.base }, '▀');
    } else {
      view.fill({ x, y, width: lay.sw, height: lay.sh }, { bg });
    }
    const [left, mid, right] = token(c, kind, look.tier);
    const white = c.piece > 0;
    let midStyle: Style;
    let sideStyle: Style;
    if (mono) {
      midStyle = { attrs: c.piece === 0 ? 0 : c.held ? Attr.Bold | Attr.Inverse : Attr.Bold };
      sideStyle = { attrs: Attr.Bold };
    } else {
      sideStyle = { fg: markOn(A, A.cursor, bg), bg, attrs: Attr.Bold };
      if (c.piece === 0) midStyle = { fg: markOn(A, isDark(cell) ? A.dotOnDark : A.dotOnLight, bg), bg };
      else if (kind === 'tiles') midStyle = { fg: white ? A.ink : A.paper, bg: white ? A.white : A.black, attrs: Attr.Bold };
      else midStyle = { fg: glyphOn(A, white, bg), bg, attrs: white ? Attr.Bold : 0 };
    }
    if (mid !== ' ') view.set(gx, gy, mid, midStyle);
    if (lay.sw >= 4) {
      if (left !== ' ') view.set(gx - 1, gy, left, sideStyle);
      if (right !== ' ') view.set(gx + 1, gy, right, sideStyle);
    } else if (c.cursor || (mono && c.held)) {
      // Two columns a square: no room for marks, so the cell itself is inverted.
      view.set(gx, gy, mid === ' ' ? (look.tier >= 1 ? '·' : '.') : mid, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: bg, bg: markOn(A, A.cursor, bg), attrs: Attr.Bold });
    }
  }
  if (slide === undefined) return;
  const { cell, from, t } = slide;
  const man = scene.cells[cell]!.piece;
  if (man === 0) return;
  const between = (a: number, z: number): number => Math.round(a + (z - a) * t);
  const x = between(glyphCol(lay, from & 7), glyphCol(lay, cell & 7));
  const y = between(glyphRow(lay, from >> 3), glyphRow(lay, cell >> 3));
  // On a row two squares share, the lower one's colour is the foreground of the half block there.
  const under = view.cellAt(x, y);
  if (under === undefined) return;
  const bg = under.glyph === '▄' ? under.fg : under.bg;
  const style: Style = kind === 'tiles' ? { fg: man > 0 ? A.ink : A.paper, bg: man > 0 ? A.white : A.black, attrs: Attr.Bold } : { fg: glyphOn(A, man > 0, bg), bg, attrs: man > 0 ? Attr.Bold : 0 };
  view.set(x, y, kind === 'glyphs' ? GLYPH[Math.abs(man)]! : pieceLetter(man), style);
}

function drawCoordinates(view: Surface, lay: ChessLayout, look: Look, scene: Scene): void {
  const style: Style = look.mono ? { attrs: Attr.Dim } : { fg: look.pal.muted, bg: look.pal.base };
  if (lay.fileY >= 0 && lay.fileY < view.height) {
    for (let col = 0; col < 8; col++) view.set(glyphCol(lay, col), lay.fileY, 'abcdefgh'[scene.whiteDown ? col : 7 - col]!, style);
  }
  if (lay.rankX >= 0) {
    for (let row = 0; row < 8; row++) view.set(lay.rankX, glyphRow(lay, row), String(scene.whiteDown ? 8 - row : row + 1), style);
  }
}

// ─── Words ───────────────────────────────────────────────────────────────────────────────────────

type Kind = 'text' | 'muted' | 'accent' | 'danger' | 'good';

function styleOf(look: Look, kind: Kind): Style {
  if (look.mono) return kind === 'accent' || kind === 'danger' || kind === 'good' ? { attrs: Attr.Bold } : kind === 'muted' ? {} : {};
  const p = look.pal;
  const fg = kind === 'muted' ? p.muted : kind === 'accent' ? p.accent : kind === 'danger' ? p.danger : kind === 'good' ? p.good : p.text;
  return { fg, bg: p.base, ...(kind === 'text' || kind === 'muted' ? {} : { attrs: Attr.Bold }) };
}

/**
 * Seat names for the labels: "You" for the local seat and the other seat's own name (from
 * `ctx.seats`; "Bot" when the host gives none). In previews there is nobody to name.
 */
export function seatNames(mode: RenderCtx['mode'], local: number, seats?: readonly SeatInfo[]): readonly [string, string] {
  if (mode === 'attract') return ['', ''];
  const otherSeat = local === 1 ? 0 : 1;
  const given = seats?.[otherSeat]?.name.trim();
  const other = given !== undefined && given !== '' ? given : mode === 'lan' ? 'Rival' : 'Bot';
  return local === 1 ? [other, 'You'] : ['You', other];
}

const sideName = (side: Side): string => (side === WHITE ? 'White' : 'Black');

const REASON_WORDS: Readonly<Record<EndReason, string>> = Object.freeze({
  checkmate: 'Checkmate',
  stalemate: 'Stalemate',
  fifty: 'Fifty-move rule',
  repetition: 'Threefold repetition',
  insufficient: 'Not enough material',
  resign: 'Resignation',
  time: 'Out of time',
});

/**
 * The line under the board: a pending choice, a refusal, the move being typed, whose move it is, or
 * how the game ended. Before the first move it says how to make one.
 */
export function statusText(state: ChessGame, names: readonly [string, string], local: number, attract: boolean, width: number, unicode = true): { text: string; kind: Kind } {
  const sep = unicode ? '·' : '|';
  const fit = (...options: string[]): string => options.find((o) => o.length <= width) ?? options[options.length - 1]!;
  if (state.phase === 'setup') return { text: '', kind: 'muted' };
  if (state.phase === 'over') {
    const why = REASON_WORDS[state.reason ?? 'stalemate'];
    let head: string;
    if (state.winner < 0) head = `Draw ${sep} ${why}`;
    else {
      const who = names[state.winner] === 'You' ? 'You win' : names[state.winner] === '' ? `${sideName(sideOf(state, state.winner))} wins` : `${names[state.winner]!} wins`;
      head = `${why} ${sep} ${who}`;
    }
    return { text: attract || state.overFrames < NEXT_DELAY ? head : fit(`${head} ${sep} Enter: new game`, head), kind: 'accent' };
  }
  const mover = turnSeat(state);
  if (local === 0 || local === 1) {
    if (state.promoTo[local]! >= 0) return { text: fit(`Promote to Q, R, B or N, or click one`, 'Promote: Q R B N'), kind: 'accent' };
    if (state.resignArmed[local]! > 0) return { text: fit('Resign? Ctrl+R once more', 'Resign? ^R again'), kind: 'danger' };
    if (state.typed[local] !== '') return entryText(state, local, unicode);
    if (state.bump[local]! > 0) return { text: mover === local ? 'That move is not legal' : 'Not your move yet', kind: 'danger' };
  }
  if (mover === local) {
    if (state.check) return { text: 'Check! Your move', kind: 'danger' };
    const how = `Your move ${sep} type e4, or arrows and Enter`;
    return { text: state.game === 0 && state.moves.length < 2 ? fit(how, 'Your move') : 'Your move', kind: 'accent' };
  }
  if (attract || names[mover] === '') return { text: state.check ? 'Check!' : `${sideName(state.side)} to move`, kind: state.check ? 'danger' : 'text' };
  const dots = '.'.repeat(1 + (Math.floor(state.turnFrames / 8) % 3));
  return { text: `${state.check ? 'Check! ' : ''}${names[mover]!} is thinking${dots}`, kind: 'muted' };
}

/** The move being typed: what is written, and what it would do. */
export function entryText(state: ChessGame, local: number, unicode = true): { text: string; kind: Kind } {
  if ((local !== 0 && local !== 1) || state.phase !== 'play' || state.typed[local] === '') return { text: '', kind: 'muted' };
  const typed = `${state.typed[local]!}${unicode ? '▏' : '_'}`;
  if (turnSeat(state) !== local) return { text: `${typed} not your move yet`, kind: 'muted' };
  const exact = typedMove(state, state.typed[local]!);
  if (exact !== 0) return { text: `${typed} Enter plays ${state.legalSan[state.legal.indexOf(exact)] ?? state.typed[local]!}`, kind: 'good' };
  const n = typedMatches(state, state.typed[local]!).length;
  return n === 0 ? { text: `${typed} no such move`, kind: 'danger' } : { text: `${typed} ${n} possible`, kind: 'text' };
}

const VALUE = [0, 1, 3, 3, 5, 9, 0] as const;

/** The men `side` has captured, best first, as text, and how far it is ahead in pawns (0 if not). */
export function capturedText(state: Pick<ChessGame, 'captured'>, side: Side, glyphs: boolean): { text: string; lead: number } {
  const mine = state.captured.filter((p) => Math.sign(p) === -side).sort((a, b) => Math.abs(b) - Math.abs(a));
  const theirs = state.captured.filter((p) => Math.sign(p) === side);
  const total = (ps: readonly number[]): number => ps.reduce((a, p) => a + VALUE[Math.abs(p)]!, 0);
  const text = mine.map((p) => (glyphs ? GLYPH[Math.abs(p)]! : pieceLetter(p))).join('');
  return { text, lead: Math.max(0, total(mine) - total(theirs)) };
}

/** The score sheet as rows: "12. Nf3   Nc6". */
export function sheetRows(sans: readonly string[]): string[] {
  const rows: string[] = [];
  for (let i = 0; i < sans.length; i += 2) rows.push(`${String(i / 2 + 1).padStart(2)}. ${(sans[i] ?? '').padEnd(7)} ${sans[i + 1] ?? ''}`);
  return rows;
}

/** Labels of the buttons, as wide as their rects. */
function buttonLabel(index: number, width: number, mono: boolean, armed: boolean): string {
  const id = BUTTONS[index]!;
  if (width <= 6) return id === 'undo' ? 'Undo' : id === 'flip' ? 'Flip' : armed ? 'Sure? ' : 'Resign';
  const inner = id === 'undo' ? 'U Undo' : id === 'flip' ? 'T Flip' : armed ? 'Sure? ^R ' : '^R Resign';
  return mono ? `[${inner}]` : ` ${inner} `;
}

function drawButtons(view: Surface, lay: ChessLayout, look: Look, state: ChessGame, local: number): void {
  if (local !== 0 && local !== 1) return;
  if (state.phase === 'setup') return;
  lay.buttons.forEach((r, i) => {
    const id = BUTTONS[i]!;
    const armed = id === 'resign' && state.resignArmed[local]! > 0;
    // Only what works is drawn: no take-back when there is none, no resigning a finished game.
    if (id === 'undo' && !canUndo(state, local)) return;
    if (id === 'resign' && state.phase !== 'play') return;
    const label = buttonLabel(i, r.width, look.mono, armed);
    const p = look.pal;
    const style: Style = look.mono ? { attrs: armed ? Attr.Bold | Attr.Inverse : r.width <= 6 ? Attr.Inverse : Attr.Bold } : armed ? { fg: p.chosenFg, bg: p.chosenBg, attrs: Attr.Bold } : { fg: p.onRaised, bg: p.raised };
    view.text(r.x, r.y, label, style, r.width);
  });
}

/** Rows the score sheet keeps when the opponent talks… */
const SHEET_MIN = 4;
/** …and where the two would have no picture otherwise: the last two moves. */
const SHEET_LEAST = 2;
/** The widest place for the bubble. */
const TALK_WIDTH = 37;

/** The panel: the seat at the top of the board at its top, the one at the bottom at its bottom, the score sheet between. */
function drawPanel(view: Surface, lay: ChessLayout, look: Look, state: ChessGame, scene: Scene, names: readonly [string, string], kind: BoardLook, ctx: ChessRenderCtx): void {
  if (state.phase === 'setup') return;
  const p = lay.panel!;
  const w = p.width;
  const put = (row: number, text: string, k: Kind, x = 0): void => {
    if (row >= 0 && row < p.height && text !== '') view.text(p.x + x, p.y + row, text, styleOf(look, k), w - x);
  };
  const topSeat = seatOf(state, scene.whiteDown ? BLACK : WHITE);
  const seatRow = (row: number, capRow: number, seat: number): void => {
    const lit = state.phase === 'over' ? state.winner === seat : turnSeat(state) === seat;
    const side = sideName(sideOf(state, seat));
    const name = names[seat] === '' ? side : names[seat]!;
    put(row, name, lit ? 'accent' : 'text');
    if (name !== side) put(row, side, 'muted', view.measure.width(name) + 2);
    if (clockOn(state)) {
      const left = state.remaining[seat]!;
      const text = clockText(left);
      if (view.measure.width(name) + side.length + text.length + 4 <= w || name === side) put(row, text, left <= 10 * SIM_HZ ? 'danger' : lit ? 'accent' : 'text', w - text.length);
      else {
        // A narrow panel: the clock takes the side's place.
        view.fill({ x: p.x + view.measure.width(name) + 1, y: p.y + row, width: w - view.measure.width(name) - 1, height: 1 }, look.mono ? {} : { bg: look.pal.base });
        put(row, text, left <= 10 * SIM_HZ ? 'danger' : lit ? 'accent' : 'text', w - text.length);
      }
    }
    const cap = capturedText(state, sideOf(state, seat), kind === 'pixels' || kind === 'glyphs');
    if (cap.text !== '') put(capRow, `${cap.text}${cap.lead > 0 ? ` +${cap.lead}` : ''}`, 'muted');
  };
  // The buttons have the last row, under a blank one.
  const bottom = p.height - 3;
  seatRow(0, 1, topSeat);
  seatRow(bottom, bottom - 1, 1 - topSeat);
  // The board shows letters: which case is whose.
  const letters = kind === 'letters' || kind === 'tiles';
  if (letters) put(2, w >= 32 ? 'UPPERCASE White, lowercase Black' : w >= 24 ? 'UPPER White, lower Black' : 'WHITE, black', 'muted');
  // The two who play, each next to their name; the score sheet, its last rows showing, has the rest.
  let first = letters ? 4 : 3;
  let last = bottom - 3;
  // The bubbles may go on into the margin beside the panel.
  const wide = Math.min(view.width - p.x - (w >= 22 ? 1 : 0), TALK_WIDTH);
  const mine = ctx.me === undefined ? 0 : ctx.me.seat;
  const both = ctx.talk !== undefined && ctx.me !== undefined;
  const roomBut = (sheet: number): number => last - first + 1 - sheet - 1;
  const pictured = (sheet: number): boolean => talkPictured(view, wide, (roomBut(sheet) - 1) >> 1);
  const room = roomBut(both && !pictured(SHEET_MIN) && pictured(SHEET_LEAST) ? SHEET_LEAST : SHEET_MIN);
  // Alike in size; where only one fits, it is the one who talks.
  const half = both ? talkHeight(view, wide, (room - 1) >> 1) : 0;
  const each = half > 0 ? half : ctx.talk !== undefined ? talkHeight(view, wide, room) : 0;
  const seatHalf = (seat: number, draw: typeof drawTalk): void => {
    const under = seat !== topSeat;
    draw(view, { x: p.x, y: under ? last - each + 1 : first, width: wide, height: each }, ctx, { below: under });
    if (under) last -= each + 1;
    else first += each + 1;
  };
  if (each > 0) seatHalf(ctx.talk!.seat, drawTalk);
  if (half > 0) seatHalf(mine, drawOwnTalk);
  const left = last - first + 1;
  if (left < 1) return;
  const rows = sheetRows(state.sans);
  const shown = rows.slice(Math.max(0, rows.length - left));
  shown.forEach((text, i) => put(first + i, text, i === shown.length - 1 ? 'text' : 'muted'));
}

/** Without a panel: one row over the board with the two seats and their clocks, the mover's lit. */
function drawHeader(view: Surface, lay: ChessLayout, look: Look, state: ChessGame, names: readonly [string, string], ctx: ChessRenderCtx): void {
  if (lay.header < 0 || state.phase === 'setup') return;
  const x0 = Math.max(0, lay.rankX);
  const width = lay.board.x + lay.board.width - x0;
  // A spare row over it: one line of what the opponent says, from further left where it needs the room.
  const talkX = Math.max(0, Math.min(x0, view.width - 60));
  if (lay.header > 0) drawTalk(view, { x: talkX, y: lay.header - 1, width: view.width - talkX, height: 1 }, ctx);
  const whiteSeat = seatOf(state, WHITE);
  for (const seat of [whiteSeat, 1 - whiteSeat]) {
    const label = names[seat] === '' ? sideName(sideOf(state, seat)) : names[seat]!;
    const text = clockOn(state) ? `${label} ${clockText(state.remaining[seat]!)}` : label;
    const lit = state.phase === 'over' ? state.winner === seat : turnSeat(state) === seat;
    view.text(seat === whiteSeat ? x0 : Math.max(x0, x0 + width - view.measure.width(text)), lay.header, text, styleOf(look, lit ? 'accent' : 'text'), width);
  }
}

function centre(view: Surface, y: number, text: string, style: Style, x0: number, width: number): void {
  const w = Math.min(view.measure.width(text), width);
  view.text(x0 + Math.max(0, Math.floor((width - w) / 2)), y, text, style, width);
}

// ─── The promotion choice ────────────────────────────────────────────────────────────────────────

function drawPromotion(view: Surface, lay: ChessLayout, look: Look, state: ChessGame, scene: Scene, kind: BoardLook): void {
  const local = scene.local;
  if (local < 0 || state.phase !== 'play' || state.promoTo[local]! < 0) return;
  const A = look.pal.art;
  const p = look.pal;
  const top = cellRect(lay, 3 * 8 + 2);
  const low = cellRect(lay, 4 * 8 + 2);
  // Exactly the rows a click maps to board rows 3 and 4 (surface-layout.ts `cellAt`).
  const area: Rect = { x: top.x, y: top.y, width: lay.sw * 4, height: low.y + lay.sh - top.y };
  const side = sideOf(state, local);
  view.fill(area, look.mono ? {} : { bg: p.raised, fg: p.onRaised });
  const caption = area.width >= 12 ? 'Promote to' : 'Promote?';
  const captionY = area.y + Math.max(0, Math.floor((low.y - area.y - 1) / 2));
  if (area.height >= 2) centre(view, captionY, caption, look.mono ? { attrs: Attr.Bold } : { fg: p.onRaised, bg: p.raised, attrs: Attr.Bold }, area.x, area.width);
  const pick = state.promoPick[local]!;
  const rowY = glyphRow(lay, 4);
  PROMO_PIECES.forEach((piece, i) => {
    const x = area.x + i * lay.sw;
    const chosen = i === pick;
    const signed = piece * side;
    if (kind === 'pixels') {
      const sp = spriteFor(lay.sw)!;
      const bg = chosen ? A.select : isDark(i) ? A.dark : A.light;
      const py = low.y * 2;
      for (let dy = 0; dy < lay.sw; dy++) for (let dx = 0; dx < lay.sw; dx++) view.plot(x + dx, py + dy, bg);
      const grid = sprite(piece, sp.size);
      for (let dy = 0; dy < sp.size; dy++) {
        for (let dx = 0; dx < sp.size; dx++) {
          const code = grid[dy * sp.size + dx]!;
          if (code === CELL_NONE || (code === CELL_OUTLINE && !sp.outline)) continue;
          const white = side === WHITE;
          const colour = code === CELL_OUTLINE ? (white ? A.whiteEdge : A.blackEdge) : code === CELL_LIT ? (white ? A.whiteLit : A.blackLit) : code === CELL_SHADE ? (white ? A.whiteShade : A.blackShade) : code === CELL_BODY ? (white ? A.white : A.black) : A.ink;
          view.plot(x + sp.inset + dx, py + sp.inset + dy, colour);
        }
      }
      return;
    }
    const text = kind === 'glyphs' ? GLYPH[piece]! : pieceLetter(signed);
    const gx = x + (lay.sw >= 4 ? Math.floor((lay.sw - 1) / 2) : 0);
    if (look.mono) {
      view.set(gx, rowY, text, { attrs: chosen ? Attr.Bold | Attr.Inverse : Attr.Bold });
      if (chosen && lay.sw >= 4) {
        view.set(gx - 1, rowY, '[', { attrs: Attr.Bold });
        view.set(gx + 1, rowY, ']', { attrs: Attr.Bold });
      }
      return;
    }
    const bg = chosen ? p.chosenBg : p.raised;
    view.fill({ x, y: rowY, width: lay.sw, height: 1 }, { bg });
    view.set(gx, rowY, text, { fg: chosen ? p.chosenFg : p.onRaised, bg, attrs: Attr.Bold });
  });
}

// ─── The setup card ──────────────────────────────────────────────────────────────────────────────

function drawSetup(view: Surface, look: Look, state: ChessGame, opponent: SeatInfo | undefined): void {
  // Against a Claude or Codex seat the strength row is the bot that stands in when the agent cannot
  // answer (SeatInfo.level), and the tally names the agent (CR-06).
  const agent = opponent?.kind === 'provider';
  const otherName = agent ? opponent.name.trim() || 'Agent' : 'Bot';
  const lay = setupLayout(view.width, view.height);
  const card = lay.card;
  if (card === undefined) return;
  const p = look.pal;
  const g1 = look.tier >= 1;
  const on: Style = look.mono ? {} : { fg: p.onRaised, bg: p.raised };
  const dim: Style = look.mono ? { attrs: Attr.Dim } : { fg: p.mutedOnRaised, bg: p.raised };
  const edge: Style = look.mono ? {} : { fg: p.border, bg: p.raised };
  view.fill(card, on);
  const [h, v, tl, tr, bl, br] = g1 ? ['─', '│', '╭', '╮', '╰', '╯'] : ['-', '|', '+', '+', '+', '+'];
  const x1 = card.x + card.width - 1;
  const y1 = card.y + card.height - 1;
  view.fill({ x: card.x, y: card.y, width: card.width, height: 1 }, edge, h);
  view.fill({ x: card.x, y: y1, width: card.width, height: 1 }, edge, h);
  view.fill({ x: card.x, y: card.y, width: 1, height: card.height }, edge, v);
  view.fill({ x: x1, y: card.y, width: 1, height: card.height }, edge, v);
  view.set(card.x, card.y, tl!, edge);
  view.set(x1, card.y, tr!, edge);
  view.set(card.x, y1, bl!, edge);
  view.set(x1, y1, br!, edge);
  const title = state.game === 0 ? 'NEW GAME' : `GAME ${state.game + 1}`;
  view.text(card.x + 2, lay.titleY, title, look.mono ? { attrs: Attr.Bold } : { fg: p.accentOnRaised, bg: p.raised, attrs: Attr.Bold }, card.width - 4);
  if (state.game > 0) {
    const tally = `You ${state.tally[0]} ${g1 ? '·' : '|'} ${otherName} ${state.tally[1]} ${g1 ? '·' : '|'} Draws ${state.tally[2]}`;
    const tw = view.measure.width(tally);
    if (tw + title.length + 6 <= card.width) view.text(x1 - 1 - tw, lay.titleY, tally, dim);
  }
  const chosen: Style = look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: p.chosenFg, bg: p.chosenBg, attrs: Attr.Bold };
  for (const row of lay.rows) {
    const focused = SETUP_ROWS[state.setup.row] === row.field;
    const value = state.setup[row.field];
    const rowTitle = agent && row.field === 'level' ? 'Backup' : SETUP_TITLES[row.field];
    view.text(card.x + 2, row.y, `${focused ? (g1 ? '▸' : '>') : ' '}${rowTitle}`, focused ? (look.mono ? { attrs: Attr.Bold } : { fg: p.accentOnRaised, bg: p.raised, attrs: Attr.Bold }) : on);
    if (row.form === 'segments') {
      for (const item of row.items) view.text(item.x, row.y, ` ${SETUP_LABELS[row.field][item.value]!} `, item.value === value ? chosen : on);
    } else {
      for (const item of row.items) {
        if (item.width === 3) view.text(item.x, row.y, item.value === CYCLE_PREV ? (g1 ? ' ‹ ' : ' < ') : g1 ? ' › ' : ' > ', edge);
        else {
          const label = SETUP_LABELS[row.field][value]!;
          view.fill({ x: item.x, y: row.y, width: item.width, height: 1 }, chosen);
          view.text(item.x + Math.max(0, Math.floor((item.width - label.length) / 2)), row.y, label, chosen, item.width);
        }
      }
    }
  }
  const startFocused = SETUP_ROWS[state.setup.row] === 'start';
  const s = lay.start;
  const startLabel = look.mono ? '[  Start  ]' : '   Start   ';
  view.text(s.x, s.y, startLabel, startFocused ? chosen : look.mono ? { attrs: Attr.Bold } : { fg: p.onRaised, bg: p.base, attrs: Attr.Bold }, s.width);
  if (lay.hintY >= 0) {
    const hint = g1 ? '↑↓ row · ←→ choose · Enter start' : 'Up/Down row | Left/Right choose | Enter start';
    const short = g1 ? '←→ choose · Enter start' : 'Arrows choose | Enter';
    const text = view.measure.width(hint) <= card.width - 4 ? hint : short;
    centre(view, lay.hintY, text, dim, card.x + 2, card.width - 4);
  }
}

// ─── The frame ───────────────────────────────────────────────────────────────────────────────────

/** `GameModule.render`. */
export function renderChess(state: ChessGame, view: Surface, ctx: ChessRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const look = lookFor(view, ctx);
  const lay = chessLayout(view.width, view.height);
  const attract = ctx.mode === 'attract';
  const local = attract ? -1 : ctx.player;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.pal.base, fg: look.pal.text });
  const scene = sceneOf(state, local, ctx.alpha ?? 0, look.reduced);
  const kind = boardLook(look.mono, look.half, look.tier, lay.sw);
  if (kind === 'pixels') {
    drawPixelBoard(view, lay, look, scene);
    // While the game is set up the board stands back behind the card.
    if (state.phase === 'setup' && !attract && !look.pal.art.flat) dimBoard(view, lay, look);
  } else drawCellBoard(view, lay, look, scene, kind);
  drawCoordinates(view, lay, look, scene);
  if (ctx.chrome === false) return;
  const names = seatNames(ctx.mode, ctx.player, ctx.seats);
  if (lay.panel !== undefined) drawPanel(view, lay, look, state, scene, names, kind, ctx);
  else drawHeader(view, lay, look, state, names, ctx);
  if (lay.status >= 0 && ctx.menuOpen !== true) {
    // Centred on the board, as far as the view allows.
    const status = statusText(state, names, scene.local, attract, view.width, look.tier >= 1);
    const w = Math.min(view.measure.width(status.text), view.width);
    const x = Math.max(0, Math.min(view.width - w, lay.board.x + Math.floor((lay.board.width - w) / 2)));
    view.text(x, lay.status, status.text, styleOf(look, status.kind), view.width - x);
  }
  if (!attract) drawButtons(view, lay, look, state, local);
  if (ctx.menuOpen === true) return;
  drawPromotion(view, lay, look, state, scene, kind);
  if (state.phase === 'setup' && !attract) drawSetup(view, look, state, ctx.seats?.[ctx.player === 1 ? 0 : 1]);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** The title card's position: a middle game from one of this engine's own games. */
const TITLE_MOVES: readonly string[] = Object.freeze(['g1f3', 'b8c6', 'e2e4', 'e7e5', 'b1c3', 'g8f6', 'd2d4', 'e5d4', 'f3d4', 'f8b4', 'd4c6', 'd7c6']);

function titleState(): ChessGame {
  const st = initChess(0, { mode: 'attract' });
  const sq = (s: string): number => (s.charCodeAt(0) - 97) + (8 - Number(s[1])) * 8;
  const moves: number[] = [];
  for (const uci of TITLE_MOVES) {
    loadPosition(st, st.startFen, moves);
    const from = sq(uci.slice(0, 2));
    const to = sq(uci.slice(2, 4));
    const m = st.legal.find((x) => moveFrom(x) === from && moveTo(x) === to);
    if (m === undefined) break;
    moves.push(m);
  }
  loadPosition(st, st.startFen, moves);
  st.moveFrames = 255;
  return st;
}

let titleCache: ChessGame | undefined;

/** `GameModule.titleCard`: a position from the middle of a game under the game's name. */
export function drawChessTitleCard(view: Surface, ctx: DrawCtx): void {
  titleCache ??= titleState();
  renderChess(titleCache, view, { ...ctx, mode: 'attract', player: 0, chrome: false });
  const title = 'CHESS';
  if (view.width >= title.length + 2 && view.height >= 3) {
    const lay = chessLayout(view.width, view.height);
    const look = lookFor(view, ctx);
    const y = lay.header >= 0 ? lay.header : Math.max(0, lay.board.y - 1);
    const x = Math.max(0, Math.floor((view.width - title.length - 2) / 2));
    view.text(x, y, ` ${title} `, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: look.pal.chosenFg, bg: look.pal.chosenBg, attrs: Attr.Bold });
  }
}

/** Piece types in the order the men are named in help and tests. */
export const PIECE_ORDER: readonly number[] = Object.freeze([KING, QUEEN, ROOK, BISHOP, KNIGHT, PAWN]);
/** The colour a square is drawn in (tests). */
export function squareArt(A: Art, cell: number, tint: Tint = 'none'): Color {
  return squareColour(A, isDark(cell), tint);
}
/** The cell a square is drawn in for `seat` (tests). */
export const cellFor = cellOfSquare;
