/**
 * The shell's overlays: the `?` sheet, the toasts and the too-small card (§4.3). The palette is in
 * `palette.ts`, the quit question in `quit.ts`; the card they share is `ui/card.ts`.
 */

import { useState, type ReactElement, type ReactNode } from 'react';

import type { GlyphTier, HintChip, Keymap, Size } from '../../engine/contracts/index.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import { helpEntries } from '../../engine/input/index.js';
import type { ColorRef, Toast, UiPointerEvent } from '../contracts/index.js';
import { HUB_ACTIONS, MIN_HUB_SIZE, resolveColorRef, SESSION_STATE_GLYPHS } from '../contracts/index.js';
import { Box, Canvas, Column, GLYPHS, KeyChip, Portal, Scroll, Text, h, toastLook, useGlyphTier, usePictures, useTheme, useUiSize, type DrawPicture } from '../../tui/index.js';
import { blend, easeOut } from '../../tui/pixel/index.js';
import { toastItems, type ToastItem } from './alerts.js';
import { PLAY_HELP_KEYMAP, SHELL_ACTIONS } from './keymaps.js';
import type { ShellOverlay } from './state.js';
import { CardGround, Dialog, DialogHead, dialogHeadRows, DIALOG_PAD, dialogPadY, drawPlate } from './ui/card.js';
import { useSequence } from './ui/motion.js';

// ─── The help sheet ──────────────────────────────────────────────────────────────────────────────

/** One key and what it does. */
export interface HelpLine {
  readonly keys: string;
  readonly text: string;
}

/** The sheet: the keys of the screen it was opened on, and the few that work on every one. */
export interface HelpKeys {
  readonly here: readonly HelpLine[];
  readonly everywhere: readonly HelpLine[];
}

/** What works everywhere in the hub, in the sheet's order. */
const EVERYWHERE: readonly string[] = ['nav.back', HUB_ACTIONS.palette, 'hub.resume', 'hub.urgent', 'hub.section1', SHELL_ACTIONS.mute, 'hub.quit'];

/**
 * The lines for a hub screen from its live chain (`chainFor`: the screen's own keymap first). An
 * action folded into another's chip (`↑↓` stands for both) has no line of its own; a screen of
 * buttons, whose keymap leaves the arrows and Enter to `nav`, gets a line for them.
 */
export function hubHelp(chain: readonly Keymap[], tier: GlyphTier, options: { readonly paused?: boolean; readonly atRoot?: boolean } = {}): HelpKeys {
  const entries = new Map(helpEntries(chain, tier).map((e) => [e.action, e]));
  const line = (id: string): HelpLine | undefined => {
    const e = entries.get(id);
    if (e === undefined) return undefined;
    if (id === 'hub.section1') return { keys: tier >= 1 ? '1–7' : '1-7', text: 'Switch the tab' };
    const chip = chain.flatMap((m) => m.actions).find((a) => a.id === id)?.chip;
    return { keys: chip === undefined ? e.keys[0]! : typeof chip === 'string' ? chip : tier >= 1 ? chip.unicode : chip.ascii, text: e.description ?? e.label };
  };
  const lines = (ids: readonly string[]): HelpLine[] => ids.map(line).filter((l): l is HelpLine => l !== undefined);
  // At the root Esc asks to quit, which `q` already says.
  const everywhere = lines(EVERYWHERE.filter((id) => (id !== 'hub.resume' || options.paused === true) && (id !== 'nav.back' || options.atRoot !== true)));
  const taken = new Set(everywhere.map((l) => l.keys));
  const own = chain[0]?.actions ?? [];
  const here = lines(own.filter((a) => a.hint !== false).map((a) => a.id)).filter((l) => !taken.has(l.keys));
  if (!own.some((a) => a.id === 'nav.down' || a.id === 'nav.right')) here.unshift({ keys: tier >= 1 ? '↑↓' : 'Up/Dn', text: 'Choose' });
  if (!own.some((a) => a.group === 'primary')) here.unshift({ keys: 'Enter', text: 'Select' });
  return { here, everywhere };
}

/**
 * A game's description of a key in a few words: without what stands in brackets, and without a second
 * sentence. A game says there what the key does in `sudocade play` too; the sheet is only read here.
 */
export function shortHelp(text: string): string {
  const said = text.replace(/\s*\([^)]*\)/g, '').replace(/^In the hub: /, '').split(/\. |[.;:](?:\s|$)/)[0]!.trim();
  const words = said.length > 36 ? said.split(',')[0]! : said;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The lines over a running game: the game's own keys (each with one alternative), then the hub's. */
export function playHelp(game: Keymap | undefined, tier: GlyphTier): HelpKeys {
  const onKeys = new Set((game?.bindings ?? []).filter((b) => b.chords.some((c) => c.kind !== 'mouse' && c.kind !== 'wheel')).map((b) => b.action));
  const here = game === undefined ? [] : helpEntries([game], tier).filter((e) => onKeys.has(e.action));
  return {
    here: here.map((e) => ({ keys: e.keys.filter((k) => !k.startsWith('Num ')).slice(0, 2).join(' ') || e.keys[0]!, text: shortHelp(e.description ?? e.label) })),
    everywhere: PLAY_HELP_KEYMAP.actions.map((a) => ({ keys: helpEntries([PLAY_HELP_KEYMAP], tier).find((e) => e.action === a.id)!.keys[0]!, text: a.description ?? a.label })),
  };
}

/** The columns one group of lines takes: its keys and its words. */
export interface HelpColumns {
  readonly keys: number;
  readonly text: number;
}

/** The sheet's geometry for a window. */
export interface HelpLayout {
  readonly width: number;
  readonly height: number;
  /** Both groups side by side. */
  readonly split: boolean;
  readonly here: HelpColumns;
  readonly everywhere: HelpColumns;
  /** A free row between the lines. */
  readonly airy: boolean;
  /** Rows of the lines on screen, and rows they need. */
  readonly rows: number;
  readonly total: number;
}

const longest = (texts: readonly string[]): number => texts.reduce((n, t) => Math.max(n, [...t].length), 0);

/** Columns between the two groups. */
const HELP_GAP = 4;

/** Columns `lines` need for nothing to be cut. */
const helpColumns = (lines: readonly HelpLine[]): HelpColumns => ({ keys: Math.min(14, longest(lines.map((l) => l.keys)) + 2), text: longest(lines.map((l) => l.text)) });
const across = (c: HelpColumns): number => c.keys + 1 + c.text;

export function helpLayout(size: Size, keys: HelpKeys, pictures = true): HelpLayout {
  const groups = [keys.here, keys.everywhere].filter((g) => g.length > 0);
  const free = size.width - 2 - 2 * DIALOG_PAD;
  let here = helpColumns(keys.here);
  let everywhere = helpColumns(keys.everywhere);
  // Side by side only where no word is cut; one over the other they line up.
  const split = groups.length === 2 && across(here) + HELP_GAP + across(everywhere) <= free;
  if (!split) {
    const all = helpColumns(groups.flat());
    here = everywhere = { keys: all.keys, text: Math.max(8, Math.min(all.text, free - 2 - all.keys - 1)) };
  }
  const need = (airy: boolean): number => {
    // A heading over each group, and a free row between stacked ones.
    const rows = groups.map((g) => 1 + (airy ? 2 * g.length : g.length));
    return split ? Math.max(...rows) : rows.reduce((a, b) => a + b, 0) + groups.length - 1;
  };
  // What is not lines: padding, the title and the row under it.
  const frame = 2 * dialogPadY(size) + dialogHeadRows(size, pictures);
  const room = Math.max(3, size.height - 2 - frame);
  const airy = need(true) <= room;
  const total = need(airy);
  const rows = Math.min(total, room);
  const inner = Math.max(26, split ? across(here) + HELP_GAP + across(everywhere) : across(here));
  return { width: Math.min(size.width - 2, inner + 2 * DIALOG_PAD + (total > rows ? 2 : 0)), height: rows + frame, split, here, everywhere, airy, rows, total };
}

export interface HelpOverlayProps {
  /** The heading over the screen's own keys ('Sessions', the game's title). */
  readonly place: string;
  readonly keys: HelpKeys;
  readonly onClose: () => void;
}

/** `?`: the keys of this screen, and the few that work everywhere. Any closing key closes it. */
export function HelpOverlay(props: HelpOverlayProps): ReactElement {
  const size = useUiSize();
  const [offset, setOffset] = useState(0);
  const { keys } = props;
  const l = helpLayout(size, keys, usePictures());
  const maxOffset = Math.max(0, l.total - l.rows);
  const at = Math.min(offset, maxOffset);
  const scrollTo = (next: number): true => {
    setOffset(Math.max(0, Math.min(maxOffset, next)));
    return true;
  };
  const onAction = (a: string): boolean => {
    if (a === 'app.help' || a === 'nav.confirm') {
      props.onClose();
      return true;
    }
    if (maxOffset === 0) return false;
    if (a === 'nav.down') return scrollTo(at + 1);
    if (a === 'nav.up') return scrollTo(at - 1);
    if (a === 'nav.pageDown') return scrollTo(at + l.rows - 1);
    if (a === 'nav.pageUp') return scrollTo(at - l.rows + 1);
    if (a === 'nav.first') return scrollTo(0);
    if (a === 'nav.last') return scrollTo(maxOffset);
    return false;
  };
  const group = (title: string, lines: readonly HelpLine[], c: HelpColumns): ReactElement | null =>
    lines.length === 0
      ? null
      : h(
          Column,
          { key: title, width: across(c), flexShrink: 0 },
          h(Text, { fg: 'text.muted', wrap: 'truncate' }, title),
          ...lines.map((line, i) =>
            h(Box, { key: i, height: 1, flexShrink: 0, columnGap: 1, ...(l.airy ? { marginTop: 1 } : {}) }, h(Box, { width: c.keys, flexShrink: 0, overflow: 'hidden' }, h(KeyChip, { legend: line.keys })), h(Text, { width: c.text, flexShrink: 0, wrap: 'truncate' }, line.text)),
          ),
        );
  const groups = [group(props.place, keys.here, l.here), group('Everywhere', keys.everywhere, l.everywhere)];
  const body = l.split ? h(Box, { key: 'g', columnGap: HELP_GAP, flexShrink: 0 }, ...groups) : h(Column, { key: 'g', rowGap: 1, flexShrink: 0 }, ...groups);
  return h(
    Dialog,
    { width: l.width, height: l.height, onClose: props.onClose, onAction, focusId: 'help' },
    h(DialogHead, { title: 'Keys', width: l.width - 2 * DIALOG_PAD, onClose: props.onClose }),
    maxOffset > 0 ? h(Scroll, { height: l.rows, flexShrink: 0, offset: at, onScroll: (o) => void scrollTo(o), followFocus: false }, body) : body,
  );
}

// ─── Toasts ──────────────────────────────────────────────────────────────────────────────────────

export interface ToastLayerProps {
  readonly toasts: readonly Toast[];
  /** Rows from the top (below the header in the hub; over the game, from the play layout). */
  readonly top?: number;
  /**
   * Rows kept free below the stack, which then grows upwards from there: over the sidebar panel and
   * on the Sessions section, where boxes at the top would cover the first (most urgent) sessions.
   * With `top` as well, the one-row (compact) toasts go at the top and only the boxes at the bottom.
   */
  readonly bottom?: number;
  /** Columns kept free on the right (the sidebar strip while playing; 0 over the sidebar panel). */
  readonly right: number;
  /** Column width (default: up to 46 cells of what is left). */
  readonly width?: number;
  /** A game is on screen: every needs-you toast folds into one compact row (`toastItems`). */
  readonly collapse?: boolean;
  /** Show the `J` chip on a session toast (default true): false while a running game has the keys (then `↗`). */
  readonly keyHint?: boolean;
  /** A click on a session toast: its sessions (the shell jumps to the one, or to the most urgent). */
  readonly onOpen: (sessionKeys: readonly string[]) => void;
  /** A right click (or a click on a plain toast): dismiss these toast ids. */
  readonly onDismiss: (ids: readonly string[]) => void;
  /** Goes over the stack in the same column (an achievement during a game). */
  readonly banner?: ReactNode;
}

/**
 * The toast stack, top-right, newest first (synthesis §4.6: 4 s, at most 3). In the hub each is a
 * small card that slides in from the edge. Over a game they are flat and stand still, so the game
 * is never redrawn for them, and needs-you toasts fold into one row (alerts.ts `toastItems`). The
 * session chip (`J`, or `↗` while the game has the keys) ends the text. It paints under the shell's
 * dialogs: render it before them (HubShell does).
 */
export function ToastLayer(props: ToastLayerProps): ReactElement | null {
  const tier = useGlyphTier();
  const size = useUiSize();
  const playing = props.collapse === true;
  const items = toastItems(props.toasts, playing);
  const width = props.width ?? Math.max(20, Math.min(46, size.width - props.right - 4));
  const chip = props.keyHint === false ? (tier >= 1 ? '↗' : '>') : 'J';
  const render = (t: ToastItem): ReactElement => {
    const handlers: ToastHandlers = {
      onClick: (ev) => {
        ev.stopPropagation();
        if (t.sessionKeys.length > 0) props.onOpen(t.sessionKeys);
        else props.onDismiss(t.ids);
      },
      onContextMenu: (ev) => {
        ev.stopPropagation();
        props.onDismiss(t.ids);
      },
    };
    const parts = { item: t, width, chip: t.sessionKeys.length > 0 ? chip : undefined, handlers };
    return playing ? h(FlatToast, { key: t.key, ...parts }) : h(ToastCard, { key: t.key, ...parts });
  };
  // Mounted (hidden) even with no toasts: overlays paint in the order they joined the root, so the
  // stack keeps its place under any dialog opened later (help, palette, quit, options) instead of
  // landing on top of it when a toast arrives.
  const column = (key: string, anchor: { readonly top: number } | { readonly bottom: number }, shown: readonly ToastItem[], banner?: ReactNode): ReactElement =>
    h(Column, { key, layer: 'overlay', position: 'absolute', ...anchor, right: props.right + (props.width !== undefined ? 0 : 1), width, alignItems: 'stretch', display: shown.length === 0 && (banner === undefined || banner === null) ? 'none' : 'flex' }, banner ?? null, ...shown.map(render));
  // One column, from the top or from the bottom; or both anchors: the one-row toasts at the top and
  // the boxes (several rows each) at the bottom.
  if (props.bottom === undefined) return h(Portal, null, column('top', { top: props.top ?? 0 }, items, props.banner));
  if (props.top === undefined) return h(Portal, null, column('bottom', { bottom: props.bottom }, items, props.banner));
  return h(
    Portal,
    null,
    column(
      'top',
      { top: props.top },
      items.filter((t) => t.compact),
      props.banner,
    ),
    column(
      'bottom',
      { bottom: props.bottom },
      items.filter((t) => !t.compact),
    ),
  );
}

interface ToastHandlers {
  readonly onClick: (ev: UiPointerEvent) => void;
  readonly onContextMenu: (ev: UiPointerEvent) => void;
}

interface ToastParts {
  readonly item: ToastItem;
  readonly width: number;
  readonly chip: string | undefined;
  readonly handlers: ToastHandlers;
}

/** The colour and the sign of a toast. */
function toastSign(t: ToastItem, tier: GlyphTier): { readonly color: ColorRef; readonly glyph: string } {
  const look = toastLook(t.level);
  return t.level === 'needs-you' ? { color: 'session.needsYou', glyph: pickGlyph(SESSION_STATE_GLYPHS['needs-permission'], tier) } : { color: look.color, glyph: pickGlyph(GLYPHS[look.glyph], tier) };
}

/** How long a toast takes to slide in. */
const SLIDE_MS = 180;

/** A toast in the hub: a card that comes in from the right. */
function ToastCard(props: ToastParts): ReactElement {
  const theme = useTheme();
  const tier = useGlyphTier();
  const pictures = usePictures();
  const { item: t, width } = props;
  const slid = easeOut(useSequence(t.key, SLIDE_MS) / SLIDE_MS);
  // Plain text does not slide: it is there.
  const k = pictures ? slid : 1;
  const sign = toastSign(t, tier);
  const edge = blend(theme.surface.overlay, resolveColorRef(sign.color, theme) ?? theme.border.strong, 0.8);
  const draw: DrawPicture = (p) => drawPlate(p, theme, 0, 0, p.width - 1, p.height - 2, edge);
  return h(
    Box,
    { left: Math.round((1 - k) * width), flexShrink: 0, paddingX: pictures ? 3 : 1, paddingTop: 1, paddingBottom: pictures ? 2 : 1, columnGap: 2, ...(pictures ? {} : { bg: 'surface.overlay' as const }), hoverStyle: { bold: true }, ...props.handlers },
    h(CardGround, null),
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: edge }),
    h(Text, { fg: sign.color, bold: true, flexShrink: 0 }, sign.glyph),
    h(Text, { fg: 'text.primary', flexGrow: 1, flexShrink: 1, wrap: 'wrap' }, t.text),
    props.chip !== undefined ? h(KeyChip, { legend: props.chip }) : null,
  );
}

/** A toast over a game: flat, with a bar in its colour. */
function FlatToast(props: ToastParts): ReactElement {
  const tier = useGlyphTier();
  const { item: t, chip } = props;
  const sign = toastSign(t, tier);
  // The bar, the sign, the chip and their gaps leave this much for the words; a count that does not
  // fit is said shorter ("3 need you") instead of cut ("3 sessions ne…").
  const room = props.width - 5 - (chip !== undefined ? 2 : 0);
  const words = t.compact && t.short !== undefined && t.text.length > room ? t.short : t.text;
  return h(
    Box,
    { ...(t.compact ? { height: 1 } : {}), flexShrink: 0, bg: 'surface.overlay', paddingRight: 1, columnGap: 1, overflow: 'hidden', hoverStyle: { bg: 'focus.hoverBg', bold: true }, ...props.handlers },
    h(Box, { width: 1, flexShrink: 0, bg: sign.color }),
    h(Text, { fg: sign.color, bold: true, flexShrink: 0 }, sign.glyph),
    h(Text, { fg: 'text.primary', bold: t.compact, wrap: t.compact ? 'truncate' : 'wrap', flexShrink: 1 }, words, chip !== undefined && !t.compact ? h(Text, { fg: 'accent.primary', bold: true }, ` ${chip}`) : null),
    chip !== undefined && t.compact ? h(Text, { fg: 'accent.primary', bold: true, flexShrink: 0 }, chip) : null,
  );
}

/**
 * The hint bar while an overlay is open (it has the keys, not the screen under it): Esc first, then
 * the overlay's own keys and buttons.
 */
export function overlayChips(overlay: ShellOverlay, options: { readonly scrolls?: boolean; readonly tier?: number } = {}): HintChip[] {
  const arrows = (options.tier ?? 1) >= 1 ? '↑↓' : 'Up/Dn';
  const chip = (action: string, key: string, label: string, priority: number, group: HintChip['group'] = 'primary'): HintChip => ({ action, chip: key, label, group, priority });
  switch (overlay.kind) {
    case 'help':
      return [chip('nav.back', 'Esc', 'Close', 1, 'back'), ...(options.scrolls === true ? [chip('nav.down', arrows, 'Scroll', 5, 'nav')] : []), chip('nav.confirm', 'Enter', 'Close', 9)];
    case 'palette':
      return [chip('nav.back', 'Esc', 'Close', 1, 'back'), chip('nav.confirm', 'Enter', 'Run', 2), chip('nav.down', arrows, 'Choose', 5, 'nav'), chip('palette.type', 'Type', 'Filter', 8, 'context')];
    case 'confirm':
      return [chip('nav.back', 'Esc', overlay.cancelLabel, 1, 'back'), chip('nav.confirm', 'Enter', overlay.danger === true ? overlay.cancelLabel : overlay.confirmLabel, 2), chip('focus.next', 'Tab', 'Other button', 6, 'nav')];
  }
}

/** §4.3: below 60×20 one centred card replaces the hub. */
export function TooSmallCard(): ReactElement {
  const size = useUiSize();
  const need = `${MIN_HUB_SIZE.width}×${MIN_HUB_SIZE.height}`;
  const have = `${size.width}×${size.height}`;
  const lines =
    size.width >= 30
      ? [h(Text, { key: 'a', fg: 'brand.duckYellow', bold: true, align: 'center' }, '(o>  Too cozy in here'), h(Text, { key: 'b', fg: 'text.secondary', align: 'center' }, `Make the window ${need} or bigger (now ${have}).`), h(Text, { key: 'c', fg: 'text.muted', align: 'center' }, 'Sessions keep running · q quits')]
      : [h(Text, { key: 'a', fg: 'brand.duckYellow', bold: true, align: 'center' }, '(o>'), h(Text, { key: 'b', fg: 'text.secondary', align: 'center' }, `need ${need}`)];
  // Focusable so the shell's keys (q, Ctrl+C, ?) still reach it.
  return h(Column, { flexGrow: 1, justifyContent: 'center', alignItems: 'center', bg: 'surface.base', focusable: true, autoFocus: true, focusId: 'too-small', focusStyle: {} }, ...lines);
}
