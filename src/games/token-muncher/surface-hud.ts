/**
 * Everything around the maze, as the original drew it (index.tsx): the score panel across the top
 * of the pixel-art mazes (`TopBar`), the side panel at scale 1 (`Sidebar`), the one-row score line of the
 * smaller layouts, and the cards (the pause card of render.ts `drawPaused`, and a
 * game-over card in the same style carrying the original's result panel).
 *
 * Panels sit on the theme's base colour, so their words go through `legibleOn` (4.5:1 on every
 * theme); the side panel and the cards keep the original's own dark fills.
 */

import type { Color, Surface, ThemeTokens } from '../../engine/contracts/index.js';
import { Attr, DEFAULT_COLOR, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, colorContrast, legibleOn, mix } from '../../engine/contracts/index.js';
import { BONUSES, BUGS, DEBUGGER_POINTS, TOKEN_POINTS, bonusKind, type State } from './logic.js';
import { CARD_DELAY, type TmGame } from './module-state.js';
import type { TmLayout } from './surface-layout.js';
import {
  ACCENT,
  BG,
  BLACK,
  CHIP_INK,
  DEBUGGER_A,
  DEBUGGER_B,
  DEBUGGER_INK,
  FRIGHT,
  INVERSE,
  LIFE,
  PANEL_BG,
  READY,
  SPARK,
  TOKEN,
  UI,
  WHITE,
  col,
  fmt,
  fontWidth,
  miniLines,
  type Canvas,
  type Ink,
} from './surface-art.js';

/** The side panel's fill (the original's `colors.surface`). */
export const SIDE_BG = UI.surface;

/** Drawing context for words on the Surface. */
export interface Pen {
  readonly view: Surface;
  readonly theme: ThemeTokens;
  readonly ink: Ink;
  /** The colour under the panels (the theme's base). */
  readonly base: Color;
  /** Attract mode: no best score, no prompts. */
  readonly attract: boolean;
  /** Reduced motion: nothing blinks. */
  readonly calm: boolean;
}

const ASCII_FOR: Readonly<Record<string, string>> = { '✻': '*', '•': 'o', '●': 'O', '◂': '<', '▲': '^', '█': '#', '░': '-', '─': '-', '✦': '*', '·': '-' };

function asciiOf(s: string): string {
  let out = '';
  for (const ch of s) out += ch.charCodeAt(0) < 0x80 ? ch : (ASCII_FOR[ch] ?? '$');
  return out;
}

/** Writes `str` at (x, y); returns the columns used. In mono every colour is the terminal's own. */
function put(pen: Pen, x: number, y: number, str: string, fg: Color, bg: Color, bold = false, inverse = false, maxWidth?: number): number {
  const s = pen.ink.ascii ? asciiOf(str) : str;
  const attrs = (bold ? Attr.Bold : 0) | (inverse && pen.ink.mono ? Attr.Inverse : 0);
  const style = pen.ink.mono ? { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR, attrs } : { fg, bg, attrs };
  return pen.view.text(x, y, s, style, maxWidth);
}

/** `c` if it reads on `bg`, else the theme's stronger text colours (or cream, on the game's own dark panels). */
function on(pen: Pen, c: Color, bg: Color): Color {
  return legibleOn(c, bg, MIN_TEXT_CONTRAST, [pen.theme.text.secondary, pen.theme.text.primary, UI.cream]);
}

/** Icon colour `c` if it stands out from `bg`, else the theme's stronger text colours. */
function glyphOn(pen: Pen, c: Color, bg: Color): Color {
  return legibleOn(c, bg, MIN_GLYPH_CONTRAST, [pen.theme.text.secondary, pen.theme.text.primary, UI.soft, UI.cream]);
}

/** Columns `str` takes (every string here is one column per character). */
const len = (str: string): number => [...str].length;

/** Big block digits with a gold-to-cream gradient (the original's `BlockText mini`). */
function blockDigits(pen: Pen, x: number, y: number, text: string, bg: Color): number {
  if (pen.ink.ascii) {
    put(pen, x, y + 1, text, on(pen, ACCENT, bg), bg, true);
    return len(text);
  }
  const rows = miniLines(text);
  const w = fontWidth(rows);
  rows.forEach((line, r) =>
    [...line].forEach((ch, i) => {
      put(pen, x + i, y + r, ch, mix(ACCENT, UI.cream, w > 1 ? i / (w - 1) : 0), bg);
    }),
  );
  return w;
}

/** ` LEVEL n ` (or ` LV n `) in white on the maze's wall colour, deepened until the white reads. */
function levelPill(pen: Pen, x: number, y: number, s: State, short = false): number {
  let wall = col(s.maze.def.wall[0]);
  for (let i = 0; i < 12 && (colorContrast(WHITE, wall) ?? 21) < MIN_TEXT_CONTRAST; i++) wall = mix(wall, BLACK, 0.08);
  return put(pen, x, y, short ? ` LV ${s.level} ` : ` LEVEL ${s.level} `, WHITE, wall, true, true);
}

/** A bug's face, as in the maze at scale 1: two cells of body colour with white eyes. */
function bugFace(pen: Pen, x: number, y: number, color: Color, letter: string): number {
  if (pen.ink.mono) return put(pen, x, y, `${letter}o`, WHITE, color, true, true);
  return put(pen, x, y, '••', WHITE, color, true);
}

const LETTERS = ['S', 'R', '1', 'H'];

function lives(pen: Pen, x: number, y: number, n: number, bg: Color): number {
  let w = put(pen, x, y, '✻ '.repeat(Math.min(n, 6)).trim(), on(pen, LIFE, bg), bg, true);
  if (n > 6) w += put(pen, x + w, y, ` +${n - 6}`, on(pen, UI.cream, bg), bg);
  return w;
}

/** A meter: █ cells with a gradient fill, ░ for the rest. */
function meter(pen: Pen, x: number, y: number, value: number, max: number, width: number, from: Color, to: Color, empty: Color, bg: Color): void {
  const filled = Math.round((Math.max(0, Math.min(max, value)) / Math.max(1, max)) * width);
  for (let i = 0; i < width; i++) {
    if (pen.ink.mono || pen.ink.ascii) put(pen, x + i, y, i < filled ? '#' : '-', UI.cream, bg);
    else put(pen, x + i, y, i < filled ? '█' : '░', i < filled ? mix(from, to, width > 1 ? i / (width - 1) : 0) : empty, bg);
  }
}

/** The Debugger's timer while it runs, otherwise the bonus item this level can drop. */
function powerOrBonus(pen: Pen, x: number, y: number, s: State, width: number, bg: Color): void {
  if (s.frightT > 0) {
    const ending = !pen.calm && s.frightT < 2000 && Math.floor(s.time / 180) % 2 === 0;
    const w = put(pen, x, y, ' DEBUGGER ', DEBUGGER_INK, ending ? UI.cream : DEBUGGER_A, true, true);
    meter(pen, x + w + 1, y, s.frightT, s.frightTotal, Math.max(4, width - 12), DEBUGGER_A, DEBUGGER_B, UI.surfaceHi, bg);
    return;
  }
  const info = BONUSES[bonusKind(s.level)]!;
  const ic = col(info.color);
  const out = s.bonus !== null;
  let w = put(pen, x, y, 'BONUS ', on(pen, UI.dim, bg), bg);
  w += put(pen, x + w, y, ` ${info.glyph} `, out ? CHIP_INK : glyphOn(pen, ic, bg), out ? ic : bg, true, out);
  w += put(pen, x + w, y, ` ${info.name}`, on(pen, out ? UI.cream : UI.soft, bg), bg, out, false, width - w);
  // The points and the "out now" flag only where they fit (narrow panels drop them).
  if (w + len(` ${info.points}`) <= width) w += put(pen, x + w, y, ` ${info.points}`, on(pen, UI.dim, bg), bg);
  if (out && w + 11 <= width) put(pen, x + w, y, ' ◂ out now!', on(pen, UI.gold, bg), bg);
}

/** The bonus items picked up this run, or "no bonuses yet". */
function collected(pen: Pen, x: number, y: number, s: State, bg: Color): void {
  const got = s.collected.slice(-8);
  if (got.length === 0) {
    put(pen, x, y, 'no bonuses yet', on(pen, UI.dim, bg), bg);
    return;
  }
  got.forEach((k, i) => put(pen, x + i * 2, y, BONUSES[k]!.glyph, on(pen, col(BONUSES[k]!.color), bg), bg, true));
}

/** A section header: a bold label and a rule fading into the panel. */
function header(pen: Pen, x: number, y: number, label: string, color: Color, width: number, bg: Color): void {
  const w = put(pen, x, y, `${label} `, color, bg, true);
  const n = Math.max(0, width - w);
  // The rule fades out along its length, but never below what a glyph needs to be seen.
  const from = mix(color, bg, 0.4);
  for (let i = 0; i < n; i++) put(pen, x + w + i, y, '─', glyphOn(pen, mix(from, bg, n > 1 ? (i / (n - 1)) * 0.8 : 0), bg), bg);
}

// ─── Panels ──────────────────────────────────────────────────────────────────────────────────────

/** The score panel across the top of the big maze (the original's TopBar). */
export function drawTopPanel(pen: Pen, lay: TmLayout, st: TmGame): void {
  const r = lay.top;
  if (r === undefined) return;
  const s = st.core;
  const bg = pen.base;
  const best = Math.max(st.best, s.score);
  // Left: the score in block digits, SCORE and BEST beside it.
  const dw = blockDigits(pen, r.x, r.y, String(s.score), bg);
  const lx = r.x + dw + 2;
  put(pen, lx, r.y, 'SCORE', on(pen, UI.dim, bg), bg, true);
  let lw = dw + 2 + 5;
  if (!pen.attract) {
    const bw = put(pen, lx, r.y + 2, 'BEST ', on(pen, UI.dim, bg), bg);
    const v = put(pen, lx + bw, r.y + 2, fmt(best), on(pen, s.score >= best && s.score > 0 ? UI.gold : UI.cream, bg), bg, true);
    lw = Math.max(lw, dw + 2 + bw + v);
  }
  // Right: the bug roster, two by two, and the bonuses collected under it. Over the 3×2 maze (99
  // columns) the middle gives up width first; the roster goes only when the middle would drop under
  // what the level pill and maze name need.
  const MIDDLE = 44;
  const MIDDLE_MIN = 26;
  const ROSTER = 36;
  const spare = r.width - lw - 2;
  const roster = spare >= ROSTER + 2 + MIDDLE_MIN;
  const rw = roster ? ROSTER : 0;
  const mw = Math.min(MIDDLE, spare - (roster ? ROSTER + 2 : 0));
  if (roster) {
    const rx = r.x + r.width - rw;
    for (let i = 0; i < 4; i++) {
      const x = rx + (i % 2) * 18;
      const y = r.y + Math.floor(i / 2);
      const w = bugFace(pen, x, y, col(BUGS[i]!.color), LETTERS[i]!);
      put(pen, x + w, y, ` ${BUGS[i]!.name}`, on(pen, UI.text, bg), bg, false, false, 17 - w);
    }
    collected(pen, rx, r.y + 2, s, bg);
  }
  // Middle: level and maze, lives, and the Debugger or the bonus to come.
  const mx = r.x + lw + Math.max(1, Math.floor((r.width - lw - mw - rw) / 2));
  const name = ` ${s.maze.def.name}`;
  const pw = levelPill(pen, mx, r.y, s, len(` LEVEL ${s.level} `) + len(name) > mw);
  put(pen, mx + pw, r.y, name, on(pen, UI.text, bg), bg, true, false, Math.max(0, mw - pw));
  lives(pen, mx, r.y + 1, s.lives, bg);
  powerOrBonus(pen, mx, r.y + 2, s, mw, bg);
}

/** The side panel beside the scale-1 maze (the original's Sidebar). */
export function drawSidePanel(pen: Pen, lay: TmLayout, st: TmGame): void {
  const r = lay.side;
  if (r === undefined) return;
  const s = st.core;
  const bg = pen.ink.mono ? DEFAULT_COLOR : SIDE_BG;
  pen.view.fill(r, pen.ink.mono ? { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR } : { fg: UI.text, bg });
  const tall = r.height >= 29;
  const x = r.x + 1;
  const w = r.width - 2;
  let y = r.y + (tall ? 1 : 0);
  const best = Math.max(st.best, s.score);
  const beating = s.score >= best && s.score > 0;

  header(pen, x, y++, 'SCORE', ACCENT, w, bg);
  blockDigits(pen, x, y, String(s.score), bg);
  y += 3;
  if (!pen.attract) {
    let bw = put(pen, x, y, 'BEST ', UI.dim, bg);
    bw += put(pen, x + bw, y, fmt(best), beating ? UI.gold : UI.cream, bg, true);
    if (beating && bw + 14 <= w) put(pen, x + bw, y, '  ▲ new record', UI.gold, bg);
  }
  y += 2;
  // The maze's name beside the pill; the short pill when the long one leaves no room for it.
  const name = ` ${s.maze.def.name}`;
  const pw = levelPill(pen, x, y, s, len(` LEVEL ${s.level} `) + len(name) > w);
  put(pen, x + pw, y, name, UI.text, bg, true, false, w - pw);
  y++;
  // Tokens munched this level, as a meter in the maze's own colours.
  const [wa, wb] = [col(s.maze.def.wall[0]), col(s.maze.def.wall[1])];
  const pct = Math.floor((s.eaten / Math.max(1, s.maze.total)) * 100);
  put(pen, x, y, 'TOKENS ', UI.dim, bg);
  meter(pen, x + 7, y, s.eaten, s.maze.total, Math.max(4, w - 12), wa, wb, mix(SIDE_BG, wa, 0.25), bg);
  put(pen, x + 7 + Math.max(4, w - 12), y, ` ${String(pct).padStart(3)}%`, UI.text, bg, true);
  y++;
  put(pen, x, y, 'LIVES  ', UI.dim, bg);
  lives(pen, x + 7, y, s.lives, bg);
  y++;
  powerOrBonus(pen, x, y, s, w, bg);
  y += 2;
  header(pen, x, y++, 'THE BUGS', UI.soft, w, bg);
  BUGS.forEach((b, i) => {
    const fw = bugFace(pen, x, y, col(b.color), LETTERS[i]!);
    put(pen, x + fw, y, ` ${b.name}`, UI.cream, bg, true);
    y++;
    if (tall) put(pen, x, y++, `   ${b.role}`, UI.soft, bg);
  });
  if (!tall) return;
  y++;
  header(pen, x, y++, 'MUNCH', UI.soft, w, bg);
  // Labels take what the points leave (17 columns in the full-width panel).
  const lw = Math.min(17, w - 8);
  const row = (glyph: () => number, label: string, pts: string): void => {
    const gw = glyph();
    put(pen, x + gw, y, label.padEnd(lw - gw), UI.text, bg);
    put(pen, x + lw, y, pts.padStart(w - lw), UI.cream, bg, true);
    y++;
  };
  row(() => put(pen, x, y, ' • ', TOKEN, bg), 'token', String(TOKEN_POINTS));
  row(() => put(pen, x, y, ' ● ', DEBUGGER_A, bg, true), 'Debugger', String(DEBUGGER_POINTS));
  row(() => bugFace(pen, x, y, FRIGHT, '~') + put(pen, x + 2, y, ' ', UI.text, bg), 'scared bug', '200-1600');
  y++;
  collected(pen, x, y, s, bg);
}

/**
 * The one-row score line above the maze in the layouts without a panel (the original's frame stats):
 * the level pill and maze name on the left, score and best on the right, as much as fits.
 */
export function drawHeadRow(pen: Pen, lay: TmLayout, st: TmGame): void {
  if (lay.headY < 0) return;
  const s = st.core;
  const bg = pen.base;
  const b = lay.board;
  const y = lay.headY;
  const best = Math.max(st.best, s.score);
  const stat = (label: string, value: string, color: Color): { label: string; value: string; color: Color } => ({ label, value, color });
  const stats = [stat('SCORE ', fmt(s.score), ACCENT)];
  if (!pen.attract) stats.push(stat('BEST ', fmt(best), s.score >= best && s.score > 0 ? UI.gold : UI.cream));
  const statsW = (list: typeof stats): number => list.reduce((a, t, i) => a + (i ? 2 : 0) + len(t.label) + len(t.value), 0);
  while (stats.length > 1 && statsW(stats) > b.width) stats.pop();
  let rw = statsW(stats);
  if (rw > b.width) {
    stats[0] = stat('', fmt(s.score), ACCENT);
    rw = statsW(stats);
  }
  let x = b.x + b.width - rw;
  stats.forEach((t, i) => {
    if (i) x += 2;
    x += put(pen, x, y, t.label, on(pen, UI.dim, bg), bg);
    x += put(pen, x, y, t.value, on(pen, t.color, bg), bg, true);
  });
  // Left: the level pill, then the maze's name when there is room for it too.
  const room = b.width - rw - 2;
  const pill = ` LEVEL ${s.level} `;
  const short = ` LV ${s.level} `;
  if (room >= len(pill)) {
    const pw = levelPill(pen, b.x, y, s);
    const name = ` ${s.maze.def.name}`;
    if (room >= pw + len(name)) put(pen, b.x + pw, y, name, on(pen, UI.text, bg), bg, true);
  } else if (room >= len(short)) levelPill(pen, b.x, y, s, true);
}

// ─── Cards (drawn into the maze canvas) ──────────────────────────────────────────────────────────

/** A filled rounded card with a bright top-left edge, a darker bottom-right edge and a drop shadow. */
export function card(cv: Canvas, left: number, top: number, width: number, h: number, edge: Color, bg: Color, ascii: boolean): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < width; x++) {
      const edgeY = y === 0 || y === h - 1;
      const edgeX = x === 0 || x === width - 1;
      let ch = ' ';
      if (edgeY && edgeX) ch = ascii ? '+' : y === 0 ? (x === 0 ? '╭' : '╮') : x === 0 ? '╰' : '╯';
      else if (edgeY) ch = ascii ? '-' : '─';
      else if (edgeX) ch = ascii ? '|' : '│';
      const lit = y === 0 || x === 0;
      cv.put(left + x, top + y, ch, lit ? edge : mix(edge, bg, 0.45), false, bg);
    }
  }
  if (cv.flat) return;
  for (let y = 1; y <= h; y++) cv.setBg(left + width, top + y, mix(cv.bgAt(left + width, top + y), BLACK, 0.5));
  for (let x = 1; x <= width; x++) cv.setBg(left + x, top + h, mix(cv.bgAt(left + x, top + h), BLACK, 0.5));
}

/** Keycaps centred on a row: ` p ` resume, ` q ` menu. */
function keycaps(cv: Canvas, left: number, width: number, y: number, keys: readonly (readonly [string, string])[], bg: Color, mono: boolean): void {
  const kw = keys.reduce((a, [k, l], i) => a + k.length + 3 + l.length + (i ? 3 : 0), 0);
  let x = left + Math.floor((width - kw) / 2);
  for (const [k, l] of keys) {
    cv.text(x, y, ` ${k} `, UI.cream, true, UI.surfaceHi);
    if (mono) for (let i = 0; i < k.length + 2; i++) if (cv.inside(x + i, y)) cv.at[y * cv.w + x + i] = cv.at[y * cv.w + x + i]! | INVERSE;
    cv.text(x + k.length + 3, y, l, UI.soft, false, bg);
    x += k.length + 3 + l.length + 3;
  }
}

/** A block-letter title with a gradient and a sweeping shine, centred in a card. */
function cardTitle(cv: Canvas, left: number, width: number, y: number, text: string, from: Color, to: Color, shine: number | undefined, bg: Color, ascii: boolean): number {
  const rows = miniLines(text);
  const tw = fontWidth(rows);
  if (ascii || tw > width - 4) {
    const spaced = [...text].join(' ');
    const label = spaced.length <= width - 4 ? spaced : text;
    cv.text(left + Math.floor((width - label.length) / 2), y, label, from, true, bg);
    return 2;
  }
  const x0 = left + Math.floor((width - tw) / 2);
  rows.forEach((line, r) =>
    [...line].forEach((ch, i) => {
      if (ch === ' ') return;
      let c = mix(from, to, i / Math.max(1, tw - 1));
      if (shine !== undefined && Math.abs(i - r * 2 - shine) < 3) c = mix(c, WHITE, 0.6);
      cv.put(x0 + i, y + r, ch, c, true, bg);
    }),
  );
  return 4;
}

/** Dims the maze behind a card: the original's pause dim. */
export function dimBehind(cv: Canvas, rows: number): void {
  cv.wash(rows, BLACK, 0.55);
  cv.fadeFg(rows, BG, 0.5);
}

/** The pause card: the maze dims behind a rounded card with a big block-letter title. */
export function drawPauseCard(cv: Canvas, rows: number, t: number, quit: string, ink: Ink, calm: boolean): void {
  const cols = cv.w;
  dimBehind(cv, rows);
  const tw = fontWidth(miniLines('PAUSED'));
  const big = rows >= 13 && cols >= tw + 8;
  const width = Math.min(cols - 2, Math.max(34, tw + 10));
  const h = big ? 10 : 7;
  const top = Math.max(0, Math.floor((rows - h) / 2));
  const left = Math.floor((cols - width) / 2);
  card(cv, left, top, width, h, READY, PANEL_BG, ink.ascii);
  let y = top + 2;
  if (big && !ink.ascii) {
    cardTitle(cv, left, width, y, 'PAUSED', READY, SPARK, calm ? undefined : (Math.floor(t / 40) % (tw + 30)) - 10, PANEL_BG, false);
    y += 4;
  } else {
    const l = 'P A U S E D';
    cv.text(left + Math.floor((width - l.length) / 2), y, l, READY, true, PANEL_BG);
    y += 2;
  }
  const sub = width >= 22 ? 'the bugs will wait' : 'paused';
  cv.text(left + Math.floor((width - sub.length) / 2), y, sub, UI.soft, false, PANEL_BG);
  keycaps(
    cv,
    left,
    width,
    top + h - 2,
    width >= 26
      ? [
          ['p', 'resume'],
          ['q', quit],
        ]
      : [['p', 'resume']],
    PANEL_BG,
    ink.mono,
  );
}

/** The game-over card: the original's result panel (title, level reached, score, best, bonuses). */
export function drawOverCard(cv: Canvas, rows: number, st: TmGame, t: number, quit: string, ink: Ink, calm: boolean, attract: boolean): void {
  const s = st.core;
  const cols = cv.w;
  if (st.overFrames < CARD_DELAY) return;
  dimBehind(cv, rows);
  const newBest = st.newBest && st.best > 0 && !attract;
  const color = newBest ? UI.gold : UI.claude;
  const best = Math.max(st.best, s.score);
  const sep = ink.ascii ? '-' : '·';
  const lines: { text: [string, Color, boolean][] }[] = [];
  const reached = `Reached level ${s.level} ${sep} ${s.maze.def.name}`;
  lines.push({ text: [[cols - 6 >= reached.length ? reached : `Reached level ${s.level}`, UI.soft, false]] });
  const score: [string, Color, boolean][] = [
    ['SCORE ', UI.dim, false],
    [fmt(s.score), ACCENT, true],
  ];
  if (!attract) score.push(['   BEST ', UI.dim, false], [fmt(best), newBest ? UI.gold : UI.text, true]);
  lines.push({ text: score });
  if (s.collected.length > 0) {
    const got = s.collected.slice(-8);
    lines.push({ text: [['BONUSES ', UI.dim, false], ...got.map((k): [string, Color, boolean] => [`${ink.ascii ? '$' : BONUSES[k]!.glyph} `, col(BONUSES[k]!.color), true])] });
  }
  if (newBest) lines.push({ text: [[ink.ascii ? '* NEW BEST! *' : '✦ NEW BEST! ✦', UI.gold, true]] });
  const lineW = (l: (typeof lines)[number]): number => l.text.reduce((a, [str]) => a + [...str].length, 0);
  const tw = fontWidth(miniLines('GAME OVER'));
  const width = Math.min(cols - 2, Math.max(40, tw + 8, ...lines.map((l) => lineW(l) + 6)));
  const titleRows = !ink.ascii && tw <= width - 4 ? 4 : 2;
  const h = Math.min(rows, 1 + titleRows + lines.length + (attract ? 1 : 3));
  const top = Math.max(0, Math.floor((rows - h) / 2));
  const left = Math.floor((cols - width) / 2);
  card(cv, left, top, width, h, color, PANEL_BG, ink.ascii);
  let y = top + 1;
  y += cardTitle(cv, left, width, y, 'GAME OVER', color, mix(color, UI.cream, 0.55), calm ? undefined : (Math.floor(t / 110) % 50) - 10, PANEL_BG, ink.ascii);
  for (const l of lines) {
    if (y >= top + h - 1) break;
    let x = left + Math.floor((width - lineW(l)) / 2);
    for (const [str, c, bold] of l.text) x += cv.text(x, y, str, c, bold, PANEL_BG);
    y++;
  }
  if (!attract && top + h - 2 >= y) keycaps(cv, left, width, top + h - 2, [['enter', 'play again'], ['q', quit]], PANEL_BG, ink.mono);
}
