/**
 * Painting the laid-out tree into a Surface, for one damage region:
 *
 *  1. clear the region (minus slot interiors) to the theme base;
 *  2. the base layer in tree order: box fills, borders, text, inputs, scrollbars, then each node's
 *     focus and hover restyle. Slot interiors are never touched here (React never paints inside a
 *     slot: hub.md §9.3);
 *  3. each overlay root in tree order: its scrim (dims everything painted so far), then its subtree,
 *     which may cover slots.
 *
 * Nodes wholly inside their clip are drawn straight onto the target; only clipped nodes go through
 * a `view` (the one allocation a clipped draw costs).
 */

import type { CursorRequest, GlyphTier, LinkTable, Style, Surface, SurfaceStorage, ThemeTokens } from '../../engine/contracts/index.js';
import { Attr, ColorKind, mix, pickGlyph, type Color } from '../../engine/contracts/index.js';
import type { BorderStyle } from '../../engine/contracts/index.js';
import type { BoxProps, CanvasProps, InputProps, StyleProps, TextProps } from '../../hub/contracts/index.js';
import { edgesEmpty } from './damage.js';
import { childClipOf } from './layout.js';
import { hasBorder, propsOf, type Edges, type UiNode } from './node.js';
import { NO_INHERIT, attrsOf, colorOf, inheritFrom, restyleOf, safeLink, type Inherited } from './style.js';
import { linesFor, textCacheOf, type WrapMode } from './text.js';
import { inputView } from './input-edit.js';
import { foldAscii, foldAsciiFixed } from './ascii.js';
import { PixelPainter } from '../pixel/painter.js';

/** Per-paint inputs. */
export interface PaintEnv {
  readonly target: Surface;
  readonly tokens: ThemeTokens;
  readonly tier: GlyphTier;
  /** The region being repainted, root cells. */
  readonly region: Edges;
  /** Slot nodes: their clips are excluded from base-layer painting. */
  readonly slots: readonly UiNode[];
  readonly focused: UiNode | null;
  /** The animation clock in ms (0 with reduced motion). */
  readonly time: number;
  readonly reducedMotion: boolean;
  /** Nodes under the pointer (the hit target and its ancestors). */
  readonly hovered: ReadonlySet<UiNode>;
  /** The target's hyperlink table, when it exposes one. */
  readonly links: LinkTable | undefined;
  /** Set by the painter: the focused text field's cursor. */
  cursor: CursorRequest | null;
}

/** Glyphs the painter draws, per tier (G0 is ASCII). */
const SCROLL_TRACK = Object.freeze({ g0: '|', g1: '│' });
const SCROLL_THUMB = Object.freeze({ g0: '#', g1: '┃' });

// ─── Pieces: the visible parts of a rect ─────────────────────────────────────────────────────────

/** Reused piece buffers (painting is single-threaded and not re-entrant). */
const pieceA: Edges[] = [];
const pieceB: Edges[] = [];

/**
 * The visible parts of `clip` inside `region`, minus slot interiors when `base`. Returns how many
 * pieces were written into the shared buffer (`piece(i)`); valid until the next call.
 */
function pieces(clip: Edges, region: Edges, slots: readonly UiNode[], base: boolean): number {
  const x0 = Math.max(clip.x0, region.x0);
  const y0 = Math.max(clip.y0, region.y0);
  const x1 = Math.min(clip.x1, region.x1);
  const y1 = Math.min(clip.y1, region.y1);
  if (x1 <= x0 || y1 <= y0) return 0;
  setPiece(pieceA, 0, x0, y0, x1, y1);
  let count = 1;
  if (base) {
    let from = pieceA;
    let to = pieceB;
    for (const slot of slots) {
      const s = slot.clip;
      let n = 0;
      for (let i = 0; i < count; i++) {
        const p = from[i]!;
        if (s.x0 >= p.x1 || s.x1 <= p.x0 || s.y0 >= p.y1 || s.y1 <= p.y0) {
          setPiece(to, n++, p.x0, p.y0, p.x1, p.y1);
          continue;
        }
        if (s.y0 > p.y0) setPiece(to, n++, p.x0, p.y0, p.x1, s.y0);
        if (s.y1 < p.y1) setPiece(to, n++, p.x0, s.y1, p.x1, p.y1);
        const my0 = Math.max(p.y0, s.y0);
        const my1 = Math.min(p.y1, s.y1);
        if (s.x0 > p.x0) setPiece(to, n++, p.x0, my0, s.x0, my1);
        if (s.x1 < p.x1) setPiece(to, n++, s.x1, my0, p.x1, my1);
      }
      count = n;
      const t = from;
      from = to;
      to = t;
      if (count === 0) break;
    }
    if (from !== pieceA) for (let i = 0; i < count; i++) setPiece(pieceA, i, from[i]!.x0, from[i]!.y0, from[i]!.x1, from[i]!.y1);
  }
  return count;
}

function setPiece(buf: Edges[], i: number, x0: number, y0: number, x1: number, y1: number): void {
  const p = buf[i];
  if (p === undefined) buf[i] = { x0, y0, x1, y1 };
  else {
    p.x0 = x0;
    p.y0 = y0;
    p.x1 = x1;
    p.y1 = y1;
  }
}

/** Piece `i` of the last `pieces` call. */
function piece(i: number): Edges {
  return pieceA[i]!;
}

/** A surface to draw a node of rect (x, y, w, h) through piece `p`: the target when it fits. */
function surfaceFor(env: PaintEnv, p: Edges, x: number, y: number, w: number, h: number): Surface {
  if (x >= p.x0 && y >= p.y0 && x + w <= p.x1 && y + h <= p.y1) return env.target;
  return env.target.view({ x: p.x0, y: p.y0, width: p.x1 - p.x0, height: p.y1 - p.y0 });
}

// ─── The walk ────────────────────────────────────────────────────────────────────────────────────

/**
 * Paints the region: clear, base layer, `afterBase` (slot placeholders), overlays. With
 * `overlaysOnly` only the overlay layer is drawn (re-applying overlays over freshly painted slots).
 */
export function paintTree(root: UiNode, overlayRoots: readonly UiNode[], env: PaintEnv, overlaysOnly = false, afterBase?: () => void): void {
  const t = env.tokens;
  if (!overlaysOnly) {
    const clearStyle: Style = { fg: t.text.primary, bg: t.surface.base };
    const n = pieces(env.region, env.region, env.slots, true);
    for (let i = 0; i < n; i++) {
      const p = piece(i);
      env.target.fill({ x: p.x0, y: p.y0, width: p.x1 - p.x0, height: p.y1 - p.y0 }, clearStyle);
    }
    for (const c of root.children) walk(c, NO_INHERIT, true, env);
    afterBase?.();
  }
  for (const o of overlayRoots) {
    if (o.props.scrim === true) {
      // Over a freshly painted slot (overlaysOnly) the scrim must be idempotent: the owner may have
      // repainted only part of it.
      if (overlaysOnly) dimCells(env.target, env.region.x0, env.region.y0, env.region.x1, env.region.y1, t.surface.scrim);
      else applyScrim(env.target, env.region, t);
    }
    walk(o, inheritedAt(o.parent, t), false, env);
  }
}

/** The style inherited at `node` (walking up from the root), for overlay roots. */
function inheritedAt(node: UiNode | null, tokens: ThemeTokens): Inherited {
  const chain: UiNode[] = [];
  for (let n = node; n !== null; n = n.parent) chain.push(n);
  let inh = NO_INHERIT;
  for (let i = chain.length - 1; i >= 0; i--) inh = inheritFrom(chain[i]!.props as StyleProps, inh, tokens);
  return inh;
}

function walk(node: UiNode, inh: Inherited, base: boolean, env: PaintEnv): void {
  if (!node.visible) return;
  if (base && node.overlay) return;
  const r = env.region;
  const b = node.bounds;
  if (b.x1 <= r.x0 || b.x0 >= r.x1 || b.y1 <= r.y0 || b.y0 >= r.y1) return;
  const props = node.props;
  switch (node.kind) {
    case 'box':
    case 'scroll': {
      paintBox(node, inh, base, env);
      const childInh = inheritFrom(props as StyleProps, inh, env.tokens);
      for (const c of node.children) walk(c, childInh, base, env);
      if (node.kind === 'scroll' && props.scrollbar !== false) paintScrollbar(node, base, env);
      break;
    }
    case 'text':
    case 'loose':
      paintText(node, inheritFrom(props as StyleProps, inh, env.tokens), base, env);
      break;
    case 'input':
      paintInput(node, inh, base, env);
      break;
    case 'canvas':
      paintCanvas(node, base, env);
      break;
    default:
      break;
  }
  paintStates(node, base, env);
}

function paintBox(node: UiNode, inh: Inherited, base: boolean, env: PaintEnv): void {
  const props = propsOf<BoxProps>(node);
  const t = env.tokens;
  const bg = colorOf(props.bg, t);
  const n = pieces(node.clip, env.region, env.slots, base);
  if (n === 0) return;
  if (bg !== undefined) {
    const fg = colorOf(props.fg, t) ?? inh.fg;
    const style: Style = fg !== undefined ? { fg, bg } : { bg };
    for (let i = 0; i < n; i++) {
      const p = piece(i);
      env.target.fill({ x: p.x0, y: p.y0, width: p.x1 - p.x0, height: p.y1 - p.y0 }, style);
    }
  }
  if (!hasBorder(node.props)) return;
  const focused = env.focused === node && props.focusStyle === undefined;
  const color = focused ? t.focus.ring : (colorOf(props.borderColor, t) ?? t.border.normal);
  const titleStyle: Style = { fg: focused ? t.focus.ring : t.text.secondary, attrs: Attr.Bold };
  const style: Style = { fg: color };
  const border = props.border as BorderStyle;
  for (let i = 0; i < n; i++) {
    const p = piece(i);
    const s = surfaceFor(env, p, node.x, node.y, node.width, node.height);
    const dx = s === env.target ? 0 : -p.x0;
    const dy = s === env.target ? 0 : -p.y0;
    s.box(
      { x: node.x + dx, y: node.y + dy, width: node.width, height: node.height },
      {
        border,
        style,
        ...(props.title !== undefined ? { title: env.tier === 0 ? foldAscii(props.title, (x) => env.target.measure.graphemes(x)) : props.title, titleStyle } : {}),
        ...(props.titleAlign !== undefined ? { titleAlign: props.titleAlign } : {}),
      },
    );
  }
}

/** One painter for every canvas (painting is single-threaded and not re-entrant). */
const painter = new PixelPainter();

/**
 * Whether pictures can be drawn: half blocks (every glyph tier but ASCII: `availablePixelModes`), and
 * colours that are RGB (a 256-colour terminal gets the nearest ones; 16-colour and monochrome
 * terminals get ANSI tokens; half blocks there would be noise, so screens fall back to text).
 */
export function picturesWork(tier: GlyphTier, tokens: ThemeTokens): boolean {
  return tier >= 1 && tokens.accent.primary >>> 24 === ColorKind.Rgb;
}

function paintCanvas(node: UiNode, base: boolean, env: PaintEnv): void {
  if (node.width <= 0 || node.height <= 0 || !picturesWork(env.tier, env.tokens)) return;
  const n = pieces(node.clip, env.region, env.slots, base);
  if (n === 0) return;
  painter.load(env.target, node.x, node.y, node.width, node.height);
  propsOf<CanvasProps>(node).draw(painter, { t: env.time, theme: env.tokens, reducedMotion: env.reducedMotion });
  for (let i = 0; i < n; i++) painter.flush(env.target, node.x, node.y, piece(i));
}

/** Styles per run of a text node (owner props over the inherited style, then each span). */
function runStyles(node: UiNode, inh: Inherited, runs: readonly { readonly spans: readonly UiNode[] }[], env: PaintEnv): Style[] {
  const t = env.tokens;
  const ownerBg = colorOf(propsOf<TextProps>(node).bg, t);
  const ownerLink = safeLink(propsOf<TextProps>(node).link);
  const out: Style[] = [];
  for (const run of runs) {
    let fg = inh.fg;
    let bg = ownerBg;
    let attrs = inh.attrs;
    let link = ownerLink;
    for (const span of run.spans) {
      const sp = propsOf<TextProps>(span);
      fg = colorOf(sp.fg, t) ?? fg;
      bg = colorOf(sp.bg, t) ?? bg;
      attrs = attrsOf(sp, attrs);
      link = safeLink(sp.link) ?? link;
    }
    const linkId = link !== undefined && env.links !== undefined ? env.links.intern(link) : 0;
    out.push({
      ...(fg !== undefined ? { fg } : {}),
      ...(bg !== undefined ? { bg } : {}),
      attrs,
      ...(linkId !== 0 ? { link: linkId } : {}),
    });
  }
  return out;
}

function paintText(node: UiNode, inh: Inherited, base: boolean, env: PaintEnv): void {
  if (node.width <= 0 || node.height <= 0) return;
  const n = pieces(node.clip, env.region, env.slots, base);
  if (n === 0) return;
  const props = propsOf<TextProps>(node);
  const cache = textCacheOf(node, env.target.measure, env.tier);
  if (cache.g.length === 0) return;
  const wrap: WrapMode = node.kind === 'loose' ? 'wrap' : (props.wrap ?? 'wrap');
  const lines = linesFor(cache, node.width, wrap);
  const styles = runStyles(node, inh, cache.runs, env);
  const align = props.align ?? 'left';
  const right = node.x + node.width;
  for (let i = 0; i < n; i++) {
    const p = piece(i);
    const s = surfaceFor(env, p, node.x, node.y, node.width, node.height);
    const dx = s === env.target ? 0 : -p.x0;
    const dy = s === env.target ? 0 : -p.y0;
    const rows = Math.min(lines.length, node.height);
    for (let li = 0; li < rows; li++) {
      const y = node.y + li;
      if (y < p.y0 || y >= p.y1) continue;
      const line = lines[li]!;
      const free = node.width - line.width;
      const lx = node.x + (free <= 0 || align === 'left' ? 0 : align === 'right' ? free : Math.floor(free / 2));
      for (const seg of line.segs) {
        const x = lx + seg.x;
        if (x >= right) break;
        s.text(x + dx, y + dy, seg.text, styles[seg.run], right - x);
      }
    }
  }
}

function paintInput(node: UiNode, inh: Inherited, base: boolean, env: PaintEnv): void {
  if (node.width <= 0 || node.height <= 0) return;
  const props = propsOf<InputProps>(node);
  const t = env.tokens;
  const focused = env.focused === node;
  const view = inputView(node, env.target.measure, env.tier, focused);
  const bg = colorOf(props.bg, t) ?? t.surface.sunken;
  const fg = colorOf(props.fg, t) ?? inh.fg ?? t.text.primary;
  const attrs = attrsOf(props, inh.attrs);
  const n = pieces(node.clip, env.region, env.slots, base);
  for (let i = 0; i < n; i++) {
    const p = piece(i);
    env.target.fill({ x: p.x0, y: p.y0, width: p.x1 - p.x0, height: p.y1 - p.y0 }, { fg, bg });
    // Inputs scroll sideways: always draw through a view of the field so nothing spills out.
    const x0 = Math.max(p.x0, node.x);
    const x1 = Math.min(p.x1, node.x + node.width);
    const y0 = Math.max(p.y0, node.y);
    const y1 = Math.min(p.y1, node.y + 1);
    if (x1 <= x0 || y1 <= y0) continue;
    const s = env.target.view({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    const m = env.target.measure;
    // Tier 0: ASCII, with every character keeping its cells (the cursor counts the real value's).
    const shown = env.tier === 0 ? foldAsciiFixed(view.text, (x) => m.graphemes(x), (g) => m.graphemeWidth(g)) : view.text;
    if (view.placeholder) s.text(node.x - x0, 0, shown, { fg: t.text.muted, bg, attrs: Attr.Italic });
    else s.text(node.x - x0 - view.scroll, 0, shown, { fg, bg, attrs });
  }
  if (focused) env.cursor = { x: node.x + view.cursorColumn - view.scroll, y: node.y, visible: true, shape: 'bar' };
}

function paintScrollbar(node: UiNode, base: boolean, env: PaintEnv): void {
  const inset = hasBorder(node.props) ? 1 : 0;
  const x = node.x + node.width - 1 - inset;
  const top = node.y + inset;
  const rows = node.height - 2 * inset;
  if (rows <= 0 || x < node.x) return;
  const inner = childClipOf(node);
  const viewport = Math.max(1, inner.y1 - inner.y0);
  const content = node.contentHeight;
  const t = env.tokens;
  const n = pieces(node.clip, env.region, env.slots, base);
  for (let i = 0; i < n; i++) {
    const p = piece(i);
    if (x < p.x0 || x >= p.x1) continue;
    for (let row = 0; row < rows; row++) {
      const y = top + row;
      if (y < p.y0 || y >= p.y1) continue;
      env.target.set(x, y, ' ', {});
    }
    if (content <= viewport) continue;
    const thumb = Math.max(1, Math.round((rows * viewport) / content));
    const maxOffset = content - viewport;
    const pos = Math.round((node.scrollOffset / maxOffset) * (rows - thumb));
    for (let row = 0; row < rows; row++) {
      const y = top + row;
      if (y < p.y0 || y >= p.y1) continue;
      const on = row >= pos && row < pos + thumb;
      env.target.set(x, y, pickGlyph(on ? SCROLL_THUMB : SCROLL_TRACK, env.tier), { fg: on ? t.border.strong : t.border.subtle });
    }
  }
}

/** Focus and hover restyles, applied over everything the node and its children drew. */
function paintStates(node: UiNode, base: boolean, env: PaintEnv): void {
  const props = propsOf<BoxProps>(node);
  let style: Style | undefined;
  if (env.focused === node) {
    if (props.focusStyle !== undefined) style = restyleOf(props.focusStyle, env.tokens);
    else if (!hasBorder(node.props) && node.height === 1 && node.kind !== 'input') style = defaultFocusStyle(env);
  }
  if (props.hoverStyle !== undefined && env.hovered.has(node)) {
    const hover = restyleOf(props.hoverStyle, env.tokens);
    style = style === undefined ? hover : { ...hover, ...style };
  }
  if (style === undefined) return;
  const n = pieces(node.clip, env.region, env.slots, base);
  for (let i = 0; i < n; i++) {
    const p = piece(i);
    env.target.restyle({ x: p.x0, y: p.y0, width: p.x1 - p.x0, height: p.y1 - p.y0 }, style);
  }
}

/** The default focus highlight for one-row focusables without a border: selection colours (G1+) or reverse video (G0, where colour alone may not show). */
function defaultFocusStyle(env: PaintEnv): Style {
  if (env.tier === 0) return { attrs: Attr.Inverse };
  return { fg: env.tokens.focus.selectionFg, bg: env.tokens.focus.selectionBg };
}

// ─── Scrim ───────────────────────────────────────────────────────────────────────────────────────

/** How far a scrim pulls RGB backgrounds and foregrounds toward `surface.scrim`. */
export const SCRIM_AMOUNT = 0.45;

/** The target's storage, when it is a root surface (direct cell access for the hot loops). */
export function storageOf(target: Surface): SurfaceStorage | undefined {
  const s = (target as { readonly storage?: SurfaceStorage }).storage;
  return s !== undefined && s.cells instanceof Uint32Array ? s : undefined;
}

const CELL_WORDS = 5;

/**
 * Marks a cell a scrim has dimmed: an attribute bit the terminal is never sent (present-sgr.ts keeps
 * only the bits it knows), and which any new paint of the cell clears.
 */
const SCRIMMED = 1 << 11;

/** A picture's cell: two or more pixels in one block glyph (U+2580–U+259F). */
const isPixels = (glyph: number): boolean => glyph >= 0x2580 && glyph <= 0x259f;

/**
 * What a scrim adds to a cell besides its colours. Dim fades only the foreground, which would tear
 * the two pixels of a half block apart: where the colours are pulled, pictures go without it.
 */
const scrimBits = (glyph: number, blend: boolean): number => (blend && isPixels(glyph) ? SCRIMMED : Attr.Dim | SCRIMMED);

/**
 * Dims `region` as a modal backdrop: the Dim attribute on letters, and RGB colours pulled toward
 * the theme's scrim colour. Only for cells the UI repaints in this pass (not idempotent).
 */
export function applyScrim(target: Surface, region: Edges, tokens: ThemeTokens): void {
  if (edgesEmpty(region)) return;
  const st = storageOf(target);
  if (st === undefined) {
    target.restyle({ x: region.x0, y: region.y0, width: region.x1 - region.x0, height: region.y1 - region.y0 }, { attrs: Attr.Dim });
    return;
  }
  const scrim = tokens.surface.scrim;
  const blend = scrim >>> 24 === ColorKind.Rgb;
  const cells = st.cells;
  const x0 = Math.max(0, region.x0);
  const y0 = Math.max(0, region.y0);
  const x1 = Math.min(st.width, region.x1);
  const y1 = Math.min(st.height, region.y1);
  for (let y = y0; y < y1; y++) {
    let off = (y * st.width + x0) * CELL_WORDS;
    for (let x = x0; x < x1; x++, off += CELL_WORDS) {
      cells[off + 4] = (cells[off + 4]! | scrimBits(cells[off]!, blend)) >>> 0;
      if (!blend) continue;
      const fg = cells[off + 1]!;
      const bg = cells[off + 2]!;
      if (fg >>> 24 === ColorKind.Rgb) cells[off + 1] = mix(fg, scrim, SCRIM_AMOUNT) as Color;
      if (bg >>> 24 === ColorKind.Rgb) cells[off + 2] = mix(bg, scrim, SCRIM_AMOUNT) as Color;
    }
  }
  if (x1 > x0 && y1 > y0) st.damage.mark(x0, y0, x1 - x0, y1 - y0);
}

/**
 * Dims a slot under a scrim the way `applyScrim` dims the UI around it: the Dim attribute, and RGB
 * colours pulled toward `scrim` (when it is an RGB colour). Idempotent, so it is safe to repeat over
 * a slot every frame although its owner may repaint only part of it: SCRIMMED marks a cell as done,
 * and a cell the owner repainted (the mark cleared) is blended once again. Works on a view too (the
 * pause menu over its game).
 */
export function dimCells(target: Surface, x0: number, y0: number, x1: number, y1: number, scrim?: Color): void {
  const st = storageOf(target);
  const blend = scrim !== undefined && scrim >>> 24 === ColorKind.Rgb;
  if (st === undefined) {
    const pull = (c: Color): Color => (blend && c >>> 24 === ColorKind.Rgb ? mix(c, scrim, SCRIM_AMOUNT) : c);
    for (let y = Math.max(0, y0); y < Math.min(target.height, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(target.width, x1); x++) {
        const c = target.cellAt(x, y);
        if (c === undefined || (c.attrs & SCRIMMED) !== 0) continue;
        target.restyle({ x, y, width: 1, height: 1 }, { fg: pull(c.fg), bg: pull(c.bg), attrs: c.attrs | scrimBits(c.glyph.codePointAt(0) ?? 0, blend) });
      }
    }
    return;
  }
  const cells = st.cells;
  const ax0 = Math.max(0, x0);
  const ay0 = Math.max(0, y0);
  const ax1 = Math.min(st.width, x1);
  const ay1 = Math.min(st.height, y1);
  for (let y = ay0; y < ay1; y++) {
    let off = (y * st.width + ax0) * CELL_WORDS;
    for (let x = ax0; x < ax1; x++, off += CELL_WORDS) {
      const meta = cells[off + 4]!;
      if ((meta & SCRIMMED) !== 0) continue;
      cells[off + 4] = (meta | scrimBits(cells[off]!, blend)) >>> 0;
      if (!blend) continue;
      const fg = cells[off + 1]!;
      const bg = cells[off + 2]!;
      if (fg >>> 24 === ColorKind.Rgb) cells[off + 1] = mix(fg, scrim, SCRIM_AMOUNT) as Color;
      if (bg >>> 24 === ColorKind.Rgb) cells[off + 2] = mix(bg, scrim, SCRIM_AMOUNT) as Color;
    }
  }
  if (ax1 > ax0 && ay1 > ay0) st.damage.mark(ax0, ay0, ax1 - ax0, ay1 - ay0);
}

/** Paints a slot's placeholder (before its owner has painted). */
export function paintPlaceholder(target: Surface, node: UiNode, tokens: ThemeTokens, tier?: GlyphTier): void {
  const ph = node.props.placeholder as (StyleProps & { readonly text?: string }) | undefined;
  const c = node.clip;
  if (edgesEmpty(c)) return;
  const bg = colorOf(ph?.bg, tokens) ?? tokens.surface.sunken;
  const fg = colorOf(ph?.fg, tokens) ?? tokens.text.muted;
  target.fill({ x: c.x0, y: c.y0, width: c.x1 - c.x0, height: c.y1 - c.y0 }, { fg, bg });
  const raw = ph?.text;
  if (raw === undefined || raw === '') return;
  const text = tier === 0 ? foldAscii(raw, (x) => target.measure.graphemes(x)) : raw;
  const view = target.view({ x: c.x0, y: c.y0, width: c.x1 - c.x0, height: c.y1 - c.y0 });
  const w = target.measure.width(text);
  const x = node.x - c.x0 + Math.max(0, Math.floor((node.width - w) / 2));
  const y = node.y - c.y0 + Math.floor((node.height - 1) / 2);
  view.text(x, y, text, { fg, bg, attrs: attrsOf(ph ?? {}, 0) }, node.width);
}
