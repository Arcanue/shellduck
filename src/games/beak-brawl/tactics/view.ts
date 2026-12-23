/**
 * What Tactics draws over the fight (surface-render.ts `ModeView`): the panel under the HUD with
 * the beat, the range and the clock, the eight options, the opponent's line (thinking, picked, a
 * model's quip) and the last beat; the reveal, which says what each picked, what beat what and why;
 * and the how-to-play card. Laid out by tactics/layout.ts, the rectangles the step hit-tests.
 *
 * In a large view it looks like the select screen: tiles with your duck making each move, the words
 * in pixel letters, and the two buttons on the floor. A small view has rows of text.
 *
 * The opponent's pick is never drawn before the reveal: only that it has picked.
 */

import type { Style, Surface } from '../../../engine/contracts/index.js';
import type { Color } from '../../../engine/contracts/index.js';
import { Attr, TRANSPARENT, rect } from '../../../engine/contracts/index.js';
import { FONT_5, FONT_7, Pix, c, fitScale, textWidth, type Face } from '../../../engine/util/pixkit.js';
import type { PoseId } from '../data.js';
import { FIGHTERS } from '../fighters.js';
import { helpLayout } from '../layout.js';
import { modeOf, type BrawlState } from '../module-state.js';
import type { Canvas } from '../paint.js';
import { ORIGIN_X, SPRITE_H, Variant, sprite } from '../sprites.js';
import { SIDES, richHud } from '../surface-hud.js';
import { AMBER, GOLD, PALE, button, plate, strip, tileName } from '../surface-menus.js';
import { WORD_BACK, WORD_INK, WORD_WARM, card, chip, type BrawlRenderCtx, type Inks, type ModeView, type PaintPlace } from '../surface-render.js';
import { lettersOn, type Camera } from '../surface-scene.js';
import { tacticsOf } from './agent.js';
import { HOW_BUTTON, LOCK_BUTTON, TileKind, tacticsLayout, verdictEnd, type TacSpot, type TacticsLayout } from './layout.js';
import { quipAt } from './quip.js';
import { BAND_NAMES, OPTION_COUNT, OPTION_NAMES, Opt, REASONS, TILTS, specialLevel } from './rules.js';
import { lastActs } from './step.js';
import { IMPACT, Last, Lock, ROUND_BEATS, TP, type TacticsState } from './state.js';

/** Splits text into lines of at most `width` cells, at spaces. */
export function wrapText(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line === '') line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line !== '') out.push(line);
  return out.map((l) => l.slice(0, Math.max(1, width)));
}

function who(s: BrawlState, seat: number, viewer: number): string {
  const name = FIGHTERS[s.fight.who[seat]!]!.name;
  if (seat === viewer) return 'You';
  return modeOf(s).cpu[seat] ? `${name} (CPU)` : name;
}

/** The label of option `opt` on a chip: its number and name, and what the Special is now. */
function optionLabel(s: BrawlState, seat: number, opt: number, wide: boolean): string {
  let label = `${opt + 1} ${OPTION_NAMES[opt]!}`;
  if (opt === 5) {
    const level = specialLevel(s.fight.p[seat]!.meter);
    if (level === 2) label += wide ? ' SUPER' : '!';
    else if (level === 1) label += wide ? ' EX' : '+';
  }
  return label;
}

/** One line of what the last beat did, from `viewer`'s side. */
export function beatLine(s: BrawlState, ts: TacticsState, viewer: number): string {
  const L = ts.last;
  if (L[Last.VALID] !== 1) return '';
  const acts = lastActs(ts, s.fight);
  const pick = (p: number): string => `${who(s, p, viewer)}: ${acts[p]!.name}`;
  const hurt = (p: number): string => (L[Last.DMG0 + p]! > 0 ? `${who(s, p, viewer)} -${L[Last.DMG0 + p]!}` : '');
  const edge = L[Last.EDGE]!;
  const verdict = edge === 0 || edge === 1 ? `${who(s, edge, viewer)} won the beat` : edge === 2 ? 'Both hit' : 'Even';
  const damage = [hurt(0), hurt(1)].filter((t) => t !== '').join(', ');
  return `${pick(0)} vs ${pick(1)}. ${verdict}: ${REASONS[L[Last.WHY]!]!}.${damage === '' ? '' : ` ${damage}.`}`;
}

// ─── The large view ──────────────────────────────────────────────────────────────────────────────

/** A word of the panel in pixel letters; where those cannot be read it is text on the same row. */
interface Word {
  readonly text: string;
  readonly x: number;
  /** Picture row (two to a cell), from the top of the view. */
  readonly y: number;
  readonly font: Face;
  readonly scale: number;
  readonly color: Color;
  readonly low?: Color;
  readonly align: 'left' | 'center' | 'right';
}

const beatWords = (ts: TacticsState): string => `BEAT ${ts.beat}/${ROUND_BEATS}`;
const rangeWords = (ts: TacticsState): string => `${BAND_NAMES[ts.band]!.toUpperCase()} RANGE`;

/** The words over the tiles while a move is picked, or both moves once they are shown. */
function wordsOf(s: BrawlState, ts: TacticsState, lay: TacticsLayout, me: number, w: number): readonly Word[] {
  const out: Word[] = [];
  const picture = lay.kind === TileKind.PICTURE;
  if (ts.phase === TP.PLAN) {
    const y = lay.statusY * 2;
    const title = ts.choice[me]! >= 0 ? 'LOCKED IN' : 'YOUR MOVE';
    const font = picture ? FONT_7 : FONT_5;
    out.push({ text: title, x: w / 2, y: y - (picture ? 2 : 0), font, scale: 1, color: GOLD, low: AMBER, align: 'center' });
    const first = lay.options[0]!;
    const last = lay.options[lay.perRow - 1]!;
    // At the two ends of the tiles; a smaller view has the buttons there and says this in a line.
    if (picture) {
      out.push({ text: beatWords(ts), x: first.x, y, font: FONT_5, scale: 1, color: WORD_INK, align: 'left' });
      out.push({ text: rangeWords(ts), x: last.x + last.w, y, font: FONT_5, scale: 1, color: WORD_INK, align: 'right' });
    }
  } else if (ts.phase === TP.REVEAL || ts.phase === TP.ACT) {
    const names = lastActs(ts, s.fight).map((act) => act.name.toUpperCase());
    const y = lay.statusY * 2;
    const big = Math.min(...names.map((text) => fitScale(text, (w >> 1) - 14, picture ? 2 : 1)));
    for (let p = 0; p < 2; p++) {
      const text = names[p]!;
      out.push({ text, x: Math.round(w * (p === 0 ? 0.25 : 0.75)) + (p === 0 ? -2 : 2), y: y + (big === 2 ? 0 : 3), font: big > 0 ? FONT_7 : FONT_5, scale: Math.max(1, big), color: SIDES[p]!, align: 'center' });
      // Nobody picked in time: the highlighted move was played.
      if (ts.last[Last.TIMED0 + p] === 1) out.push({ text: 'TIME', x: Math.round(w * (p === 0 ? 0.25 : 0.75)), y: y + (big === 2 ? 16 : 11), font: FONT_5, scale: 1, color: WORD_WARM, align: 'center' });
    }
    out.push({ text: 'VS', x: w / 2, y: y + 3, font: FONT_7, scale: 1, color: GOLD, low: AMBER, align: 'center' });
  }
  return out;
}

/** The pose that shows an option: what the fighter does with it at this range. */
function poseOfOption(s: BrawlState, ts: TacticsState, seat: number, opt: number): PoseId {
  switch (opt) {
    case Opt.SL:
      return 'jab';
    case Opt.SH:
      return 'heavy';
    case Opt.TH:
      return 'grab';
    case Opt.BR:
      return 'guard';
    case Opt.DG:
      return 'jump';
    case Opt.SP: {
      const who = s.fight.who[seat]!;
      return FIGHTERS[who]!.moves[TILTS[who]!.special[ts.band]!.slot]?.pose[1] ?? 'burst';
    }
    default:
      return 'dash';
  }
}

let cutout: Pix | undefined;

/** Your duck making the move of a tile, cut off at the tile's edges. Going back it faces the other way. */
function poseTile(art: Pix, tile: TacSpot, who: number, pose: PoseId, back: boolean, variant: number): void {
  const img = sprite(who, pose, 1, variant);
  cutout ??= new Pix(1, 1);
  const pic = cutout.resize(tile.w, (tile.h - 1) * 2);
  pic.fill(TRANSPARENT);
  // A step to the side the duck leans away from, so a reaching wing is in the picture.
  const lean = back ? 2 : -2;
  pic.stamp(img, (tile.w >> 1) + lean - (back ? img.width - ORIGIN_X : ORIGIN_X), pic.height - SPRITE_H, { flip: back });
  art.stamp(pic, tile.x, tile.y * 2);
}

function paint(art: Canvas, _cam: Camera, s: BrawlState, inks: Inks, place: PaintPlace): void {
  const ts = tacticsOf(s);
  if (ts === undefined || place.ctx.menuOpen === true) return;
  const me = place.ctx.player === 1 ? 1 : 0;
  const w = art.width;
  const lay = tacticsLayout(w, (art.height >> 1) + place.top);
  if (lay.kind === TileKind.TEXT) return;
  const p = lettersOn(art);
  if (ts.phase === TP.PLAN && lay.kind === TileKind.PICTURE) {
    const mine = ts.choice[me]!;
    const at = mine >= 0 ? mine : ts.cursor[me]!;
    const tiles = lay.options.map((spot) => ({ ...spot, y: spot.y - place.top }));
    const who = s.fight.who[me]!;
    const variant = inks.mono ? Variant.SOLID : me === 1 && s.fight.who[0] === who ? Variant.ALT : Variant.COLOR;
    strip({ art: p, inks }, tiles, at, place.motion, 'tactic', (i, tile, lit) => {
      poseTile(p, tile, who, poseOfOption(s, ts, me, i), i === Opt.RT, variant);
      // Locked in: the others fade.
      if (mine >= 0 && !lit && !inks.mono) p.rect(tile.x, tile.y * 2, tile.w, tile.h * 2, WORD_BACK, 0.65);
    });
  }
  if (!place.rich) return;
  for (const word of wordsOf(s, ts, lay, me, w)) {
    // The words at the ends stand on a plate: a moon or a lit cloud may be behind them.
    if (word.align !== 'center') {
      const wide = textWidth(word.text, word.font);
      p.rect(word.align === 'left' ? word.x : word.x - wide - 2, word.y - 2, wide + 3, word.font.height + 3, WORD_BACK);
    }
    p.letters(word.text, word.x + (word.align === 'left' ? 1 : word.align === 'right' ? -1 : 0), word.y, { ...word, shadow: WORD_BACK });
  }
}

const TEAL = c(0x7ff0e0);

/** Everything of the large view that is text: the names on the tiles, the lines under them, the buttons. */
function overTiles(view: Surface, s: BrawlState, ts: TacticsState, lay: TacticsLayout, ctx: BrawlRenderCtx, inks: Inks): void {
  const me = ctx.player === 1 ? 1 : 0;
  const foe = 1 - me;
  const w = view.width;
  const hover = s.hover[me] ?? -1;
  if (!richHud(view)) {
    for (const word of wordsOf(s, ts, lay, me, w)) {
      const text = ` ${word.text} `;
      const x = word.align === 'left' ? word.x : word.align === 'right' ? word.x - text.length : Math.round(word.x - text.length / 2);
      view.text(Math.max(0, x), (word.y >> 1) + 1, text, inks.mono ? { fg: inks.text, bg: inks.bg, attrs: Attr.Bold } : { fg: word.color, bg: WORD_BACK, attrs: Attr.Bold });
    }
  }
  if (ts.phase === TP.PLAN) {
    const mine = ts.choice[me]!;
    lay.options.forEach((spot, opt) => {
      const label = optionLabel(s, me, opt, spot.w >= 16);
      const lit = mine >= 0 ? mine === opt : ts.cursor[me] === opt;
      const over = ts.hover[me] === opt && mine < 0;
      if (lay.kind === TileKind.PICTURE) tileName(view, spot, label, lit, over, inks);
      else button(view, spot, label, lit, over, inks);
    });
    // The opponent: whether it has picked, never what; a model's line if it said one.
    const picked = ts.locked[foe] !== Lock.NONE;
    const quip = quipAt(ts, s.frame);
    const words = quip?.text ?? (ctx.talk?.seat === foe ? ctx.talk.text : '');
    const said = words === '' ? '' : `  "${words}"`;
    const where = lay.kind === TileKind.PICTURE ? '' : `${beatWords(ts)}  ${rangeWords(ts)}   `;
    plate(view, lay.foeY, `${where}${who(s, foe, me)}: ${picked ? `picked ${inks.blocks ? '✓' : '*'}` : 'thinking...'}${said}`, inks, picked ? TEAL : PALE, picked);
    const last = beatLine(s, ts, me);
    if (last !== '') fit(last, Math.min(w - 4, 100), lay.lastH).forEach((line, i) => plate(view, lay.lastY + i, line, inks, PALE));
    button(view, lay.how, HOW_BUTTON[0], false, hover === lay.how.id, inks, HOW_BUTTON[1]);
    if (lay.lock !== undefined && mine < 0) button(view, lay.lock, LOCK_BUTTON[0], true, hover === lay.lock.id, inks, LOCK_BUTTON[1]);
    return;
  }
  if (ts.phase !== TP.ACT || ts.t < IMPACT) return;
  const edge = ts.last[Last.EDGE]!;
  const tone = edge === me ? GONE_WELL : edge === foe ? WORD_WARM : WORD_INK;
  fit(beatLine(s, ts, me), Math.min(w - 4, 100), 2).forEach((line, i) => plate(view, verdictEnd(w, view.height) - 2 + i, line, inks, tone, true));
}

const GONE_WELL = c(0x8fe3a4);

/** `text` in at most `rows` lines, broken between two sentences where that will do; what does not fit is marked, not clipped. */
export function fit(text: string, width: number, rows: number): string[] {
  const lines = wrapText(text, width);
  if (lines.length === 2) {
    // The break that leaves the two lines closest in length.
    let best = -1;
    for (let at = text.indexOf('. '); at >= 0; at = text.indexOf('. ', at + 1)) {
      if (at + 1 <= width && text.length - at - 2 <= width && (best < 0 || Math.abs(text.length - 2 * at) < Math.abs(text.length - 2 * best))) best = at;
    }
    if (best >= 0) return [text.slice(0, best + 1), text.slice(best + 2)];
  }
  if (lines.length > rows) {
    lines.length = rows;
    lines[rows - 1] = `${lines[rows - 1]!.slice(0, Math.max(0, width - 3))}...`;
  }
  return lines;
}

// ─── The small view ──────────────────────────────────────────────────────────────────────────────

function over(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks, _hud: number): void {
  const ts = tacticsOf(s);
  if (ts === undefined || ctx.menuOpen === true) return;
  const me = ctx.player === 1 ? 1 : 0;
  const foe = 1 - me;
  const w = view.width;
  const lay = tacticsLayout(w, view.height);
  if (lay.kind !== TileKind.TEXT) {
    overTiles(view, s, ts, lay, ctx, inks);
    return;
  }
  const base: Style = { fg: inks.text, bg: inks.bg };
  const dim: Style = { fg: inks.dim, bg: inks.bg };
  const strong: Style = { fg: inks.accent, bg: inks.bg, attrs: Attr.Bold };
  const panel = (y0: number, y1: number): void => {
    if (y1 >= y0) view.fill(rect(0, y0, w, y1 - y0 + 1), base, ' ');
  };
  const mark = inks.blocks ? '✓' : '*';
  const status = `${beatWords(ts)}  ${rangeWords(ts)}`;

  // The round call, the knockout and the end belong to the picture's big words: only the status.
  if (ts.phase === TP.INTRO || ts.phase === TP.KO || ts.phase === TP.END) {
    panel(lay.statusY, lay.statusY);
    view.text(1, lay.statusY, status, strong, w - 2);
    return;
  }

  if (ts.phase === TP.PLAN) {
    panel(lay.statusY, lay.lastY + lay.lastH - 1);
    const secs = Math.ceil(ts.planLeft / 60);
    const clock = `${secs}s`;
    view.text(1, lay.statusY, status, strong, w - 2);
    view.text(w - 1 - clock.length, lay.statusY, clock, { fg: secs <= 5 ? inks.bad : inks.text, bg: inks.bg, attrs: Attr.Bold });
    const mine = ts.choice[me]!;
    const ask = mine >= 0 ? `Locked: ${OPTION_NAMES[mine]!}` : 'Pick a move';
    const askX = Math.min(w - 1 - clock.length - 2 - ask.length, Math.max(status.length + 3, (w - ask.length) >> 1));
    if (askX > status.length + 1) view.text(askX, lay.statusY, ask, mine >= 0 ? { fg: inks.good, bg: inks.bg, attrs: Attr.Bold } : base);
    const wide = lay.options[0]!.w >= 16;
    for (let opt = 0; opt < OPTION_COUNT; opt++) {
      const spot = lay.options[opt]!;
      const chosen = mine === opt;
      const focused = ts.hover[me] === opt || (mine < 0 && ts.cursor[me] === opt);
      const label = optionLabel(s, me, opt, wide);
      if (mine >= 0 && !chosen) {
        // Locked in: the others fade.
        view.fill(rect(spot.x, spot.y, spot.w, 1), dim, ' ');
        view.text(spot.x, spot.y, ` ${label}`, dim, spot.w);
      } else chip(view, spot, label, chosen, focused, inks, mine < 0 && ts.cursor[me] === opt);
    }
    // The opponent: whether it has picked, never what; a model's line if it said one.
    const picked = ts.locked[foe] !== Lock.NONE;
    const line = `${who(s, foe, me)}: ${picked ? `picked ${mark}` : 'thinking...'}`;
    view.text(1, lay.foeY, line, picked ? { fg: inks.players[foe]!, bg: inks.bg, attrs: Attr.Bold } : dim, lay.how.x - 2);
    drawQuip(view, s, ts, 1 + line.length + 2, lay.foeY, lay.how.x - 2, inks);
    view.text(lay.how.x, lay.how.y, ' ? ', s.hover[me] === lay.how.id ? { fg: inks.selFg, bg: inks.selBg, attrs: Attr.Bold } : { fg: inks.accent, bg: inks.bg, attrs: Attr.Bold }, lay.how.w);
    const last = beatLine(s, ts, me);
    if (last !== '') {
      fit(last, w - 2, lay.lastH).forEach((text, i) => view.text(1, lay.lastY + i, text, dim, w - 2));
    }
    return;
  }

  // The reveal and the beat: both picks, then (from the impact) what beat what and why.
  const rows = lay.revealH + 1;
  panel(lay.statusY, lay.statusY + rows);
  view.text(1, lay.statusY, status, strong, w - 2);
  const acts = lastActs(ts, s.fight);
  const L = ts.last;
  const left = `${FIGHTERS[s.fight.who[0]]!.name.toUpperCase()}: ${acts[0].name.toUpperCase()}${L[Last.TIMED0] === 1 ? ' (time)' : ''}`;
  const right = `${acts[1].name.toUpperCase()}${L[Last.TIMED1] === 1 ? ' (time)' : ''} :${FIGHTERS[s.fight.who[1]]!.name.toUpperCase()}`;
  const y = lay.revealY;
  const vs = '  VS  ';
  const total = left.length + vs.length + right.length;
  if (total <= w - 2) {
    const x = (w - total) >> 1;
    view.text(x, y, left, { fg: inks.players[0]!, bg: inks.bg, attrs: Attr.Bold });
    view.text(x + left.length, y, vs, dim);
    view.text(x + left.length + vs.length, y, right, { fg: inks.players[1]!, bg: inks.bg, attrs: Attr.Bold });
  } else {
    view.text(1, y, left, { fg: inks.players[0]!, bg: inks.bg, attrs: Attr.Bold }, w - 2);
    view.text(Math.max(1, w - 1 - right.length), y + 1, right, { fg: inks.players[1]!, bg: inks.bg, attrs: Attr.Bold }, w - 2);
  }
  const shown = ts.phase === TP.ACT && ts.t >= IMPACT;
  if (shown) {
    const lines = wrapText(beatLine(s, ts, me), w - 2);
    const at = total <= w - 2 ? y + 1 : y + 2;
    const edge = L[Last.EDGE]!;
    const tone = edge === me ? inks.good : edge === foe ? inks.bad : inks.text;
    lines.slice(0, Math.max(1, lay.statusY + rows - at + 1)).forEach((text, i) => view.text(1, at + i, text, { fg: tone, bg: inks.bg, attrs: i === 0 ? Attr.Bold : 0 }, w - 2));
  }
}

function drawQuip(view: Surface, s: BrawlState, ts: TacticsState, x: number, y: number, end: number, inks: Inks): void {
  const q = quipAt(ts, s.frame);
  if (q === undefined || end - x < 6) return;
  view.text(x, y, `"${q.text}"`, { fg: inks.players[q.seat]!, bg: inks.bg, attrs: Attr.Italic }, end - x);
}

/** The lines of the how-to-play card. */
export const HOW_TO_PLAY: readonly string[] = Object.freeze([
  'Each beat you and your opponent secretly pick one move. When both have picked, both are shown and the beat plays out.',
  'Range is close, mid or far. Strike-L and Throw reach close; Strike-H reaches mid too; your Special changes with the range.',
  'Strike beats Throw. Throw beats Brace. Brace beats strikes and shots. Dodge slips throws, shots and slow strikes, but a fast strike catches it.',
  'Advance and Retreat change the range: a step in shoulders a jab and pushes a Brace, a Dodge or a Retreat once close. One bar of Bread makes the Special an armoured EX, three bars a Super.',
  `You have 20 seconds to pick; when time runs out your highlighted move is played. Best of three rounds, ${ROUND_BEATS} beats a round.`,
]);

/** Keys and clicks, one line. */
export const HOW_KEYS = '1-8 pick  Arrows/WASD move  Enter lock in  F Strike-L  G Strike-H  R Throw  T Brace  H Special  Click a move  P pause';

function help(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): boolean {
  if (tacticsOf(s) === undefined) return false;
  const lay = helpLayout(view.width, view.height);
  const box = lay.box;
  const base = card(view, box, 'TACTICS: HOW TO PLAY', inks, ctx);
  const dim: Style = { fg: inks.mono ? base.fg! : inks.dim, bg: base.bg! };
  const key: Style = { fg: base.fg!, bg: base.bg!, attrs: Attr.Bold };
  const x = box.x + 2;
  const wdt = box.w - 4;
  let y = box.y + 2;
  const bottom = box.y + box.h - 3;
  for (const para of HOW_TO_PLAY) {
    const lines = wrapText(para, wdt);
    if (y + lines.length - 1 > bottom) break;
    for (const line of lines) view.text(x, y++, line, base, wdt);
  }
  for (const line of wrapText(HOW_KEYS, wdt)) if (y <= bottom) view.text(x, y++, line, key, wdt);
  const close = lay.items[0]!;
  view.text(x, close.y, 'Click or ? to close', dim, Math.max(0, close.x - x - 1));
  view.text(close.x, close.y, '[ Close ]', key, close.w);
  return true;
}

export const TACTICS_VIEW: ModeView = Object.freeze({ paint, over, help });
