/**
 * What lies over a screen: the card dialogs, toasts and banners are drawn on (a rounded pixel plate
 * with an edge and a shadow), the lit pill that glides from row to row, and the dialog itself, which
 * pops in over the dimmed picture. Its words are in place from the first frame, so no key waits.
 */

import type { ReactElement, ReactNode } from 'react';

import type { ActionId, Color, Keymap, Size, ThemeTokens } from '../../../engine/contracts/index.js';
import { resolveColorRef, type ColorRef } from '../../contracts/index.js';
import { Box, Canvas, Column, KeyChip, Portal, Spacer, Text, h, useGlyphTier, useMeasure, usePictures, useTheme, useUiSize, type DrawPicture } from '../../../tui/index.js';
import { beat, blend, easeOut, type PixelPainter } from '../../../tui/pixel/index.js';
import { BigText, wheelStep } from './kit.js';
import { useGlide, useSequence } from './motion.js';
import { isRoomy } from './sizes.js';

/** How long a card takes to pop in. */
export const POP_MS = 150;

/** Pixels a card is short of its size on every side while it pops in, `k` 0..1. */
export const popInset = (k: number): number => Math.round(4 * (1 - easeOut(k)));

/** Draws the card: a shadow, an edge in `edge`, a face with a lit top line. Coordinates are pixels. */
export function drawPlate(p: PixelPainter, t: ThemeTokens, x: number, y: number, w: number, h: number, edge: Color, face: Color = t.surface.raised): void {
  p.roundRect(x + 1, y + 2, w, h, 4, t.surface.scrim, 0.45);
  p.roundRect(x, y, w, h, 4, edge);
  p.roundRect(x + 1, y + 1, w - 2, h - 2, 3, face);
  p.hline(x + 4, y + 1, w - 8, blend(face, t.text.primary, 0.16));
}

/**
 * Wipes the letters under a card, before its picture: a picture leaves a cell alone whose colours it
 * does not change, and where the card is as dark as the screen under it they would show through.
 * It fills its parent short of the edge, the corners and the shadow; `rim` more while the card pops in.
 */
export function CardGround(props: { readonly rim?: boolean }): ReactElement | null {
  const rim = props.rim === true;
  return usePictures() ? h(Box, { position: 'absolute', left: rim ? 4 : 1, right: rim ? 5 : 2, top: rim ? 2 : 1, bottom: rim ? 3 : 2, bg: 'surface.raised' }) : null;
}

/** The lit row: a pill in `face` with light on its top edge. `h` is 4 pixels (chunky) or 2 (one row). */
export function drawPill(p: PixelPainter, t: ThemeTokens, x: number, y: number, w: number, h: number, face: Color): void {
  if (h <= 2) {
    p.rect(x, y, w, h, face);
    return;
  }
  p.roundRect(x, y, w, h, 1, face);
  p.hline(x + 1, y, w - 2, blend(face, t.text.primary, 0.3));
  p.hline(x + 1, y + h - 1, w - 2, blend(face, t.surface.scrim, 0.22));
}

// ─── The dialog ──────────────────────────────────────────────────────────────────────────────────

export interface DialogProps {
  /** The card in cells, its edge included. */
  readonly width: number;
  readonly height: number;
  /** Rows above the card (default: centred). */
  readonly top?: number;
  /** Rows over and under the content (default: `dialogPadY`). */
  readonly padY?: number;
  /** The edge (default: the accent). */
  readonly edge?: ColorRef;
  /** Esc, Backspace, a right click, a click beside the card. */
  readonly onClose: () => void;
  readonly keymap?: Keymap;
  /** Actions of the dialog; return true when handled. */
  readonly onAction?: (action: ActionId) => boolean | void;
  /** The card itself takes the focus (a dialog without buttons or a field). */
  readonly focusId?: string;
  readonly children?: ReactNode;
}

/** Columns of a dialog left of its content (the edge included). */
export const DIALOG_PAD = 3;

/** Rows over and under its content: the edge, and air where the window has it. */
export const dialogPadY = (size: Size): 1 | 2 => (size.height >= 30 ? 2 : 1);

/** A card in the middle of the dimmed screen. The focus stays inside it until it closes. */
export function Dialog(props: DialogProps): ReactElement {
  const theme = useTheme();
  const size = useUiSize();
  const pictures = usePictures();
  const width = Math.min(props.width, size.width - 2);
  const height = Math.min(props.height, size.height - 2);
  const left = Math.floor((size.width - width) / 2);
  const top = props.top ?? Math.floor((size.height - height) / 2);
  const k = useSequence('pop', POP_MS) / POP_MS;
  const edge = resolveColorRef(props.edge ?? 'accent.primary', theme) ?? theme.accent.primary;
  const draw: DrawPicture = (p) => {
    const i = popInset(k);
    drawPlate(p, theme, i, i, p.width - 1 - 2 * i, p.height - 2 - 2 * i, edge);
  };
  const { onClose } = props;
  return h(
    Portal,
    null,
    h(
      Box,
      { layer: 'overlay', scrim: true, position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', onClick: () => onClose(), onContextMenu: () => onClose() },
      // One column and one row more than the card, for its shadow: over a game nothing else of the
      // picture may be see-through (what shows there is the slot before its game drew into it).
      pictures ? h(Box, { position: 'absolute', left, top, width: width + 1, height: height + 1 }, h(CardGround, { rim: k < 1 }), h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${k}/${width}/${height}/${edge}` })) : null,
      h(
        Box,
        {
          position: 'absolute',
          left,
          top,
          width,
          height,
          flexDirection: 'column',
          fg: 'text.primary',
          paddingX: pictures ? DIALOG_PAD : DIALOG_PAD - 1,
          paddingY: (props.padY ?? dialogPadY(size)) - (pictures ? 0 : 1),
          overflow: 'hidden',
          focusScope: true,
          ...(pictures ? {} : { bg: 'surface.overlay' as const, border: 'rounded' as const, borderColor: props.edge ?? 'accent.primary' }),
          ...(props.focusId !== undefined ? { focusable: true, autoFocus: true, focusId: props.focusId, focusStyle: {} } : {}),
          ...(props.keymap !== undefined ? { keymap: props.keymap } : {}),
          // Clicks on the card must not reach the backdrop.
          onClick: (ev) => ev.stopPropagation(),
          onContextMenu: (ev) => {
            ev.stopPropagation();
            onClose();
          },
          onAction: (a: ActionId) => {
            if (props.onAction?.(a) === true) return true;
            if (a !== 'nav.back' && a !== 'text.cancel') return false;
            onClose();
            return true;
          },
        },
        props.children,
      ),
    ),
  );
}

// ─── Rows ────────────────────────────────────────────────────────────────────────────────────────

/** How a row is drawn: lit, and in which colours. */
export interface PillRow {
  readonly lit: boolean;
  readonly fg: ColorRef;
  readonly muted: ColorRef;
}

export interface PillListProps<T> {
  readonly items: readonly T[];
  readonly selected: number;
  readonly getKey: (item: T) => string;
  /** A click on a row that is not lit. */
  readonly onSelect: (index: number) => void;
  /** A click on the lit row. */
  readonly onActivate: (index: number) => void;
  /** One row of text. */
  readonly render: (item: T, row: PillRow) => ReactNode;
  readonly width: number;
  /** Rows it may take. */
  readonly rows: number;
  /** Rows from one item to the next. */
  readonly pitch: 1 | 2;
}

/** Items a list of `rows` rows shows. */
export const pillCount = (rows: number, pitch: 1 | 2): number => Math.max(1, pitch === 2 ? Math.floor((rows - 1) / 2) : rows);

/** Rows `n` items take. */
export const pillRows = (n: number, pitch: 1 | 2): number => (pitch === 2 ? 2 * n + 1 : n);

/** Rows of text under a pill that glides to the chosen one. The keys are its owner's. */
export function PillList<T>(props: PillListProps<T>): ReactElement {
  const theme = useTheme();
  const tier = useGlyphTier();
  const pictures = usePictures();
  const { items, pitch } = props;
  const visible = pillCount(props.rows, pitch);
  // The window follows the lit row, which stays off its edges while there is more to see.
  const first = Math.max(0, Math.min(items.length - visible, props.selected - Math.floor(visible / 2)));
  const at = useGlide(props.selected - first, 130);
  const draw: DrawPicture = (p) => {
    if (items.length > 0) drawPill(p, theme, 0, pitch === 2 ? Math.round(at * 4) + 1 : Math.round(at * 2), p.width, pitch * 2, theme.accent.primary);
  };
  return h(
    Box,
    { width: props.width, height: props.rows, flexShrink: 0, overflow: 'hidden', onWheel: (ev) => wheelStep(ev, 'column', (by) => props.onSelect(Math.max(0, Math.min(items.length - 1, props.selected + by)))) },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${at}/${items.length > 0}` }),
    ...items.slice(first, first + visible).map((item, i) => {
      const index = first + i;
      const chosen = index === props.selected;
      const lit = chosen && (!pictures || Math.abs(at - i) < 0.5);
      const row: PillRow = lit ? (pictures ? { lit, fg: 'text.onAccent', muted: 'text.onAccent' } : { lit, fg: 'focus.selectionFg', muted: 'focus.selectionFg' }) : { lit, fg: 'text.primary', muted: 'text.muted' };
      return h(
        Box,
        { key: props.getKey(item), position: 'absolute', left: 0, right: 0, top: pitch === 2 ? 1 + 2 * i : i, height: 1, paddingRight: 2, columnGap: 1, overflow: 'hidden', ...(lit && !pictures ? { bg: 'focus.selectionBg' as const } : {}), onClick: () => (chosen ? props.onActivate(index) : props.onSelect(index)) },
        // The pill says which one is lit; without pictures a mark does.
        h(Text, { fg: row.fg, bold: true, flexShrink: 0 }, chosen && !pictures ? (tier >= 1 ? '›' : '>') : ' '),
        props.render(item, row),
      );
    }),
  );
}

/** Rows of `DialogHead`, the free one under it included. */
export const dialogHeadRows = (size: Size, pictures: boolean): 2 | 5 => (pictures && size.height >= 30 ? 5 : 2);

/** The top of a dialog: its name (in pixel letters where they fit), and the key that closes it. */
export function DialogHead(props: { readonly title: string; readonly width: number; readonly onClose: () => void }): ReactElement {
  const rows = dialogHeadRows(useUiSize(), usePictures());
  return h(
    Box,
    { height: rows, flexShrink: 0, width: props.width },
    rows > 2 ? h(BigText, { text: props.title, width: props.width - 6, rows: rows - 1, align: 'left', color: 'accent.primary', maxScale: 1 }) : h(Text, { bold: true, fg: 'accent.primary' }, props.title),
    h(Spacer, null),
    h(Box, { flexShrink: 0, height: 1, onClick: () => props.onClose() }, h(KeyChip, { legend: 'Esc' })),
  );
}

// ─── The banner ──────────────────────────────────────────────────────────────────────────────────

/** Rows a banner takes, its shadow included, and the row it hangs on. */
export const BANNER_ROWS = 8;
const BANNER_TOP = 1;

/** How long a banner takes to drop in. */
export const BANNER_DROP_MS = 220;

export interface BannerCardProps {
  /** Another banner: it drops in again. */
  readonly id: string;
  readonly title: string;
  /** One line under the title. */
  readonly line: string;
  readonly edge: Color;
  /** Columns of the picture at the left, and the card's rows (default BANNER_ROWS). */
  readonly art: number;
  readonly rows?: number;
  /** Draws the picture, `t` ms after the drop began (banner pixels). */
  readonly draw: (p: PixelPainter, t: number) => void;
  /** How long the picture moves. */
  readonly showMs: number;
  /** Stands for the picture where there are none. */
  readonly sign: string;
  readonly signColor: ColorRef;
  /** A click. */
  readonly onPress: () => void;
}

/**
 * Good news at the top of a hub screen: a card that drops in, with a picture, a title and a line. It
 * takes no focus and no key; whoever shows it takes it away.
 */
export function BannerCard(props: BannerCardProps): ReactElement {
  const theme = useTheme();
  const pictures = usePictures();
  const size = useUiSize();
  const measure = useMeasure();
  const art = pictures ? props.art : 3;
  const width = Math.min(size.width - 4, Math.max(30, Math.max(measure.width(props.title), measure.width(props.line)) + art + (pictures ? 5 : 4)));
  const height = pictures ? (props.rows ?? BANNER_ROWS) : 4;
  const t = useSequence(props.id, props.showMs);
  // The middle belongs to the title of the screen (YOU WON): beside it where there is a side.
  const left = isRoomy(size) ? size.width - width - 2 : Math.floor((size.width - width) / 2);
  // Plain text does not drop in: it is there.
  const drop = pictures ? beat(t, 0, BANNER_DROP_MS) : 1;
  const draw: DrawPicture = (p) => {
    drawPlate(p, theme, 0, 0, p.width - 1, p.height - 2, props.edge);
    props.draw(p, t);
  };
  return h(
    Portal,
    null,
    h(
      Box,
      { layer: 'overlay', position: 'absolute', top: BANNER_TOP - Math.round((1 - drop) * (height + BANNER_TOP)), left, width, height, onClick: () => props.onPress(), ...(pictures ? {} : { bg: 'surface.overlay' as const, border: 'rounded' as const, borderColor: 'accent.primary' as const, paddingX: 1 }) },
      h(CardGround, null),
      h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${props.id}/${t}` }),
      pictures ? null : h(Text, { fg: props.signColor, bold: true, width: art, flexShrink: 0 }, props.sign),
      h(
        Column,
        { flexGrow: 1, flexShrink: 1, overflow: 'hidden', ...(pictures ? { marginLeft: art, marginRight: 3, marginTop: Math.floor((height - 3) / 2) } : {}) },
        h(Text, { bold: true, fg: 'text.primary', wrap: 'truncate' }, props.title),
        h(Text, { fg: 'text.secondary', wrap: 'truncate' }, props.line),
      ),
    ),
  );
}
