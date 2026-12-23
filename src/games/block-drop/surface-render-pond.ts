/**
 * The pond itself: water, sediment, the falling pebble, its landing marks, evaporating rows,
 * bubbles, a hard drop's wake, and the freeze that spreads when the pond fills.
 *
 * Two painters share one cell model:
 * - **Half blocks** (G1+, colour): every cell is `s × s` pixels. The water darkens with depth and
 *   carries slow ripple dashes; sediment is flat sand tinted by the pebble that settled there, with a
 *   speck of grit; the falling pebble is one rounded shape with no seams between its cells, a light
 *   top edge and a darker underside; the landing marks are dashes under the pebble's footprint only.
 * - **Glyph cells** (ASCII terminals, monochrome): coloured cells with marks; in monochrome the marks
 *   alone (`KIND_MARKS` for the pebble, `▒`/`:` for sediment, `_` for the landing marks).
 */

import type { Color, Surface } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, legibleOn, mix } from '../../engine/contracts/index.js';
import { GLINT_FRAMES, WAKE_FRAMES, freezeRadius, type Bubble, type Glint, type Phase, type Wake } from './module-state.js';
import { ART, KIND_MARKS, WATER_STEPS, type BlockDropPalette } from './palette.js';
import { CLEAR_FRAMES, POND_H, POND_W, cellsOf, landingY, type PondRules, type Pt } from './rules.js';
import { cellRect, type PondLayout } from './surface-layout.js';

/** What the pond painter reads (a slice of the game state plus the cosmetic clock). */
export interface PondScene {
  readonly rules: PondRules;
  readonly camRow: number;
  readonly phase: Phase;
  readonly overFrames: number;
  readonly overAt: Pt | null;
  readonly bubbles: readonly Bubble[];
  readonly glint: Glint | null;
  readonly wake: Wake | null;
  /** Cosmetic clock for the ripples (0 under reduced motion). */
  readonly timeMs: number;
  /** No wake and no bubbles. */
  readonly reduced: boolean;
}

const ACTIVE = 1;
const MARK = 2;

/** Per-cell flags for the falling pebble (ACTIVE) and its landing marks (MARK), and the pebble's kind. */
function pieceMap(r: PondRules, phase: Phase): { readonly flags: Uint8Array; readonly kind: number } {
  const flags = new Uint8Array(POND_W * POND_H);
  const p = r.piece;
  if (p === null) return { flags, kind: -1 };
  const cells = cellsOf(p);
  for (const c of cells) if (c.y >= 0 && c.y < POND_H) flags[c.y * POND_W + c.x]! |= ACTIVE;
  if (phase !== 'over' && r.clearing.length === 0) {
    const land = landingY(r.board, p);
    if (land > p.y) {
      const foot = cellsOf({ ...p, y: land });
      const inFoot = (x: number, y: number): boolean => foot.some((c) => c.x === x && c.y === y);
      for (const c of foot) {
        if (c.y < 0 || c.y >= POND_H || inFoot(c.x, c.y + 1)) continue;
        if ((flags[c.y * POND_W + c.x]! & ACTIVE) === 0) flags[c.y * POND_W + c.x]! |= MARK;
      }
    }
  }
  return { flags, kind: p.kind };
}

/** True when cell (x, y) of the evaporating rows is already gone at `k` (0..1): a scattered fade. */
function evaporated(x: number, y: number, k: number): boolean {
  return ((x * 7 + y * 13) % 10) / 10 < k * 1.15 - 0.1;
}

/** Paints the pond into `lay.pond`. */
export function paintPond(view: Surface, lay: PondLayout, scene: PondScene, pal: BlockDropPalette, half: boolean, mono: boolean): void {
  if (half) paintPixels(view, lay, scene, pal);
  else paintGlyphs(view, lay, scene, pal, mono);
}

function waterRow(pal: BlockDropPalette, pondRow: number): Color {
  const i = Math.max(0, Math.min(WATER_STEPS - 1, Math.floor((pondRow / POND_H) * WATER_STEPS)));
  return pal.water[i]!;
}

/** Frost state of a cell when the pond is full: 0 open, 1 frozen, 2 the freeze's edge. */
function frostAt(scene: PondScene, x: number, y: number): number {
  if (scene.phase !== 'over' || scene.overAt === null) return 0;
  const rad = freezeRadius(scene.overFrames);
  const d = Math.hypot(x - scene.overAt.x, y - scene.overAt.y);
  if (d > rad) return 0;
  return d > rad - 1.2 ? 2 : 1;
}

function glinting(glint: Glint | null, x: number, y: number): number {
  if (glint === null) return 0;
  return glint.cells.some((c) => c.x === x && c.y === y) ? glint.life / GLINT_FRAMES : 0;
}

// ─── Half-block painter ──────────────────────────────────────────────────────────────────────────

function paintPixels(view: Surface, lay: PondLayout, scene: PondScene, pal: BlockDropPalette): void {
  const p = lay.pond;
  const s = lay.cw;
  const ch = lay.chHalf;
  const top = p.y * 2;
  const r = scene.rules;
  const cam = scene.camRow;
  const rows = Math.min(lay.visH, POND_H - cam);
  const { flags, kind } = pieceMap(r, scene.phase);
  const clearing = new Set(r.clearing);
  const k = r.clearing.length > 0 ? r.clearAge / CLEAR_FRAMES : 0;
  const cellPx = (x: number, y: number) => ({ x: p.x + x * s, y: top + (y - cam) * ch, width: s, height: ch });

  // Water, darkening with depth, and slow ripple dashes on every other row.
  for (let yy = 0; yy < rows * ch; yy++) view.fillPixels({ x: p.x, y: top + yy, width: p.width, height: 1 }, waterRow(pal, cam + yy / ch));
  if (s >= 2) {
    const phase = Math.floor(scene.timeMs / 700);
    for (let y = cam; y < cam + rows; y++) {
      if (y % 3 !== 1) continue;
      const py = top + (y - cam) * ch + (ch >> 1);
      for (let x = 0; x < p.width; x++) if ((x + y * 5 + phase) % 11 < 3) view.plot(p.x + x, py, mix(waterRow(pal, y), pal.ripple, 0.4));
    }
  }

  // A hard drop's wake: a fading streak down the columns the pebble fell through.
  const w = scene.wake;
  if (w !== null && !scene.reduced) {
    const a = (0.4 * w.life) / WAKE_FRAMES;
    for (const x of w.cols) {
      for (let y = Math.max(cam, w.fromY); y < Math.min(w.toY, cam + rows); y++) {
        const c = cellPx(x, y);
        const sw = Math.max(1, s >> 1);
        view.fillPixels({ x: c.x + ((s - sw) >> 1), y: c.y, width: sw, height: c.height }, mix(waterRow(pal, y), pal.kind[w.kind]!, a));
      }
    }
  }

  for (let y = cam; y < cam + rows; y++) {
    for (let x = 0; x < POND_W; x++) {
      const v = r.board[y * POND_W + x]!;
      const f = flags[y * POND_W + x]!;
      const frost = frostAt(scene, x, y);
      const c = cellPx(x, y);
      if ((f & ACTIVE) !== 0) continue; // drawn below, as one shape
      if (v === 0) {
        if (frost === 1) {
          view.fillPixels(c, pal.frozen);
          // Frost crystals: a pale glint in some of the frozen water.
          const h = (x * 13 + y * 7) % 5;
          if (s >= 2 && h < 2) view.plot(c.x + ((x + y) % s), c.y + (h % ch), mix(pal.frozen, pal.ice, 0.6));
        } else if (frost === 2) view.fillPixels(c, mix(pal.frozen, pal.ice, 0.5));
        if ((f & MARK) !== 0) {
          // Landing marks: a dashed line along the bottom of the footprint.
          if (ch === 1) view.plot(c.x, c.y, mix(waterRow(pal, y), pal.marks, 0.55));
          else if (s < 4) view.fillPixels({ x: c.x, y: c.y + ch - 1, width: s, height: 1 }, mix(waterRow(pal, y), pal.marks, 0.8));
          else for (let dx = 0; dx < s; dx++) if ((x * s + dx) % 2 === 1) view.plot(c.x + dx, c.y + ch - 1, pal.marks);
        }
        continue;
      }
      const kd = v - 1;
      let color = pal.silt[kd]![y]!;
      if (clearing.has(y)) {
        if (evaporated(x, y, k)) continue;
        color = mix(color, pal.foam, 0.35 + 0.5 * k);
      } else if (frost === 1) {
        color = mix(pal.ice, pal.iceDeep, y / (POND_H - 1));
      } else if (frost === 2) {
        color = pal.foam;
      } else {
        const g = glinting(scene.glint, x, y);
        if (g > 0) color = mix(color, pal.foam, 0.55 * g);
      }
      view.fillPixels(c, color);
      if (s >= 2 && frost === 0 && !clearing.has(y)) {
        const h = (x * 31 + y * 17) & 63;
        view.plot(c.x + (h % s), c.y + ((h >> 3) % ch), mix(color, pal.speck, 0.55));
      }
    }
  }

  // The falling pebble: one shape with no seams; from scale 4 up, light along its top, darker
  // underneath, its outer corners rounded.
  if (kind >= 0 && r.piece !== null) {
    const on = (x: number, y: number): boolean => x >= 0 && x < POND_W && y >= 0 && y < POND_H && (flags[y * POND_W + x]! & ACTIVE) !== 0;
    for (const cell of cellsOf(r.piece)) {
      const { x, y } = cell;
      if (y < cam || y >= cam + rows) continue;
      const frost = frostAt(scene, x, y);
      const body = frost === 1 ? pal.ice : frost === 2 ? pal.foam : pal.kind[kind]!;
      const c = cellPx(x, y);
      view.fillPixels(c, body);
      if (s < 4 || frost !== 0) continue;
      if (!on(x, y - 1)) view.fillPixels({ x: c.x, y: c.y, width: s, height: 1 }, pal.sheen[kind]!);
      if (!on(x, y + 1)) view.fillPixels({ x: c.x, y: c.y + ch - 1, width: s, height: 1 }, pal.shade[kind]!);
      // Round the outer corners: a corner pixel goes back to water where neither neighbour continues.
      const water = waterRow(pal, y);
      if (!on(x - 1, y) && !on(x, y - 1)) view.plot(c.x, c.y, water);
      if (!on(x + 1, y) && !on(x, y - 1)) view.plot(c.x + s - 1, c.y, water);
      if (!on(x - 1, y) && !on(x, y + 1)) view.plot(c.x, c.y + ch - 1, water);
      if (!on(x + 1, y) && !on(x, y + 1)) view.plot(c.x + s - 1, c.y + ch - 1, water);
    }
  }

  // Bubbles from the evaporating rows.
  for (const b of scene.reduced ? [] : scene.bubbles) {
    const px = p.x + Math.floor(b.x * s);
    const py = top + Math.floor((b.y - cam) * ch);
    if (px < p.x || px >= p.x + p.width || py < top || py >= top + rows * ch) continue;
    view.plot(px, py, mix(pal.kind[b.kind]!, pal.foam, 0.65 - 0.4 * (1 - b.life / b.max)));
  }
}

// ─── Glyph painter ───────────────────────────────────────────────────────────────────────────────

function paintGlyphs(view: Surface, lay: PondLayout, scene: PondScene, pal: BlockDropPalette, mono: boolean): void {
  const r = scene.rules;
  const cam = scene.camRow;
  const rows = Math.min(lay.visH, POND_H - cam);
  const { flags, kind } = pieceMap(r, scene.phase);
  const clearing = new Set(r.clearing);
  const k = r.clearing.length > 0 ? r.clearAge / CLEAR_FRAMES : 0;
  const g1 = view.caps.glyphTier >= 1;
  const fillCell = (x: number, y: number, mark: string, fg: Color | undefined, bg: Color | undefined): void => {
    const c = cellRect(lay, x, y, cam);
    for (let dy = 0; dy < c.height; dy++) {
      for (let dx = 0; dx < c.width; dx++) {
        const ch = mark.length === 1 ? mark : mark[dx % 2]!;
        view.set(c.x + dx, c.y + dy, ch, mono ? {} : { ...(fg !== undefined ? { fg } : {}), ...(bg !== undefined ? { bg } : {}) });
      }
    }
  };
  for (let y = cam; y < cam + rows; y++) {
    for (let x = 0; x < POND_W; x++) {
      const v = r.board[y * POND_W + x]!;
      const f = flags[y * POND_W + x]!;
      const frost = frostAt(scene, x, y);
      const water = frost === 1 ? pal.frozen : frost === 2 ? mix(pal.frozen, pal.ice, 0.5) : waterRow(pal, y);
      if ((f & ACTIVE) !== 0) {
        const body = frost !== 0 ? pal.ice : pal.kind[kind]!;
        fillCell(x, y, mono ? KIND_MARKS[kind]! : lay.cw === 1 ? ' ' : KIND_MARKS[kind]!, frost !== 0 ? legibleOn(pal.iceDeep, pal.ice, MIN_GLYPH_CONTRAST, [pal.speck]) : pal.ink[kind]!, body);
        continue;
      }
      if (v === 0) {
        if ((f & MARK) !== 0) fillCell(x, y, '_', legibleOn(pal.marks, water, MIN_GLYPH_CONTRAST, [pal.foam]), water);
        else fillCell(x, y, ' ', undefined, water);
        continue;
      }
      if (clearing.has(y)) {
        if (evaporated(x, y, k)) fillCell(x, y, ' ', undefined, water);
        else fillCell(x, y, mono ? '~' : ' ', undefined, mix(pal.silt[v - 1]![y]!, pal.foam, 0.35 + 0.5 * k));
        continue;
      }
      const color = frost === 1 ? mix(pal.ice, pal.iceDeep, y / (POND_H - 1)) : frost === 2 ? pal.foam : mix(pal.silt[v - 1]![y]!, pal.foam, 0.55 * glinting(scene.glint, x, y));
      fillCell(x, y, mono ? (g1 ? '▒' : ':') : ' ', undefined, color);
    }
  }
  const p = lay.pond;
  for (const b of scene.reduced ? [] : scene.bubbles) {
    const c = cellRect(lay, Math.floor(b.x), Math.floor(b.y), cam);
    const bx = c.x + Math.min(c.width - 1, Math.floor((b.x % 1) * c.width));
    if (b.y < cam || bx < p.x || bx >= p.x + p.width || c.y < p.y || c.y >= p.y + p.height) continue;
    const under = view.cellAt(bx, c.y)?.bg ?? pal.water[0]!;
    view.set(bx, c.y, 'o', mono ? {} : { fg: legibleOn(pal.foam, under, MIN_TEXT_CONTRAST, [ART.white, ART.black]), bg: under });
  }
}
