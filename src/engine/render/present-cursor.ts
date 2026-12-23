/**
 * Cursor movement for the presenter: where the terminal's cursor is, as far as the encoder knows,
 * and the cheapest sequence that moves it to the next cell to draw.
 *
 * Candidates, compared by byte count:
 * - `CUP` (`CSI y;x H`): absolute, always valid.
 * - Relative: `CUU`/`CUD` for rows plus `CUF`/`CUB`, `CR`, `CR`+`CUF` or `CHA` for columns.
 * - `CR LF…` to reach column 0 a few rows down (two bytes per row).
 *
 * What the encoder must never assume:
 * - **After the last column** the cursor sits in the "pending wrap" state: xterm keeps it on the
 *   last column with a flag, xterm.js one past it. Relative column moves disagree there, so the
 *   column becomes unknown and the next move uses `CR`, `CHA` or `CUP`.
 * - **After a glyph whose width terminals disagree on** (emoji, ZWJ and VS16 sequences) both the
 *   row and the column become unknown, so one terminal's opinion of a width cannot shift the rest
 *   of the frame (or wrap it onto the next row).
 * - **At the start of a frame** nothing is known: raw bytes may have moved it, and a superseded frame
 *   never reached the terminal.
 *
 * `LF` is only used to reach column 0: with the tty's ONLCR translation (libuv's raw mode keeps it)
 * a bare LF is CR LF, without it LF keeps the column, and `CR LF` is right either way. It is never
 * used on the bottom row, where it would scroll.
 */

import type { OutBuffer } from './present-out.js';
import * as presentOut from './present-out.js';

const { decimalDigits } = presentOut;

/** Bytes of `CSI n X` for a count (`CSI X` when n = 1). */
function relLen(n: number): number {
  return n === 1 ? 3 : 3 + decimalDigits(n);
}

/** Bytes of `CHA` to column x (0-based): `CSI G` for column 0, else `CSI x+1 G`. */
function chaLen(x: number): number {
  return x === 0 ? 3 : 3 + decimalDigits(x + 1);
}

/** Bytes of `CUP` to (x, y), 0-based: `CSI H`, `CSI y H` or `CSI y;x H`. */
export function cupLength(x: number, y: number): number {
  if (x === 0) return y === 0 ? 3 : 3 + decimalDigits(y + 1);
  return 4 + decimalDigits(y + 1) + decimalDigits(x + 1);
}

/** Horizontal strategies, chosen by `horizontalPlan`. */
const H_NONE = 0;
const H_CUF = 1;
const H_CUB = 2;
const H_CR = 3;
const H_CR_CUF = 4;
const H_CHA = 5;

/** The terminal cursor as the encoder tracks it. */
export class CursorTracker {
  x = 0;
  y = 0;
  rowKnown = false;
  colKnown = false;

  /** Forget everything (frame start, raw bytes, a superseded frame). */
  forget(): void {
    this.rowKnown = false;
    this.colKnown = false;
  }

  /** Records that the cursor is at (x, y) (after an absolute move). */
  at(x: number, y: number): void {
    this.x = x;
    this.y = y;
    this.rowKnown = true;
    this.colKnown = true;
  }

  /**
   * Records that a glyph of `width` columns was printed at the cursor on a row `cols` wide. Past the
   * last column the column becomes unknown (pending wrap); `trusted` false forgets the position.
   */
  advance(width: number, cols: number, trusted: boolean): void {
    if (!trusted) {
      this.forget();
      return;
    }
    this.x += width;
    if (this.x >= cols) this.colKnown = false;
  }

  /** True when the cursor is known to be exactly at (x, y). */
  isAt(x: number, y: number): boolean {
    return this.rowKnown && this.colKnown && this.x === x && this.y === y;
  }

  /** Writes the cheapest move to (x, y) and records it. Room must be reserved (≤ 32 bytes). */
  moveTo(out: OutBuffer, x: number, y: number): void {
    if (this.isAt(x, y)) return;
    const cup = cupLength(x, y);
    if (!this.rowKnown) {
      writeCup(out, x, y);
      this.at(x, y);
      return;
    }
    const dy = y - this.y;
    // Column cost after any vertical move (vertical moves keep the column).
    const hPlan = this.horizontalPlan(x);
    const hCost = horizontalCost(hPlan, this.x, x);
    let best = cup;
    let mode = 0; // 0 = CUP, 1 = relative, 2 = CR + LFs
    const rel = (dy === 0 ? 0 : relLen(dy < 0 ? -dy : dy)) + hCost;
    if (rel < best) {
      best = rel;
      mode = 1;
    }
    if (dy > 0 && x === 0) {
      const lf = (this.colKnown && this.x === 0 ? 0 : 1) + dy;
      if (lf < best) {
        best = lf;
        mode = 2;
      }
    }
    if (mode === 0) {
      writeCup(out, x, y);
    } else if (mode === 2) {
      if (!(this.colKnown && this.x === 0)) out.byte(0x0d);
      for (let i = 0; i < dy; i++) out.byte(0x0a);
    } else {
      if (dy !== 0) writeRel(out, dy < 0 ? -dy : dy, dy < 0 ? 0x41 : 0x42);
      writeHorizontal(out, hPlan, this.x, x);
    }
    this.at(x, y);
  }

  /** The cheapest way to reach column x on the current row. */
  private horizontalPlan(x: number): number {
    if (!this.colKnown) {
      if (x === 0) return H_CR;
      return 1 + relLen(x) < chaLen(x) ? H_CR_CUF : H_CHA;
    }
    const cx = this.x;
    if (x === cx) return H_NONE;
    if (x > cx) {
      const cuf = relLen(x - cx);
      return chaLen(x) < cuf ? H_CHA : H_CUF;
    }
    if (x === 0) return H_CR;
    const cub = relLen(cx - x);
    const crCuf = 1 + relLen(x);
    const cha = chaLen(x);
    if (cub <= crCuf && cub <= cha) return H_CUB;
    return crCuf < cha ? H_CR_CUF : H_CHA;
  }
}

function horizontalCost(plan: number, cx: number, x: number): number {
  switch (plan) {
    case H_NONE:
      return 0;
    case H_CUF:
      return relLen(x - cx);
    case H_CUB:
      return relLen(cx - x);
    case H_CR:
      return 1;
    case H_CR_CUF:
      return 1 + relLen(x);
    default:
      return chaLen(x);
  }
}

function writeHorizontal(out: OutBuffer, plan: number, cx: number, x: number): void {
  switch (plan) {
    case H_NONE:
      return;
    case H_CUF:
      writeRel(out, x - cx, 0x43);
      return;
    case H_CUB:
      writeRel(out, cx - x, 0x44);
      return;
    case H_CR:
      out.byte(0x0d);
      return;
    case H_CR_CUF:
      out.byte(0x0d);
      writeRel(out, x, 0x43);
      return;
    default:
      out.csi();
      if (x !== 0) out.num(x + 1);
      out.byte(0x47);
  }
}

/** `CSI n final` with n omitted when 1. */
function writeRel(out: OutBuffer, n: number, final: number): void {
  out.csi();
  if (n !== 1) out.num(n);
  out.byte(final);
}

/** `CUP` to 0-based (x, y), omitting default parameters. */
export function writeCup(out: OutBuffer, x: number, y: number): void {
  out.csi();
  if (x === 0) {
    if (y !== 0) out.num(y + 1);
  } else {
    out.num(y + 1);
    out.byte(0x3b);
    out.num(x + 1);
  }
  out.byte(0x48);
}
