/**
 * SGR state tracking for the presenter: the terminal's current "pen" (colours, attributes,
 * underline colour, hyperlink) and the shortest `CSI … m` that moves it to what the next cell
 * needs.
 *
 * Report 05 §2.8 #2: emitting only what changed, merged into one `CSI … m`, and never resetting
 * per cell took a flat-shaded frame from 264 KB to 34 KB. When attributes have to be switched off,
 * the pen compares the incremental form (`22;23;…`) with a reset (`0;…`) and writes the shorter.
 *
 * Colours arrive already quantized (contracts/color.ts packing) and are encoded by kind:
 * - Default → 39 / 49 / 59
 * - Ansi16  → 30–37, 90–97 / 40–47, 100–107 (the user's theme colours, Tier C safe)
 * - Indexed → 38;5;n / 48;5;n / 58;5;n
 * - Rgb     → 38;2;r;g;b / 48;2;r;g;b / 58;2;r;g;b
 * Unknown kinds are treated as Default, so a malformed colour can never reach the terminal raw.
 *
 * Underline colour uses the semicolon form of 58, exactly like 38 and 48: every terminal that
 * honours SGR 58 at all (kitty, Ghostty, WezTerm, foot, iTerm2, VTE, xterm.js, Windows Terminal)
 * parses it, and the caps only allow 58 where it renders. Underline *styles* need the colon form
 * (`4:3`), which is only sent when `caps.underline.styles` says the terminal understands it.
 */

import * as surfaceContract from '../contracts/surface.js';
import type { OutBuffer } from './present-out.js';
import * as presentOut from './present-out.js';

// Imported values are copied to module constants once (see surface-core.ts): vitest rewrites every
// read of an imported binding into a getter call, which would distort per-cell timings.
const { Attr, UNDERLINE_MASK, UNDERLINE_SHIFT } = surfaceContract;
const { decimalDigits } = presentOut;

/** The capabilities that change how attributes and links are encoded. */
export interface SgrCaps {
  /** Styled underlines (`4:2` … `4:5`) render; otherwise every style becomes a single underline. */
  readonly underlineStyles: boolean;
  /** Underline colour (SGR 58) renders; otherwise it is never sent. */
  readonly underlineColors: boolean;
  /** OSC 8 hyperlinks render; otherwise links are ignored. */
  readonly hyperlinks: boolean;
}

/** Attribute bits the encoder knows how to send (everything in Attr plus the underline field). */
const KNOWN_ATTRS = Attr.Bold | Attr.Dim | Attr.Italic | UNDERLINE_MASK | Attr.Blink | Attr.Inverse | Attr.Invisible | Attr.Strike | Attr.Overline;

/**
 * A table from raw META attribute bits (12 bits) to the attributes the terminal will be sent: bits
 * the encoder does not know are dropped, and without styled underlines every style (including the
 * reserved values 6 and 7) becomes Single, so two cells that look the same compare equal.
 */
export function buildAttrMap(caps: Pick<SgrCaps, 'underlineStyles'>): Uint16Array {
  const map = new Uint16Array(4096);
  for (let a = 0; a < 4096; a++) {
    let v = a & KNOWN_ATTRS;
    const style = (v & UNDERLINE_MASK) >>> UNDERLINE_SHIFT;
    if (style !== 0 && (!caps.underlineStyles || style > 5)) v = (v & ~UNDERLINE_MASK) | (1 << UNDERLINE_SHIFT);
    map[a] = v;
  }
  return map;
}

/** Characters of a colour parameter (without its separator). `slot` 0 = fg, 1 = bg, 2 = underline. */
export function colorParamLength(c: number, slot: 0 | 1 | 2): number {
  switch (c >>> 24) {
    case 3:
      return 5 + decimalDigits((c >>> 16) & 0xff) + 1 + decimalDigits((c >>> 8) & 0xff) + 1 + decimalDigits(c & 0xff);
    case 2:
      return 5 + decimalDigits(c & 0xff);
    case 1:
      return slot === 2 ? 5 + decimalDigits(c & 0x0f) : slot === 1 && (c & 0x0f) >= 8 ? 3 : 2;
    default:
      return 2;
  }
}

/** Writes a colour parameter (no separator). Room must be reserved. */
export function writeColorParam(out: OutBuffer, c: number, slot: 0 | 1 | 2): void {
  switch (c >>> 24) {
    case 3:
      out.num(38 + slot * 10);
      out.byte(0x3b);
      out.byte(0x32);
      out.byte(0x3b);
      out.num((c >>> 16) & 0xff);
      out.byte(0x3b);
      out.num((c >>> 8) & 0xff);
      out.byte(0x3b);
      out.num(c & 0xff);
      return;
    case 2:
      out.num(38 + slot * 10);
      out.byte(0x3b);
      out.byte(0x35);
      out.byte(0x3b);
      out.num(c & 0xff);
      return;
    case 1: {
      const i = c & 0x0f;
      if (slot === 0) out.num(i < 8 ? 30 + i : 82 + i);
      else if (slot === 1) out.num(i < 8 ? 40 + i : 92 + i);
      else {
        out.num(58);
        out.byte(0x3b);
        out.byte(0x35);
        out.byte(0x3b);
        out.num(i);
      }
      return;
    }
    default:
      out.num(39 + slot * 10);
  }
}

/** Length of the "on" codes for an attribute set (each with its separator). */
function onCodesLength(attrs: number): number {
  let n = 0;
  if (attrs & Attr.Bold) n += 2;
  if (attrs & Attr.Dim) n += 2;
  if (attrs & Attr.Italic) n += 2;
  const ul = (attrs & UNDERLINE_MASK) >>> UNDERLINE_SHIFT;
  if (ul !== 0) n += ul === 1 ? 2 : 4;
  if (attrs & Attr.Blink) n += 2;
  if (attrs & Attr.Inverse) n += 2;
  if (attrs & Attr.Invisible) n += 2;
  if (attrs & Attr.Strike) n += 2;
  if (attrs & Attr.Overline) n += 3;
  return n;
}

/** The underline colour value a pen holds when none was ever set (SGR 59). */
const UL_DEFAULT = 0;

/**
 * The terminal's current graphic rendition, as far as the encoder knows it. `known` is false at the
 * start of every frame: raw bytes between frames may have changed it, and a superseded frame never
 * reached the terminal, so each frame's first SGR starts from a reset.
 */
export class Pen {
  known = false;
  fg = 0;
  bg = 0;
  attrs = 0;
  ul = UL_DEFAULT;
  /** Current OSC 8 link id (0 = none). Tracked separately from SGR: SGR 0 does not end a link. */
  link = 0;

  /** Forgets the SGR state (the link state stays: it is closed explicitly at the end of a frame). */
  forget(): void {
    this.known = false;
  }

  /** True when the pen is known to be the terminal default (what erase operations need). */
  isPlain(): boolean {
    return this.known && this.fg === 0 && this.bg === 0 && this.attrs === 0;
  }

  /** Writes `CSI m` and records the default state. Room must be reserved. */
  reset(out: OutBuffer): void {
    out.csi();
    out.byte(0x6d);
    this.known = true;
    this.fg = 0;
    this.bg = 0;
    this.attrs = 0;
    this.ul = UL_DEFAULT;
  }

  /**
   * Moves the pen to the given style, writing the shortest SGR. `attrs` must already be normalized
   * (`buildAttrMap`); `ul` is the underline colour to show, or -1 when the cell does not care (not
   * underlined, or the terminal cannot colour underlines). Room must be reserved (≤ 96 bytes).
   */
  apply(out: OutBuffer, fg: number, bg: number, attrs: number, ul: number): void {
    const cur = this.attrs;
    if (this.known && fg === this.fg && bg === this.bg && attrs === cur && (ul < 0 || ul === this.ul)) return;

    let off = 0;
    if (this.known) {
      off = cur & ~attrs & ~UNDERLINE_MASK;
      if ((cur & UNDERLINE_MASK) !== 0 && (attrs & UNDERLINE_MASK) === 0) off |= UNDERLINE_MASK;
    }
    const reset = !this.known || (off !== 0 && this.resetIsShorter(off, fg, bg, attrs, ul));

    out.csi();
    let first = true;
    let base: number;
    if (reset) {
      out.byte(0x30);
      first = false;
      base = 0;
      this.fg = 0;
      this.bg = 0;
      this.ul = UL_DEFAULT;
    } else {
      base = cur;
      if (off !== 0) {
        if (off & (Attr.Bold | Attr.Dim)) {
          first = sepNum(out, first, 22);
          base &= ~(Attr.Bold | Attr.Dim);
        }
        if (off & Attr.Italic) first = sepNum(out, first, 23);
        if (off & UNDERLINE_MASK) first = sepNum(out, first, 24);
        if (off & Attr.Blink) first = sepNum(out, first, 25);
        if (off & Attr.Inverse) first = sepNum(out, first, 27);
        if (off & Attr.Invisible) first = sepNum(out, first, 28);
        if (off & Attr.Strike) first = sepNum(out, first, 29);
        if (off & Attr.Overline) first = sepNum(out, first, 55);
        base &= ~off;
      }
    }

    const on = attrs & ~base;
    if (on !== 0 || (attrs & UNDERLINE_MASK) !== (base & UNDERLINE_MASK)) {
      if (on & Attr.Bold) first = sepNum(out, first, 1);
      if (on & Attr.Dim) first = sepNum(out, first, 2);
      if (on & Attr.Italic) first = sepNum(out, first, 3);
      const style = (attrs & UNDERLINE_MASK) >>> UNDERLINE_SHIFT;
      if (style !== 0 && style !== (base & UNDERLINE_MASK) >>> UNDERLINE_SHIFT) {
        first = sepNum(out, first, 4);
        if (style !== 1 || (base & UNDERLINE_MASK) !== 0) {
          // `4:1` rather than `4` when switching from another style: plain 4 may not reset the style.
          out.byte(0x3a);
          out.num(style);
        }
      }
      if (on & Attr.Blink) first = sepNum(out, first, 5);
      if (on & Attr.Inverse) first = sepNum(out, first, 7);
      if (on & Attr.Invisible) first = sepNum(out, first, 8);
      if (on & Attr.Strike) first = sepNum(out, first, 9);
      if (on & Attr.Overline) first = sepNum(out, first, 53);
    }

    if (fg !== this.fg) {
      if (!first) out.byte(0x3b);
      first = false;
      writeColorParam(out, fg, 0);
    }
    if (bg !== this.bg) {
      if (!first) out.byte(0x3b);
      first = false;
      writeColorParam(out, bg, 1);
    }
    if (ul >= 0 && ul !== this.ul) {
      if (!first) out.byte(0x3b);
      first = false;
      writeColorParam(out, ul, 2);
      this.ul = ul;
    }
    out.byte(0x6d);
    this.known = true;
    this.fg = fg;
    this.bg = bg;
    this.attrs = attrs;
  }

  /** True when `0;…` is shorter than switching attributes off one by one. */
  private resetIsShorter(off: number, fg: number, bg: number, attrs: number, ul: number): boolean {
    let inc = 0;
    let base = this.attrs;
    if (off & (Attr.Bold | Attr.Dim)) {
      inc += 3;
      base &= ~(Attr.Bold | Attr.Dim);
    }
    if (off & Attr.Italic) inc += 3;
    if (off & UNDERLINE_MASK) inc += 3;
    if (off & Attr.Blink) inc += 3;
    if (off & Attr.Inverse) inc += 3;
    if (off & Attr.Invisible) inc += 3;
    if (off & Attr.Strike) inc += 3;
    if (off & Attr.Overline) inc += 3;
    base &= ~off;
    inc += onCodesLength(attrs & ~base);
    if (fg !== this.fg) inc += colorParamLength(fg, 0) + 1;
    if (bg !== this.bg) inc += colorParamLength(bg, 1) + 1;
    if (ul >= 0 && ul !== this.ul) inc += colorParamLength(ul, 2) + 1;

    let rst = 2 + onCodesLength(attrs);
    if (fg !== 0) rst += colorParamLength(fg, 0) + 1;
    if (bg !== 0) rst += colorParamLength(bg, 1) + 1;
    if (ul >= 0 && ul !== UL_DEFAULT) rst += colorParamLength(ul, 2) + 1;
    return rst < inc;
  }
}

/** Writes `;n` (or `n` for the first parameter) and returns false (the next one is not first). */
function sepNum(out: OutBuffer, first: boolean, n: number): boolean {
  if (!first) out.byte(0x3b);
  out.num(n);
  return false;
}
