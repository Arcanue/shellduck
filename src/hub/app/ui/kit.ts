/**
 * The parts every screen is made of. One look: a pixel picture behind, one big title, few words,
 * chunky buttons, and at the bottom the two or three keys that matter here (`?` has the rest).
 * Everything degrades to plain text where pictures cannot be drawn (`usePictures`).
 */

import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';

import type { ActionId, Keymap, Rect } from '../../../engine/contracts/index.js';
import type { ColorRef, Dimension, UiPointerEvent } from '../../contracts/index.js';
import { resolveColorRef, SLOT_PREVIEW } from '../../contracts/index.js';
import { Box, Canvas, Column, Input, KeyChip, Slot, Spacer, Text, h, useColorDepth, useGlyphTier, useIsFocused, usePictures, useTheme, type DrawPicture } from '../../../tui/index.js';
import { blend, drawTitle, easeOutBack, fitTitle, type PixelPainter, type TitleFit } from '../../../tui/pixel/index.js';
import { dayPhase, pondPalette, type PondPalette } from '../scene/palette.js';
import { drawPond, type PondOptions } from '../scene/pond.js';
import { usePreviewCommand } from './preview.js';
import { useServices } from '../hooks.js';
import { TABS_FOCUS, useAutoFocus, useHubUi } from './context.js';
import { useGlide, useSequence } from './motion.js';

// ─── The backdrop ────────────────────────────────────────────────────────────────────────────────

/** How often the pond moves while nothing else happens. */
export const POND_FPS = 6;

/** The pond's palette for the theme and the hour. */
export function usePondPalette(): PondPalette {
  return pondPalette(useTheme(), dayPhase(useHubUi().hour), useColorDepth());
}

export interface BackdropProps extends Omit<PondOptions, 't'> {
  /** Draws on top of the pond (the duck, a nest). */
  readonly over?: DrawPicture;
  /** Redraw when this changes. */
  readonly rev?: number | string;
  readonly fps?: number;
}

/** The living pond behind a screen; fills its parent. */
export function PondBackdrop(props: BackdropProps): ReactElement {
  const { live } = useHubUi();
  const c = usePondPalette();
  const { over, rev, fps, ...pond } = props;
  const draw: DrawPicture = (p, ctx) => {
    drawPond(p, c, { ...pond, t: ctx.t });
    // The tabs and the key hints lie on the first and last row: calm there, whatever swims by.
    p.rect(0, 0, p.width, 2, blend(c.sky[0]!, c.deep, 0.5), 0.9);
    p.rect(0, p.height - 2, p.width, 2, c.deep, 0.75);
    over?.(p, ctx);
  };
  return h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, fps: live ? (fps ?? POND_FPS) : 0, rev: `${c.phase}/${pond.pan ?? 0}/${pond.dim ?? 0}/${rev ?? ''}` });
}

// ─── Titles ──────────────────────────────────────────────────────────────────────────────────────

/** Rows a fitted title takes. */
export const titleRows = (fit: TitleFit | undefined): number => (fit === undefined ? 1 : Math.ceil(fit.height / 2));

export interface BigTextProps {
  readonly text: string;
  /** Cells it may take. */
  readonly width: number;
  readonly rows: number;
  readonly color?: ColorRef;
  readonly align?: 'left' | 'center';
  readonly maxScale?: number;
  readonly maxLines?: number;
  /** A change of this drops the letters in one after the other. */
  readonly enter?: number;
  /** Letters bob as if on water. */
  readonly float?: boolean;
}

/** A pixel title; bold text where it does not fit or pictures do not draw. */
export function BigText(props: BigTextProps): ReactElement {
  const pictures = usePictures();
  const theme = useTheme();
  const { live } = useHubUi();
  const align = props.align ?? 'center';
  const fit = pictures ? fitTitle(props.text, props.width, props.rows * 2, { maxScale: props.maxScale ?? 2, maxLines: props.maxLines ?? 1 }) : undefined;
  if (fit === undefined) return h(Box, { width: props.width, height: 1, flexShrink: 0, justifyContent: align === 'center' ? 'center' : 'flex-start' }, h(Text, { bold: true, fg: props.color ?? 'text.primary', wrap: 'truncate' }, props.text));
  const color = resolveColorRef(props.color ?? 'text.primary', theme) ?? theme.text.primary;
  const enter = props.enter ?? 1;
  const draw: DrawPicture = (p, ctx) =>
    drawTitle(p, fit, 0, 0, p.width, align, {
      fill: [blend(color, theme.text.primary, 0.35), color, color, blend(color, theme.surface.sunken, 0.18)],
      shadow: blend(blend(color, theme.surface.sunken, 0.72), theme.surface.scrim, 0.3),
      ...(enter < 1 ? { dy: (i: number) => -Math.round((1 - easeOutBack(Math.min(1, Math.max(0, enter * 2.2 - i * 0.12)))) * fit.height), letterAlpha: (i: number) => Math.min(1, Math.max(0, enter * 2.2 - i * 0.12) * 1.6) } : props.float === true ? { dy: (i: number) => Math.round(0.8 * Math.sin(ctx.t / 520 + i * 0.8)) } : {}),
    });
  return h(Canvas, { width: props.width, height: titleRows(fit) + (props.float === true ? 1 : 0), flexShrink: 0, draw, rev: `${props.text}/${color}/${enter}/${fit.scale}`, ...(props.float === true && live ? { fps: POND_FPS } : {}) });
}

// ─── The wheel ───────────────────────────────────────────────────────────────────────────────────

/**
 * Turns the wheel into steps. Along a row a sideways swipe counts too; down a column it is only drift.
 * A swipe on a trackpad is one event with many notches: a column moves by all of them, or a long list
 * crawls; a row takes one step, a game or a value at a time.
 */
export function wheelStep(ev: Pick<UiPointerEvent, 'wheel' | 'notches'>, along: 'row', step: (by: 1 | -1) => void): void;
export function wheelStep(ev: Pick<UiPointerEvent, 'wheel' | 'notches'>, along: 'column', step: (by: number) => void): void;
export function wheelStep(ev: Pick<UiPointerEvent, 'wheel' | 'notches'>, along: 'row' | 'column', step: ((by: 1 | -1) => void) | ((by: number) => void)): void {
  const move = step as (by: number) => void;
  const by = along === 'column' ? (ev.notches ?? 1) : 1;
  if (ev.wheel === 'up' || (along === 'row' && ev.wheel === 'left')) move(-by);
  else if (ev.wheel === 'down' || (along === 'row' && ev.wheel === 'right')) move(by);
}

// ─── Buttons ─────────────────────────────────────────────────────────────────────────────────────

export interface MenuButtonProps {
  readonly label: string;
  /** Muted text at the right edge (a count, a state). */
  readonly note?: string;
  readonly focusId: string;
  readonly onPress: () => void;
  readonly autoFocus?: boolean;
  /** The one thing to do here: it carries the accent also without focus. */
  readonly primary?: boolean;
  readonly width: number;
  /** 3 rows (a pixel button) or 1 (small windows, long lists). Default 3 where pictures draw. */
  readonly rows?: 1 | 3;
  readonly disabled?: boolean;
  readonly onFocus?: () => void;
}

/** A chunky button. Focus lifts it and fills it with the accent. */
export function MenuButton(props: MenuButtonProps): ReactElement {
  const theme = useTheme();
  const tier = useGlyphTier();
  const pictures = usePictures();
  const focused = useIsFocused(props.focusId);
  const auto = useAutoFocus(props.focusId, props.autoFocus);
  const lift = useGlide(focused ? 1 : 0, 160);
  const rows = pictures ? (props.rows ?? 3) : 1;
  const disabled = props.disabled === true;
  const face = disabled ? theme.surface.raised : blend(theme.surface.overlay, theme.accent.primary, lift);
  const bright = !disabled && lift > 0.5;
  const interactive = {
    focusable: !disabled,
    focusId: props.focusId,
    ...auto,
    ...(disabled ? { disabled: true } : {}),
    ...(props.onFocus !== undefined ? { onFocus: props.onFocus } : {}),
    focusStyle: {},
    onClick: () => props.onPress(),
  };
  // The one to press is told by its colour while something else has the focus.
  const fg: ColorRef = disabled ? 'text.disabled' : bright ? 'text.onAccent' : props.primary === true ? 'accent.primary' : 'text.primary';
  const label = [
    h(Text, { key: 'l', fg, bold: focused || props.primary === true, wrap: 'truncate' as const, flexShrink: 1 }, props.label),
    ...(props.note !== undefined ? [h(Spacer, { key: 's' }), h(Text, { key: 'n', fg: bright ? 'text.onAccent' : 'text.muted', wrap: 'clip' as const, flexShrink: 0 }, props.note)] : []),
  ];
  const center = props.note === undefined;
  // One row: the mark sits in the margin, so the word never moves (and shows without colour).
  if (rows === 1) return h(Box, { ...interactive, width: props.width, height: 1, flexShrink: 0, paddingRight: 1, bg: face }, h(Text, { key: 'm', fg, bold: true, flexShrink: 0 }, focused ? (tier >= 1 ? '›' : '>') : ' '), ...label);
  const draw: DrawPicture = (p) => drawKey(p, face, theme.surface.scrim, theme.text.primary, lift);
  return h(
    Box,
    { ...interactive, width: props.width, height: 3, flexShrink: 0 },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${face}/${lift}` }),
    h(Box, { position: 'absolute', left: 2, right: 2, top: 1, height: 1, justifyContent: center ? 'center' : 'flex-start' }, ...label),
  );
}

/** Something to rest text on: a rounded, darker patch of the picture. `strong` hides what is behind. */
export function Panel(props: { readonly width?: Dimension; readonly height?: Dimension; readonly flexGrow?: number; readonly strong?: boolean; readonly color?: ColorRef; readonly paddingX?: number; readonly paddingY?: number; readonly paddingTop?: number; readonly rowGap?: number; readonly children?: ReactNode; readonly key?: string | number }): ReactElement {
  const theme = useTheme();
  const pictures = usePictures();
  const color = resolveColorRef(props.color ?? 'surface.sunken', theme) ?? theme.surface.sunken;
  const few = useColorDepth() === '256';
  const alpha = props.strong === true || few ? 0.94 : 0.62;
  const draw: DrawPicture = (p) => p.roundRect(0, 0, p.width, p.height, 3, color, alpha);
  return h(
    Column,
    { flexShrink: 0, ...(props.width !== undefined ? { width: props.width } : {}), ...(props.height !== undefined ? { height: props.height } : {}), ...(props.flexGrow !== undefined ? { flexGrow: props.flexGrow } : {}), paddingX: props.paddingX ?? 2, paddingY: props.paddingY ?? (props.paddingTop !== undefined ? 0 : 1), ...(props.paddingTop !== undefined ? { paddingTop: props.paddingTop } : {}), ...(props.rowGap !== undefined ? { rowGap: props.rowGap } : {}), ...(pictures ? {} : { bg: 'surface.raised' as const }) },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${color}/${alpha}` }),
    props.children,
  );
}

/** A key cap: a face with a lit top edge, a darker lip under it, and a shadow. */
function drawKey(p: PixelPainter, face: number, shadow: number, light: number, lift: number): void {
  const w = p.width;
  p.roundRect(0, 1, w, 5, 2, shadow, 0.45);
  p.roundRect(0, 0, w, 6, 2, blend(face, shadow, 0.35));
  p.roundRect(0, 0, w, 5, 2, face);
  p.hline(2, 0, w - 4, blend(face, light, 0.18 + 0.12 * lift));
}

export interface FieldProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly width: number;
  readonly focusId: string;
  readonly autoFocus?: boolean;
}

/** A text field as tall as the buttons beside it. */
export function Field(props: FieldProps): ReactElement {
  const { fields } = useHubUi();
  useEffect(() => {
    fields.current++;
    return () => void fields.current--;
  }, [fields]);
  const theme = useTheme();
  const pictures = usePictures();
  const focused = useIsFocused(props.focusId);
  const auto = useAutoFocus(props.focusId, props.autoFocus);
  const lift = useGlide(focused ? 1 : 0, 160);
  const draw: DrawPicture = (p) => {
    p.roundRect(0, 0, p.width, 6, 2, blend(theme.border.strong, theme.accent.primary, lift));
    p.roundRect(1, 1, p.width - 2, 4, 1, theme.surface.sunken);
  };
  return h(
    Box,
    { width: props.width, height: pictures ? 3 : 1, flexShrink: 0, ...(pictures ? {} : { bg: 'surface.overlay' as const }) },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: lift }),
    h(Input, {
      position: 'absolute',
      left: 2,
      top: pictures ? 1 : 0,
      width: props.width - 4,
      value: props.value,
      onChange: props.onChange,
      onSubmit: () => props.onSubmit(),
      focusId: props.focusId,
      focusStyle: {},
      bold: true,
      ...(props.placeholder !== undefined ? { placeholder: props.placeholder } : {}),
      ...(props.maxLength !== undefined ? { maxLength: props.maxLength } : {}),
      ...auto,
    }),
  );
}

export interface PickerProps {
  readonly label: string;
  readonly focusId: string;
  readonly autoFocus?: boolean;
  readonly width?: number;
  readonly onStep: (by: 1 | -1) => void;
  /** Enter. */
  readonly onConfirm?: () => void;
  readonly rows?: 1 | 3;
}

/** `‹ Mallard ›`: one choice out of a row; ←→ or a click on an arrow changes it. */
export function Picker(props: PickerProps): ReactElement {
  const theme = useTheme();
  const pictures = usePictures();
  const tier = useGlyphTier();
  const focused = useIsFocused(props.focusId);
  const auto = useAutoFocus(props.focusId, props.autoFocus);
  const lift = useGlide(focused ? 1 : 0, 160);
  const nudge = useSequence(props.label, 180) / 180;
  const rows = pictures ? (props.rows ?? 3) : 1;
  const face = blend(theme.surface.overlay, theme.accent.primary, lift);
  const draw: DrawPicture = (p) => (rows === 3 ? drawKey(p, face, theme.surface.scrim, theme.text.primary, lift) : p.fill(face));
  const fg: ColorRef = lift > 0.5 ? 'text.onAccent' : 'text.primary';
  const arrow = (by: 1 | -1): ReactElement => h(Box, { key: `a${by}`, width: 4, height: 1, justifyContent: 'center', onClick: () => props.onStep(by), hoverStyle: { bold: true } }, h(Text, { fg, bold: true }, tier >= 1 ? (by < 0 ? '‹' : '›') : by < 0 ? '<' : '>'));
  return h(
    Box,
    {
      focusable: true,
      focusId: props.focusId,
      focusStyle: {},
      ...auto,
      width: props.width ?? 32,
      height: rows,
      flexShrink: 0,
      onWheel: (ev: UiPointerEvent) => wheelStep(ev, 'row', props.onStep),
      onAction: (a: ActionId) => {
        if (a === 'nav.left' || a === 'nav.right') props.onStep(a === 'nav.left' ? -1 : 1);
        else if (a === 'nav.confirm' && props.onConfirm !== undefined) props.onConfirm();
        else return false;
        return true;
      },
    },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${face}/${rows}` }),
    h(Box, { position: 'absolute', left: 0, right: 0, top: rows === 3 ? 1 : 0, height: 1 }, arrow(-1), h(Box, { flexGrow: 1, justifyContent: 'center' }, h(Text, { fg, bold: true, dim: nudge < 0.5, wrap: 'truncate' }, props.label)), arrow(1)),
  );
}

// ─── Lists ───────────────────────────────────────────────────────────────────────────────────────

export interface CardRow {
  readonly selected: boolean;
  /** What text on this row should be drawn in (dark on the lit card). */
  readonly fg: ColorRef;
  readonly muted: ColorRef;
  /** Rows of the card: one-row cards touch, so what is drawn on them must not fill the cell. */
  readonly height: 1 | 2 | 3;
}

export interface CardListProps<T> {
  readonly items: readonly T[];
  readonly selected: number;
  readonly getKey: (item: T) => string;
  readonly onSelect: (index: number) => void;
  readonly onActivate: (index: number) => void;
  /** A click opens the row it is on. Left out: the first click lights it (a list whose lit row shows something beside it). */
  readonly oneClick?: boolean | ((item: T) => boolean);
  /** The row's content: one row of text, the card is drawn behind it. */
  readonly render: (item: T, row: CardRow) => ReactNode;
  readonly width: number;
  /** Rows it may take. */
  readonly rows: number;
  /** Rows of one card: 3 (chunky), 2 or 1. Default: the largest that shows every item, at least 1. */
  readonly rowHeight?: 1 | 2 | 3;
  readonly focusId: string;
  readonly autoFocus?: boolean;
  readonly keymap?: Keymap;
  readonly onAction?: (action: ActionId) => boolean | void;
}

/** A column of cards. The lit card glides from row to row; the wheel and ↑↓ move it, Enter opens. */
export function CardList<T>(props: CardListProps<T>): ReactElement {
  const theme = useTheme();
  const pictures = usePictures();
  const mark = useGlyphTier() >= 1 ? '›' : '>';
  const focused = useIsFocused(props.focusId);
  const auto = useAutoFocus(props.focusId, props.autoFocus);
  const n = props.items.length;
  const rowHeight = props.rowHeight ?? (n * 3 <= props.rows ? 3 : n * 2 <= props.rows ? 2 : 1);
  const visible = Math.max(1, Math.floor(props.rows / rowHeight));
  const first = useRef(0);
  first.current = Math.max(0, Math.min(Math.max(0, n - visible), Math.min(props.selected, Math.max(first.current, props.selected - visible + 1))));
  const at = useGlide(props.selected, 170);
  const top = useGlide(first.current, 170);
  const lit = useGlide(focused ? 1 : 0, 160);
  const move = (by: number): void => {
    const next = Math.max(0, Math.min(n - 1, props.selected + by));
    if (next !== props.selected) props.onSelect(next);
  };
  const face = blend(blend(theme.surface.overlay, theme.accent.primary, 0.35), theme.accent.primary, lit);
  const draw: DrawPicture = (p) => {
    const k = rowHeight * 2;
    for (let i = 0; i < visible && first.current + i < n; i++) p.roundRect(0, i * k, p.width, rowHeight === 1 ? k : k - 1, rowHeight === 1 ? 0 : 2, theme.surface.sunken, 0.74);
    const y = Math.round((at - top) * k);
    if (rowHeight === 3) p.roundRect(0, y, p.width, k, 2, blend(face, theme.surface.scrim, 0.35));
    p.roundRect(0, y, p.width, rowHeight === 1 ? k : k - 1, rowHeight === 1 ? 0 : 2, face);
    if (rowHeight > 1) p.hline(2, y, p.width - 4, blend(face, theme.text.primary, 0.25));
  };
  return h(
    Box,
    {
      width: props.width,
      height: Math.min(props.rows, Math.max(1, n) * rowHeight),
      flexShrink: 0,
      overflow: 'hidden',
      focusable: true,
      focusId: props.focusId,
      focusStyle: {},
      ...auto,
      ...(props.keymap !== undefined ? { keymap: props.keymap } : {}),
      onWheel: (ev: UiPointerEvent) => wheelStep(ev, 'column', move),
      onAction: (a: ActionId) => {
        if (props.onAction?.(a) === true) return true;
        if (a === 'nav.up' && props.selected > 0) move(-1);
        else if (a === 'nav.down' && props.selected < n - 1) move(1);
        else if (a === 'nav.first') move(-n);
        else if (a === 'nav.last') move(n);
        else if (a === 'nav.pageUp') move(-Math.max(1, visible - 1));
        else if (a === 'nav.pageDown') move(Math.max(1, visible - 1));
        else if (a === 'nav.confirm') props.onActivate(props.selected);
        else return false;
        return true;
      },
    },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${at}/${top}/${lit}/${n}/${rowHeight}` }),
    ...props.items.slice(first.current, first.current + visible).map((item, i) => {
      const index = first.current + i;
      const selected = index === props.selected;
      const bright = selected && Math.abs(at - index) < 0.5 && lit > 0.5;
      return h(
        Box,
        { key: props.getKey(item), position: 'absolute', left: 0, right: 0, top: i * rowHeight, height: rowHeight, paddingX: 2, paddingTop: rowHeight === 3 ? 1 : 0, ...(pictures ? {} : selected ? { bg: 'focus.selectionBg' as const } : {}), onClick: () => {
          if (!selected) props.onSelect(index);
          if (selected || (typeof props.oneClick === 'function' ? props.oneClick(item) : props.oneClick === true)) props.onActivate(index);
        } },
        // Without pictures the card has no light of its own, and without colours no ground either.
        pictures || !selected ? null : h(Box, { position: 'absolute', left: 0, top: rowHeight === 3 ? 1 : 0, width: 1, height: 1 }, h(Text, { fg: 'focus.selectionFg', bold: true }, mark)),
        h(Box, { height: 1, flexGrow: 1, columnGap: 1, overflow: 'hidden' }, props.render(item, pictures ? { selected, height: rowHeight, fg: bright ? 'text.onAccent' : 'text.primary', muted: bright ? 'text.onAccent' : 'text.muted' } : { selected, height: rowHeight, fg: selected ? 'focus.selectionFg' : 'text.primary', muted: selected ? 'focus.selectionFg' : 'text.muted' })),
      );
    }),
  );
}

// ─── The demo's screen ───────────────────────────────────────────────────────────────────────────

/** A game's demo in a handheld's bezel (`width × height` cells, bezel included). A click opens it. */
export function DemoStage(props: { readonly gameId: string | undefined; readonly title: string; readonly accent: number; readonly width: number; readonly height: number; readonly onPress: () => void }): ReactElement {
  const theme = useTheme();
  const services = useServices();
  const [rect, setRect] = useState<Rect | undefined>(undefined);
  usePreviewCommand((gameId, r) => services.bus.command({ type: 'preview.set', gameId, ...(r !== undefined ? { rect: r } : {}) }), props.gameId, rect);
  const draw: DrawPicture = (p) => {
    p.roundRect(0, 1, p.width, p.height - 1, 4, theme.surface.scrim, 0.5);
    p.roundRect(0, 0, p.width, p.height - 1, 4, blend(theme.surface.overlay, props.accent, 0.4));
    p.roundRect(1, 1, p.width - 2, p.height - 3, 3, blend(theme.surface.sunken, theme.surface.overlay, 0.6));
  };
  return h(
    Box,
    { width: props.width, height: props.height, flexShrink: 0 },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: props.accent }),
    h(Slot, { slot: SLOT_PREVIEW, position: 'absolute', left: 2, top: 1, width: Math.max(1, props.width - 4), height: Math.max(1, props.height - 3), onLayout: setRect, onClick: () => props.onPress(), placeholder: { bg: 'surface.sunken', fg: 'text.muted', text: props.title } }),
  );
}

/** Position dots: `● ○ ○`. */
export function Dots(props: { readonly count: number; readonly index: number }): ReactElement {
  const tier = useGlyphTier();
  return h(
    Box,
    { height: 1, columnGap: 1, flexShrink: 0 },
    ...Array.from({ length: props.count }, (_, i) => h(Text, { key: i, fg: i === props.index ? 'accent.primary' : i < props.index ? 'text.secondary' : 'text.muted' }, tier >= 1 ? (i <= props.index ? '●' : '○') : i <= props.index ? '*' : '.')),
  );
}

// ─── The frame of a screen ───────────────────────────────────────────────────────────────────────

/** One key hint: what to press and what it does. Clicking it does the same. */
export interface Hint {
  readonly chip: string;
  readonly label: string;
  readonly action?: ActionId;
  readonly onPress?: () => void;
}

/** The keys of this screen, centred, at most a handful. */
export function HintRow(props: { readonly hints: readonly Hint[] }): ReactElement {
  const arrows = useArrows();
  // While the light is on the tabs, the arrows are theirs.
  const hints: readonly Hint[] = useIsFocused(TABS_FOCUS) ? [{ chip: arrows.side, label: 'Switch tab' }, { chip: arrows.down, label: 'Into the page', action: 'nav.down' }, { chip: '?', label: 'Keys', action: 'app.help' }] : props.hints;
  return h(
    Box,
    { height: 1, flexShrink: 0, justifyContent: 'center', columnGap: 3, overflow: 'hidden' },
    ...hints.map((k) => h(Box, { key: `${k.chip}${k.label}`, flexShrink: 0, ...(k.onPress !== undefined ? { onClick: k.onPress } : {}) }, h(KeyChip, { legend: k.chip, label: k.label, ...(k.action !== undefined && k.onPress === undefined ? { action: k.action } : {}) }))),
  );
}

/** Arrow legends for hints. */
export function useArrows(): { readonly move: string; readonly side: string; readonly updown: string; readonly down: string; readonly enter: string } {
  return useGlyphTier() >= 1 ? { move: '←↑↓→', side: '←→', updown: '↑↓', down: '↓', enter: 'Enter' } : { move: 'Arrows', side: 'Lt/Rt', updown: 'Up/Dn', down: 'Dn', enter: 'Enter' };
}

export interface ScreenProps {
  /** The backdrop (default: a dim pond). `null`: none. */
  readonly backdrop?: ReactNode;
  readonly hints?: readonly Hint[];
  readonly keymap?: Keymap;
  readonly onAction?: (action: ActionId) => boolean | void;
  readonly children?: ReactNode;
}

/** A full-window screen: backdrop, content, hints. Its first row stays free for the shell's tabs (tab-bar.ts). */
export function Screen(props: ScreenProps): ReactElement {
  return h(
    Column,
    { flexGrow: 1, overflow: 'hidden', ...(props.keymap !== undefined ? { keymap: props.keymap } : {}), ...(props.onAction !== undefined ? { onAction: (a: ActionId) => props.onAction!(a) } : {}) },
    props.backdrop === undefined ? h(PondBackdrop, { dim: 0.45, horizon: 0.3 }) : props.backdrop,
    h(Box, { height: 1, flexShrink: 0 }),
    h(Column, { flexGrow: 1, overflow: 'hidden' }, props.children),
    props.hints !== undefined ? h(HintRow, { hints: props.hints }) : null,
  );
}
