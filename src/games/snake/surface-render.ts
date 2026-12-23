/**
 * Snake's renderer: draws a SnakeGame into any view (the 30×11 minimum, an 80×24 window, a tall slice
 * beside the sessions sidebar, a picker preview of any size).
 *
 * One frame:
 * 1. Background, then the hedge (a rounded border) with the HUD written into its top edge.
 * 2. The garden (surface-render-garden.ts): half-block sprites on G1+ terminals, coloured cells with
 *    ASCII marks on G0, marks alone in monochrome.
 * 3. Sparks, floating scores and the banner ("LEVEL 3", "NEW BEST!").
 * 4. The logo and the ready card, the pause and game-over cards (prompts are left out in attract mode, and the cards and
 *    banners are left out while the host's pause menu is over the frame, `ctx.menuOpen`).
 *
 * Attract mode never shows a record: the bot's scores are not the player's, so the HUD has no best
 * and the game-over card no "best" or "NEW BEST!".
 *
 * Rendering reads the state and never changes it. Everything animated runs on the state's own
 * counters (frames, life), so a state always draws the same frame; `timeMs` only twinkles the golden
 * apple. Between moves the head glides into its cell and the tail out of its own (from three pixels a
 * cell up), an apple swells its way down the body, and a crash knocks the head back; the rules only
 * know whole cells. Reduced motion draws whole cells and drops all of that, the flash, the twinkle,
 * the wilting blink and the count on the game-over card.
 */

import type { DrawCtx, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, DEFAULT_COLOR, MIN_TEXT_CONTRAST, borderFor, legibleOn, mix, resolveRgb } from '../../engine/contracts/index.js';
import { fontPixels, fontWidth, FONT_H } from './font.js';
import { initSnake, ACC_PER_STEP, CARD_DELAY, COUNT_STEPS, INTRO_FRAMES, RETRY_DELAY, SIM_HZ, type DeathReason, type SnakeGame } from './module-state.js';
import { stepInterval, type SnakeState } from './logic.js';
import { ART, snakePalette, type SnakePalette } from './palette.js';
import { cameraFor, cellOf, snakeLayout, type SnakeLayout } from './surface-layout.js';
import { paintGardenGlyphs, paintGardenPixels, type GardenScene } from './surface-render-garden.js';

/** What `render` needs from its context (DrawCtx plus the match mode; `hud: false` hides the HUD). */
export type SnakeRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'menuOpen'> & { readonly hud?: boolean };

/** What the game-over card says about the crash. */
export const DEATH_TEXT: Readonly<Record<DeathReason, string>> = Object.freeze({
  wall: 'Ran into the hedge',
  self: 'Bit your own tail',
  block: 'Hit a stone',
  full: 'Every cell is snake!',
});

/** Steps over which the crash greys the snake from head to tail. */
const GREY_STEPS = 30;
/** Steps the garden takes to go dark under the game-over card. */
const DIM_STEPS = 6;
/** Steps new fruit takes to grow, and an apple to pass one segment of the snake. */
const GROW_STEPS = 10;
const SWALLOW_STEPS = 3;

/** How far the snake is on its way to the next cell, 0..1 (1 = settled in its cells). */
function stride(state: SnakeGame): number {
  if (state.phase !== 'play') return 1;
  return Math.max(0, Math.min(1, (state.acc + ACC_PER_STEP) / (stepInterval(state.rules) * SIM_HZ)));
}

/** The rules as drawn: on the ready screen the snake first walks in from the hedge, and an apple under the logo waits. */
function walkIn(state: SnakeGame, lay: SnakeLayout, half: boolean, still: boolean): SnakeState {
  if (state.phase !== 'ready') return state.rules;
  const logo = logoAt(lay, half);
  const a = state.rules.apple;
  const ax = a === null ? 0 : lay.board.x + a.x * lay.cw;
  const ay = a === null ? 0 : lay.board.y * 2 + a.y * lay.chHalf;
  const under = logo !== undefined && a !== null && ax < logo.x + logo.width + lay.cw && ax + 2 * lay.cw > logo.x && ay < logo.y + logo.height + lay.cw && ay + 2 * lay.cw > logo.y;
  const r = under ? { ...state.rules, apple: null } : state.rules;
  const head = r.snake[0]!;
  const short = still ? 0 : Math.ceil((1 - Math.min(1, state.frames / INTRO_FRAMES)) * (head.x + 1));
  return short === 0 ? r : { ...r, snake: r.snake.map((p) => ({ x: p.x - short, y: p.y })) };
}

/** `GameModule.render`. */
export function renderSnake(state: SnakeGame, view: Surface, ctx: SnakeRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const half = !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half');
  const lay = snakeLayout(cols, rows, half);
  const rules = state.rules;
  const head = rules.snake[0]!;
  const cam = cameraFor(lay, head);
  const attract = ctx.mode === 'attract';
  const overUp = state.phase === 'over' && state.overFrames >= CARD_DELAY;
  const cardUp = state.paused || overUp;
  const still = ctx.reducedMotion;
  const dim = !cardUp ? 0 : state.paused || still ? 0.5 : (0.5 * Math.min(DIM_STEPS, state.overFrames - CARD_DELAY + 1)) / DIM_STEPS;
  const flash = ctx.reducedMotion ? 0 : state.flash / 18;
  const pal = snakePalette(ctx.theme, dim, flash);
  const plain: Style = mono ? {} : { bg: pal.base };

  view.fill({ x: 0, y: 0, width: cols, height: rows }, plain);
  const hedge: Style = mono ? {} : { fg: pal.hedge, bg: pal.base };
  if (lay.frame !== undefined) view.box(lay.frame, { border: 'rounded', style: hedge });
  else if (lay.low) view.text(lay.board.x, lay.board.y - 1, (view.caps.glyphTier >= 1 ? '─' : '-').repeat(lay.board.width), hedge);

  const len = rules.snake.length;
  const dead = state.phase === 'over' && state.deathReason !== 'full' ? Math.min(len, Math.floor((state.overFrames * len) / GREY_STEPS) + 1) : 0;
  const golden = rules.golden;
  const at = still ? 1 : stride(state);
  const recoil = state.phase === 'over' && dead > 0 && !still ? (state.overFrames < 5 ? 2 : state.overFrames < 10 ? 1 : 0) : 0;
  // The last popup says which fruit was eaten: only an apple is followed by a new one.
  const fresh = state.phase === 'play' && state.eatAge < GROW_STEPS && state.popups[state.popups.length - 1]?.tone === 'apple';
  const grown = fresh && !still ? (state.eatAge + 1) / GROW_STEPS : 1;
  const wilting = golden !== null && golden.ttl <= 12 && !ctx.reducedMotion;
  const scene: GardenScene = {
    rules: attract ? rules : walkIn(state, lay, half, still),
    cam,
    dead,
    showGolden: !(wilting && (state.frames >> 2) & 1),
    eatAge: state.eatAge,
    timeMs: ctx.timeMs,
    reducedMotion: still,
    back: lay.cw >= 3 ? (state.phase === 'over' ? recoil : Math.round((1 - at) * lay.cw)) : 0,
    tailCut: lay.cw >= 3 && state.phase === 'play' && rules.grow === 0 && !still ? Math.round(at * lay.cw) : 0,
    bulge: state.phase === 'play' && !still && state.eatAge < 255 ? 1 + Math.floor(state.eatAge / SWALLOW_STEPS) : -1,
    grown,
    // The golden apple comes with every fourth apple; later apples leave it as it is.
    goldGrown: golden !== null && golden.ttl >= golden.max - 1 ? grown : 1,
  };
  if (half) paintGardenPixels(view, lay, scene, pal);
  else paintGardenGlyphs(view, lay, scene, pal, mono);

  drawSparks(view, lay, cam, state, pal, half, mono);
  drawPopups(view, lay, cam, state, pal, mono);
  const edge = lay.frame ?? (lay.low ? { x: lay.board.x - 1, y: lay.board.y - 1, width: lay.board.width + 2, height: lay.board.height + 2 } : undefined);
  if (edge !== undefined && ctx.hud !== false) drawHud(view, edge, lay, state, pal, mono, attract, half);
  // The host's pause menu covers the middle: nothing of the game's own cards may peek out around it.
  if (ctx.menuOpen === true) return;
  if (state.banner !== null && !cardUp && !(attract && state.banner.tone === 'best')) drawBanner(view, lay, state.banner.text, state.banner.tone, state.banner.life, pal, mono);
  if (state.paused) drawCard(view, lay, pal, mono, [{ text: 'PAUSED', kind: 'title' }, { text: `P resume ${dot(view)} R restart`, kind: 'prompt' }]);
  else if (overUp) drawOverCard(view, lay, state, pal, mono, attract, half, still);
  else if (state.phase === 'ready' && !attract) {
    if (!drawLogo(view, lay, pal, half) && lay.board.height >= 14) drawName(view, lay, pal, mono);
    drawReadyCard(view, lay, pal, mono);
  }
}

// ─── Sparks and popups ───────────────────────────────────────────────────────────────────────────

function sparkColor(pal: SnakePalette, tone: number, k: number): number {
  if (tone === 1) return mix(pal.goldHi, pal.gold, k);
  if (tone === 2) return mix(ART.crash, pal.dead, k);
  return mix(pal.appleHi, pal.apple, k);
}

function drawSparks(view: Surface, lay: SnakeLayout, cam: { x: number; y: number }, state: SnakeGame, pal: SnakePalette, half: boolean, mono: boolean): void {
  const b = lay.board;
  for (const sp of state.sparks) {
    const k = 1 - sp.life / sp.max;
    const px = b.x + Math.floor((sp.x - cam.x) * lay.cw);
    const py = b.y * 2 + Math.floor((sp.y - cam.y) * lay.chHalf);
    if (px < b.x || px >= b.x + b.width || py < b.y * 2 || py >= (b.y + b.height) * 2) continue;
    const c = sparkColor(pal, sp.tone, k);
    if (half) {
      view.plot(px, py, c);
      continue;
    }
    const y = py >> 1;
    const under = view.cellAt(px, y);
    view.set(px, y, k < 0.5 ? '*' : '.', mono ? {} : { fg: c, bg: under?.bg ?? pal.base });
  }
}

function drawPopups(view: Surface, lay: SnakeLayout, cam: { x: number; y: number }, state: SnakeGame, pal: SnakePalette, mono: boolean): void {
  const b = lay.board;
  for (const p of state.popups) {
    const k = 1 - p.life / p.max;
    const at = cellOf(lay, cam, p.x, p.y);
    const w = view.measure.width(p.text);
    const x = Math.max(b.x, Math.min(b.x + b.width - w, at.x - Math.floor(w / 2)));
    // Over the cell, not on it: the snake's head is in it.
    const y = b.y + Math.floor(((p.y - cam.y) * lay.chHalf) / 2) - 1 - Math.floor(k * 2);
    if (y < b.y || y >= b.y + b.height) continue;
    // The popup rises and goes; it never fades into the floor, so it reads for as long as it is up.
    const own = p.tone === 'gold' ? pal.gold : p.tone === 'best' ? pal.accent : pal.text;
    const bg = view.cellAt(x, y)?.bg ?? pal.base;
    const fg = legibleOn(own, bg, MIN_TEXT_CONTRAST, [pal.text, ART.white, ART.eye]);
    view.text(x, y, p.text, mono ? { attrs: Attr.Bold } : { fg, bg, attrs: Attr.Bold });
  }
}

/** The separator dot, or '|' on ASCII-only terminals. */
function dot(view: Surface): string {
  return view.caps.glyphTier >= 1 ? '·' : '|';
}

// ─── HUD in the hedge ────────────────────────────────────────────────────────────────────────────

/**
 * The HUD, in the hedge's top edge: the level at its left end, the score in the middle, the best at
 * its right end; the score stays longest when room runs out. In attract mode (a bot playing in a
 * preview) there is no best: the bot's score is not a record of the player's. The golden apple's
 * time is a ring around it; where the garden is too small for one, or has no pixels, it is a number
 * in the best's place.
 */
function drawHud(view: Surface, frame: { x: number; y: number; width: number; height: number }, lay: SnakeLayout, state: SnakeGame, pal: SnakePalette, mono: boolean, attract: boolean, half: boolean): void {
  const room = frame.width - 4;
  if (room < 4) return;
  const r = state.rules;
  const style = (fg: number, bold = false): Style => (mono ? (bold ? { attrs: Attr.Bold } : {}) : { fg, bg: pal.base, ...(bold ? { attrs: Attr.Bold } : {}) });
  const put = (text: string, x: number, s: Style): void => void view.text(x, frame.y, text, s);
  const score = ` ${r.score} `;
  const mid = frame.x + Math.floor((frame.width - score.length) / 2);
  const best = Math.max(state.best, state.newBest ? r.score : 0);
  const gold = r.golden !== null && state.phase === 'play' && !(half && lay.cw >= 2) ? ` golden ${Math.ceil(r.golden.ttl / 2)} ` : '';
  const right = gold !== '' ? gold : best > 0 && !attract ? ` Best ${best} ` : '';
  const rx = frame.x + frame.width - 2 - right.length;
  if (right !== '' && rx > mid + score.length) put(right, rx, gold !== '' ? style(pal.hudGold, true) : style(pal.muted));
  // Nothing is scored yet: the logo and the card have the screen.
  if (state.phase === 'ready') return;
  const level = ` Level ${r.level} `;
  if (frame.x + 2 + level.length < mid) put(level, frame.x + 2, style(pal.muted));
  put(score, mid, style(pal.text, true));
}

// ─── Banner and cards ────────────────────────────────────────────────────────────────────────────

function drawBanner(view: Surface, lay: SnakeLayout, text: string, tone: 'level' | 'best', life: number, pal: SnakePalette, mono: boolean): void {
  const b = lay.board;
  const label = ` ${text} `;
  const w = view.measure.width(label);
  if (w > b.width) return;
  const x = b.x + Math.floor((b.width - w) / 2);
  const y = b.y + Math.max(0, Math.floor(b.height / 4));
  const fade = life < 10 ? life / 10 : 1;
  const bg = tone === 'best' ? pal.accent : pal.chipBg;
  const fg = tone === 'best' ? pal.bannerFg : pal.chipFg;
  view.text(x, y, label, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: mix(pal.floorA, bg, fade), attrs: Attr.Bold });
}

type LineKind = 'title' | 'body' | 'good' | 'prompt';

/**
 * A box of lines on the board, centred (or in the lower third with `low`, to keep the snake's start
 * in sight); just the lines when the box does not fit. Returns the box's top row, when there is one.
 */
function drawCard(view: Surface, lay: SnakeLayout, pal: SnakePalette, mono: boolean, lines: readonly { readonly text: string; readonly kind: LineKind }[], low = false): number | undefined {
  const b = lay.board;
  const style = (kind: LineKind): Style => {
    if (mono) return kind === 'title' ? { attrs: Attr.Bold } : kind === 'prompt' ? { attrs: Attr.Inverse } : {};
    const fg = kind === 'title' ? pal.cardTitle : kind === 'good' ? pal.cardGood : pal.cardText;
    return { fg, bg: pal.overlay, ...(kind === 'title' || kind === 'good' ? { attrs: Attr.Bold } : {}) };
  };
  const shown = lines.filter((l) => l.text !== '');
  const inner = Math.max(...shown.map((l) => view.measure.width(l.text)));
  const boxW = inner + 4;
  const boxH = shown.length + 2;
  if (boxW <= b.width && boxH <= b.height) {
    const x = b.x + Math.floor((b.width - boxW) / 2);
    const y = low ? b.y + Math.max(0, Math.min(b.height - boxH, Math.floor(b.height * 0.62))) : b.y + Math.floor((b.height - boxH) / 2);
    view.box({ x, y, width: boxW, height: boxH }, { border: borderFor('rounded', view.caps.glyphTier), style: mono ? {} : { fg: pal.border, bg: pal.overlay }, fill: mono ? {} : { bg: pal.overlay } });
    shown.forEach((l, i) => {
      const w = view.measure.width(l.text);
      view.text(x + 2 + Math.floor((inner - w) / 2), y + 1 + i, l.text, style(l.kind));
    });
    return y;
  }
  // Too small for a box: as many lines as fit, centred, each on its own chip.
  const fit = shown.slice(0, Math.max(1, b.height));
  const y0 = low ? b.y + Math.max(0, b.height - fit.length) : b.y + Math.max(0, Math.floor((b.height - fit.length) / 2));
  fit.forEach((l, i) => {
    const text = view.measure.width(l.text) > b.width ? l.text.slice(0, Math.max(0, b.width)) : l.text;
    const w = view.measure.width(text);
    view.text(b.x + Math.max(0, Math.floor((b.width - w) / 2)), y0 + i, text, style(l.kind), b.width);
  });
  return undefined;
}

/** The start card: how to steer, and how to begin. */
function drawReadyCard(view: Surface, lay: SnakeLayout, pal: SnakePalette, mono: boolean): void {
  const arrows = view.caps.glyphTier >= 1 ? '←↑↓→' : 'Arrows';
  drawCard(view, lay, pal, mono, [
    { text: 'READY?', kind: 'title' },
    { text: `${arrows} steer`, kind: 'body' },
    { text: 'Enter to start', kind: 'prompt' },
  ], true);
}

/** The game-over card: what happened, the score (counting up, in the logo's digits where they fit), and how to go again. */
function drawOverCard(view: Surface, lay: SnakeLayout, state: SnakeGame, pal: SnakePalette, mono: boolean, attract: boolean, half: boolean, still: boolean): void {
  const r = state.rules;
  const k = still || attract ? 1 : Math.min(1, (state.overFrames - CARD_DELAY + 1) / COUNT_STEPS);
  const score = String(Math.round(r.score * (1 - (1 - k) * (1 - k))));
  const big = half && lay.board.width >= 56 && lay.board.height >= 14;
  const scale = big && lay.board.height >= 30 ? 2 : 1;
  const d = dot(view);
  // A preview's bot sets no records: its score alone.
  const best = attract ? '' : state.newBest ? 'NEW BEST!' : `Best ${Math.max(state.best, r.score)}`;
  // The rows the big digits lie on: blank in the card, and as wide as the final score.
  const hole = big ? Math.ceil((FONT_H * scale + 1) / 2) + 1 : 0;
  const bestLine: { text: string; kind: LineKind } = { text: best, kind: state.newBest ? 'good' : 'body' };
  const digits = ' '.repeat(fontWidth(String(r.score), scale) + 6);
  const lines: { text: string; kind: LineKind }[] = [
    { text: state.deathReason === 'full' ? 'GARDEN FULL!' : 'GAME OVER', kind: 'title' },
    { text: state.deathReason !== null ? DEATH_TEXT[state.deathReason] : '', kind: 'body' },
    ...(big ? [...Array.from({ length: hole }, (): { text: string; kind: LineKind } => ({ text: digits, kind: 'body' })), bestLine] : [{ text: best === '' ? `Score ${score}` : `Score ${score} ${d} ${best}`, kind: bestLine.kind }]),
  ];
  if (!attract) lines.push({ text: state.overFrames >= RETRY_DELAY ? 'Enter: play again' : ' ', kind: 'prompt' });
  const top = drawCard(view, lay, pal, mono, lines);
  if (!big || top === undefined) return;
  const x = lay.board.x + Math.floor((lay.board.width - fontWidth(score, scale)) / 2);
  // In 16 colours the text is the terminal's own colour, which pixels cannot be: the title's stands in.
  const ink = resolveRgb(pal.cardText) === undefined ? pal.cardTitle : pal.cardText;
  fontPixels(score, x, (top + 3) * 2 + 1, scale, (px, py) => view.plot(px, py, ink));
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let titleState: SnakeGame | undefined;

/** The staged garden of the title card: a long S-curve snake, an apple ahead and a golden one. */
export function titleScene(): SnakeGame {
  if (titleState !== undefined) return titleState;
  const st = initSnake(0x5a4e, { mode: 'attract' });
  const body: { x: number; y: number }[] = [];
  for (let x = 16; x >= 6; x--) body.push({ x, y: 12 });
  for (let y = 11; y >= 9; y--) body.push({ x: 6, y });
  st.rules = { ...st.rules, snake: body, dir: 'right', apple: { x: 20, y: 12 }, golden: { pos: { x: 23, y: 6 }, ttl: 40, max: 40 }, obstacles: [{ x: 3, y: 15 }, { x: 4, y: 15 }] };
  st.phase = 'play';
  titleState = st;
  return st;
}

/** `GameModule.titleCard`: the staged garden with the logo over it (pixel font where it fits). */
export function drawSnakeTitleCard(view: Surface, ctx: DrawCtx): void {
  renderSnake(titleScene(), view, { ...ctx, mode: 'attract', hud: false });
  if (view.width <= 0 || view.height <= 0) return;
  const pal = snakePalette(ctx.theme);
  const mono = view.caps.colorDepth === 'mono';
  const half = !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half');
  const lay = snakeLayout(view.width, view.height, half);
  if (!drawLogo(view, lay, pal, half)) drawName(view, lay, pal, mono);
}

/** The name in plain text, where there are no pixels (or no room) for the logo. */
function drawName(view: Surface, lay: SnakeLayout, pal: SnakePalette, mono: boolean): void {
  const b = lay.board;
  const label = ' S N A K E ';
  const w = view.measure.width(label);
  if (w > b.width) return;
  view.text(b.x + Math.floor((b.width - w) / 2), b.y + Math.max(0, Math.floor(b.height / 4)), label, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: pal.bannerFg, bg: pal.accent, attrs: Attr.Bold });
}

/** SNAKE in block letters over the upper part of the garden; false where they do not fit. */
function drawLogo(view: Surface, lay: SnakeLayout, pal: SnakePalette, half: boolean): boolean {
  const at = logoAt(lay, half);
  if (at === undefined) return false;
  const { x, y, scale } = at;
  const shade = Math.max(1, Math.floor(scale / 2));
  fontPixels(LOGO, x + shade, y + shade, scale, (px, py) => view.plot(px, py, pal.eye));
  fontPixels(LOGO, x, y, scale, (px, py) => view.plot(px, py, py - y < scale * 2 ? mix(pal.head, ART.white, 0.25) : pal.head));
  return true;
}

const LOGO = 'SNAKE';

/** Where the logo goes, in view pixels; undefined where the garden is too small for it (or has no pixels). */
function logoAt(lay: SnakeLayout, half: boolean): { x: number; y: number; width: number; height: number; scale: number } | undefined {
  const b = lay.board;
  const word = LOGO;
  const scale = half ? [3, 2, 1].find((k) => fontWidth(word, k) + 4 <= b.width && FONT_H * k + 2 <= b.height * 2 * 0.6) : undefined;
  if (scale === undefined) return undefined;
  const width = fontWidth(word, scale);
  const height = FONT_H * scale;
  return { x: b.x + Math.floor((b.width - width) / 2), y: b.y * 2 + Math.max(1, Math.floor(b.height * 0.3) - Math.floor(height / 2)), width, height, scale };
}

/** The default colour, for callers that want "no colour" explicitly (monochrome tests). */
export const NO_COLOR = DEFAULT_COLOR;
