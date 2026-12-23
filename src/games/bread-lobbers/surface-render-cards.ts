/**
 * Bread Lobbers' cards: the match setup, the pause, the breads and what each does, and the end of a
 * round. Each is a title in large letters over the picture, which steps back, and one small panel
 * with one thing to press. Terminals without half blocks get the same panel in a frame.
 */

import type { Color, Rect, Style } from '../../engine/contracts/index.js';
import { Attr, borderFor } from '../../engine/contracts/index.js';
import { matchOver, setupEditable, setupMinDucks } from './module-state.js';
import { FONT_5, FONT_7, blend, easeOut, easeOutBack, fitScale, textWidth, Pix } from '../../engine/util/pixkit.js';
import { MATCH_ROUNDS, NEXT_DELAY, SIM_HZ, WEAPONS } from './rules.js';
import { DUCK_LARGE, DUCK_MEDIUM, paintBread, paintDuckSprite } from './sprites.js';
import { breadsLayout, buttonRows, cardLayout, overLayout, pauseLayout, setupLayout, type CardLayout, type SetupLayout } from './surface-layout.js';
import { BREAD_HINTS, cut, key, on, wonOf, type Frame } from './surface-render-hud.js';
import { SETUP_DUCKS, SETUP_LEVEL, SETUP_ROWS, SETUP_TIMER, TURN_CHOICES } from './types.js';

export const TITLE = 'BREAD LOBBERS';
const GO_KEY = 'Space';

/** Scratch for the little pictures that stand on a panel. */
const DUCK = new Pix(6, 6);
const BREAD = new Pix(5, 4);

// ─── Parts ───────────────────────────────────────────────────────────────────────────────────────

const ink = (f: Frame, fg: Color, attrs = 0): Style => on(f, fg, f.pal.overlay, attrs);

/** The panel behind words: a flat patch on the picture, a framed box with its title among characters. */
function panel(f: Frame, r: Rect, title: string): void {
  const { view, pal } = f;
  if (f.pixels) {
    view.fill(r, ink(f, pal.cardText), ' ');
    return;
  }
  const style = on(f, pal.border, pal.overlay);
  view.box({ x: Math.max(0, r.x - 1), y: Math.max(0, r.y - 1), width: Math.min(view.width, r.width + 2), height: r.height + 2 }, { border: borderFor('rounded', view.caps.glyphTier), style, fill: ink(f, pal.cardText), title, titleStyle: ink(f, pal.cardTitle, Attr.Bold) });
}

/** The one thing to press: its key and its word on gold. */
function button(f: Frame, r: Rect, text: string): void {
  const { view, pal } = f;
  const base = on(f, pal.onGo, pal.go, Attr.Bold, Attr.Bold | Attr.Inverse);
  view.fill(r, base, ' ');
  const y = r.y + (r.height >> 1);
  let x = r.x + Math.max(0, (r.width - GO_KEY.length - 3 - text.length) >> 1);
  x += view.text(x, y, ` ${GO_KEY} `, on(f, pal.onChip, pal.chip, 0, 0)) + 1;
  view.text(x, y, text, base);
}

/** The picture steps back behind a card. Sixteen colours cannot be dimmed: there the card brings its own dark ground. */
export function dim(f: Frame, pix: Pix): void {
  if (f.view.caps.colorDepth === '16') return;
  for (let i = 0; i < pix.data.length; i++) pix.data[i] = blend(pix.data[i]!, f.art.night, 0.55);
}

/** Large letters across the middle of the view, their top at pixel row `top`, at most `room` pixels high. */
export function headline(f: Frame, pix: Pix, text: string, top: number, room: number, dy?: (i: number) => number): void {
  const { art } = f;
  const width = pix.width - 2;
  const font = room >= 8 && fitScale(text, width, 1, FONT_7) > 0 ? FONT_7 : FONT_5;
  const scale = Math.max(1, fitScale(text, width, Math.max(1, Math.floor((room - 1) / font.height)), font));
  // Letters twice as large fill whole cells when they start on an even row: half the bytes.
  const y = scale % 2 === 0 ? top + (top & 1) : top;
  if (f.view.caps.colorDepth === '16') {
    const w = textWidth(text, font, scale) + 8;
    pix.rect((pix.width - w) / 2, y - 2, w, font.height * scale + 4, art.night);
  }
  pix.letters(text, pix.width >> 1, y, { font, scale, color: art.gold, low: art.goldLow, shadow: art.eye, align: 'center', ...(dy !== undefined ? { dy } : {}) });
}

// ─── The match setup ─────────────────────────────────────────────────────────────────────────────

/** Whether the row of seat `seat` is about a duck in this match. */
const plays = (f: Frame, seat: number): boolean => seat < f.st.seats;

export function paintSetup(f: Frame, pix: Pix, sl: SetupLayout): void {
  headline(f, pix, TITLE, sl.titleY * 2 + 1, sl.titleRows * 2 - 2);
}

/** Pixels that stand on the card itself: the ducks of the match, and dark shapes where one could join. */
function setupDucks(f: Frame, sl: SetupLayout): void {
  const { pal, art, view } = f;
  for (let seat = 0; seat < SETUP_TIMER - SETUP_LEVEL; seat++) {
    const y = sl.rowY[SETUP_LEVEL + seat]!;
    const here = plays(f, seat);
    if (f.pixels && sl.rowY[1]! - sl.rowY[0]! >= 3) {
      const body = here ? pal.seat[seat]! : pal.track;
      const shade = here ? blend(body, art.eye, 0.24) : body;
      DUCK.fill(pal.overlay);
      paintDuckSprite(DUCK, DUCK_MEDIUM, 2, 5, { body, wing: shade, eye: here ? art.eye : body, beak: here ? art.beak : body });
      DUCK.put(view, sl.labelX, y - 1);
    } else view.text(sl.labelX, y, ` ${seat + 1} `, here ? on(f, pal.seatFg[seat]!, pal.seat[seat]!, Attr.Bold, Attr.Bold | Attr.Inverse) : ink(f, pal.cardMuted, f.mono ? Attr.Dim : 0));
  }
}

export function writeSetup(f: Frame, sl: SetupLayout): void {
  const { view, pal, st, uni } = f;
  panel(f, sl.box, TITLE);
  setupDucks(f, sl);
  const selected = (item: number, value: number): boolean => {
    if (item === SETUP_DUCKS) return value === st.seats;
    if (item === SETUP_TIMER) return TURN_CHOICES[value] === Math.trunc(st.turnSteps / SIM_HZ);
    return st.levels[item - SETUP_LEVEL] === value;
  };
  for (let item = SETUP_DUCKS; item < SETUP_ROWS; item++) {
    const y = sl.rowY[item]!;
    const editable = setupEditable(st, item);
    const focus = editable && st.setupRow === item;
    const seat = item - SETUP_LEVEL;
    const isDuck = item !== SETUP_DUCKS && item !== SETUP_TIMER;
    const label = ink(f, focus ? pal.cardTitle : pal.cardText, focus ? Attr.Bold : 0);
    if (isDuck) {
      if (!plays(f, seat)) continue;
      // A row without choices has all of its room for the name.
      const room = (editable ? sl.less[item]!.x : sl.box.x + sl.box.width - 1) - (sl.labelX + 7);
      view.text(sl.labelX + 7, y, cut(f, f.names[seat]!, room), label);
      if (!editable) continue;
    } else view.text(sl.labelX, y, item === SETUP_DUCKS ? 'Ducks' : 'Turn', label);
    const chips = sl.chips.filter((c) => c.item === item && (editable || selected(item, c.value)) && (item !== SETUP_DUCKS || c.value >= setupMinDucks(st)));
    for (const c of chips) {
      const sel = selected(item, c.value);
      view.text(c.rect.x, y, c.text, sel ? on(f, pal.onSel, pal.sel, Attr.Bold, Attr.Bold | Attr.Inverse) : ink(f, pal.cardText));
    }
    if (!focus || chips.length === 0) continue;
    // The keys that change this row stand at its ends.
    const end = on(f, pal.onChip, pal.chip, 0, Attr.Inverse);
    view.text(sl.less[item]!.x, y, uni ? '←' : '<', end);
    view.text(sl.more[item]!.x, y, uni ? '→' : '>', end);
  }
  button(f, sl.start, 'START');
  // The keys that go from row to row stand beside the button.
  key(f, sl.moves.x, sl.moves.y, uni ? '↑ ↓' : '^ v');
}

// ─── Start of a match without a setup, pause, breads ─────────────────────────────────────────────

function paintTitle(f: Frame, pix: Pix, text: string, at: CardLayout): void {
  if (at.titleRows >= 3) headline(f, pix, text, at.titleY * 2 + 1, at.titleRows * 2 - 2);
}

const readyAt = (f: Frame): CardLayout => cardLayout(f.lay, 30, f.lay.big ? 7 : 5);

/** The start card of a match whose setup is not yours to change (LAN). */
export const paintReady = (f: Frame, pix: Pix): void => paintTitle(f, pix, TITLE, readyAt(f));

export function writeReady(f: Frame): void {
  const { box } = readyAt(f);
  panel(f, box, TITLE);
  const goal = 'Last duck on the bank wins.';
  f.view.text(box.x + ((box.width - goal.length) >> 1), box.y + 1, goal, ink(f, f.pal.cardText));
  const rows = buttonRows(f.lay);
  button(f, { x: box.x + 2, y: box.y + box.height - 1 - rows, width: box.width - 4, height: rows }, 'START');
}

export const paintPause = (f: Frame, pix: Pix): void => paintTitle(f, pix, 'PAUSED', pauseLayout(f.lay));

/** A key and its word, for what is not the one thing to press. */
function choice(f: Frame, x: number, y: number, k: string, word: string): void {
  f.view.text(x + key(f, x, y, k) + 1, y, word, ink(f, f.pal.cardText));
}

export function writePause(f: Frame): void {
  const at = pauseLayout(f.lay);
  panel(f, at.box, 'PAUSED');
  choice(f, at.goOn.x + 3, at.goOn.y, 'P', 'Go on');
  choice(f, at.breads.x + 3, at.breads.y, 'H', 'Breads');
}

/** The breads: a row each, two where there is room for their pictures. */
const breadsAt = (f: Frame): ReturnType<typeof breadsLayout> => breadsLayout(f.lay, f.pixels);

export const paintBreads = (f: Frame, pix: Pix): void => paintTitle(f, pix, 'BREADS', breadsAt(f));

export function writeBreads(f: Frame): void {
  const { view, pal, art } = f;
  const { box, step, nameX, back } = breadsAt(f);
  panel(f, box, 'BREADS');
  WEAPONS.forEach((w, i) => {
    const y = box.y + 1 + i * step;
    key(f, box.x + 1, y, String(i + 1));
    view.text(box.x + nameX, y, w.name, ink(f, pal.cardTitle, Attr.Bold));
    view.text(box.x + nameX + 16, y, BREAD_HINTS[i]!, ink(f, pal.cardText));
    if (nameX < 8) return;
    BREAD.fill(pal.overlay);
    paintBread(BREAD, i, 2.5, 2, false, art);
    BREAD.put(view, box.x + 5, y);
  });
  button(f, back, 'BACK');
}

// ─── The end of a round ──────────────────────────────────────────────────────────────────────────

const overText = (f: Frame): string => (f.st.winner < 0 ? 'A DRAW' : f.st.winner === f.you ? 'YOU WIN!' : `${f.names[f.st.winner]!.toUpperCase()} WINS`);

/** The winner in large letters, unless the name is too long for the smallest of them. */
const overFits = (f: Frame): boolean => fitScale(overText(f), f.lay.cols - 2, 1, FONT_5) > 0;

/** What the round means: how far the match goes, or whose it is. */
function overLine(f: Frame): string {
  const { st, you } = f;
  if (matchOver(st)) return st.winner === you ? 'The match is yours!' : `${cut(f, f.names[st.winner]!, 24)} wins the match`;
  return f.lay.cols >= 40 && st.pausable ? `Round ${st.round + 1}, first to ${MATCH_ROUNDS}` : '';
}

/** The rounds each has won: names as long as the panel lets them be. */
function overTally(f: Frame): { readonly parts: readonly { readonly name: string; readonly won: string }[]; readonly width: number } {
  const parts = f.names.map((name, i) => ({ name, won: wonOf(f, f.st.wins[i]!) }));
  const widthAt = (most: number): number => parts.reduce((w, p) => w + Math.min(most, p.name.length) + 1 + p.won.length + 3, -3);
  let most = Math.max(...f.names.map((n) => n.length));
  while (most > 3 && widthAt(most) > f.lay.cols - 4) most--;
  return { parts: parts.map((p) => ({ ...p, name: cut(f, p.name, most) })), width: widthAt(most) };
}

export const overAt = (f: Frame): ReturnType<typeof overLayout> => overLayout(f.lay, Math.max(overTally(f).width, overLine(f).length) + 4);

export function paintOver(f: Frame, pix: Pix): void {
  const { st, pal, art, still } = f;
  const at = overAt(f);
  const t = st.overFrames - NEXT_DELAY;
  const come = still ? 1 : easeOut((t + 1) / 8);
  const top = Math.max(0, at.titleY * 2 - 3);
  const height = at.box.y * 2 - top;
  // A dark band opens across the picture, so the name stands clear of it.
  pix.rect(0, top + (height * (1 - come)) / 2, pix.width, height * come, art.night);
  if (come < 0.9) return;
  // Where nobody stands under the words, they stand in the middle of the band.
  if (overFits(f)) headline(f, pix, overText(f), at.titleY * 2 + 1 + (st.winner < 0 ? at.duckRows : 0), at.titleRows * 2 - 2, (i) => (still ? 0 : (1 - easeOutBack((t - 5 - i) / 9)) * (f.lay.big ? -8 : -4)));
  if (at.duckRows === 0 || st.winner < 0) return;
  // The winner hops a few times on a little sand, against a round of sky: ducks may be dark.
  const foot = at.box.y * 2 - 3;
  const hop = still || t >= 54 ? 0 : Math.abs(Math.sin((t / 54) * Math.PI * 4)) * (1 - t / 54) * 5;
  pix.ellipse((pix.width >> 1) + 1, foot - 6, 11, 8, art.sky[0]!);
  pix.ellipse(pix.width >> 1, foot + 1, 12, 1.4, art.sand);
  const body = pal.seat[st.winner]!;
  paintDuckSprite(pix, DUCK_LARGE, pix.width >> 1, foot - hop, { body, wing: blend(body, art.eye, 0.24), eye: art.eye, beak: art.beak }, { zoom: 2 });
}

export function writeOver(f: Frame): void {
  const { view, pal, st, you } = f;
  const at = overAt(f);
  const last = matchOver(st);
  // The way back to the setup is the one way on after the last round: no second one then.
  const box = last ? { ...at.box, height: at.box.height - 2 } : at.box;
  const centred = (y: number, text: string, style: Style): void => void view.text(Math.max(0, (view.width - text.length) >> 1), y, text, style);
  if (f.pixels && !overFits(f)) centred(at.titleY + (at.titleRows >> 1), cut(f, overText(f), view.width - 2), on(f, f.art.gold, f.art.night, Attr.Bold));
  panel(f, box, cut(f, overText(f), box.width - 4));
  centred(box.y + 1, overLine(f), ink(f, last ? pal.cardTitle : pal.cardText, last ? Attr.Bold : 0));
  const tally = overTally(f);
  let x = Math.max(0, (view.width - tally.width) >> 1);
  tally.parts.forEach(({ name, won }, i) => {
    x += view.text(x, box.y + 2, `${name} `, ink(f, pal.seatText[i]!, i === you ? Attr.Bold : 0));
    x += view.text(x, box.y + 2, won, ink(f, pal.cardTitle, Attr.Bold)) + 3;
  });
  button(f, at.next, last ? 'NEW MATCH' : 'NEXT ROUND');
  if (!last && st.pausable) choice(f, at.setup.x + 1, at.setup.y, 'S', 'Setup');
}

/** The setup's layout for this view, when it can be shown. */
export const setupFor = (f: Frame): SetupLayout | undefined => setupLayout(f.lay.cols, f.lay.rows);
