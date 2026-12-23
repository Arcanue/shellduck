/**
 * What stands beside the pond, and the cards.
 *
 * - The panel: the time to the tide as a clock and a bar that runs dry, every duck with its wins, and
 *   what the player's duck carries, as pictures. A round begins with the keys it takes, once.
 * - Where the view has no room for a panel: the same in a row above and a row below the pond.
 * - The cards: setup, pause, items, the end of a round and of a match. They stand in the panel where it
 *   is wide enough, else over the pond (menu.ts says where a row is).
 *
 * Each has a version in characters for terminals without half blocks or colour. Nothing here depends
 * on colour alone: a duck has its number, the row in focus has its keys beside it (and `>` without
 * colour), wins are counted in marks.
 */

import type { Color, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, borderFor } from '../../engine/contracts/index.js';
import { CARD_ROWS, POWERS, STEPPER_W, cardBox, modeBlurb, setupLabel, setupValue, type CardBox } from './menu.js';
import type { SplashPalette } from './palette.js';
import { FONT_5, FONT_7, clamp01, easeOut, easeOutBack, fitScale, type Face, type Pix } from '../../engine/util/pixkit.js';
import {
  FX_PICKUP,
  FX_TICKS,
  ITEM_KINDS,
  Item,
  Mode,
  PAUSE_ROW_HOWTO,
  PAUSE_ROW_RESUME,
  PAUSE_ROW_SCHEME,
  Phase,
  ROW_HOWTO,
  ROW_START,
  TICK_HZ,
  TIE_NONE,
  TIE_ON_SOAKS,
  liveSeeds,
  tieBreak,
  winsNeeded,
  type SplashState,
} from './rules.js';
import { OWN_LINE, OWN_WORDS, drawOwnTalkLabel, drawTalkLabel } from '../../engine/util/talk-bubble.js';
import { PORTRAIT, SEEDS, itemSprite, paint, stamp } from './sprites.js';
import type { SplashLayout } from './surface-layout.js';
import { ITEM_MARK3 } from './surface-render-glyphs.js';

/** What the HUD and the cards need to know about the frame being drawn. */
export interface Scene {
  readonly view: Surface;
  readonly lay: SplashLayout;
  readonly state: SplashState;
  readonly pal: SplashPalette;
  readonly mono: boolean;
  /** The picture of the whole view, where it is one. Painted first; the words go on top of it. */
  readonly pix: Pix | undefined;
  /** The local player's duck. */
  readonly you: number;
  readonly attract: boolean;
  /** A name for every duck. */
  readonly names: readonly string[];
  /** Ticks since the phase began, with the part of the next one that has passed. */
  readonly t: number;
  readonly still: boolean;
  /** What the two who play say, and the theme for it. */
  readonly ctx: Pick<RenderCtx, 'theme' | 'talk' | 'me'>;
}

// ─── Words ───────────────────────────────────────────────────────────────────────────────────────

/** A style on the panels' ground. */
function ink(sc: Scene, fg: Color, attrs = 0): Style {
  return sc.mono ? (attrs !== 0 ? { attrs } : {}) : { fg, bg: sc.pal.overlay, attrs };
}

function say(sc: Scene, x: number, y: number, text: string, style: Style, room = 99): number {
  if (y < 0 || y >= sc.view.height || room <= 0) return 0;
  return sc.view.text(x, y, text.slice(0, room), style);
}

/** A key on its chip; returns the cells it takes. */
function key(sc: Scene, x: number, y: number, name: string): number {
  return say(sc, x, y, ` ${name} `, sc.mono ? { attrs: Attr.Inverse } : { fg: sc.pal.onChip, bg: sc.pal.chip });
}

/** A key of one cell: the arrows at the ends of a row. */
function key1(sc: Scene, x: number, y: number, name: string): void {
  say(sc, x, y, name, sc.mono ? { attrs: Attr.Inverse } : { fg: sc.pal.onChip, bg: sc.pal.chip });
}

const g1 = (sc: Scene): boolean => sc.view.caps.glyphTier >= 1;
const arrow = (sc: Scene, way: 'left' | 'right'): string => (g1(sc) ? (way === 'left' ? '←' : '→') : way === 'left' ? '<' : '>');

/** Time to the tide as m:ss, 'TIDE' once it is in, '' outside a round. */
export function clockText(state: SplashState): string {
  if (state.phase === Phase.Setup || state.phase === Phase.MatchOver) return '';
  if (state.sudden !== 0) return 'TIDE';
  const left = Math.max(0, Math.ceil((state.clock - state.tick) / TICK_HZ));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

/** What the clock stands for right now. */
function clockLabel(state: SplashState): string {
  if (state.phase === Phase.Countdown) return `Round ${state.round}`;
  if (state.phase === Phase.RoundOver) return `First to ${winsNeeded(state)}`;
  if (state.sudden !== 0) return 'Swim inwards!';
  return state.mode === Mode.Party ? 'Time left' : 'Tide in';
}

/** The clock's last seconds, and the tide. */
const pressing = (state: SplashState): boolean => state.phase !== Phase.RoundOver && (state.sudden !== 0 || state.clock - state.tick <= 10 * TICK_HZ);

/** Wins as marks: filled for rounds won, hollow for those still needed. */
function pips(sc: Scene, i: number): string {
  const need = winsNeeded(sc.state);
  const won = Math.min(need, sc.state.ducks[i]!.wins);
  return (g1(sc) ? '●' : '*').repeat(won) + (g1(sc) ? '○' : '.').repeat(need - won);
}

const inRound = (state: SplashState): boolean => state.phase === Phase.Play || state.phase === Phase.Ending || state.phase === Phase.Countdown;

/** What there is to say of a duck that is not in the pond. */
function duckStatus(state: SplashState, i: number): string {
  const d = state.ducks[i]!;
  if (!inRound(state) || d.alive !== 0) return '';
  return d.respawn > 0 ? `back in ${Math.ceil(d.respawn / TICK_HZ)}` : 'out';
}

/** This round's points in Party, where they decide it. */
function points(state: SplashState, i: number): string {
  if (state.mode !== Mode.Party || state.phase === Phase.MatchOver) return '';
  const p = state.ducks[i]!.points;
  return p > 0 ? `+${p}` : String(p);
}

/** A default name for every duck: the seat's own, 'You' for the local player, 'Bot n' otherwise ('Bot' when there is only one). */
export function duckNames(count: number, you: number, attract: boolean, seats: readonly { readonly kind: string; readonly name: string }[] | undefined): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const seat = seats?.[i];
    if (seat !== undefined && seat.kind !== 'bot' && seat.name.trim() !== '' && !attract) out.push(seat.name.trim());
    else if (i === you && !attract && (seat === undefined || seat.kind !== 'bot')) out.push('You');
    else out.push(count === 2 && !attract ? 'Bot' : `Bot ${i + 1}`);
  }
  return out;
}

/** The duck's number on its colour (reverse video for the local player without colour). */
function number(sc: Scene, x: number, y: number, i: number): number {
  const own = i === sc.you && !sc.attract;
  return say(sc, x, y, `${i + 1}`, sc.mono ? { attrs: own ? Attr.Bold | Attr.Inverse : Attr.Bold } : { fg: sc.pal.onDuck[i]!, bg: sc.pal.duck[i]!, attrs: Attr.Bold });
}

/** True while the keys of the pond are shown: the first round of a match, until it is a few seconds old. */
function showsKeys(sc: Scene): boolean {
  const { state } = sc;
  if (sc.attract || state.round !== 1 || state.ducks[sc.you]?.on !== 1) return false;
  return state.phase === Phase.Countdown || (state.phase === Phase.Play && state.tick < 8 * TICK_HZ);
}

/** The keys to begin with, for the scheme the duck is on. */
function startKeys(sc: Scene): readonly (readonly [string, string])[] {
  const arrows = g1(sc) ? '← ↑ ↓ →' : 'Arrows';
  const keys: (readonly [string, string])[] = [
    [arrows, 'swim'],
    ['Space', 'drop a seed, get away'],
  ];
  if (sc.state.ducks[sc.you]?.latch === 1) keys.push(['X', 'stop']);
  return keys;
}

/** What a key does, as much as the room takes: all of it, the part before the comma, or its last word. */
function brief(what: string, room: number): string {
  const first = what.split(',')[0]!;
  return what.length <= room ? what : first.length <= room ? first : first.split(' ').pop()!;
}

// ─── The panel ───────────────────────────────────────────────────────────────────────────────────

/** Where the parts of the panel go, in rows. */
interface PanelPlan {
  readonly big: boolean;
  /** Its margin left and right. */
  readonly pad: number;
  readonly clockY: number;
  readonly font: Face;
  readonly scale: number;
  readonly barY: number;
  readonly duckY: number;
  readonly duckH: number;
  readonly kitY: number;
  readonly kitH: number;
}

function planPanel(sc: Scene, panel: Rect): PanelPlan {
  const n = sc.state.ducksN;
  const pad = panel.width < 18 || (panel.width < 28 && panel.height >= 34) ? 1 : 2;
  const room = panel.width - 2 * pad;
  const big = sc.pix !== undefined && panel.width >= 22 && panel.height >= 34;
  const [font, scale] = ([[FONT_7, 2], [FONT_5, 2], [FONT_7, 1], [FONT_5, 1]] as const).find(([f, k]) => (big || k === 1) && (big || f === FONT_5) && fitScale('0:00', room, k, f) >= k) ?? [FONT_5, 1];
  // The clock: its label, its digits and the bar. Without pixels the digits share the label's row.
  const clockRows = sc.pix === undefined ? 0 : (font.height * scale + 1) >> 1;
  // (In a narrow panel the words of the power-ups stand in a row under the two counts.)
  const kitH = big ? 12 : sc.pix !== undefined ? (room - 11 < 6 ? 7 : 6) : 3;
  // Air between the parts, unless four ducks need it.
  const air = panel.height - clockRows - kitH - 6 >= 5 * n && panel.height >= 30 ? 1 : 0;
  const clockY = air;
  const barY = clockY + 1 + clockRows + air;
  const duckY = barY + 1 + (panel.height >= 22 ? 1 : 0);
  const free = panel.height - duckY - kitH - air;
  const duckH = Math.max(1, Math.min(big ? 7 : 2, Math.floor(free / n)));
  return { big, pad, clockY, font, scale, barY, duckY, duckH, kitY: big ? panel.height - kitH - air : Math.min(panel.height - kitH, duckY + duckH * n + (free > duckH * n ? 1 : 0)), kitH };
}

/** The panel's pictures. */
function paintPanel(sc: Scene, pix: Pix, panel: Rect): void {
  const { state, pal } = sc;
  const plan = planPanel(sc, panel);
  const x = panel.x + plan.pad;
  const w = panel.width - 2 * plan.pad;
  const clock = clockText(state);
  const urgent = pressing(state);
  if (clock !== '') {
    // The last ten seconds beat once a second.
    const beat = urgent && !sc.still && (state.tick % TICK_HZ) < 3 ? 1 : 0;
    pix.letters(clock, x + w / 2, (plan.clockY + 1) * 2 + 1 - beat, { font: plan.font, scale: plan.scale, color: urgent ? pal.cardDanger : pal.digit, align: 'center' });
    // Water running out of a trough.
    const left = state.sudden !== 0 ? 0 : clamp01(1 - state.tick / state.clock);
    const y = plan.barY * 2 + (plan.big ? 0 : 1);
    const thick = plan.big ? 3 : 1;
    pix.rect(x, y, w, thick, pal.track);
    pix.rect(x, y, Math.round(w * left), thick, urgent ? pal.cardDanger : pal.splash[4]!);
  }
  for (let i = 0; i < state.ducksN; i++) paintSeat(sc, pix, panel, plan, i);
  paintKit(sc, pix, panel, plan);
}

/** Colours of the duck in profile, by role. */
function plumage(pal: SplashPalette, i: number, away = false): readonly Color[] {
  if (away) return [0, pal.track, pal.track, pal.track, pal.track, pal.overlay, pal.track];
  return [0, pal.duck[i]!, pal.duckHi[i]!, pal.duckLo[i]!, pal.beak, pal.eye, pal.duckLo[i]!];
}

/** A duck of the panel: its portrait and a gold dot for every round it won. */
function paintSeat(sc: Scene, pix: Pix, panel: Rect, plan: PanelPlan, i: number): void {
  const { state, pal } = sc;
  if (!plan.big) return;
  const top = (panel.y + plan.duckY + i * plan.duckH) * 2 + ((plan.duckH * 2 - PORTRAIT.height) >> 1);
  const x = panel.x + plan.pad;
  const away = duckStatus(state, i) !== '';
  // At the start of a match the ducks swim in one after the other.
  const come = state.phase === Phase.Countdown && state.round === 1 && !sc.still ? easeOut((sc.t - 2 - 2 * i) / 5) : 1;
  if (come <= 0) return;
  // The winner of the round hops.
  const glad = (state.phase === Phase.RoundOver && state.roundWinner === i) || (state.phase === Phase.MatchOver && state.matchWinner === i);
  const hop = glad && !sc.still && sc.t < 36 ? Math.round(Math.abs(Math.sin((sc.t / 12) * Math.PI)) * 3 * (1 - sc.t / 36)) : 0;
  paint(pix, PORTRAIT, x + Math.round((1 - come) * 12), top - hop, 1, plumage(pal, i, away));
  if (plan.duckH < 4) return;
  const need = winsNeeded(state);
  const won = Math.min(need, state.ducks[i]!.wins);
  const right = panel.x + panel.width - plan.pad;
  const pitch = Math.max(3, Math.min(5, Math.floor((right - x - 12) / need)));
  const size = pitch >= 5 ? 4 : 3;
  // (Clear of the words over them, where those stand under the name.)
  const low = top + (sc.ctx.me !== undefined && besideName(sc, i, panel.width - 2 * plan.pad) <= OWN_WORDS ? 7 : 6);
  for (let k = 0; k < need; k++) {
    // The newest win drops into its place.
    const fresh = glad && k === won - 1 && !sc.still ? Math.round((1 - easeOutBack(sc.t / 6)) * -5) : 0;
    const y = low + (k < won ? fresh : 0);
    const px = x + 13 + k * pitch;
    const color = k < won ? pal.gold : pal.track;
    pix.rect(px + 1, y, size - 2, size, color);
    pix.rect(px, y + 1, size, size - 2, color);
    if (k < won && size === 4) pix.rect(px + 1, y + 1, 1, 1, pal.pad);
  }
  // Its shield, as the ring it wears in the pond.
  if (state.ducks[i]!.shield === 1 && !away && inRound(state) && x + 14 + need * pitch <= right - 5) stamp(pix, itemSprite(Item.Shield, 1), right - 5, top + 5, 1, [0, pal.ring]);
}

/** What the player's duck carries: its seeds (the ones in the pond hollow), the reach of its splash, its power-ups. */
function paintKit(sc: Scene, pix: Pix, panel: Rect, plan: PanelPlan): void {
  const { state, pal } = sc;
  const d = state.ducks[sc.you];
  if (sc.attract || d === undefined || d.on === 0 || !inRound(state)) return;
  const x = panel.x + plan.pad;
  const w = panel.width - 2 * plan.pad;
  const left = Math.max(0, d.cap - liveSeeds(state, sc.you));
  // What was just picked up jumps.
  const got = (item: number): number => {
    if (sc.still) return 0;
    const fx = state.fx.find((f) => f.kind === FX_PICKUP && f.a === item && Math.abs(f.x - d.x) + Math.abs(f.y - d.y) <= 3);
    return fx === undefined ? 0 : Math.round(Math.sin(clamp01((FX_TICKS - fx.t) / 6) * Math.PI) * 2);
  };
  const y = (panel.y + plan.kitY) * 2;
  const seed = SEEDS[1]!;
  const shell = (on: boolean): readonly Color[] => (on ? [0, pal.seed, pal.seedHi, pal.sprout] : [0, pal.track, pal.track, pal.track]);
  if (!plan.big) {
    if (showsKeys(sc)) return;
    stamp(pix, seed, x, y - got(Item.Seeds), 1, shell(left > 0));
    pix.letters(String(left), x + 7, y, { font: FONT_5, color: left > 0 ? pal.digit : pal.track });
    stamp(pix, itemSprite(Item.Range, 1), x, y + 6 - got(Item.Range), 1, [0, pal.splash[4]!]);
    pix.letters(String(d.range), x + 7, y + 6, { font: FONT_5, color: pal.digit });
    return;
  }
  pix.rect(x, y, w, 1, pal.track);
  const pitch = Math.min(7, Math.floor(w / d.cap));
  for (let k = 0; k < d.cap; k++) stamp(pix, seed, x + k * pitch, y + 3 - (k === d.cap - 1 ? got(Item.Seeds) : 0), 1, shell(k < left));
  // The splash as long as it reaches: a plus, then a block for every cell.
  stamp(pix, itemSprite(Item.Range, 1), x, y + 10 - got(Item.Range), 1, [0, pal.splash[4]!]);
  for (let k = 0; k < d.range; k++) pix.rect(x + 7 + k * 3, y + 11, 2, 3, pal.splash[k >= d.range - 1 ? 2 : 4]!);
  if (showsKeys(sc)) return;
  extras(state, sc.you).forEach((item, k) => {
    const px = x + k * 12;
    const py = y + 17 - got(item);
    pix.rect(px, py, 7, 7, pal.pad);
    stamp(pix, itemSprite(item, 1), px + 1, py + 1, 1, [0, pal.items[item]!]);
  });
}

/** The power-ups a duck has or has not. */
function extras(state: SplashState, i: number): number[] {
  const d = state.ducks[i]!;
  return [d.kick === 1 ? Item.Kick : 0, d.flippers === 1 ? Item.Flippers : 0, d.shield === 1 ? Item.Shield : 0].filter((item) => item !== 0);
}

/** The panel's words. */
function writePanel(sc: Scene, panel: Rect): void {
  const { state, pal } = sc;
  const plan = planPanel(sc, panel);
  const x = panel.x + plan.pad;
  const w = panel.width - 2 * plan.pad;
  const clock = clockText(state);
  if (clock !== '') {
    const label = clockLabel(state);
    const urgent = pressing(state) && state.sudden !== 0;
    if (sc.pix !== undefined) say(sc, x + ((w - label.length) >> 1), plan.clockY, label, ink(sc, urgent ? pal.cardDanger : pal.cardMuted), w);
    else {
      say(sc, x, plan.clockY, label, ink(sc, pal.cardMuted), w);
      say(sc, x + w - clock.length, plan.clockY, clock, ink(sc, pressing(state) ? pal.cardDanger : pal.cardText, Attr.Bold));
      const full = state.sudden !== 0 ? 0 : Math.round(w * clamp01(1 - state.tick / state.clock));
      say(sc, x, plan.barY, (g1(sc) ? '▬' : '=').repeat(full), ink(sc, pal.cardText));
      say(sc, x + full, plan.barY, (g1(sc) ? '─' : '-').repeat(w - full), ink(sc, pal.cardMuted));
    }
  }
  for (let i = 0; i < state.ducksN; i++) writeSeat(sc, panel, plan, i);
  writeKit(sc, panel, plan);
}

function writeSeat(sc: Scene, panel: Rect, plan: PanelPlan, i: number): void {
  const { state, pal } = sc;
  const status = duckStatus(state, i);
  const own = i === sc.you && !sc.attract;
  const score = points(state, i);
  const x = panel.x + plan.pad;
  const w = panel.width - 2 * plan.pad;
  const name = ink(sc, status !== '' ? pal.cardMuted : pal.cardText, own ? Attr.Bold : 0);
  if (plan.big) {
    const y = panel.y + plan.duckY + i * plan.duckH + Math.max(0, (plan.duckH - 5) >> 1);
    const at = x + 13;
    const room = x + w - at;
    say(sc, at, y + 1, sc.names[i]!, name, room - score.length - 1);
    say(sc, x + w - score.length, y + 1, score, ink(sc, pal.cardTitle, Attr.Bold));
    // Beside the name, clear of the dots under it.
    const free = at + sc.names[i]!.length + 1;
    const beside = besideName(sc, i, w);
    if (beside > OWN_WORDS) writeWords(sc, i, { x: free, y: y + 1, width: beside, height: plan.duckH >= 4 ? 2 : 1 }, 'left');
    else if (plan.duckH >= 4) writeWords(sc, i, { x: at, y: y + 2, width: room, height: 1 }, 'up');
    if (plan.duckH < 4) return;
    if (room >= winsNeeded(state) * 5 + status.length + 1) say(sc, x + w - status.length, y + 3, status, ink(sc, pal.cardMuted));
    else if (status !== '') say(sc, at, y + 1, status.padEnd(room, ' '), ink(sc, pal.cardMuted), room);
    return;
  }
  const y = panel.y + plan.duckY + i * plan.duckH;
  const marks = pips(sc, i);
  number(sc, x, y, i);
  const tail = score === '' ? marks : `${score} ${marks}`;
  const room = w - 3 - tail.length;
  const words = [status, status.replace('in ', '')].find((t) => t !== '' && t.length <= room) ?? sc.names[i]!;
  say(sc, x + 2, y, words, name, room);
  say(sc, x + w - tail.length, y, tail, ink(sc, pal.cardTitle));
  if (plan.duckH >= 2) writeWords(sc, i, { x: x + 2, y: y + 1, width: panel.x + panel.width - x - 2, height: 1 }, 'up');
}

/** Columns between a name and the score of its duck in the large panel, `w` columns wide without its edges. */
const besideName = (sc: Scene, i: number, w: number): number => w - 14 - sc.names[i]!.length - points(sc.state, i).length;

/** What duck `i` says, or the key of the quick chat at the player's own. Nothing for the others. */
function writeWords(sc: Scene, i: number, place: Rect, toward: 'left' | 'up'): void {
  if (sc.ctx.talk?.seat === i) drawTalkLabel(sc.view, place, sc.ctx, { toward });
  if (sc.ctx.me?.seat === i) drawOwnTalkLabel(sc.view, place, sc.ctx, { toward });
}

/**
 * Where there is no panel: the opponent over the pond, the player under it, with the name before the
 * words. On the meadow where it has a row to spare (`spare`), else after what the HUD's row says (`end`).
 */
function writeRow(sc: Scene, who: 'talk' | 'me', end: number, y: number, spare: number): void {
  const { view, ctx, names, lay } = sc;
  const free = spare >= 0 && spare < view.height;
  const place = free ? { x: 0, y: spare, width: view.width, height: 1 } : { x: end + 2, y, width: view.width - end - 2, height: 1 };
  const centre = free ? lay.pond.x + (lay.pond.width >> 1) : view.width;
  if (who === 'talk' && ctx.talk !== undefined) drawTalkLabel(view, place, { theme: ctx.theme, talk: { ...ctx.talk, name: names[ctx.talk.seat] ?? ctx.talk.name } }, { centre });
  else if (who === 'me') drawOwnTalkLabel(view, place, ctx, { centre });
}

/** Under the result over the pond: the player at the left end of the last row, the opponent at the right. */
function writeUnderResult(sc: Scene, box: CardBox): void {
  const { view, ctx, names } = sc;
  const { width: w, height } = view;
  if (w < 2 * OWN_LINE || box.y + box.h >= height) return;
  drawOwnTalkLabel(view, { x: 0, y: height - 1, width: OWN_LINE, height: 1 }, ctx, { centre: 0 });
  if (ctx.talk !== undefined) drawTalkLabel(view, { x: OWN_LINE + 1, y: height - 1, width: w - OWN_LINE - 1, height: 1 }, { theme: ctx.theme, talk: { ...ctx.talk, name: names[ctx.talk.seat] ?? ctx.talk.name } }, { centre: w });
}

const POWER_NAMES: readonly string[] = Object.freeze(['', 'splash', 'seeds', 'fast', 'kick', 'shield']);

function writeKit(sc: Scene, panel: Rect, plan: PanelPlan): void {
  const { state, pal } = sc;
  const d = state.ducks[sc.you];
  if (sc.attract || d === undefined || d.on === 0 || !inRound(state)) return;
  const x = panel.x + plan.pad;
  const w = panel.width - 2 * plan.pad;
  const y = panel.y + plan.kitY;
  if (showsKeys(sc)) {
    const at = plan.big ? y + 8 : y;
    startKeys(sc).forEach(([name, what], k) => {
      const tight = w < 20;
      const row = at + k * (plan.big && startKeys(sc).length < 3 ? 2 : 1);
      if (row >= panel.y + panel.height) return;
      const used = key(sc, x, row, tight ? name.replaceAll(' ', '') : name) + 1;
      say(sc, x + used, row, brief(what, tight ? 0 : w - used), ink(sc, pal.cardText), w - used);
    });
    if (!plan.big) return;
  }
  if (sc.pix === undefined) {
    const left = Math.max(0, d.cap - liveSeeds(state, sc.you));
    say(sc, x, y, 'Seeds', ink(sc, pal.cardMuted));
    say(sc, x + 7, y, (g1(sc) ? '●' : 'o').repeat(left) + (g1(sc) ? '○' : '.').repeat(d.cap - left), ink(sc, pal.cardText, Attr.Bold));
    say(sc, x, y + 1, 'Splash', ink(sc, pal.cardMuted));
    say(sc, x + 7, y + 1, '+'.repeat(d.range), ink(sc, pal.cardText, Attr.Bold), w - 7);
    writeExtras(sc, x, y + 2, w);
    return;
  }
  if (plan.big) {
    // Kick is a key of its own, as long as the duck has it.
    if (!showsKeys(sc) && d.kick === 1) key(sc, x + 8, y + 10, 'E');
    return;
  }
  // A word for each power-up: beside the two counts, or under them where that is too narrow.
  if (w - 11 < 6) {
    let at = x;
    let row = y + 6;
    for (const item of extras(state, sc.you)) {
      const need = POWER_NAMES[item]!.length + (item === Item.Kick ? 4 : 0);
      if (at > x && at + need > x + w) {
        at = x;
        row++;
      }
      if (row >= panel.y + panel.height) return;
      if (item === Item.Kick) at += key(sc, at, row, 'E') + 1;
      at += say(sc, at, row, POWER_NAMES[item]!, ink(sc, pal.cardGood)) + 1;
    }
    return;
  }
  extras(state, sc.you).forEach((item, k) => {
    const at = x + 11;
    const used = item === Item.Kick ? key(sc, at, y + k * 2, 'E') + 1 : 0;
    say(sc, at + used, y + k * 2, POWER_NAMES[item]!, ink(sc, pal.cardGood), x + w - at - used);
  });
}

/** The power-ups in one row of words, the kick with its key. */
function writeExtras(sc: Scene, x: number, y: number, w: number): void {
  let at = x;
  for (const item of extras(sc.state, sc.you)) {
    const need = POWER_NAMES[item]!.length + (item === Item.Kick ? 4 : 0);
    if (at + need > x + w) return;
    if (item === Item.Kick) at += key(sc, at, y, 'E') + 1;
    at += say(sc, at, y, POWER_NAMES[item]!, ink(sc, sc.pal.cardGood)) + 1;
  }
}

// ─── The rows ────────────────────────────────────────────────────────────────────────────────────

/** Views without room for a panel: the clock and the scores above the pond, what the duck carries below. */
function writeRows(sc: Scene): void {
  const { lay, state, pal, view } = sc;
  const inset = lay.inFrame ? 2 : 0;
  const x = lay.pond.x + inset;
  const w = lay.pond.width - 2 * inset;
  const plain = sc.mono ? {} : { fg: pal.cardText, bg: pal.overlay };
  if (lay.top >= 0) {
    if (!lay.inFrame) view.fill({ x: 0, y: lay.top, width: view.width, height: 1 }, plain, ' ');
    const clock = clockText(state);
    const n = state.ducksN;
    // Names where they fit, then marks, then numbers.
    const scores = [...Array(n).keys()].map((i) => [points(state, i), pips(sc, i)].filter((t) => t !== '').join(' '));
    const brief = [...Array(n).keys()].map((i) => `:${state.mode === Mode.Party ? state.ducks[i]!.points : state.ducks[i]!.wins}`);
    const wide = (parts: readonly string[], names: boolean, gap: number): number => clock.length + parts.reduce((sum, p, i) => sum + gap + 1 + p.length + (names ? sc.names[i]!.length + 1 : 0), 0);
    const pad = lay.inFrame ? 2 : 0;
    const look = wide(scores.map((t) => ` ${t}`), true, 3) + pad <= w ? 0 : wide(scores.map((t) => ` ${t}`), false, 2) + pad <= w ? 1 : 2;
    let at = x + say(sc, x, lay.top, `${lay.inFrame ? ' ' : ''}${clock}`, ink(sc, pressing(state) ? pal.cardDanger : pal.cardText, Attr.Bold));
    for (let i = 0; i < n; i++) {
      at += say(sc, at, lay.top, ' '.repeat([3, 2, 1][look]!), plain);
      at += number(sc, at, lay.top, i);
      if (look === 0) at += say(sc, at, lay.top, ` ${sc.names[i]}`, ink(sc, duckStatus(state, i) !== '' ? pal.cardMuted : pal.cardText, i === sc.you ? Attr.Bold : 0));
      at += say(sc, at, lay.top, look === 2 ? brief[i]! : ` ${scores[i]}`, ink(sc, look === 2 ? pal.cardText : pal.cardTitle));
    }
    if (lay.inFrame) say(sc, at, lay.top, ' ', plain);
    else writeRow(sc, 'talk', at, lay.top, lay.top - 1);
  }
  if (lay.bottom < 0) return;
  if (!lay.inFrame) view.fill({ x: 0, y: lay.bottom, width: view.width, height: 1 }, plain, ' ');
  const d = state.ducks[sc.you];
  if (d === undefined || d.on === 0) return;
  if (!inRound(state)) {
    if (!lay.inFrame) writeRow(sc, 'me', x, lay.bottom, lay.bottom + 1);
    return;
  }
  let at = x + (lay.inFrame ? say(sc, x, lay.bottom, ' ', plain) : 0);
  const end = x + w;
  if (showsKeys(sc)) {
    const short = w < 40;
    const keys = startKeys(sc).map(([name, what]) => (short ? ([name.replaceAll(' ', ''), brief(what, 0)] as const) : ([name, brief(what, w < 64 ? 11 : 99)] as const)));
    // At the narrowest the chips lose their own air.
    const air = keys.reduce((sum, [name, what]) => sum + name.length + what.length + 4, -1) <= end - at ? ' ' : '';
    keys.forEach(([name, what], k) => {
      const chip = `${air}${name}${air}`;
      if (at + chip.length + what.length + 1 + (k > 0 ? 1 : 0) > end) return;
      if (k > 0) at += say(sc, at, lay.bottom, short ? ' ' : '   ', plain);
      at += say(sc, at, lay.bottom, chip, sc.mono ? { attrs: Attr.Inverse } : { fg: pal.onChip, bg: pal.chip });
      at += say(sc, at, lay.bottom, ` ${what}`, plain);
    });
    if (lay.inFrame) say(sc, at, lay.bottom, ' ', plain, end - at);
    else writeRow(sc, 'me', at, lay.bottom, lay.bottom + 1);
    return;
  }
  const left = Math.max(0, d.cap - liveSeeds(state, sc.you));
  const words = w >= 40;
  if (words) at += say(sc, at, lay.bottom, 'Seeds ', ink(sc, pal.cardMuted));
  at += say(sc, at, lay.bottom, (g1(sc) ? '●' : 'o').repeat(left) + (g1(sc) ? '○' : '.').repeat(d.cap - left), ink(sc, pal.cardText, Attr.Bold));
  at += say(sc, at, lay.bottom, words ? '  Splash ' : ' ', ink(sc, pal.cardMuted));
  at += say(sc, at, lay.bottom, `+${d.range}`, ink(sc, pal.cardText, Attr.Bold));
  for (const item of extras(state, sc.you)) {
    const name = POWER_NAMES[item]!;
    const need = name.length + 1 + (item === Item.Kick ? 4 : 0);
    if (at + need > end) break;
    at += say(sc, at, lay.bottom, ' ', plain);
    if (item === Item.Kick) at += key(sc, at, lay.bottom, 'E') + say(sc, at + 3, lay.bottom, ' ', plain);
    at += say(sc, at, lay.bottom, name, ink(sc, pal.cardGood));
  }
  if (lay.inFrame) say(sc, at, lay.bottom, ' ', plain, end - at);
  else writeRow(sc, 'me', at, lay.bottom, lay.bottom + 1);
}

// ─── Which of them is up ─────────────────────────────────────────────────────────────────────────

export type CardKind = 'none' | 'setup' | 'pause' | 'items' | 'round' | 'match';

/** The card over (or beside) the pond. */
export function cardKind(state: SplashState): CardKind {
  if (state.help !== 0) return 'items';
  if (state.paused !== 0) return 'pause';
  if (state.phase === Phase.Setup) return 'setup';
  if (state.phase === Phase.MatchOver) return 'match';
  return state.phase === Phase.RoundOver ? 'round' : 'none';
}

/** Paints the pictures of the HUD and of the card that is up. */
export function paintHud(sc: Scene, pix: Pix, card: CardKind): void {
  const { lay, pal, view } = sc;
  const panel = lay.panel;
  const box = cardBox(view.width, view.height);
  const taken = panel !== undefined && box.beside && card !== 'none' && card !== 'round';
  // A card over the pond has the view to itself.
  if (panel !== undefined && (taken || card === 'none' || card === 'round')) {
    pix.rect(panel.x, panel.y * 2, view.width - panel.x, panel.height * 2, pal.overlay);
    if (card === 'none' || card === 'round') paintPanel(sc, pix, panel);
  }
  if (card === 'round') paintBanner(sc, pix, roundText(sc), sc.state.roundWinner);
  else if (card !== 'none') paintCard(sc, pix, card, box, taken);
}

/** Writes the words of the HUD and of the card that is up. */
export function writeHud(sc: Scene, card: CardKind): void {
  const { lay, view } = sc;
  const box = cardBox(view.width, view.height);
  const over = card !== 'none' && card !== 'round';
  if (lay.panel !== undefined) {
    if (sc.pix === undefined && (box.beside || !over)) view.fill({ ...lay.panel, width: view.width - lay.panel.x }, sc.mono ? {} : { bg: sc.pal.overlay }, ' ');
    if (!over) writePanel(sc, lay.panel);
  } else if (!over) writeRows(sc);
  if (card === 'round') writeBanner(sc, roundText(sc), tieText(sc.state));
  else if (over) writeCard(sc, card, box);
}

// ─── The end of a round ──────────────────────────────────────────────────────────────────────────

function winnerText(sc: Scene, winner: number): string {
  if (winner < 0) return 'A DRAW';
  return winner === sc.you && !sc.attract ? 'YOU WIN!' : `${sc.names[winner]!.toUpperCase()} WINS`;
}
const roundText = (sc: Scene): string => winnerText(sc, sc.state.roundWinner);

/** What gave the winner a round in which the tide took the last ducks together. */
function tieText(state: SplashState): string {
  if (state.roundWinner < 0) return 'Once more!';
  const how = tieBreak(state);
  return how === TIE_NONE ? '' : how === TIE_ON_SOAKS ? 'More soaks at the tide' : 'More reeds at the tide';
}

/** The band across the middle of the pond, in rows. */
function bannerRect(sc: Scene): Rect {
  const { pond } = sc.lay;
  const height = Math.min(pond.height, sc.lay.s >= 6 ? 12 : 7);
  return { x: pond.x, y: pond.y + ((pond.height - height) >> 1), width: pond.width, height };
}

/** A dark band opens across the pond; the winner's name lands on it, its duck in front. */
function paintBanner(sc: Scene, pix: Pix, text: string, winner: number): void {
  const { pal, still, t } = sc;
  const r = bannerRect(sc);
  const open = still || sc.attract ? 1 : easeOut((t + 0.5) / 3);
  const half = r.height * open;
  pix.rect(r.x, (r.y + (r.height - half) / 2) * 2, r.width, half * 2, pal.night);
  if (open < 0.85) return;
  const big = sc.lay.s >= 6;
  const m = big ? 2 : 1;
  // The duck stands beside its name where there is room for both.
  const beside = (PORTRAIT.width + 3) * m;
  const duck = winner >= 0 && fitScale(text, r.width - beside - 1, 1, FONT_5) > 0 ? beside : 0;
  const room = r.width - duck - 1;
  const font = fitScale(text, room, 1, FONT_7) > 0 ? FONT_7 : FONT_5;
  const scale = Math.max(1, fitScale(text, room, m, font));
  const mid = r.y * 2 + r.height - (sc.state.phase === Phase.RoundOver && tieText(sc.state) !== '' ? 2 : 0);
  const cx = r.x + r.width / 2;
  pix.letters(text, cx + duck / 2, mid - ((font.height * scale) >> 1), {
    font,
    scale,
    color: pal.gold,
    low: pal.goldLow,
    shadow: pal.shade,
    align: 'center',
    dy: (i) => (still || sc.attract ? 0 : Math.round((1 - easeOutBack((t - 1.5 - i * 0.4) / 5)) * -5)),
  });
  if (duck === 0) return;
  let width = 0;
  for (const ch of text) width += ((font.glyphs.get(ch)?.[0]?.length ?? font.gap) + 1) * scale;
  const hop = still || sc.attract || t > 36 ? 0 : Math.abs(Math.sin((t / 12) * Math.PI)) * 4 * (1 - t / 36);
  const at = Math.round(cx - width / 2 - duck / 2);
  // A round of pond behind it: in some themes ducks are as dark as the band.
  pix.ellipse(at + (PORTRAIT.width * m) / 2, mid, (PORTRAIT.width * m) / 2 + m, Math.min(r.height - 1, (PORTRAIT.height * m) / 2 + m), pal.waterA);
  paint(pix, PORTRAIT, at, Math.round(mid - (PORTRAIT.height * m) / 2 - hop), m, plumage(pal, winner));
}

function writeBanner(sc: Scene, text: string, note: string): void {
  const r = bannerRect(sc);
  if (sc.pix !== undefined) {
    if (note === '' || note.length + 2 > r.width || (!sc.still && !sc.attract && sc.t < 3)) return;
    say(sc, r.x + ((r.width - note.length) >> 1), r.y + r.height - 1, note, { fg: sc.pal.pad, bg: sc.pal.night });
    return;
  }
  const w = Math.min(sc.view.width, Math.max(text.length, note.length) + 6);
  const h = note === '' ? 3 : 4;
  const rect = { x: Math.max(0, r.x + ((r.width - w) >> 1)), y: r.y + ((r.height - h) >> 1), width: w, height: h };
  frame(sc, rect, '');
  say(sc, rect.x + ((w - text.length) >> 1), rect.y + 1, text, ink(sc, sc.pal.cardTitle, Attr.Bold));
  if (note !== '') say(sc, rect.x + ((w - note.length) >> 1), rect.y + 2, note, ink(sc, sc.pal.cardText));
}

/** Previews: who won, across the pond. */
export function paintPreviewEnd(sc: Scene, pix: Pix): void {
  const winner = previewWinner(sc.state);
  if (winner !== undefined) paintBanner(sc, pix, winnerText(sc, winner), winner);
}
export function writePreviewEnd(sc: Scene): void {
  const winner = previewWinner(sc.state);
  if (winner !== undefined && sc.pix === undefined) writeBanner(sc, winnerText(sc, winner), '');
}
const previewWinner = (state: SplashState): number | undefined => (state.phase === Phase.RoundOver ? state.roundWinner : state.phase === Phase.MatchOver ? state.matchWinner : undefined);

// ─── Cards ───────────────────────────────────────────────────────────────────────────────────────

function cardTitle(sc: Scene, card: CardKind): string {
  if (card === 'pause') return 'PAUSED';
  if (card === 'items') return 'ITEMS';
  if (card === 'match') return winnerText(sc, sc.state.matchWinner);
  return 'SPLASH ARENA';
}

/** Beside the pond the end of a match keeps the ducks where the panel had them, down to the buttons. */
function scorePlan(sc: Scene, box: CardBox): PanelPlan {
  const plan = planPanel(sc, sc.lay.panel!);
  return { ...plan, duckY: 1, duckH: Math.min(7, Math.floor((box.noteY - 2) / sc.state.ducksN)) };
}

/** The part of a card over the pond that is used, in rows (a pause has three rows and no buttons). */
function cardRect(sc: Scene, card: CardKind, box: CardBox): Rect {
  if (card === 'items') {
    const h = Math.min(sc.view.height - box.titleRows, itemPitch(sc, box) * ITEM_KINDS + 4);
    return { x: box.x, y: Math.max(box.titleRows, (sc.view.height - h) >> 1), width: box.w, height: h };
  }
  return { x: box.x, y: box.y, width: box.w, height: card === 'pause' ? box.lineY + 2 * box.step + 2 - box.y : box.h };
}

/** Rows from one power-up to the next on the items card. */
function itemPitch(sc: Scene, box: CardBox): number {
  const { height } = sc.view;
  if (box.beside) return height >= 38 ? 5 : 3;
  return sc.pix === undefined || height < 16 ? 1 : height >= 20 ? 3 : 2;
}

/** The row of the first power-up. */
function itemsTop(sc: Scene, box: CardBox): number {
  return box.beside ? Math.max(5, (sc.view.height - itemPitch(sc, box) * ITEM_KINDS - 9) >> 1) + 5 : cardRect(sc, 'items', box).y + 1;
}

function paintCard(sc: Scene, pix: Pix, card: CardKind, box: CardBox, taken: boolean): void {
  const { pal } = sc;
  const title = cardTitle(sc, card);
  const cx = box.x + box.w / 2;
  if (taken && card === 'match') {
    // The pond says who won; the panel keeps the score.
    paintBanner(sc, pix, title, sc.state.matchWinner);
    for (let i = 0; i < sc.state.ducksN; i++) paintSeat(sc, pix, sc.lay.panel!, scorePlan(sc, box), i);
  } else if (taken) {
    // Two words stand one under the other over the rows.
    const words = title.split(' ');
    const lines = words.length === 2 && fitScale(title, box.w - 4, 1, FONT_7) === 0 ? words : [title];
    const y = card === 'items' ? itemsTop(sc, box) * 2 - 11 : box.titleY * 2 + (box.titleRows * 2 - lines.length * 9) / 2 - 2;
    lines.forEach((line, k) => pix.letters(line, cx, y + k * 9, { font: fitScale(line, box.w - 2, 1, FONT_7) > 0 ? FONT_7 : FONT_5, color: pal.gold, low: pal.goldLow, shadow: pal.shade, align: 'center' }));
  } else {
    const r = cardRect(sc, card, box);
    // In 16 colours the pond cannot step back, so the letters stand on a band.
    if (sc.view.caps.colorDepth === '16') pix.rect(0, r.y * 2 - 11, pix.width, r.height * 2 + 13, pal.night);
    // Over a pond in play the letters need a ground of their own.
    else if (card === 'pause' || card === 'items') pix.rect(r.x, r.y * 2 - 11, r.width, 11, pal.night);
    if (box.titleRows >= 5) {
      const font = fitScale(title, sc.view.width - 4, 1, FONT_7) > 0 ? FONT_7 : FONT_5;
      pix.letters(title, sc.view.width / 2, r.y * 2 - font.height - 2, { font, color: pal.gold, low: pal.goldLow, shadow: pal.shade, align: 'center' });
    }
    pix.rect(r.x, r.y * 2, r.width, r.height * 2, pal.overlay);
  }
  if (card === 'items') paintItems(sc, pix, box);
}

function paintItems(sc: Scene, pix: Pix, box: CardBox): void {
  const { pal } = sc;
  const pitch = itemPitch(sc, box);
  const top = itemsTop(sc, box);
  if (pitch < 2) return;
  for (let item = 1; item <= ITEM_KINDS; item++) {
    const y = (top + (item - 1) * pitch) * 2;
    if (pitch >= 5) {
      pix.rect(box.lineX, y, 9, 9, pal.pad);
      stamp(pix, itemSprite(item, 2), box.lineX + 1, y + 1, 1, [0, pal.items[item]!]);
    } else {
      const art = pitch >= 3 ? 1 : 0;
      const size = art === 1 ? 5 : 3;
      pix.rect(box.lineX, y, size + 2, size, pal.pad);
      stamp(pix, itemSprite(item, art), box.lineX + 1, y, 1, [0, pal.items[item]!]);
    }
  }
}

function frame(sc: Scene, rect: Rect, title: string): void {
  const { pal, view, mono } = sc;
  view.box(rect, {
    border: borderFor('rounded', view.caps.glyphTier),
    style: mono ? {} : { fg: pal.border, bg: pal.overlay },
    fill: mono ? {} : { bg: pal.overlay },
    ...(title !== '' && title.length + 4 <= rect.width ? { title: ` ${title} `, titleAlign: 'center' as const, titleStyle: ink(sc, pal.cardTitle, Attr.Bold) } : {}),
  });
}

/** A button: the main one is gold; the one in focus has the key that presses it. */
function button(sc: Scene, r: Rect, name: string, main: boolean, focus: boolean, own = ''): void {
  const { pal, view, mono } = sc;
  const base: Style = mono ? { attrs: focus ? Attr.Bold | Attr.Inverse : Attr.Bold } : main ? { fg: pal.onGo, bg: pal.go, attrs: Attr.Bold } : focus ? { fg: pal.selFg, bg: pal.selBg, attrs: Attr.Bold } : ink(sc, pal.cardText);
  view.fill(r, base, ' ');
  const chip = focus ? (r.width >= name.length + 8 ? 'Enter' : '') : own;
  const width = (chip === '' ? 0 : chip.length + 3) + name.length;
  let x = r.x + Math.max(0, (r.width - width) >> 1);
  const y = r.y + (r.height >> 1);
  if (chip !== '') x += key(sc, x, y, chip) + 1;
  say(sc, x, y, name, base, r.x + r.width - x);
}

function writeCard(sc: Scene, card: CardKind, box: CardBox): void {
  const { pal, state } = sc;
  const title = cardTitle(sc, card);
  if (sc.pix === undefined) {
    const r = cardRect(sc, card, box);
    if (box.beside) say(sc, box.x + ((box.w - title.length) >> 1), card === 'items' ? itemsTop(sc, box) - 3 : box.titleY + (card === 'match' ? -box.titleY + 1 : 2), title, ink(sc, pal.cardTitle, Attr.Bold));
    else frame(sc, r, title);
  } else if (!box.beside && box.titleRows < 5) {
    const r = cardRect(sc, card, box);
    say(sc, (sc.view.width - title.length - 2) >> 1, Math.max(0, r.y - (box.titleRows > 0 ? 1 : 0)), ` ${title} `, ink(sc, pal.cardTitle, Attr.Bold));
  }
  if (card === 'items') writeItems(sc, box);
  else if (card === 'pause') writePause(sc, box);
  else if (card === 'setup') writeSetup(sc, box);
  else {
    writeScores(sc, box);
    button(sc, box.main, 'AGAIN', true, state.menuRow === 0);
    button(sc, box.side, 'Setup', false, state.menuRow === 1);
  }
}

/** The line between the rows and the buttons. */
function note(sc: Scene, box: CardBox, text: string, fg: Color): void {
  if (text.length <= box.lineW) say(sc, box.lineX + ((box.lineW - text.length) >> 1), box.noteY, text, ink(sc, fg));
}

function writeSetup(sc: Scene, box: CardBox): void {
  const { state, pal } = sc;
  const at = box.lineX + box.lineW - STEPPER_W;
  for (let row = 0; row < CARD_ROWS; row++) {
    const focus = state.menuRow === row;
    const y = box.lineY + row * box.step;
    say(sc, box.lineX, y, setupLabel(row), ink(sc, focus ? pal.cardTitle : pal.cardMuted, focus ? Attr.Bold : 0));
    const value = setupValue(state, row);
    const style: Style = sc.mono ? { attrs: focus ? Attr.Bold | Attr.Inverse : 0 } : focus ? { fg: pal.selFg, bg: pal.selBg, attrs: Attr.Bold } : ink(sc, pal.cardText);
    const room = STEPPER_W - 2;
    const pad = (room - value.length) >> 1;
    say(sc, at + 1, y, `${' '.repeat(Math.max(0, pad))}${value}`.padEnd(room, ' '), style, room);
    if (focus) {
      key1(sc, at, y, arrow(sc, 'left'));
      key1(sc, at + STEPPER_W - 1, y, arrow(sc, 'right'));
    } else {
      say(sc, at, y, g1(sc) ? '‹' : '<', ink(sc, pal.cardMuted));
      say(sc, at + STEPPER_W - 1, y, g1(sc) ? '›' : '>', ink(sc, pal.cardMuted));
    }
  }
  note(sc, box, modeBlurb(state.mode), pal.cardMuted);
  button(sc, box.main, 'START', true, state.menuRow === ROW_START);
  button(sc, box.side, 'Items', false, state.menuRow === ROW_HOWTO, '?');
}

function writePause(sc: Scene, box: CardBox): void {
  const { state, pal } = sc;
  const rows: readonly (readonly [number, string, string])[] = [
    [PAUSE_ROW_RESUME, 'P', 'Go on'],
    [PAUSE_ROW_HOWTO, '?', 'Items'],
    [PAUSE_ROW_SCHEME, 'T', state.ducks[sc.you]?.latch === 1 ? 'Tap to swim, X stops' : 'Hold to swim'],
  ];
  for (const [row, name, text] of rows) {
    const y = box.lineY + row * box.step;
    const focus = state.menuRow === row;
    const style: Style = sc.mono ? { attrs: focus ? Attr.Bold | Attr.Inverse : 0 } : focus ? { fg: pal.selFg, bg: pal.selBg, attrs: Attr.Bold } : ink(sc, pal.cardText);
    const used = key(sc, box.lineX, y, name);
    say(sc, box.lineX + used, y, ` ${text}`.padEnd(box.lineW - used, ' '), style, box.lineW - used);
  }
}

function writeScores(sc: Scene, box: CardBox): void {
  const { state, pal } = sc;
  const drawn = sc.pix !== undefined && box.beside;
  for (let i = 0; i < state.ducksN; i++) {
    if (drawn) {
      writeSeat(sc, sc.lay.panel!, scorePlan(sc, box), i);
      continue;
    }
    const y = box.lineY + i * box.step;
    const won = i === state.matchWinner;
    const x = box.lineX + number(sc, box.lineX, y, i) + 1;
    const marks = pips(sc, i);
    say(sc, x, y, sc.names[i]!, ink(sc, won ? pal.cardTitle : pal.cardText, won || (i === sc.you && !sc.attract) ? Attr.Bold : 0), box.lineX + box.lineW - x - marks.length - 1);
    say(sc, box.lineX + box.lineW - marks.length, y, marks, ink(sc, pal.cardTitle));
  }
  const tie = tieBreak(state) === TIE_NONE ? '' : tieText(state);
  note(sc, box, tie !== '' ? tie : state.chainBest >= 3 ? `Longest chain: ${state.chainBest}` : '', pal.cardMuted);
  if (!drawn) writeUnderResult(sc, box);
}

function writeItems(sc: Scene, box: CardBox): void {
  const { pal, view } = sc;
  const pitch = itemPitch(sc, box);
  const r = cardRect(sc, 'items', box);
  const top = itemsTop(sc, box);
  const drawn = sc.pix !== undefined && pitch >= 2;
  for (let item = 1; item <= ITEM_KINDS; item++) {
    const y = top + (item - 1) * pitch + (drawn ? pitch >> 1 >> (pitch === 2 ? 1 : 0) : 0);
    let x = box.lineX;
    if (drawn) x += pitch >= 5 ? 11 : pitch >= 3 ? 9 : 7;
    else x += say(sc, x, y, ITEM_MARK3[item]!, ink(sc, pal.cardTitle, Attr.Bold)) + 2;
    if (item === Item.Kick) x += key(sc, x, y, 'E') + 1;
    say(sc, x, y, POWERS[item]!, ink(sc, pal.cardText), box.lineX + box.lineW - x);
  }
  const y = box.beside ? Math.min(view.height - 3, top + ITEM_KINDS * pitch + 1) : r.y + r.height - 2;
  button(sc, { ...box.main, y, height: box.beside ? 3 : 1 }, 'BACK', true, true);
}
