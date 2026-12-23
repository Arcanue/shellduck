/**
 * Quack Bluff's renderer: the pond table in a view of any size (layout.ts places it).
 *
 * - The other ducks sit across the top: a speech bubble with their bid or a line, a hat, a little
 *   duck and its name, a cup that rattles while the dice roll, and dots for the dice they have left.
 * - The pond in the middle holds the bid on the table, whose turn it is, and on a call the count:
 *   the cups lift and the matching dice light up one at a time, then the verdict.
 * - Your duck and dice sit bottom left, the bid wheel and the BID / BLUFF! / SPOT ON buttons bottom
 *   right; a log of the match runs down the right on wide views; a status line along the bottom.
 *
 * Hidden dice: the renderer reads the local seat's dice through `seatView` and other seats' dice only
 * from the public call record once the cups are up. It never reads `state.dice` itself, so a frame
 * cannot show a hidden die (render.test.ts swaps the hidden dice and compares frames).
 *
 * Text takes theme tokens checked for 4.5:1 against what it sits on (the contrast test runs every
 * built-in theme); the ducks' own colours are used for text only where they read. Without colour
 * the dice are bracketed digits, the counted ones bold and inverse. Rendering never changes state.
 */

import type { Color, DrawCtx, Rect, RenderCtx, SeatInfo, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, hex, legibleOn, mix } from '../../engine/contracts/index.js';
import { bidChance } from './bot.js';
import { CHARACTERS, TALK } from './characters.js';
import { type DieSize, type QbLayout, type SeatCard, diceWidth, dieWidth, qbLayout, topSeats } from './layout.js';
import { drawOwnTalkLabel } from '../../engine/util/talk-bubble.js';
import { TITLE, drawTable, wheelGone, wideLabel } from './render-table.js';
import { bidWords, dieMatches, isRaise } from './rules.js';
import { SETUP_LABELS, SETUP_ROWS, qbSetupCard, setupAllowed, setupValue } from './setup.js';
import { LIFT_FRAMES, POP_FRAMES, ROLL_FRAMES, canNext, seatView, totalDice, type Bubble, type QbGame } from './state.js';

/** What the renderer reads from the context. */
export type QbRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player' | 'seats' | 'quitKey' | 'menuOpen' | 'talk' | 'me'>;

const WHITE = hex('#FFFFFF');
const BLACK = hex('#000000');
const IVORY = hex('#F4EBD9');
const PIP = hex('#2A2622');
const GOLD = hex('#F2C14E');
const DUSK = hex('#9A948A');

export interface Look {
  readonly mono: boolean;
  readonly half: boolean;
  readonly g1: boolean;
  readonly base: Color;
  readonly raised: Color;
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly onAccent: Color;
  readonly border: Color;
  readonly pond: Color;
  readonly danger: Color;
  readonly info: Color;
  readonly beak: Color;
  readonly you: Color;
  readonly reduced: boolean;
}

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const t = ctx.theme;
  const mono = view.caps.colorDepth === 'mono';
  const on = (c: Color, bg: Color, min = MIN_TEXT_CONTRAST): Color => legibleOn(c, bg, min, [t.text.secondary, t.text.primary]);
  return {
    mono,
    half: !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half'),
    g1: view.caps.glyphTier >= 1,
    base: t.surface.base,
    raised: t.surface.raised,
    text: t.text.primary,
    muted: on(t.text.muted, t.surface.base),
    accent: t.accent.primary,
    onAccent: legibleOn(t.text.onAccent, t.accent.primary, MIN_TEXT_CONTRAST, [BLACK, WHITE]),
    border: legibleOn(t.border.strong, t.surface.base, MIN_GLYPH_CONTRAST, [t.text.muted, t.text.primary]),
    pond: legibleOn(t.brand.pondTeal, t.surface.base, MIN_GLYPH_CONTRAST, [t.border.strong, t.text.primary]),
    danger: t.status.danger,
    info: t.status.info,
    beak: legibleOn(t.brand.beak, t.surface.base, MIN_GLYPH_CONTRAST, [t.text.primary]),
    you: on(t.brand.duckYellow, t.surface.base),
    reduced: ctx.reducedMotion,
  };
}

const g = (look: Look, uni: string, ascii: string): string => (look.g1 ? uni : ascii);

/** A style for text in `fg` on `bg` (made legible), or the mono form. */
export function ink(look: Look, fg: Color, bg: Color, attrs = 0): Style {
  if (look.mono) return attrs === 0 ? {} : { attrs };
  return { fg: legibleOn(fg, bg, MIN_TEXT_CONTRAST, [look.text, BLACK, WHITE]), bg, ...(attrs !== 0 ? { attrs } : {}) };
}

// ─── Names ───────────────────────────────────────────────────────────────────────────────────────

/**
 * A seat's name: "You" for the local seat, a provider's or a remote player's own name, else its
 * duck's name (bots and house ducks).
 */
export function seatName(state: Pick<QbGame, 'cast'>, seat: number, local: number, seats?: readonly SeatInfo[]): string {
  if (seat === local) return 'You';
  const info = seats?.[seat];
  if (info !== undefined && (info.kind === 'provider' || info.kind === 'remote')) {
    const n = info.name.trim();
    if (n !== '') return n;
  }
  return CHARACTERS[state.cast[seat] ?? 0]!.name;
}

function capital(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/** What a seat says beside its bid or call: a provider's own words, or a line of its duck. */
export function saidWith(b: Bubble): string {
  return b.quip !== '' ? b.quip : b.line >= 0 ? (TALK[b.line]?.text ?? '') : '';
}

/** A seat's bubble; what it answers the player stands where its own words would. */
export function bubbleOf(state: QbGame, seat: number, ctx: Pick<QbRenderCtx, 'talk'>): Bubble {
  const b = state.bubbles[seat]!;
  const { talk } = ctx;
  if (talk === undefined || talk.seat !== seat || talk.text === '') return b;
  return { ...b, kind: b.kind === 'none' || b.kind === 'line' ? 'quip' : b.kind, quip: talk.text };
}

/** The words in a seat's speech bubble. */
export function bubbleText(b: Bubble): string {
  const line = saidWith(b);
  switch (b.kind) {
    case 'bid':
      return `${capital(bidWords(b))}.${line === '' ? '' : ` ${line}`}`;
    case 'call':
      return `Bluff!${line === '' ? '' : ` ${line}`}`;
    case 'exact':
      return `Spot on!${line === '' ? '' : ` ${line}`}`;
    case 'line':
      return line;
    case 'quip':
      return b.quip;
    default:
      return '';
  }
}

/** Splits `text` into at most `rows` lines of `width` columns (word wrap, last line cut with …). */
export function wrap(text: string, width: number, rows: number): string[] {
  if (width <= 0 || rows <= 0) return [];
  const words = text.split(' ').filter((w) => w !== '');
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur === '' ? w : `${cur} ${w}`;
    if (next.length <= width) {
      cur = next;
      continue;
    }
    if (cur !== '') out.push(cur);
    cur = w.length > width ? w.slice(0, width) : w;
  }
  if (cur !== '') out.push(cur);
  if (out.length > rows) {
    const kept = out.slice(0, rows);
    const last = kept[rows - 1]!;
    kept[rows - 1] = last.length >= width ? `${last.slice(0, width - 1)}…` : `${last}…`;
    return kept;
  }
  return out;
}

// ─── Entry ───────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.render`. */
export function renderQb(state: QbGame, surface: Surface, ctx: QbRenderCtx): void {
  if (surface.width <= 0 || surface.height <= 0) return;
  const look = lookFor(surface, ctx);
  const view = look.g1 ? surface : asciiSurface(surface);
  const attract = ctx.mode === 'attract';
  const local = attract || ctx.player < 0 || ctx.player >= state.n ? -1 : ctx.player;
  const lay = qbLayout(view.width, view.height, state.n, local);
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.base, fg: look.text });
  const names = Array.from({ length: state.n }, (_, p) => seatName(state, p, local, ctx.seats));
  if (lay.compact) {
    drawCompact(view, lay, look, state, names, local, ctx);
    if (state.setup !== null && local >= 0 && ctx.menuOpen !== true) drawSetup(view, lay, look, state);
    return;
  }
  const setup = state.setup !== null && local >= 0 && ctx.menuOpen !== true && !state.helpOpen[local];
  const card = setup ? qbSetupCard(view.width, view.height, lay.wheel?.rect.y, lay.pond.y) : undefined;
  // Before the match the table only waits, in the dark: under the card, and under the rules read from it.
  const waits = card !== undefined ? { y: card.titleY, rows: card.titleRows } : state.setup !== null && local >= 0 ? { y: 0, rows: 0 } : undefined;
  if (look.half) drawTable(view, lay, look, state, names, local, ctx, waits);
  else {
    for (const card of lay.cards) drawCard(view, card, look, state, names, local, ctx);
    drawPond(view, lay, look, state, names, local, ctx);
    if (lay.hand !== undefined && waits === undefined) {
      drawHand(view, lay, look, state, local);
      drawOwnWords(view, lay, state, ctx);
    }
    if (lay.wheel !== undefined && waits === undefined) drawWheel(view, lay, look, state, local, ctx.mode === 'lan');
  }
  if (setup) drawSetup(view, lay, look, state);
  if (local >= 0 && state.helpOpen[local] && ctx.menuOpen !== true) drawHelp(view, lay, look, state);
}

// ─── Glyph tier 0 ────────────────────────────────────────────────────────────────────────────────

const ASCII_TEXT: Readonly<Record<string, string>> = Object.freeze({ '·': '|', '↑': '^', '↓': 'v', '←': '<', '→': '>', '×': 'x', '…': '.', '–': '-', '›': '>', '—': '-' });

/** `text` with the arrows, dots and dashes of the copy spelled in ASCII. */
export function asciiText(text: string): string {
  return text.replace(/[·↑↓←→×…–›—]/g, (c) => ASCII_TEXT[c] ?? c);
}

/** On glyph tier 0, every string the renderer writes goes through `asciiText`. */
function asciiSurface(view: Surface): Surface {
  return new Proxy(view, {
    get(target, prop) {
      if (prop === 'text') return (x: number, y: number, str: string, style?: Style, maxWidth?: number): number => target.text(x, y, asciiText(str), style, maxWidth);
      if (prop === 'set') return (x: number, y: number, glyph: string, style?: Style): number => target.set(x, y, asciiText(glyph), style);
      if (prop === 'box') return (rect: Rect, options?: Parameters<Surface['box']>[1]): void => target.box(rect, options?.title === undefined ? options : { ...options, title: asciiText(options.title) });
      if (prop === 'view') return (rect: Rect): Surface => asciiSurface(target.view(rect));
      const v: unknown = Reflect.get(target, prop, target);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

// ─── Dice ────────────────────────────────────────────────────────────────────────────────────────

/** Pip positions (row, col in a 3×3 grid) per face. */
const PIPS: readonly (readonly (readonly [number, number])[])[] = Object.freeze([
  [],
  [[1, 1]],
  [
    [0, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [1, 1],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 2],
    [2, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 2],
    [1, 1],
    [2, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [1, 0],
    [2, 0],
    [0, 2],
    [1, 2],
    [2, 2],
  ],
]);

export type DieMark = 'plain' | 'counted' | 'dim';

/** One die at (x, y): a bracketed digit, a 5×3 face with pips, or a 9×5 boxed face. */
export function drawDie(view: Surface, x: number, y: number, face: number, size: DieSize, look: Look, mark: DieMark): void {
  if (look.mono) {
    const attrs = mark === 'counted' ? Attr.Bold | Attr.Inverse : mark === 'dim' ? Attr.Dim : 0;
    const s: Style = attrs === 0 ? {} : { attrs };
    if (size === 'tiny') {
      view.set(x, y, String(face), s);
      return;
    }
    if (size === 'small') {
      view.text(x, y, `[${face}]`, s);
      return;
    }
    // Three looks that differ in shape, not only in weight: a solid die (plain), a solid die with a
    // star in its corner (counted), a hollow bracketed face (dim: not matching the bid).
    const w = dieWidth(size);
    const h = size === 'large' ? 5 : 3;
    if (mark === 'dim') {
      view.fill({ x, y, width: w, height: h }, {});
      const mid = y + Math.floor(h / 2);
      view.set(x, mid, '[', { attrs: Attr.Dim });
      view.set(x + w - 1, mid, ']', { attrs: Attr.Dim });
      pips(view, x, y, face, size, look, { attrs: Attr.Dim });
      return;
    }
    const solid: Style = { attrs: Attr.Inverse | (mark === 'counted' ? Attr.Bold : 0) };
    view.fill({ x, y, width: w, height: h }, solid);
    pips(view, x, y, face, size, look, solid);
    if (mark === 'counted') view.set(x, y, '*', solid);
    return;
  }
  const bg = mark === 'counted' ? GOLD : mark === 'dim' ? DUSK : IVORY;
  const fg = PIP;
  if (size === 'tiny') {
    view.set(x, y, String(face), { fg, bg, attrs: Attr.Bold });
    return;
  }
  if (size === 'small') {
    view.text(x, y, ` ${face} `, { fg, bg, attrs: Attr.Bold });
    return;
  }
  const w = dieWidth(size);
  const h = size === 'large' ? 5 : 3;
  view.fill({ x, y, width: w, height: h }, { bg, fg });
  pips(view, x, y, face, size, look, { fg, bg, attrs: Attr.Bold });
}

function pips(view: Surface, x: number, y: number, face: number, size: DieSize, look: Look, style: Style): void {
  const pip = g(look, '●', 'o');
  for (const [r, c] of PIPS[face] ?? []) {
    if (size === 'large') view.set(x + Math.round(2 + c * 2.5), y + 1 + r, pip, style);
    else view.set(x + 1 + c, y + r, pip, style);
  }
}

/** A row of dice; `marks[i]` per die. Returns the columns used. */
function drawDiceRow(view: Surface, x: number, y: number, dice: readonly number[], size: DieSize, look: Look, marks?: readonly DieMark[], gap = size === 'small' ? 0 : 1): number {
  const step = dieWidth(size) + gap;
  dice.forEach((d, i) => drawDie(view, x + i * step, y, d, size, look, marks?.[i] ?? 'plain'));
  return diceWidth(dice.length, size, gap);
}

// ─── Reveal bookkeeping ──────────────────────────────────────────────────────────────────────────

/** How many matching dice the count has reached (0 before the cups are up). */
export function countedSoFar(state: QbGame): number {
  const c = state.call;
  if (c === null) return 0;
  if (state.phase === 'over') return c.count;
  if (state.phase !== 'reveal' || state.phaseFrames < LIFT_FRAMES) return 0;
  return Math.min(c.count, Math.floor((state.phaseFrames - LIFT_FRAMES) / c.countStep) + 1);
}

/** True once the cups are up (the call's hands are public). */
export function cupsUp(state: QbGame): boolean {
  return state.call !== null && (state.phase === 'over' || (state.phase === 'reveal' && state.phaseFrames >= LIFT_FRAMES));
}

/**
 * Marks for every seat's revealed dice: counted (lit), still to count (plain) or not matching
 * (dim). Dice are counted in table order (the top row left to right, then the local hand).
 */
export function revealMarks(state: QbGame, local: number): DieMark[][] {
  const c = state.call;
  const out: DieMark[][] = Array.from({ length: state.n }, () => []);
  if (c === null || !cupsUp(state)) return out;
  const order = [...topSeats(state.n, local), ...(local >= 0 ? [local] : [])];
  let k = 0;
  const reached = countedSoFar(state);
  for (const seat of order) {
    const hand = c.hands[seat] ?? [];
    out[seat] = hand.map((d) => {
      if (!dieMatches(d, c.bid.face, state.rules)) return 'dim';
      k++;
      return k <= reached ? 'counted' : 'plain';
    });
  }
  return out;
}

// ─── Seat cards ──────────────────────────────────────────────────────────────────────────────────

function drawCard(view: Surface, card: SeatCard, look: Look, state: QbGame, names: readonly string[], local: number, ctx: QbRenderCtx): void {
  const seat = card.seat;
  const ch = CHARACTERS[state.cast[seat] ?? 0]!;
  const out = state.counts[seat] === 0 && !(state.call !== null && cupsUp(state) && (state.call.hands[seat]?.length ?? 0) > 0);
  const colour = ch.colour;
  const nameFg = legibleOn(colour, look.base, MIN_TEXT_CONTRAST, [look.text]);
  const turn = state.phase === 'bid' && state.turn === seat;
  const cx = card.rect.x + Math.floor(card.rect.width / 2);

  // Speech bubble.
  const b = bubbleOf(state, seat, ctx);
  let text = bubbleText(b);
  if (text === '' && turn) text = '.'.repeat(1 + (Math.floor(ctx.timeMs / 300) % 3));
  if (text !== '' && card.bubble.height >= 3) {
    const fresh = b.frames < POP_FRAMES * 4 && !look.reduced;
    const callish = b.kind === 'call' || b.kind === 'exact';
    const borderFg = callish ? legibleOn(look.danger, look.base, MIN_GLYPH_CONTRAST, [look.text]) : fresh ? legibleOn(look.accent, look.base, MIN_GLYPH_CONTRAST, [look.text]) : look.border;
    const bw = Math.min(card.bubble.width, Math.max(8, Math.min(card.bubble.width, text.length + 4)));
    const bx = card.bubble.x + Math.floor((card.bubble.width - bw) / 2);
    const rect: Rect = { x: bx, y: card.bubble.y, width: bw, height: card.bubble.height };
    view.box(rect, { border: 'rounded', style: look.mono ? {} : { fg: borderFg, bg: look.base }, fill: look.mono ? {} : { bg: look.raised } });
    const lines = wrap(text, bw - 2, card.bubble.height - 2);
    const tStyle = ink(look, callish ? look.danger : look.text, look.raised, callish ? Attr.Bold : 0);
    lines.forEach((l, i) => view.text(bx + 1 + Math.floor((bw - 2 - l.length) / 2), card.bubble.y + 1 + i, l, tStyle, bw - 2));
  }

  // Hat and head.
  const name = names[seat]!;
  const label = `${turn ? g(look, '▸', '>') : ' '}${name}`;
  // A card too narrow for the longest name beside the head: every head goes where the hat was, over its name.
  const over = card.rect.width < 5 + Math.max(...topSeats(state.n, local).map((p) => names[p]!.length));
  const headW = (over ? 0 : 4) + label.length;
  const hx = card.rect.x + Math.max(0, Math.floor((card.rect.width - headW) / 2));
  const hy = over ? card.hatY : card.headY;
  const fx = over ? cx - 1 : hx;
  const hatFg = look.mono ? {} : { fg: legibleOn(colour, look.base, MIN_GLYPH_CONTRAST, [look.text]), bg: look.base };
  if (!over) view.text(hx, card.hatY, g(look, ch.hat, ch.hatAscii), hatFg);
  if (look.mono) {
    view.text(fx, hy, `(${g(look, '•', 'o')}>`, out ? { attrs: Attr.Dim } : {});
  } else {
    view.text(fx, hy, `(${g(look, '•', 'o')}`, { fg: legibleOn(colour, look.base, MIN_GLYPH_CONTRAST, [look.text]), bg: look.base });
    view.text(fx + 2, hy, '>', { fg: look.beak, bg: look.base });
  }
  const nameStyle: Style = look.mono ? { attrs: turn ? Attr.Inverse | Attr.Bold : out ? Attr.Dim : Attr.Bold } : turn ? { fg: look.onAccent, bg: look.accent, attrs: Attr.Bold } : { fg: out ? look.muted : nameFg, bg: look.base, attrs: Attr.Bold };
  const nx = hx + (over ? 0 : 4);
  view.text(nx, card.headY, label, nameStyle, Math.max(0, card.rect.x + card.rect.width - nx));

  // Cup, or the revealed dice.
  if (cupsUp(state)) {
    const hand = state.call!.hands[seat] ?? [];
    const marks = revealMarks(state, local)[seat];
    // Spaced apart, so the dice read as dice and not as one bar: three-column dice when the card has
    // room, else one-cell dice.
    const size: DieSize = diceWidth(hand.length, 'small', 1) <= card.rect.width ? 'small' : 'tiny';
    const w = diceWidth(hand.length, size, 1);
    if (hand.length > 0) drawDiceRow(view, cx - Math.floor(w / 2), card.cupY + (card.cupH > 2 ? 1 : 0), hand, size, look, marks, 1);
    const n = marks?.filter((m) => m !== 'dim').length ?? 0;
    if (hand.length > 0) view.text(cx - 2, card.cupY + card.cupH - 1, `+${n}`, ink(look, look.text, look.base, Attr.Bold));
  } else if (!out) {
    const shake = state.phase === 'roll' && !look.reduced && state.phaseFrames < ROLL_FRAMES ? ((Math.floor(state.phaseFrames / 2) % 3) - 1) : 0;
    drawCup(view, cx - 4 + shake, card.cupY, card.cupH, colour, look);
  }

  // Dice left.
  const left = state.counts[seat]!;
  const dots = out ? 'out' : `${g(look, '●', 'o').repeat(left)}${g(look, '○', '.').repeat(Math.max(0, state.rules.startDice - left))}`;
  const tag = card.rect.width >= 16 && !out && ctx.mode !== 'lan' ? ` ${ch.tag}` : '';
  const line = `${dots}${tag}`;
  view.text(cx - Math.floor(line.length / 2), card.countY, dots, look.mono ? (out ? { attrs: Attr.Dim } : {}) : { fg: out ? look.muted : legibleOn(colour, look.base, MIN_GLYPH_CONTRAST, [look.text]), bg: look.base });
  if (tag !== '') view.text(cx - Math.floor(line.length / 2) + dots.length, card.countY, tag, look.mono ? { attrs: Attr.Dim } : { fg: look.muted, bg: look.base });
}

/** An upturned cup, 9 columns wide, in half-block pixels (or ASCII). */
function drawCup(view: Surface, x: number, y: number, h: number, colour: Color, look: Look): void {
  if (look.half) {
    const ph = h * 2;
    const dark = mix(colour, BLACK, 0.35);
    const light = mix(colour, WHITE, 0.35);
    for (let py = 0; py < ph; py++) {
      const rim = py === ph - 1;
      const inset = rim ? 0 : Math.max(1, Math.floor(((ph - 1 - py) * 2) / ph) + 1);
      for (let px = inset; px < 9 - inset; px++) view.plot(x + px, y * 2 + py, rim ? dark : px === inset ? light : colour);
    }
    return;
  }
  const s: Style = look.mono ? {} : { fg: legibleOn(colour, look.base, MIN_GLYPH_CONTRAST, [look.text]), bg: look.base };
  if (h >= 3) view.text(x + 2, y, '.---.', s);
  view.text(x + 1, y + h - 2, '|     |', s);
  view.text(x, y + h - 1, '/_______\\', s);
}

// ─── The pond ────────────────────────────────────────────────────────────────────────────────────

/** The pond's felt: the base tinted toward pond teal. */
function feltOf(look: Look, ctx: DrawCtx): Color {
  return mix(look.base, ctx.theme.brand.pondTeal, 0.14);
}

/** A 3×5 digit font for the big bid quantity (rows top to bottom, bit 2 = left). */
const DIGITS: readonly (readonly number[])[] = Object.freeze([
  [7, 5, 5, 5, 7],
  [2, 6, 2, 2, 7],
  [7, 1, 7, 4, 7],
  [7, 1, 7, 1, 7],
  [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7],
  [7, 4, 7, 5, 7],
  [7, 1, 2, 2, 2],
  [7, 5, 7, 5, 7],
  [7, 5, 7, 1, 7],
]);

/** Draws `n` in 6×5-cell pixel digits at (x, y); returns the columns used. */
function bigNumber(view: Surface, x: number, y: number, n: number, colour: Color): number {
  const text = String(n);
  for (let i = 0; i < text.length; i++) {
    const rows = DIGITS[text.charCodeAt(i) - 48] ?? DIGITS[0]!;
    const ox = x + i * 8;
    rows.forEach((bits, r) => {
      for (let c = 0; c < 3; c++) {
        if (((bits >> (2 - c)) & 1) === 0) continue;
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) view.plot(ox + c * 2 + dx, y * 2 + r * 2 + dy, colour);
      }
    });
  }
  return text.length * 8 - 2;
}

function drawPond(view: Surface, lay: QbLayout, look: Look, state: QbGame, names: readonly string[], local: number, ctx: QbRenderCtx): void {
  const r = lay.pond;
  if (r.height < 3) return;
  const felt = look.mono ? look.base : feltOf(look, ctx);
  view.box(r, { border: 'rounded', style: look.mono ? {} : { fg: look.pond, bg: look.base }, fill: look.mono ? {} : { bg: felt }, title: `Round ${state.round}${state.match > 0 ? ` · match ${state.match + 1}` : ''}`, titleStyle: ink(look, look.text, look.base, Attr.Bold) });
  if (lay.help !== undefined && local >= 0) view.text(lay.help.x, lay.help.y, '[?]', look.mono ? {} : { fg: look.pond, bg: look.base });
  const inner: Rect = { x: r.x + 2, y: r.y + 1, width: r.width - 4, height: r.height - 2 };
  const lines = pondLines(state, names, local, false);
  const dieSize: DieSize = lay.big && inner.height >= 14 ? 'large' : inner.height >= 9 ? 'medium' : 'small';
  const read = inner.height >= 11 ? yourRead(state, local) : '';
  if (read !== '') lines.push({ text: read, kind: 'muted' });
  const bid = state.bid;
  const showBid = bid !== null && state.phase !== 'roll';
  const dieH = showBid ? (dieSize === 'large' ? 5 : dieSize === 'medium' ? 3 : 1) : 0;
  const total = lines.length + (showBid ? dieH + 1 : 0);
  let y = inner.y + Math.max(0, Math.floor((inner.height - total) / 2));
  const centre = (text: string, style: Style): void => {
    const w = Math.min(text.length, inner.width);
    view.text(inner.x + Math.max(0, Math.floor((inner.width - w) / 2)), y, text, style, inner.width);
    y++;
  };
  if (showBid) {
    // The bid: the quantity (big pixel digits on large tables), "×" and a die of the face.
    const times = g(look, '×', 'x');
    const dw = dieSize === 'large' ? 9 : dieSize === 'medium' ? 5 : 3;
    const pixelQty = dieSize === 'large' && look.half;
    const qtyW = pixelQty ? String(bid.qty).length * 8 - 2 : String(bid.qty).length;
    const w = qtyW + 3 + dw;
    const x = inner.x + Math.max(0, Math.floor((inner.width - w) / 2));
    if (pixelQty) bigNumber(view, x, y, bid.qty, look.text);
    else view.text(x, y + Math.floor(dieH / 2), String(bid.qty), ink(look, look.text, felt, Attr.Bold));
    view.text(x + qtyW + 1, y + Math.floor(dieH / 2), times, ink(look, look.text, felt, Attr.Bold));
    drawDie(view, x + qtyW + 3, y, bid.face, dieSize, look, 'plain');
    y += dieH + 1;
  }
  for (const l of lines) {
    if (y >= inner.y + inner.height) break;
    centre(l.text, l.kind === 'accent' ? ink(look, look.accent, felt, Attr.Bold) : l.kind === 'danger' ? ink(look, look.danger, felt, Attr.Bold) : l.kind === 'muted' ? ink(look, look.muted, felt) : ink(look, look.text, felt, l.kind === 'bold' ? Attr.Bold : 0));
  }
  if (inner.height >= 6) ripples(view, inner.x, inner.width, [inner.y, inner.y + inner.height - 1], look, felt, ctx);
}

/** Cells between two ripple marks on the pond's top and bottom rows. */
const RIPPLE_GAP = 8;
/** Milliseconds a ripple stays before it moves one cell on (five moves a second). */
const RIPPLE_MS = 200;

/**
 * Ripples that drift along rows of the pond (its first and last, or the blank rows of the compact view): the table is otherwise still between bids, and
 * a picker preview that never changed would look frozen (and would not be a demo). Only blank cells are
 * touched, so no word or die is ever drawn over, and reduced motion and mono terminals get none.
 */
function ripples(view: Surface, x0: number, width: number, rows: readonly number[], look: Look, felt: Color, ctx: QbRenderCtx): void {
  if (look.reduced || look.mono || width < RIPPLE_GAP) return;
  const phase = Math.floor(ctx.timeMs / RIPPLE_MS) % RIPPLE_GAP;
  const style: Style = { fg: legibleOn(look.pond, felt, MIN_GLYPH_CONTRAST, [look.border, look.text]), bg: felt };
  rows.forEach((y, k) => {
    // Every other row drifts the other way, so two rows never look like one stripe.
    const shift = k % 2 === 0 ? phase : RIPPLE_GAP - 1 - phase;
    for (let x = x0 + ((shift + 3 * k) % RIPPLE_GAP); x < x0 + width; x += RIPPLE_GAP) {
      const c = view.cellAt(x, y)?.glyph ?? ' ';
      if (c === ' ' || c === '') view.text(x, y, g(look, '∼', '~'), style);
    }
  });
}

type LineKind = 'text' | 'bold' | 'muted' | 'accent' | 'danger';

/** On your turn, from your own dice only: how often the bid on the table holds. */
export function yourRead(state: QbGame, local: number): string {
  if (local < 0 || state.phase !== 'bid' || state.turn !== local || state.bid === null || state.bid.by === local) return '';
  const p = bidChance(seatView(state, local), state.bid);
  return `From your dice: about ${Math.round(p * 100)}% likely`;
}

/** The pond's words for the moment. `goOn`: say how to go on, once it works (views without the rail and its button). */
export function pondLines(state: QbGame, names: readonly string[], local: number, goOn: boolean): { text: string; kind: LineKind }[] {
  const out: { text: string; kind: LineKind }[] = [];
  const name = (s: number): string => names[s] ?? '';
  const wild = state.rules.wild ? '1s wild' : '1s plain';
  const c = state.call;
  if (state.phase === 'roll') {
    out.push({ text: 'Shaking the cups...', kind: 'bold' });
    out.push({ text: `${totalDice(state)} dice · ${wild}`, kind: 'muted' });
    out.push({ text: state.starter === local ? 'You open the bidding.' : `${name(state.starter)} opens the bidding.`, kind: 'text' });
    return out;
  }
  if ((state.phase === 'reveal' || state.phase === 'over') && c !== null) {
    const who = name(c.by);
    const you = name(c.against) === 'You';
    const whose = you ? 'your' : `${name(c.against)}'s`;
    out.push({ text: c.kind === 'bluff' ? `${who} called Bluff! on ${you ? 'you' : name(c.against)}` : `${who} ${who === 'You' ? 'say' : 'says'} ${whose} bid is spot on`, kind: 'danger' });
    const counted = countedSoFar(state);
    const faceWord = c.bid.face === 1 || !state.rules.wild ? `${c.bid.face}s` : `${c.bid.face}s and 1s`;
    const lifted = state.phase === 'over' || state.phaseFrames >= LIFT_FRAMES;
    const settled = state.phase === 'over' || state.phaseFrames >= c.verdictAt;
    // The verdict says the count again, so the line of the count makes way for it.
    if (!settled) out.push({ text: lifted ? `Counting ${faceWord}: ${counted}` : 'Cups up...', kind: 'bold' });
    if (settled) {
      out.push({ text: verdictText(state, names), kind: 'accent' });
      if (state.phase === 'over') {
        out.push({ text: state.winner === local ? 'You win the match!' : `${name(state.winner)} wins the match!`, kind: 'accent' });
      }
      if (goOn && canNext(state)) out.push({ text: `Enter or click: ${state.phase === 'over' ? 'play again' : 'next round'}`, kind: 'muted' });
    }
    return out;
  }
  const bid = state.bid;
  if (bid === null) {
    out.push({ text: state.turn === local ? 'Your turn: open the bidding' : `${name(state.turn)} is opening...`, kind: state.turn === local ? 'accent' : 'text' });
    out.push({ text: `${totalDice(state)} dice · ${wild}`, kind: 'muted' });
    return out;
  }
  out.push({ text: `${capital(bidWords(bid))}, bid by ${name(bid.by)}`, kind: 'text' });
  if (state.counts[local] === 0 && local >= 0) out.push({ text: 'You are out: watching the table', kind: 'muted' });
  else out.push({ text: state.turn === local ? 'Your turn: raise, or call Bluff!' : `${name(state.turn)} is thinking...`, kind: state.turn === local ? 'accent' : 'text' });
  return out;
}

/** The verdict in words. */
export function verdictText(state: QbGame, names: readonly string[]): string {
  const c = state.call!;
  const n = (s: number): string => names[s] ?? '';
  // "you lose", "Reed loses": always in the middle of the line.
  const loses = (s: number): string => (n(s) === 'You' ? 'you lose a die' : `${n(s)} loses a die`);
  if (c.kind === 'exact') {
    if (!c.bidStood) return `${c.count} found, not ${c.bid.qty}: ${loses(c.by)}`;
    return c.gainer >= 0 ? `Exactly ${c.count}! ${n(c.by)} ${n(c.by) === 'You' ? 'get' : 'gets'} a die back` : `Exactly ${c.count}! Nobody loses a die`;
  }
  return c.bidStood ? `${c.count} found: the bid holds, ${loses(c.by)}` : `Only ${c.count}: a bluff! ${loses(c.against)}`;
}

// ─── Your hand ───────────────────────────────────────────────────────────────────────────────────

function drawHand(view: Surface, lay: QbLayout, look: Look, state: QbGame, local: number): void {
  const r = lay.hand!;
  const me = seatView(state, local);
  const up = cupsUp(state);
  const dice = up ? (state.call!.hands[local] ?? []) : me.own;
  const turn = state.phase === 'bid' && state.turn === local;
  // Head, name and dice left on the first row; the dice under it.
  view.text(r.x, r.y, `(${g(look, '•', 'o')}`, look.mono ? {} : { fg: look.you, bg: look.base });
  view.text(r.x + 2, r.y, '>', look.mono ? {} : { fg: look.beak, bg: look.base });
  const label = `${turn ? g(look, '▸', '>') : ' '}You`;
  view.text(r.x + 4, r.y, label, look.mono ? { attrs: turn ? Attr.Inverse | Attr.Bold : Attr.Bold } : turn ? { fg: look.onAccent, bg: look.accent, attrs: Attr.Bold } : { fg: look.you, bg: look.base, attrs: Attr.Bold });
  const left = state.counts[local]!;
  const dots = left === 0 ? 'out' : `${g(look, '●', 'o').repeat(left)}${g(look, '○', '.').repeat(Math.max(0, state.rules.startDice - left))}`;
  view.text(r.x + 4 + label.length + 1, r.y, dots, look.mono ? {} : { fg: look.you, bg: look.base });
  const size = lay.handDie;
  const dy = r.y + 1 + Math.max(0, Math.floor((r.height - 1 - (size === 'large' ? 5 : size === 'medium' ? 3 : 1)) / 2));
  const x = r.x + 4;
  if (dice.length === 0) {
    view.text(x, dy, left === 0 ? 'No dice left' : '', ink(look, look.muted, look.base));
    return;
  }
  const marks = up ? revealMarks(state, local)[local] : undefined;
  if (state.phase === 'roll' && !look.reduced && state.phaseFrames < ROLL_FRAMES - 6) {
    // Still rattling: show the cup over your dice for the first part of the roll.
    drawCup(view, x, dy + (size === 'large' ? 2 : size === 'medium' ? 1 : 0), size === 'small' ? 1 : 2, look.you, look);
    return;
  }
  drawDiceRow(view, x, dy, dice, size, look, marks, lay.handGap);
}

/**
 * What you said, or the key of the quick chat, in the row of your name and dots: behind the last dot
 * there can be (or "out"), over the bid wheel where that leaves the row free.
 */
export function drawOwnWords(view: Surface, lay: QbLayout, state: QbGame, ctx: QbRenderCtx, picture?: Rect): void {
  const r = lay.hand;
  if (r === undefined || state.helpOpen[ctx.player] === true) return;
  const x = r.x + (lay.big ? 6 : 4) + 6 + Math.max(3, state.rules.startDice);
  const to = lay.big ? r.x + r.width : r.x + lay.pond.width;
  drawOwnTalkLabel(view, { x, y: r.y, width: to - x, height: 1 }, ctx, { toward: 'left', picture });
}

// ─── The bid wheel ───────────────────────────────────────────────────────────────────────────────

function drawWheel(view: Surface, lay: QbLayout, look: Look, state: QbGame, local: number, lan: boolean): void {
  const wh = lay.wheel!;
  if (wheelGone(state, local)) {
    const label = wideLabel(state, local, lan);
    if (label !== undefined) button(view, wh.wide, label, 'Enter', look, look.accent);
    return;
  }
  const active = state.phase === 'bid' && state.turn === local && state.counts[local]! > 0;
  const [qty, face] = state.pick[local]!;
  const legal = isRaise(state.bid, { qty, face }, totalDice(state), state.rules);
  const arrow = (r: Rect, uni: string, ascii: string): void => {
    const t = g(look, uni, ascii);
    view.text(r.x + Math.floor((uni === '►' ? r.width : r.width - 1) / 2), r.y + (r.height >> 1), t, look.mono ? (active ? {} : { attrs: Attr.Dim }) : { fg: active ? look.pond : look.muted, bg: look.base });
  };
  // The arrows are the keys: up and down for how many, left and right for the face.
  arrow(wh.qtyUp, '▲', '^');
  arrow(wh.qtyDown, '▼', 'v');
  arrow(wh.faceUp, '►', '>');
  arrow(wh.faceDown, '◄', '<');
  const valStyle = look.mono ? { attrs: Attr.Bold | (active ? Attr.Inverse : 0) } : ink(look, legal ? look.text : look.muted, look.raised, Attr.Bold);
  view.text(wh.qty.x + Math.max(0, (wh.qty.width - 6) >> 1), wh.qty.y + (wh.qty.height >> 1), `[${String(qty).padStart(3)} ]`, valStyle);
  drawDie(view, wh.face.x, wh.face.y, face, lay.big ? 'large' : 'small', look, legal ? 'plain' : 'dim');
  const labels = wh.labels;
  const canCall = active && state.bid !== null && state.bid.by !== local;
  const goes = canNext(state);
  button(view, wh.bid, goes ? 'NEXT' : labels[0]!, 'Enter', look, goes || (active && legal) ? look.accent : undefined);
  button(view, wh.bluff, labels[1]!, 'B', look, canCall ? look.danger : undefined);
  if (state.rules.exact) button(view, wh.exact, labels[2]!, 'E', look, canCall ? look.info : undefined);
}

/** A three-row button with its key on the foot; `fill` undefined draws it disabled. */
function button(view: Surface, r: Rect, label: string, key: string, look: Look, fill: Color | undefined): void {
  const fg = fill === undefined ? look.muted : legibleOn(look.text, fill, MIN_TEXT_CONTRAST, [BLACK, WHITE]);
  const style = (attrs: number): Style => (look.mono ? { attrs: fill !== undefined ? Attr.Inverse | attrs : Attr.Dim } : { fg, bg: fill ?? look.base, attrs: fill !== undefined ? attrs : 0 });
  view.fill(r, look.mono ? (fill !== undefined ? { attrs: Attr.Inverse } : {}) : { bg: fill ?? look.base, fg });
  view.text(r.x + Math.floor((r.width - label.length) / 2), r.y + 1, label, style(Attr.Bold));
  view.text(r.x + Math.floor((r.width - key.length) / 2), r.y + 2, key, style(0));
}

// ─── Help ────────────────────────────────────────────────────────────────────────────────────────

/** How to play, in lines: at most 50 cells each, what the card has room for in the smallest table. */
export const HOW_TO_PLAY: readonly string[] = Object.freeze([
  'Every duck hides dice under a cup.',
  'Bid how many dice on the WHOLE table show a face:',
  '"four 5s" = at least four 5s under all the cups.',
  'Raise: more dice, or as many of a higher face.',
  'Or call BLUFF! on the last bid: the cups lift.',
  'Enough: the caller loses a die. Fewer: the bidder.',
  'Wild 1s count as every face. A bid on 1s needs',
  'half as many; from 1s back, more than double.',
  'SPOT ON: exactly right? A die back. Else lose one.',
  'No dice left: you are out. The last duck in wins.',
]);

/** The rules, over the table but never over the bid wheel: its buttons go on working under them. */
function drawHelp(view: Surface, lay: QbLayout, look: Look, state: QbGame): void {
  const lines = HOW_TO_PLAY.filter((l) => state.rules.exact || !l.startsWith('SPOT')).filter((l) => state.rules.wild || !(l.startsWith('Wild') || l.startsWith('half as')));
  const keys = `${look.g1 ? '↑↓ qty  ←→/1-6 face' : 'Up/Dn qty  L/R face'}  Enter bid  B bluff${state.rules.exact ? '  E spot on' : ''}`;
  const limit = lay.wheel?.rect.y ?? view.height;
  const all = [...lines, ...(lines.length + 4 <= limit ? [''] : []), keys];
  const w = Math.min(view.width - 2, Math.max(...all.map((l) => l.length)) + 4);
  const h = Math.min(limit, all.length + 2);
  const x = Math.max(0, Math.floor((view.width - w) / 2));
  const y = Math.max(0, Math.floor((limit - h) / 2));
  const style: Style = look.mono ? {} : { fg: legibleOn(look.pond, look.raised, MIN_GLYPH_CONTRAST, [look.border, look.text]), bg: look.raised };
  view.box({ x, y, width: w, height: h }, { border: 'rounded', style, fill: look.mono ? {} : { bg: look.raised }, title: 'How to play', titleStyle: ink(look, look.accent, look.raised, Attr.Bold) });
  all.slice(0, h - 2).forEach((l, i) => view.text(x + 2, y + 1 + i, l, ink(look, look.text, look.raised), w - 4));
  const close = ' ? or click: close ';
  view.text(x + w - close.length - 2, y + h - 1, close, ink(look, look.accent, look.raised, Attr.Bold), close.length);
}

// ─── The match-setup card ────────────────────────────────────────────────────────────────────────

function drawSetup(view: Surface, lay: QbLayout, look: Look, state: QbGame): void {
  const s = state.setup!;
  const card = qbSetupCard(view.width, view.height, lay.wheel?.rect.y, lay.pond.y);
  const r = card.rect;
  if (look.half) view.fill(r, { bg: look.raised, fg: look.text }, ' ');
  else {
    const style: Style = look.mono ? {} : { fg: legibleOn(look.pond, look.raised, MIN_GLYPH_CONTRAST, [look.border, look.text]), bg: look.raised };
    view.box(r, { border: 'rounded', style, fill: look.mono ? {} : { bg: look.raised }, title: TITLE, titleStyle: ink(look, look.accent, look.raised, Attr.Bold) });
  }
  const inner = r.x + r.width - 1;
  const chip: Style = look.mono ? { attrs: Attr.Inverse } : { fg: look.base, bg: legibleOn(look.text, look.base, MIN_TEXT_CONTRAST, [look.text]) };
  for (let item = 0; item < SETUP_ROWS; item++) {
    const focus = s.row === item;
    const y = card.rowY[item]!;
    view.text(card.labelX, y, SETUP_LABELS[item]!, ink(look, focus ? look.accent : look.muted, look.raised, focus ? Attr.Bold : 0), inner - card.labelX);
    const chips = card.chips.filter((c) => c.item === item);
    for (const c of chips) {
      const on = setupValue(s, c.item) === c.value;
      const allowed = setupAllowed(s, c.item, c.value);
      const style: Style = look.mono
        ? { attrs: on ? Attr.Bold | Attr.Inverse : allowed ? 0 : Attr.Dim }
        : on
          ? { fg: look.onAccent, bg: look.accent, attrs: Attr.Bold }
          : ink(look, allowed ? look.text : look.muted, look.raised);
      view.text(c.rect.x, c.rect.y, ` ${c.label} `, style);
    }
    if (!focus) continue;
    for (const a of [card.less[item]!, card.more[item]!]) view.text(a.rect.x, y, a.label, chip);
  }
  const st = card.start.rect;
  const gold: Style = look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: look.onAccent, bg: look.accent, attrs: Attr.Bold };
  view.fill(st, gold, ' ');
  const y = st.y + (st.height >> 1);
  view.text(st.x + 2, y, ' Enter ', look.mono ? gold : chip, st.width - 2);
  view.text(st.x + 10, y, card.start.label, gold, Math.max(0, st.width - 10));
  // The keys that go from row to row stand beside the button.
  for (const a of card.moves) view.text(a.rect.x, y, a.label, chip);
}

// ─── Compact (previews, tiny views) ──────────────────────────────────────────────────────────────

function drawCompact(view: Surface, lay: QbLayout, look: Look, state: QbGame, names: readonly string[], local: number, ctx: QbRenderCtx): void {
  const w = view.width;
  let y = 0;
  if (view.height >= 8) {
    view.text(1, y, 'QUACK BLUFF', ink(look, look.accent, look.base, Attr.Bold));
    const r = `Round ${state.round}`;
    view.text(Math.max(13, w - r.length - 1), y, r, ink(look, look.muted, look.base));
    y += 2;
  }
  const up = cupsUp(state);
  const marks = up ? revealMarks(state, local) : [];
  const nameW = Math.min(9, Math.max(4, Math.floor(w / 5)));
  for (let s = 0; s < state.n && y < view.height - 2; s++, y++) {
    const ch = CHARACTERS[state.cast[s] ?? 0]!;
    const turn = state.phase === 'bid' && state.turn === s;
    const name = (turn ? g(look, '▸', '>') : ' ') + names[s]!;
    view.text(0, y, name, look.mono ? { attrs: turn ? Attr.Bold | Attr.Inverse : 0 } : { fg: legibleOn(ch.colour, look.base, MIN_TEXT_CONTRAST, [look.text]), bg: look.base, attrs: turn ? Attr.Bold : 0 }, nameW + 1);
    let x = nameW + 2;
    const hand = up ? (state.call!.hands[s] ?? []) : s === local ? seatView(state, local).own : [];
    if (hand.length > 0) x += drawDiceRow(view, x, y, hand, 'small', look, up ? marks[s] : undefined) + 1;
    else if (state.counts[s]! > 0) {
      const cup = look.half ? '▄'.repeat(Math.min(7, state.counts[s]! + 2)) : `(${state.counts[s]})`;
      x += view.text(x, y, cup, look.mono ? {} : { fg: ch.colour, bg: look.base }) + 1;
    } else x += view.text(x, y, 'out', ink(look, look.muted, look.base)) + 1;
    const said = bubbleText(bubbleOf(state, s, ctx));
    if (said !== '' && x < w - 3) view.text(x, y, `"${said}"`, ink(look, look.text, look.base), w - x);
  }
  if (view.height >= 8) ripples(view, 0, w, [1, view.height - 1], look, look.base, ctx);
  if (y < view.height) {
    const lines = pondLines(state, names, local, local >= 0 && ctx.mode !== 'lan');
    for (const l of lines) {
      y++;
      if (y >= view.height) break;
      view.text(1, y, l.text, l.kind === 'accent' ? ink(look, look.accent, look.base, Attr.Bold) : l.kind === 'danger' ? ink(look, look.danger, look.base, Attr.Bold) : ink(look, l.kind === 'muted' ? look.muted : look.text, look.base), w - 2);
    }
  }
  void lay;
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** `GameModule.titleCard`: three cups, a die and the game's name. */
export function drawQbTitleCard(view: Surface, ctx: DrawCtx): void {
  const look = lookFor(view, ctx);
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.base, fg: look.text });
  const title = 'QUACK BLUFF';
  const cy = Math.max(0, Math.floor(view.height / 2) - 3);
  const tx = Math.max(0, Math.floor((view.width - title.length - 2) / 2));
  const fg = legibleOn(mix(look.accent, BLACK, 0.75), look.accent, MIN_TEXT_CONTRAST, [ctx.theme.text.onAccent, BLACK, WHITE]);
  view.text(tx, cy, ` ${title} `, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: look.accent, attrs: Attr.Bold });
  if (view.height >= cy + 6 && view.width >= 32) {
    const cups = [CHARACTERS[0]!, CHARACTERS[1]!, CHARACTERS[3]!];
    const x0 = Math.floor(view.width / 2) - 16;
    cups.forEach((c, i) => drawCup(view, x0 + i * 12, cy + 2, 2, c.colour, look));
    drawDie(view, x0 + 25, cy + 4, 5, 'small', look, 'counted');
  }
  const tag = 'Raise the bid, or call Bluff!';
  if (view.height >= cy + 8) view.text(Math.max(0, Math.floor((view.width - tag.length) / 2)), cy + 6, tag, ink(look, look.muted, look.base), view.width);
}
