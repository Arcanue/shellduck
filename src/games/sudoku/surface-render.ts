/**
 * Sudoku's renderer: the difficulty menu, the grid (five cell sizes), the side panel with its number
 * pad and buttons or the HUD and pad rows, the status row, the pause cover and the solved board.
 *
 * The look ("tide pool"): the nine boxes alternate two sea-glass tints with a faint checker inside
 * each, so boxes read at a glance even without lines between cells; heavy rules frame the boxes.
 * Givens are bold ink, your digits are teal, hinted digits amber, and a wrong digit (when mistakes
 * are shown) turns red on a rosy cell. Roomy cells draw digits in a three-by-three segment numeral;
 * pencil marks sit where the digit sits on a phone keypad (1 top left, 9 bottom right), or in two
 * rows of five on small cells, or as a dot on the smallest. The cursor's row, column and box are
 * washed lightly and every copy of its digit glows. A finished row, column or box ripples in the
 * seat colours; a solved grid sweeps a diagonal wave. Without colour: givens bold, your digits plain,
 * hints italic, wrong digits underlined, marks dim, the cursor reverse video.
 *
 * Around the grid only what belongs to the player: the difficulty, the clock, the mistakes, and a number
 * pad whose keys fill up as their digit is placed. The keys are on the host's bottom row. What just
 * happened is said right under the grid, and a refused entry shakes the cell it was meant for.
 *
 * Rendering reads the state and never changes it; animation comes from the state's step counters.
 */

import type { Color, DrawCtx, Rect, RenderCtx, Style, Surface, TieredGlyph } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, UNDERLINE_SHIFT, UnderlineStyle, hex, legibleOn, mix, pickGlyph, resolveRgb } from '../../engine/contracts/index.js';
import { DIFFICULTIES, PEERS } from './logic.js';
import { FLASH_FRAMES, RETRY_DELAY, WIN_ANIM, difficultyOf, flashCells, initSudoku, isLocked, remainingOf, secondsOf, stepSudoku, wrongCells, type SudokuGame } from './module-state.js';
import { cellRect, menuLayout, sudokuLayout, type SudokuButton, type SudokuLayout } from './surface-layout.js';
import { TITLE, drawTitle } from './title.js';

/** What the renderer reads from the context (`chrome: false` draws the grid alone). */
export type SudokuRenderCtx = DrawCtx & Pick<RenderCtx, 'mode'> & Partial<Pick<RenderCtx, 'quitKey' | 'menuOpen'>> & { readonly chrome?: boolean };

const WHITE = hex('#FFFFFF');
const BLACK = hex('#000000');
/** The game's own art colours (themes restyle the chrome; the tints are the game's). */
const ART = Object.freeze({
  glass: hex('#5FC4C4'),
  kelp: hex('#3E9E8A'),
  amber: hex('#F2B84B'),
  coral: hex('#FF6F7D'),
});

const G = Object.freeze({
  pick: Object.freeze({ g0: '>', g1: '▶' }) as TieredGlyph,
  dot: Object.freeze({ g0: '-', g1: '·' }) as TieredGlyph,
  mark: Object.freeze({ g0: '.', g1: '•' }) as TieredGlyph,
  pip: Object.freeze({ g0: '#', g1: '◆' }) as TieredGlyph,
  pipOff: Object.freeze({ g0: '-', g1: '◇' }) as TieredGlyph,
  check: Object.freeze({ g0: '+', g1: '✓' }) as TieredGlyph,
});

/** Segment numerals for roomy cells (G1 and up): three rows of three columns per digit. */
const BIG: readonly (readonly [string, string, string])[] = Object.freeze([
  ['┏━┓', '┃ ┃', '┗━┛'],
  ['╺┓ ', ' ┃ ', '╺┻╸'],
  ['╺━┓', '┏━┛', '┗━╸'],
  ['╺━┓', ' ━┫', '╺━┛'],
  ['╻ ╻', '┗━┫', '  ╹'],
  ['┏━╸', '┗━┓', '╺━┛'],
  ['┏━╸', '┣━┓', '┗━┛'],
  ['╺━┓', '  ┃', '  ╹'],
  ['┏━┓', '┣━┫', '┗━┛'],
  ['┏━┓', '┗━┫', '╺━┛'],
]);

/** Everything one frame draws with. */
interface Look {
  readonly mono: boolean;
  readonly tier: number;
  readonly base: Color;
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly good: Color;
  readonly bad: Color;
  readonly rule: Color;
  readonly thinRule: Color;
  /** Box tints [even box, odd box], each with a light and a dark cell. */
  readonly tint: readonly [readonly [Color, Color], readonly [Color, Color]];
  readonly ring: Color;
  readonly selBg: Color;
  readonly selFg: Color;
  readonly players: readonly Color[];
  readonly danger: Color;
  /** How far a wrong cell's background leans to coral: further on 256 and 16 colours, where a light
   * tint would round to the same grey as its neighbours. */
  readonly wrongMix: number;
  readonly g: Readonly<Record<keyof typeof G, string>>;
}

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const t = ctx.theme;
  const mono = view.caps.colorDepth === 'mono';
  const base = t.surface.base;
  const text = (c: Color): Color => legibleOn(c, base, MIN_TEXT_CONTRAST, [t.text.secondary, t.text.primary]);
  const raised = t.surface.raised;
  const a = mix(raised, ART.glass, 0.14);
  const b = mix(raised, ART.kelp, 0.3);
  const tier = view.caps.glyphTier;
  const g = {} as Record<keyof typeof G, string>;
  for (const k of Object.keys(G) as (keyof typeof G)[]) g[k] = pickGlyph(G[k], tier);
  return {
    mono,
    tier,
    base,
    text: t.text.primary,
    muted: text(t.text.muted),
    accent: text(ART.glass),
    good: text(t.status.success),
    bad: text(t.status.danger),
    rule: legibleOn(mix(base, ART.glass, 0.7), base, MIN_GLYPH_CONTRAST, [t.border.strong, t.text.primary]),
    thinRule: mix(base, ART.glass, 0.35),
    tint: [
      [a, mix(a, base, 0.35)],
      [b, mix(b, base, 0.35)],
    ],
    ring: t.focus.ring,
    selBg: t.focus.selectionBg,
    selFg: legibleOn(t.focus.selectionFg, t.focus.selectionBg, MIN_TEXT_CONTRAST, [t.text.primary, WHITE, BLACK]),
    players: t.players,
    danger: t.status.danger,
    wrongMix: view.caps.colorDepth === 'truecolor' ? 0.3 : 0.6,
    g,
  };
}

/** `GameModule.render`. */
export function renderSudoku(state: SudokuGame, view: Surface, ctx: SudokuRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const look = lookFor(view, ctx);
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.base, fg: look.text });
  if (state.phase === 'menu') {
    drawMenu(state, view, look, ctx);
    return;
  }
  const lay = sudokuLayout(view.width, view.height);
  drawRules(state, view, lay, look, ctx);
  if (state.paused && !ctx.menuOpen) drawPauseCover(view, lay, look);
  else drawCells(state, view, lay, look, ctx);
  if (ctx.chrome === false) return;
  if (lay.panel !== undefined) drawPanel(state, view, lay, look, ctx);
  else {
    if (lay.hud !== undefined) drawHud(state, view, lay, look, ctx);
    drawPadRow(state, view, lay, look, ctx);
  }
  if (lay.status !== undefined && !ctx.menuOpen) {
    const s = statusLine(state, ctx.mode === 'attract', lay.panel === undefined, look.g.dot);
    centreOn(view, lay.frame.x + lay.frame.width / 2, lay.status, s.text, styleOf(look, s.kind));
  }
}

// ─── Grid ────────────────────────────────────────────────────────────────────────────────────────

/** Box rules (heavy) and, on the 1-row layout, thin rules between cells. */
function drawRules(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look, ctx: SudokuRenderCtx): void {
  const f = lay.frame;
  const heavy = look.tier >= 1;
  const H = heavy ? '━' : '-';
  const V = heavy ? '┃' : '|';
  const solved = state.phase === 'over';
  const ruleFg = solved && !look.mono ? legibleOn(look.players[0]!, look.base, MIN_GLYPH_CONTRAST, [look.text]) : look.rule;
  const st: Style = look.mono ? {} : { fg: ruleFg, bg: look.base };
  // Columns and rows of the heavy rules.
  const xs = [f.x, lay.cellX[3]! - 1, lay.cellX[6]! - 1, f.x + f.width - 1];
  const ys = [f.y, lay.cellY[3]! - 1, lay.cellY[6]! - 1, f.y + f.height - 1];
  for (const y of ys) view.fill({ x: f.x, y, width: f.width, height: 1 }, st, H);
  for (const x of xs) view.fill({ x, y: f.y, width: 1, height: f.height }, st, V);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const x = xs[i]!;
      const y = ys[j]!;
      let g = '+';
      if (heavy) {
        const top = j === 0;
        const bottom = j === 3;
        const left = i === 0;
        const right = i === 3;
        g = top ? (left ? '┏' : right ? '┓' : '┳') : bottom ? (left ? '┗' : right ? '┛' : '┻') : left ? '┣' : right ? '┫' : '╋';
      }
      view.set(x, y, g, st);
    }
  }
  if (lay.thin) {
    // Thin rules between the cells of a box (the 1-row layout only), across the whole grid height.
    for (let k = 0; k < 9; k++) {
      if (k % 3 === 0) continue;
      const x = lay.cellX[k]! - 1;
      for (let r = 0; r < 9; r++) {
        const y = lay.cellY[r]!;
        const bg = look.mono ? undefined : cellBg(look, r * 9 + k - 1);
        view.set(x, y, heavy ? '│' : ':', look.mono ? { attrs: Attr.Dim } : { fg: legibleOn(look.thinRule, bg!, MIN_GLYPH_CONTRAST, [look.muted, look.text]), bg: bg! });
      }
    }
  }
  if (solved && !ctx.menuOpen) {
    const label = ' SOLVED ';
    if (f.width >= label.length + 2) {
      const bg = legibleOn(look.players[0]!, look.base, MIN_GLYPH_CONTRAST, [look.text]);
      const fg = legibleOn(BLACK, bg, MIN_TEXT_CONTRAST, [WHITE]);
      view.text(f.x + Math.floor((f.width - label.length) / 2), f.y, label, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg, attrs: Attr.Bold });
    }
  }
}

/** The resting background of cell `i`: its box's tint, light or dark in a checker. */
function cellBg(look: Look, i: number): Color {
  const r = Math.floor(i / 9);
  const c = i % 9;
  const boxPar = (Math.floor(r / 3) + Math.floor(c / 3)) & 1;
  return look.tint[boxPar as 0 | 1][(r + c) & 1]!;
}

type CellKind = 'open' | 'given' | 'mine' | 'hint' | 'wrong';

function drawCells(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look, ctx: SudokuRenderCtx): void {
  const attract = ctx.mode === 'attract';
  const showCursor = state.phase === 'play' && state.cursor >= 0 && !(attract && state.tick < 3);
  const cur = state.cursor;
  const curVal = showCursor ? state.values[cur]! : 0;
  const peers = showCursor ? new Set(PEERS[cur]!) : undefined;
  const wrong = state.showMistakes ? wrongCells(state) : undefined;
  const reduced = ctx.reducedMotion;
  // The cursor lands brighter and settles; an entry into a locked cell shakes its digit.
  const settle = reduced ? 0 : Math.max(0, 1 - state.sinceAction / SETTLE_FRAMES);
  const since = state.tick - state.msgTick;
  const refused = state.msg === 'locked' && since < SHAKE.length * 2;
  const shake = refused && !reduced ? SHAKE[Math.floor(since / 2)]! : 0;
  // Flash strength per cell (0..1) and the seat colour it glows in.
  const glow = new Float32Array(81);
  const glowHue = new Uint8Array(81);
  if (!reduced && !look.mono) {
    for (const fl of state.flashes) {
      const age = state.tick - fl.tick;
      if (age < 0 || age > FLASH_FRAMES + 20) continue;
      const cells = flashCells(state, fl.unit);
      cells.forEach((i, k) => {
        // A ripple out from where the digit went.
        const d = Math.abs(Math.floor(i / 9) - Math.floor(fl.origin / 9)) + Math.abs((i % 9) - (fl.origin % 9));
        const a = age - Math.min(10, d * 2);
        if (a >= 0 && a < FLASH_FRAMES) {
          const v = 1 - a / FLASH_FRAMES;
          if (v > glow[i]!) {
            glow[i] = v;
            glowHue[i] = (fl.unit + k) % Math.max(1, look.players.length);
          }
        }
      });
    }
    if (state.phase === 'over' && state.overFrames < WIN_ANIM * 2) {
      for (let i = 0; i < 81; i++) {
        const d = Math.abs(state.overFrames * 0.6 - (Math.floor(i / 9) + (i % 9)));
        if (d < 3) {
          const v = 1 - d / 3;
          if (v > glow[i]!) {
            glow[i] = v;
            glowHue[i] = (Math.floor(i / 9) + (i % 9)) % Math.max(1, look.players.length);
          }
        }
      }
    }
  }
  for (let i = 0; i < 81; i++) {
    const r = cellRect(lay, i);
    const v = state.values[i]!;
    let kind: CellKind = 'open';
    if (state.given[i]! > 0) kind = 'given';
    else if (state.hinted[i]) kind = 'hint';
    else if (v > 0) kind = wrong?.[i] === true ? 'wrong' : 'mine';
    const isCursor = showCursor && i === cur;
    const peer = peers?.has(i) === true;
    const same = curVal > 0 && v === curVal && !isCursor;
    if (look.mono) drawMonoCell(view, r, look, kind, v, state.notes[i]!, isCursor);
    else drawCell(view, r, look, i, kind, v, state.notes[i]!, isCursor ? { settle, refused, shake } : undefined, peer, same, glow[i]!, glowHue[i]!);
  }
}

/** Steps the cursor takes to settle on a cell. */
const SETTLE_FRAMES = 5;
/** Columns a refused digit moves, two steps each. */
const SHAKE: readonly number[] = Object.freeze([1, -1, 1, -1, 0]);

/** How the cursor cell is drawn: how fresh the cursor is (1 to 0), and whether an entry was just refused. */
interface CursorMark {
  readonly settle: number;
  readonly refused: boolean;
  readonly shake: number;
}

function drawCell(view: Surface, r: Rect, look: Look, i: number, kind: CellKind, v: number, notes: number, cursor: CursorMark | undefined, peer: boolean, same: boolean, glow: number, hue: number): void {
  let bg = cellBg(look, i);
  if (peer) bg = mix(bg, look.ring, 0.12);
  if (same) bg = mix(bg, ART.glass, 0.32);
  if (kind === 'wrong') bg = mix(bg, ART.coral, look.wrongMix);
  if (glow > 0) bg = mix(bg, look.players[hue] ?? ART.glass, 0.55 * glow);
  if (cursor !== undefined) bg = mix(bg, cursor.refused ? look.danger : look.ring, 0.5 + 0.35 * cursor.settle);
  view.fill(r, { bg });
  if (cursor !== undefined && r.width >= 5) {
    const edge = legibleOn(cursor.refused ? look.danger : look.ring, bg, MIN_GLYPH_CONTRAST, [WHITE, BLACK]);
    for (let y = r.y; y < r.y + r.height; y++) {
      view.set(r.x, y, look.tier >= 1 ? '▌' : '[', { fg: edge, bg });
      view.set(r.x + r.width - 1, y, look.tier >= 1 ? '▐' : ']', { fg: edge, bg });
    }
  }
  if (kind === 'open') {
    if (notes !== 0) drawNotes(view, r, look, notes, { fg: legibleOn(look.muted, bg, MIN_TEXT_CONTRAST, [look.text, WHITE, BLACK]), bg });
    return;
  }
  const want = kind === 'given' ? look.text : kind === 'mine' ? ART.glass : kind === 'hint' ? ART.amber : look.danger;
  const fg = legibleOn(want, bg, MIN_TEXT_CONTRAST, [look.text, WHITE, BLACK]);
  const attrs = kind === 'given' || kind === 'wrong' ? Attr.Bold : 0;
  drawDigit(view, cursor !== undefined && r.width >= 5 ? { ...r, x: r.x + cursor.shake } : r, look, v, { fg, bg, attrs });
}

function drawMonoCell(view: Surface, r: Rect, look: Look, kind: CellKind, v: number, notes: number, cursor: boolean): void {
  const inv = cursor ? Attr.Inverse : 0;
  view.fill(r, { attrs: inv });
  if (kind === 'open') {
    if (notes !== 0) drawNotes(view, r, look, notes, { attrs: inv | Attr.Dim });
    return;
  }
  let attrs = inv;
  if (kind === 'given') attrs |= Attr.Bold;
  else if (kind === 'hint') attrs |= Attr.Italic;
  else if (kind === 'wrong') attrs |= Attr.Bold | (UnderlineStyle.Single << UNDERLINE_SHIFT);
  drawDigit(view, r, look, v, { attrs });
  if (kind === 'wrong' && r.width >= 3) view.set(r.x + r.width - 1, r.y, '!', { attrs: inv | Attr.Bold });
}

/** Segment numeral `v` with its top left at (x, y). */
function drawSegments(view: Surface, x: number, y: number, v: number, style: Style): void {
  BIG[v]!.forEach((line, k) => {
    for (let j = 0; j < 3; j++) if (line[j] !== ' ') view.set(x + j, y + k, line[j]!, style);
  });
}

/** A digit: the segment numeral on roomy cells, else the plain digit in the middle. */
function drawDigit(view: Surface, r: Rect, look: Look, v: number, style: Style): void {
  if (look.tier >= 1 && r.height >= 3 && r.width >= 7) {
    drawSegments(view, r.x + Math.floor((r.width - 3) / 2), r.y + Math.floor((r.height - 3) / 2), v, style);
    return;
  }
  view.set(r.x + Math.floor(r.width / 2), r.y + Math.floor((r.height - 1) / 2), String(v), style);
}

/** Pencil marks: a keypad of 3×3 on roomy cells, two rows of five on 5×2 cells, a dot on 3×1. */
function drawNotes(view: Surface, r: Rect, look: Look, notes: number, style: Style): void {
  if (r.height >= 3 && r.width >= 7) {
    const sx = r.width >= 11 ? 3 : 2;
    const x0 = r.x + Math.floor((r.width - (2 * sx + 1)) / 2);
    const y0 = r.y + Math.floor((r.height - 3) / 2);
    for (let d = 1; d <= 9; d++) if (notes & (1 << d)) view.set(x0 + ((d - 1) % 3) * sx, y0 + Math.floor((d - 1) / 3), String(d), style);
    return;
  }
  if (r.height >= 2 && r.width >= 5) {
    for (let d = 1; d <= 9; d++) if (notes & (1 << d)) view.set(r.x + ((d - 1) % 5), r.y + Math.floor((d - 1) / 5), String(d), style);
    return;
  }
  // One row: a lone mark shows its digit, several a dot.
  let n = 0;
  let last = 0;
  for (let d = 1; d <= 9; d++) {
    if (notes & (1 << d)) {
      n++;
      last = d;
    }
  }
  view.set(r.x + Math.floor(r.width / 2), r.y, n === 1 ? String(last) : look.g.mark, style);
}

function drawPauseCover(view: Surface, lay: SudokuLayout, look: Look): void {
  const f = lay.frame;
  const a: Rect = { x: f.x + 1, y: f.y + 1, width: Math.max(0, f.width - 2), height: Math.max(0, f.height - 2) };
  const bg = look.mono ? undefined : mix(look.tint[1][0], look.base, 0.4);
  if (look.mono) view.fill(a, {}, look.tier >= 1 ? '░' : ':');
  else {
    // The empty grid shows through, darker; the digits stay hidden.
    for (let i = 0; i < 81; i++) view.fill(cellRect(lay, i), { bg: mix(cellBg(look, i), look.base, 0.45) });
    const w = Math.min(a.width, 30);
    view.fill({ x: a.x + Math.floor((a.width - w) / 2), y: a.y + Math.floor((a.height - 1) / 2) - (a.height >= 5 ? 2 : 0), width: w, height: a.height >= 5 ? 5 : 1 }, { bg: bg! });
  }
  const st = (bold: boolean): Style => (look.mono ? { attrs: bold ? Attr.Bold | Attr.Inverse : Attr.Inverse } : { fg: legibleOn(look.text, bg!, MIN_TEXT_CONTRAST, [WHITE, BLACK]), bg: bg!, ...(bold ? { attrs: Attr.Bold } : {}) });
  const my = a.y + Math.floor((a.height - 1) / 2);
  centreIn(view, a, my - (a.height >= 3 ? 1 : 0), ' PAUSED ', st(true));
  if (a.height >= 3) centreIn(view, a, my + 1, ' P or click to resume ', st(false));
}

// ─── Panel, HUD, pad, status ─────────────────────────────────────────────────────────────────────

type Kind = 'text' | 'muted' | 'accent' | 'good' | 'bad';

function styleOf(look: Look, kind: Kind): Style {
  if (look.mono) return kind === 'accent' || kind === 'good' || kind === 'bad' ? { attrs: Attr.Bold } : {};
  const fg = kind === 'muted' ? look.muted : kind === 'accent' ? look.accent : kind === 'good' ? look.good : kind === 'bad' ? look.bad : look.text;
  return { fg, bg: look.base, ...(kind !== 'muted' && kind !== 'text' ? { attrs: Attr.Bold } : {}) };
}

/** m:ss. */
export function fmtTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Right-aligns `value` after `label` in `width` columns. */
const row = (label: string, value: string, width: number): string => `${label}${value.padStart(Math.max(1, width - label.length))}`;

function drawPanel(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look, ctx: SudokuRenderCtx): void {
  const p = lay.panel!;
  const pr = lay.panelRows;
  const over = state.phase === 'over';
  const put = (dy: number, text: string, kind: Kind): void => {
    if (dy < p.height) view.text(p.x, p.y + dy, text, styleOf(look, kind), p.width);
  };
  const time = fmtTime(secondsOf(state));
  put(pr.title, row('', time, p.width), 'text');
  put(pr.title, difficultyOf(state).label, 'accent');
  put(pr.mistakes, row('Mistakes', state.showMistakes ? String(state.mistakes) : 'hidden', p.width), state.showMistakes && state.mistakes > 0 ? 'bad' : 'muted');
  if (over) drawScore(state, view, lay, look, ctx.reducedMotion);
  else drawPad(state, view, lay, look);
  if (ctx.mode === 'attract') return;
  drawButtons(state, view, over ? { ...lay, buttons: lay.buttons.filter((b) => b.id === 'new' || b.id === 'menu') } : lay, look);
}

/** What the solved puzzle was worth, where the pad was. */
function drawScore(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look, still: boolean): void {
  const p = lay.panel!;
  const y = p.y + lay.panelRows.pad;
  // It counts up while the wave runs over the grid.
  const shown = still ? state.score : Math.round(state.score * Math.min(1, (state.overFrames + 1) / (WIN_ANIM / 2)));
  const digits = String(shown);
  if (look.tier >= 1) {
    for (let k = 0; k < digits.length; k++) drawSegments(view, p.x + k * 4, y, Number(digits[k]), styleOf(look, 'good'));
  } else view.text(p.x, y + 1, digits, styleOf(look, 'good'), p.width);
  view.text(p.x, y + 3, 'Score', styleOf(look, 'muted'), p.width);
  if (state.newBest && state.best > 0) view.text(p.x, y + 4, 'New best!', styleOf(look, 'accent'), p.width);
}

/** The number pad: a key fills up as its digit is placed, and is ticked off once all nine are. */
function drawPad(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look): void {
  const rem = remainingOf(state);
  const playing = state.phase === 'play' && !state.paused;
  for (const k of lay.pad) {
    const left = Math.max(0, rem[k.digit]!);
    const done = left === 0;
    const r = k.rect;
    const tint = state.notesMode ? ART.amber : ART.glass;
    const bg = look.mono ? undefined : done ? mix(look.base, look.text, 0.06) : mix(look.base, tint, 0.24);
    const fgWant = done || !playing ? look.muted : look.text;
    const st: Style = look.mono ? { attrs: done ? Attr.Dim : Attr.Bold } : { fg: legibleOn(fgWant, bg!, MIN_TEXT_CONTRAST, [look.text, WHITE, BLACK]), bg: bg!, attrs: done ? 0 : Attr.Bold };
    view.fill(r, look.mono ? {} : { bg: bg! });
    view.set(r.x + Math.floor(r.width / 2), r.y + (r.height >= 3 ? 1 : 0), done && r.width >= 7 ? look.g.check : String(k.digit), st);
    if (r.height < 2) continue;
    const y = r.y + r.height - 1;
    if (look.mono || look.tier === 0) {
      const n = Math.round((r.width * (9 - left)) / 9);
      view.text(r.x, y, (look.tier >= 1 ? '▄' : '=').repeat(n) + '-'.repeat(r.width - n), look.mono ? { attrs: Attr.Dim } : { fg: legibleOn(mix(look.base, tint, 0.7), bg!, MIN_GLYPH_CONTRAST, [look.text]), bg: bg! });
    } else if (!done) {
      const n = Math.round((r.width * (9 - left)) / 9);
      for (let x = 0; x < r.width; x++) view.plot(r.x + x, y * 2 + 1, x < n ? mix(look.base, tint, 0.85) : mix(look.base, tint, 0.38));
    }
  }
}

/** The key on each tool (module-keymap.ts). */
const TOOL_KEY: Partial<Record<SudokuButton['id'], string>> = Object.freeze({ notes: 'N', erase: 'X', hint: 'H', undo: 'U' });

/** What a button says: a tool its key first, the hint its count. */
function buttonLabel(state: SudokuGame, btn: SudokuButton): string {
  const short: Record<string, string> = { notes: ' N ', erase: ' X ', undo: ' U ', hint: ` H${state.hintsLeft}` };
  if (btn.rect.width <= 3 && short[btn.id] !== undefined) return short[btn.id]!;
  const key = TOOL_KEY[btn.id];
  const word = btn.id === 'hint' ? `${btn.label} ${state.hintsLeft}` : btn.label;
  return key === undefined ? word : `${key} ${word}`;
}

/** The tools as keys, the system words as plain ones. The mistakes are drawn as text and clicked through. */
function drawButtons(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look): void {
  for (const btn of lay.buttons) {
    if (btn.id === 'errors') continue;
    const r = btn.rect;
    const label = buttonLabel(state, btn);
    if (btn.id === 'new' || btn.id === 'menu') {
      view.text(r.x, r.y, label, styleOf(look, 'muted'), r.width);
      continue;
    }
    const playing = state.phase === 'play' && !state.paused;
    const active = playing && (btn.id !== 'hint' || state.hintsLeft > 0) && (btn.id !== 'undo' || state.undo.length > 0);
    const on = btn.id === 'notes' && state.notesMode;
    const x = r.x + Math.max(0, Math.floor((r.width - label.length) / 2));
    const y = r.y + Math.floor((r.height - 1) / 2);
    if (look.mono) {
      const attrs = on ? Attr.Inverse | Attr.Bold : active ? Attr.Bold : Attr.Dim;
      view.fill(r, { attrs: on ? Attr.Inverse : 0 });
      if (r.width > 3 && !on) view.text(r.x, y, '[', {});
      if (r.width > 3 && !on) view.text(r.x + r.width - 1, y, ']', {});
      view.text(x, y, label, { attrs });
      continue;
    }
    const bg = on ? look.selBg : mix(look.base, look.text, active ? 0.12 : 0.06);
    view.fill(r, { bg });
    view.text(x, y, label, { fg: on ? look.selFg : legibleOn(active ? look.text : look.muted, bg, MIN_TEXT_CONTRAST, [look.text, WHITE, BLACK]), bg, attrs: active || on ? Attr.Bold : 0 }, r.width);
    if (r.width > 3 && !on) view.text(x, y, label[0]!, { fg: legibleOn(active ? look.accent : look.muted, bg, MIN_TEXT_CONTRAST, [look.text, WHITE, BLACK]), bg, attrs: active ? Attr.Bold : 0 });
  }
}

/** The row over the grid on narrow views: difficulty, mistakes, clock, as wide as the grid. */
function drawHud(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look, ctx: SudokuRenderCtx): void {
  const y = lay.hud!;
  const f = lay.hudSpan;
  const d = difficultyOf(state).label;
  const time = state.phase === 'over' ? `${state.score} pts` : fmtTime(secondsOf(state));
  view.text(f.x, y, d, styleOf(look, 'accent'), f.width);
  view.text(f.x + f.width - time.length, y, time, styleOf(look, state.phase === 'over' ? 'good' : 'text'), f.width);
  const errors = lay.buttons.find((b) => b.id === 'errors');
  if (errors !== undefined) {
    const t = state.showMistakes ? `${look.tier >= 1 ? '✗' : 'x'} ${state.mistakes}` : 'x hidden';
    view.text(errors.rect.x + Math.floor((errors.rect.width - t.length) / 2), y, t, styleOf(look, state.showMistakes && state.mistakes > 0 ? 'bad' : 'muted'), errors.rect.width);
  }
  if (ctx.mode !== 'attract') drawButtons(state, view, { ...lay, buttons: lay.buttons.filter((b) => b.rect.y === y) }, look);
}

function drawPadRow(state: SudokuGame, view: Surface, lay: SudokuLayout, look: Look, ctx: SudokuRenderCtx): void {
  if (lay.padRow === undefined) return;
  drawPad(state, view, lay, look);
  if (ctx.mode !== 'attract') drawButtons(state, view, { ...lay, buttons: lay.buttons.filter((b) => b.rect.y === lay.padRow) }, look);
}

const UNIT_NAMES = ['Row', 'Column', 'Box'] as const;

/** What a status message says. */
function msgText(state: SudokuGame, short: boolean): { text: string; kind: Kind } | undefined {
  switch (state.msg) {
    case 'locked':
      return { text: state.hinted[state.cursor] ? 'A hinted cell stays put' : 'That cell is a given', kind: 'muted' };
    case 'no-hints':
      return { text: 'No hints left on this puzzle', kind: 'bad' };
    case 'nothing-to-undo':
      return { text: 'Nothing to undo', kind: 'muted' };
    case 'full-wrong':
      return { text: short ? 'Full, but not right yet' : 'The grid is full, but something is not right yet', kind: 'bad' };
    case 'unit': {
      const u = state.msgArg;
      if (u >= 27) return { text: `Every ${u - 26} placed`, kind: 'good' };
      return { text: `${UNIT_NAMES[Math.floor(u / 9)]} ${(u % 9) + 1} complete`, kind: 'good' };
    }
    case 'hint':
      return { text: `Hint: a ${state.msgArg} · ${state.hintsLeft} left`, kind: 'accent' };
    case 'notes-on':
      return { text: 'Pencil marks', kind: 'accent' };
    case 'notes-off':
      return { text: 'Digits again', kind: 'muted' };
    case 'shown':
      return { text: 'Mistakes shown', kind: 'accent' };
    case 'hidden':
      return { text: 'Mistakes hidden', kind: 'muted' };
    default:
      return undefined;
  }
}

/** The message under the grid: what just happened, the mode you are in, or how the puzzle ended. */
export function statusLine(state: SudokuGame, attract: boolean, short: boolean, dot = '·'): { text: string; kind: Kind } {
  const line = statusText(state, attract, short);
  return dot === '·' ? line : { text: line.text.replaceAll('·', dot), kind: line.kind };
}

function statusText(state: SudokuGame, attract: boolean, short: boolean): { text: string; kind: Kind } {
  if (state.phase === 'over') return { text: attract || state.overFrames < RETRY_DELAY ? 'Solved' : 'Enter or click: next puzzle', kind: 'good' };
  if (state.paused || attract) return { text: '', kind: 'muted' };
  return msgText(state, short) ?? { text: state.notesMode ? 'Pencil marks' : '', kind: 'accent' };
}

/** Writes `text` with its middle at column `cx`, kept inside the view. */
function centreOn(view: Surface, cx: number, y: number, text: string, style: Style): void {
  const w = Math.min(view.measure.width(text), view.width);
  view.text(Math.max(0, Math.min(view.width - w, Math.floor(cx - w / 2))), y, text, style, view.width);
}

function centreIn(view: Surface, r: Rect, y: number, text: string, style: Style): void {
  const w = Math.min(view.measure.width(text), r.width);
  view.text(r.x + Math.max(0, Math.floor((r.width - w) / 2)), y, text, style, r.width);
}

// ─── Menu ────────────────────────────────────────────────────────────────────────────────────────

function drawMenu(state: SudokuGame, view: Surface, look: Look, ctx: SudokuRenderCtx): void {
  const m = menuLayout(view.width, view.height);
  if (m.title !== undefined) {
    // A sheen passes over the letters once as the menu opens.
    // In 16 colours the text is the terminal's own colour, which pixels cannot be: the accent stands in.
    const sheen = resolveRgb(look.text) === undefined ? look.accent : look.text;
    const at = (px: number): Color => {
      const d = ctx.reducedMotion ? 9 : Math.abs(state.tick * 1.6 - 6 - px);
      return d < 5 ? mix(look.accent, sheen, 1 - d / 5) : look.accent;
    };
    drawTitle(view, Math.floor(view.width / 2), m.title, m.titleRows, at, styleOf(look, 'accent'), look.mono || look.tier === 0 ? '#' : ' ');
  }
  DIFFICULTIES.forEach((d, i) => {
    const e = m.entries[i]!;
    const sel = i === state.menuSel;
    const st: Style = look.mono ? (sel ? { attrs: Attr.Inverse | Attr.Bold } : {}) : sel ? { fg: look.selFg, bg: look.selBg, attrs: Attr.Bold } : styleOf(look, 'text');
    if (sel) view.fill(e, look.mono ? { attrs: Attr.Inverse } : { bg: look.selBg });
    const y = e.y + Math.floor((e.height - 1) / 2);
    const pips = look.g.pip.repeat(i + 1) + look.g.pipOff.repeat(DIFFICULTIES.length - 1 - i);
    view.text(e.x + 1, y, `${sel ? look.g.pick : ' '} ${d.label}`, st, e.width - 1);
    view.text(e.x + e.width - pips.length - 2, y, pips, sel || look.mono ? st : styleOf(look, 'muted'));
  });
  if (m.blurb !== undefined && !ctx.menuOpen) centreOn(view, view.width / 2, m.blurb, DIFFICULTIES[state.menuSel]?.blurb ?? '', styleOf(look, 'muted'));
  if (m.keys !== undefined && !ctx.menuOpen && ctx.mode !== 'attract') drawKeyLine(view, m.keys, look, [['Enter', 'start'], [look.tier >= 1 ? '←↑↓→' : 'Arrows', 'move'], ['1-9', 'write']]);
}

/** Keys and what they do, as one centred line: the keys bright, the words quiet. */
function drawKeyLine(view: Surface, y: number, look: Look, keys: readonly (readonly [string, string])[]): void {
  const width = keys.reduce((n, [k, w]) => n + view.measure.width(k) + w.length + 4, -3);
  let x = Math.max(0, Math.floor((view.width - width) / 2));
  for (const [k, w] of keys) {
    x += view.text(x, y, k, look.mono ? { attrs: Attr.Bold } : styleOf(look, 'text')) + 1;
    x += view.text(x, y, w, styleOf(look, 'muted')) + 3;
  }
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** `GameModule.titleCard`: an Easy puzzle part-solved, with a few pencil marks, under the name. */
export function drawSudokuTitleCard(view: Surface, ctx: DrawCtx): void {
  const st = initSudoku(0x5eed, { mode: 'attract', options: { difficulty: 'easy' }, viewport: { width: view.width, height: view.height } });
  let placed = 0;
  let marked = 0;
  for (let i = 0; i < 81; i++) {
    if (isLocked(st, i)) continue;
    if (placed < 12 && (i * 7) % 3 === 0) {
      stepSudoku(st, [{ player: 0, input: { kind: 'select', cell: i } }, { player: 0, input: { kind: 'digit', d: st.solution[i]! } }]);
      placed++;
    } else if (marked < 6) {
      const d2 = (st.solution[i]! % 9) + 1;
      stepSudoku(st, [{ player: 0, input: { kind: 'select', cell: i } }, { player: 0, input: { kind: 'note', d: st.solution[i]! } }, { player: 0, input: { kind: 'note', d: d2 } }]);
      marked++;
    }
  }
  st.cursor = -1;
  st.flashes = [];
  st.events = [];
  renderSudoku(st, view, { ...ctx, mode: 'attract', chrome: false });
  const title = ` ${TITLE} `;
  if (view.width >= title.length && view.height >= 3) {
    const look = lookFor(view, ctx);
    const lay = sudokuLayout(view.width, view.height);
    const fg = legibleOn(BLACK, ART.glass, MIN_TEXT_CONTRAST, [ctx.theme.text.onAccent, WHITE]);
    view.text(Math.max(0, lay.frame.x + Math.floor((lay.frame.width - title.length) / 2)), lay.frame.y, title, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: ART.glass, attrs: Attr.Bold });
  }
}
