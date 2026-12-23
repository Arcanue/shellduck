/**
 * The table as a picture (every terminal with colour and half blocks): ducks behind the far edge of
 * a wooden table, each with its own hat and a leather cup in front, the bid on the felt as a big
 * number and a big die, and your own dice on the near rail beside the bid wheel.
 *
 * Pixels first, then the words over them: words sit only on flat colours (the felt, the rail, a
 * bubble), so their contrast is checked against what is under them. What moves is read from the
 * state's own step counts or from the time, and stands still with reduced motion.
 */

import type { Color, Rect, Surface } from '../../engine/contracts/index.js';
import { Attr } from '../../engine/contracts/index.js';
import { CHARACTERS } from './characters.js';
import { dieHeight, dieWidth, diceWidth, type DieSize, type QbLayout, type SeatCard } from './layout.js';
import { FONT_5, FONT_7, Pix, blend, c, easeOut, easeOutBack, motionOf, noise, textWidth, type Motion } from '../../engine/util/pixkit.js';
import { bubbleOf, bubbleText, countedSoFar, cupsUp, drawDie, drawOwnWords, ink, pondLines, revealMarks, saidWith, wrap, yourRead, type DieMark, type Look, type QbRenderCtx } from './render.js';
import { TALK_FACE, drawOwnTalkFace, drawTalkFace, fitTalk } from '../../engine/util/talk-bubble.js';
import { isRaise } from './rules.js';
import { SETUP_COME } from './setup.js';
import { CHEER_FRAMES, LIFT_FRAMES, ROLL_FRAMES, SIM_HZ, canNext, canSkip, seatView, totalDice, type Bubble, type QbGame } from './state.js';

const ROOM = [c(0x15182b), c(0x1a1d34), c(0x20233d), c(0x292a47)] as const;
let FELT = c(0x17453f);
let FELT_LINE = c(0x235a52);
let FELT_TEXT = c(0xa9c9bf);
const WOOD = c(0x7b4f31);
const WOOD_LIGHT = c(0xa9764b);
let RAIL = c(0x4a2e20);
let RAIL_LIGHT = c(0x8a5b3a);
let RAIL_TEXT = c(0xc7af9f);
const DARK = c(0x12131c);
const WHITE = c(0xffffff);
const PAPER = c(0xf4ebd9);
const PAPER_OLD = c(0xb9b2a4);
const INK = c(0x2a2622);
const GOLD = c(0xffd15c);
const GOLD_LOW = c(0xf0a83c);
const RED = c(0xc23a34);
const BLUE = c(0x2c6fae);
let OFF = c(0x3a2318);
const BEAK = c(0xf2913a);
const BEAK_LOW = c(0xc96f22);
const LEATHER = c(0x9a5b34);
const LEATHER_LIGHT = c(0xc07d4b);
const LEATHER_LOW = c(0x643821);
const DIE = c(0xf6efe0);
const DIE_LOW = c(0xcfc4ae);
const DIE_DIM = c(0x9a948a);
const DIE_DIM_LOW = c(0x7c776e);

let few = false;

/**
 * Sixteen colours have no dark green and no dark brown: the felt and the rail would come out grey and
 * red under their own words. There they are black, and the edges carry the table.
 */
function tints(sixteen: boolean): void {
  if (sixteen === few) return;
  few = sixteen;
  const pick = (full: number, sparse: number): Color => c(sixteen ? sparse : full);
  FELT = pick(0x17453f, 0);
  FELT_LINE = pick(0x235a52, 0x00cd00);
  FELT_TEXT = pick(0xa9c9bf, 0xe5e5e5);
  RAIL = pick(0x4a2e20, 0);
  RAIL_LIGHT = pick(0x8a5b3a, 0x7f7f7f);
  RAIL_TEXT = pick(0xc7af9f, 0xe5e5e5);
  OFF = pick(0x3a2318, 0x000001);
}

let sheet: Pix | undefined;

/** The game's name, over the setup card. */
export const TITLE = 'QUACK BLUFF';

/** Draws the whole table: seats, felt, your rail. `title`: the setup is up (or the rules over it), and its name goes there. */
export function drawTable(view: Surface, lay: QbLayout, look: Look, state: QbGame, names: readonly string[], local: number, ctx: QbRenderCtx, title?: { readonly y: number; readonly rows: number }): void {
  tints(view.caps.colorDepth === '16');
  sheet ??= new Pix(1, 1);
  const art = sheet.resize(view.width, view.height * 2);
  const m = motionOf(state, ctx.timeMs, ctx.reducedMotion);
  const first = lay.cards[0];
  // The far edge of the table: just under the ducks.
  const edge = first === undefined ? lay.pond.y * 2 : first.diceY * 2 - (lay.big ? 3 : 1);
  const railTop = lay.hand === undefined ? art.height : lay.hand.y * 2 - 1;
  drawRoom(art, edge, ctx);
  const marks = revealMarks(state, local);
  // The crown is asked for all along: only so it can come down when the match ends, and lies still in one that had ended before.
  m.since('crown', state.phase === 'over' ? 1 : 0);
  for (const card of lay.cards) drawSeat(art, card, lay, state, ctx, m);
  drawWood(art, lay, edge, railTop, state, local, m);
  for (const card of lay.cards) drawCupOf(art, card, lay, state, ctx);
  const words = drawFelt(art, lay, state, names, local, ctx, m);
  if (lay.hand !== undefined) drawOwn(art, lay, state, local, ctx, marks[local]);
  if (lay.wheel !== undefined) drawWheelPicture(art, lay, state, local, ctx.mode === 'lan');
  if (title !== undefined) {
    // The setup stands in front: the table waits in the dark, without its words.
    const deep = view.caps.colorDepth === '16';
    if (deep) art.rect(0, title.y * 2 - 2, art.width, title.rows * 2 + 2, INK);
    else art.rect(0, 0, art.width, art.height, INK, 0.55);
    const wide = textWidth(TITLE, FONT_7);
    const scale = title.rows >= 8 && wide * 2 + 4 <= art.width ? 2 : 1;
    const font = scale === 2 || wide + 2 <= art.width ? FONT_7 : FONT_5;
    const come = ctx.reducedMotion ? 1 : easeOut((state.setup?.shown ?? SETUP_COME) / SETUP_COME);
    if (title.rows > 0) art.letters(TITLE, art.width / 2, title.y * 2 + (scale === 1 ? 1 : 0) - Math.round((1 - come) * 6), { font, scale, color: GOLD, low: GOLD_LOW, shadow: INK, align: 'center' });
    art.put(view);
    return;
  }
  art.put(view);
  for (const card of lay.cards) seatWords(view, card, lay, look, state, names, marks[card.seat]!, ctx);
  for (const word of words) view.text(word.x, word.y, word.text, word.muted ? { fg: FELT_TEXT, bg: FELT } : { fg: word.color, bg: FELT, attrs: Attr.Bold }, view.width - word.x);
  if (lay.help !== undefined && local >= 0) view.text(lay.help.x, lay.help.y, ' ? ', { fg: WHITE, bg: FELT_LINE, attrs: Attr.Bold });
  if (lay.hand !== undefined) ownWords(view, lay, look, state, local, marks[local]);
  if (lay.wheel !== undefined) wheelWords(view, lay, state, local, ctx.mode === 'lan');
  drawPlayers(view, lay, state, ctx);
}

/**
 * You, at the near edge of the table under the others: your face in the corner of the felt where that
 * is wide enough, and your words beside your name. A friend's emote goes up beside their duck.
 */
function drawPlayers(view: Surface, lay: QbLayout, state: QbGame, ctx: QbRenderCtx): void {
  if (ctx.me === undefined || state.helpOpen[ctx.player] === true) return;
  const p = lay.pond;
  const corner = p.width >= 94 && p.height >= 13;
  const picture = corner ? drawOwnTalkFace(view, p.x + 7, p.y + p.height - 2 - TALK_FACE.height, ctx) : undefined;
  // The dice jump through this row while they roll; words go over them, the key waits.
  const rolling = lay.handDie === 'large' && tumbling(state, 4, 1, ctx.reducedMotion) !== undefined;
  if (!rolling || ctx.me.text !== '') drawOwnWords(view, lay, state, ctx, picture);
  const card = lay.cards.find((c) => c.seat === ctx.talk?.seat);
  if (ctx.talk?.emote === undefined || !lay.big || card === undefined || card.rect.width < 40) return;
  const cx = middle(card);
  const ahead = cx * 2 <= view.width;
  drawTalkFace(view, ahead ? cx + 14 : cx - 14 - TALK_FACE.width, card.rect.y + 3, ctx);
}

// ─── The room and the table ──────────────────────────────────────────────────────────────────────

/** A dark room with a string of lamps across it. */
function drawRoom(art: Pix, edge: number, ctx: QbRenderCtx): void {
  art.bands(0, edge + 8, ROOM);
  const n = Math.max(3, Math.round(art.width / 18));
  const sag = Math.max(2, Math.min(5, edge >> 3));
  for (let x = 0; x < art.width; x++) {
    const t = ((x / art.width) * n) % 1;
    art.set(x, Math.round(Math.sin(t * Math.PI) * sag * 0.6), c(0x3b3d5e));
  }
  for (let i = 0; i < n; i++) {
    const x = Math.round(((i + 0.5) / n) * art.width);
    const y = Math.round(sag * 0.6) + 1;
    // The lamps flicker a little, each in its own time.
    const lit = ctx.reducedMotion || noise(i, Math.floor(ctx.timeMs / 700)) > 0.12;
    art.ellipse(x, y + 1, 4, 2.6, c(0x3a3350));
    art.rect(x - 1, y, 2, 2, lit ? c(0xffd98a) : c(0xc99a4a));
  }
}

/** The far rim, the felt, and the near rail. */
function drawWood(art: Pix, lay: QbLayout, edge: number, railTop: number, state: QbGame, local: number, m: Motion): void {
  const left = lay.pond.x - 1;
  const w = lay.pond.width + 2;
  const rim = lay.big ? 3 : 2;
  const round = lay.big ? 9 : 5;
  for (let i = 0; i < round; i++) {
    // The far corners are rounded off.
    const cut = Math.round(round - Math.sqrt(round * round - (round - i) * (round - i)));
    art.rect(left + cut, edge + i, w - 2 * cut, 1, i === 0 ? WOOD_LIGHT : WOOD);
    if (i >= rim) art.rect(left + cut + rim, edge + i, w - 2 * (cut + rim), 1, FELT);
  }
  art.rect(left, edge + round, w, art.height, WOOD);
  art.rect(left + rim, edge + round, w - 2 * rim, art.height, FELT);
  // A line sewn into the felt around the middle.
  const p = lay.pond;
  if (p.height >= 9) {
    art.roundRect(p.x + 4, p.y * 2 + 1, p.width - 8, p.height * 2 - 3, 4, FELT_LINE);
    art.roundRect(p.x + 5, p.y * 2 + 2, p.width - 10, p.height * 2 - 5, 3, FELT);
  }
  if (railTop >= art.height) return;
  const mine = state.phase === 'bid' && state.turn === local && state.counts[local]! > 0;
  const glow = m.glide('mine', mine ? 1 : 0, 260);
  art.rect(0, railTop, art.width, art.height, RAIL);
  art.rect(0, railTop, art.width, 1, blend(RAIL_LIGHT, GOLD, glow));
}

// ─── The ducks ───────────────────────────────────────────────────────────────────────────────────

interface DuckLook {
  readonly open?: boolean;
  readonly shut?: boolean;
  readonly dim?: boolean;
}

/** A duck behind the table: head and shoulders, `u` pixels to a unit, eleven units tall over `base`. */
export function drawDuck(art: Pix, cx: number, base: number, u: number, f: number, cast: number, o: DuckLook = {}): void {
  const at = (color: Color): Color => (o.dim === true ? blend(color, ROOM[1], 0.65) : color);
  const main = at(CHARACTERS[cast]!.colour);
  const low = blend(main, DARK, 0.3);
  const light = blend(main, WHITE, 0.3);
  art.ellipse(cx - f * 1.4 * u, base - 0.6 * u, 5.6 * u, 4.2 * u, low);
  art.ellipse(cx - f * 1.1 * u, base - 1.1 * u, 5.2 * u, 4 * u, main);
  art.ellipse(cx - f * 2.4 * u, base - 0.4 * u, 3 * u, 2.4 * u, low);
  const hx = cx + f * 1.3 * u;
  const hy = base - 6 * u;
  art.ellipse(hx, hy, 3.1 * u, 2.9 * u, main);
  if (u >= 2) art.ellipse(hx - f * 0.9 * u, hy - 1.3 * u, 1.2 * u, 0.7 * u, light);
  // Beak: two halves, apart while it talks.
  const bw = Math.round(2.6 * u);
  const bx = f > 0 ? Math.round(hx + 2.5 * u) : Math.round(hx - 2.5 * u) - bw + 1;
  art.rect(bx, Math.round(hy - 0.1 * u), bw, Math.max(1, Math.round(0.7 * u)), at(BEAK));
  art.rect(f > 0 ? bx : bx + Math.round(0.6 * u), Math.round(hy + (o.open === true ? 1.3 : 0.7) * u), bw - Math.round(0.6 * u), Math.max(1, Math.round(0.6 * u)), at(BEAK_LOW));
  const ex = Math.round(hx + f * 1.1 * u);
  const ey = Math.round(hy - 1.1 * u);
  if (o.shut === true) art.rect(ex - (u >> 1), ey + (u >> 1), u, 1, at(DARK));
  else {
    art.rect(ex, ey, Math.max(1, u - 1), u, at(DARK));
    if (u >= 3) art.set(ex + (f > 0 ? 0 : u - 2), ey, at(WHITE));
  }
  drawHat(art, cast, hx - f * 0.3 * u, hy - 2.6 * u, u, f, at);
}

/** Each duck's own hat, `y` where the head ends. */
function drawHat(art: Pix, cast: number, x: number, y: number, u: number, f: number, at: (color: Color) => Color): void {
  const box = (dx: number, dy: number, w: number, h: number, color: number): void => art.rect(Math.round(x + dx * u), Math.round(y + dy * u), Math.max(1, Math.round(w * u)), Math.max(1, Math.round(h * u)), at(c(color)));
  switch (cast) {
    case 0: // A soft white cap with red dots.
      art.ellipse(x - f * 0.5 * u, y - 0.1 * u, 3.2 * u, 1.4 * u, at(c(0xf3f0ea)));
      box(-2, -0.4, 0.6, 0.6, 0xe05050);
      box(0.4, -0.9, 0.6, 0.6, 0xe05050);
      break;
    case 1: // Pancakes and a pat of butter.
      box(-2.8, 0, 5.6, 0.7, 0xc98a45);
      box(-2.4, -0.8, 5, 0.7, 0xeabf72);
      box(-2.7, -1.5, 5.2, 0.7, 0xc98a45);
      box(-0.8, -2.1, 1.6, 0.6, 0xfff0a0);
      break;
    case 2: // A straw hat.
      box(-4, 0, 8, 0.8, 0xe9d28a);
      box(-2, -1.7, 4, 1.7, 0xf3e2a6);
      box(-2, -0.6, 4, 0.6, 0x5d8f4e);
      break;
    case 3: // A top hat.
      box(-3, 0, 6, 0.7, 0x5a4a86);
      box(-2, -2.2, 4, 2.2, 0x4a3c70);
      box(-2, -0.7, 4, 0.6, 0xd05f9a);
      break;
    case 4: // A wreath with berries.
      for (let i = -2; i <= 2; i++) art.ellipse(x + i * 1.2 * u, y + Math.abs(i) * 0.25 * u, 0.9 * u, 0.8 * u, at(c(i % 2 === 0 ? 0x4e8a45 : 0x79b35e)));
      box(-1.6, -0.6, 0.6, 0.6, 0xe0465a);
      box(1, -0.6, 0.6, 0.6, 0xe0465a);
      break;
    default: // A knotted headband.
      box(-2.6, 0.5, 5.2, 0.9, 0x5b4a9e);
      box(f > 0 ? -3.8 : 2.6, 0.2, 1.2, 0.8, 0x7a68c4);
      box(f > 0 ? -4.4 : 3.4, 1, 1, 0.8, 0x5b4a9e);
      break;
  }
}

const unit = (lay: QbLayout): number => (lay.big ? 2 : 1);
const middle = (card: SeatCard): number => card.rect.x + (card.rect.width >> 1);

/** Out of the match: no dice left, and none lying there from the last call either. */
function isOut(state: QbGame, seat: number): boolean {
  return state.counts[seat] === 0 && !(cupsUp(state) && (state.call!.hands[seat]?.length ?? 0) > 0);
}

function drawSeat(art: Pix, card: SeatCard, lay: QbLayout, state: QbGame, ctx: QbRenderCtx, m: Motion): void {
  const seat = card.seat;
  const u = unit(lay);
  const t = ctx.timeMs + seat * 830;
  const out = isOut(state, seat);
  const turn = state.phase === 'bid' && state.turn === seat;
  const cx = middle(card);
  const f = cx * 2 <= art.width ? 1 : -1;
  const base = card.diceY * 2 - (lay.big ? 1 : 0);
  const b = state.bubbles[seat]!;
  const talk = !m.still && b.kind !== 'none' && b.frames < SIM_HZ && Math.floor(b.frames / 4) % 2 === 0;
  // Breathing; leaning in on its turn; ducking down when it has just lost a die.
  let y = !m.still && !out && Math.sin(t / 520) > 0.35 ? 1 : 0;
  y -= Math.round(m.glide(`lean${seat}`, turn ? 1 : 0, 200, easeOutBack) * u);
  // The one that won the match hops, until the picture rests.
  if (state.phase === 'over' && state.winner === seat && !m.still && state.phaseFrames < CHEER_FRAMES) y -= Math.round(Math.abs(Math.sin(ctx.timeMs / 190)) * 2 * u);
  const lost = state.call !== null && state.phase === 'reveal' && state.phaseFrames >= state.call.verdictAt && state.call.loser === seat;
  if (lost && !m.still) y += Math.round(Math.max(0, Math.sin(Math.min(1, (state.phaseFrames - state.call!.verdictAt) / 18) * Math.PI)) * 3 * u);
  if (turn) art.ellipse(cx, base - 4 * u, 10 * u, 7 * u, c(0x3c3f63));
  drawDuck(art, cx, base + y, u, f, state.cast[seat] ?? 0, { open: talk, shut: out || (!m.still && t % 4100 < 140), dim: out });
}

/** A leather cup, mouth down, its band in the duck's colour. */
function drawCup(art: Pix, cx: number, bottom: number, big: boolean, band: Color): void {
  const h = big ? 9 : 5;
  const half = big ? 5 : 3;
  for (let i = 0; i < h; i++) {
    const grow = Math.floor((i * 2) / h);
    const x = cx - half - grow;
    const w = (half + grow) * 2 + 1;
    const color = i === 0 ? LEATHER_LIGHT : i === h - 1 ? LEATHER_LOW : LEATHER;
    art.rect(x, bottom - h + i, w, 1, color);
    if (i > 0 && i < h - 1) {
      art.set(x + 1, bottom - h + i, LEATHER_LIGHT);
      art.set(x + w - 1, bottom - h + i, LEATHER_LOW);
    }
  }
  art.rect(cx - half - 1, bottom - (big ? 5 : 3), half * 2 + 3, big ? 2 : 1, band);
}

function drawCupOf(art: Pix, card: SeatCard, lay: QbLayout, state: QbGame, ctx: QbRenderCtx): void {
  const seat = card.seat;
  if (cupsUp(state) || state.counts[seat] === 0) return;
  const still = ctx.reducedMotion;
  let x = middle(card);
  let y = card.diceY * 2 + (lay.big ? 5 : 2);
  const f = state.phaseFrames;
  if (state.phase === 'roll' && f < ROLL_FRAMES && !still) {
    // Shaken: side to side, and up off the table.
    x += [-1, 1, 2, 0, -2][(f + seat) % 5]! * (lay.big ? 1 : 0.5);
    y -= Math.round(Math.abs(Math.sin((f + seat * 3) / 2.4)) * (lay.big ? 4 : 1));
  }
  if (state.phase === 'reveal' && !still) y -= Math.round(easeOut(f / LIFT_FRAMES) * (lay.big ? 12 : 4));
  if (lay.big) art.ellipse(x, card.diceY * 2 + 5, 9, 1.6, blend(FELT, DARK, 0.35));
  drawCup(art, Math.round(x), y, lay.big, CHARACTERS[state.cast[seat] ?? 0]!.colour);
}

/** The bubble, the revealed dice, and the name with the dice left. */
function seatWords(view: Surface, card: SeatCard, lay: QbLayout, look: Look, state: QbGame, names: readonly string[], marks: readonly DieMark[], ctx: QbRenderCtx): void {
  const seat = card.seat;
  const cx = middle(card);
  const out = isOut(state, seat);
  drawBubble(view, card, lay, state, cx, bubbleOf(state, seat, ctx));
  const up = cupsUp(state);
  const hand = up ? (state.call!.hands[seat] ?? []) : [];
  if (hand.length > 0) {
    const size: DieSize = lay.big && diceWidth(hand.length, 'medium', 1) <= card.rect.width ? 'medium' : diceWidth(hand.length, 'small', 1) <= card.rect.width ? 'small' : 'tiny';
    const x = cx - (diceWidth(hand.length, size, 1) >> 1);
    const y = card.diceY + (lay.big && size !== 'medium' ? 1 : 0);
    hand.forEach((d, i) => drawDie(view, x + i * (dieWidth(size) + 1), y, d, size, look, marks[i] ?? 'plain'));
  }
  const left = state.counts[seat]!;
  const n = marks.filter((k) => k !== 'dim').length;
  const turn = state.phase === 'bid' && state.turn === seat;
  const colour = CHARACTERS[state.cast[seat] ?? 0]!.colour;
  // A pip for every die left; where the longest name does not fit beside them, the number of dice.
  const longest = Math.max(...lay.cards.map((c) => names[c.seat]!.length));
  if (longest + state.rules.startDice + 3 > card.rect.width) {
    const count = out ? (longest + 4 <= card.rect.width ? 'out' : '0') : hand.length > 0 ? `+${n}` : String(left);
    const gap = longest + 1 + count.length <= card.rect.width ? 1 : 0;
    const short = names[seat]!.slice(0, card.rect.width - 2);
    const sx = Math.max(card.rect.x, cx - ((short.length + gap + count.length) >> 1));
    view.text(sx, card.countY, short, turn ? { fg: INK, bg: GOLD, attrs: Attr.Bold } : { fg: out ? FELT_TEXT : WHITE, bg: FELT, attrs: Attr.Bold });
    view.text(sx + short.length + gap, card.countY, count, ink(look, out ? FELT_TEXT : hand.length > 0 ? (n > 0 ? GOLD : FELT_TEXT) : colour, FELT, Attr.Bold));
    return;
  }
  // While the cups are up, how many of its dice count.
  const pips = out ? 'out' : hand.length > 0 ? `+${n}` : `${'●'.repeat(left)}${'○'.repeat(Math.max(0, state.rules.startDice - left))}`;
  const name = names[seat]!;
  const x = cx - ((name.length + pips.length + 3) >> 1);
  view.text(x, card.countY, ` ${name} `, turn ? { fg: INK, bg: GOLD, attrs: Attr.Bold } : { fg: out ? FELT_TEXT : WHITE, bg: FELT, attrs: Attr.Bold });
  view.text(x + name.length + 2, card.countY, pips, ink(look, out ? FELT_TEXT : hand.length > 0 ? (n > 0 ? GOLD : FELT_TEXT) : colour, FELT, Attr.Bold));
}

/**
 * What a duck said, on a paper of its own over the hat: its bid as a number and a die with the words
 * beside them, or under them where the card is too narrow for both. The bid on the table is the gold one.
 */
function drawBubble(view: Surface, card: SeatCard, lay: QbLayout, state: QbGame, cx: number, b: Bubble): void {
  if (b.kind === 'none') return;
  const bids = b.kind === 'bid';
  const live = bids && state.bid !== null && state.bid.by === card.seat && state.phase === 'bid';
  const call = b.kind === 'call' || b.kind === 'exact';
  const bg = call ? RED : live ? GOLD : bids ? PAPER_OLD : PAPER;
  const fg = call ? WHITE : INK;
  const said = bids ? saidWith(b) : b.kind === 'call' && b.quip === '' ? 'Bluff!' : b.kind === 'exact' && b.quip === '' ? 'Spot on!' : bubbleText(b);
  const room = card.bubble.width - 2;
  const bid = bids ? BID_W : 0;
  const beside = bids && said !== '' && bid + 1 + said.length <= room;
  // A small table has one row under the bid: only words that fit it whole. An answer is always given,
  // if only the sentences of it that fit.
  const answer = b.quip !== '' && b.quip !== state.bubbles[card.seat]!.quip;
  const lines = beside ? [said] : bids && !lay.big ? (said.length <= room || answer ? fitTalk(view, said, room, 1) : []) : wrap(said, room, bids || !lay.big ? 2 : 3);
  const under = bids && !beside ? 1 : 0;
  const rows = Math.max(1, under + lines.length);
  const w = (beside ? bid + 1 + said.length : Math.max(bid, ...lines.map((l) => l.length))) + 2;
  const x = Math.max(card.bubble.x, Math.min(card.bubble.x + card.bubble.width - w, cx - (w >> 1)));
  // Over the hat, not on it, as far as the rows above go.
  const y = lay.big ? card.bubble.y - (rows > 1 ? 1 : 0) : card.bubble.y;
  const style = { fg, bg, attrs: Attr.Bold };
  view.fill({ x, y, width: w, height: rows }, style, ' ');
  if (lay.big) {
    // A rim of half a row, and a tail down to the one who speaks.
    view.fillPixels({ x: x + 1, y: y * 2 - 1, width: w - 2, height: 1 }, bg);
    view.fillPixels({ x: x + 1, y: (y + rows) * 2, width: w - 2, height: 1 }, bg);
    view.fillPixels({ x: cx - 1, y: (y + rows) * 2 + 1, width: 2, height: 1 }, bg);
  }
  if (bids) {
    const bx = beside ? x + 1 : x + ((w - bid) >> 1);
    view.text(bx, y, String(b.qty).padStart(2), style);
    view.text(bx + 2, y, '×', style);
    view.text(bx + 3, y, ` ${b.face} `, { fg: DIE, bg: INK, attrs: Attr.Bold });
  }
  lines.forEach((l, i) => view.text(beside ? x + bid + 2 : x + ((w - l.length) >> 1), y + under + i, l, { fg, bg, ...(call ? { attrs: Attr.Bold } : {}) }));
}

/** Columns of a bid in a bubble: the number, the sign and the die. */
const BID_W = 6;

// ─── The felt ────────────────────────────────────────────────────────────────────────────────────

interface Word {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly color: Color;
  readonly muted: boolean;
}

/** Pip places in thirds, by face. */
const PIPS: readonly (readonly (readonly [number, number])[])[] = Object.freeze([
  [],
  [[1, 1]],
  [[0, 0], [2, 2]],
  [[0, 0], [1, 1], [2, 2]],
  [[0, 0], [2, 0], [0, 2], [2, 2]],
  [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  [[0, 0], [0, 1], [0, 2], [2, 0], [2, 1], [2, 2]],
]);

/** A die of `size` pixels with rounded corners and a darker foot. */
function die(art: Pix, x: number, y: number, size: number, face: number, color: Color = DIE, low: Color = DIE_LOW): void {
  art.roundRect(x, y, size, size, size >= 9 ? 2 : 1, low);
  art.roundRect(x, y, size, size - 1, size >= 9 ? 2 : 1, color);
  const pip = size >= 10 ? 2 : 1;
  const m = Math.round((size - 3 * pip) / 4);
  const step = (size - 2 * m - pip) / 2;
  for (const [px, py] of PIPS[face] ?? []) art.rect(Math.round(x + m + px * step), Math.round(y + m + py * step), pip, pip, INK);
}

/** A crown, seven units tall; a glint runs over it now and then (`glint` 0-8). */
function drawCrown(art: Pix, cx: number, top: number, u: number, glint: number): void {
  const left = cx - 6 * u;
  for (let i = 0; i < 13; i++) {
    // Three points: the sides reach up to the middle of their own peak.
    const peak = Math.min(Math.abs(i), Math.abs(i - 6), Math.abs(i - 12));
    art.rect(left + i * u, top + (1 + peak) * u, u, (6 - peak) * u, i === glint || i === glint + 1 ? WHITE : GOLD);
  }
  for (const i of [0, 6, 12]) art.rect(left + i * u, top, u, u, c(0xff8a7a));
  art.rect(left, top + 6 * u, 13 * u, u, GOLD_LOW);
  for (const i of [3, 6, 9]) art.rect(left + i * u, top + 5 * u, u, u, i === 6 ? RED : BLUE);
}

/** The bid, the count, and what the words of the moment are. */
function drawFelt(art: Pix, lay: QbLayout, state: QbGame, names: readonly string[], local: number, ctx: QbRenderCtx, m: Motion): Word[] {
  const p = lay.pond;
  const words: Word[] = [];
  if (p.height < 3) return words;
  const roomy = p.height >= 9;
  if (roomy) words.push({ x: p.x + 7, y: p.y + 1, text: `Round ${state.round}`, color: WHITE, muted: true });
  // While the table is being set nothing is said on it.
  if (state.setup !== null) return words;
  // Going on is said by the button on the rail; in a preview nobody can.
  const lines = pondLines(state, names, local, false);
  const read = p.height >= 11 ? yourRead(state, local) : '';
  if (read !== '') lines.push({ text: read, kind: 'muted' });
  const bid = state.phase === 'roll' ? null : state.bid;
  const inner = p.height - (roomy ? 4 : 0);
  // The bid as large as the felt lets it be.
  const scale = bid === null ? 0 : lay.big && inner >= 8 + lines.length ? 2 : inner >= 4 + Math.min(2, lines.length) ? 1 : 0;
  // What does not fit goes from the front: who called matters less than what came of it.
  const room = inner - scale * 4 + (roomy ? 1 : 0);
  if (lines.length > room) lines.splice(0, lines.length - Math.max(1, room));
  const count = state.call !== null && state.phase !== 'over' && scale === 2 && inner >= 11 + lines.length;
  let y = p.y + (roomy ? 2 : 0) + Math.max(0, (inner - scale * 4 - (count ? 3 : 0) - lines.length) >> 1);
  if (bid !== null && scale > 0 && state.phase === 'over') {
    // The match is won: a crown where the bid was.
    const age = m.since('crown', 1);
    drawCrown(art, p.x + (p.width >> 1), y * 2 + Math.round((1 - easeOutBack(age / 420)) * -9 * scale), scale, m.still ? -1 : Math.floor(ctx.timeMs / 160) % 24);
    y += scale * 4;
  } else if (bid !== null && scale > 0) {
    const size = 7 * scale;
    const qty = String(bid.qty);
    const w = textWidth(qty, FONT_7, scale) + 9 * scale + size;
    const x = p.x + ((p.width - w) >> 1);
    // A new bid lands on the table.
    const age = m.since('bid', bid.qty * 8 + bid.face);
    const top = y * 2 + Math.round((1 - easeOutBack(age / 240)) * -7 * scale);
    art.letters(qty, x, top, { scale, color: WHITE, low: c(0xd5e4dc), shadow: DARK });
    const cx = x + textWidth(qty, FONT_7, scale) + 3 * scale;
    for (let i = 0; i < 3 * scale; i++) {
      art.rect(cx + i, top + 2 * scale + i, 1, 1, GOLD);
      art.rect(cx + 3 * scale - 1 - i, top + 2 * scale + i, 1, 1, GOLD);
    }
    die(art, x + w - size, top, size, bid.face);
    y += scale * 4;
  }
  if (count) {
    // A box for every die that was bid: each die that counts fills one, and any over stand out.
    const call = state.call!;
    const found = countedSoFar(state);
    const boxes = Math.max(call.bid.qty, found);
    const step = Math.max(2, Math.min(6, Math.floor((p.width - 16) / boxes)));
    const x0 = p.x + ((p.width - boxes * step + 1) >> 1);
    for (let i = 0; i < boxes; i++) {
      const hop = i === found - 1 && !m.still && state.phase === 'reveal' ? Math.max(0, 2 - ((state.phaseFrames - LIFT_FRAMES) % call.countStep)) : 0;
      art.rect(x0 + i * step, y * 2 + 1 - hop, step - 1, 4, i < found ? (i < call.bid.qty ? GOLD : c(0x7fd7a0)) : FELT_LINE);
    }
    y += 3;
  }
  for (const l of lines) {
    if (y >= p.y + p.height - (roomy ? 1 : 0)) break;
    const text = l.text.slice(0, p.width - 4);
    words.push({ x: p.x + Math.max(0, (p.width - text.length) >> 1), y: y++, text, color: l.kind === 'accent' ? GOLD : l.kind === 'danger' ? c(0xffa08a) : WHITE, muted: l.kind === 'muted' });
  }
  return words;
}

// ─── Your rail ───────────────────────────────────────────────────────────────────────────────────

function ownPlace(lay: QbLayout): { readonly x: number; readonly y: number } {
  const r = lay.hand!;
  const h = dieHeight(lay.handDie);
  return { x: r.x + (lay.big ? 6 : 4), y: r.y + 1 + Math.max(0, (r.height - 1 - h) >> 1) };
}

function ownDice(state: QbGame, local: number): readonly number[] {
  return cupsUp(state) ? (state.call!.hands[local] ?? []) : seatView(state, local).own;
}

/** Still tumbling: another face every few steps (`undefined` once die `i` lies still). */
function tumbling(state: QbGame, i: number, own: number, still: boolean): number | undefined {
  const f = state.phaseFrames - i * 2;
  if (state.phase !== 'roll' || still || f >= ROLL_FRAMES - 10) return undefined;
  return 1 + ((Math.floor(f / 3) + i * 2 + own + 600) % 6);
}

function drawOwn(art: Pix, lay: QbLayout, state: QbGame, local: number, ctx: QbRenderCtx, marks: readonly DieMark[] | undefined): void {
  if (lay.handDie !== 'large') return;
  const at = ownPlace(lay);
  ownDice(state, local).forEach((d, i) => {
    const x = at.x + i * (dieWidth('large') + 1);
    const face = tumbling(state, i, d, ctx.reducedMotion);
    const y = at.y * 2 - (face === undefined ? 0 : Math.round(Math.abs(Math.sin((state.phaseFrames - i * 2) / 5)) * 5));
    const mark = marks?.[i];
    die(art, x, y, 10, face ?? d, mark === 'counted' ? GOLD : mark === 'dim' ? DIE_DIM : DIE, mark === 'counted' ? GOLD_LOW : mark === 'dim' ? DIE_DIM_LOW : DIE_LOW);
  });
}

function ownWords(view: Surface, lay: QbLayout, look: Look, state: QbGame, local: number, marks: readonly DieMark[] | undefined): void {
  const left = state.counts[local]!;
  const turn = state.phase === 'bid' && state.turn === local && left > 0;
  const at = ownPlace(lay);
  const x = at.x - 1;
  const y = lay.hand!.y;
  // The dice jump through this row while they roll.
  if (lay.handDie === 'large' && tumbling(state, Math.max(0, left - 1), 1, look.reduced) !== undefined) return;
  view.text(x, y, ' You ', turn ? { fg: INK, bg: GOLD, attrs: Attr.Bold } : { fg: WHITE, bg: RAIL, attrs: Attr.Bold });
  const pips = left === 0 ? 'out' : `${'●'.repeat(left)}${'○'.repeat(Math.max(0, state.rules.startDice - left))}`;
  view.text(x + 6, y, pips, { fg: left === 0 ? RAIL_TEXT : GOLD, bg: RAIL });
  if (lay.handDie === 'large') return;
  ownDice(state, local).forEach((d, i) => {
    const face = tumbling(state, i, d, look.reduced);
    drawDie(view, at.x + i * (dieWidth(lay.handDie) + lay.handGap), at.y, face ?? d, lay.handDie, look, face !== undefined ? 'dim' : (marks?.[i] ?? 'plain'));
  });
}

interface Press {
  readonly rect: Rect;
  readonly label: string;
  /** The key that does the same, on the button's foot. */
  readonly key: string;
  /** Undefined: not now. */
  readonly fill: Color | undefined;
}

/** Nothing is left to bid: the match is over, or this seat is out of it. The rail has one wide button then, or none. */
export const wheelGone = (state: QbGame, local: number): boolean => state.phase === 'over' || state.counts[local] === 0;

/** What stands on the wide button that takes the wheel's place; undefined while it would not answer yet. */
export function wideLabel(state: QbGame, local: number, lan: boolean): string | undefined {
  if (state.phase === 'over') return canNext(state) && !lan ? 'PLAY AGAIN' : undefined;
  return canSkip(state, local) ? 'SEE WHO WINS' : undefined;
}

function presses(lay: QbLayout, state: QbGame, local: number, lan: boolean): Press[] {
  const wh = lay.wheel!;
  if (wheelGone(state, local)) {
    const label = wideLabel(state, local, lan);
    return label === undefined ? [] : [{ rect: wh.wide, label, key: 'Enter', fill: GOLD }];
  }
  const active = state.phase === 'bid' && state.turn === local && state.counts[local]! > 0;
  const [qty, face] = state.pick[local]!;
  const legal = isRaise(state.bid, { qty, face }, totalDice(state), state.rules);
  const canCall = active && state.bid !== null && state.bid.by !== local;
  const out: Press[] = [
    // After a verdict the same button, and the same key, go on.
    canNext(state) ? { rect: wh.bid, label: 'NEXT', key: 'Enter', fill: GOLD } : { rect: wh.bid, label: lay.big ? `BID ${qty}×${face}` : wh.labels[0], key: 'Enter', fill: active && legal ? GOLD : undefined },
    { rect: wh.bluff, label: wh.labels[1], key: 'B', fill: canCall ? RED : undefined },
  ];
  if (state.rules.exact) out.push({ rect: wh.exact, label: wh.labels[2], key: 'E', fill: canCall ? BLUE : undefined });
  return out;
}

function drawWheelPicture(art: Pix, lay: QbLayout, state: QbGame, local: number, lan: boolean): void {
  const wh = lay.wheel!;
  for (const b of presses(lay, state, local, lan)) art.roundRect(b.rect.x, b.rect.y * 2, b.rect.width, 6, 1, b.fill ?? OFF);
  if (!lay.big || wheelGone(state, local)) return;
  const [qty, face] = state.pick[local]!;
  const active = state.phase === 'bid' && state.turn === local && state.counts[local]! > 0;
  art.roundRect(wh.qty.x, wh.qty.y * 2, wh.qty.width, 10, 2, OFF);
  art.letters(String(qty), wh.qty.x + wh.qty.width / 2, wh.qty.y * 2 + 2, { color: active ? WHITE : RAIL_TEXT, align: 'center' });
  die(art, wh.face.x, wh.face.y * 2, 10, face, active ? DIE : DIE_DIM, active ? DIE_LOW : DIE_DIM_LOW);
}

function wheelWords(view: Surface, lay: QbLayout, state: QbGame, local: number, lan: boolean): void {
  if (!wheelGone(state, local)) wheelNumbers(view, lay, state, local);
  for (const b of presses(lay, state, local, lan)) {
    const bg = b.fill ?? OFF;
    const fg = b.fill === undefined ? RAIL_TEXT : b.fill === GOLD ? INK : WHITE;
    const at = (text: string): number => b.rect.x + ((b.rect.width - text.length) >> 1);
    view.text(at(b.label), b.rect.y + 1, b.label, { fg, bg, ...(b.fill !== undefined ? { attrs: Attr.Bold } : {}) });
    view.text(at(b.key), b.rect.y + 2, b.key, { fg, bg });
  }
}

function wheelNumbers(view: Surface, lay: QbLayout, state: QbGame, local: number): void {
  const wh = lay.wheel!;
  const [qty, face] = state.pick[local]!;
  const active = state.phase === 'bid' && state.turn === local;
  // The arrows are the keys: up and down for how many, left and right for the face.
  const tone = { fg: active ? GOLD : RAIL_TEXT, bg: RAIL };
  for (const [r, t] of [[wh.qtyUp, '▲'], [wh.qtyDown, '▼'], [wh.faceUp, '►'], [wh.faceDown, '◄']] as const) view.text(r.x + ((t === '►' ? r.width : r.width - 1) >> 1), r.y + (r.height >> 1), t, tone);
  if (!lay.big) {
    view.text(wh.qty.x, wh.qty.y, `[${String(qty).padStart(3)} ]`, { fg: WHITE, bg: OFF, attrs: Attr.Bold });
    view.text(wh.face.x, wh.face.y, ` ${face} `, { fg: INK, bg: active ? DIE : DIE_DIM, attrs: Attr.Bold });
  }
}
