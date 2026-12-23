/**
 * Hit-testing: the topmost node under a cell, in reverse paint order (overlays last painted, so
 * first tested; within a node, later children above earlier ones).
 *
 * Pure layout boxes are transparent: a box takes the pointer only when it paints (`bg`, a border,
 * a scrim) or is interactive. An overlay with a scrim blocks everything under it, and while a focus
 * scope is active only its subtree, the overlay boxes around it (a backdrop) and overlays mounted
 * after it can be hit.
 */

import { hasBorder, type UiNode } from './node.js';

const POINTER_PROPS = ['onClick', 'onDoubleClick', 'onContextMenu', 'onWheel', 'onPointerEnter', 'onPointerLeave', 'onPointerDown', 'onPointerUp', 'onPointerMove', 'action', 'focusable', 'hoverStyle'] as const;

/** True when the node takes the pointer over its own area. */
export function occupies(node: UiNode): boolean {
  switch (node.kind) {
    case 'text':
    case 'loose':
    case 'input':
    case 'surface':
    case 'scroll':
      return true;
    case 'box': {
      const p = node.props;
      if (p.bg !== undefined || p.scrim === true || hasBorder(p)) return true;
      for (const k of POINTER_PROPS) if (p[k] !== undefined && p[k] !== false) return true;
      return false;
    }
    default:
      return false;
  }
}

/** True when some element wants pointer hover (enter/leave handlers or a hover style). */
export function wantsHoverProps(node: UiNode): boolean {
  const p = node.props;
  return p.onPointerEnter !== undefined || p.onPointerLeave !== undefined || p.hoverStyle !== undefined;
}

function inClip(node: UiNode, x: number, y: number): boolean {
  const c = node.clip;
  return x >= c.x0 && x < c.x1 && y >= c.y0 && y < c.y1;
}

function hitIn(node: UiNode, x: number, y: number, base: boolean): UiNode | null {
  if (!node.visible || (base && node.overlay)) return null;
  const b = node.bounds;
  if (x < b.x0 || x >= b.x1 || y < b.y0 || y >= b.y1) return null;
  if (node.kind !== 'text') {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const hit = hitIn(node.children[i]!, x, y, base);
      if (hit !== null) return hit;
    }
  }
  return occupies(node) && inClip(node, x, y) ? node : null;
}

/**
 * The topmost node at (x, y), or null. `scope` (the active focus scope) limits hits to its subtree
 * and to overlays that come after it in tree order.
 */
export function hitAt(container: UiNode, overlayRoots: readonly UiNode[], scope: UiNode | null, x: number, y: number): UiNode | null {
  for (let i = overlayRoots.length - 1; i >= 0; i--) {
    const o = overlayRoots[i]!;
    const hit = hitIn(o, x, y, false);
    if (hit !== null) return allowed(hit, scope, overlayRoots, i);
    if (o.props.scrim === true) return scope === null || o.isWithin(scope) || scope.isWithin(o) ? o : null;
  }
  let hit: UiNode | null = null;
  for (let i = container.children.length - 1; i >= 0 && hit === null; i--) hit = hitIn(container.children[i]!, x, y, true);
  return hit === null ? null : allowed(hit, scope, overlayRoots, -1);
}

function allowed(hit: UiNode, scope: UiNode | null, overlayRoots: readonly UiNode[], overlayIndex: number): UiNode | null {
  if (scope === null || hit.isWithin(scope)) return hit;
  // The overlay boxes around a scope (a dialog's backdrop) take clicks, so a click outside closes it.
  if (hit.overlay && scope.isWithin(hit)) return hit;
  // Overlays painted after the scope's own overlay (a toast over a dialog) stay clickable.
  if (overlayIndex >= 0) {
    const scopeIndex = overlayRoots.findIndex((o) => scope.isWithin(o));
    if (scopeIndex >= 0 && overlayIndex > scopeIndex) return hit;
  }
  return null;
}
