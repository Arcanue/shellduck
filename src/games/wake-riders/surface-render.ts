/**
 * Wake Riders' renderer: draws a WakeState into any view (the 58×18 minimum, 80×24, 120×40, 200×60,
 * a slice beside the sessions sidebar, a picker preview of any size), in colour, 16 colours,
 * monochrome or ASCII.
 *
 * With colour and half blocks the pond fills the view (surface-render-pixels.ts) under a strip with
 * the riders, their rounds and the boost tank; titles are pixel letters. Elsewhere the pond is glyphs
 * in a frame with the HUD in its edges. The words are the same: the countdown with the keys, who took
 * the round and why you are out, the pause, the setup and the match end (menu.ts lays the clickable
 * ones out). Prompts are left out in attract mode, and every card is left out while the host's pause
 * menu is over the frame (`ctx.menuOpen`).
 *
 * Rendering reads the state and never changes it, and a state always draws the same frame: all
 * animation runs on the state's own counters. With reduced motion everything stands where it ends.
 */

import type { DrawCtx, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, borderFor, createRng, pickGlyph, type TieredGlyph } from '../../engine/contracts/index.js';
import { ARENAS } from './arena.js';
import { wakeBot } from './bot.js';
import { GO_KEY, chosenCommand, endCard, setupCard, type Hit } from './menu.js';
import { IN_REL } from './module-input.js';
import {
  CAUSE_BANK,
  CAUSE_REEDS,
  CAUSE_RIDER,
  CAUSE_WAKE,
  COUNT_BEAT,
  FUEL_MAX,
  LEVELS,
  MODE_ATTRACT,
  MODE_LOCAL,
  PHASE_COUNTDOWN,
  PHASE_MATCH_END,
  PHASE_RACE,
  PHASE_ROUND_END,
  PHASE_SETUP,
  ROUND_SKIP_AFTER,
  SIM_HZ,
  arenaOf,
  countdownSteps,
  initWake,
  nextRingIn,
  raceSpeed,
  type WakeState,
} from './module-state.js';
import { stepWake } from './module-step.js';
import { wakePalette, type WakePalette } from './palette.js';
import { FONT_5, FONT_7, easeOut, easeOutBack, fitScale, noise, textWidth, type Pix } from '../../engine/util/pixkit.js';
import { OWN_LINE, OWN_WORDS, drawOwnTalkLabel, drawTalkLabel } from '../../engine/util/talk-bubble.js';
import { PORTRAIT, riderSprite } from './sprites.js';
import { cellToView, edgeX, edgeY, wakeLayout, type WakeLayout } from './surface-layout.js';
import { PIP, drawSprite, paintPond, paintRiderSlot, paintTank } from './surface-render-pixels.js';
import { paintPondGlyphs } from './surface-render-pond.js';

/** What `render` needs from its context. */
export type WakeRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'quitKey' | 'menuOpen' | 'player' | 'seats' | 'talk' | 'me'>;

const MARKER: TieredGlyph = { g0: '*', g1: '■' };
const PIP_ON: TieredGlyph = { g0: '*', g1: '●' };
const PIP_OFF: TieredGlyph = { g0: '.', g1: '○' };
const BAR_ON: TieredGlyph = { g0: '#', g1: '█' };
const BAR_OFF: TieredGlyph = { g0: '.', g1: '░' };

/** Steps "GO!" stays up after the countdown. */
const GO_STEPS = 36;
/** Cells of the boost meter. */
const TANK_CELLS = 8;

/** What each rider is called in this view: the local seat is "You", unnamed bots are numbered. */
export function riderNames(s: WakeState, ctx: Pick<WakeRenderCtx, 'mode' | 'player' | 'seats'>): string[] {
  const names: string[] = [];
  let bots = 0;
  for (let i = 0; i < s.riders; i++) {
    const seat = i < s.seats ? ctx.seats?.[i] : undefined;
    if (ctx.mode !== 'attract' && i === ctx.player && i < s.seats && s.r[i]!.human) names.push('You');
    else if (seat !== undefined && s.r[i]!.human && seat.name !== '') names.push(seat.name);
    else names.push(`Bot ${++bots}`);
  }
  return names;
}

/** The rider this view belongs to (its boost tank, its "you are out"), or -1 in previews. */
function localRider(s: WakeState, ctx: Pick<WakeRenderCtx, 'mode' | 'player'>): number {
  return ctx.mode !== 'attract' && s.mode !== MODE_ATTRACT && ctx.player >= 0 && ctx.player < s.seats ? ctx.player : -1;
}

/** One frame's worth of what every part below needs. */
interface Frame {
  readonly view: Surface;
  readonly lay: WakeLayout;
  readonly s: WakeState;
  readonly pal: WakePalette;
  /** The colours without the dimming of the setup screen: the HUD's pictures and the cards' own. */
  readonly lit: WakePalette;
  readonly mono: boolean;
  /** Pixels (true) or glyphs. */
  readonly half: boolean;
  readonly still: boolean;
  readonly names: readonly string[];
  /** The local rider, or -1. */
  readonly me: number;
  /** What the two who play say, and the theme for it. */
  readonly ctx: Pick<WakeRenderCtx, 'theme' | 'talk' | 'me'>;
}

/** `GameModule.render`. */
export function renderWake(state: WakeState, view: Surface, ctx: WakeRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const half = !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half');
  const attract = ctx.mode === 'attract' || state.mode === MODE_ATTRACT;
  const setup = state.phase === PHASE_SETUP;
  // The setup card shows the pond it is about to start on.
  const arena = setup ? (ARENAS[state.pond] ?? ARENAS[0]!) : arenaOf(state);
  const lay = wakeLayout(cols, rows, half, arena.bounds, !attract && !setup);
  // The host's pause menu covers the middle: nothing of the game's own cards may peek out around it.
  const words = !attract && ctx.menuOpen !== true;
  const basic = half && view.caps.colorDepth === '16';
  const pal = wakePalette(ctx.theme, words && setup ? 1 : 0, basic);
  const f: Frame = { view, lay, s: state, pal, lit: wakePalette(ctx.theme, 0, basic), mono, half, still: ctx.reducedMotion === true, names: riderNames(state, ctx), me: localRider(state, ctx), ctx };

  if (half) {
    const pix = paintPond(cols, rows, lay, state, arena, pal, f.still);
    if (lay.hudRows > 1) paintHud(f, pix);
    if (words) paintTitles(f, pix);
    pix.put(view);
    if (lay.hudRows > 1) writeHud(f);
    else if (lay.hudRows === 1) writeHudRow(f);
  } else {
    view.fill({ x: 0, y: 0, width: cols, height: rows }, mono ? {} : { bg: pal.base }, ' ');
    if (lay.frame !== undefined) view.box(lay.frame, { border: borderFor('rounded', view.caps.glyphTier), style: mono ? {} : { fg: pal.frame, bg: pal.base } });
    paintPondGlyphs(view, lay, state, arena, pal, mono, f.me);
    if (lay.frame !== undefined) writeFrameHud(f, attract);
  }
  if (!words) return;
  if (state.paused) writePause(f);
  else if (setup) writeSetup(f);
  else if (state.phase === PHASE_MATCH_END) writeEnd(f);
  else if (state.phase === PHASE_COUNTDOWN) writeCountdown(f);
  else if (state.phase === PHASE_ROUND_END) writeRoundEnd(f);
  else if (state.phase === PHASE_RACE) writeRaceBanner(f);
}

// ─── HUD ─────────────────────────────────────────────────────────────────────────────────────────

/** The reeds' clock when it matters: '' while they are far off or the pond is full of them. */
function reedsText(s: WakeState): string {
  if (s.phase !== PHASE_RACE || s.rings >= arenaOf(s).maxRings) return '';
  const left = nextRingIn(s);
  return left >= 0 && left <= 10 * SIM_HZ ? `Reeds ${Math.ceil(left / SIM_HZ)}s` : '';
}

/** Pixels the big HUD's tank is wide. */
const tankWidth = (cols: number): number => (cols >= 140 ? 26 : 18);

/** Where the big HUD's riders go: pips when they fit, else the rounds won as a number. */
function slots(f: Frame): { readonly x: readonly number[]; readonly end: number; readonly pips: boolean; readonly names: boolean } {
  const room = f.view.width - tankWidth(f.view.width) - 14;
  const wide = f.names.map((n) => 11 + Math.max(n.length, f.s.target * PIP) + 3);
  const tight = f.names.map(() => 11 + f.s.target * PIP + 1);
  const least = f.names.map(() => 15);
  const sum = (w: readonly number[]): number => w.reduce((a, b) => a + b, 2);
  const w = sum(wide) <= room ? wide : sum(tight) <= room ? tight : least;
  let at = 2;
  return { x: w.map((v) => (at += v) - v), end: at, pips: w !== least, names: w === wide };
}

function outNow(s: WakeState, i: number): boolean {
  return !s.r[i]!.alive && (s.phase === PHASE_RACE || s.phase === PHASE_ROUND_END);
}

function paintHud(f: Frame, pix: Pix): void {
  const { s, lit: pal } = f;
  const at = slots(f);
  for (let i = 0; i < s.riders; i++) {
    const popping = !f.still && s.phase === PHASE_ROUND_END && s.roundWinner === i ? s.t / 14 : 1;
    paintRiderSlot(pix, at.x[i]!, i, s.r[i]!.points, at.pips ? s.target : 0, outNow(s, i), pal, popping);
  }
  const tank = tankWidth(pix.width);
  if (f.me >= 0) paintTank(pix, pix.width - 2 - tank, tank, s.r[f.me]!.fuel, s.r[f.me]!.spent, pal);
}

function writeHud(f: Frame): void {
  const { view, s, pal } = f;
  const at = slots(f);
  const ink = (fg: number, bold = false): Style => ({ fg, bg: pal.overlay, ...(bold ? { attrs: Attr.Bold } : {}) });
  for (let i = 0; i < s.riders; i++) {
    const fg = outNow(s, i) ? pal.cardMuted : pal.cardText;
    const name = at.names ? f.names[i]! : at.pips ? f.names[i]!.slice(0, s.target * PIP) : '';
    view.text(at.x[i]! + 11, 0, name, ink(fg, i === f.me));
    if (!at.pips) view.text(at.x[i]! + 11, 1, String(s.r[i]!.points), ink(fg, true));
  }
  const right = view.width - 2 - tankWidth(view.width);
  if (f.me >= 0) view.text(right, 0, 'Boost', ink(s.r[f.me]!.spent ? pal.cardMuted : pal.cardText));
  const reeds = reedsText(s);
  if (reeds !== '') view.text(right - reeds.length - 3, 1, reeds, ink(pal.cardWarn, true));
  // Two rows for the two where there is room beside the clock of the reeds, else one for both.
  const to = right - REEDS_W - 4;
  if (to - at.end < OWN_LINE) writeTalk(f, at.end, 0, right - 1);
  else if (!s.paused) {
    writeRival(f, { x: at.end, y: 0, width: right - 1 - at.end, height: 1 });
    drawOwnTalkLabel(view, { x: at.end, y: 1, width: to - at.end, height: 1 }, f.ctx, { centre: 0 });
  }
}

/** Columns of the longest `reedsText`. */
const REEDS_W = 9;

/** What the opponent says, with their name before it. False where it does not fit or there is nothing. */
function writeRival(f: Frame, place: Rect): boolean {
  const { theme, talk } = f.ctx;
  if (talk === undefined || talk.text === '') return false;
  const name = f.names[talk.seat] ?? talk.name;
  if (f.view.measure.width(`${name}: ${talk.text}`) + 3 > place.width) return false;
  drawTalkLabel(f.view, place, { theme, talk: { ...talk, name } }, { centre: 0 });
  return true;
}

/**
 * One place in the strip for both: what was said last, else the key of the quick chat. (Between the
 * last rider and the tank: the water belongs to the race.)
 */
function writeTalk(f: Frame, x: number, y: number, to: number): void {
  const { talk, me } = f.ctx;
  const place = { x, y, width: to - x, height: 1 };
  if (me === undefined || f.s.paused || place.width < OWN_WORDS + 1) return;
  if (talk !== undefined && (me.text === '' || talk.ageMs < me.ageMs) && writeRival(f, place)) me.placed?.(place);
  // (Where the name does not fit before the words, the plate is still the player's: only they have a key.)
  else drawOwnTalkLabel(f.view, place, f.ctx, place.width < OWN_LINE ? { toward: 'left' } : { centre: 0 });
}

/** The HUD of a small view, in one row of words. */
function writeHudRow(f: Frame): void {
  const { view, s, pal } = f;
  const tier = view.caps.glyphTier;
  const cols = view.width;
  view.fill({ x: 0, y: 0, width: cols, height: 1 }, { bg: pal.overlay }, ' ');
  const ink = (fg: number, bold = false): Style => ({ fg, bg: pal.overlay, ...(bold ? { attrs: Attr.Bold } : {}) });
  const reeds = reedsText(s);
  const tankW = f.me >= 0 ? 6 + TANK_CELLS + 1 : 0;
  const names = f.names.reduce((w, n) => w + n.length + 6, 1) + tankW + 11 <= cols;
  let x = 1;
  for (let i = 0; i < s.riders; i++) {
    const fg = outNow(s, i) ? pal.cardMuted : pal.cardText;
    x += view.text(x, 0, pickGlyph(MARKER, tier), ink(pal.cardMarker[i]!, true)) + 1;
    if (names) x += view.text(x, 0, f.names[i]!, ink(fg, i === f.me)) + 1;
    x += view.text(x, 0, String(s.r[i]!.points), ink(fg, true)) + 2;
  }
  let right = cols - 1;
  if (f.me >= 0) {
    const r = s.r[f.me]!;
    right -= TANK_CELLS;
    const lit = Math.ceil((r.fuel * TANK_CELLS) / FUEL_MAX);
    for (let n = 0; n < TANK_CELLS; n++) view.text(right + n, 0, pickGlyph(n < lit ? BAR_ON : BAR_OFF, tier), ink(n < lit && !r.spent ? pal.cardTitle : pal.cardMuted));
    right -= 6;
    view.text(right, 0, 'Boost', ink(r.spent ? pal.cardMuted : pal.cardText));
  }
  const goal = `to ${s.target}`;
  // What the two say stands after the goal, or in its place where there is no room for both. (Their
  // place is the same while the reeds have a clock: the key of the chat does not move.)
  const starts = [x + goal.length + 2, x];
  const talkAt = f.ctx.me === undefined ? undefined : starts.find((from) => right - 1 - from >= OWN_LINE) ?? starts.find((from) => right - 1 - from > OWN_WORDS);
  if (reeds !== '' && right - reeds.length - 2 >= x) {
    view.text(right - reeds.length - 2, 0, reeds, ink(pal.cardWarn, true));
    if (talkAt !== undefined) writeTalk(f, talkAt, 0, right - reeds.length - 3);
    return;
  }
  if (talkAt !== undefined) writeTalk(f, talkAt, 0, right - 1);
  if (talkAt !== x && right - goal.length - 2 >= x) view.text(x, 0, goal, ink(pal.cardMuted));
}

/** The HUD in the frame of a glyph pond: riders and the goal above, the tank and the reeds below. */
function writeFrameHud(f: Frame, attract: boolean): void {
  const { view, s, pal, mono, me } = f;
  const frame = f.lay.frame!;
  const tier = view.caps.glyphTier;
  const inner = frame.width - 4;
  const text = (fg: number, bold = false): Style => (mono ? (bold ? { attrs: Attr.Bold } : {}) : { fg, bg: pal.base, ...(bold ? { attrs: Attr.Bold } : {}) });
  if (s.phase === PHASE_SETUP) return;
  const withNames = f.names.reduce((w, n) => w + n.length + 7, 0) <= inner;
  let x = frame.x + 2;
  for (let i = 0; i < s.riders; i++) {
    const out = outNow(s, i);
    view.text(x, frame.y, ' ', text(pal.text));
    view.text(x + 1, frame.y, String(i + 1), mono ? { attrs: Attr.Bold } : { fg: pal.markerText[i]!, bg: pal.base, attrs: Attr.Bold });
    x += 2;
    if (withNames) x += view.text(x, frame.y, ` ${f.names[i]!}`, text(out ? pal.muted : pal.text, i === me));
    x += view.text(x, frame.y, ` ${s.r[i]!.points} `, text(out ? pal.muted : pal.text, true)) + (withNames ? 1 : 0);
  }
  if (attract) return;
  const goal = [` first to ${s.target} `, ` to ${s.target} `].find((g) => x + g.length <= frame.x + frame.width - 2);
  if (goal !== undefined) view.text(frame.x + frame.width - 2 - goal.length, frame.y, goal, text(pal.muted));

  const by = frame.y + frame.height - 1;
  if (me >= 0) {
    const r = s.r[me]!;
    const left = frame.x + 2;
    const lit = Math.ceil((r.fuel * TANK_CELLS) / FUEL_MAX);
    view.text(left, by, ' Boost ', text(r.spent ? pal.muted : pal.text));
    for (let n = 0; n < TANK_CELLS; n++) {
      const on = n < lit;
      view.text(left + 7 + n, by, pickGlyph(on ? BAR_ON : BAR_OFF, tier), mono ? (on ? { attrs: Attr.Bold } : {}) : { fg: on ? (r.spent ? pal.muted : pal.accent) : pal.muted, bg: pal.base });
    }
    view.text(left + 7 + TANK_CELLS, by, ' ', text(pal.text));
  }
  const reeds = reedsText(s);
  if (reeds !== '') view.text(frame.x + frame.width - 4 - reeds.length, by, ` ${reeds} `, text(pal.warn, true));
  if (me >= 0) writeTalk(f, frame.x + 2 + 7 + TANK_CELLS + 2, by, frame.x + frame.width - (reeds !== '' ? 5 + reeds.length : 2));
}

// ─── Words over the picture ──────────────────────────────────────────────────────────────────────

type LineKind = 'title' | 'body' | 'good' | 'dim';
/** A key and what it does; `go` marks the one that carries on. */
type KeyWord = readonly [key: string, does: string, go?: boolean];

interface Line {
  readonly kind: LineKind;
  readonly text?: string;
  readonly keys?: readonly KeyWord[];
}

function lineStyle(pal: WakePalette, mono: boolean, kind: LineKind): Style {
  if (mono) return kind === 'title' || kind === 'good' ? { attrs: Attr.Bold } : {};
  const fg = kind === 'title' ? pal.cardTitle : kind === 'good' ? pal.cardGood : kind === 'dim' ? pal.cardMuted : pal.cardText;
  return { fg, bg: pal.overlay, ...(kind === 'title' || kind === 'good' ? { attrs: Attr.Bold } : {}) };
}

function keyStyle(f: Frame, go: boolean): Style {
  if (f.mono) return { attrs: go ? Attr.Bold | Attr.Inverse : Attr.Inverse };
  return go ? { fg: f.pal.goFg, bg: f.pal.goBg, attrs: Attr.Bold } : { fg: f.pal.chipFg, bg: f.pal.chipBg };
}

const lineWidth = (l: Line): number => (l.keys !== undefined ? l.keys.reduce((w, [key, does]) => w + key.length + does.length + 5, -2) : (l.text?.length ?? 0));

function writeLine(f: Frame, l: Line, x: number, y: number): void {
  if (l.keys === undefined) {
    f.view.text(x, y, l.text ?? '', lineStyle(f.pal, f.mono, l.kind));
    return;
  }
  for (const [key, does, go] of l.keys) {
    f.view.text(x, y, ` ${key} `, keyStyle(f, go === true));
    f.view.text(x + key.length + 3, y, does, lineStyle(f.pal, f.mono, l.kind));
    x += key.length + does.length + 5;
  }
}

/** The panel behind words: a flat patch on the picture, a framed box among glyphs. */
function panel(f: Frame, x: number, y: number, width: number, height: number): void {
  if (f.half) f.view.fill({ x, y, width, height }, { bg: f.pal.overlay }, ' ');
  else f.view.box({ x, y, width, height }, { border: borderFor('rounded', f.view.caps.glyphTier), style: f.mono ? {} : { fg: f.pal.border, bg: f.pal.overlay }, fill: f.mono ? {} : { bg: f.pal.overlay } });
}

/**
 * Centred lines on a panel over the pond, with its middle at row `at` of the view (kept inside it).
 * `open` 0..1 unrolls the panel. Without room for the panel, as many lines as fit, each on its own strip.
 */
function writeLines(f: Frame, lines: readonly Line[], at: number, open = 1): void {
  const { view, lay } = f;
  const top = f.half ? lay.hudRows : lay.board.y;
  const bottom = f.half ? view.height : lay.board.y + lay.board.height;
  const left = f.half ? 0 : lay.board.x;
  const width = f.half ? view.width : lay.board.width;
  const shown = lines.filter((l) => (l.text ?? '') !== '' || l.keys !== undefined);
  if (shown.length === 0 || width <= 0 || bottom <= top) return;
  const inner = Math.max(...shown.map(lineWidth));
  const boxW = inner + 4;
  const boxH = shown.length + 2;
  if (boxW <= width && boxH <= bottom - top) {
    const y = Math.max(top, Math.min(bottom - boxH, Math.round(at - boxH / 2)));
    const x = left + ((width - boxW) >> 1);
    if (open < 1 && f.half) {
      const w = Math.max(2, Math.round(boxW * open));
      panel(f, x + ((boxW - w) >> 1), y, w, boxH);
      return;
    }
    panel(f, x, y, boxW, boxH);
    shown.forEach((l, i) => writeLine(f, l, x + 2 + ((inner - lineWidth(l)) >> 1), y + 1 + i));
    return;
  }
  const fit = shown.filter((l) => l.keys === undefined).slice(0, Math.max(1, bottom - top));
  const y0 = Math.max(top, Math.min(bottom - fit.length, Math.round(at - fit.length / 2)));
  fit.forEach((l, i) => {
    const text = (l.text ?? '').slice(0, width);
    view.text(left + ((width - text.length) >> 1), y0 + i, text, lineStyle(f.pal, f.mono, l.kind), width);
  });
}

/** The keys that ride, as this player's control scheme has them. */
function ridingKeys(f: Frame): readonly KeyWord[] {
  const cruise = f.me >= 0 && (f.s.r[f.me]!.prev & IN_REL) !== 0;
  const g1 = f.view.caps.glyphTier >= 1;
  return cruise
    ? [[g1 ? '← →' : '< >', 'turn'], [g1 ? '↑ ↓' : '^ v', 'speed'], [GO_KEY, 'boost']]
    : [[g1 ? '← ↑ ↓ →' : '< ^ v >', 'steer'], [GO_KEY, 'boost']];
}

// ─── Pixel letters ───────────────────────────────────────────────────────────────────────────────

const TITLE = 'WAKE RIDERS';

/** The middle row of the pond, which is where the countdown and the pause stand. */
function middleRow(f: Frame): number {
  return f.half ? (f.lay.py + Math.round((f.lay.visH * f.lay.scale) / 2)) / 2 : f.lay.board.y + f.lay.board.height / 2;
}

/** Letters centred on column `cx`, their top at pixel row `y`. */
function big(f: Frame, pix: Pix, text: string, cx: number, y: number, room: number, most: number, dy?: (i: number) => number): void {
  const font = fitScale(text, room, 1, FONT_7) > 0 && most > 0 ? FONT_7 : FONT_5;
  pix.letters(text, cx, y, { font, scale: Math.max(1, fitScale(text, room, Math.max(1, most), font)), color: f.pal.goBg, low: f.pal.goLow, shadow: f.pal.eye, align: 'center', ...(dy !== undefined ? { dy } : {}) });
}

/** Everything of the cards that is pixels: titles, the count, the winner. */
function paintTitles(f: Frame, pix: Pix): void {
  const { s, view, pal } = f;
  const cx = view.width >> 1;
  if (s.paused) {
    big(f, pix, 'PAUSED', cx, Math.round(middleRow(f) * 2) - (view.height >= 30 ? 24 : 14), view.width - 4, view.height >= 30 ? 2 : 1);
    return;
  }
  if (s.phase === PHASE_SETUP) {
    const card = setupCard(view.width, view.height);
    const tall = card.titleRows >= 8;
    // A duck draws the line under the title as it rides by.
    const ride = f.still ? 1 : easeOut(s.t / 40);
    paintTitle(f, pix, card.titleY * 2 + (tall ? 0 : 1), tall ? 2 : 0, ride);
    return;
  }
  if (s.phase === PHASE_MATCH_END) {
    const card = endCard(view.width, view.height);
    const tall = card.titleRows >= 8;
    const mine = s.matchWinner >= 0 && s.matchWinner === f.me;
    // A dark band across the pond, so the name stands clear of the wakes.
    const top = card.titleY * 2 - 3;
    pix.rect(0, top, view.width, card.y * 2 - top, pal.night);
    const text = mine ? 'YOU WIN!' : `${f.names[s.matchWinner] ?? 'NOBODY'} WINS`;
    big(f, pix, text, cx, card.titleY * 2 + 1, view.width - 4, tall ? 2 : view.height >= 23 ? 1 : 0, (i) => (f.still ? 0 : (1 - easeOutBack((s.t - i * 2) / 16)) * -10));
    if (card.pictureRows > 0 && s.matchWinner >= 0) paintWinner(f, pix, cx, (card.titleY + card.titleRows) * 2, mine);
    return;
  }
  const beat = s.phase === PHASE_COUNTDOWN ? s.t % COUNT_BEAT : s.phase === PHASE_RACE ? s.roundStep : -1;
  if (beat < 0 || (s.phase === PHASE_RACE && beat >= GO_STEPS)) return;
  const text = s.phase === PHASE_RACE ? 'GO!' : String(Math.max(1, Math.ceil((countdownSteps(s) - s.t) / COUNT_BEAT)));
  const scale = f.lay.scale >= 2.3 ? 3 : f.lay.scale >= 1.8 ? 2 : 1;
  const drop = f.still ? 0 : (1 - easeOutBack(beat / 10)) * -8;
  pix.letters(text, cx, Math.round(middleRow(f) * 2 - 3.5 * scale + drop), { scale, color: s.phase === PHASE_RACE ? pal.foam : pal.duck, low: s.phase === PHASE_RACE ? pal.shore : pal.duckLo, shadow: pal.eye, align: 'center' });
  if (s.phase === PHASE_COUNTDOWN && f.me >= 0) paintYou(f, pix);
}

/** The name of the game on its wake: `ride` 0..1 is how far the duck under it has come. */
function paintTitle(f: Frame, pix: Pix, y: number, scale: number, ride: number): void {
  const { lit: pal } = f;
  const cx = pix.width >> 1;
  const font = scale > 0 && fitScale(TITLE, pix.width - 4, scale, FONT_7) > 0 ? FONT_7 : FONT_5;
  const k = Math.max(1, fitScale(TITLE, pix.width - 4, Math.max(1, scale), font));
  const w = textWidth(TITLE, font, k);
  pix.letters(TITLE, cx, y, { font, scale: k, color: pal.goBg, low: pal.goLow, shadow: pal.eye, align: 'center' });
  if (scale < 2 || y + 25 > pix.height) return;
  const x0 = cx - (w >> 1);
  const end = Math.round(x0 + w * ride);
  const line = y + font.height * k + 6;
  pix.rect(x0, line - 1, end - x0, 1, pal.wakeFoam[0]![0]!);
  pix.rect(x0, line, end - x0, 1, pal.wake[0]![0]!);
  pix.rect(x0, line + 1, end - x0, 1, pal.wakeFoam[0]![0]!);
  drawSprite(pix, PORTRAIT, end - 4, line + 2 - PORTRAIT.height, 1, pal, 0);
}

function paintWinner(f: Frame, pix: Pix, cx: number, y: number, mine: boolean): void {
  const { s, lit: pal } = f;
  const w = s.matchWinner;
  const times = 3;
  const come = f.still ? 1 : easeOut(s.t / 30);
  const x = Math.round(cx - (PORTRAIT.width * times) / 2 - (1 - come) * (cx + 20));
  const foot = y + PORTRAIT.height * times;
  for (let row = 0; row < 4; row++) pix.rect(0, foot - 4 + row, x + 6, 1, (row === 0 || row === 3 ? pal.wakeFoam : pal.wake)[w]![0]!);
  drawSprite(pix, PORTRAIT, x, y, times, pal, w);
  if (!mine || f.still) return;
  // Feathers in the air for a moment.
  const t = s.t / 90;
  if (t >= 1) return;
  for (let n = 0; n < 40; n++) {
    const fall = noise(n, 1) * 0.5 + t * (0.8 + noise(n, 2));
    pix.rect(noise(n, 3) * pix.width + Math.sin(t * 9 + n) * 2, fall * pix.height - 6, 2, 1, [pal.duck, pal.foam, pal.hullHi[w]!][n % 3]!);
  }
}

/** An arrow over the player's own rider before it starts moving. */
function paintYou(f: Frame, pix: Pix): void {
  const r = f.s.r[f.me]!;
  const w = Math.max(1, Math.round(f.lay.scale));
  const { sprite, times } = riderSprite(r.dir, f.lay.scale);
  const x = edgeX(f.lay, r.x) + (w >> 1);
  const y = edgeY(f.lay, r.y) + w - sprite.height * times - 3 - (f.still ? 0 : (f.s.t >> 3) & 1);
  for (let n = 0; n < 3; n++) pix.rect(x - n, y - n, 2 * n + 1, 1, f.pal.duck);
}

// ─── The screens' words ──────────────────────────────────────────────────────────────────────────

/** A button: its word, and in a chip the key that presses it (or, unselected, the key that goes to it). */
function writeButton(f: Frame, hit: Hit, key: string, selected: boolean): void {
  const { view, pal, mono } = f;
  const base: Style = mono ? (selected ? { attrs: Attr.Bold | Attr.Inverse } : {}) : selected ? { fg: pal.goFg, bg: pal.goBg, attrs: Attr.Bold } : { fg: pal.onTrack, bg: pal.track };
  view.fill({ x: hit.x, y: hit.y, width: hit.width, height: hit.height }, base, ' ');
  const y = hit.y + (hit.height >> 1);
  const x = hit.x + Math.max(0, (hit.width - key.length - hit.text.length - 3) >> 1);
  view.text(x, y, ` ${key} `, mono ? { attrs: Attr.Inverse } : { fg: pal.chipFg, bg: pal.chipBg });
  view.text(x + key.length + 3, y, hit.text, base);
}

function writeSetup(f: Frame): void {
  const { view, s, pal, mono } = f;
  const g1 = view.caps.glyphTier >= 1;
  const card = setupCard(view.width, view.height);
  panel(f, card.x, card.y, card.width, card.height);
  if (!f.half) {
    const title = 'W A K E   R I D E R S';
    view.text(card.x + ((card.width - title.length) >> 1), Math.max(0, card.y - 2), ` ${title} `, lineStyle(pal, mono, 'title'));
  }
  const arrow = keyStyle(f, false);
  for (const row of card.rows) {
    const focused = s.cursor === row.row;
    view.text(row.x + 1, row.y, row.label, focused ? lineStyle(pal, mono, 'title') : lineStyle(pal, mono, mono ? 'body' : 'dim'));
    const chosen = chosenCommand(s, row.row);
    for (const chip of row.chips) writeChip(f, chip, chip.command === chosen);
    if (!focused) continue;
    // The keys that change this row stand at its ends.
    const last = row.chips[row.chips.length - 1]!;
    view.text(row.arrows[0], row.y, g1 ? '←' : '<', arrow);
    view.text(row.arrows[1], last.y, g1 ? '→' : '>', arrow);
  }
  // It starts from every row.
  writeButton(f, card.start, GO_KEY, true);
  // The keys that go from row to row stand beside the button.
  view.text(card.start.x + card.start.width + 2, card.start.y + (card.start.height >> 1), g1 ? ' ↑ ↓ ' : ' ^ v ', arrow);
}

function writeChip(f: Frame, hit: Hit, on: boolean): void {
  const { pal, mono } = f;
  const style: Style = mono ? (on ? { attrs: Attr.Bold | Attr.Inverse } : {}) : on ? { fg: pal.goFg, bg: pal.goBg, attrs: Attr.Bold } : { fg: pal.onTrack, bg: pal.track };
  f.view.text(hit.x, hit.y, ` ${hit.text} `, style);
}

function writeEnd(f: Frame): void {
  const { view, s, pal, mono, names, me } = f;
  const tier = view.caps.glyphTier;
  const card = endCard(view.width, view.height);
  const w = s.matchWinner;
  panel(f, card.x, card.y, card.width, card.height);
  if (!f.half) {
    const title = w >= 0 && w === me ? ' YOU WIN! ' : ` ${(names[w] ?? 'Nobody').toUpperCase()} WINS `;
    view.text((view.width - title.length) >> 1, Math.max(0, card.y - 2), title, lineStyle(pal, mono, w === me ? 'good' : 'title'));
  }
  const nameW = Math.max(...names.map((n) => n.length));
  const rowW = 2 + nameW + 2 + s.target * 2 - 1;
  const rx = card.x + Math.max(2, (card.width - rowW) >> 1);
  for (let i = 0; i < s.riders; i++) {
    const y = card.scoresY + i;
    view.text(rx, y, f.half ? pickGlyph(MARKER, tier) : String(i + 1), mono ? { attrs: Attr.Bold } : { fg: (f.half ? pal.cardMarker : pal.cardMarkerText)[i]!, bg: pal.overlay, attrs: Attr.Bold });
    view.text(rx + 2, y, names[i]!.padEnd(nameW, ' '), lineStyle(pal, mono, i === w ? 'good' : 'body'));
    for (let n = 0; n < s.target; n++) {
      const on = n < s.r[i]!.points;
      view.text(rx + 2 + nameW + 2 + n * 2, y, pickGlyph(on ? PIP_ON : PIP_OFF, tier), mono ? (on ? { attrs: Attr.Bold } : {}) : { fg: on ? pal.cardTitle : pal.cardMuted, bg: pal.overlay });
    }
  }
  const canSetup = s.mode === MODE_LOCAL;
  const first = s.cursor === 0 || !canSetup;
  const g1 = tier >= 1;
  writeButton(f, card.again, first ? GO_KEY : g1 ? '←' : '<', first);
  if (canSetup) writeButton(f, card.setup, first ? (g1 ? '→' : '>') : GO_KEY, !first);
}

function writePause(f: Frame): void {
  const lines: Line[] = [{ kind: 'body', keys: [['P', 'Go on', true]] }, { kind: 'body', keys: ridingKeys(f) }];
  writeLines(f, f.half ? lines : [{ kind: 'title', text: 'PAUSED' }, ...lines], middleRow(f) + (f.half ? 2 : 0));
}

function writeCountdown(f: Frame): void {
  const { view, s, me } = f;
  const mid = middleRow(f);
  const where: Line = { kind: 'title', text: `Round ${s.round}: ${arenaOf(s).name}` };
  // The keys are told once, before the first round.
  const keys: readonly Line[] = s.round === 1 && me >= 0 ? [{ kind: 'body', keys: ridingKeys(f) }] : [];
  if (f.half) {
    const off = f.lay.scale >= 2.3 ? 8 : f.lay.scale >= 1.8 ? 6 : 4.5;
    writeLines(f, [where], mid - off);
    if (keys.length > 0) writeLines(f, keys, mid + off);
  } else writeLines(f, [where, { kind: 'title', text: String(Math.max(1, Math.ceil((countdownSteps(s) - s.t) / COUNT_BEAT))) }, ...keys], mid);
  // Point the player at their own duck before it starts moving.
  if (me < 0) return;
  const r = s.r[me]!;
  const at = cellToView(f.lay, r.x, r.y);
  if (at === undefined) return;
  const label = ' YOU ';
  const up = f.half ? Math.ceil((riderSprite(r.dir, f.lay.scale).sprite.height + 5) / 2) : 1;
  const top = f.half ? f.lay.hudRows : f.lay.board.y;
  const y = at.y - up >= top ? at.y - up : at.y + (f.half ? 2 : 1);
  view.text(Math.max(0, Math.min(view.width - label.length, at.x - 2)), y, label, f.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: f.pal.goFg, bg: f.pal.goBg, attrs: Attr.Bold });
}

function causeText(s: WakeState, i: number, names: readonly string[], you: boolean): string {
  const r = s.r[i]!;
  const who = you ? 'You' : names[i]!;
  const other = r.killer >= 0 && r.killer !== i ? (names[r.killer] ?? 'a rival') : '';
  const possessive = (n: string): string => (n === 'You' ? 'your' : `${n}'s`);
  if (r.cause === CAUSE_BANK) return `${who} hit the bank`;
  if (r.cause === CAUSE_REEDS) return `${who} ran into the reeds`;
  if (r.cause === CAUSE_RIDER) return other !== '' ? `${who} and ${other} collided` : `${who} collided`;
  if (r.cause === CAUSE_WAKE) return r.killer === i || other === '' ? `${who} hit ${you ? 'your' : 'their'} own wake` : `${who} hit ${possessive(other)} wake`;
  return '';
}

function writeRoundEnd(f: Frame): void {
  const { s, names, me, lay } = f;
  const w = s.roundWinner;
  const head: Line = w < 0 ? { text: 'Nobody is left afloat: no point', kind: 'title' } : w === me ? { text: `You take round ${s.round}!`, kind: 'good' } : { text: `${names[w]!} takes round ${s.round}`, kind: 'title' };
  const why = me >= 0 && !s.r[me]!.alive ? causeText(s, me, names, true) : '';
  const lines: Line[] = [head, { text: why, kind: 'body' }];
  if (s.matchWinner < 0) lines.push(s.t >= ROUND_SKIP_AFTER ? { kind: 'body', keys: [[GO_KEY, 'Next round', true]] } : { kind: 'dim', text: ' ' });
  writeLines(f, lines, lay.hudRows + (f.view.height - lay.hudRows) * 0.22, f.still ? 1 : easeOut(s.t / 7));
}

/** During the race: "GO!" at the start, and once the player is out, why and that the rest is fast. */
function writeRaceBanner(f: Frame): void {
  const { s, names, me, view, lay, mono, pal } = f;
  if (s.roundStep < GO_STEPS) {
    if (!f.half) writeLines(f, [{ text: 'GO!', kind: 'good' }], lay.board.y + 3);
    return;
  }
  if (me < 0 || s.r[me]!.alive) return;
  const speed = raceSpeed(s) > 1 ? `  ${view.caps.glyphTier >= 1 ? '»' : '>>'} ${raceSpeed(s)}x` : '';
  const label = ` ${causeText(s, me, names, true)}${speed} `.slice(0, view.width);
  view.text((view.width - label.length) >> 1, f.half ? view.height - 1 : lay.board.y, label, mono ? { attrs: Attr.Inverse } : lineStyle(pal, mono, 'body'));
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let posed: WakeState | undefined;

/** A moment from a four-duck race in the puddle, simulated once: the picture behind the title. */
function posedState(): WakeState {
  if (posed !== undefined) return posed;
  const seats = [0, 1, 2, 3].map((i) => ({ kind: 'bot' as const, name: `Bot ${i + 1}`, level: LEVELS[2]! }));
  const s = initWake(0x5eed, { mode: 'attract', seats, options: { pond: 'puddle', riders: 4 } });
  const rngs = seats.map((_, i) => createRng(0x5eed + i));
  for (let n = 0; n < 130; n++) stepWake(s, seats.map((seat, i) => ({ player: i, input: wakeBot(s, i, seat.level, rngs[i]!) })));
  s.evN = 0;
  posed = s;
  return s;
}

/** `GameModule.titleCard`: the title over a frozen race. */
export function drawWakeTitleCard(view: Surface, ctx: DrawCtx): void {
  const s = posedState();
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const half = !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half');
  const room = fitScale(TITLE, cols - 4, 2, FONT_7) > 0 || fitScale(TITLE, cols - 4, 1, FONT_5) > 0;
  const arena = arenaOf(s);
  const lay = wakeLayout(cols, rows, half, arena.bounds, false);
  if (half && room && rows >= 9) {
    const basic = view.caps.colorDepth === '16';
    const pal = wakePalette(ctx.theme, 1, basic);
    const f: Frame = { view, lay, s, pal, lit: wakePalette(ctx.theme, 0, basic), mono, half, still: true, names: [], me: -1, ctx };
    const pix = paintPond(cols, rows, lay, s, arena, pal, true);
    const scale = Math.max(0, fitScale(TITLE, cols - 4, 2, FONT_7));
    paintTitle(f, pix, rows - (scale > 1 ? 12 : 4), scale, 0.6);
    pix.put(view);
    return;
  }
  renderWake(s, view, { ...ctx, mode: 'attract', player: -1 });
  const pal = wakePalette(ctx.theme, 0);
  const f: Frame = { view, lay, s, pal, lit: wakePalette(ctx.theme, 0), mono, half, still: true, names: [], me: -1, ctx };
  writeLines(f, [{ text: lay.board.width >= 27 ? 'W A K E   R I D E R S' : TITLE, kind: 'title' }], rows / 2);
}
