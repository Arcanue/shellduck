/**
 * What the training room draws: hitboxes and hurtboxes painted into the fight's picture, the readouts
 * over it (the last move's frame data, the last Brace, the input history, the recording), the lesson
 * panel, and the training card in place of the pause card. Text sits on a dark plate, so it reads on
 * every stage and theme; every mark has a character form, so it reads without colour.
 */

import type { Color, Style, Surface } from '../../../engine/contracts/index.js';
import { Attr, rect, rgb } from '../../../engine/contracts/index.js';
import { FONT_7, easeOutBack } from '../../../engine/util/pixkit.js';
import { wrap } from '../arcade/view.js';
import { B_BRACE, B_DOWN, B_HEAVY, B_LEFT, B_LIGHT, B_RIGHT, B_SPECIAL, B_UP, PERFECT_FRAMES, SIM_HZ, SUB, moveTotal, onGuard, onHit, F_KNOCKDOWN, F_LAUNCH, F_NO_HIT, F_PARRY, F_THROW } from '../data.js';
import { FIGHTERS } from '../fighters.js';
import type { BrawlState } from '../module-state.js';
import { fillRect, type Canvas } from '../paint.js';
import { ON } from '../sprites.js';
import { lettersOn, screenX, type Camera } from '../surface-scene.js';
import { richHud } from '../surface-hud.js';
import { AMBER, GOLD, button, plate as centred } from '../surface-menus.js';
import { WORD_BACK, WORD_GOLD, WORD_INK, WORD_WARM, card, type BrawlRenderCtx, type Inks, type ModeView, type PaintPlace } from '../surface-render.js';
import { BoxKind, boxesOf } from './hitboxes.js';
import { cardItems, hudTop, panelActs, panelLayout, roomCardLayout, valueText, type PanelLayout } from './layout.js';
import { LESSON_DONE, LESSON_STEPS, lessonCard } from './lesson.js';
import { itemLabel, roomOf } from './mode.js';
import { BraceNote, Contact, REC_MAX, Show, type TrainingRoom } from './room.js';

const c = (hex: number): Color => rgb((hex >> 16) & 255, (hex >> 8) & 255, hex & 255);
const BOX_COLORS: readonly Color[] = [c(0x4fe0a0), c(0xff4a4a), c(0xff6af0), c(0xffb03a)];
const HURT_P2 = c(0x6fb4ff);

/** Outlines a rectangle of pixels (inclusive corners), clipped to the canvas. */
function outline(art: Canvas, x0: number, y0: number, x1: number, y1: number, color: Color): void {
  const w = Math.max(1, x1 - x0 + 1);
  const h = Math.max(1, y1 - y0 + 1);
  fillRect(art, x0, y0, w, 1, color);
  fillRect(art, x0, y1, w, 1, color);
  fillRect(art, x0, y0, 1, h, color);
  fillRect(art, x1, y0, 1, h, color);
}

/** What the lesson's panel is called: the step and its name, or that it is done. */
function lessonTitle(r: TrainingRoom, title: string): string {
  return r.lesson >= LESSON_DONE ? title : `${r.lesson}/${LESSON_STEPS}  ${title}`;
}

/** The title of the lesson's dock in pixel letters, and the boxes the simulation tests this frame, outlined. */
function paint(art: Canvas, cam: Camera, s: BrawlState, inks: Inks, place: PaintPlace): void {
  const r = roomOf(s);
  if (r === undefined) return;
  const lay = panelLayout(art.width, (art.height >> 1) + place.top, r);
  if (place.rich && lay.dock) {
    const p = lettersOn(art);
    const { box } = lay;
    p.roundRect(box.x, box.y * 2, box.w, box.h * 2, 3, WORD_BACK);
    const age = place.motion.since('lesson', r.lesson);
    p.letters(lessonTitle(r, lessonCard(r, s.release[place.ctx.player] === 1).title), art.width / 2, lay.titleY * 2, { font: FONT_7, color: GOLD, low: AMBER, align: 'center', dy: () => (1 - easeOutBack(age / 260)) * -4 });
  }
  if ((r.show & Show.HITBOXES) === 0) return;
  const sc = cam.scale;
  for (const b of boxesOf(s.fight)) {
    const x0 = screenX(cam, art.width, b.x0);
    const x1 = Math.max(x0, screenX(cam, art.width, b.x1 + 1) - 1);
    // Where the picture draws its owner lower than it is, the box comes down with it.
    const foot = b.kind === BoxKind.SHOT ? (b.y0 + b.y1) / 2 : s.fight.p[b.p]!.y / SUB;
    const down = Math.round(foot * (1 - cam.lift) * sc);
    const top = cam.floorY - Math.round((b.y1 + 1) * sc) + down;
    const bottom = cam.floorY - Math.round(b.y0 * sc) - 1 + down;
    const color = inks.mono ? ON : b.kind === BoxKind.HURT && b.p === 1 ? HURT_P2 : BOX_COLORS[b.kind]!;
    outline(art, x0, Math.min(top, bottom), x1, Math.max(top, bottom), color);
  }
}

/** A button byte as text: directions as < > ^ v, then L H S B; '.' for nothing. */
export function inputText(b: number): string {
  let out = '';
  if (b & B_UP) out += '^';
  if (b & B_DOWN) out += 'v';
  if (b & B_LEFT) out += '<';
  if (b & B_RIGHT) out += '>';
  if (b & B_LIGHT) out += 'L';
  if (b & B_HEAVY) out += 'H';
  if (b & B_SPECIAL) out += 'S';
  if (b & B_BRACE) out += 'B';
  return out === '' ? '.' : out;
}

const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));

/** The frame data of the last move, from its table, and what happened when it was used. */
export function frameReadout(r: TrainingRoom): readonly [table: string, last: string] | undefined {
  if (r.mvSlot < 0) return undefined;
  const m = FIGHTERS[r.mvWho]!.moves[r.mvSlot];
  if (m === undefined) return undefined;
  const strikes = (m.flags & (F_NO_HIT | F_THROW | F_PARRY)) === 0;
  const hit = !strikes ? '-' : (m.flags & F_KNOCKDOWN) !== 0 ? 'down' : (m.flags & F_LAUNCH) !== 0 ? 'air' : signed(onHit(m));
  const guard = !strikes ? '-' : signed(onGuard(m));
  const table = `${m.name}: startup ${m.startup}  active ${m.active}  recovery ${m.recovery} (${moveTotal(m)})  on hit ${hit}  on guard ${guard}`;
  let last: string;
  switch (r.mvContact) {
    case Contact.NONE:
      last = 'Last: out';
      break;
    case Contact.WHIFF:
      last = 'Last: missed';
      break;
    case Contact.THROW:
      last = 'Last: thrown';
      break;
    default: {
      const what = r.mvContact === Contact.HIT ? 'hit' : 'guarded';
      last = r.mvHasAdv === 1 ? `Last: ${what}, ${signed(r.mvAdv)} frames` : r.mvState === 3 ? `Last: ${what}` : `Last: ${what}, timing...`;
    }
  }
  return [table, last];
}

/** The last Brace against the dummy, in words; '' for none. */
export function braceText(r: TrainingRoom): string {
  switch (r.brKind) {
    case BraceNote.PERFECT:
      return 'PERFECT BRACE!';
    case BraceNote.EARLY:
      return `Braced ${r.brN}f early: a Perfect needs the hit within ${PERFECT_FRAMES - 1}f of the tap`;
    case BraceNote.HELD:
      return 'Guarded with a held Brace: only a fresh tap can be Perfect';
    case BraceNote.LATE:
      return 'Hit: Brace sooner';
    case BraceNote.ENDED:
      return `Brace ran out ${r.brN}f before the hit: tap later`;
    default:
      return '';
  }
}

function plate(view: Surface, x: number, y: number, text: string, fg: Color = WORD_INK, max = view.width - x): void {
  if (y < 0 || y >= view.height || max <= 0) return;
  view.text(x, y, text.slice(0, max), { fg, bg: WORD_BACK, attrs: Attr.Bold }, max);
}

const DONE = c(0x8fe3a4);

function drawLesson(view: Surface, s: BrawlState, r: TrainingRoom, lay: PanelLayout, ctx: BrawlRenderCtx, inks: Inks): void {
  const { box, dock } = lay;
  const lesson = lessonCard(r, s.release[ctx.player] === 1);
  // The dock of a large view is in the picture already (`paint`), its title too.
  if (!dock || !richHud(view)) {
    view.fill(rect(box.x, box.y, box.w, box.h), { fg: WORD_INK, bg: WORD_BACK }, ' ');
    const head = r.lesson >= LESSON_DONE ? `HOW TO PLAY: ${lesson.title}` : `HOW TO PLAY ${r.lesson}/${LESSON_STEPS}: ${lesson.title}`;
    if (dock) centred(view, lay.titleY + 1, head, inks, WORD_GOLD, true);
    else plate(view, 1, lay.titleY, head, WORD_GOLD, Math.max(1, lay.buttons[0]!.x - 2));
  }
  // What to do, wrapped to the width; the goals under it, each with a mark that says it is done.
  lesson.how
    .flatMap((line) => wrap(line, box.w - 2))
    .slice(0, lesson.goals.length > 0 ? lay.howRows : lay.howRows + 1)
    .forEach((line, i) => (dock ? centred(view, lay.howY + i, line, inks, WORD_INK, true) : plate(view, 1, lay.howY + i, line, WORD_INK, box.w - 2)));
  const goals = lesson.goals.map(([label, done]) => ({ text: `${done ? '[x]' : '[ ]'} ${label}`, done }));
  const total = goals.reduce((n, g) => n + g.text.length, 3 * (goals.length - 1));
  let x = dock ? (view.width - total) >> 1 : 1;
  for (const g of goals) {
    plate(view, x, lay.goalsY, g.text, g.done ? DONE : WORD_GOLD);
    x += g.text.length + 3;
  }
}

function over(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks, hud: number): void {
  const r = roomOf(s);
  if (r === undefined || view.height < 8) return;
  const w = view.width;
  const h = view.height;
  // No clock in the training room.
  if (hud > 0 && !richHud(view)) view.text((w >> 1) - 1, 0, '--', { fg: WORD_INK, bg: WORD_BACK, attrs: Attr.Bold });
  let top = hudTop(w, h);
  const lay = panelLayout(w, h, r);
  if (r.lesson > 0) {
    drawLesson(view, s, r, lay, ctx, inks);
    // Beside a dock with room at its side the rest starts where the dock does.
    if (!lay.dock || lay.box.x < 13) top += lay.box.h + (lay.box.y - top);
  }
  const hover = s.hover[ctx.player] ?? -1;
  // A lesson leads on with Enter; in the free room the button is only one way to the menu.
  panelActs(r).forEach(([, label, key], i) => button(view, lay.buttons[i]!, label, r.lesson > 0 && i === 0, hover === lay.buttons[i]!.id, inks, key));
  if (r.recording === 1) {
    const sec = (n: number): string => `${Math.trunc(n / SIM_HZ)}.${Math.trunc(((n % SIM_HZ) * 10) / SIM_HZ)}`;
    plate(view, 1, top, ` REC ${sec(r.recLen)}s of ${sec(REC_MAX)}s: your keys move the dummy (P, Stop) `, WORD_WARM);
  } else if (r.lesson === 0 && r.dummy === 5) plate(view, 1, top, ' PLAYBACK ', WORD_WARM);
  // The Brace note, the input history (narrow views), the frame data: at the foot of a small view; in
  // a large one, where the bread and the feet are there, in the sky.
  const sky = hudTop(w, h) >= 7;
  let y = !sky ? h - 1 : r.lesson > 0 ? lay.box.y + lay.box.h : top + 1;
  const foot = (text: string, color: Color): void => {
    if (sky) centred(view, y++, text, inks, color, true);
    else for (const line of wrap(text, w - 2).reverse()) plate(view, 0, y--, ` ${line} `, color);
  };
  const readout = (r.show & Show.FRAMES) !== 0 ? frameReadout(r) : undefined;
  if (readout !== undefined) {
    const [table, last] = readout;
    if (sky) foot(table, WORD_INK);
    foot(last, WORD_GOLD);
    if (!sky) foot(table, WORD_INK);
  }
  const brace = braceText(r);
  if (brace !== '' && ((r.show & Show.FRAMES) !== 0 || r.lesson > 0)) foot(brace, r.brKind === BraceNote.PERFECT ? WORD_GOLD : WORD_WARM);
  if ((r.show & Show.INPUTS) !== 0 && r.histN > 0) {
    const entries = Array.from({ length: r.histN }, (_, i) => [inputText(r.hist[i]!), r.histT[i]!] as const);
    // Nothing to show before the first key.
    if (entries.every(([text]) => text === '.')) return;
    if (w >= 100 && h >= 30) {
      // A column at the right, newest on top.
      const x = w - 11;
      plate(view, x, top + 1, ' INPUTS   ', WORD_GOLD, 10);
      entries.forEach(([text, t], i) => plate(view, x, top + 2 + i, ` ${text.padEnd(6)}${String(t).padStart(2)} `, WORD_INK, 10));
    } else {
      let line = 'Inputs';
      for (const [text, t] of entries) {
        const next = ` ${text}:${t}`;
        if (line.length + next.length > w - 2) break;
        line += next;
      }
      foot(line, WORD_INK);
    }
  }
}

function drawCard(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): boolean {
  const r = roomOf(s);
  if (r === undefined) return false;
  const items = cardItems(r);
  const lay = roomCardLayout(view.width, view.height, items.length);
  const lesson = r.lesson > 0 && r.lesson < LESSON_DONE;
  const base = card(view, lay.box, lesson ? 'HOW TO PLAY' : 'TRAINING', inks, ctx);
  const hover = s.hover[ctx.player] ?? -1;
  lay.items.forEach((spot, i) => {
    const item = items[i]!;
    const on = r.card === i;
    const [label, value] = itemLabel(r, item);
    const style: Style = on ? { fg: inks.selFg, bg: inks.selBg, attrs: Attr.Bold | (inks.mono ? Attr.Inverse : 0) } : { ...base, attrs: hover === spot.id ? Attr.Bold : 0 };
    view.fill(rect(spot.x, spot.y, spot.w, 1), style, ' ');
    view.text(spot.x, spot.y, `${on ? '>' : ' '} ${label}`, style, spot.w);
    if (value !== '') {
      const text = valueText(item, value);
      view.text(spot.x + spot.w - text.length - 1, spot.y, text, style, text.length);
    }
  });
  return true;
}

export const TRAINING_VIEW: ModeView = Object.freeze({ paint, over, card: drawCard });
