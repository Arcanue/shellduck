/**
 * The renderer's pixel framebuffer: packed 0xRRGGBB pixels at half-block resolution (one column per
 * cell, two rows per cell), plus a mask of what was painted last at each pixel so later passes (sun
 * rays, wind streaks, night stars) only touch open sky and scenery.
 *
 * Why a private framebuffer instead of plotting into the Surface: the painters blend (glows, haze,
 * outlines), which needs cheap reads of plain RGB, and the finish pass (shake, vignette, flash, dim)
 * touches every pixel once more. The result goes to the Surface in one half-block blit.
 *
 * The buffers are module-level scratch, grown on demand and reused every frame (no per-frame garbage;
 * synthesis §3.8). That is safe although several renders (a match and a picker preview) share them:
 * rendering is synchronous, every frame clears what it reads, and nothing keeps a reference past
 * the blit. No game state lives here.
 */

/** Mask values: what was painted last at a pixel. Ordered so `> M_HILL` means "solid foreground". */
export const M_SKY = 0;
export const M_SUN = 1;
export const M_CLOUD = 2;
export const M_MOUNT = 3;
export const M_HILL = 4;
export const M_PILLAR = 5;
export const M_GROUND = 6;
export const M_PIP = 7;

/** A framebuffer view over the scratch arrays. Pixel `(x, y)` is index `y * w + x`. */
export interface FrameBuffer {
  readonly w: number;
  readonly h: number;
  readonly px: Int32Array;
  readonly mask: Uint8Array;
}

let scratchPx = new Int32Array(0);
let scratchMask = new Uint8Array(0);
let scratchOut = new Uint32Array(0);

/** A cleared framebuffer of `w × h` pixels (mask all M_SKY; pixels are painted by the sky pass). */
export function frameBuffer(w: number, h: number): FrameBuffer {
  const n = w * h;
  if (scratchPx.length < n) {
    scratchPx = new Int32Array(n);
    scratchMask = new Uint8Array(n);
  }
  scratchMask.fill(M_SKY, 0, n);
  return { w, h, px: scratchPx, mask: scratchMask };
}

/** Scratch for the finished, engine-coloured pixels (at least `n` words). */
export function outputPixels(n: number): Uint32Array {
  if (scratchOut.length < n) scratchOut = new Uint32Array(n);
  return scratchOut;
}

/** Blends 0xRRGGBB `a` towards `b` by `t` (clamped to 0..1). Same rounding as palette.ts `lerp`. */
export function mix(a: number, b: number, t: number): number {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const r = (ar + (((b >> 16) & 255) - ar) * t) | 0;
  const g = (ag + (((b >> 8) & 255) - ag) * t) | 0;
  const bl = (ab + ((b & 255) - ab) * t) | 0;
  return (r << 16) | (g << 8) | bl;
}

/** A packed engine colour (contracts/color.ts, kind Rgb) for 0xRRGGBB. */
export function rgbColor(c: number): number {
  return (0x03000000 | (c & 0xffffff)) >>> 0;
}

/** Sets a pixel and its mask, clipped. */
export function setPx(f: FrameBuffer, x: number, y: number, c: number, m: number): void {
  if (x < 0 || y < 0 || x >= f.w || y >= f.h) return;
  const i = y * f.w + x;
  f.px[i] = c;
  f.mask[i] = m;
}

/** Blends a colour over a pixel by `t` (mask unchanged), clipped. */
export function blendPx(f: FrameBuffer, x: number, y: number, c: number, t: number): void {
  if (x < 0 || y < 0 || x >= f.w || y >= f.h || t <= 0) return;
  const i = y * f.w + x;
  f.px[i] = mix(f.px[i]!, c, t);
}
