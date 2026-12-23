/**
 * Text measurement that matches what the terminal will draw (contracts `GlyphMeasure`).
 *
 * The base rules come from `string-width` 9 (grapheme clusters via `Intl.Segmenter`, East Asian
 * Width, emoji presentation), adjusted by what the startup probe measured on the real terminal
 * (report 02 §3.3):
 *
 * - **ambiguousWide**: East-Asian-Ambiguous glyphs (`▀ ─ ● →`) take two columns.
 * - **emojiWide = false**: emoji with default emoji presentation take one column (VS Code with
 *   `unicodeVersion: "6"`, old terminals).
 * - **vs16Wide = false**: a text-default symbol made emoji by VS16 (`❤️`) stays one column.
 * - **zwjJoined = false**: the terminal draws the parts of a ZWJ sequence (`👩‍💻`) side by side. Then
 *   `graphemes()` itself yields the parts (without the joiners), so `Surface.text()` stores them in
 *   separate cells and the row stays aligned with what the terminal shows.
 *
 * Results are cached: a 64 K table for BMP code points, a map for astral ones, and a bounded map
 * for multi-code-point clusters. Hot paths (`Surface.set` with a code point, ASCII text) never
 * allocate after warm-up.
 *
 * A cluster wider than two columns by string-width's rules (stray emoji modifiers, long Indic
 * conjuncts) is clamped to 2: a cell holds at most a two-column glyph, and terminals with grapheme
 * clustering draw such clusters in two columns too.
 */

import stringWidth from 'string-width';
import type { UnicodeCaps } from '../contracts/caps.js';
import type { GlyphMeasure } from '../contracts/surface.js';

/** The Unicode findings measurement depends on. */
export type MeasureUnicode = Pick<UnicodeCaps, 'ambiguousWide' | 'emojiWide' | 'vs16Wide' | 'zwjJoined'>;

/** Assumptions when nothing was probed: what string-width (and Ghostty, kitty, WezTerm) do. */
export const DEFAULT_MEASURE_UNICODE: MeasureUnicode = Object.freeze({
  ambiguousWide: false,
  emojiWide: true,
  vs16Wide: true,
  zwjJoined: true,
});

/**
 * The render layer's measurer: a `GlyphMeasure` plus an allocation-free width lookup for single
 * code points, which `Surface.set(x, y, codePoint)` uses.
 */
export interface TextMeasure extends GlyphMeasure {
  /** Columns a single code point occupies (0 for controls and zero-width code points). */
  codePointWidth(cp: number): 0 | 1 | 2;
  /** The Unicode findings this measurer applies. */
  readonly unicode: MeasureUnicode;
}

/** True for C0 controls, DEL and C1 controls: code points that must never reach a cell. */
export function isControlCodePoint(cp: number): boolean {
  return cp < 0x20 || (cp >= 0x7f && cp < 0xa0);
}

/** True when every UTF-16 unit is printable ASCII (0x20–0x7E). Cheap; no allocation. */
export function isPrintableAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const EMOJI_PRESENTATION_START = /^\p{Emoji_Presentation}/u;
const ZWJ_EMOJI = /\u200d\p{Extended_Pictographic}/u;
const CLUSTER_CACHE_LIMIT = 4096;

/** Cache entry offset: a stored width w is kept as w + 1 so 0 can mean "not computed yet". */
const UNKNOWN = 0;

/**
 * Creates a measurer for the terminal's Unicode behaviour. Every Surface and every layout
 * calculation that shares a screen must use the same instance.
 */
export function createGlyphMeasure(unicode: Partial<MeasureUnicode> = {}): TextMeasure {
  const caps: MeasureUnicode = Object.freeze({ ...DEFAULT_MEASURE_UNICODE, ...pickDefined(unicode) });
  const widthOptions = { ambiguousIsNarrow: !caps.ambiguousWide };
  const bmp = new Uint8Array(0x10000);
  const astral = new Map<number, 0 | 1 | 2>();
  const clusters = new Map<string, 0 | 1 | 2>();

  const computeCodePoint = (cp: number): 0 | 1 | 2 => {
    if (!Number.isInteger(cp) || isControlCodePoint(cp) || cp > 0x10ffff || cp < 0) return 0;
    // A lone surrogate is written out as U+FFFD, which is one column.
    if (cp >= 0xd800 && cp <= 0xdfff) return 1;
    const s = String.fromCodePoint(cp);
    let w = Math.min(2, stringWidth(s, widthOptions)) as 0 | 1 | 2;
    if (w === 2 && !caps.emojiWide && EMOJI_PRESENTATION_START.test(s)) w = 1;
    return w;
  };

  const codePointWidth = (cp: number): 0 | 1 | 2 => {
    if (cp >= 0x20 && cp < 0x7f) return 1;
    if (cp < 0x10000) {
      const cached = bmp[cp];
      if (cached === undefined) return 0; // negative or fractional: not a code point
      if (cached !== UNKNOWN) return (cached - 1) as 0 | 1 | 2;
      const w = computeCodePoint(cp);
      bmp[cp] = w + 1;
      return w;
    }
    let w = astral.get(cp);
    if (w === undefined) {
      w = computeCodePoint(cp);
      astral.set(cp, w);
    }
    return w;
  };

  const computeCluster = (g: string): 0 | 1 | 2 => {
    if (!caps.zwjJoined && ZWJ_EMOJI.test(g)) {
      // The terminal draws the parts separately; a caller asking about the whole gets the first part.
      return graphemeWidth(g.slice(0, g.indexOf('\u200d')));
    }
    let w = Math.min(2, stringWidth(g, widthOptions)) as 0 | 1 | 2;
    if (w === 2 && !caps.vs16Wide && g.includes('\ufe0f') && !EMOJI_PRESENTATION_START.test(g)) {
      w = Math.max(1, codePointWidth(g.codePointAt(0)!)) as 1 | 2;
    }
    if (w === 2 && !caps.emojiWide && EMOJI_PRESENTATION_START.test(g)) w = 1;
    return w;
  };

  const graphemeWidth = (g: string): 0 | 1 | 2 => {
    const n = g.length;
    if (n === 0) return 0;
    const c0 = g.charCodeAt(0);
    if (n === 1) return codePointWidth(c0);
    if (n === 2 && c0 >= 0xd800 && c0 <= 0xdbff) {
      const c1 = g.charCodeAt(1);
      if (c1 >= 0xdc00 && c1 <= 0xdfff) return codePointWidth(g.codePointAt(0)!);
    }
    let w = clusters.get(g);
    if (w === undefined) {
      w = computeCluster(g);
      if (clusters.size >= CLUSTER_CACHE_LIMIT) clusters.clear();
      clusters.set(g, w);
    }
    return w;
  };

  function* splitZwj(cluster: string): Generator<string> {
    for (const part of cluster.split('\u200d')) if (part !== '') yield part;
  }

  function* graphemes(text: string): Generator<string> {
    if (isPrintableAscii(text)) {
      for (let i = 0; i < text.length; i++) yield text[i]!;
      return;
    }
    for (const { segment } of segmenter.segment(text)) {
      if (!caps.zwjJoined && segment.length > 2 && ZWJ_EMOJI.test(segment)) yield* splitZwj(segment);
      else yield segment;
    }
  }

  const width = (text: string): number => {
    if (isPrintableAscii(text)) return text.length;
    let total = 0;
    for (const g of graphemes(text)) {
      if (g.length === 1) {
        const c = g.charCodeAt(0);
        if (c === 0x09) total += 1;
        else if (!isControlCodePoint(c)) total += codePointWidth(c);
        continue;
      }
      total += graphemeWidth(g);
    }
    return total;
  };

  return Object.freeze({ unicode: caps, codePointWidth, graphemeWidth, graphemes, width });
}

function pickDefined(u: Partial<MeasureUnicode>): Partial<MeasureUnicode> {
  const out: { -readonly [K in keyof MeasureUnicode]?: boolean } = {};
  for (const key of ['ambiguousWide', 'emojiWide', 'vs16Wide', 'zwjJoined'] as const) {
    const v = u[key];
    if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

/** A shared measurer with the default (unprobed) assumptions, for tests and offscreen tools. */
export const defaultMeasure: TextMeasure = createGlyphMeasure();
