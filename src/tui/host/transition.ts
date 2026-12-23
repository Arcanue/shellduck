/**
 * The ripple between two screens. The root keeps the cells of the old screen; while the ripple runs
 * the new one is painted as usual, and each frame is presented with the old cells laid over whatever
 * the wave has not reached yet. Each cell changes once as the wave passes, so a whole-screen change costs
 * about one repaint, spread over the frames (a slide would send the whole screen every frame).
 *
 * The wavefront is a band of lighter water: old cells just outside it are refracted (sampled a
 * column or two off), new cells just inside it glow and settle.
 */

import { CELL_WORDS, CellWord, ColorKind, GLYPH_SPACE, META_CONTINUATION, META_WIDE, META_WIDTH_MASK, colorKind, type Color, type Surface } from '../../engine/contracts/index.js';
import type { ScreenTransition } from '../../hub/contracts/index.js';
import { blend } from '../pixel/painter.js';
import { easeInOut, easeOut } from '../pixel/ease.js';
import { storageOf } from './paint.js';

/** How long a ripple takes. */
export const TRANSITION_MS = 340;
/** Width of the lit band, in pixels (a cell is one pixel wide and two high). */
const BAND = 9;

/** A running transition. */
export interface RunningTransition {
  readonly spec: ScreenTransition;
  /** The old screen's cells. */
  readonly from: Uint32Array;
  /** The storage generation `from` was taken at (its grapheme ids mean nothing in another). */
  readonly generation: number;
  readonly width: number;
  readonly height: number;
  readonly start: number;
  readonly ms: number;
}

/**
 * Keeps the cells `target` shows now; undefined when it has no storage to copy. A ripple that is
 * still running (`running`) is kept the way it looks at this moment, so a quick second step does not
 * jump back to a whole screen first.
 */
export function startTransition(target: Surface | undefined, spec: ScreenTransition, now: number, running: RunningTransition | undefined, wave: Color): RunningTransition | undefined {
  const st = target === undefined ? undefined : storageOf(target);
  if (target === undefined || st === undefined || st.width === 0 || st.height === 0) return undefined;
  const undo = running === undefined ? undefined : applyTransition(target, running, now, wave);
  const from = st.cells.slice(0, st.width * st.height * CELL_WORDS);
  undo?.();
  return { spec, from, generation: st.graphemes.generation, width: st.width, height: st.height, start: now, ms: Math.max(1, spec.ms ?? TRANSITION_MS) };
}

/** The cells the ripple covered in the frame being presented (reused; one ripple at a time). */
let under = new Uint32Array(0);
const nothing = (): void => undefined;

const lit = (c: Color, wave: Color, k: number): Color => (colorKind(c) === ColorKind.Rgb ? blend(c, wave, k) : c);

/** Lays the old screen over the part of `target` the wave has not reached at `now`; returns what takes it off again. */
export function applyTransition(target: Surface, tr: RunningTransition, now: number, wave: Color): () => void {
  const st = storageOf(target);
  if (st === undefined || st.width !== tr.width || st.height !== tr.height || st.graphemes.generation !== tr.generation) return nothing;
  const n = st.width * st.height * CELL_WORDS;
  if (under.length < n) under = new Uint32Array(n);
  under.set(st.cells.subarray(0, n));
  const w = tr.width;
  const h = tr.height;
  const ox = (tr.spec.origin?.x ?? w / 2) + 0.5;
  const oy = ((tr.spec.origin?.y ?? h / 2) + 0.5) * 2;
  const far = Math.hypot(Math.max(ox, w - ox), Math.max(oy, h * 2 - oy)) + BAND;
  const p = Math.max(0, Math.min(1, (now - tr.start) / tr.ms));
  const open = tr.spec.kind === 'open';
  const radius = open ? easeInOut(p) * far : (1 - easeOut(p)) * far;
  const cells = st.cells;
  const from = tr.from;
  for (let y = tr.spec.keep ?? 0; y < h; y++) {
    const dy = 2 * y + 1 - oy;
    let off = y * w * CELL_WORDS;
    for (let x = 0; x < w; x++, off += CELL_WORDS) {
      const d = Math.hypot(x + 0.5 - ox, dy);
      // `into` > 0: the new screen, that many pixels behind the wave.
      const into = open ? radius - d : d - radius;
      if (into >= BAND) continue;
      if (into >= 0) {
        const k = 0.42 * (1 - into / BAND);
        cells[off + CellWord.Fg] = lit(cells[off + CellWord.Fg]!, wave, k * 0.6);
        cells[off + CellWord.Bg] = lit(cells[off + CellWord.Bg]!, wave, k);
        continue;
      }
      let src = off;
      if (into > -BAND) {
        const shift = Math.round(1.6 * Math.sin(((into + BAND) / BAND) * Math.PI) * (x + 0.5 < ox ? -1 : 1));
        const sx = Math.max(0, Math.min(w - 1, x + shift));
        src = (y * w + sx) * CELL_WORDS;
      }
      for (let i = 0; i < CELL_WORDS; i++) cells[off + i] = from[src + i]!;
    }
    repairRow(cells, y * w * CELL_WORDS, w);
  }
  st.damage.markAll();
  return () => {
    st.cells.set(under.subarray(0, n));
    st.damage.markAll();
  };
}

/** Wide glyphs cut by the wave: an orphaned half becomes a space in its own colours. */
function repairRow(cells: Uint32Array, start: number, w: number): void {
  for (let x = 0; x < w; x++) {
    const off = start + x * CELL_WORDS;
    const meta = cells[off + CellWord.Meta]!;
    if ((meta & META_WIDTH_MASK) === 0) continue;
    const next = x + 1 < w ? cells[off + CELL_WORDS + CellWord.Meta]! : 0;
    if ((meta & META_WIDE) !== 0 && (next & META_CONTINUATION) !== 0) {
      x++;
      continue;
    }
    cells[off + CellWord.Glyph] = GLYPH_SPACE;
    cells[off + CellWord.Meta] = (meta & ~META_WIDTH_MASK) >>> 0;
  }
}
