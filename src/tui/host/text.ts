/**
 * Text layout for 'sudocade-text': a text node and its nested spans are flattened into styled runs,
 * split into grapheme clusters measured with the root's GlyphMeasure (the same one the Surface
 * draws with), then wrapped at spaces or truncated with an ellipsis, per paragraph.
 *
 * Everything is cached on the owning text node: the flattened graphemes until the content changes
 * (`textVersion`), and the last laid-out width's lines, so a repaint with nothing changed does no
 * text work at all.
 */

import type { GlyphMeasure, GlyphTier, TieredGlyph } from '../../engine/contracts/index.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import type { UiNode } from './node.js';
import { foldCluster, isAsciiText } from './ascii.js';

/** The ellipsis per glyph tier: '…' is East-Asian-ambiguous, so G0 uses a one-column '~'. */
export const ELLIPSIS: TieredGlyph = Object.freeze({ g0: '~', g1: '…' });

/** How a text node handles lines longer than its width. */
export type WrapMode = 'wrap' | 'truncate' | 'truncate-middle' | 'truncate-start' | 'clip';

/** A run of text with one style chain (the spans it sits in, outermost first). */
export interface TextRun {
  readonly text: string;
  readonly spans: readonly UiNode[];
}

/** A piece of one laid-out line, all in one run's style. */
export interface TextSeg {
  readonly text: string;
  /** Index into `TextLayoutCache.runs`. */
  readonly run: number;
  /** Column offset inside the line. */
  readonly x: number;
  readonly width: number;
}

/** One laid-out line. */
export interface TextLine {
  readonly width: number;
  readonly segs: readonly TextSeg[];
}

/** Everything cached on a text owner. */
export interface TextLayoutCache {
  version: number;
  measure: GlyphMeasure;
  tier: GlyphTier;
  runs: TextRun[];
  /** Grapheme clusters, their columns, their run and their code-unit offset inside that run. */
  g: string[];
  w: number[];
  r: number[];
  o: number[];
  /** Some cluster was folded to ASCII (tier 0): segment text comes from `g`, not the runs. */
  folded: boolean;
  /** Columns of the widest paragraph, unwrapped. */
  naturalWidth: number;
  /** Number of paragraphs ('\n'-separated). 0 for empty text. */
  paragraphs: number;
  /** Width and mode of the cached `lines`. */
  linesWidth: number;
  linesWrap: WrapMode | undefined;
  lines: TextLine[];
}

const NEWLINE = '\n';

/** Flattens a text owner into runs (strings with the spans they are nested in). */
export function flattenRuns(owner: UiNode): TextRun[] {
  if (owner.kind === 'loose') return owner.text === '' ? [] : [{ text: owner.text, spans: [] }];
  const runs: TextRun[] = [];
  const walk = (node: UiNode, spans: readonly UiNode[]): void => {
    for (const c of node.children) {
      if (c.hidden) continue;
      if (c.kind === 'raw') {
        if (c.text !== '') runs.push({ text: c.text, spans });
      } else if (c.kind === 'span') {
        walk(c, [...spans, c]);
      }
    }
  };
  walk(owner, []);
  return runs;
}

/** True when every unit is printable ASCII or '\n' (one cluster and one column per unit). */
function simpleAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 0x20 || c > 0x7e) && c !== 0x0a) return false;
  }
  return true;
}

function columns(measure: GlyphMeasure, g: string): number {
  if (g.length === 1) {
    const c = g.charCodeAt(0);
    if (c === 0x09) return 1;
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return 0;
  }
  return measure.graphemeWidth(g);
}

/** The cache for `owner`, rebuilt when its content, the measure or the glyph tier changed. */
export function textCacheOf(owner: UiNode, measure: GlyphMeasure, tier: GlyphTier): TextLayoutCache {
  const cached = owner.textCache;
  if (cached !== undefined && cached.version === owner.textVersion && cached.measure === measure && cached.tier === tier) return cached;
  const runs = flattenRuns(owner);
  const g: string[] = [];
  const w: number[] = [];
  const r: number[] = [];
  const o: number[] = [];
  let folded = false;
  for (let ri = 0; ri < runs.length; ri++) {
    const text = runs[ri]!.text;
    if (simpleAscii(text)) {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        g.push(ch);
        w.push(ch === NEWLINE ? 0 : 1);
        r.push(ri);
        o.push(i);
      }
      continue;
    }
    let off = 0;
    for (const cluster of measure.graphemes(text)) {
      // '\r\n' is one cluster: a line break like '\n'.
      const isBreak = cluster === NEWLINE || cluster === '\r\n';
      // Tier 0 is ASCII only: a cluster outside 0x20–0x7E becomes its ASCII spelling (ascii.ts).
      if (tier === 0 && !isBreak && !isAsciiText(cluster)) {
        folded = true;
        for (const ch of foldCluster(cluster)) {
          g.push(ch);
          w.push(1);
          r.push(ri);
          o.push(off);
        }
        off += cluster.length;
        continue;
      }
      g.push(isBreak ? NEWLINE : cluster);
      w.push(isBreak ? 0 : columns(measure, cluster));
      r.push(ri);
      o.push(off);
      off += cluster.length;
    }
  }
  let natural = 0;
  let current = 0;
  let paragraphs = g.length === 0 ? 0 : 1;
  for (let i = 0; i < g.length; i++) {
    if (g[i] === NEWLINE) {
      natural = Math.max(natural, current);
      current = 0;
      paragraphs++;
    } else current += w[i]!;
  }
  natural = Math.max(natural, current);
  const cache: TextLayoutCache = { version: owner.textVersion, measure, tier, runs, g, w, r, o, folded, naturalWidth: natural, paragraphs, linesWidth: -1, linesWrap: undefined, lines: [] };
  owner.textCache = cache;
  return cache;
}

/** The laid-out lines for `width` columns (cached for the last width and mode). */
export function linesFor(cache: TextLayoutCache, width: number, wrap: WrapMode): readonly TextLine[] {
  const max = Math.max(0, Math.floor(width));
  if (cache.linesWidth === max && cache.linesWrap === wrap) return cache.lines;
  const lines: TextLine[] = [];
  const n = cache.g.length;
  let start = 0;
  for (let i = 0; i <= n; i++) {
    if (i < n && cache.g[i] !== NEWLINE) continue;
    if (wrap === 'wrap') wrapParagraph(cache, start, i, Math.max(1, max), lines);
    else lines.push(singleLine(cache, start, i, max, wrap));
    start = i + 1;
  }
  if (n === 0) lines.length = 0;
  cache.linesWidth = max;
  cache.linesWrap = wrap;
  cache.lines = lines;
  return lines;
}

/** Width and height a text needs, for yoga's measure callback. `max` undefined = unconstrained. */
export function measureLines(cache: TextLayoutCache, max: number | undefined, wrap: WrapMode): { width: number; height: number } {
  if (cache.g.length === 0) return { width: 0, height: 0 };
  if (max === undefined || !Number.isFinite(max)) return { width: cache.naturalWidth, height: cache.paragraphs };
  if (wrap !== 'wrap') return { width: Math.min(cache.naturalWidth, Math.max(0, Math.floor(max))), height: cache.paragraphs };
  if (cache.naturalWidth <= max) return { width: cache.naturalWidth, height: cache.paragraphs };
  const lines = linesFor(cache, max, wrap);
  let width = 0;
  for (const l of lines) width = Math.max(width, l.width);
  return { width: Math.min(width, Math.max(1, Math.floor(max))), height: lines.length };
}

/** Segments for graphemes `[a, b)`, split where the run changes, starting at column `x`. */
function segments(cache: TextLayoutCache, a: number, b: number, x: number, out: TextSeg[]): number {
  let i = a;
  while (i < b) {
    const run = cache.r[i]!;
    let j = i;
    let width = 0;
    while (j < b && cache.r[j] === run) {
      width += cache.w[j]!;
      j++;
    }
    if (cache.folded) out.push({ text: cache.g.slice(i, j).join(''), run, x, width });
    else {
      const text = cache.runs[run]!.text;
      const from = cache.o[i]!;
      const to = cache.o[j - 1]! + cache.g[j - 1]!.length;
      out.push({ text: text.slice(from, to), run, x, width });
    }
    x += width;
    i = j;
  }
  return x;
}

function wrapParagraph(cache: TextLayoutCache, ps: number, pe: number, max: number, lines: TextLine[]): void {
  const { g, w } = cache;
  const push = (a: number, b: number): void => {
    while (b > a && g[b - 1] === ' ') b--;
    const segs: TextSeg[] = [];
    const width = segments(cache, a, b, 0, segs);
    lines.push({ width, segs });
  };
  let lineStart = ps;
  let lineWidth = 0;
  let lastSpace = -1;
  let hasContent = false;
  let i = ps;
  while (i < pe) {
    const gw = w[i]!;
    if (g[i] === ' ') {
      if (hasContent) lastSpace = i;
      lineWidth += gw;
      i++;
      continue;
    }
    if (lineWidth + gw > max && hasContent) {
      if (lastSpace > lineStart) {
        push(lineStart, lastSpace);
        lineStart = lastSpace + 1;
        while (lineStart < i && g[lineStart] === ' ') lineStart++;
        lineWidth = 0;
        for (let k = lineStart; k < i; k++) lineWidth += w[k]!;
        lastSpace = -1;
        hasContent = lineStart < i;
        continue;
      }
      push(lineStart, i);
      lineStart = i;
      lineWidth = 0;
      lastSpace = -1;
      hasContent = false;
      continue;
    }
    lineWidth += gw;
    if (gw > 0) hasContent = true;
    i++;
  }
  // Spaces that overflow the last line are dropped like any wrap-point spaces.
  let end = pe;
  if (lineWidth > max) while (end > lineStart && g[end - 1] === ' ') end--;
  const segs: TextSeg[] = [];
  const width = segments(cache, lineStart, end, 0, segs);
  lines.push({ width, segs });
}

function singleLine(cache: TextLayoutCache, ps: number, pe: number, max: number, wrap: WrapMode): TextLine {
  const { w } = cache;
  let total = 0;
  for (let i = ps; i < pe; i++) total += w[i]!;
  const segs: TextSeg[] = [];
  if (total <= max || wrap === 'clip') {
    const width = segments(cache, ps, pe, 0, segs);
    return { width, segs };
  }
  const ellipsis = pickGlyph(ELLIPSIS, cache.tier);
  const ew = cache.measure.width(ellipsis);
  const withEllipsis = max >= ew + 1;
  const room = withEllipsis ? max - ew : max;
  const ellipsisSeg = (x: number, run: number): TextSeg => ({ text: ellipsis, run, x, width: ew });
  if (wrap === 'truncate-start') {
    let used = 0;
    let k = pe;
    while (k > ps && used + w[k - 1]! <= room) used += w[--k]!;
    let x = 0;
    if (withEllipsis) {
      segs.push(ellipsisSeg(0, cache.r[k < pe ? k : ps]!));
      x = ew;
    }
    const end = segments(cache, k, pe, x, segs);
    return { width: end, segs };
  }
  if (wrap === 'truncate-middle') {
    const leftRoom = Math.ceil(room / 2);
    const rightRoom = room - leftRoom;
    let left = 0;
    let a = ps;
    while (a < pe && left + w[a]! <= leftRoom) left += w[a++]!;
    let right = 0;
    let b = pe;
    while (b > a && right + w[b - 1]! <= rightRoom) right += w[--b]!;
    let x = segments(cache, ps, a, 0, segs);
    if (withEllipsis) {
      segs.push(ellipsisSeg(x, cache.r[a > ps ? a - 1 : ps]!));
      x += ew;
    }
    x = segments(cache, b, pe, x, segs);
    return { width: x, segs };
  }
  let used = 0;
  let k = ps;
  while (k < pe && used + w[k]! <= room) used += w[k++]!;
  let x = segments(cache, ps, k, 0, segs);
  if (withEllipsis) {
    segs.push(ellipsisSeg(x, cache.r[k > ps ? k - 1 : ps]!));
    x += ew;
  }
  return { width: x, segs };
}
