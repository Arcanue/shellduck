/**
 * Box-filter resampling for pixel-mode fallback.
 *
 * A blit asks for a pixel mode (say octant, 2×4 per cell) that the terminal cannot draw. The
 * surface then draws in the next coarser mode it can (say half, 1×2) and must make the image cover
 * the same cells, so every coarse pixel becomes the area-weighted average of the fine pixels it
 * covers. Scale factors can be fractional (sextant → quadrant is 1 × 1.5), so weights are real
 * overlap areas rather than whole-pixel counts.
 *
 * Transparency: a coarse pixel less than half covered by opaque source pixels comes out
 * TRANSPARENT (the blit then keeps what is underneath). Colours: identical contributors keep their
 * exact value (palette colours stay palette colours); mixed RGB-resolvable colours are averaged;
 * when DEFAULT (no known RGB) is among mixed contributors the heaviest colour wins instead.
 *
 * This is the slow path, taken only when a game asks for a mode the terminal lacks.
 */

import * as colorContract from '../contracts/color.js';
import type { PixelBuffer } from '../contracts/surface.js';
import * as colorSpace from './color-space.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { ColorKind, TRANSPARENT } = colorContract;
const { colorRgb } = colorSpace;

/** A resampled image and where its (0,0) lands, in the coarse mode's pixels. */
export interface Resampled {
  readonly buffer: PixelBuffer;
  readonly qx: number;
  readonly qy: number;
}

const MAX_CONTRIB = 16;
const contribColor = new Uint32Array(MAX_CONTRIB);
const contribWeight = new Float64Array(MAX_CONTRIB);

/**
 * Resamples source pixels `[sx0, sx0 + sw) × [sy0, sy0 + sh)` placed at `(dx, dy)` on the fine
 * grid onto a grid `fx × fy` times coarser (both ≥ 1). `alloc(n)` returns scratch storage for the
 * result (it may be reused by the next call).
 */
export function resampleBox(
  src: PixelBuffer,
  sx0: number,
  sy0: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  fx: number,
  fy: number,
  alloc: (n: number) => Uint32Array,
): Resampled {
  const qx0 = Math.floor(dx / fx);
  const qy0 = Math.floor(dy / fy);
  const qx1 = Math.ceil((dx + sw) / fx);
  const qy1 = Math.ceil((dy + sh) / fy);
  const w = Math.max(0, qx1 - qx0);
  const h = Math.max(0, qy1 - qy0);
  const out = alloc(w * h);
  const area = fx * fy;
  const sd = src.data;
  const stride = src.stride;

  for (let qy = 0; qy < h; qy++) {
    // Fine-grid rows covered by this coarse row, relative to the source's top row.
    const ay0 = (qy0 + qy) * fy - dy;
    const ay1 = ay0 + fy;
    const j0 = Math.max(0, Math.floor(ay0));
    const j1 = Math.min(sh, Math.ceil(ay1));
    for (let qx = 0; qx < w; qx++) {
      const ax0 = (qx0 + qx) * fx - dx;
      const ax1 = ax0 + fx;
      const i0 = Math.max(0, Math.floor(ax0));
      const i1 = Math.min(sw, Math.ceil(ax1));
      let opaque = 0;
      let first = -1;
      let same = true;
      let resolvable = true;
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let j = j0; j < j1; j++) {
        const wy = Math.min(ay1, j + 1) - Math.max(ay0, j);
        if (wy <= 0) continue;
        const row = (sy0 + j) * stride + sx0;
        for (let i = i0; i < i1; i++) {
          const wx = Math.min(ax1, i + 1) - Math.max(ax0, i);
          if (wx <= 0) continue;
          const c = sd[row + i]!;
          if (c === TRANSPARENT) continue;
          const weight = wx * wy;
          opaque += weight;
          if (first === -1) first = c;
          else if (c !== first) same = false;
          const v = colorRgb(c);
          if (v < 0) resolvable = false;
          else {
            r += ((v >>> 16) & 0xff) * weight;
            g += ((v >>> 8) & 0xff) * weight;
            b += (v & 0xff) * weight;
          }
          n = addContribution(n, c, weight);
        }
      }
      let result: number;
      if (opaque * 2 < area || first === -1) result = TRANSPARENT;
      else if (same) result = first;
      else if (resolvable) result = ((ColorKind.Rgb << 24) | (Math.round(r / opaque) << 16) | (Math.round(g / opaque) << 8) | Math.round(b / opaque)) >>> 0;
      else result = heaviest(n);
      out[qy * w + qx] = result;
    }
  }
  return { buffer: { width: w, height: h, data: out, stride: w }, qx: qx0, qy: qy0 };
}

function addContribution(n: number, c: number, weight: number): number {
  for (let k = 0; k < n; k++) {
    if (contribColor[k] === c) {
      contribWeight[k] = contribWeight[k]! + weight;
      return n;
    }
  }
  if (n >= MAX_CONTRIB) return n;
  contribColor[n] = c;
  contribWeight[n] = weight;
  return n + 1;
}

function heaviest(n: number): number {
  let best = 0;
  for (let k = 1; k < n; k++) if (contribWeight[k]! > contribWeight[best]!) best = k;
  return contribColor[best]!;
}
