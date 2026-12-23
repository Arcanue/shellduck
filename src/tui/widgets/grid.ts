/**
 * Grid: fixed-size cells flowing left to right, as many columns as fit, virtualised by row. Arrow
 * keys move in two dimensions (unhandled at the edges, so focus can leave), Enter activates, the
 * mouse works like the List (hover, click selects, double click activates, wheel scrolls).
 */

import { useReducer, useRef, type ReactElement, type ReactNode } from 'react';

import type { ActionId, Keymap, Rect } from '../../engine/contracts/index.js';
import type { Dimension, UiPointerEvent } from '../../hub/contracts/index.js';
import { Box, Column, h } from '../components/primitives.js';
import { useIsFocused } from '../host/context.js';
import { useFocusId } from './ids.js';
import { ScrollBar, followSelection, type ListItemState } from './list.js';

export interface GridProps<T> {
  readonly items: readonly T[];
  readonly selected: number;
  readonly onSelect: (index: number) => void;
  readonly onActivate?: (index: number) => void;
  readonly renderCell: (item: T, state: ListItemState) => ReactNode;
  readonly getKey?: (item: T, index: number) => string;
  /** Cell size in cells (content box; the grid adds no borders). */
  readonly cellWidth: number;
  readonly cellHeight: number;
  /** Space between cells (default 1 column, 0 rows). */
  readonly columnGap?: number;
  readonly rowGap?: number;
  readonly height?: Dimension;
  readonly focusId?: string;
  readonly autoFocus?: boolean;
  readonly keymap?: Keymap;
  readonly onAction?: (action: ActionId) => boolean | void;
}

/** Columns that fit `width` cells. */
export function gridColumns(width: number, cellWidth: number, gap: number): number {
  return Math.max(1, Math.floor((width + gap) / (cellWidth + gap)));
}

/** A virtualised 2-D grid of equal cells. */
export function Grid<T>(props: GridProps<T>): ReactElement {
  const id = useFocusId(props.focusId);
  const focused = useIsFocused(id);
  const colGap = props.columnGap ?? 1;
  const rowGap = props.rowGap ?? 0;
  const count = props.items.length;
  const view = useRef({ width: 40, height: 10, offset: 0, selected: -1 });
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const columns = gridColumns(view.current.width, props.cellWidth, colGap);
  const rowStride = props.cellHeight + rowGap;
  const visibleRows = Math.max(1, Math.floor((view.current.height + rowGap) / rowStride));
  const totalRows = Math.ceil(count / columns);
  const selected = count === 0 ? -1 : Math.min(Math.max(0, props.selected), count - 1);
  const selRow = selected < 0 ? -1 : Math.floor(selected / columns);
  let offset = view.current.offset;
  if (view.current.selected !== selected) {
    offset = followSelection(offset, selRow, visibleRows, totalRows);
    view.current.selected = selected;
  }
  offset = Math.max(0, Math.min(offset, Math.max(0, totalRows - visibleRows)));
  view.current.offset = offset;

  const move = (to: number): boolean => {
    if (to < 0 || to >= count || to === selected) return false;
    props.onSelect(to);
    return true;
  };
  const onAction = (action: ActionId): boolean => {
    const col = selected % columns;
    switch (action) {
      case 'nav.left':
        return col > 0 && move(selected - 1);
      case 'nav.right':
        return col < columns - 1 && move(selected + 1);
      case 'nav.up':
        return move(selected - columns);
      case 'nav.down':
        return move(Math.min(count - 1, selected + columns)) && true;
      case 'nav.pageUp':
        return move(Math.max(col, selected - columns * visibleRows)) || count > 0;
      case 'nav.pageDown':
        return move(Math.min(count - 1, selected + columns * visibleRows)) || count > 0;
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
    const next = Math.max(0, Math.min(Math.max(0, totalRows - visibleRows), view.current.offset + (ev.wheel === 'up' ? -1 : 1)));
    if (next !== view.current.offset) {
      view.current.offset = next;
      rerender();
    }
    ev.stopPropagation();
  };
  const onLayout = (rect: Rect): void => {
    if (rect.width === view.current.width && rect.height === view.current.height) return;
    view.current.width = rect.width;
    view.current.height = rect.height;
    rerender();
  };

  const rows: ReactNode[] = [];
  for (let r = offset; r < Math.min(totalRows, offset + visibleRows); r++) {
    const cells: ReactNode[] = [];
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      if (i >= count) break;
      const item = props.items[i]!;
      const isSelected = i === selected;
      cells.push(
        h(
          Box,
          {
            key: props.getKey !== undefined ? props.getKey(item, i) : i,
            width: props.cellWidth,
            height: props.cellHeight,
            flexShrink: 0,
            overflow: 'hidden',
            ...(isSelected ? {} : { hoverStyle: { bg: 'focus.hoverBg' } }),
            onClick: () => {
              if (i !== selected) props.onSelect(i);
            },
            onDoubleClick: () => props.onActivate?.(i),
          },
          props.renderCell(item, { index: i, selected: isSelected, focused }),
        ),
      );
    }
    rows.push(h(Box, { key: r, columnGap: colGap, flexShrink: 0 }, ...cells));
  }
  return h(
    Box,
    {
      focusable: true,
      focusId: id,
      ...(props.autoFocus === true ? { autoFocus: true } : {}),
      ...(props.keymap !== undefined ? { keymap: props.keymap } : {}),
      ...(props.height !== undefined ? { height: props.height } : { flexGrow: 1 }),
      focusStyle: {},
      onAction,
      onWheel,
    },
    h(Column, { flexGrow: 1, overflow: 'hidden', rowGap, onLayout }, ...rows),
    totalRows > visibleRows ? h(ScrollBar, { offset, visible: visibleRows, count: totalRows, height: Math.max(1, view.current.height) }) : null,
  );
}
