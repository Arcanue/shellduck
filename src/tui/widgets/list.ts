/**
 * List: a virtualised, keyboard- and mouse-driven list of one-row (or fixed-height) items.
 *
 * - Only the visible rows render, so a 10 000-item list costs what its viewport costs.
 * - Selection is controlled (`selected`, `onSelect`) and sticky: with `getKey`, when the items change
 *   (a filter, a refresh) the selection follows the same item to its new index.
 * - ↑/↓ (or k/j) move, PgUp/PgDn page, Home/End jump, Enter activates; at the first or last row the
 *   arrow is left unhandled so focus can move on to the next widget.
 * - Hover highlights without selecting, a click selects, a double click activates, the wheel scrolls
 *   the view without moving the selection (report 03 §4.12).
 */

import { useEffect, useReducer, useRef, type ReactElement, type ReactNode } from 'react';

import type { ActionId, Keymap, Rect } from '../../engine/contracts/index.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import type { Dimension, UiPointerEvent } from '../../hub/contracts/index.js';
import { Box, Column, SelectedRowContext, Text, h } from '../components/primitives.js';
import { useGlyphTier, useIsFocused } from '../host/context.js';
import { GLYPHS } from './glyphs.js';
import { useFocusId } from './ids.js';

/** What `renderItem` knows about a row. */
export interface ListItemState {
  readonly index: number;
  readonly selected: boolean;
  /** The list has keyboard focus. */
  readonly focused: boolean;
}

export interface ListProps<T> {
  readonly items: readonly T[];
  readonly selected: number;
  readonly onSelect: (index: number) => void;
  readonly onActivate?: (index: number) => void;
  /** A row's content (a string or Text). Rows are `itemHeight` tall and clipped. */
  readonly renderItem: (item: T, state: ListItemState) => ReactNode;
  /** Stable item identity: keeps the selection on the same item when `items` change. */
  readonly getKey?: (item: T, index: number) => string;
  readonly itemHeight?: number;
  /** Height (default: grow to fill the parent). */
  readonly height?: Dimension;
  readonly width?: Dimension;
  readonly focusId?: string;
  readonly autoFocus?: boolean;
  /** An extra keymap for this list's context ('picker'). */
  readonly keymap?: Keymap;
  /** Actions the list does not handle itself. */
  readonly onAction?: (action: ActionId) => boolean | void;
  readonly emptyText?: string;
  /** Draw a scrollbar when items overflow (default true). */
  readonly scrollbar?: boolean;
  /** Show the selection marker column (default true). */
  readonly marker?: boolean;
}

/** Rows a wheel notch scrolls a list. */
export const LIST_WHEEL_ROWS = 3;

/** The offset that keeps `selected` visible, given the previous offset. */
export function followSelection(offset: number, selected: number, rows: number, count: number): number {
  let o = offset;
  if (selected >= 0) {
    if (selected < o) o = selected;
    else if (selected >= o + rows) o = selected - rows + 1;
  }
  return Math.max(0, Math.min(o, Math.max(0, count - rows)));
}

/** A virtualised list with sticky selection. */
export function List<T>(props: ListProps<T>): ReactElement {
  const id = useFocusId(props.focusId);
  const focused = useIsFocused(id);
  const tier = useGlyphTier();
  const itemHeight = Math.max(1, props.itemHeight ?? 1);
  const count = props.items.length;
  const view = useRef({ offset: 0, selected: -1, rows: typeof props.height === 'number' ? Math.max(1, Math.floor(props.height / itemHeight)) : 10 });
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const selected = count === 0 ? -1 : Math.min(Math.max(0, props.selected), count - 1);
  const rows = view.current.rows;

  // Follow the selection only when it moved; the wheel may scroll it out of view meanwhile.
  let offset = view.current.offset;
  if (view.current.selected !== selected) {
    offset = followSelection(offset, selected, rows, count);
    view.current.selected = selected;
  }
  offset = Math.max(0, Math.min(offset, Math.max(0, count - rows)));
  view.current.offset = offset;

  // Sticky selection: when the items change, follow the selected item's key to its new index. Only
  // when the parent left `selected` alone: a parent that rebuilds its items every render (a fresh
  // array from a filter) and moves the selection in the same render chose that index itself.
  const sticky = useRef<{ key: string | undefined; items: readonly T[] | undefined; selected: number }>({ key: undefined, items: undefined, selected: props.selected });
  const getKey = props.getKey;
  const onSelect = props.onSelect;
  useEffect(() => {
    const memo = sticky.current;
    const itemsChanged = memo.items !== undefined && memo.items !== props.items;
    const parentMoved = memo.selected !== props.selected;
    memo.items = props.items;
    memo.selected = props.selected;
    if (getKey === undefined || count === 0) {
      memo.key = undefined;
      return;
    }
    if (itemsChanged && !parentMoved && memo.key !== undefined) {
      const prev = memo.key;
      const at = props.items.findIndex((item, i) => getKey(item, i) === prev);
      if (at >= 0 && at !== selected) {
        onSelect(at);
        return;
      }
    }
    memo.key = selected >= 0 ? getKey(props.items[selected]!, selected) : undefined;
  }, [props.items, props.selected, selected, getKey, onSelect, count]);

  useEffect(() => {
    if (count > 0 && props.selected !== selected) onSelect(selected);
  }, [count, props.selected, selected, onSelect]);

  const move = (to: number): boolean => {
    if (count === 0) return false;
    const next = Math.max(0, Math.min(count - 1, to));
    if (next === selected) return false;
    props.onSelect(next);
    return true;
  };
  const onAction = (action: ActionId): boolean => {
    switch (action) {
      case 'nav.up':
        return move(selected - 1);
      case 'nav.down':
        return move(selected + 1);
      case 'nav.pageUp':
        return move(selected - Math.max(1, rows - 1)) || count > 0;
      case 'nav.pageDown':
        return move(selected + Math.max(1, rows - 1)) || count > 0;
      case 'nav.first':
        return move(0) || count > 0;
      case 'nav.last':
        return move(count - 1) || count > 0;
      case 'nav.confirm':
        if (selected >= 0 && props.onActivate !== undefined) {
          props.onActivate(selected);
          return true;
        }
        return props.onAction?.(action) === true;
      default:
        return props.onAction?.(action) === true;
    }
  };
  const onWheel = (ev: UiPointerEvent): void => {
    if (ev.wheel !== 'up' && ev.wheel !== 'down') return;
    const max = Math.max(0, count - rows);
    const next = Math.max(0, Math.min(max, view.current.offset + (ev.wheel === 'up' ? -LIST_WHEEL_ROWS : LIST_WHEEL_ROWS)));
    if (next !== view.current.offset) {
      view.current.offset = next;
      rerender();
    }
    ev.stopPropagation();
  };
  const onLayout = (rect: Rect): void => {
    const r = Math.max(1, Math.floor(rect.height / itemHeight));
    if (r !== view.current.rows) {
      view.current.rows = r;
      view.current.offset = followSelection(view.current.offset, selected, r, count);
      rerender();
    }
  };

  const marker = props.marker !== false;
  const children: ReactNode[] = [];
  const end = Math.min(count, offset + rows);
  for (let i = offset; i < end; i++) {
    const item = props.items[i]!;
    const isSelected = i === selected;
    const content = props.renderItem(item, { index: i, selected: isSelected, focused });
    // A selected row in a focused list paints everything in focus.selectionFg (SelectedRowContext).
    const lit = isSelected && focused;
    const row = h(
      Box,
      {
        height: itemHeight,
        flexShrink: 0,
        overflow: 'hidden',
        ...(isSelected ? { bg: focused ? 'focus.selectionBg' : 'surface.raised', fg: focused ? 'focus.selectionFg' : 'text.primary', bold: focused } : { fg: 'text.primary', hoverStyle: { bg: 'focus.hoverBg' } }),
        onClick: () => {
          if (i !== selected) props.onSelect(i);
        },
        onDoubleClick: () => props.onActivate?.(i),
      },
      // The marker keeps its accent on the focused row where it reads on focus.selectionBg (keepFg),
      // else it is pulled towards focus.selectionFg.
      marker ? h(Text, { fg: isSelected ? 'accent.primary' : 'text.muted', keepFg: true, wrap: 'clip' }, isSelected ? pickGlyph(GLYPHS.selected, tier) : ' ') : null,
      typeof content === 'string' ? h(Text, { wrap: 'truncate', flexGrow: 1 }, content) : h(Box, { flexGrow: 1, overflow: 'hidden' }, content),
    );
    children.push(h(SelectedRowContext.Provider, { key: props.getKey !== undefined ? props.getKey(item, i) : i, value: lit }, row));
  }
  // The explanation of an empty list wraps over the rows it has (it often says how items appear).
  if (count === 0 && props.emptyText !== undefined) children.push(h(Text, { key: 'empty', fg: 'text.muted', wrap: 'wrap', flexShrink: 1 }, props.emptyText));

  const showBar = props.scrollbar !== false && count > rows;
  return h(
    Box,
    {
      focusable: true,
      focusId: id,
      ...(props.autoFocus === true ? { autoFocus: true } : {}),
      ...(props.keymap !== undefined ? { keymap: props.keymap } : {}),
      // Without a fixed height a list fills its room and fits it: it shrinks too, so the rows it drew last
      // (a screen kept behind another, shown again in a smaller window) never hold it taller than its room.
      ...(props.height !== undefined ? { height: props.height } : { flexGrow: 1, flexShrink: 1 }),
      ...(props.width !== undefined ? { width: props.width } : {}),
      // Focus shows on the selected row, not as a whole-list highlight.
      focusStyle: {},
      onAction,
      onWheel,
    },
    h(Column, { flexGrow: 1, overflow: 'hidden', onLayout }, ...children),
    showBar ? h(ScrollBar, { offset, visible: rows, count, height: rows * itemHeight }) : null,
  );
}

/** A one-column scrollbar for virtualised views: `visible` of `count` items from `offset`, `height` rows tall. */
export function ScrollBar(props: { readonly offset: number; readonly visible: number; readonly count: number; readonly height: number }): ReactElement {
  const tier = useGlyphTier();
  const { offset, visible, count } = props;
  const rows = Math.max(1, props.height);
  const thumb = Math.max(1, Math.min(rows, Math.round((rows * visible) / Math.max(1, count))));
  const max = Math.max(1, count - visible);
  const pos = Math.round((Math.min(offset, max) / max) * (rows - thumb));
  const track = pickGlyph(GLYPHS.scrollTrack, tier);
  const bar = pickGlyph(GLYPHS.scrollThumb, tier);
  const lines: ReactNode[] = [];
  for (let r = 0; r < rows; r++) {
    const on = r >= pos && r < pos + thumb;
    lines.push(h(Text, { key: r, fg: on ? 'border.strong' : 'border.subtle', wrap: 'clip' }, on ? bar : track));
  }
  return h(Column, { width: 1, flexShrink: 0 }, ...lines);
}
