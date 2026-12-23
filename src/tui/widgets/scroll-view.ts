/**
 * ScrollView: a vertically scrolling region that owns its offset. The wheel scrolls it; focused
 * descendants are kept in view; when `focusable`, ↑/↓, PgUp/PgDn and Home/End scroll it too (for
 * read-only text such as help).
 */

import { useState, type ReactElement, type ReactNode } from 'react';

import type { ActionId, Rect } from '../../engine/contracts/index.js';
import type { BorderStyle } from '../../engine/contracts/index.js';
import type { Dimension } from '../../hub/contracts/index.js';
import { Scroll, h } from '../components/primitives.js';
import { useFocusId } from './ids.js';

export interface ScrollViewProps {
  readonly children?: ReactNode;
  readonly height?: Dimension;
  readonly width?: Dimension;
  readonly flexGrow?: number;
  /** Takes focus and scrolls with the keyboard. */
  readonly focusable?: boolean;
  readonly focusId?: string;
  readonly border?: BorderStyle;
  readonly title?: string;
  readonly padding?: number;
  readonly paddingX?: number;
  readonly scrollbar?: boolean;
  readonly gap?: number;
}

/** A self-managed vertical scroll view. */
export function ScrollView(props: ScrollViewProps): ReactElement {
  const id = useFocusId(props.focusId);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState(10);
  const onAction = (action: ActionId): boolean => {
    switch (action) {
      case 'nav.up':
        setOffset((o) => Math.max(0, o - 1));
        return true;
      case 'nav.down':
        setOffset((o) => o + 1);
        return true;
      case 'nav.pageUp':
        setOffset((o) => Math.max(0, o - Math.max(1, page - 1)));
        return true;
      case 'nav.pageDown':
        setOffset((o) => o + Math.max(1, page - 1));
        return true;
      case 'nav.first':
        setOffset(0);
        return true;
      case 'nav.last':
        setOffset(Number.MAX_SAFE_INTEGER);
        return true;
      default:
        return false;
    }
  };
  return h(
    Scroll,
    {
      offset,
      onScroll: setOffset,
      onLayout: (rect: Rect) => setPage(Math.max(1, rect.height)),
      ...(props.height !== undefined ? { height: props.height } : {}),
      ...(props.width !== undefined ? { width: props.width } : {}),
      ...(props.flexGrow !== undefined ? { flexGrow: props.flexGrow } : {}),
      ...(props.border !== undefined ? { border: props.border } : {}),
      ...(props.title !== undefined ? { title: props.title } : {}),
      ...(props.padding !== undefined ? { padding: props.padding } : {}),
      ...(props.paddingX !== undefined ? { paddingX: props.paddingX } : {}),
      ...(props.scrollbar !== undefined ? { scrollbar: props.scrollbar } : {}),
      ...(props.gap !== undefined ? { gap: props.gap } : {}),
      ...(props.focusable === true ? { focusable: true, focusId: id, onAction, focusStyle: {} } : {}),
    },
    props.children,
  );
}
