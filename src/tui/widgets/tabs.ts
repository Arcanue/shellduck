/**
 * Tabs and shelf chips: one-row selectors. ←/→ (h/l) move between entries while focused, a click
 * picks one, hover highlights. Tabs show the active entry with an accent and an underline; the shelf
 * draws chips and scrolls sideways to keep the active chip in view, with ◀ ▶ marks when clipped.
 */

import { useReducer, useRef, type ReactElement, type ReactNode } from 'react';

import type { ActionId, Rect } from '../../engine/contracts/index.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import { Box, Text, h } from '../components/primitives.js';
import { useGlyphTier, useIsFocused, useMeasure } from '../host/context.js';
import { GLYPHS } from './glyphs.js';
import { useFocusId } from './ids.js';

/** One tab or chip. */
export interface TabItem {
  readonly id: string;
  readonly label: string;
  /** A count or short note after the label. */
  readonly badge?: string | number;
  /** Shown before the label ('1'): the number key that opens it. */
  readonly hotkey?: string;
}

export interface TabsProps {
  readonly items: readonly TabItem[];
  readonly active: string;
  readonly onChange: (id: string) => void;
  readonly focusId?: string;
  readonly autoFocus?: boolean;
  /** Not focusable (e.g. section tabs driven by global keys). */
  readonly passive?: boolean;
}

function step(items: readonly TabItem[], active: string, by: number): string | undefined {
  if (items.length === 0) return undefined;
  const i = items.findIndex((t) => t.id === active);
  return items[(Math.max(0, i) + by + items.length) % items.length]!.id;
}

/** A tab row. */
export function Tabs(props: TabsProps): ReactElement {
  const id = useFocusId(props.focusId);
  const focused = useIsFocused(id);
  const onAction = (action: ActionId): boolean => {
    const by = action === 'nav.left' ? -1 : action === 'nav.right' ? 1 : 0;
    if (by === 0) return false;
    const next = step(props.items, props.active, by);
    if (next !== undefined && next !== props.active) props.onChange(next);
    return true;
  };
  return h(
    Box,
    {
      // Too narrow: trailing tabs are clipped rather than every label truncated.
      minWidth: 0,
      overflow: 'hidden',
      columnGap: 1,
      ...(props.passive === true ? {} : { focusable: true, focusId: id, focusStyle: {}, onAction }),
      ...(props.autoFocus === true ? { autoFocus: true } : {}),
    },
    ...props.items.map((t) => {
      const active = t.id === props.active;
      return h(
        Box,
        {
          key: t.id,
          paddingX: 1,
          flexShrink: 0,
          ...(active ? (focused ? { bg: 'focus.selectionBg' as const } : {}) : { hoverStyle: { bg: 'focus.hoverBg' as const } }),
          onClick: () => {
            if (!active) props.onChange(t.id);
          },
        },
        h(
          Text,
          { wrap: 'truncate' },
          t.hotkey !== undefined ? h(Text, { fg: 'text.muted' }, `${t.hotkey} `) : null,
          h(Text, active ? { fg: focused ? 'focus.selectionFg' : 'accent.primary', bold: true, underline: true } : { fg: 'text.secondary' }, t.label),
          t.badge !== undefined ? h(Text, { fg: 'text.muted' }, ` ${t.badge}`) : null,
        ),
      );
    }),
  );
}

export interface ShelfProps {
  readonly items: readonly TabItem[];
  readonly active: string;
  readonly onChange: (id: string) => void;
  readonly focusId?: string;
  readonly autoFocus?: boolean;
  /**
   * A click on a chip also focuses the strip (default false: the click picks the shelf and the keys
   * stay with whatever had focus, usually the list under it; Tab still reaches the strip).
   */
  readonly focusOnClick?: boolean;
}

/** Width of a shelf chip: ` label ` plus ` badge`. */
export function chipCells(item: TabItem, width: (s: string) => number): number {
  return width(item.label) + 2 + (item.badge !== undefined ? width(String(item.badge)) + 1 : 0);
}

/** A horizontally scrolling row of chips (game shelves, filters). */
export function Shelf(props: ShelfProps): ReactElement {
  const id = useFocusId(props.focusId);
  const focused = useIsFocused(id);
  const tier = useGlyphTier();
  const view = useRef({ width: 80, first: 0 });
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const items = props.items;
  const activeIndex = Math.max(0, items.findIndex((t) => t.id === props.active));
  const measure = useMeasure();
  const widths = items.map((t) => chipCells(t, (s) => measure.width(s)));
  // Scroll so the active chip is visible, keeping one cell each side for the ◀ ▶ marks.
  let first = Math.min(view.current.first, activeIndex);
  const fits = (from: number, to: number): boolean => {
    let w = from > 0 ? 2 : 0;
    for (let i = from; i <= to; i++) w += widths[i]! + (i > from ? 1 : 0);
    return w + (to < items.length - 1 ? 2 : 0) <= view.current.width;
  };
  while (first < activeIndex && !fits(first, activeIndex)) first++;
  view.current.first = first;
  let last = first;
  while (last + 1 < items.length && fits(first, last + 1)) last++;

  const onAction = (action: ActionId): boolean => {
    const by = action === 'nav.left' ? -1 : action === 'nav.right' ? 1 : 0;
    if (by === 0) return false;
    const next = activeIndex + by;
    if (next < 0 || next >= items.length) return false;
    props.onChange(items[next]!.id);
    return true;
  };
  const onLayout = (rect: Rect): void => {
    if (rect.width !== view.current.width) {
      view.current.width = rect.width;
      rerender();
    }
  };
  const chips: ReactNode[] = [];
  if (first > 0) chips.push(h(Text, { key: '<', fg: 'text.muted' }, pickGlyph(GLYPHS.moreLeft, tier)));
  for (let i = first; i <= last && i < items.length; i++) {
    const t = items[i]!;
    const active = i === activeIndex;
    chips.push(
      h(
        Box,
        {
          key: t.id,
          flexShrink: 0,
          bg: active ? (focused ? 'focus.selectionBg' : 'accent.secondary') : 'surface.raised',
          fg: active ? (focused ? 'focus.selectionFg' : 'text.onAccent') : 'text.secondary',
          ...(active ? { bold: true } : { hoverStyle: { bg: 'focus.hoverBg' } }),
          onClick: () => {
            if (!active) props.onChange(t.id);
          },
        },
        h(Text, { wrap: 'clip' }, ` ${t.label} `, t.badge !== undefined ? h(Text, { dim: !active }, `${t.badge} `) : null),
      ),
    );
  }
  if (last < items.length - 1) chips.push(h(Text, { key: '>', fg: 'text.muted' }, pickGlyph(GLYPHS.moreRight, tier)));
  return h(
    Box,
    {
      flexShrink: 0,
      columnGap: 1,
      overflow: 'hidden',
      focusable: true,
      focusId: id,
      ...(props.autoFocus === true ? { autoFocus: true } : {}),
      pointerFocus: props.focusOnClick === true,
      focusStyle: {},
      onAction,
      onLayout,
    },
    ...chips,
  );
}
