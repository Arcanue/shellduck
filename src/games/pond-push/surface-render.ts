/**
 * Pond Push's renderer: a pond with a floe of ice, drawn into any view, from the smallest hub window
 * to 200×60 and every preview slot.
 *
 * - The pond is a picture of half-block pixels where the terminal has them (surface-render-pixels.ts),
 *   else characters (surface-render-cells.ts).
 * - Over it stand the seats (a duck for every duck left), the timer, and the controls of the duck
 *   being aimed, each with its key: which duck, its aim, its push, and LOCK IN.
 * - The setup, the pause and the result are a title in large letters and a small panel (setup.ts lays
 *   out what can be clicked on the setup screen).
 *
 * Hidden plans stay hidden (view-state.ts). Rendering reads the state and never changes it. Previews
 * show the pond alone.
 */

import type { Color, DrawCtx, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, borderFor, fromFixed } from '../../engine/contracts/index.js';
import { FLOE_R0, OVER_DELAY, SIM_HZ, duckIndex, ducksLeft, initPond, type PondState } from './module-state.js';
import { lookFor, type Look } from './palette.js';
import { MAX_POWER } from './physics.js';
import { FONT_5, FONT_7, blend, easeOut, easeOutBack, fitScale, type Pix } from '../../engine/util/pixkit.js';
import { OWN_LINE, TALK_FACE, drawOwnTalkFace, drawOwnTalkLabel, drawTalkFace, drawTalkLabel } from '../../engine/util/talk-bubble.js';
import { SETUP_LABELS, SETUP_ROWS, pondSetupCard, setupAllowed, setupValue } from './setup.js';
import { PIP_DUCK, PORTRAIT } from './sprites.js';
import { GO_KEY, GO_ON, LOCK_TEXT, PANEL_W, SEAT_H, cellToWorld, duckNumbers, lastDrawn, pausePanel, pondLayout, seatPanel, type PondLayout } from './surface-layout.js';
import { drawPondCells } from './surface-render-cells.js';
import { paintDuck, paintDucks, paintPond } from './surface-render-pixels.js';
import { duckTags, seatNames, selectedDuck } from './view-state.js';

export { seatNames } from './view-state.js';

/** What the renderer reads from the context. */
export type PondRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player' | 'seats' | 'quitKey' | 'menuOpen' | 'talk' | 'me'>;

/** The 16 directions as arrows. */
const ARROWS_G1 = ['→', '→', '↘', '↓', '↓', '↓', '↙', '←', '←', '←', '↖', '↑', '↑', '↑', '↗', '→'];
const ARROWS_G0 = ['>', '>', '\\', 'v', 'v', 'v', '/', '<', '<', '<', '\\', '^', '^', '^', '/', '>'];

/** Steps after the end before the result covers the floe. */
const OVER_AT = 6;

/** One frame's worth of what everything below needs. */
interface Frame {
  readonly view: Surface;
  readonly lay: PondLayout;
  readonly look: Look;
  readonly state: PondState;
  readonly names: readonly string[];
  readonly local: number;
  readonly still: boolean;
}

/** `GameModule.render`. */
export function renderPond(state: PondState, view: Surface, ctx: PondRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const attract = ctx.mode === 'attract';
  const local = attract ? -1 : ctx.player;
  const look = lookFor(view, ctx);
  if (!attract) lastDrawn.figures = look.pixels;
  const f: Frame = { view, lay: pondLayout(view.width, view.height, !attract), look, state, names: seatNames(state, ctx.mode, local, ctx.seats), local, still: ctx.reducedMotion };
  const setup = !attract && state.setup !== null && local >= 0;
  const over = !attract && state.phase === 'over' && state.phaseFrames >= OVER_AT;
  // The host's pause menu covers the middle: no card of ours under it.
  const cards = !attract && ctx.menuOpen !== true;
  const hud = !attract && !setup && !over;

  if (look.pixels) {
    const scene = { lay: f.lay, art: look.art, state, local, timeMs: ctx.timeMs, still: ctx.reducedMotion };
    const pix = paintPond(view, scene);
    paintDucks(pix, scene);
    if (hud && f.lay.big) {
      paintSeats(f, pix);
      paintPanelTops(f, pix);
    }
    // Behind the setup and the pause the pond stands a step back.
    if (cards && (setup || state.paused) && view.caps.colorDepth !== '16') for (let i = 0; i < pix.data.length; i++) pix.data[i] = blend(pix.data[i]!, look.art.night, 0.55);
    if (cards) {
      if (setup) paintTitle(f, pix);
      else if (state.paused) headline(f, pix, 'PAUSED', middle(f) - (f.lay.big ? 22 : 12), f.lay.big ? 2 : 1);
      else if (over) paintResult(f, pix);
    }
    pix.put(view);
    if (hud && !state.paused) writeTags(f);
  } else {
    view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.panel, fg: look.text });
    drawPondCells(view, f.lay, look, state, local);
  }
  if (hud) {
    const free = f.lay.big ? besideSeat(f, 1) : writeHeader(f);
    if (f.lay.big) writeSeats(f);
    writeControls(f);
    if (!state.paused && ctx.me !== undefined) drawBoth(f, ctx, free);
    else if (free !== undefined && !state.paused) drawTalkLabel(view, free, ctx, f.lay.big ? { toward: 'right' } : state.players === 2 ? { toward: 'left' } : { centre: free.x });
  } else if (!attract && !look.pixels && f.lay.header !== undefined) {
    // One thing per screen: the bars stay, empty, so the pond does not jump.
    view.fill(f.lay.header, plain(f));
    view.fill(f.lay.controls!, plain(f));
  }
  if (!cards) return;
  if (setup) writeSetup(f);
  else if (state.paused) writePause(f);
  else if (over) {
    writeResult(f);
    // The two have their last word over and under the result.
    const line = (y: number): Rect => ({ x: 0, y, width: view.width, height: 1 });
    drawTalkLabel(view, line(f.lay.pond.y), ctx, { centre: view.width >> 1 });
    drawOwnTalkLabel(view, line(f.lay.pond.y + f.lay.pond.height - 1), ctx, { centre: view.width >> 1 });
  }
  else if (state.phase === 'plan' && state.round === 0 && state.match === 0 && selectedDuck(state, local) >= 0) writeGoal(f);
}

// ─── Words and panels ────────────────────────────────────────────────────────────────────────────

const plain = ({ look }: Frame): Style => (look.mono ? {} : { fg: look.text, bg: look.panel });

function ink({ look }: Frame, fg: Color, attrs = 0): Style {
  return look.mono ? (attrs !== 0 ? { attrs } : {}) : { fg, bg: look.panel, attrs };
}

/** A key, in its chip; returns the cells it takes. */
function key(f: Frame, x: number, y: number, text: string): number {
  return f.view.text(x, y, ` ${text} `, f.look.mono ? { attrs: Attr.Inverse } : { fg: f.look.onChip, bg: f.look.chip });
}

/** The panel behind words: a flat patch on the picture, a framed box among characters. */
function panel(f: Frame, r: Rect, title?: string): void {
  const { look, view } = f;
  if (look.pixels) view.fill(r, plain(f), ' ');
  else {
    view.box({ x: r.x - 1, y: r.y - 1, width: r.width + 2, height: r.height + 2 }, { border: borderFor('rounded', view.caps.glyphTier), style: look.mono ? {} : { fg: look.border, bg: look.panel }, fill: plain(f), ...(title !== undefined ? { title, titleStyle: ink(f, look.title, Attr.Bold) } : {}) });
  }
}

/** The one thing to press: its key and its word on gold (`on` false: it cannot be pressed now). */
function button(f: Frame, r: Rect, text: string, on = true): void {
  const { view, look } = f;
  const base: Style = look.mono ? (on ? { attrs: Attr.Bold | Attr.Inverse } : { attrs: Attr.Bold }) : on ? { fg: look.onGo, bg: look.go, attrs: Attr.Bold } : { fg: look.onTrack, bg: look.track, attrs: Attr.Bold };
  view.fill(r, base, ' ');
  const y = r.y + (r.height >> 1);
  const width = (on ? GO_KEY.length + 3 : 0) + text.length;
  let x = r.x + Math.max(0, (r.width - width) >> 1);
  if (on) x += view.text(x, y, ` ${GO_KEY} `, look.mono ? {} : { fg: look.onChip, bg: look.chip }) + 1;
  view.text(x, y, text, base);
}

/** The pixel row in the middle of the pond. */
const middle = (f: Frame): number => Math.round((f.lay.pond.y + f.lay.pond.height / 2) * 2);

/** Large letters across the middle of the view, their top at pixel row `y`. */
function big(f: Frame, pix: Pix, text: string, y: number, most: number, dy?: (i: number) => number): void {
  const room = pix.width - 4;
  const font = most > 0 && fitScale(text, room, 1, FONT_7) > 0 ? FONT_7 : FONT_5;
  const { art } = f.look;
  pix.letters(text, pix.width >> 1, y, { font, scale: Math.max(1, fitScale(text, room, Math.max(1, most), font)), color: art.gold, low: art.goldLow, shadow: art.eye, align: 'center', ...(dy !== undefined ? { dy } : {}) });
}

// ─── The seats and the timer ─────────────────────────────────────────────────────────────────────

/** A seat's mark while it plans, once it has locked in. */
const lockMark = (f: Frame, p: number): string => (f.state.phase === 'plan' && f.state.locked[p] === true && ducksLeft(f.state, p) > 0 ? (f.look.g1 ? '✓' : '+') : '');

/** Big views: a panel in its corner for every seat, with a duck for every duck left and a mark in the ice for every one lost. */
function paintSeats(f: Frame, pix: Pix): void {
  const { lay, state, look } = f;
  for (let p = 0; p < state.players; p++) {
    const r = seatPanel(lay, p);
    pix.rect(r.x, r.y * 2, r.width, r.height * 2, look.panel);
    for (let k = 0; k < state.ducksPer; k++) {
      const x = r.x + 2 + k * (PIP_DUCK.width + 1);
      if (state.ducks[duckIndex(state, p, k)]!.alive) paintDuck(pix, PIP_DUCK, x + PIP_DUCK.width / 2, r.y * 2 + 5, p, { ...look.art, body: look.seat });
      else pix.rect(x, r.y * 2 + 5, PIP_DUCK.width - 1, 1, look.track);
    }
  }
}

function writeSeats(f: Frame): void {
  const { lay, state, look, view, names, local } = f;
  for (let p = 0; p < state.players; p++) {
    const r = seatPanel(lay, p);
    if (!look.pixels) view.fill(r, plain(f), ' ');
    view.text(r.x + 2, r.y, names[p]!, ink(f, ducksLeft(state, p) > 0 ? look.seatText[p]! : look.muted, p === local ? Attr.Bold : 0), r.width - 6);
    view.text(r.x + r.width - 3, r.y, lockMark(f, p), ink(f, look.good, Attr.Bold));
    if (!look.pixels) view.text(r.x + 2, r.y + 1, `${letter(f, p)}${pips(f, p)}`, ink(f, (look.pixels ? look.seatMark : look.seatText)[p]!, Attr.Bold));
  }
}

/** Among characters a rival's ducks are letters: which one is this seat's. */
const letter = (f: Frame, p: number): string => (f.look.pixels || p === f.local ? '' : `${String.fromCharCode(65 + p)} `);

/** A seat's ducks as a row of marks. */
function pips(f: Frame, p: number): string {
  const { state, look } = f;
  let out = '';
  for (let k = 0; k < state.ducksPer; k++) out += state.ducks[duckIndex(state, p, k)]!.alive ? (look.g1 ? '●' : 'o') : look.g1 ? '○' : '.';
  return out;
}

/** Seconds left to plan. */
const secondsLeft = (state: PondState): number => Math.max(0, Math.ceil((state.planLimit - state.phaseFrames) / SIM_HZ));

/** The time left to plan as a bar that drains, `width` cells with the seconds at its end. */
function writeTimer(f: Frame, x: number, y: number, width: number): void {
  const { state, look, view } = f;
  const left = secondsLeft(state);
  const urgent = left <= 3;
  const secs = `${left}s`.padStart(3);
  const cells = width - 4;
  if (cells >= 3) {
    const full = Math.min(cells, Math.ceil((cells * Math.max(0, state.planLimit - state.phaseFrames)) / state.planLimit));
    view.text(x, y, (look.g1 ? '▰' : '#').repeat(full), ink(f, urgent ? look.warn : look.title));
    view.text(x + full, y, (look.g1 ? '▱' : '-').repeat(cells - full), ink(f, look.muted));
  }
  view.text(x + width - 3, y, secs, ink(f, urgent ? look.warn : look.text, urgent ? Attr.Bold : 0));
}

/** Large views: the rows between a seat's plate and the middle, clear of the first round's hint. */
function besideSeat({ lay }: Frame, seat: number): Rect {
  const plate = seatPanel(lay, seat);
  const hint = GOAL.length + 4;
  const from = seat % 2 === 0 ? plate.x + plate.width : ((lay.width + hint) >> 1) + 1;
  const to = seat % 2 === 0 ? (lay.width - hint) >> 1 : plate.x;
  return { x: from, y: plate.y, width: to - from, height: plate.height };
}

/**
 * The two who play. Large views: each one's words beside their plate, and with two seats their faces
 * under the plates, in the corners the floe leaves free. Small views: the opponent in what the header
 * has `free`, the player at the bottom left, over their controls.
 */
function drawBoth(f: Frame, ctx: PondRenderCtx, free: Rect | undefined): void {
  const { view, lay, state } = f;
  const [them, mine] = [ctx.talk?.seat ?? 1, ctx.me?.seat ?? 0];
  if (!lay.big) {
    const y = lay.pond.y + lay.pond.height - 1;
    const corners = onWater(lay, OWN_LINE, y);
    // Where the header has next to nothing left, the opponent has the other corner.
    if (free !== undefined && (free.width >= OWN_LINE || !corners)) drawTalkLabel(view, free, ctx, state.players === 2 && them === 1 ? { toward: 'left' } : { centre: free.x });
    else if (corners) drawTalkLabel(view, { x: lay.width - OWN_LINE, y, width: OWN_LINE, height: 1 }, ctx, { centre: lay.width });
    if (corners) drawOwnTalkLabel(view, { x: 0, y, width: OWN_LINE, height: 1 }, ctx, { centre: 0 });
    return;
  }
  const toward = (seat: number): 'left' | 'right' => (seat % 2 === 0 ? 'left' : 'right');
  const y = (seat: number): number => seatPanel(lay, seat).y + SEAT_H;
  const x = (seat: number): number => (seat % 2 === 0 ? 0 : lay.width - TALK_FACE.width);
  let picture: Rect | undefined;
  if (state.players === 2 && onWater(lay, TALK_FACE.width, y(0) + TALK_FACE.height - 1)) {
    drawTalkFace(view, x(them), y(them), ctx, them % 2 === 0 ? 'right' : 'left');
    picture = drawOwnTalkFace(view, x(mine), y(mine), ctx, mine % 2 === 0 ? 'right' : 'left');
  }
  drawTalkLabel(view, besideSeat(f, them), ctx, { toward: toward(them) });
  drawOwnTalkLabel(view, besideSeat(f, mine), ctx, { toward: toward(mine), picture });
}

/** Whether the corner `width` cells wide keeps off the floe in row `y`, at the size it starts with. */
function onWater(lay: PondLayout, width: number, y: number): boolean {
  const at = cellToWorld(lay, width, y);
  return Math.hypot(at.x, at.y) > fromFixed(FLOE_R0);
}

/** Small views: the seats and the timer in one row over the pond. Returns what the row has free between them. */
function writeHeader(f: Frame): Rect | undefined {
  const { lay, state, look, view, names, local } = f;
  const r = lay.header;
  if (r === undefined) return undefined;
  view.fill(r, plain(f), ' ');
  const planning = state.phase === 'plan' && !state.paused;
  // Names in full where they fit, else short, else the pips alone.
  const widths = (most: number): number => names.reduce((w, n, p) => w + Math.min(most, n.length) + letter(f, p).length + state.ducksPer + 5, 0);
  const room = r.width - 1 - (planning ? 5 : 0);
  const most = [10, 5, 0].find((n) => widths(n) <= room) ?? 0;
  let x = 1;
  for (let p = 0; p < state.players; p++) {
    const alive = ducksLeft(state, p) > 0;
    const name = names[p]!.slice(0, most).trimEnd();
    if (name !== '') x += view.text(x, r.y, name, ink(f, alive ? look.seatText[p]! : look.muted, p === local ? Attr.Bold : 0)) + 1;
    x += view.text(x, r.y, `${letter(f, p)}${pips(f, p)}`, ink(f, (look.pixels ? look.seatMark : look.seatText)[p]!, Attr.Bold));
    x += view.text(x, r.y, lockMark(f, p), ink(f, look.good, Attr.Bold)) + (lockMark(f, p) === '' ? 3 : 2);
  }
  const width = Math.min(18, r.width - 1 - x);
  if (planning && width >= 3) writeTimer(f, r.width - 1 - width, r.y, width);
  // (The timer's place stays free while it is not running: the words must not jump.)
  return { x, y: r.y, width: r.width - 1 - width - 1 - x, height: 1 };
}

// ─── The controls ────────────────────────────────────────────────────────────────────────────────

/** Whether the local player has a plan to make or to wait on. */
const planning = ({ state, local }: Frame): boolean => state.phase === 'plan' && !state.paused && local >= 0 && ducksLeft(state, local) > 0;

/** Half a row of ground over the two control panels, so their first row does not touch the edge. */
function paintPanelTops(f: Frame, pix: Pix): void {
  const { lay, look, state, local } = f;
  if (!planning(f) || lay.controls === undefined) return;
  const y = lay.controls.y * 2 - 1;
  pix.rect(lay.width - PANEL_W, y, PANEL_W, 1, look.panel);
  if (state.locked[local] !== true) pix.rect(0, y, PANEL_W, 1, look.panel);
}

/**
 * What the player can do now, each thing with its key: pick a duck, turn it, push it, lock in. They
 * are there while there is something to plan; a slide has nothing to press.
 */
function writeControls(f: Frame): void {
  const { lay, state, look, view, local } = f;
  const r = lay.controls;
  if (r === undefined) return;
  if (!lay.big) view.fill(r, plain(f), ' ');
  if (!planning(f)) return;
  const locked = state.locked[local] === true;
  if (lay.big) {
    view.fill({ x: lay.width - PANEL_W, y: r.y, width: PANEL_W, height: r.height }, plain(f), ' ');
    if (!locked) {
      view.fill(r, plain(f), ' ');
      controlDuck(f, r.x + 2, r.y, true);
      controlAim(f, r.x + 2, r.y + 2, true);
      controlPush(f, r.x + 2, r.y + 4, true);
    }
    writeTimer(f, lay.clock!.x, lay.clock!.y, lay.clock!.width);
  } else if (!locked) {
    const words = duckNumbers(lay)!.words;
    let x = 1;
    x += controlDuck(f, x, r.y, words) + 2;
    x += controlAim(f, x, r.y, words) + 2;
    controlPush(f, x, r.y, words);
  }
  button(f, lay.lock, locked ? `${look.g1 ? '✓ ' : ''}LOCKED IN` : LOCK_TEXT, !locked);
}

/** The word beside a key, padded so the three controls line up; returns its cells. */
const word = (f: Frame, x: number, y: number, text: string, on: boolean, pad: number): number => (on ? f.view.text(x, y, ` ${text}`.padEnd(f.lay.big ? pad : text.length + 1), ink(f, f.look.text)) : 0);

/** A number as the controls and the ice show it: the chosen duck's in the colour of a choice. */
const numberStyle = ({ look }: Frame, chosen: boolean): Style => (look.mono ? { attrs: chosen ? Attr.Bold | Attr.Inverse : 0 } : chosen ? { fg: look.onSel, bg: look.sel, attrs: Attr.Bold } : { fg: look.text, bg: look.panel });

/** Your ducks' numbers, beside them on the ice. */
function writeTags(f: Frame): void {
  for (const t of duckTags(f.state, f.lay, f.local)) f.view.text(t.x, t.y, t.chosen ? ` ${t.k + 1} ` : `${t.k + 1}`, numberStyle(f, t.chosen));
}

/** Which duck: its number among those still on the ice. */
function controlDuck(f: Frame, x: number, y: number, words: boolean): number {
  const { state, look, view, local } = f;
  const x0 = x;
  x += key(f, x, y, 'Tab');
  x += word(f, x, y, 'duck', words, 7);
  for (let k = 0; k < state.ducksPer; k++) {
    const alive = state.ducks[duckIndex(state, local, k)]!.alive;
    const on = state.cursor[local] === k;
    const label = ` ${k + 1} `;
    // Digits share their padding; the chosen one is written last, whole.
    if (!on) view.text(x + k * 2, y, label, alive ? ink(f, look.text) : look.mono ? { attrs: Attr.Dim } : ink(f, look.muted, Attr.Strike));
  }
  const at = state.cursor[local]!;
  view.text(x + at * 2, y, ` ${at + 1} `, numberStyle(f, true));
  return x + state.ducksPer * 2 + 1 - x0;
}

function controlAim(f: Frame, x: number, y: number, words: boolean): number {
  const { state, look, view, local } = f;
  const x0 = x;
  const move = state.plans[local]![state.cursor[local]!]!;
  x += key(f, x, y, look.g1 ? '← →' : '< >');
  x += word(f, x, y, 'aim', words, 7);
  x += view.text(x + 1, y, (look.g1 ? ARROWS_G1 : ARROWS_G0)[move.dir]!, ink(f, look.title, Attr.Bold)) + 1;
  return x - x0;
}

function controlPush(f: Frame, x: number, y: number, words: boolean): number {
  const { state, look, view, local } = f;
  const x0 = x;
  const { power } = state.plans[local]![state.cursor[local]!]!;
  x += key(f, x, y, look.g1 ? '↑ ↓' : '^ v');
  x += word(f, x, y, 'push', words, 7) + 1;
  x += view.text(x, y, (look.g1 ? '▮' : '#').repeat(power), ink(f, look.title, Attr.Bold));
  x += view.text(x, y, (look.g1 ? '▯' : '.').repeat(MAX_POWER - power), ink(f, look.muted));
  return x - x0;
}

const GOAL = 'Aim each duck. They all slide at once!';

/** The first time a floe is planned: what this is about, in one line over the pond. */
function writeGoal(f: Frame): void {
  const { lay, view } = f;
  const text = GOAL;
  if (text.length + 4 > lay.width) return;
  const r: Rect = { x: (lay.width - text.length - 4) >> 1, y: lay.big ? 1 : lay.pond.y, width: text.length + 4, height: 1 };
  view.fill(r, plain(f), ' ');
  view.text(r.x + 2, r.y, text, ink(f, f.look.title, Attr.Bold));
}

// ─── Setup, pause, result ────────────────────────────────────────────────────────────────────────

const TITLE = 'POND PUSH';

function paintTitle(f: Frame, pix: Pix): void {
  const card = pondSetupCard(f.lay.pond);
  if (card.titleRows > 0) headline(f, pix, TITLE, card.titleY * 2, card.titleRows >= 8 ? 2 : 1);
}

/** Letters over the pond. With 16 colours it cannot step back, so they stand on a band. */
function headline(f: Frame, pix: Pix, text: string, y: number, most: number): void {
  if (f.view.caps.colorDepth === '16') pix.rect(0, y - 2, pix.width, 7 * most + 5, f.look.art.night);
  big(f, pix, text, y, most);
}

function writeSetup(f: Frame): void {
  const { view, look, state } = f;
  const s = state.setup!;
  const c = pondSetupCard(f.lay.pond);
  panel(f, c.rect, look.pixels ? undefined : TITLE);
  for (let item = 0; item < SETUP_ROWS; item++) {
    const focus = s.row === item;
    const y = c.rowY[item]!;
    view.text(c.labelX, y, SETUP_LABELS[item]!, ink(f, focus ? look.title : look.muted, focus ? Attr.Bold : 0));
    const chips = c.chips.filter((k) => k.item === item);
    for (const chip of chips) {
      const on = setupValue(s, chip.item) === chip.value;
      const allowed = setupAllowed(s, chip.item, chip.value);
      const style: Style = look.mono ? { attrs: on ? Attr.Bold | Attr.Inverse : allowed ? 0 : Attr.Dim } : on ? { fg: look.onSel, bg: look.sel, attrs: Attr.Bold } : ink(f, allowed ? look.text : look.muted);
      view.text(chip.rect.x, chip.rect.y, ` ${chip.label} `, style);
    }
    if (!focus) continue;
    // The keys that change this row stand at its ends.
    key1(f, c.less[item]!.rect.x, y, look.g1 ? '←' : '<');
    key1(f, c.more[item]!.rect.x, y, look.g1 ? '→' : '>');
  }
  button(f, c.start.rect, c.start.label);
  // The keys that go from row to row stand beside the button.
  key(f, c.moves[0]!.rect.x, c.moves[0]!.rect.y, look.g1 ? '↑ ↓' : '^ v');
}

/** A key of one cell. */
function key1(f: Frame, x: number, y: number, text: string): void {
  f.view.text(x, y, text, f.look.mono ? { attrs: Attr.Inverse } : { fg: f.look.onChip, bg: f.look.chip });
}

function writePause(f: Frame): void {
  const { lay, look, view } = f;
  const r = pausePanel(lay);
  panel(f, r, look.pixels ? undefined : 'PAUSED');
  const x = r.x + 2 + key(f, r.x + 2, r.y + 1, 'P') + 1;
  view.text(x, r.y + 1, GO_ON, ink(f, look.text));
}

/** Where the result stands: the title, the winner's duck where there is room, and a panel. */
function resultCard(f: Frame): { readonly titleY: number; readonly duckRows: number; readonly panel: Rect; readonly button: Rect } {
  const { lay, names, state } = f;
  const tall = lay.big;
  const tally = names.map((n, p) => `${n} ${state.wins[p]}`).join('   ');
  const width = Math.max(tally.length, 24) + 4;
  const titleRows = tall ? 9 : 5;
  const duckRows = tall && state.winner >= 0 ? 14 : 0;
  const height = tall ? 7 : 5;
  const titleY = lay.pond.y + Math.max(0, (lay.pond.height - titleRows - duckRows - height) >> 1);
  const y = titleY + titleRows + duckRows;
  const x = (lay.width - width) >> 1;
  const rows = tall ? 3 : 1;
  return { titleY, duckRows, panel: { x, y, width, height }, button: { x: x + 2, y: y + height - 1 - rows, width: width - 4, height: rows } };
}

const resultText = (f: Frame): string => (f.state.winner < 0 ? 'A DRAW' : f.state.winner === f.local ? 'YOU WIN!' : `${f.names[f.state.winner]!.toUpperCase()} WINS`);

function paintResult(f: Frame, pix: Pix): void {
  const { state, look, still } = f;
  const card = resultCard(f);
  const t = state.phaseFrames - OVER_AT;
  const come = still ? 1 : easeOut((t + 1) / 8);
  const top = Math.max(0, card.titleY * 2 - 3);
  const height = card.panel.y * 2 - top;
  // A dark band opens across the pond, so the name stands clear of the ice.
  pix.rect(0, top + (height * (1 - come)) / 2, pix.width, height * come, look.art.night);
  if (come < 0.9) return;
  big(f, pix, resultText(f), card.titleY * 2 + 1, card.duckRows > 0 || f.lay.big ? 2 : 1, (i) => (still ? 0 : (1 - easeOutBack((t - 5 - i) / 9)) * (f.lay.big ? -8 : -4)));
  if (card.duckRows === 0) return;
  // The winner's duck hops once or twice on a little ice.
  const foot = card.panel.y * 2 - 5;
  const hop = still || t > 44 ? 0 : Math.abs(Math.sin((t / 44) * Math.PI * 3)) * (1 - t / 44) * 5;
  // (With a round of water behind it: in some themes ducks are as dark as the band.)
  pix.ellipse(pix.width >> 1, foot - 10, 15, 11, look.art.wallLow);
  pix.ellipse(pix.width >> 1, foot + 1, 17, 2, look.art.iceShade);
  pix.ellipse(pix.width >> 1, foot, 17, 2, look.art.ice);
  paintDuck(pix, PORTRAIT, pix.width >> 1, foot - hop, state.winner, look.art, { times: 2 });
}

function writeResult(f: Frame): void {
  const { view, look, state, names, local } = f;
  const card = resultCard(f);
  panel(f, card.panel, look.pixels ? undefined : resultText(f));
  const width = names.reduce((w, n, p) => w + n.length + 1 + String(state.wins[p]).length + 3, -3);
  let x = card.panel.x + ((card.panel.width - width) >> 1);
  for (let p = 0; p < state.players; p++) {
    x += view.text(x, card.panel.y + 1, `${names[p]} `, ink(f, look.seatText[p]!, p === local ? Attr.Bold : 0));
    x += view.text(x, card.panel.y + 1, String(state.wins[p]), ink(f, look.text, Attr.Bold)) + 3;
  }
  // Gold from the step on which it answers.
  button(f, card.button, 'Next match', state.phaseFrames >= OVER_DELAY);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** `GameModule.titleCard`: the opening floe with two teams, and the title. */
export function drawPondTitleCard(view: Surface, ctx: DrawCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const st = initPond(0x9d, { mode: 'attract' });
  const look = lookFor(view, ctx);
  const f: Frame = { view, lay: pondLayout(view.width, view.height, false), look, state: st, names: ['A', 'B'], local: -1, still: true };
  if (look.pixels) {
    const scene = { lay: f.lay, art: look.art, state: st, local: -1, timeMs: 0, still: true };
    const pix = paintPond(view, scene);
    paintDucks(pix, scene);
    const tall = view.height >= 34 && fitScale(TITLE, view.width - 4, 2, FONT_7) >= 2;
    if (fitScale(TITLE, view.width - 4, 1, FONT_5) > 0 && view.height >= 8) big(f, pix, TITLE, view.height - (tall ? 8 : 4), tall ? 2 : 1);
    pix.put(view);
    if (fitScale(TITLE, view.width - 4, 1, FONT_5) > 0 && view.height >= 8) return;
  } else drawPondCells(view, f.lay, look, st, -1);
  if (view.width < TITLE.length + 2) return;
  const x = (view.width - TITLE.length - 2) >> 1;
  view.text(x, view.height >> 1, ` ${TITLE} `, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : ink(f, look.title, Attr.Bold));
}
