/**
 * What stands over and under the picture while a match is played.
 *
 * - In the sky: who plays (and the rounds each has won), the wind, the clock.
 * - Over every duck: its health, as a number on a gauge.
 * - Under the picture, the controls, each with its key on it: the six kinds of bread, a gauge each
 *   for waddling, the angle and the power, and the throw. Every one is a rect of surface-layout.ts,
 *   which is also what `input()` hit-tests.
 *
 * Pixels are painted first (`paint…`), on the canvas of the whole view; the words follow as text
 * (`write…`), which is all there is in a terminal without half blocks or without colour.
 */

import type { Color, Rect, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, legibleOn } from '../../engine/contracts/index.js';
import { ART, type LobArt, type LobPalette } from './palette.js';
import { FONT_5, blend, easeOutBack, type Motion, type Pix } from '../../engine/util/pixkit.js';
import { CRUMB, FUEL, MATCH_ROUNDS, MAX_POWER, SIM_HZ, START_HP, WEAPONS, WEAPON_COUNT } from './rules.js';
import { DUCK_LARGE, paintBread, paintDuckSprite } from './sprites.js';
import type { LobLayout } from './surface-layout.js';
import { tagCell, type Camera } from './surface-render-world.js';
import { IN_PLAY, type LobGame } from './types.js';

/** Everything one frame is drawn from. */
export interface Frame {
  readonly view: Surface;
  readonly lay: LobLayout;
  readonly cam: Camera;
  readonly st: LobGame;
  readonly pal: LobPalette;
  readonly art: LobArt;
  readonly mono: boolean;
  /** Unicode glyphs may be used (arrows, blocks, the degree sign). */
  readonly uni: boolean;
  /** Colour half blocks: the pond is a picture. */
  readonly pixels: boolean;
  readonly attract: boolean;
  /** The local player's seat (-1 in previews). */
  readonly you: number;
  readonly names: readonly string[];
  readonly motion: Motion;
  readonly timeMs: number;
  readonly still: boolean;
}

/** Seconds left at which the turn timer turns urgent. */
export const HURRY_SECONDS = 5;

/** What each kind of bread is for, in a few words. */
export const BREAD_HINTS: readonly string[] = Object.freeze([
  'one solid blast, never runs out',
  'three small seeds in a fan',
  'bounces twice, skips off the pond',
  'soaks the sand and slows ducks',
  'tunnels through a bank',
  'you appear where it lands',
]);

/** The breads in characters, for slots too narrow for a name. */
const SIGNS: readonly string[] = Object.freeze(['(::)', ".'.", '<O>', '(~)', '[==]', '//~']);

/** `fg` on `bg`, or attributes alone without colour. */
export function on(f: Frame, fg: Color, bg: Color, attrs = 0, mono = attrs): Style {
  return f.mono ? { attrs: mono } : { fg, bg, attrs };
}

/** A key on its chip; returns the cells it takes. */
export const key = (f: Frame, x: number, y: number, text: string): number => f.view.text(x, y, ` ${text} `, on(f, f.pal.onChip, f.pal.chip, 0, Attr.Inverse));

/** Your turn, and nothing in the air: the controls answer. */
export const aiming = ({ st, attract, you }: Frame): boolean => !attract && st.phase === 'aim' && st.turn === you;

// ─── In the sky ──────────────────────────────────────────────────────────────────────────────────

/** `text` in at most `room` cells: a long one says that it goes on. */
export function cut(f: Pick<Frame, 'uni'>, text: string, room: number): string {
  if (text.length <= room) return text;
  return room >= 6 && f.uni ? `${text.slice(0, room - 1).trimEnd()}…` : text.slice(0, Math.max(0, room));
}

/** The rounds of the match a duck has won, out of those it takes. */
export function wonOf(f: Pick<Frame, 'uni'>, n: number): string {
  const [full, open] = f.uni ? ['●', '○'] : ['*', '.'];
  return full.repeat(Math.min(n, MATCH_ROUNDS)) + open.repeat(Math.max(0, MATCH_ROUNDS - n));
}

/** Large views: a panel per duck, and one each for the wind and the clock, on rows 1 to 3. */
const PLATE_MIN = 17;
const PLATE_NAME = 10;
const WIND_W = 28;
const CLOCK_W = 10;
const SKY_Y = 1;
const clockX = (f: Frame): number => f.lay.cols - CLOCK_W - 1;
const windX = (f: Frame): number => clockX(f) - WIND_W - 1;
/** The ducks' panels are as wide as the longest name needs, as far as the wind leaves room. */
const plateW = (f: Frame): number => Math.max(PLATE_MIN, Math.min(Math.floor((windX(f) - 1) / f.st.seats) - 1, PLATE_NAME + 1 + Math.max(...f.names.map((n) => n.length))));
const plateX = (f: Frame, i: number): number => 1 + i * (plateW(f) + 1);
/** Chevrons of the wind gauge. */
const CHEVRONS = 5;

const secondsLeft = (st: LobGame): number => Math.ceil(st.timer / SIM_HZ);
const hurrying = (st: LobGame): boolean => st.turnSteps > 0 && st.phase === 'aim' && st.timer <= HURRY_SECONDS * SIM_HZ;

export function paintSigns(f: Frame, pix: Pix): void {
  const { lay, st, pal, art } = f;
  if (!lay.big) return;
  const top = SKY_Y * 2;
  const wide = plateW(f);
  for (let i = 0; i < st.seats; i++) {
    const d = st.ducks[i]!;
    const x = plateX(f, i);
    pix.rect(x, top, wide, 6, pal.hudBg);
    const body = d.out === IN_PLAY ? pal.seat[i]! : pal.track;
    if (st.turn === i && st.phase !== 'over') pix.rect(x, top + 5, wide, 1, pal.hudAccent);
    paintDuckSprite(pix, DUCK_LARGE, x + 5, top + 4, { body, wing: blend(body, art.eye, 0.24), eye: art.eye, beak: d.out === IN_PLAY ? art.beak : pal.tile });
  }
  // The wind: as many chevrons as it is strong, and a light that runs along them the way it blows.
  const wx = windX(f);
  pix.rect(wx, top, WIND_W, 6, pal.hudBg);
  const strong = Math.ceil(Math.abs(st.wind) / 2);
  const right = st.wind >= 0;
  const run = f.still ? -1 : Math.floor(f.timeMs / 130) % 9;
  for (let k = 0; k < CHEVRONS; k++) {
    const nth = right ? k : CHEVRONS - 1 - k;
    const lit = nth < strong;
    const color = !lit ? pal.track : nth === run ? pal.digit : pal.hudAccent;
    const x = wx + 7 + k * 3;
    for (let r = 0; r < 5; r++) {
      const bend = r < 3 ? r : 4 - r;
      pix.rect(x + (right ? bend : 2 - bend), top + 0.5 + r, 2, 1, color);
    }
  }
  if (st.phase === 'over') return;
  // The clock: what is left of the turn as a number over a bar that drains.
  const cx = clockX(f);
  const hurry = hurrying(st);
  const ground = hurry ? pal.urgentBg : pal.hudBg;
  const ink = hurry ? pal.urgentFg : pal.digit;
  pix.rect(cx, top, CLOCK_W, 6, ground);
  if (st.turnSteps <= 0) return;
  pix.letters(String(secondsLeft(st)), cx + CLOCK_W / 2, top, { font: FONT_5, color: ink, align: 'center' });
  pix.rect(cx, top + 5, CLOCK_W, 1, pal.track);
  pix.rect(cx, top + 5, Math.ceil((CLOCK_W * st.timer) / st.turnSteps), 1, hurry ? pal.urgentFg : pal.hudAccent);
}

/** The rounds a seat has won: a mark each, or a mark and a number. */
const wonMarks = (f: Frame, i: number, most: number): string => {
  const n = f.st.wins[i]!;
  const mark = f.uni ? '●' : '*';
  return n === 0 ? '' : n <= most ? mark.repeat(n) : `${mark}${n}`;
};

/** Where the words of the ducks go: beside the last plate, or under one's own. */
export interface SkyRoom {
  /** The sky left free between the ducks' plates and the wind. */
  readonly free: Rect;
  /** Every seat's plate. */
  readonly plates: readonly Rect[];
}

/** Writes the signs, and returns the room around them. */
export function writeSigns(f: Frame): SkyRoom {
  const { lay, st, pal, view } = f;
  if (lay.big && f.pixels) {
    const y = SKY_Y;
    for (let i = 0; i < st.seats; i++) {
      const live = st.ducks[i]!.out === IN_PLAY;
      const turn = st.turn === i && st.phase !== 'over';
      const x = plateX(f, i) + PLATE_NAME;
      view.text(x, y, cut(f, f.names[i]!, plateW(f) - PLATE_NAME), on(f, live ? pal.hudText : pal.hudMuted, pal.hudBg, live ? (turn ? Attr.Bold : 0) : Attr.Strike));
      view.text(x, y + 1, wonMarks(f, i, 5), on(f, pal.hudAccent, pal.hudBg));
    }
    const wx = windX(f);
    view.text(wx + 1, y + 1, 'Wind', on(f, pal.hudText, pal.hudBg));
    view.text(wx + WIND_W - 4, y + 1, String(Math.abs(st.wind)).padStart(2), on(f, pal.hudText, pal.hudBg, Attr.Bold));
    if (st.phase !== 'over' && st.turnSteps <= 0) view.text(clockX(f) + 4, y + 1, '∞', on(f, pal.hudText, pal.hudBg, Attr.Bold));
    const from = plateX(f, st.seats) - 1;
    return { free: { x: from, y: SKY_Y, width: wx - 1 - from, height: 3 }, plates: st.ducks.map((_, i) => ({ x: plateX(f, i), y: SKY_Y, width: plateW(f), height: 3 })) };
  }
  // One row: the ducks from the left, the wind and the clock on the right.
  const force = Math.ceil(Math.abs(st.wind) / 2);
  const arrow = st.wind > 0 ? (f.uni ? '→' : '>') : f.uni ? '←' : '<';
  const blow = st.wind === 0 ? '-' : arrow.repeat(force);
  const roomy = lay.cols >= 76;
  const wind = ` ${roomy ? 'Wind ' : ''}${blow} ${Math.abs(st.wind)} `;
  const clock = st.phase === 'over' ? '' : st.turnSteps > 0 ? ` ${String(secondsLeft(st)).padStart(2)} ` : f.uni ? ' ∞ ' : ' -- ';
  const hurry = hurrying(st);
  let x = lay.cols - clock.length;
  if (clock !== '') view.text(x, 0, clock, hurry ? on(f, pal.urgentFg, pal.urgentBg, Attr.Bold, Attr.Bold | Attr.Inverse) : on(f, pal.hudText, pal.hudBg, Attr.Bold));
  x -= wind.length + 1;
  view.text(x, 0, wind, on(f, pal.hudText, pal.hudBg));
  view.text(x + wind.length - 3 - String(Math.abs(st.wind)).length + 1 - blow.length, 0, blow, on(f, pal.hudAccent, pal.hudBg, Attr.Bold));
  // Names in full where they fit, else short. Among characters a duck is its number.
  const lead = f.pixels ? 1 : 3;
  const plate = (i: number, most: number): number => lead + Math.min(most, f.names[i]!.length) + 1 + (st.wins[i]! > 0 ? wonMarks(f, i, 1).length + 1 : 0);
  const total = (most: number): number => f.names.reduce((w, _, i) => w + plate(i, most) + 1, 0);
  let most = Math.max(...f.names.map((n) => n.length));
  while (most > 2 && total(most) > x) most--;
  let at = 0;
  const plates: Rect[] = [];
  for (let i = 0; i < st.seats; i++) {
    const live = st.ducks[i]!.out === IN_PLAY;
    const turn = st.turn === i && st.phase !== 'over' && live;
    const mark = turn ? (f.uni ? '▶' : '>') : ' ';
    const won = wonMarks(f, i, 1);
    const text = `${mark}${f.pixels ? '' : `${live ? i + 1 : 'x'} `}${cut(f, f.names[i]!, most)}${won === '' ? '' : ` ${won}`} `;
    const from = at;
    at += view.text(at, 0, text, live ? on(f, pal.seatFg[i]!, pal.seat[i]!, Attr.Bold, turn ? Attr.Bold | Attr.Inverse : Attr.Bold) : on(f, pal.onTrack, pal.track, Attr.Strike, Attr.Dim), Math.max(0, x - at)) + 1;
    plates.push({ x: from, y: 0, width: at - 1 - from, height: 1 });
  }
  return { free: { x: at - 1, y: 0, width: x - at, height: 1 }, plates };
}

// ─── Over the ducks ──────────────────────────────────────────────────────────────────────────────

/** Milliseconds the number of a hit stands over the duck. */
const HIT_MS = 1100;

/** Cells of a health flag: wide enough to be a gauge in large views, the number alone in small ones. */
const flagWidth = (f: Frame, text: string): number => (f.pixels && f.cam.s >= 0.7 ? 5 : text.length);

/** What duck `i` just lost, while that stands over it (else 0). */
function justLost(f: Frame, i: number): number {
  const { hp } = f.st.ducks[i]!;
  return f.motion.since(`hit${i}`, hp) < HIT_MS ? Math.max(0, f.motion.before(`hit${i}`) - hp) : 0;
}

/** Large views: the arrow over the duck whose turn it is. */
export function paintMarker(f: Frame, pix: Pix): void {
  const { st, lay, cam, art } = f;
  const d = st.ducks[st.turn]!;
  if (!lay.big || f.attract || d.out !== IN_PLAY || (st.phase !== 'aim' && st.phase !== 'ready') || justLost(f, st.turn) > 0) return;
  const at = tagCell(lay, cam, d);
  const bob = f.still ? 0 : Math.floor(f.timeMs / 500) % 2;
  const y = Math.max(4, at.y * 2 - 1 - bob);
  for (let r = 0; r < 4; r++) {
    pix.rect(at.x - 3 + r, y - 4 + r, 7 - 2 * r, 1, art.eye);
    pix.rect(at.x - 2 + r, y - 4 + r, 5 - 2 * r, 1, art.gold);
  }
}

/** Health over the ducks, what a hit took, and a mark over the one whose turn it is. */
export function writeFlags(f: Frame): void {
  const { st, lay, cam, pal, view, motion } = f;
  for (let i = 0; i < st.ducks.length; i++) {
    const d = st.ducks[i]!;
    const lost = justLost(f, i);
    if (d.out !== IN_PLAY) continue;
    const at = tagCell(lay, cam, d);
    const text = String(d.hp);
    const w = flagWidth(f, text);
    const y = Math.max(0, at.y);
    const x = at.x - (w >> 1);
    const active = st.turn === i && (st.phase === 'aim' || st.phase === 'ready');
    if (f.mono) view.text(x, y, text, { attrs: active ? Attr.Inverse | Attr.Bold : Attr.Inverse });
    else {
      const label = w > text.length ? text.padStart((w + text.length) >> 1).padEnd(w) : text;
      const full = w > text.length ? Math.ceil((w * motion.glide(`bar${i}`, d.hp, 500)) / START_HP) : w;
      for (let k = 0; k < w; k++) view.set(x + k, y, label[k]!, k < full ? on(f, pal.seatFg[i]!, pal.seat[i]!, Attr.Bold) : on(f, pal.onTrack, pal.track, Attr.Bold));
    }
    if (lost > 0) {
      const hit = ` -${lost} `;
      const rise = motion.since(`hit${i}`, d.hp) < HIT_MS / 3 ? 1 : 2;
      if (y >= rise) view.text(at.x - (hit.length >> 1), y - rise, hit, on(f, pal.urgentFg, pal.urgentBg, Attr.Bold, Attr.Bold));
      continue;
    }
    if (!active || f.attract || y < 1 || (lay.big && f.pixels)) continue;
    // The mark bobs a cell every half second; it sits still for reduced motion.
    const my = y - 1 - (!f.still && y >= 2 && Math.floor(f.timeMs / 500) % 2 === 0 ? 1 : 0);
    const bg = view.cellAt(at.x, my)?.bg ?? pal.hudBg;
    view.set(at.x, my, f.uni ? '▼' : 'v', f.mono ? { attrs: Attr.Bold } : { fg: legibleOn(ART.eye, bg, MIN_GLYPH_CONTRAST, [ART.white, ART.black]), bg, attrs: Attr.Bold });
  }
}

// ─── The controls ────────────────────────────────────────────────────────────────────────────────

/** Cells of slot `r` that are drawn: one is left free towards the next. */
const tileOf = (r: Rect): Rect => ({ ...r, width: r.width - 1 });

/** The throw is written in large letters where they fit. */
const lettered = (f: Frame): boolean => f.pixels && f.lay.fire!.height >= 5 && f.lay.fire!.width >= 23;

/** The seat whose hand the controls show. */
const handSeat = (st: LobGame): number => (st.phase === 'over' && st.winner >= 0 ? st.winner : st.turn);

/** The controls' pictures; behind a card (`quiet`) the breads alone. */
export function paintBar(f: Frame, pix: Pix, quiet: boolean): void {
  const { lay, st, pal, art, motion } = f;
  const bar = lay.bar!;
  pix.rect(0, bar.y * 2, bar.width, bar.height * 2, pal.hudBg);
  const d = st.ducks[handSeat(st)]!;
  const large = bar.height >= 5 && lay.chips[0]!.width >= 11;
  const since = motion.since('bread', d.weapon);
  for (let i = 0; i < WEAPON_COUNT; i++) {
    const r = tileOf(lay.chips[i]!);
    const picked = d.weapon === i;
    const ground = picked ? pal.tileOn : pal.tile;
    pix.rect(r.x, r.y * 2, r.width, r.height * 2, ground);
    // The bread just picked jumps up in its slot and settles.
    const hop = picked && since < 260 ? (1 - easeOutBack(since / 260)) * (large ? 2 : 1) : 0;
    const top = r.y * 2 + 2;
    const gone = d.ammo[i] === 0;
    paintBread(pix, i, r.x + r.width / 2, top + (r.height * 2 - 2) / 2 + hop, large, art, gone ? () => pal.track : undefined);
  }
  if (quiet) return;
  const fire = lay.fire!;
  const go = aiming(f);
  pix.rect(fire.x, fire.y * 2, fire.width, fire.height * 2, go ? pal.go : pal.tile);
  if (lettered(f)) pix.letters('THROW', fire.x + fire.width / 2, fire.y * 2 + 1, { font: FONT_5, color: go ? pal.onGo : pal.track, align: 'center' });
}

/** A gauge: words on a bar that is filled as far as `part` says. */
function writeGauge(f: Frame, r: Rect, text: string, part: number, fill: Color, onFill: Color): void {
  const { view, pal } = f;
  const label = text.padStart((r.width + text.length) >> 1).padEnd(r.width);
  const full = part <= 0 ? 0 : Math.max(1, Math.round(r.width * part));
  for (let k = 0; k < r.width; k++) view.set(r.x + k, r.y, label[k]!, k < full ? on(f, onFill, fill, Attr.Bold, Attr.Inverse) : on(f, pal.onTrack, pal.track, Attr.Bold, 0));
}

/** The key at one end of a gauge: a chip while it can be pressed. */
function writeEnd(f: Frame, r: Rect, text: string, live: boolean): void {
  const label = r.width >= 3 ? ` ${text} ` : text;
  f.view.text(r.x, r.y, label, live ? on(f, f.pal.onChip, f.pal.chip, 0, Attr.Inverse) : on(f, f.pal.hudMuted, f.pal.hudBg, 0, Attr.Dim));
}

export function writeBar(f: Frame): void {
  const { lay, st, pal, view, uni } = f;
  const d = st.ducks[handSeat(st)]!;
  const go = aiming(f);
  if (!f.pixels) view.fill(lay.bar!, on(f, pal.hudText, pal.hudBg, 0), ' ');
  for (let i = 0; i < WEAPON_COUNT; i++) {
    const r = tileOf(lay.chips[i]!);
    const picked = d.weapon === i;
    const left = d.ammo[i]!;
    const gone = left === 0;
    const count = left < 0 ? (uni ? '∞' : ' ') : String(left);
    const head = picked ? on(f, pal.pickFg, pal.pickBg, Attr.Bold, Attr.Bold | Attr.Inverse) : on(f, gone ? pal.tileMuted : pal.onTile, pal.tile, 0, gone ? Attr.Dim : 0);
    // Without pixels the bread is a word, in the second row.
    const y = r.y + (f.pixels ? 0 : (r.height - 3) >> 1);
    view.fill({ x: r.x, y, width: r.width, height: 1 }, head, ' ');
    view.text(r.x + (r.width >= 7 ? 1 : 0), y, String(i + 1), picked || gone ? head : on(f, pal.onTile, pal.tile, Attr.Bold));
    view.text(r.x + r.width - (r.width >= 7 ? 2 : 1), y, count, head);
    if (f.pixels) continue;
    const name = r.width >= 6 ? WEAPONS[i]!.short : SIGNS[i]!;
    view.text(r.x + ((r.width - name.length) >> 1), y + 1, name, picked ? on(f, pal.hudAccent, pal.hudBg, Attr.Bold) : on(f, gone ? pal.hudMuted : pal.hudText, pal.hudBg, 0, gone ? Attr.Dim : 0), r.width);
  }
  const [walk, aim, power] = lay.gauges as [Rect, Rect, Rect];
  writeGauge(f, walk, `waddle ${d.fuel}`, d.fuel / FUEL, pal.fuel, pal.onFuel);
  writeGauge(f, aim, `aim ${d.angle}${uni ? '°' : ''}`, 0, pal.track, pal.onTrack);
  writeGauge(f, power, `power ${d.power}`, d.power / MAX_POWER, pal.power, pal.onPower);
  writeEnd(f, lay.walkLeft!, 'A', go && d.fuel > 0);
  writeEnd(f, lay.walkRight!, 'D', go && d.fuel > 0);
  writeEnd(f, lay.aimLeft!, uni ? '←' : '<', go);
  writeEnd(f, lay.aimRight!, uni ? '→' : '>', go);
  writeEnd(f, lay.powerDown!, uni ? '↓' : 'v', go);
  writeEnd(f, lay.powerUp!, uni ? '↑' : '^', go);
  writeThrow(f, go);
  writeHint(f, go);
}

/** The one thing to press, with its key, and the bread it throws. */
function writeThrow(f: Frame, go: boolean): void {
  const { lay, st, pal, view } = f;
  const r = lay.fire!;
  const ground = go ? pal.go : f.pixels ? pal.tile : pal.hudBg;
  const ink = go ? pal.onGo : f.pixels ? pal.tileMuted : pal.hudMuted;
  const middle = (y: number, text: string, style: Style): void => void view.text(r.x + ((r.width - text.length) >> 1), y, text, style);
  if (!f.pixels && go) view.fill(r, on(f, ink, ground, 0, Attr.Inverse), ' ');
  const plain = on(f, ink, ground, 0, go ? Attr.Inverse : Attr.Dim);
  const large = lettered(f);
  const top = large ? r.y + 3 : r.y + ((r.height - 3) >> 1);
  if (!large) middle(top, 'THROW', on(f, ink, ground, Attr.Bold, go ? Attr.Bold | Attr.Inverse : Attr.Dim));
  if (!go) return;
  const bread = WEAPONS[st.ducks[st.turn]!.weapon]!;
  if (large) {
    middle(top, bread.name, plain);
    middle(top + 1, ' Space ', on(f, pal.onChip, pal.chip));
    return;
  }
  middle(top + 1, bread.short, plain);
  middle(top + 2, r.width >= 9 ? ' Space ' : 'Space', on(f, pal.onChip, pal.chip, 0, 0));
}

/** One line over the controls: how to throw, on your first turn; what the bread in hand does, when it is not the usual one. */
function writeHint(f: Frame, go: boolean): void {
  const { lay, st, pal, view } = f;
  if (!go || st.pull !== null) return;
  const { weapon } = st.ducks[st.turn]!;
  const first = st.round === 0 && st.turnCount <= st.seats;
  const text = weapon !== CRUMB ? `${WEAPONS[weapon]!.name}: ${BREAD_HINTS[weapon]!}` : first ? 'Use the keys below, or drag back and let go' : '';
  if (text === '' || text.length + 2 > lay.cols) return;
  const under = weapon !== CRUMB ? lay.chips[weapon]!.x : lay.chips[0]!.x;
  const x = Math.max(0, Math.min(lay.cols - text.length - 2, under));
  view.text(x, lay.world.height - 1, ` ${text} `, on(f, pal.hudText, pal.hudBg, 0, Attr.Inverse));
}
