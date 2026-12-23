/**
 * The HUD of a large window, painted into the sky over the fight: each fighter's face in a corner, a
 * thick health bar that drains towards the clock (what was just lost stays pale for a moment), the
 * rounds won, and the Bread Meter as three loaves that fill. Layout.ts `hudRows` says from which size.
 *
 * The bars are cells, not pixels: a full bar is the same row of blocks the text HUD of a small
 * window draws.
 */

import type { Surface } from '../../engine/contracts/index.js';
import { MAX_HEALTH, METER_BAR, ROUNDS_TO_WIN, SIM_HZ } from './data.js';
import { FIGHTERS } from './fighters.js';
import { hudRows } from './layout.js';
import { modeOf, type BrawlState } from './module-state.js';
import type { Canvas } from './paint.js';
import { FONT_5, c, textWidth, type Motion } from '../../engine/util/pixkit.js';
import { ORIGIN_X, SPRITE_H, Variant, sprite } from './sprites.js';
import { lettersOn } from './surface-scene.js';

const INK = c(0xffffff);
const DARK = c(0x10121c);
const GOLD = c(0xffd75e);
const GOOD = c(0x5fd07a);
const WARN = c(0xf2b33d);
const BAD = c(0xe8505a);
const LOST = c(0xf6e9d8);
const EMPTY = c(0x2a3050);
const RIM = c(0x0b0e1a);
/** The colours of the two sides, around the portraits. */
export const SIDES = [c(0xf4c531), c(0x35c2b4)] as const;

/** Cells of a portrait, and of the clock between the bars. */
const FACE_W = 13;
const CLOCK_W = 13;

/** First cell and length of a side's health bar. */
export function barSpan(width: number, side: number): { readonly x: number; readonly w: number } {
  const w = (width >> 1) - (CLOCK_W >> 1) - 1 - (FACE_W + 2);
  return { x: side === 0 ? FACE_W + 2 : width - FACE_W - 2 - w, w };
}

/** Whether a view gets this HUD: large enough, in colour, and with half blocks. */
export function richHud(view: Surface): boolean {
  return hudRows(view.width, view.height) >= 6 && view.caps.colorDepth !== 'mono' && view.caps.pixelModes.includes('half');
}

/** Everything of the HUD that is pixels: portraits, names, clock, rounds, loaves. */
export function paintHud(art: Canvas, s: BrawlState, m: Motion): void {
  const p = lettersOn(art);
  const f = s.fight;
  const w = art.width;
  const mid = w >> 1;
  const seconds = Math.min(99, Math.max(0, Math.ceil(f.timer / SIM_HZ)));
  const hot = seconds <= 10;
  // The clock beats once a second when it runs out.
  const beat = hot && !m.still && f.timer % SIM_HZ > SIM_HZ - 8 ? -1 : 0;
  p.roundRect(mid - 7, 0, 15, 12, 2, RIM);
  // The training room has no clock.
  const clock = ['training', 'lesson'].includes(modeOf(s).id) ? '--' : String(seconds).padStart(2, '0');
  p.letters(clock, mid + 1, 2 + beat, { color: hot ? BAD : INK, align: 'center' });
  for (let side = 0; side < 2; side++) {
    const me = f.p[side]!;
    const left = side === 0;
    const fx = left ? 1 : w - 1 - FACE_W;
    // The face, looking at the other one.
    p.rect(fx, 1, FACE_W, 11, SIDES[side]!);
    p.rect(fx + 1, 2, FACE_W - 2, 9, c(0x26335a));
    const img = sprite(f.who[side]!, me.hp <= 0 ? 'hit' : 'idle', 1, f.who[0] === f.who[1] && side === 1 ? Variant.ALT : Variant.COLOR);
    const top = FACE_TOP[f.who[side]!]!;
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < FACE_W - 2; x++) {
        const sx = ORIGIN_X - 4 + x;
        const color = img.data[(SPRITE_H - top + y) * img.width + sx]!;
        if (color !== 0xfe000000) p.set(left ? fx + 1 + x : fx + FACE_W - 2 - x, 2 + y, color);
      }
    }
    const bar = barSpan(w, side);
    p.rect(bar.x - 1, 1, bar.w + 2, 6, RIM);
    // Under the bar: the name, the rounds won, and the loaves.
    const name = FIGHTERS[f.who[side]!]!.name;
    const cpu = modeOf(s).cpu[side] === true || s.attract === 1;
    const tag = cpu ? 'CPU' : side === 0 ? 'YOU' : 'P2';
    // Where the rounds won would cover it the name goes: the face says who it is.
    if (textWidth(name, FONT_5) + 1 + ROUNDS_TO_WIN * 6 <= bar.w) p.letters(name, left ? bar.x : bar.x + bar.w, 8, { font: FONT_5, color: INK, shadow: DARK, align: left ? 'left' : 'right' });
    const after = textWidth(name, FONT_5) + 4;
    const room = bar.w - after - textWidth(tag, FONT_5) - ROUNDS_TO_WIN * 6 - 4;
    if (room >= 0) p.letters(tag, left ? bar.x + after : bar.x + bar.w - after, 8, { font: FONT_5, color: SIDES[side]!, shadow: DARK, align: left ? 'left' : 'right' });
    for (let i = 0; i < ROUNDS_TO_WIN; i++) {
      const x = left ? bar.x + bar.w - 4 - i * 6 : bar.x + i * 6;
      p.roundRect(x, 8, 4, 4, 1, RIM);
      p.roundRect(x, 8, 4, 4, 1, i < me.wins ? GOLD : EMPTY);
      if (i < me.wins) p.set(x + 1, 9, INK);
    }
    // The Bread Meter lies on the floor in front: three loaves, the first one furthest out.
    const bars = Math.floor(me.meter / METER_BAR);
    const fresh = m.since(`bread${side}`, bars) < 420 && bars > m.before(`bread${side}`);
    for (let i = 0; i < 3; i++) {
      const x = left ? 2 + i * (LOAF_W + 2) : w - 2 - LOAF_W - i * (LOAF_W + 2);
      loaf(p, x, art.height - LOAF_H - 1, Math.max(0, Math.min(1, (me.meter - i * METER_BAR) / METER_BAR)), fresh && i === bars - 1);
    }
  }
}

/** Rows above the feet the portrait starts, by fighter: the head fills it. */
const FACE_TOP: readonly number[] = Object.freeze([17, 18, 14, 18]);

const LOAF_W = 11;
const LOAF_H = 6;

/** A loaf, baked from the left as its share of the meter fills; a full one shines. */
function loaf(p: ReturnType<typeof lettersOn>, x: number, y: number, full: number, fresh: boolean): void {
  p.roundRect(x - 1, y - 1, LOAF_W + 2, LOAF_H + 2, 2, RIM);
  p.roundRect(x, y, LOAF_W, LOAF_H, 2, EMPTY);
  const cells = Math.floor(full * LOAF_W);
  const done = full >= 1;
  for (let i = 0; i < cells; i++) {
    const cut = i === 0 || i === LOAF_W - 1 ? 1 : 0;
    p.rect(x + i, y + cut, 1, LOAF_H - 2 * cut, fresh ? INK : done ? c(0xe8a24a) : c(0x8f6a3c));
  }
  if (done && !fresh) {
    p.rect(x + 1, y + LOAF_H - 1, LOAF_W - 2, 1, c(0xb87430));
    for (let i = 0; i < 3; i++) p.line(x + 2 + i * 3, y + 3, x + 3 + i * 3, y + 1, c(0xffdf9a));
  }
}

/** The two health bars, two rows of cells each, over the painted HUD. */
export function drawBars(view: Surface, s: BrawlState, m: Motion): void {
  const f = s.fight;
  for (let side = 0; side < 2; side++) {
    const me = f.p[side]!;
    const bar = barSpan(view.width, side);
    const filled = me.hp <= 0 ? 0 : Math.max(1, Math.round((me.hp * bar.w) / MAX_HEALTH));
    // What was lost waits a moment, then drains after it.
    const trail = m.trail(`trail${side}`, me.hp, 380, 420);
    const pale = Math.max(filled, Math.round((trail * bar.w) / MAX_HEALTH));
    const color = me.hp * 4 <= MAX_HEALTH ? BAD : me.hp * 2 <= MAX_HEALTH ? WARN : GOOD;
    for (let i = 0; i < bar.w; i++) {
      const fromClock = side === 0 ? bar.w - 1 - i : i;
      const lit = fromClock < filled;
      const style = { fg: lit ? color : INK, bg: lit ? color : fromClock < pale ? LOST : EMPTY };
      for (let r = 1; r <= 2; r++) view.set(bar.x + i, r, lit ? '█' : ' ', style);
    }
  }
}
