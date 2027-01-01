/**
 * An invariant checker for surface storage (contracts/surface.ts "Invariants every writer keeps").
 *
 * Used by the surface's own fuzz tests, by presenter replay tests that want to know a frame was
 * well formed before blaming the encoder, and by `sudocade doctor`-style debug builds. It reads only
 * the public `SurfaceStorage`, so it works on any implementation of the layout.
 */

import { TRANSPARENT } from '../contracts/color.js';
import {
  CELL_WORDS,
  CellWord,
  GLYPH_CONTINUATION,
  META_CONTINUATION,
  META_WIDE,
  UNDERLINE_MASK,
  graphemeIdOf,
  isGraphemeRef,
  type SurfaceStorage,
} from '../contracts/surface.js';

/** One broken invariant, with the root cell it was found at. */
export interface SurfaceViolation {
  readonly x: number;
  readonly y: number;
  readonly rule: 'wide-pair' | 'pair-style' | 'control' | 'transparent' | 'underline' | 'reserved-bits' | 'grapheme' | 'glyph';
  readonly detail: string;
}

/** Every invariant violation in `storage` (at most `limit`, default 50). Empty means well formed. */
export function checkSurfaceInvariants(storage: SurfaceStorage, limit = 50): SurfaceViolation[] {
  const out: SurfaceViolation[] = [];
  const { width, height, cells } = storage;
  const report = (x: number, y: number, rule: SurfaceViolation['rule'], detail: string): boolean => {
    out.push({ x, y, rule, detail });
    return out.length >= limit;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * CELL_WORDS;
      const g = cells[off + CellWord.Glyph]!;
      const fg = cells[off + CellWord.Fg]!;
      const bg = cells[off + CellWord.Bg]!;
      const ul = cells[off + CellWord.Underline]!;
      const meta = cells[off + CellWord.Meta]!;
      const wide = (meta & META_WIDE) !== 0;
      const cont = (meta & META_CONTINUATION) !== 0;
      if (wide && cont && report(x, y, 'wide-pair', 'cell is both WIDE and CONT')) return out;
      if (wide) {
        const next = x + 1 < width ? cells[off + CELL_WORDS + CellWord.Meta]! : 0;
        if ((next & META_CONTINUATION) === 0 && report(x, y, 'wide-pair', 'WIDE lead without a CONT cell after it')) return out;
      }
      if (cont) {
        const prev = x > 0 ? cells[off - CELL_WORDS + CellWord.Meta]! : 0;
        if ((prev & META_WIDE) === 0 && report(x, y, 'wide-pair', 'CONT cell without a WIDE lead before it')) return out;
        if ((prev & META_WIDE) !== 0) {
          const lead = off - CELL_WORDS;
          const differs =
            cells[lead + CellWord.Fg] !== fg ||
            cells[lead + CellWord.Bg] !== bg ||
            cells[lead + CellWord.Underline] !== ul ||
            ((prev ^ meta) & ~(META_WIDE | META_CONTINUATION)) !== 0;
          if (differs && report(x, y, 'pair-style', 'CONT cell styled unlike its WIDE lead')) return out;
        }
        if (g !== GLYPH_CONTINUATION && report(x, y, 'glyph', `CONT cell holds glyph 0x${g.toString(16)}`)) return out;
      } else if (isGraphemeRef(g)) {
        if (storage.graphemes.get(graphemeIdOf(g)) === '' && report(x, y, 'grapheme', `unknown grapheme id ${graphemeIdOf(g)}`)) return out;
      } else if ((g < 0x20 || (g >= 0x7f && g < 0xa0)) && report(x, y, 'control', `control code point 0x${g.toString(16)}`)) return out;
      else if (g > 0x10ffff && report(x, y, 'glyph', `invalid code point 0x${g.toString(16)}`)) return out;
      if ((fg === TRANSPARENT || bg === TRANSPARENT || ul === TRANSPARENT) && report(x, y, 'transparent', 'TRANSPARENT stored in a cell')) return out;
      if ((meta & UNDERLINE_MASK) === 0 && ul !== 0 && report(x, y, 'underline', 'underline colour set without an underline style')) return out;
      if ((meta & 0xc000) !== 0 && report(x, y, 'reserved-bits', 'META bits 14..15 set')) return out;
    }
  }
  return out;
}
