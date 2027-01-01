/**
 * The layout pass: yoga computes the flexbox layout, then one walk turns yoga's parent-relative
 * numbers into what painting and input need, stored on each node:
 *
 * - `x, y, width, height`: the rect in root cells, with every scroll container's offset applied;
 * - `clip`: the visible part (ancestors with `overflow: 'hidden'` and scroll containers clip);
 * - `bounds`: what the subtree may paint (its own clip plus overflowing descendants);
 * - `visible`, `overlay`.
 *
 * The same walk collects, in tree (paint) order: overlay roots, slots, focusables and focus scopes,
 * and reports every node whose visible area changed as damage, so moved and resized nodes repaint
 * where they were and where they are.
 */

import { Edge } from 'yoga-layout';

import type { Damage } from './damage.js';
import { hasBorder, isFocusable, type Edges, type UiNode } from './node.js';
import { Direction } from './yoga.js';

/** What one layout pass collected. Arrays are reused between passes. */
export interface LayoutCollections {
  /** Top-most overlay-layer nodes ('layer: overlay' whose parent is on the base layer). */
  readonly overlayRoots: UiNode[];
  /** Visible 'sudocade-surface' slots. */
  readonly slots: UiNode[];
  /** Visible 'sudocade-canvas' pictures. */
  readonly canvases: UiNode[];
  /** Focusable, enabled, visible nodes. */
  readonly focusables: UiNode[];
  /** Mounted, visible `focusScope` boxes. */
  readonly scopes: UiNode[];
  /** Nodes with `onLayout` whose rect changed. */
  readonly layoutChanged: UiNode[];
  /** Scroll nodes whose `offset` prop was out of range (clamped; told through `onScroll`). */
  readonly clamped: UiNode[];
  /** Overlay roots with `scrim`. */
  scrims: number;
  /** Visible nodes with hover behaviour. */
  hoverables: number;
}

/** Fresh, empty collections. */
export function createCollections(): LayoutCollections {
  return { overlayRoots: [], slots: [], canvases: [], focusables: [], scopes: [], layoutChanged: [], clamped: [], scrims: 0, hoverables: 0 };
}

/** Runs yoga for a `width × height` root and syncs every node. */
export function runLayout(root: UiNode, width: number, height: number, damage: Damage, out: LayoutCollections): void {
  const yoga = root.yoga!;
  yoga.setWidth(width);
  yoga.setHeight(height);
  yoga.calculateLayout(width, height, Direction.LTR);
  out.overlayRoots.length = 0;
  out.canvases.length = 0;
  out.slots.length = 0;
  out.focusables.length = 0;
  out.scopes.length = 0;
  out.layoutChanged.length = 0;
  out.clamped.length = 0;
  out.scrims = 0;
  out.hoverables = 0;
  root.x = 0;
  root.y = 0;
  root.width = width;
  root.height = height;
  root.clip.x0 = 0;
  root.clip.y0 = 0;
  root.clip.x1 = width;
  root.clip.y1 = height;
  root.visible = true;
  root.laidOut = true;
  root.bounds.x0 = 0;
  root.bounds.y0 = 0;
  root.bounds.x1 = width;
  root.bounds.y1 = height;
  for (const c of root.children) sync(c, 0, 0, root.clip, false, true, damage, out);
}

function sync(node: UiNode, px: number, py: number, parentClip: Edges, parentOverlay: boolean, parentVisible: boolean, damage: Damage, out: LayoutCollections): void {
  const yoga = node.yoga;
  if (yoga === undefined) return;
  const props = node.props;
  const x = px + yoga.getComputedLeft();
  const y = py + yoga.getComputedTop();
  const width = yoga.getComputedWidth();
  const height = yoga.getComputedHeight();
  const visible = parentVisible && !node.hidden && props.display !== 'none';
  const overlay = parentOverlay || props.layer === 'overlay';

  const clip = node.clip;
  const ox0 = clip.x0;
  const oy0 = clip.y0;
  const ox1 = clip.x1;
  const oy1 = clip.y1;
  const moved = !node.laidOut || node.x !== x || node.y !== y || node.width !== width || node.height !== height || node.visible !== visible;
  // Hidden now and at the last layout: its subtree was marked hidden then (and nodes mounted into it
  // since start hidden), so a screen kept mounted behind another (the shell's Games) costs one node.
  const stillHidden = !visible && node.laidOut && !node.visible;

  node.x = x;
  node.y = y;
  node.width = width;
  node.height = height;
  node.visible = visible;
  node.overlay = overlay;
  if (visible) {
    clip.x0 = Math.max(parentClip.x0, x);
    clip.y0 = Math.max(parentClip.y0, y);
    clip.x1 = Math.min(parentClip.x1, x + width);
    clip.y1 = Math.min(parentClip.y1, y + height);
    if (clip.x1 < clip.x0) clip.x1 = clip.x0;
    if (clip.y1 < clip.y0) clip.y1 = clip.y0;
  } else {
    clip.x0 = clip.x1 = Math.max(parentClip.x0, Math.min(x, parentClip.x1));
    clip.y0 = clip.y1 = Math.max(parentClip.y0, Math.min(y, parentClip.y1));
  }
  const clipChanged = clip.x0 !== ox0 || clip.y0 !== oy0 || clip.x1 !== ox1 || clip.y1 !== oy1;
  if (moved || clipChanged || !node.laidOut) {
    damage.add(ox0, oy0, ox1, oy1);
    damage.addEdges(clip);
  }
  // Only shown rects are reported: a hidden node's rect (yoga's zeros under display: none) would make
  // a screen kept mounted behind another re-render to that size, and again when it is shown.
  if (moved && visible && props.onLayout !== undefined) out.layoutChanged.push(node);
  node.laidOut = true;

  if (visible) {
    if (overlay && !parentOverlay) {
      out.overlayRoots.push(node);
      if (props.scrim === true) out.scrims++;
    }
    if (node.kind === 'surface' && clip.x1 > clip.x0 && clip.y1 > clip.y0) out.slots.push(node);
    if (node.kind === 'canvas' && clip.x1 > clip.x0 && clip.y1 > clip.y0) out.canvases.push(node);
    if (isFocusable(node) && props.disabled !== true) out.focusables.push(node);
    if (props.focusScope === true) out.scopes.push(node);
    if (props.onPointerEnter !== undefined || props.onPointerLeave !== undefined || props.hoverStyle !== undefined) out.hoverables++;
  }

  const b = node.bounds;
  b.x0 = clip.x0;
  b.y0 = clip.y0;
  b.x1 = clip.x1;
  b.y1 = clip.y1;
  if (node.children.length === 0 || node.kind === 'text' || stillHidden) return;

  // Children are clipped by containers that clip: scroll views and overflow: hidden boxes, inside
  // their border. Others pass their parent's clip through (children may overflow them).
  let childClip = parentClip;
  let cy = y;
  if (node.kind === 'scroll' || props.overflow === 'hidden') {
    const inset = hasBorder(props) ? 1 : 0;
    const inner = scratchClip(node);
    inner.x0 = Math.max(parentClip.x0, x + inset);
    inner.y0 = Math.max(parentClip.y0, y + inset);
    inner.x1 = Math.min(parentClip.x1, x + width - inset);
    inner.y1 = Math.min(parentClip.y1, y + height - inset);
    if (node.kind === 'scroll' && props.scrollbar !== false) inner.x1 = Math.min(inner.x1, x + width - inset - 1);
    if (inner.x1 < inner.x0) inner.x1 = inner.x0;
    if (inner.y1 < inner.y0) inner.y1 = inner.y0;
    childClip = inner;
  }
  if (node.kind === 'scroll') {
    let bottom = 0;
    for (const c of node.children) {
      const cyoga = c.yoga;
      if (cyoga === undefined || c.props.display === 'none' || c.props.position === 'absolute') continue;
      bottom = Math.max(bottom, cyoga.getComputedTop() + cyoga.getComputedHeight() + Math.max(0, cyoga.getComputedMargin(Edge.Bottom)));
    }
    const inset = hasBorder(props) ? 1 : 0;
    const padBottom = yoga.getComputedPadding(Edge.Bottom);
    const padTop = yoga.getComputedPadding(Edge.Top);
    node.contentHeight = Math.max(0, bottom + padBottom - inset - padTop);
    const viewport = Math.max(0, height - 2 * inset - padTop - padBottom);
    const max = Math.max(0, node.contentHeight - viewport);
    const wanted = typeof props.offset === 'number' && Number.isFinite(props.offset) ? Math.trunc(props.offset) : 0;
    node.scrollMax = max;
    const offset = Math.min(max, Math.max(0, wanted));
    if (offset !== wanted && typeof props.onScroll === 'function') out.clamped.push(node);
    if (offset !== node.scrollOffset) {
      node.scrollOffset = offset;
      damage.addEdges(clip);
    }
    cy = y - offset;
  }
  for (const c of node.children) {
    sync(c, x, cy, childClip, overlay, visible, damage, out);
    if (!c.visible) continue;
    const cb = c.bounds;
    if (cb.x1 <= cb.x0 || cb.y1 <= cb.y0) continue;
    if (cb.x0 < b.x0) b.x0 = cb.x0;
    if (cb.y0 < b.y0) b.y0 = cb.y0;
    if (cb.x1 > b.x1) b.x1 = cb.x1;
    if (cb.y1 > b.y1) b.y1 = cb.y1;
  }
}

const innerClips = new WeakMap<UiNode, Edges>();

/** A per-node edges object for the clip its children get (allocated once per clipping node). */
function scratchClip(node: UiNode): Edges {
  let e = innerClips.get(node);
  if (e === undefined) {
    e = { x0: 0, y0: 0, x1: 0, y1: 0 };
    innerClips.set(node, e);
  }
  return e;
}

/** The clip a clipping container gives its children (after layout), or its own clip. */
export function childClipOf(node: UiNode): Edges {
  return innerClips.get(node) ?? node.clip;
}
