/**
 * The pond for ASCII and monochrome terminals: one glyph (or two) per pond cell, solid things told
 * apart by shape, riders by their number. And what both painters read out of a state: how far a wake
 * has faded, how far the next reeds have sprouted, how long ago a rider went in.
 *
 * (Terminals with colour and half blocks get the picture of surface-render-pixels.ts.)
 */

import type { Style, Surface } from '../../engine/contracts/index.js';
import { Attr, pickGlyph, type TieredGlyph } from '../../engine/contracts/index.js';
import { GRID_H, GRID_W, cellIndex, type Arena } from './arena.js';
import { CLOSE_WARN, PHASE_ROUND_END, WAKE_LIFE, nextRingIn, wakeLeft, type WakeState } from './module-state.js';
import { FADE_LEVELS, type WakePalette } from './palette.js';
import type { WakeLayout } from './surface-layout.js';

/** The fade step (0 fresh … FADE_LEVELS−1 nearly gone) of a wake with `left` steps to live. */
export function fadeLevel(left: number): number {
  const quarter = WAKE_LIFE >> 2;
  if (left > quarter) return 0;
  const span = Math.ceil(quarter / (FADE_LEVELS - 1));
  return Math.max(1, FADE_LEVELS - 1 - Math.floor((left - 1) / span));
}

/** How far the next ring of reeds has sprouted: 0 (not yet) to 3 (about to close). */
export function sproutStage(s: WakeState): number {
  const left = nextRingIn(s);
  if (left <= 0 || left > CLOSE_WARN) return 0;
  return 1 + Math.min(2, Math.floor(((CLOSE_WARN - left) * 3) / CLOSE_WARN));
}

/** Whether cell (x, y) of the sprouting ring shows a sprout at `stage`. */
export function sproutAt(x: number, y: number, stage: number): boolean {
  return ((x * 3 + y * 5) & 3) < stage;
}

/** Steps since rider `i` went in, counting on through the round-end pause; -1 while afloat. */
export function splashAge(s: WakeState, i: number): number {
  const r = s.r[i]!;
  if (r.alive || r.outAt < 0) return -1;
  return s.roundStep - r.outAt + (s.phase === PHASE_ROUND_END ? s.t : 0);
}

// ─── Glyphs ──────────────────────────────────────────────────────────────────────────────────────

const WATER = 0;
const ROCK = 1;
const REEDS = 2;
const WAKE = 3;
const FADING = 4;
const SPROUT = 5;

/** Two columns per pond cell. */
const WIDE: readonly TieredGlyph[] = Object.freeze([
  { g0: '  ' },
  { g0: '##', g1: '▓▓' },
  { g0: '%%', g1: '▒▒' },
  { g0: '::', g1: '██' },
  { g0: '..', g1: '░░' },
  { g0: ',,', g1: '··' },
]);

/** One column for two stacked pond cells: solid things fill the cell, wakes show which half they are in. */
const SOLID: readonly (TieredGlyph | undefined)[] = Object.freeze([undefined, { g0: '#', g1: '▓' }, { g0: '%', g1: '▒' }]);
const WAKE_TOP: TieredGlyph = { g0: "'", g1: '▀' };
const WAKE_BOTTOM: TieredGlyph = { g0: '.', g1: '▄' };
const WAKE_BOTH: TieredGlyph = { g0: ':', g1: '█' };
const SPROUT_MARK: TieredGlyph = { g0: ',', g1: '·' };
const ARROWS: readonly TieredGlyph[] = Object.freeze([
  { g0: '^', g1: '▲' },
  { g0: '>', g1: '▶' },
  { g0: 'v', g1: '▼' },
  { g0: '<', g1: '◀' },
]);

function classOf(s: WakeState, arena: Arena, x: number, y: number, ring: number, stage: number): number {
  if (x < 0 || y < 0 || x >= GRID_W || y >= GRID_H) return ROCK;
  const i = cellIndex(x, y);
  if (arena.rock[i] !== 0) return ROCK;
  const edge = arena.edge[i]!;
  if (edge < ring) return REEDS;
  const left = wakeLeft(s, i);
  if (left > 0) return fadeLevel(left) >= FADE_LEVELS - 2 ? FADING : WAKE;
  return stage > 0 && edge < ring + 2 && sproutAt(x, y, stage) ? SPROUT : WATER;
}

/**
 * Paints the pond into `view` with glyphs. `local` is the rider drawn inverted (the player's own),
 * or -1. In colour every mark is the foam colour on water; in monochrome the terminal's own.
 */
export function paintPondGlyphs(view: Surface, lay: WakeLayout, s: WakeState, arena: Arena, pal: WakePalette, mono: boolean, local: number): void {
  const tier = view.caps.glyphTier;
  const ink: Style = mono ? {} : { fg: pal.mark, bg: pal.water };
  const faint: Style = mono ? { attrs: Attr.Dim } : { fg: pal.mark, bg: pal.water };
  const ring = s.rings * 2;
  const stage = sproutStage(s);
  view.fill(lay.board, ink, ' ');
  const riderStyle = (i: number): Style =>
    mono ? { attrs: i === local ? Attr.Bold | Attr.Inverse : Attr.Bold } : { fg: pal.onHull[i]!, bg: pal.hull[i]!, attrs: Attr.Bold };

  if (lay.k === 2) {
    for (let cy = 0; cy < lay.visH; cy++) {
      for (let cx = 0; cx < lay.visW; cx++) {
        const c = classOf(s, arena, lay.camX + cx, lay.camY + cy, ring, stage);
        if (c !== WATER) view.text(lay.board.x + cx * 2, lay.board.y + cy, pickGlyph(WIDE[c]!, tier), c === FADING ? faint : ink);
      }
    }
    for (let i = 0; i < s.riders; i++) {
      const r = s.r[i]!;
      if (!r.alive || !shown(lay, r.x, r.y)) continue;
      view.text(lay.board.x + (r.x - lay.camX) * 2, lay.board.y + r.y - lay.camY, pickGlyph(ARROWS[r.dir]!, tier) + String(i + 1), riderStyle(i));
    }
    return;
  }

  for (let row = 0; row < lay.board.height; row++) {
    for (let cx = 0; cx < lay.visW; cx++) {
      const x = lay.camX + cx;
      const y = lay.camY + row * 2;
      const top = classOf(s, arena, x, y, ring, stage);
      const bottom = row * 2 + 1 < lay.visH ? classOf(s, arena, x, y + 1, ring, stage) : WATER;
      if (top === WATER && bottom === WATER) continue;
      const solid = top === ROCK || bottom === ROCK ? ROCK : top === REEDS || bottom === REEDS ? REEDS : WATER;
      const topWake = top === WAKE || top === FADING;
      const bottomWake = bottom === WAKE || bottom === FADING;
      let glyph: TieredGlyph;
      let style = ink;
      if (solid !== WATER) glyph = SOLID[solid]!;
      else if (topWake || bottomWake) {
        glyph = topWake && bottomWake ? WAKE_BOTH : topWake ? WAKE_TOP : WAKE_BOTTOM;
        // Dim only when every wake in the cell is nearly gone.
        if ((!topWake || top === FADING) && (!bottomWake || bottom === FADING)) style = faint;
      } else glyph = SPROUT_MARK;
      view.text(lay.board.x + cx, lay.board.y + row, pickGlyph(glyph, tier), style);
    }
  }
  // Riders last, the local one on top when two share a terminal cell.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < s.riders; i++) {
      const r = s.r[i]!;
      if (!r.alive || (i === local) !== (pass === 1) || !shown(lay, r.x, r.y)) continue;
      view.text(lay.board.x + r.x - lay.camX, lay.board.y + ((r.y - lay.camY) >> 1), String(i + 1), riderStyle(i));
    }
  }
}

function shown(lay: WakeLayout, x: number, y: number): boolean {
  return x >= lay.camX && y >= lay.camY && x < lay.camX + lay.visW && y < lay.camY + lay.visH;
}
