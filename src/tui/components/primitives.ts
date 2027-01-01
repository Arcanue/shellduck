/**
 * The host elements as typed React components. Everything in `widgets/` is built from these.
 *
 * Written with `createElement` (no JSX) so every file runs under plain type stripping (Node, Bun).
 */

import { createContext, createElement, useContext, type Key, type ReactElement, type ReactNode } from 'react';

import type { Rect } from '../../engine/contracts/index.js';
import type { BoxProps, CanvasContext, CanvasProps, InputProps, ScrollProps, SurfaceSlotProps, TextProps, UiPointerEvent } from '../../hub/contracts/index.js';
import { resolveColorRef } from '../../hub/contracts/index.js';
import { useTheme } from '../host/context.js';
import type { PixelPainter } from '../pixel/painter.js';
import { GLYPH_CONTRAST, readableOn } from '../themes/contrast.js';

/**
 * Props this host adds to every element, beyond the hub contract (reported as contract change
 * requests): layout notification and pointer press/drag/release with capture.
 */
export interface HostExtraProps {
  /** Called after layout whenever the element's rect (root cells) changed while it is shown (not while it or an ancestor is hidden). */
  readonly onLayout?: (rect: Rect) => void;
  /** Pointer pressed over the element; the element then receives moves and the release (capture). */
  readonly onPointerDown?: (ev: UiPointerEvent) => void;
  /** Pointer dragged while this element holds the capture. */
  readonly onPointerMove?: (ev: UiPointerEvent) => void;
  /** Pointer released after a press on this element. */
  readonly onPointerUp?: (ev: UiPointerEvent) => void;
  /**
   * False: a left press on this focusable element (or inside it) leaves focus where it was; Tab and
   * `focus()` still reach it. For chip strips whose clicks only pick a value: the keys stay with the
   * list the user works in.
   */
  readonly pointerFocus?: boolean;
  /**
   * Names a button that every page has in the same place (Back). The second half of a double click
   * whose first half opened another page does nothing there, except on the button of the same name.
   */
  readonly pageButton?: string;
}

type WithChildren<P> = Omit<P, 'children'> & HostExtraProps & { readonly children?: ReactNode; readonly key?: string | number };

export type BoxElementProps = WithChildren<BoxProps>;
export type TextElementProps = WithChildren<TextProps> & {
  /**
   * Inside a selected row (SelectedRowContext), keep this span's `fg` instead of the row's
   * `focus.selectionFg`: for glyphs whose colour carries meaning (a state icon, a game's icon). The
   * colour is kept when it reads on `focus.selectionBg` (GLYPH_CONTRAST), else pulled towards
   * `focus.selectionFg` until it does. Not passed to the host.
   */
  readonly keepFg?: boolean;
};
export type ScrollElementProps = WithChildren<ScrollProps>;
export type SlotElementProps = Omit<SurfaceSlotProps, 'children'> & HostExtraProps;
export type InputElementProps = InputProps & HostExtraProps;

/**
 * `createElement` with typed props for components (and loose props for host element strings):
 * `h(Box, { flexGrow: 1 }, h(Text, null, 'hi'))`.
 */
export function h<P extends object>(type: (props: P) => ReactNode, props: (P & { readonly key?: Key }) | null, ...children: ReactNode[]): ReactElement;
export function h(type: string, props: object | null, ...children: ReactNode[]): ReactElement;
export function h(type: unknown, props: object | null, ...children: ReactNode[]): ReactElement {
  return (createElement as (t: unknown, p: object | null, ...c: ReactNode[]) => ReactElement)(type, props, ...children);
}

/**
 * True inside a selected, focused list row (List provides it). There the row's selection colours
 * win: an element without its own background drops its `fg` and paints in `focus.selectionFg`, so
 * a muted or state-coloured span never vanishes into `focus.selectionBg` (Game Boy's ink, High
 * Contrast's white). Elements with their own `bg` (a key chip) keep their colours.
 */
export const SelectedRowContext = createContext(false);

/** `props` without `fg` inside a selected row (see SelectedRowContext), else `props` as they are. */
function inRow<P extends { readonly fg?: unknown; readonly bg?: unknown }>(props: P, selected: boolean): P {
  if (!selected || props.fg === undefined || props.bg !== undefined) return props;
  const { fg: _drop, ...rest } = props;
  return rest as P;
}

/** A flex container ('sudocade-box'). Lays out in a row unless `flexDirection` says otherwise. */
export function Box(props: BoxElementProps): ReactElement {
  return h('sudocade-box', inRow(props, useContext(SelectedRowContext)));
}

/** A column ('sudocade-box' with `flexDirection: 'column'`). */
export function Column(props: BoxElementProps): ReactElement {
  return h('sudocade-box', { flexDirection: 'column', ...inRow(props, useContext(SelectedRowContext)) });
}

/** A run of text ('sudocade-text'); nested Text elements are styled spans. */
export function Text(props: TextElementProps): ReactElement {
  const selected = useContext(SelectedRowContext);
  if (props.keepFg !== undefined) return h(KeptFgText, { props, selected });
  return h('sudocade-text', inRow(props, selected));
}

/** Text with `keepFg` (a component of its own so only these spans follow the theme). */
function KeptFgText({ props, selected }: { readonly props: TextElementProps; readonly selected: boolean }): ReactElement {
  const theme = useTheme();
  const { keepFg, ...rest } = props;
  if (keepFg !== true || !selected || rest.fg === undefined || rest.bg !== undefined) return h('sudocade-text', inRow(rest, selected));
  const fg = resolveColorRef(rest.fg, theme);
  const kept = fg === undefined ? undefined : readableOn(fg, theme.focus.selectionBg, theme.focus.selectionFg, GLYPH_CONTRAST);
  return h('sudocade-text', kept === undefined ? inRow(rest, selected) : { ...rest, fg: kept });
}

/** A vertically scrolling, clipped column ('sudocade-scroll'). */
export function Scroll(props: ScrollElementProps): ReactElement {
  return h('sudocade-scroll', { flexDirection: 'column', ...props });
}

/** A rect reserved for a slot owner ('sudocade-surface'): React never paints inside it. */
export function Slot(props: SlotElementProps): ReactElement {
  return h('sudocade-surface', props);
}

/** Draws a picture; `p.width × p.height` are its pixels (two per cell row). */
export type DrawPicture = (p: PixelPainter, ctx: CanvasContext) => void;
export type CanvasElementProps = Omit<CanvasProps, 'draw'> & HostExtraProps & { readonly draw: DrawPicture; readonly key?: Key };

/** A pixel picture ('sudocade-canvas'). Later siblings paint over it. */
export function Canvas(props: CanvasElementProps): ReactElement {
  return h('sudocade-canvas', props);
}

/** A one-line text field ('sudocade-input'). */
export function Input(props: InputElementProps): ReactElement {
  return h('sudocade-input', props);
}

/** A flexible gap that pushes siblings apart. */
export function Spacer(props: { readonly size?: number }): ReactElement {
  return h('sudocade-box', props.size === undefined ? { flexGrow: 1 } : { flexBasis: props.size, flexGrow: 0, flexShrink: 0 });
}

