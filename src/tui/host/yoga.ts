/**
 * Yoga (flexbox) bindings for the host: one shared config, node creation with the host's defaults,
 * and prop application that touches a yoga setter only when its prop changed.
 *
 * Defaults (documented in `src/tui/index.ts`): boxes lay out in a **row** (CSS and Ink), and every
 * node may shrink (`flexShrink: 1`, CSS) unless told otherwise. Layout is rounded to whole cells
 * (point scale factor 1).
 */

import Yoga, { Align, Display, Edge, FlexDirection, Gutter, Justify, Overflow, PositionType, Wrap } from 'yoga-layout';
import type { Config, Node as YogaNode } from 'yoga-layout';

import type { Dimension, LayoutProps } from '../../hub/contracts/index.js';

export type { YogaNode };
export { Direction, Display, Edge, MeasureMode } from 'yoga-layout';

let config: Config | undefined;

/** The shared yoga config: whole-cell rounding, classic (non-web) behaviour otherwise. */
export function yogaConfig(): Config {
  if (config === undefined) {
    config = Yoga.Config.create();
    config.setPointScaleFactor(1);
  }
  return config;
}

/** A new yoga node with the host defaults applied. */
export function createYogaNode(row: boolean): YogaNode {
  const node = Yoga.Node.create(yogaConfig());
  node.setFlexDirection(row ? FlexDirection.Row : FlexDirection.Column);
  node.setFlexShrink(1);
  return node;
}

const FLEX_DIRECTION: Readonly<Record<NonNullable<LayoutProps['flexDirection']>, FlexDirection>> = {
  row: FlexDirection.Row,
  column: FlexDirection.Column,
  'row-reverse': FlexDirection.RowReverse,
  'column-reverse': FlexDirection.ColumnReverse,
};

const ALIGN: Readonly<Record<string, Align>> = {
  auto: Align.Auto,
  'flex-start': Align.FlexStart,
  center: Align.Center,
  'flex-end': Align.FlexEnd,
  stretch: Align.Stretch,
};

const JUSTIFY: Readonly<Record<NonNullable<LayoutProps['justifyContent']>, Justify>> = {
  'flex-start': Justify.FlexStart,
  center: Justify.Center,
  'flex-end': Justify.FlexEnd,
  'space-between': Justify.SpaceBetween,
  'space-around': Justify.SpaceAround,
  'space-evenly': Justify.SpaceEvenly,
};

/** A min/max dimension: yoga has no 'auto' there, so 'auto' clears it. */
function minMax(value: Dimension | undefined): number | `${number}%` | undefined {
  return value === 'auto' ? undefined : value;
}

/** Layout props read by `applyLayoutProps`, so a caller can skip it when none changed. */
export const LAYOUT_KEYS: readonly (keyof LayoutProps)[] = Object.freeze([
  'width',
  'height',
  'minWidth',
  'minHeight',
  'maxWidth',
  'maxHeight',
  'flexDirection',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'flexWrap',
  'alignItems',
  'alignSelf',
  'justifyContent',
  'gap',
  'rowGap',
  'columnGap',
  'padding',
  'paddingX',
  'paddingY',
  'paddingTop',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'margin',
  'marginX',
  'marginY',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'position',
  'top',
  'left',
  'right',
  'bottom',
  'overflow',
  'display',
]);

type AnyLayout = Partial<Record<keyof LayoutProps, unknown>>;

/**
 * Applies the layout props that differ between `prev` and `next` (prev undefined: those set; a
 * fresh node from `createYogaNode` already holds the defaults of the rest).
 * `rowDefault` is the element's default direction. `extraRight` adds columns of right padding (the
 * scroll container's scrollbar). Returns whether anything was set.
 */
export function applyLayoutProps(node: YogaNode, next: AnyLayout, prev: AnyLayout | undefined, rowDefault: boolean, extraRight = 0, prevExtraRight = 0): boolean {
  // A new node (prev undefined) already has every yoga default the host uses (createYogaNode), so
  // only the props it sets cross into wasm: a section mounting hundreds of nodes paid ~45 setter
  // calls per node before (SH-21).
  let changed = prev === undefined;
  const diff = (k: keyof LayoutProps): boolean => {
    if (prev === undefined) return next[k] !== undefined;
    if (prev[k] === next[k]) return false;
    changed = true;
    return true;
  };
  const n = next as LayoutProps;
  if (diff('width')) node.setWidth(n.width);
  if (diff('height')) node.setHeight(n.height);
  if (diff('minWidth')) node.setMinWidth(minMax(n.minWidth));
  if (diff('minHeight')) node.setMinHeight(minMax(n.minHeight));
  if (diff('maxWidth')) node.setMaxWidth(minMax(n.maxWidth));
  if (diff('maxHeight')) node.setMaxHeight(minMax(n.maxHeight));
  if (diff('flexDirection')) node.setFlexDirection(n.flexDirection !== undefined ? FLEX_DIRECTION[n.flexDirection] : rowDefault ? FlexDirection.Row : FlexDirection.Column);
  if (diff('flexGrow')) node.setFlexGrow(n.flexGrow ?? 0);
  if (diff('flexShrink')) node.setFlexShrink(n.flexShrink ?? 1);
  if (diff('flexBasis')) node.setFlexBasis(n.flexBasis);
  if (diff('flexWrap')) node.setFlexWrap(n.flexWrap === 'wrap' ? Wrap.Wrap : Wrap.NoWrap);
  if (diff('alignItems')) node.setAlignItems(n.alignItems !== undefined ? ALIGN[n.alignItems]! : Align.Stretch);
  if (diff('alignSelf')) node.setAlignSelf(n.alignSelf !== undefined ? ALIGN[n.alignSelf]! : Align.Auto);
  if (diff('justifyContent')) node.setJustifyContent(n.justifyContent !== undefined ? JUSTIFY[n.justifyContent] : Justify.FlexStart);
  if (diff('gap')) node.setGap(Gutter.All, n.gap);
  if (diff('rowGap')) node.setGap(Gutter.Row, n.rowGap);
  if (diff('columnGap')) node.setGap(Gutter.Column, n.columnGap);
  if (diff('padding')) node.setPadding(Edge.All, n.padding);
  if (diff('paddingX')) node.setPadding(Edge.Horizontal, n.paddingX);
  if (diff('paddingY')) node.setPadding(Edge.Vertical, n.paddingY);
  if (diff('paddingTop')) node.setPadding(Edge.Top, n.paddingTop);
  if (diff('paddingBottom')) node.setPadding(Edge.Bottom, n.paddingBottom);
  if (diff('paddingLeft')) node.setPadding(Edge.Left, n.paddingLeft);
  const rightChanged = diff('paddingRight') || extraRight !== prevExtraRight || (extraRight > 0 && (diff('padding') || diff('paddingX')));
  if (rightChanged) {
    const base = n.paddingRight ?? n.paddingX ?? n.padding;
    node.setPadding(Edge.Right, base === undefined && extraRight === 0 ? undefined : (base ?? 0) + extraRight);
  }
  if (diff('margin')) node.setMargin(Edge.All, n.margin);
  if (diff('marginX')) node.setMargin(Edge.Horizontal, n.marginX);
  if (diff('marginY')) node.setMargin(Edge.Vertical, n.marginY);
  if (diff('marginTop')) node.setMargin(Edge.Top, n.marginTop);
  if (diff('marginBottom')) node.setMargin(Edge.Bottom, n.marginBottom);
  if (diff('marginLeft')) node.setMargin(Edge.Left, n.marginLeft);
  if (diff('marginRight')) node.setMargin(Edge.Right, n.marginRight);
  if (diff('position')) node.setPositionType(n.position === 'absolute' ? PositionType.Absolute : PositionType.Relative);
  if (diff('top')) node.setPosition(Edge.Top, positionValue(n.top));
  if (diff('left')) node.setPosition(Edge.Left, positionValue(n.left));
  if (diff('right')) node.setPosition(Edge.Right, positionValue(n.right));
  if (diff('bottom')) node.setPosition(Edge.Bottom, positionValue(n.bottom));
  if (diff('overflow')) node.setOverflow(n.overflow === 'hidden' ? Overflow.Hidden : Overflow.Visible);
  if (diff('display')) node.setDisplay(n.display === 'none' ? Display.None : Display.Flex);
  return changed;
}

function positionValue(value: Dimension | undefined): number | `${number}%` | undefined {
  return value === 'auto' ? undefined : value;
}

/** Sets a 1-cell border on every edge, or none. */
export function applyBorder(node: YogaNode, on: boolean): void {
  node.setBorder(Edge.All, on ? 1 : 0);
}

/** True when a layout-relevant prop differs. */
export function layoutChanged(next: AnyLayout, prev: AnyLayout): boolean {
  for (const k of LAYOUT_KEYS) if (next[k] !== prev[k]) return true;
  return false;
}
