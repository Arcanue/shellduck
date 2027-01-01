/**
 * The host's element tree. One `UiNode` per host element and per text string React creates. Nodes
 * that take part in layout own a yoga node; spans (a `sudocade-text` inside a `sudocade-text`) and the
 * strings inside a text are laid out by their owning text node instead.
 *
 * After every layout pass (`layout.ts`) each node holds its rect in root cells (scroll offsets
 * applied), the clip it is painted through, and the bounds of its whole subtree, so painting,
 * hit-testing and damage never call into yoga.
 */

import type { HostElementType } from '../../hub/contracts/index.js';
import { applyBorder, applyLayoutProps, createYogaNode, type YogaNode } from './yoga.js';
import { Overflow } from 'yoga-layout';
import type { TextLayoutCache } from './text.js';

/** What a node is. */
export type NodeKind =
  /** The container React renders into. */
  | 'root'
  | 'box'
  | 'scroll'
  /** The outermost 'sudocade-text' (owns layout and the measure function). */
  | 'text'
  /** A 'sudocade-text' inside another (styles a run, no layout of its own). */
  | 'span'
  /** A string inside a text or span. */
  | 'raw'
  /** A string placed directly in a box: laid out like a text node. */
  | 'loose'
  | 'surface'
  | 'input'
  /** A pixel picture (`CanvasProps`). */
  | 'canvas';

/** Props as React hands them over (the host reads them through the contract types). */
export type AnyProps = Readonly<Record<string, unknown>>;

/** A node's props read through one of the contract prop types. */
export function propsOf<T>(node: UiNode): T {
  return node.props as unknown as T;
}

/** Props that never change what a node paints: its children paint themselves, a keymap is behaviour. */
const UNPAINTED_PROPS: ReadonlySet<string> = new Set(['children', 'keymap']);

/** Equal values, or two style-like objects (`hoverStyle`, `focusStyle`, a slot's `placeholder`) with equal fields. */
export function samePropValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // Handlers are new closures on every render; swapping one paints nothing.
  if (typeof a === 'function' && typeof b === 'function') return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) || Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  for (const k of keys) if (x[k] !== y[k]) return false;
  return true;
}

/**
 * Whether an update can change what the node paints. React hands every element of a re-rendered
 * component a new props object, so most updates change nothing: the root repaints a node only when
 * a prop other than its children, its keymap and its handlers differs (SH-21: one selection step
 * used to repaint the whole screen).
 */
export function paintPropsChanged(prev: AnyProps, next: AnyProps): boolean {
  if (prev === next) return false;
  for (const k in next) if (!UNPAINTED_PROPS.has(k) && !samePropValue(prev[k], next[k])) return true;
  for (const k in prev) if (!(k in next) && !UNPAINTED_PROPS.has(k) && prev[k] !== undefined) return true;
  return false;
}

/** A half-open rect stored as edges (no allocation when updated). */
export interface Edges {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

let nextId = 1;

/** One element or string of the UI tree. */
export class UiNode {
  readonly id = nextId++;
  readonly kind: NodeKind;
  readonly type: HostElementType | '#text' | '#root';
  props: AnyProps;
  parent: UiNode | null = null;
  readonly children: UiNode[] = [];
  /** The layout node (absent for spans and strings inside a text). */
  readonly yoga: YogaNode | undefined;
  /** String content of 'raw' and 'loose' nodes. */
  text = '';
  /** Hidden by Suspense (`hideInstance`). */
  hidden = false;
  /** Unmounted from the tree (events for it are ignored). */
  detached = false;

  // ── Layout results (layout.ts), root cells ──
  x = 0;
  y = 0;
  width = 0;
  height = 0;
  /** The visible part of the node: its rect clipped by every ancestor that clips. */
  readonly clip: Edges = { x0: 0, y0: 0, x1: 0, y1: 0 };
  /** What painting the subtree may touch (own rect plus overflowing descendants, clipped). */
  readonly bounds: Edges = { x0: 0, y0: 0, x1: 0, y1: 0 };
  /** False while the node or an ancestor is `display: none`, hidden or zero-sized. */
  visible = false;
  /** The node has been laid out at least once since it was mounted. */
  laidOut = false;
  /** Painted on the overlay layer (this node or an ancestor has `layer: 'overlay'`). */
  overlay = false;

  // ── Scroll containers ──
  /** Content height below the scroll origin (rows), after layout. */
  contentHeight = 0;
  /** The offset actually applied (the prop clamped to the content). */
  scrollOffset = 0;
  /** The largest useful offset (content height minus the viewport). */
  scrollMax = 0;

  // ── Text ──
  /** Bumped when this text's content or span styles change. */
  textVersion = 0;
  textCache: TextLayoutCache | undefined;

  // ── Canvas ──
  /** The animation tick the canvas was last drawn at. */
  canvasTick = -1;

  // ── Input ──
  /** Cursor position in graphemes (input nodes). */
  cursor = -1;
  /** Columns scrolled off the left of an input field. */
  inputScroll = 0;

  constructor(kind: NodeKind, type: HostElementType | '#text' | '#root', props: AnyProps, text = '') {
    this.kind = kind;
    this.type = type;
    this.props = props;
    this.text = text;
    this.yoga = kind === 'span' || kind === 'raw' ? undefined : createYogaNode(kind === 'box');
    if (this.yoga !== undefined && kind !== 'root') this.applyProps(undefined);
  }

  /** Pushes layout props (all of them, or those that changed since `prev`) to yoga. */
  applyProps(prev: AnyProps | undefined): boolean {
    const yoga = this.yoga;
    if (yoga === undefined) return false;
    if (this.kind === 'loose') return false;
    const scrollbar = this.kind === 'scroll' && this.props.scrollbar !== false ? 1 : 0;
    const prevScrollbar = prev === undefined ? 0 : this.kind === 'scroll' && prev.scrollbar !== false ? 1 : 0;
    let changed = applyLayoutProps(yoga, this.props, prev, this.kind === 'box', scrollbar, prevScrollbar);
    if (this.props.flexShrink === undefined && (prev === undefined || prev.flexShrink !== undefined || prev.overflow !== this.props.overflow)) {
      yoga.setFlexShrink(defaultShrink(this, this.parent));
    }
    // A new direction changes which way the children's default shrink applies.
    if (prev !== undefined && prev.flexDirection !== this.props.flexDirection) {
      for (const c of this.children) if (c.yoga !== undefined && c.props.flexShrink === undefined) c.yoga.setFlexShrink(defaultShrink(c, this));
    }
    if (this.kind === 'box' || this.kind === 'scroll') {
      const border = hasBorder(this.props);
      if (prev === undefined || border !== hasBorder(prev)) {
        applyBorder(yoga, border);
        changed = true;
      }
    }
    if (this.kind === 'scroll' && (prev === undefined || changed)) yoga.setOverflow(Overflow.Scroll);
    if (this.kind === 'input' && prev === undefined && this.props.height === undefined) yoga.setHeight(1);
    if (this.kind === 'input' && prev !== undefined && prev.height !== this.props.height && this.props.height === undefined) yoga.setHeight(1);
    return changed;
  }

  /** The 'text' node that lays this span or string out (itself for text and loose nodes). */
  textOwner(): UiNode | undefined {
    let n: UiNode | null = this;
    while (n !== null) {
      if (n.kind === 'text' || n.kind === 'loose') return n;
      if (n.kind !== 'span' && n.kind !== 'raw') return undefined;
      n = n.parent;
    }
    return undefined;
  }

  /** Inserts `child` before `before` (or appends), keeping yoga's children in the same order. */
  insert(child: UiNode, before: UiNode | null): void {
    if (child.parent !== null) child.parent.remove(child, false);
    const index = before === null ? -1 : this.children.indexOf(before);
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    child.parent = this;
    child.detached = false;
    if (this.yoga !== undefined && child.yoga !== undefined && this.kind !== 'text') {
      // Yoga children are the layout-owning children, in order.
      let yogaIndex = 0;
      for (const c of this.children) {
        if (c === child) break;
        if (c.yoga !== undefined) yogaIndex++;
      }
      this.yoga.insertChild(child.yoga, yogaIndex);
      if (child.props.flexShrink === undefined) child.yoga.setFlexShrink(defaultShrink(child, this));
    }
  }

  /** Removes `child`; `free` releases its yoga nodes (an unmount, not a move). */
  remove(child: UiNode, free: boolean): void {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (this.yoga !== undefined && child.yoga !== undefined && this.kind !== 'text') this.yoga.removeChild(child.yoga);
    child.parent = null;
    if (free) child.dispose();
  }

  /** Frees the yoga nodes of this subtree and marks every node detached. */
  dispose(): void {
    this.detached = true;
    // Unlink yoga children while they are still alive, then free bottom-up, so no yoga node is
    // ever touched after it was freed.
    if (this.yoga !== undefined && this.kind !== 'text') {
      for (const c of this.children) if (c.yoga !== undefined) this.yoga.removeChild(c.yoga);
    }
    for (const c of this.children) c.dispose();
    if (this.yoga !== undefined) {
      if (this.kind === 'text' || this.kind === 'loose') this.yoga.unsetMeasureFunc();
      this.yoga.free();
    }
  }

  /** True when `ancestor` is this node or one of its ancestors. */
  isWithin(ancestor: UiNode): boolean {
    let n: UiNode | null = this;
    while (n !== null) {
      if (n === ancestor) return true;
      n = n.parent;
    }
    return false;
  }
}

/** The box draws a border (and yoga reserves a cell on each side for it). */
export function hasBorder(props: AnyProps): boolean {
  return props.border !== undefined && props.border !== 'none';
}

/** Every host element type the reconciler accepts. */
export const KIND_OF_TYPE: Readonly<Record<HostElementType, NodeKind>> = Object.freeze({
  'sudocade-box': 'box',
  'sudocade-text': 'text',
  'sudocade-surface': 'surface',
  'sudocade-scroll': 'scroll',
  'sudocade-input': 'input',
  'sudocade-canvas': 'canvas',
});

/** Focusable: `focusable: true`, or a text field unless `focusable: false`. */
export function isFocusable(node: UiNode): boolean {
  const f = node.props.focusable;
  return f === true || (node.kind === 'input' && f !== false);
}

/**
 * The flexShrink a node gets when its props do not set one. Yoga has no CSS `min-height: auto`, so
 * this approximates it: in a column, boxes and text keep their content height (they would
 * otherwise be squeezed to nothing by a tall sibling) and only scroll views, clipping boxes and
 * slots give up height; in a row everything may shrink (text truncates); content inside a scroll
 * view never shrinks (it scrolls).
 */
export function defaultShrink(child: UiNode, parent: UiNode | null): number {
  if (parent === null || parent.kind === 'text') return 1;
  if (parent.kind === 'scroll') return 0;
  const dir = parent.props.flexDirection ?? (parent.kind === 'box' ? 'row' : 'column');
  if (dir === 'row' || dir === 'row-reverse') return 1;
  if (child.kind === 'scroll' || child.kind === 'surface' || child.kind === 'canvas' || child.props.overflow === 'hidden') return 1;
  return 0;
}
