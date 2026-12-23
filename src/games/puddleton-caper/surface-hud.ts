/**
 * What is said over the picture, and how little of it.
 *
 * In the corners: the goal (top left), the geese (top right, only when there are any), a small map
 * (bottom left), crumbs and boost (bottom right). In the middle, one line at a time: what the use
 * key does here, or who is talking. Big moments get big letters and are gone in two seconds.
 *
 * Everything drawn in pixels goes into the painter's buffer before it is sent (`paintHud`), in
 * colours that day and night leave alone; the words go on top as text (`writeHud`).
 */

import type { Color, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, ansi, rgb } from '../../engine/contracts/index.js';
import { CAR } from './cars.js';
import type { City } from './city-types.js';
import { DISTRICT_NAMES, DISTRICTS, TILE } from './city-types.js';
import { angleOf, dist } from './math.js';
import { BARKS, CAST, GIGS, MISSIONS, SCRIPTS, STAGE } from './missions.js';
import { NONE, U } from './palette.js';
import { pixelText, pixelWidth } from './pixel-font.js';
import { GOOSE_GONE, GOOSE_HEAD, PORTRAITS } from './portraits.js';
import { COUNTDOWN, TAIL_NEAR, racePlace, roundOf, stageOf } from './sim-jobs.js';
import { geese } from './sim-patrol.js';
import { ACT, SPA_PRICE, actionAt } from './sim-player.js';
import { GOODS, cargoCount, offerOf, priceOf } from './sim-trade.js';
import { CARGO_MAX, HZ, NAB_STEPS } from './sim-tuning.js';
import { BTN, JOB, MODE, NOTE, PANEL, WHO, type CaperState } from './sim-types.js';
import type { Sprite } from './sprites.js';
import { MARKS, goalPoint, mapBox, mapPixel, paintMini, type MapBox } from './surface-map.js';
import type { Frame } from './surface-world.js';

/** What the text layer needs to know about the frame. */
export interface HudCtx {
  readonly mono: boolean;
  readonly ansi16: boolean;
  readonly reducedMotion: boolean;
}

/** Room for the usual furniture. */
export function roomy(cols: number, rows: number): boolean {
  return cols >= 100 && rows >= 30;
}

// ─── Pens ────────────────────────────────────────────────────────────────────────────────────────

const INK = rgb(0x1d, 0x1a, 0x29);
const CREAM = rgb(0xf6, 0xf0, 0xe2);
const SOFT = rgb(0xb8, 0xb0, 0xc8);
const GOLD = rgb(0xff, 0xc9, 0x3c);
const RED = rgb(0xff, 0x7b, 0x6e);
const TEAL = rgb(0x46, 0xd6, 0xcb);
const GREEN = rgb(0x7b, 0xe0, 0x8a);

export interface Pens {
  readonly text: Style;
  readonly soft: Style;
  readonly gold: Style;
  readonly red: Style;
  readonly teal: Style;
  readonly green: Style;
  /** A key to press. */
  readonly key: Style;
  /** The chosen row of a list, and its softer words. */
  readonly pick: Style;
  readonly pickSoft: Style;
  readonly fill: Style;
}

export function pens(ctx: HudCtx): Pens {
  const bold = Attr.Bold;
  if (ctx.mono) {
    const inv: Style = { attrs: Attr.Bold | Attr.Inverse };
    return { text: {}, soft: {}, gold: { attrs: bold }, red: { attrs: bold }, teal: { attrs: bold }, green: { attrs: bold }, key: inv, pick: inv, pickSoft: inv, fill: {} };
  }
  if (ctx.ansi16) {
    const on = (fg: number, attrs = 0): Style => ({ fg: ansi(fg), bg: ansi(0), ...(attrs !== 0 ? { attrs } : {}) });
    return { text: on(15), soft: on(7), gold: on(11, bold), red: on(9, bold), teal: on(14), green: on(10), key: { fg: ansi(0), bg: ansi(11) }, pick: { fg: ansi(0), bg: ansi(7) }, pickSoft: { fg: ansi(0), bg: ansi(7) }, fill: { bg: ansi(0) } };
  }
  const on = (fg: Color, attrs = 0): Style => ({ fg, bg: INK, ...(attrs !== 0 ? { attrs } : {}) });
  return { text: on(CREAM), soft: on(SOFT), gold: on(GOLD, bold), red: on(RED, bold), teal: on(TEAL), green: on(GREEN), key: { fg: INK, bg: GOLD, attrs: bold }, pick: { fg: CREAM, bg: rgb(0x4b, 0x42, 0x6a), attrs: bold }, pickSoft: { fg: rgb(0xd6, 0xcf, 0xe4), bg: rgb(0x4b, 0x42, 0x6a) }, fill: { fg: CREAM, bg: INK } };
}

type Piece = readonly [text: string, style: Style];

/** Writes pieces side by side and returns their width. */
function write(view: Surface, x: number, y: number, pieces: readonly Piece[], max = 999): number {
  let at = x;
  for (const [text, style] of pieces) at += view.text(at, y, text, style, Math.max(0, max - (at - x)));
  return at - x;
}

function widthOf(view: Surface, pieces: readonly Piece[]): number {
  return pieces.reduce((n, [t]) => n + view.measure.width(t), 0);
}

function centred(view: Surface, y: number, pieces: readonly Piece[]): void {
  const w = widthOf(view, pieces);
  if (w > view.width) {
    write(view, 0, y, pieces, view.width);
    return;
  }
  write(view, Math.floor((view.width - w) / 2), y, pieces);
}

/** Steps as `m:ss`. */
export function clockText(steps: number): string {
  const s = Math.max(0, Math.ceil(steps / HZ));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ─── In pixels ───────────────────────────────────────────────────────────────────────────────────

type Put = (x: number, y: number, c: number) => void;

function stamp(sp: Sprite, x: number, y: number, put: Put): void {
  for (let j = 0; j < sp.h; j++) for (let i = 0; i < sp.w; i++) if (sp.data[j * sp.w + i] !== NONE) put(x + i, y + j, sp.data[j * sp.w + i]!);
}

/** Big letters with a dark edge, centred; at the largest scale that fits. Returns the height, 0 when none does. */
function shout(f: Frame, put: Put, text: string, y: number, color: number, most: number): number {
  let scale = most;
  while (scale > 0 && pixelWidth(text, scale) + 4 > f.w) scale--;
  if (scale === 0) return 0;
  const x = Math.floor((f.w - pixelWidth(text, scale)) / 2);
  const top = y & ~1;
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [1, 1], [-1, 1], [1, -1], [-1, -1], [1, 2], [0, 2], [2, 2]] as const) pixelText(text, x + dx, top + dy, scale, (i, j) => put(i, j, U.INK));
  pixelText(text, x, top, scale, (i, j) => put(i, j, color));
  return 5 * scale;
}

/** The size of the corner map in pixels, or none. */
export function miniSize(cols: number, rows: number): { w: number; h: number } | undefined {
  if (cols < 60 || rows < 18) return undefined;
  return roomy(cols, rows) ? { w: Math.min(34, Math.floor(cols * 0.19)), h: Math.min(28, Math.floor(rows * 0.21) * 2) } : { w: 18, h: 12 };
}

/** The words of a note in big letters, or undefined when a line of text will do. */
function headline(state: CaperState): { text: string; color: number } | undefined {
  const n = state.note;
  switch (n.k) {
    case NOTE.MISSION:
      return { text: MISSIONS[n.n]!.title.toUpperCase(), color: U.GOLD };
    case NOTE.DONE:
      return n.n < 0 ? { text: 'THE UPPER CRUST', color: U.GOLD } : { text: 'WELL BAKED!', color: U.GREEN };
    case NOTE.FAILED:
      return { text: 'OH, CRUMBS', color: U.CREAM };
    case NOTE.MEDAL:
      return { text: ['', 'BRONZE', 'SILVER', 'GOLD!'][n.n]!, color: n.n === 3 ? U.GOLD : n.n === 2 ? U.CREAM : U.F_ORANGE };
    case NOTE.GO:
      return { text: GIGS[n.n]!.title.toUpperCase(), color: U.TEAL };
    default:
      return undefined;
  }
}

/** Everything of the interface that is made of pixels. */
export function paintHud(state: CaperState, city: City, f: Frame, ctx: HudCtx): void {
  const { w, h, data } = f;
  const cols = w;
  const rows = h >> 1;
  const put: Put = (x, y, c) => {
    if (x >= 0 && y >= 0 && x < w && y < h) data[y * w + x] = c;
  };
  if (state.mode === MODE.READY) {
    const wide = pixelWidth('PUDDLETON', 2) + 6 <= w && h >= 60;
    const scale = wide ? (pixelWidth('PUDDLETON', 3) + 10 <= w && h >= 100 ? 3 : 2) : 1;
    const y = Math.floor(h * 0.16);
    shout(f, put, 'PUDDLETON', y, U.CREAM, scale);
    shout(f, put, 'CAPER', y + 7 * scale, U.GOLD, scale);
    return;
  }

  // ── Bottom left: the map in the corner ──
  const mini = miniSize(cols, rows);
  if (mini !== undefined && state.mode === MODE.PLAY && state.panel === PANEL.NONE) {
    const y0 = h - mini.h - 2;
    for (let j = -1; j <= mini.h; j++) for (let i = -1; i <= mini.w; i++) put(2 + i, y0 + j, U.INK);
    paintMini(state, city, put, 2, y0, mini.w, mini.h);
  }

  // ── Top right: geese ──
  const n = geese(state);
  if (n > 0) {
    const y0 = 2;
    const x0 = w - 5 * 8 - 3;
    for (let j = -2; j < 6; j++) for (let i = -2; i < 41; i++) put(x0 + i, y0 + j, U.INK);
    // Out of sight they flicker: keep it up.
    const fading = state.heat.unseen > 30 && ((state.frame >> 3) & 1) === 1;
    for (let k = 0; k < 5; k++) stamp(k < n && !(fading && k === n - 1) ? GOOSE_HEAD : GOOSE_GONE, x0 + k * 8, y0, put);
    // How boxed in: a red line under them.
    const boxed = state.mode === MODE.NABBED ? 0 : Math.round((state.heat.nab / NAB_STEPS) * 38);
    for (let i = 0; i < boxed; i++) put(x0 + i, y0 + 5, U.RED);
  }

  // ── Bottom right: boost ──
  if (state.player.car >= 0 && state.mode === MODE.PLAY && state.panel === PANEL.NONE) {
    const len = roomy(cols, rows) ? 22 : 14;
    const x0 = w - len - 2;
    const y0 = h - 2;
    const on = Math.round(state.player.boost * len);
    for (let i = -1; i <= len; i++) {
      put(x0 + i, y0, i < 0 || i === len ? U.INK : i < on ? (state.player.boost > 0.25 ? U.TEAL : U.F_ORANGE) : U.LINE);
      put(x0 + i, y0 + 1, U.INK);
    }
  }

  // ── Who is talking ──
  if (state.talk.set >= 0 && roomy(cols, rows) && state.mode === MODE.PLAY && state.panel === PANEL.NONE) {
    const box = talkBox(cols, rows, state);
    for (let j = 0; j < 12; j++) for (let i = 0; i < 14; i++) put(box.x + i, box.y * 2 + j, U.PANEL);
    const line = SCRIPTS[state.talk.set]![state.talk.line]!;
    stamp(PORTRAITS[line.who]!, box.x + 1, box.y * 2 + (state.talk.t < 40 && (state.talk.t >> 2) % 2 === 0 ? 1 : 0), put);
  }

  // ── The lock ──
  if (state.lock.car >= 0) {
    const len = Math.min(64, w - 12);
    const x0 = Math.floor((w - len) / 2);
    const y0 = Math.floor(h * 0.66) & ~1;
    const l = state.lock;
    for (let j = -2; j < 6; j++) for (let i = -2; i < len + 2; i++) put(x0 + i, y0 + j, U.INK);
    for (let i = 0; i < len; i++) {
      const at = i / (len - 1);
      const hit = Math.abs(at - l.notch) <= l.half;
      for (let j = 0; j < 4; j++) put(x0 + i, y0 + j, hit ? U.GREEN : U.LINE);
    }
    const pip = x0 + Math.round(l.at * (len - 1));
    for (let j = -1; j < 5; j++) for (let i = 0; i < 2; i++) put(pip + i, y0 + j, U.CREAM);
  }

  // ── Big letters ──
  const big = headline(state);
  const size = roomy(cols, rows) ? 2 : 1;
  if (big !== undefined && state.note.t < 150) {
    // They drop in and stay.
    const t = state.note.t;
    const drop = ctx.reducedMotion || t > 12 ? 0 : Math.round(((12 - t) * (12 - t)) / 6);
    shout(f, put, big.text, Math.floor(h * 0.2) - drop, big.color, size);
  }
  if (state.job.kind === JOB.RACE && state.job.t < COUNTDOWN + 40) {
    const s = state.job.t < COUNTDOWN ? String(3 - Math.floor(state.job.t / 60)) : 'GO!';
    if (state.job.t > 6) shout(f, put, s, Math.floor(h * 0.36), state.job.t < COUNTDOWN ? U.CREAM : U.GREEN, size + 1);
  }
  if (state.mode === MODE.NABBED) shout(f, put, 'NABBED!', Math.floor(h * 0.16), U.RED, size + 1);
}

/** The view closes to a circle round the player, and opens again: getting nabbed, and starting. */
export function iris(state: CaperState, f: Frame, reducedMotion: boolean): void {
  const far = Math.sqrt(f.w * f.w + f.h * f.h) / 2 + 4;
  let r = far;
  if (state.mode === MODE.NABBED) {
    const t = Math.min(1, state.modeT / 46);
    r = reducedMotion ? far * 0.35 : far + (11 - far) * (1 - (1 - t) * (1 - t));
  } else if (state.mode === MODE.PLAY && state.modeT < 28 && !reducedMotion) {
    const t = state.modeT / 28;
    r = far * t * t + 6;
  }
  if (r >= far) return;
  const s = f.ts / TILE;
  const cx = Math.round(state.player.x * s) - f.left;
  const cy = Math.round(state.player.y * s) - f.top;
  for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > r * r) f.data[y * f.w + x] = U.INK;
}

// ─── In words ────────────────────────────────────────────────────────────────────────────────────

function talkBox(cols: number, rows: number, state: CaperState): { x: number; y: number; w: number } {
  const longest = SCRIPTS[state.talk.set]!.reduce((n, l) => Math.max(n, l.text.length), 0);
  const w = Math.min(cols - 4, longest + 14 + 4);
  return { x: Math.floor((cols - w) / 2), y: rows - 9, w };
}

/** `N`, `NE`, …: arrows, or letters where the font has none. */
const ARROWS = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'] as const;
const LETTERS = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'] as const;

function heading(view: Surface, dx: number, dy: number): string {
  const k = Math.round(angleOf(dx, dy) / 512) & 7;
  return view.caps.glyphTier >= 1 ? ARROWS[k]! : LETTERS[k]!;
}

/** The goal in a few words. */
export function goalText(state: CaperState): string {
  const j = state.job;
  const s = stageOf(state);
  if (s !== undefined) {
    if (s.own === true && state.player.car !== j.car && j.car >= 0 && s.k !== STAGE.SHAKE) return 'Back to your ride';
    if (s.k === STAGE.LOAD) return state.player.carry > 0 ? `Crate ${j.n + 1} of ${s.n}: into the van` : `Pick up crate ${j.n + 1} of ${s.n}`;
    if (s.k === STAGE.RAM) return `${s.goal}  ${j.n}/${s.n}`;
    if (s.k === STAGE.TAIL && j.hold > 0.1) return j.t > 240 && dist(state.player.x, state.player.y, j.x, j.y) < TAIL_NEAR + 4 ? 'Too close!' : 'Losing them!';
    return s.goal;
  }
  if (j.kind === JOB.COURIER) return 'Deliver the bread';
  if (j.kind === JOB.TAXI) return j.car >= 0 && j.stage === 0 && state.player.car !== j.car ? 'Take a taxi' : j.stage % 2 === 0 ? 'Pick up a fare' : 'Drop them off';
  if (j.kind === JOB.RACE) return 'Race';
  if (geese(state) > 0) return geese(state) === 1 ? 'Lose the goose' : 'Lose the geese';
  if (state.way.on === 1) return 'Your mark';
  if (state.story < MISSIONS.length) return `See ${CAST[MISSIONS[state.story]!.who]}`;
  return 'Puddleton is yours';
}

/** What the use key does here, or the hint of the stage. */
function promptPieces(state: CaperState, city: City, p: Pens): Piece[] {
  const a = actionAt(state, city);
  const use = (words: string): Piece[] => [[' E ', p.key], [` ${words} `, p.text]];
  switch (a.k) {
    case ACT.LOCK:
      return use(`on the green   ${'●'.repeat(state.lock.pin)}${'○'.repeat(state.lock.pins - state.lock.pin)}`);
    case ACT.TALK:
      return use(`talk to ${CAST[MISSIONS[a.id]!.who]}`);
    case ACT.GIG:
      return use(GIGS[a.id]!.title);
    case ACT.MARKET:
      return use(`${DISTRICT_NAMES[a.id]} market`);
    case ACT.SPA:
      if (a.id === 1) return [[' Not while they are watching ', p.red]];
      return use(stageOf(state)?.k === STAGE.PAINT ? 'repaint' : `repaint, ${SPA_PRICE} crumbs`);
    case ACT.GET_IN: {
      const c = state.cars.find((k) => k.id === a.id);
      return c === undefined ? [] : use(c.locked === 1 ? 'pick the lock' : c.who !== WHO.NONE ? 'borrow it' : c.kind === CAR.SCOOTER ? 'hop on' : 'hop in');
    }
    default:
      return [];
  }
}

const TIP_KEYS: Readonly<Record<string, string>> = Object.freeze({ use: 'E', move: 'Arrows', brake: 'Space', boost: 'F', map: 'M' });

/** A stage's tip with its keys set as keys. */
function tipPieces(tip: string, p: Pens): Piece[] {
  const out: Piece[] = [];
  for (const part of tip.split(/(\{\w+\})/)) {
    if (part === '') continue;
    const key = /^\{(\w+)\}$/.exec(part);
    out.push(key !== null ? [` ${TIP_KEYS[key[1]!] ?? key[1]!} `, p.key] : [` ${part.trim()} `, p.text]);
  }
  return out;
}

/** The words of the interface, on top of the picture. */
export function writeHud(state: CaperState, city: City, view: Surface, f: Frame, ctx: HudCtx): void {
  const cols = view.width;
  const rows = view.height;
  const p = pens(ctx);
  const big = roomy(cols, rows);
  if (state.mode === MODE.READY) {
    centred(view, Math.floor(rows * 0.72), [[' Space ', p.key], [' start ', p.text]]);
    return;
  }
  if (state.mode === MODE.NABBED) {
    const fee = state.note.n;
    if (state.modeT > 40) centred(view, Math.floor(rows * 0.7), [[fee > 0 ? ` The geese ate ${fee} crumbs. ` : ' Let off with a honk. ', p.text]]);
    return;
  }

  // ── What passers-by shout ──
  const s = f.ts / TILE;
  for (const d of state.peds) {
    if (d.say < 0) continue;
    const text = ` ${BARKS[d.say]!} `;
    const x = Math.round(d.x * s) - f.left - (text.length >> 1);
    const y = ((Math.round(d.y * s) - f.top) >> 1) - 3;
    if (y < 2 || y > rows - 4 || x < 0 || x + text.length > cols) continue;
    view.text(x, y, text, p.text);
  }

  // ── Top left: the goal ──
  const goal = goalPoint(state, city);
  const j = state.job;
  const row: Piece[] = [[` ${goalText(state)} `, p.text]];
  // Nowhere to go is a good answer while the geese are out.
  if (goal !== undefined && j.kind !== JOB.RACE && !(j.kind === JOB.NONE && geese(state) > 0)) {
    const far = dist(goal.x, goal.y, state.player.x, state.player.y);
    row.push([`${heading(view, goal.x - state.player.x, goal.y - state.player.y)} ${Math.round(far / 4)} m `, p.gold]);
  }
  if (j.kind === JOB.RACE) {
    const stops = roundOf(city, j.kind, j.id).length;
    row.push([`${['', '1st', '2nd', '3rd', '4th'][racePlace(state, city)]} `, p.gold], [` ${Math.min(j.stage + 1, stops)}/${stops} `, p.soft]);
  } else if (j.kind === JOB.COURIER || j.kind === JOB.TAXI) row.push([` ${j.stage}/${roundOf(city, j.kind, j.id).length} `, p.soft]);
  if (j.left > 0) row.push([` ${clockText(j.left)} `, j.left < 10 * HZ ? p.red : p.gold]);
  write(view, 1, big ? 1 : 0, row, cols - (geese(state) > 0 ? 46 : 2));

  // ── Bottom right: crumbs ──
  const crumbs: Piece[] = [];
  if ((state.prev & BTN.CRUISE) !== 0 && state.player.car >= 0) crumbs.push([state.gear < 0 ? ' reverse ' : ` gear ${state.gear} `, p.soft]);
  const load = cargoCount(state);
  if (load > 0) crumbs.push([` ${load}/${CARGO_MAX} `, p.soft]);
  crumbs.push([` ${view.caps.glyphTier >= 1 ? '◆' : '$'} ${state.crumbs} `, p.gold]);
  const cw = widthOf(view, crumbs);
  write(view, cols - cw - 1, rows - 2, crumbs);

  // ── The middle, below: who is talking, else what to do ──
  const mini = miniSize(cols, rows);
  const lineOf = state.talk.set >= 0 ? SCRIPTS[state.talk.set]![state.talk.line]! : undefined;
  if (lineOf !== undefined) {
    // The words type themselves, quickly.
    const shown = ctx.reducedMotion ? lineOf.text : lineOf.text.slice(0, Math.max(1, Math.floor(state.talk.t * 1.1)));
    if (big) {
      const box = talkBox(cols, rows, state);
      view.fill({ x: box.x + 14, y: box.y + 1, width: box.w - 14, height: 4 }, p.fill);
      view.text(box.x + 16, box.y + 2, CAST[lineOf.who]!, p.gold);
      view.text(box.x + 16, box.y + 3, shown, p.text, box.w - 17);
    } else {
      const x = mini === undefined ? 0 : mini.w + 4;
      const w = Math.min(cols - x - 1, 58);
      view.fill({ x, y: rows - 5, width: w, height: 2 }, p.fill);
      view.text(x + 1, rows - 5, CAST[lineOf.who]!, p.gold);
      view.text(x + 1, rows - 4, shown, p.text, w - 2);
    }
  }
  let prompt = promptPieces(state, city, p);
  // Boxed in: the one thing that matters now.
  if (state.heat.nab > NAB_STEPS * 0.2) prompt = [[' Move! ', p.red]];
  const stage = stageOf(state);
  if (prompt.length === 0 && stage?.tip !== undefined && j.t < 900) prompt = tipPieces(stage.tip, p);
  // The way back into a job that failed comes first: after a nabbing there is always a scooter at hand.
  if (state.retry.t > 0 && j.kind === JOB.NONE) prompt = [[' R ', p.key], [' try again ', p.text], ...(prompt.length > 0 ? ([['  ', p.text]] as Piece[]) : []), ...prompt];
  if (prompt.length > 0) {
    // Clear of the map in the corner and the crumbs in the other.
    const w = widthOf(view, prompt);
    const from = mini === undefined ? 1 : mini.w + 4;
    const to = cols - cw - 2;
    write(view, Math.max(from, Math.min(Math.floor((cols - w) / 2), to - w)), rows - 2, prompt, to - from);
  }

  // ── A note that needs no big letters, or the small print of one that does ──
  const n = state.note;
  if (n.t < 150) {
    const y = headline(state) !== undefined ? Math.floor(rows * 0.2) + (big ? 7 : 4) : big ? 3 : 2;
    if (n.k === NOTE.DONE && n.n > 0) centred(view, y, [[` +${n.n} crumbs `, p.gold]]);
    else if (n.k === NOTE.DONE) centred(view, y, [[' Free bread for everybody. The city is yours. ', p.text]]);
    else if (n.k === NOTE.CLEAR) centred(view, y, [[' They lost you ', p.green]]);
    else if (n.k === NOTE.GOLD) centred(view, y, [[` Golden Crumb ${n.n}/${city.crumbs.length} `, p.gold]]);
    else if (n.k === NOTE.DISTRICT && n.t < 110 && n.n < DISTRICTS) centred(view, y, [[` ${DISTRICT_NAMES[n.n]} `, p.text]]);
  }
  if (state.mode === MODE.PAUSED) {
    centred(view, Math.floor(rows / 2) - 1, [['  Paused  ', p.gold]]);
    centred(view, Math.floor(rows / 2), [[' P ', p.key], [' go on ', p.text]]);
  }
}

// ─── Panels ──────────────────────────────────────────────────────────────────────────────────────

/** Columns kept for the map's key. */
export function mapSide(cols: number): number {
  return cols >= 110 ? 22 : 16;
}

export function mapLayout(cols: number, rows: number): MapBox {
  return mapBox(cols, rows * 2, mapSide(cols), 4);
}

export function writeMap(state: CaperState, city: City, view: Surface, ctx: HudCtx): void {
  const cols = view.width;
  const rows = view.height;
  const p = pens(ctx);
  const box = mapLayout(cols, rows);
  const x = Math.min(cols - mapSide(cols) + 1, box.x + box.w + 3);
  view.text(x, 1, 'Puddleton', p.gold);
  let y = 3;
  const dot = view.caps.glyphTier >= 1 ? '■' : '*';
  const colors = [p.gold, p.green, { ...p.gold, ...(ctx.mono || ctx.ansi16 ? {} : { fg: rgb(0xf2, 0x8a, 0x2c) }) }, p.teal];
  MARKS.forEach((m, i) => {
    if (m.name === 'Side job' && state.story === 0) return;
    view.text(x, y, dot, colors[i]!);
    view.text(x + 2, y, m.name, p.text);
    y++;
  });
  // Names on the districts, where there is room for them.
  if (box.scale > 0.3) {
    for (let d = 0; d < DISTRICTS; d++) {
      const at = mapPixel(box, city.centres[d]!.x, city.centres[d]!.y);
      const name = ` ${DISTRICT_NAMES[d]} `;
      view.text(at.x - (name.length >> 1), at.y >> 1, name, p.text);
    }
  }
  const foot: Piece[] = [[' Enter ', p.key], [state.way.on === 1 ? ' move or lift the mark  ' : ' mark a place  ', p.text], [' M ', p.key], [' back ', p.text]];
  write(view, Math.max(1, box.x), rows - 1, foot, cols - 2);
}

function card(view: Surface, w: number, h: number, p: Pens): { x: number; y: number } {
  const x = Math.max(0, Math.floor((view.width - w) / 2));
  const y = Math.max(0, Math.floor((view.height - h) / 2));
  view.fill({ x, y, width: Math.min(w, view.width), height: Math.min(h, view.height) }, p.fill);
  return { x, y };
}

const MEDAL = ['·', '●', '●', '●'] as const;

/** Jobs done, medals won, crumbs found. What is to come stays a surprise. */
export function writeLog(state: CaperState, city: City, view: Surface, ctx: HudCtx): void {
  const p = pens(ctx);
  const g1 = view.caps.glyphTier >= 1;
  // Side jobs come after the first delivery.
  const gigs = state.story > 0;
  const two = gigs && view.width >= 70;
  const w = Math.min(view.width, two ? 66 : 34);
  const story = Math.min(state.story + 1, MISSIONS.length);
  const h = Math.min(view.height, 7 + Math.max(story + (state.story + 1 < MISSIONS.length ? 1 : 0), two ? GIGS.length : 0));
  const at = card(view, w, h, p);
  const x = at.x + 3;
  let y = at.y + 1;
  view.text(x, y, 'The story', p.gold);
  y += 2;
  for (let i = 0; i < story; i++, y++) {
    const done = i < state.story;
    view.text(x, y, done ? (g1 ? '✓' : 'x') : g1 ? '›' : '>', done ? p.green : p.gold);
    view.text(x + 2, y, MISSIONS[i]!.title, done ? p.soft : p.text);
  }
  const left = MISSIONS.length - story;
  if (left > 0) view.text(x + 2, y, `${left} to go`, p.soft);
  if (two) {
    const gx = at.x + 32;
    view.text(gx, at.y + 1, 'Side jobs', p.gold);
    GIGS.forEach((g, i) => {
      const m = state.medals[i]!;
      view.text(gx, at.y + 3 + i, g1 ? MEDAL[m]! : ' BSG'[m]!, m === 3 ? p.gold : m === 2 ? p.text : m === 1 ? p.red : p.soft);
      view.text(gx + 2, at.y + 3 + i, g.title, m > 0 ? p.text : p.soft);
      if (state.times[i]! > 0) view.text(at.x + w - 7, at.y + 3 + i, clockText(state.times[i]!), p.soft);
    });
  }
  const foot = at.y + h - 2;
  write(view, x, foot, [[' Tab ', p.key], [' back ', p.text]]);
  const found: Piece[] = [['Golden Crumbs ', p.soft], [`${state.goldenFound}/${city.crumbs.length}`, p.gold]];
  write(view, two ? at.x + 32 : at.x + w - 3 - widthOf(view, found), foot, found);
}

/** Buying and selling. */
export function writeMarket(state: CaperState, view: Surface, ctx: HudCtx): void {
  const p = pens(ctx);
  const g1 = view.caps.glyphTier >= 1;
  const { x, y, w, h } = marketBox(view.width, view.height);
  card(view, w, h, p);
  const d = state.district;
  view.text(x + 3, y + 1, `${DISTRICT_NAMES[d]} market`, p.gold);
  const purse = `${g1 ? '◆' : '$'} ${state.crumbs}`;
  view.text(x + w - 3 - purse.length, y + 1, purse, p.gold);
  GOODS.forEach((good, i) => {
    const pick = i === state.sel;
    const ry = y + 3 + i;
    const price = priceOf(state, i, d);
    const share = price / good.base;
    if (pick) view.fill({ x: x + 1, y: ry, width: w - 2, height: 1 }, p.pick);
    view.text(x + 3, ry, good.name, pick ? p.pick : p.text);
    const cost = String(price).padStart(4);
    view.text(x + 18, ry, cost, pick ? p.pick : p.text);
    // Buy where it is cheap, sell where it is pricey: the one thing a trader looks for.
    const word = share < 0.8 ? 'cheap' : share > 1.3 ? 'pricey' : '';
    if (word !== '') view.text(x + 24, ry, word, pick ? p.pickSoft : share < 1 ? p.green : state.cargo[i]! > 0 ? p.gold : p.red);
    if (state.cargo[i]! > 0) view.text(x + w - 5, ry, `x${state.cargo[i]}`, pick ? p.pick : p.gold);
  });
  const sel = state.sel;
  const held = state.cargo[sel]!;
  const gain = held > 0 ? Math.round(offerOf(state, sel, d) - state.cargoCost[sel]! / held) : 0;
  const foot = y + h - 2;
  const arrows = g1 ? ['←', '→'] : ['<', '>'];
  write(view, x + 3, foot, [[` ${arrows[0]} `, p.key], [held > 0 ? ` sell ${gain >= 0 ? '+' : ''}${gain} ` : ' sell ', held > 0 ? (gain >= 0 ? p.green : p.red) : p.soft], [` ${arrows[1]} `, p.key], [' buy ', p.text]]);
  const load = `${cargoCount(state)}/${CARGO_MAX}`;
  view.text(x + w - 3 - load.length, foot, load, p.soft);
  if (state.tip.until > state.minutes && state.tip.district !== d) {
    const tip = `Tip: ${DISTRICT_NAMES[state.tip.district]} pays double for ${GOODS[state.tip.good]!.name.toLowerCase()}`;
    if (y + h < view.height && tip.length + 2 <= view.width) centred(view, y + h, [[` ${tip} `, p.teal]]);
  }
}

export function marketBox(cols: number, rows: number): { x: number; y: number; w: number; h: number } {
  const w = Math.min(cols, 42);
  const h = GOODS.length + 6;
  return { x: Math.max(0, Math.floor((cols - w) / 2)), y: Math.max(0, Math.floor((rows - h) / 2)), w, h };
}
