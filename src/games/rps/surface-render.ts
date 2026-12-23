/**
 * Rock Paper Scissors' renderer: two hands reaching in from the sides, the call over them, the names
 * with their round pips and three throw buttons, drawn into any view. The hands are the show.
 *
 * Hands come in three looks: half-block pixel art (sleeves in the seat's theme colour, running out of
 * the view) when the terminal has half blocks and colour, six-row ASCII art on plain terminals, and a
 * boxed word in small views. While a round is open both hands rest as fists, lit once their seat has
 * locked in; during the count they pump on the beat; at the reveal they shoot forward in the thrown
 * shapes, then the winner's presses on and the loser's gives way and fades. Behind pixel hands lie
 * the two seats' colours, and the winner's takes ground. Reduced motion shows only where it all ends.
 *
 * **Hidden throws stay hidden.** The other seat's throw is drawn only from `shown`, after the
 * reveal. The local seat's own locked throw is named under its hand and on its button (the player
 * chose it); `hidden` of any other seat is never read here.
 *
 * Seat names come from the render context: "You" for the local seat, the other seat's own name (from
 * `ctx.seats`; "Bot" or "Rival" when the host gives none), and no names in attract previews. Text
 * comes from theme tokens checked against its background (4.5:1 on every built-in theme).
 * Rendering reads the state and never changes it.
 */

import type { Color, DrawCtx, Rect, RenderCtx, SeatInfo, Style, Surface } from '../../engine/contracts/index.js';
import { Ansi, Attr, MIN_TEXT_CONTRAST, ansi, hex, legibleOn, mix } from '../../engine/contracts/index.js';
import { MIN_TEXT, OWN_WORDS, TALK_FACE, drawOwnTalk, drawOwnTalkFace, drawTalk, drawTalkFace, talkHeight, type DrawTalkOptions } from '../../engine/util/talk-bubble.js';
import { callWidth, drawLetters } from './font.js';
import { HAND_ASCII, HAND_MAPS, HAND_PX_H, HAND_PX_W, asciiRow } from './hands.js';
import { BEAT, COUNT_BEATS, NEXT_DELAY, TARGET, initRps, type RpsGame } from './module-state.js';
import { rpsLayout, type RpsLayout } from './surface-layout.js';

/** What the renderer reads from the context (`chrome: false` draws the arena alone, for the title card). */
export type RpsRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player' | 'seats'> & Partial<Pick<RenderCtx, 'quitKey' | 'menuOpen' | 'talk' | 'me'>> & { readonly chrome?: boolean };

const WHITE = hex('#FFFFFF');
const BLACK = hex('#000000');
/** Skin tones of the two hands (pixel art only; the picture's own colours). */
const SKIN: readonly [Color, Color] = [hex('#F3C39C'), hex('#C98B62')];

const NAME: readonly string[] = Object.freeze(['Rock', 'Paper', 'Scissors']);
const UPPER: readonly string[] = Object.freeze(['ROCK', 'PAPER', 'SCISSORS']);
const VERB: readonly string[] = Object.freeze(['blunts', 'covers', 'cut']);
const COUNT_WORDS: readonly string[] = Object.freeze(['ROCK', 'PAPER', 'SCISSORS']);
/** Steps the "SHOOT!" call holds after the reveal before the round's verdict. */
const SHOOT_HOLD = 9;
/** Steps the verdict takes to settle: the winner's hand presses on, the loser's gives way and fades. */
const PUSH_FRAMES = 8;
/** How far a beaten hand fades. */
const LOST_FADE = 0.55;

interface Look {
  readonly mono: boolean;
  readonly pixel: boolean;
  readonly g1: boolean;
  /** 16 colours: a mix of two comes out as black, so nothing fades. */
  readonly flat: boolean;
  readonly base: Color;
  readonly text: Color;
  readonly line: Color;
  readonly hover: Color;
  readonly seat: readonly [Color, Color];
  readonly accent: Color;
  readonly theme: DrawCtx['theme'];
}

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const t = ctx.theme;
  const mono = view.caps.colorDepth === 'mono';
  return {
    mono,
    pixel: !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half'),
    g1: view.caps.glyphTier >= 1,
    flat: view.caps.colorDepth === '16',
    base: t.surface.base,
    text: t.text.primary,
    line: t.border.strong,
    hover: t.focus.hoverBg,
    seat: [t.players[0], t.players[1]],
    accent: t.accent.primary,
    theme: t,
  };
}

type Kind = 'text' | 'muted' | 'accent' | 's0' | 's1';

/** A text style of `kind` on `bg`, legible (4.5:1) on every theme; attributes only without colour. */
function styleOf(look: Look, kind: Kind, bg: Color = look.base, bold = false): Style {
  if (look.mono) return kind === 'accent' || bold ? { attrs: Attr.Bold } : kind === 'muted' ? { attrs: Attr.Dim } : {};
  const t = look.theme;
  const want = kind === 'muted' ? t.text.muted : kind === 'accent' ? look.accent : kind === 's0' ? look.seat[0] : kind === 's1' ? look.seat[1] : look.text;
  const fg = legibleOn(want, bg, MIN_TEXT_CONTRAST, [t.text.secondary, t.text.primary, WHITE, BLACK]);
  return { fg, bg, ...(bold || kind === 'accent' || kind === 's0' || kind === 's1' ? { attrs: Attr.Bold } : {}) };
}

const seatKind = (seat: number): Kind => (seat === 0 ? 's0' : 's1');

/**
 * Seat names for the labels (none in attract previews): "You" for the local seat, the other seat's
 * own name when the host gave seats, else "Bot" ("Rival" over LAN).
 */
export function seatNames(mode: RenderCtx['mode'], local: number, seats?: readonly SeatInfo[]): readonly [string, string] {
  if (mode === 'attract') return ['', ''];
  const otherSeat = local === 1 ? 0 : 1;
  const given = seats?.[otherSeat]?.name.trim();
  const other = given !== undefined && given !== '' ? given : mode === 'lan' ? 'Rival' : 'Bot';
  return local === 1 ? [other, 'You'] : ['You', other];
}

/** `GameModule.render`. */
export function renderRps(state: RpsGame, view: Surface, ctx: RpsRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const look = lookFor(view, ctx);
  const lay = rpsLayout(view.width, view.height);
  const attract = ctx.mode === 'attract';
  const local = attract ? -1 : ctx.player === 1 ? 1 : 0;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.base, fg: look.text }, ' ');
  const names = seatNames(ctx.mode, local < 0 ? 0 : local, ctx.seats);
  const pixels = lay.hand === 'pixel' && look.pixel;
  if (pixels) drawGround(view, lay, look, state, ctx.reducedMotion);
  for (const seat of [0, 1] as const) drawHand(view, lay, look, state, seat, ctx.reducedMotion);
  if (ctx.chrome === false) return;
  if (ctx.menuOpen !== true) drawCall(view, lay, look, state, names, ctx.reducedMotion);
  if (lay.tags !== undefined) for (const seat of [0, 1] as const) drawTag(view, lay, look, state, seat, local, names);
  if (lay.header !== undefined) drawHeader(view, lay, look, state, names);
  if (lay.sub !== undefined && state.matches[0] + state.matches[1] > 0) centre(view, lay.sub, `Matches ${state.matches[0]} - ${state.matches[1]}`, styleOf(look, 'muted'), 0, lay.cols);
  if (attract) return;
  drawButtons(view, lay, look, state, local);
  if (ctx.me !== undefined) drawBoth(view, lay, ctx, ctx.me.seat === 1 ? 1 : 0);
  else if (ctx.talk !== undefined) drawTalk(view, rpsTalkPlace(view, lay), ctx, { centre: underHand(lay, 1) });
  if (lay.status !== undefined && ctx.menuOpen !== true) centre(view, lay.status, statusText(state), styleOf(look, 'accent'), 0, lay.cols);
}

/**
 * Where the opponent talks: under its hand, right of the buttons; in narrow views one line under the
 * hands, where a row is free.
 */
function rpsTalkPlace(view: Surface, lay: RpsLayout): Rect | undefined {
  const last = lay.buttons[2];
  if (last === undefined || lay.tags === undefined) return undefined;
  const beside: Rect = { x: last.x + last.width + 3, y: lay.tags + 1, width: lay.cols - last.x - last.width - 4, height: lay.rows - lay.tags - 1 };
  if (beside.width >= BUBBLE_MIN && talkHeight(view, beside.width, beside.height) > 0) return beside;
  return lay.hand === 'pixel' && last.y > lay.tags + 1 ? { x: 0, y: lay.tags + 1, width: lay.cols, height: 1 } : undefined;
}
/** Columns under which a bubble beside the buttons would cut most lines. */
const BUBBLE_MIN = 24;

/** The column in the middle of a seat's hand, inside the view (a sleeve may leave it). */
const underHand = (lay: RpsLayout, seat: number): number => {
  const hand = lay.hands[seat === 1 ? 1 : 0];
  return Math.max(0, Math.min(lay.cols, hand.x + (hand.width >> 1)));
};

/**
 * The two who play, each under their own hand and looking at the other, with the buttons between them.
 * Where the buttons leave no room beside them, a line each in the rows between the hands and the buttons.
 */
function drawBoth(view: Surface, lay: RpsLayout, ctx: RpsRenderCtx, mine: 0 | 1): void {
  const [first, , last] = lay.buttons;
  if (first === undefined || last === undefined || lay.tags === undefined) return;
  const options = (seat: number): DrawTalkOptions => ({ below: false, centre: underHand(lay, seat), ...(seat === 1 ? { looks: 'left', align: 'right' } : {}) });
  const y = lay.tags + 1;
  const width = first.x - 4;
  const height = lay.rows - y;
  if (width >= BUBBLE_MIN && talkHeight(view, width, height) > 0) {
    const under = (seat: number): Rect => ({ x: seat === 0 ? 1 : lay.cols - 1 - width, y, width, height });
    drawTalk(view, under(1 - mine), ctx, options(1 - mine));
    drawOwnTalk(view, under(mine), ctx, options(mine));
    return;
  }
  // The call stands under the hands where the gap between them is narrow.
  const from = lay.letters === 0 && lay.call.y >= y ? lay.call.y + lay.call.height : y;
  const free = first.y - from;
  if (free < 1) return;
  // The faces at the ends of the row of buttons, if there is room for them there.
  const faces = first.x >= TALK_FACE.width + 3 && lay.rows - from >= TALK_FACE.height && talkHeight(view, TALK_FACE.width * 3, TALK_FACE.height) === TALK_FACE.height;
  const faceX = (seat: number): number => (seat === 0 ? 1 : lay.cols - 1 - TALK_FACE.width);
  if (faces) {
    drawTalkFace(view, faceX(1 - mine), from, ctx, mine === 0 ? 'left' : 'right');
    drawOwnTalkFace(view, faceX(mine), from, ctx, mine === 0 ? 'right' : 'left');
  }
  // In one row where that leaves the opponent a sentence, else one under the other. Next to a face the
  // words begin at it, else they stand under the hand.
  const edge = faces ? TALK_FACE.width + 2 : 0;
  const ownX = Math.max(edge, Math.min(lay.cols - edge - OWN_WORDS, faces ? (mine === 0 ? 0 : lay.cols) : underHand(lay, mine) - (OWN_WORDS >> 1)));
  const rest = mine === 0 ? lay.cols - edge - ownX - OWN_WORDS - 1 : ownX - 1 - edge;
  const oneRow = free === 1 || rest >= 2 * MIN_TEXT;
  const own: Rect = oneRow ? { x: ownX, y: from, width: OWN_WORDS, height: 1 } : { x: 0, y: from + 1, width: lay.cols, height: 1 };
  const theirs: Rect = oneRow ? { x: mine === 0 ? ownX + OWN_WORDS + 1 : edge, y: from, width: rest, height: 1 } : { x: 0, y: from, width: lay.cols, height: 1 };
  const words = (seat: number): DrawTalkOptions => ({ below: false, centre: faces ? (seat === 0 ? 0 : lay.cols) : underHand(lay, seat) });
  drawTalk(view, theirs, ctx, words(1 - mine));
  drawOwnTalk(view, own, ctx, words(mine));
}

/** The two seats' colours behind the hands, meeting in a slanted edge the winner pushes over. */
function drawGround(view: Surface, lay: RpsLayout, look: Look, state: RpsGame, reduced: boolean): void {
  const y0 = lay.hands[0].y * 2;
  const h = lay.hands[0].height * 2;
  const tint = (seat: 0 | 1, on: number): Color => mix(look.base, look.seat[seat], on);
  const p = pushOf(state, reduced);
  const shift = state.roundWinner < 0 ? 0 : (state.roundWinner === 0 ? 1 : -1) * p * lay.cols * 0.14;
  const lit = (seat: 0 | 1): number => 0.1 + (state.roundWinner === seat ? 0.08 * p : 0);
  const [a, b] = [tint(0, lit(0)), tint(1, lit(1))];
  for (let py = 0; py < h; py++) {
    const x = Math.round(lay.cols / 2 + shift + (h / 2 - py) * 0.4);
    view.fillPixels({ x: 0, y: y0 + py, width: x, height: 1 }, a);
    view.fillPixels({ x, y: y0 + py, width: lay.cols - x, height: 1 }, b);
  }
}

/** 0 while the round is open, then up to 1 as the verdict lands. */
function pushOf(state: RpsGame, reduced: boolean): number {
  if (state.phase !== 'reveal' && state.phase !== 'over') return 0;
  if (reduced) return 1;
  const t = Math.max(0, Math.min(1, (state.phaseFrames - SHOOT_HOLD) / PUSH_FRAMES));
  return 1 - (1 - t) ** 3;
}

// ─── Hands ───────────────────────────────────────────────────────────────────────────────────────

/** What a seat's hand shows now: a throw, how lit it is and where it is. */
interface Pose {
  readonly move: number;
  /** 0 = full colour, up to 1 = faded into the background. */
  readonly fade: number;
  /** Pixels (or rows) the hand is lifted by, for the count's pump. */
  readonly lift: number;
  /** Pixels the hand is ahead of its place, towards the other (negative: behind it). */
  readonly ahead: number;
}

/** Steps a resting hand holds each half of a breath. */
const BREATH = 12;

/**
 * Resting hands breathe, a pixel towards each other and back, by turns: through a reveal, and in previews
 * (which must not go still) while a round is open too. In play an open round is idle, so they rest there.
 */
function breathOf(state: RpsGame, seat: 0 | 1, reduced: boolean): number {
  if (reduced || (state.phase !== 'reveal' && !state.attract)) return 0;
  return Math.floor((state.phaseFrames + (seat * BREATH) / 2) / BREATH) % 2;
}

export function poseOf(state: RpsGame, seat: 0 | 1, reduced: boolean): Pose {
  if (state.phase === 'reveal' || state.phase === 'over') {
    const w = state.roundWinner;
    const lost = w !== -1 && w !== seat;
    const p = pushOf(state, reduced);
    // Shot forward from behind, then the verdict: on for the winner, back for the loser.
    const t = reduced ? 1 : Math.min(1, state.phaseFrames / 4);
    const shot = -5 * (1 - t) ** 2;
    return { move: state.shown[seat], fade: lost ? LOST_FADE * p : 0, lift: 0, ahead: shot + (w === -1 ? 0 : lost ? -3 * p : 1.5 * p) + (state.phaseFrames >= SHOOT_HOLD + PUSH_FRAMES ? breathOf(state, seat, reduced) : 0) };
  }
  if (state.phase === 'count') {
    // Up between the beats, down on each beat, faster as it falls.
    const f = (state.phaseFrames % BEAT) / BEAT;
    return { move: 0, fade: 0, lift: reduced ? 0 : Math.round(4 * (f < 0.5 ? 1 - (1 - 2 * f) ** 2 : 1 - (2 * f - 1) ** 2)), ahead: 0 };
  }
  // A seat that just locked in gives a short hop.
  const hop = state.lockFrames[seat];
  return { move: 0, fade: state.locked[seat] ? 0 : 0.35, lift: state.locked[seat] && !reduced && hop < 6 ? [1, 2, 3, 2, 1, 0][hop]! : 0, ahead: breathOf(state, seat, reduced) };
}

function drawHand(view: Surface, lay: RpsLayout, look: Look, state: RpsGame, seat: 0 | 1, reduced: boolean): void {
  const slot = lay.hands[seat];
  const pose = poseOf(state, seat, reduced);
  if (lay.hand === 'pixel' && look.pixel) {
    pixelHand(view, slot, look, seat, pose, lay.scale);
    return;
  }
  if (lay.hand !== 'word') {
    asciiHand(view, slot, look, seat, pose);
    return;
  }
  wordHand(view, slot, look, state, seat, pose);
}

function pixelHand(view: Surface, slot: Rect, look: Look, seat: 0 | 1, pose: Pose, scale: 1 | 2): void {
  const sleeve = look.seat[seat];
  const skin = SKIN[seat];
  const fade = (c: Color): Color => (pose.fade > 0 && !look.flat ? mix(c, look.base, pose.fade) : c);
  const palette: Readonly<Record<string, Color>> = {
    K: fade(mix(skin, BLACK, 0.72)),
    H: fade(mix(skin, WHITE, 0.45)),
    S: fade(skin),
    D: fade(mix(skin, BLACK, 0.25)),
    A: fade(sleeve),
    B: fade(mix(sleeve, BLACK, 0.3)),
    W: fade(mix(sleeve, WHITE, 0.8)),
    L: fade(mix(sleeve, WHITE, 0.4)),
  };
  const map = HAND_MAPS[pose.move] ?? HAND_MAPS[0]!;
  // The canvas is 20 px tall per scale step: 16 px of hand, resting 3 px low, lifted by `lift`.
  const top = slot.y * 2 + (3 - Math.min(3, pose.lift)) * scale;
  const ahead = Math.round(pose.ahead * scale);
  const x0 = slot.x + (seat === 0 ? ahead : -ahead);
  for (let py = 0; py < HAND_PX_H; py++) {
    const row = map[py]!;
    const y = top + py * scale;
    for (let px = 0; px < HAND_PX_W; px++) {
      const c = palette[row[seat === 0 ? px : HAND_PX_W - 1 - px]!];
      if (c !== undefined) view.fillPixels({ x: x0 + px * scale, y, width: scale, height: scale }, c);
    }
    // The sleeve runs on to the edge of the view.
    const c = palette[row[0]!];
    if (c === undefined) continue;
    if (seat === 0) view.fillPixels({ x: 0, y, width: x0, height: scale }, c);
    else view.fillPixels({ x: x0 + HAND_PX_W * scale, y, width: view.width - x0 - HAND_PX_W * scale, height: scale }, c);
  }
}

function handStyle(look: Look, seat: 0 | 1, pose: Pose): Style {
  if (look.mono) return pose.fade >= 0.5 ? { attrs: Attr.Dim } : pose.fade > 0 ? {} : { attrs: Attr.Bold };
  // Faded hands are drawn in the muted text colour so they still read (glyphs need 3:1).
  return pose.fade >= 0.5 ? styleOf(look, 'muted') : styleOf(look, seatKind(seat), look.base, pose.fade === 0);
}

function asciiHand(view: Surface, slot: Rect, look: Look, seat: 0 | 1, pose: Pose): void {
  const art = HAND_ASCII[pose.move] ?? HAND_ASCII[0]!;
  const style = handStyle(look, seat, pose);
  const x = slot.x + Math.max(0, Math.floor((slot.width - 18) / 2));
  const y = slot.y + Math.max(0, Math.floor((slot.height - 7) / 2)) + (pose.lift >= 2 ? 0 : 1);
  art.forEach((row, k) => {
    const yy = y + k;
    if (yy < slot.y + slot.height) view.text(x, yy, asciiRow(row, seat === 1), style, slot.width);
  });
}

function wordHand(view: Surface, slot: Rect, look: Look, state: RpsGame, seat: 0 | 1, pose: Pose): void {
  const open = state.phase === 'reveal' || state.phase === 'over';
  const word = open ? UPPER[pose.move]! : state.locked[seat] ? (look.g1 ? '✓' : 'OK') : state.phase === 'count' ? 'READY' : '?';
  const style = handStyle(look, seat, pose);
  if (slot.height >= 3 && slot.width >= 4) {
    frame(view, slot, look, look.mono ? {} : { fg: look.line, bg: look.base });
    const inner = slot.width - 2;
    const w = word.length > inner ? word.slice(0, inner) : word;
    view.text(slot.x + 1 + Math.floor((inner - w.length) / 2), slot.y + 1, w, style, inner);
    return;
  }
  const w = word.length > slot.width ? word.slice(0, slot.width) : word;
  view.text(slot.x + Math.max(0, Math.floor((slot.width - w.length) / 2)), slot.y, w, style, slot.width);
}

function frame(view: Surface, r: Rect, look: Look, style: Style): void {
  const [tl, tr, bl, br, h, v] = look.g1 ? ['┌', '┐', '└', '┘', '─', '│'] : ['+', '+', '+', '+', '-', '|'];
  const x1 = r.x + r.width - 1;
  const y1 = r.y + r.height - 1;
  for (let x = r.x + 1; x < x1; x++) {
    view.set(x, r.y, h!, style);
    view.set(x, y1, h!, style);
  }
  for (let y = r.y + 1; y < y1; y++) {
    view.set(r.x, y, v!, style);
    view.set(x1, y, v!, style);
  }
  view.set(r.x, r.y, tl!, style);
  view.set(x1, r.y, tr!, style);
  view.set(r.x, y1, bl!, style);
  view.set(x1, y1, br!, style);
}

// ─── The call, tags and header ───────────────────────────────────────────────────────────────────

/** Who a seat is in text: its name, or its side in attract previews. */
function who(names: readonly [string, string], seat: number): string {
  return names[seat] === '' || names[seat] === undefined ? (seat === 0 ? 'Left' : 'Right') : names[seat]!;
}

/** "Paper covers rock", "Rock meets rock". */
export function reasonText(a: number, b: number): string {
  if (a === b) return `${NAME[a]!} meets ${NAME[a]!.toLowerCase()}`;
  const [w, l] = (a - b + 3) % 3 === 1 ? [a, b] : [b, a];
  return `${NAME[w]!} ${VERB[w]!} ${NAME[l]!.toLowerCase()}`;
}

/** The round's (or the match's) verdict, short: "YOU WIN", "BOT WINS", "DRAW". */
function verdict(names: readonly [string, string], winner: number): string {
  if (winner === -1) return 'DRAW';
  const n = who(names, winner);
  return n === 'You' ? 'YOU WIN' : `${n.toUpperCase()} WINS`;
}

/** What is called now, and in whose colour. */
function callOf(state: RpsGame, names: readonly [string, string]): { text: string; kind: Kind } {
  if (state.phase === 'choose') return { text: 'VS', kind: 'muted' };
  if (state.phase === 'count') return { text: COUNT_WORDS[Math.min(COUNT_BEATS - 1, Math.floor(state.phaseFrames / BEAT))]!, kind: 'accent' };
  if (state.phase === 'reveal' && state.phaseFrames < SHOOT_HOLD) return { text: 'SHOOT!', kind: 'accent' };
  const w = state.phase === 'over' ? state.matchWinner : state.roundWinner;
  return { text: verdict(names, w), kind: w < 0 ? 'accent' : seatKind(w) };
}

function drawCall(view: Surface, lay: RpsLayout, look: Look, state: RpsGame, names: readonly [string, string], reduced: boolean): void {
  const c = lay.call;
  if (c.width < 3) return;
  const { text, kind } = callOf(state, names);
  const over = state.phase === 'reveal' || state.phase === 'over';
  const reason = over && (state.phase === 'over' || state.phaseFrames >= SHOOT_HOLD) ? reasonText(state.shown[0], state.shown[1]) : '';
  const style = styleOf(look, kind, look.base, true);
  if (lay.letters > 0) {
    const wide = callWidth(text);
    const scale: 1 | 2 | undefined = !look.pixel || wide === undefined ? undefined : lay.letters === 2 && wide * 2 <= c.width ? 2 : wide <= c.width ? 1 : undefined;
    if (scale !== undefined) {
      // A new word flashes and settles into its colour.
      const beat = state.phase === 'count' ? state.phaseFrames % BEAT : over ? (state.phaseFrames < SHOOT_HOLD ? state.phaseFrames : state.phaseFrames - SHOOT_HOLD) : 9;
      const flash = reduced ? 0 : Math.max(0, 1 - beat / 4);
      const rows = scale === 2 ? 5 : 3;
      drawLetters(view, Math.floor((c.width - wide! * scale) / 2), c.y + Math.floor((c.height - rows) / 2), text, scale, mix(style.fg ?? look.text, look.text, flash));
    } else centre(view, c.y + Math.floor(c.height / 2), text, style, c.x, c.width);
    // Why: between the two tags, where it stands clear of both (a draw on a narrow view may not).
    const right = Math.min(lay.cols, lay.hands[0].x + lay.hands[0].width);
    const left = Math.max(0, lay.hands[0].x);
    const tagEnd = left + Math.ceil((right - left + Math.max(...state.shown.map((m) => UPPER[m]?.length ?? 0))) / 2);
    if (reason !== '' && lay.tags !== undefined && Math.floor((lay.cols - reason.length) / 2) >= tagEnd + 1) centre(view, lay.tags, reason, styleOf(look, 'muted'), 0, lay.cols);
    return;
  }
  if (text.length <= c.width) centre(view, c.y, text, style, c.x, c.width);
  if (reason !== '' && c.height >= 2 && reason.length <= c.width) centre(view, c.y + 1, reason, styleOf(look, 'muted'), c.x, c.width);
}

function drawTag(view: Surface, lay: RpsLayout, look: Look, state: RpsGame, seat: 0 | 1, local: number, names: readonly [string, string]): void {
  const slot = lay.hands[seat];
  const y = lay.tags!;
  const check = look.g1 ? ' ✓' : '';
  let text: string;
  let kind: Kind = seatKind(seat);
  if (state.phase === 'reveal' || state.phase === 'over') {
    text = UPPER[state.shown[seat]]!;
    if (state.roundWinner !== -1 && state.roundWinner !== seat && (state.phase === 'over' || state.phaseFrames >= SHOOT_HOLD)) kind = 'muted';
  } else if (state.locked[seat]) {
    // Only the local seat's own throw is ever named before the reveal.
    text = seat === local && state.hidden[seat] >= 0 ? `${UPPER[state.hidden[seat]]!}${check}` : `LOCKED IN${check}`;
  } else {
    text = names[seat] === '' ? '' : seat === local ? 'your throw?' : 'choosing...';
    kind = 'muted';
  }
  // Under the hand, which reaches further in than its slot's middle; kept clear of the reason.
  const x = Math.max(0, slot.x);
  if (text !== '') centre(view, y, text, styleOf(look, kind), x, Math.min(lay.cols, slot.x + slot.width) - x);
}

/** The names and the rounds each has won, facing each other over the middle of the view. */
function drawHeader(view: Surface, lay: RpsLayout, look: Look, state: RpsGame, names: readonly [string, string]): void {
  const y = lay.header!;
  const big = lay.bigPips && look.pixel;
  const step = big ? 6 : 2;
  const mid = Math.floor(lay.cols / 2);
  const off = big ? 6 : 3;
  for (const seat of [0, 1] as const) {
    const side = seat === 0 ? -1 : 1;
    const fresh = (state.phase === 'reveal' || state.phase === 'over') && state.roundWinner === seat ? state.score[seat] - 1 : -1;
    for (let i = 0; i < TARGET; i++) {
      // Filled from the middle outwards; the round just won lands with the verdict.
      const on = i < state.score[seat] && !(i === fresh && state.phase === 'reveal' && state.phaseFrames < SHOOT_HOLD);
      const x = mid + side * (off + i * step) - (seat === 0 ? step - 1 : 0) + (seat === 0 && !big ? 1 : 0);
      if (big) {
        const c = on ? look.seat[seat] : look.flat ? ansi(Ansi.BrightBlack) : mix(look.base, look.seat[seat], 0.22);
        view.fillPixels({ x: x + 1, y: y * 2, width: 3, height: 4 }, c);
        view.fillPixels({ x, y: y * 2 + 1, width: 5, height: 2 }, c);
      } else view.set(x, y, on ? (look.g1 ? '●' : '#') : look.g1 ? '○' : '-', styleOf(look, seatKind(seat)));
    }
    const name = names[seat].toUpperCase();
    const w = view.measure.width(name);
    const edge = off + TARGET * step + 1;
    const x = seat === 0 ? mid - edge - w : mid + edge;
    if (name !== '' && x >= 0 && x + w <= lay.cols) view.text(x, y, name, styleOf(look, seatKind(seat)));
  }
}

// ─── Buttons ─────────────────────────────────────────────────────────────────────────────────────

function drawButtons(view: Surface, lay: RpsLayout, look: Look, state: RpsGame, local: number): void {
  const choosing = state.phase === 'choose';
  const mine = local >= 0 && state.locked[local] ? state.hidden[local] : -1;
  for (let m = 0; m < lay.buttons.length; m++) {
    const r = lay.buttons[m]!;
    const cursorOn = local >= 0 && choosing && mine < 0 && state.cursor[local] === m;
    const chosen = choosing && mine === m;
    const off = state.phase === 'count' || (choosing && mine >= 0 && !chosen);
    let bg = look.base;
    if (!look.mono) {
      if (chosen) bg = mix(look.base, local === 1 ? look.seat[1] : look.seat[0], 0.45);
      else if (cursorOn) bg = look.hover;
      else if (!lay.boxed) bg = mix(look.base, look.text, 0.08);
      view.fill(r, { bg, fg: look.text }, ' ');
    } else if (cursorOn || chosen) {
      view.fill(r, { attrs: Attr.Inverse }, ' ');
    }
    const label = lay.labels === 'letter' ? NAME[m]![0]! : `${NAME[m]![0]!} ${NAME[m]!}`;
    const textY = r.y + Math.floor(r.height / 2);
    const labelStyle: Style = look.mono ? { attrs: (cursorOn || chosen ? Attr.Inverse | Attr.Bold : 0) | (off ? Attr.Dim : 0) } : styleOf(look, off ? 'muted' : cursorOn || chosen ? 'accent' : 'text', bg, cursorOn || chosen);
    if (lay.boxed && r.width >= 4) {
      const edge = look.mono ? (cursorOn || chosen ? { attrs: Attr.Inverse } : {}) : { fg: legibleOn(cursorOn || chosen ? look.accent : look.line, bg, 3, [look.text, WHITE, BLACK]), bg };
      frame(view, r, look, edge);
    }
    const inner = lay.boxed ? r.width - 2 : r.width;
    const x0 = lay.boxed ? r.x + 1 : r.x;
    const t = label.length > inner ? label.slice(0, inner) : label;
    const x = x0 + Math.max(0, Math.floor((inner - t.length) / 2));
    view.text(x, textY, t, labelStyle, inner);
    // The key on the button: its first letter.
    if (t.length > 1 && !look.mono && !off) view.text(x, textY, t[0]!, styleOf(look, 'accent', bg, true));
  }
}

// ─── Status ──────────────────────────────────────────────────────────────────────────────────────

/** The line under the buttons: only once a match is over, and Enter starts the next. */
export function statusText(state: RpsGame): string {
  return state.phase === 'over' && state.phaseFrames >= NEXT_DELAY ? 'Enter: next match' : '';
}

function centre(view: Surface, y: number, text: string, style: Style, x0: number, width: number): void {
  if (width <= 0) return;
  const w = Math.min(view.measure.width(text), width);
  view.text(x0 + Math.max(0, Math.floor((width - w) / 2)), y, text, style, width);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** `GameModule.titleCard`: rock against scissors at the reveal, under the game's name. */
export function drawRpsTitleCard(view: Surface, ctx: DrawCtx): void {
  const st = initRps(0, { mode: 'attract' });
  st.phase = 'reveal';
  st.phaseFrames = 30;
  st.shown = [0, 2];
  st.roundWinner = 0;
  renderRps(st, view, { ...ctx, mode: 'attract', player: 0, chrome: false });
  const title = view.width >= 23 ? 'ROCK PAPER SCISSORS' : 'R-P-S';
  if (view.width >= title.length + 2 && view.height >= 3) {
    const look = lookFor(view, ctx);
    const lay = rpsLayout(view.width, view.height);
    const y = lay.header ?? 0;
    const x = Math.max(0, Math.floor((view.width - title.length - 2) / 2));
    const fg = legibleOn(mix(look.accent, BLACK, 0.75), look.accent, MIN_TEXT_CONTRAST, [ctx.theme.text.onAccent, BLACK, WHITE]);
    view.text(x, y, ` ${title} `, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: look.accent, attrs: Attr.Bold });
  }
}
