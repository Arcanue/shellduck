/**
 * The play screen (decision O4): the game viewport (an engine slot the game session draws into, at
 * exactly the rect `playLayout` gives the host), the sessions sidebar beside it, and one quiet row of
 * keys under the game. The pause menu is not drawn here: the game session draws the hub's
 * `createHubPauseOverlay` inside the viewport.
 *
 * While the game runs the keys go to the game (the host routes them), so this screen is mostly
 * mouse: a click on a session jumps, a click on a key in the row does what the key does. The hub keys
 * a game can never take are F1 (keys), F2 (sidebar) and F3 (jump to the session that needs you most;
 * it shows only while someone waits, DEC-2). When the game is paused without its menu (a jump, focus
 * loss), Esc / G / p resume through the UI. While a UI overlay is open the row shows its keys instead.
 */

import { useState, type ReactElement } from 'react';

import type { HintChip, Size } from '../../engine/contracts/index.js';
import type { GameSlot, SessionView, SidebarPreference } from '../contracts/index.js';
import { needsYou, SLOT_GAME } from '../contracts/index.js';
import { Box, Slot, Spacer, Text, h, useGlyphTier, useMeasure } from '../../tui/index.js';
import { sessionProject } from './format.js';
import { PLAY_KEYMAP, SHELL_ACTIONS } from './keymaps.js';
import { DEFAULT_MIN_GAME, playViewLayout } from './layout.js';
import { SessionIcon } from './sessions/icon.js';
import { stateWords } from './sessions/live.js';
import { SessionsSidebar } from './sessions/sidebar.js';

export interface PlayScreenProps {
  readonly size: Size;
  readonly slot: Extract<GameSlot, { status: 'running' | 'paused' }>;
  readonly title: string;
  readonly minGame?: Size;
  readonly sidebar: SidebarPreference;
  readonly views: readonly SessionView[];
  readonly jumping: readonly string[];
  readonly now: number;
  readonly onJump: (key: string) => void;
  readonly onUrgent: () => void;
  readonly onCycleSidebar: () => void;
  readonly onPause: () => void;
  readonly onResume: () => void;
  /** Back in the pause menu, as Esc does: from one of its pages to the first one, from there to the game. */
  readonly onMenuBack: () => void;
  /** Someone waits (F3 shows). */
  readonly urgent?: boolean;
  /** F1. */
  readonly onHelp?: () => void;
  /** An overlay is open: the row shows its keys. */
  readonly overlayChips?: readonly HintChip[];
}

/** One key of the row: what to press and what it does, in few words. */
interface RowKey {
  readonly key: string;
  readonly label: string;
  readonly onPress?: () => void;
  /** Somebody waits for this one. */
  readonly loud?: boolean;
}

/** Columns between two keys. */
const GAP = 3;

/** The play screen. */
export function PlayScreen(props: PlayScreenProps): ReactElement {
  const tier = useGlyphTier();
  const measure = useMeasure();
  const layout = playViewLayout(props.size, props.sidebar, props.minGame ?? DEFAULT_MIN_GAME);
  const { viewport: v, hints } = layout;
  const menuOpen = props.slot.status === 'paused' && props.slot.menuOpen === true;
  const paused = props.slot.status === 'paused' && !menuOpen;
  const onAction = (action: string): boolean => {
    if (action !== SHELL_ACTIONS.playResume || props.slot.status !== 'paused') return false;
    props.onResume();
    return true;
  };
  // The strip shows icons only: the row names the one under the pointer.
  const [hoverKey, setHoverKey] = useState<string | undefined>(undefined);
  const hovered = layout.sidebarMode === 'strip' && hoverKey !== undefined ? props.views.find((x) => x.key === hoverKey) : undefined;
  const onHover = (key: string, over: boolean): void => setHoverKey((cur) => (over ? key : cur === key ? undefined : cur));

  const title = paused ? `${props.title} paused` : props.title;
  const waiting = props.urgent === true ? props.views.find((x) => needsYou(x.shown)) : undefined;
  const keys: RowKey[] =
    props.overlayChips !== undefined
      ? props.overlayChips.map((c) => ({ key: c.chip, label: c.label }))
      : menuOpen
        ? [{ key: 'Esc', label: 'Back', onPress: props.onMenuBack }, { key: tier >= 1 ? '↑↓' : 'Up/Dn', label: 'Choose' }, { key: 'Enter', label: 'Select' }]
        : [
            paused ? { key: 'G', label: 'Resume', onPress: props.onResume } : { key: 'Esc', label: 'Pause', onPress: props.onPause },
            { key: 'F2', label: 'Sessions', onPress: props.onCycleSidebar },
            ...(props.onHelp !== undefined ? [{ key: 'F1', label: 'Keys', onPress: props.onHelp }] : []),
            ...(props.urgent === true ? [{ key: 'F3', label: waiting === undefined ? 'Jump' : `Jump to ${sessionProject(waiting)}`, onPress: props.onUrgent, loud: true }] : []),
          ];
  // In a narrow row F1 goes first, then the project's name; Esc, F2 and F3 stay.
  const cells = (list: readonly RowKey[]): number => list.reduce((n, k) => n + measure.width(k.key) + 1 + measure.width(k.label) + GAP, 2);
  let shown = keys;
  // A dialog's last keys go where they would be cut.
  while (hints !== undefined && props.overlayChips !== undefined && shown.length > 1 && cells(shown) - GAP > hints.width) shown = shown.slice(0, -1);
  if (hints !== undefined && props.overlayChips === undefined && !menuOpen) {
    const fits = (list: readonly RowKey[]): boolean => cells(list) + GAP + measure.width(title) <= hints.width;
    if (!fits(shown)) shown = shown.filter((k) => k.key !== 'F1');
    if (!fits(shown)) shown = shown.map((k) => (k.key === 'F3' ? { ...k, label: 'Jump' } : k));
  }
  return h(
    Box,
    { flexGrow: 1, focusable: true, autoFocus: true, focusId: 'play', focusStyle: {}, keymap: PLAY_KEYMAP, onAction },
    h(Slot, { slot: SLOT_GAME, position: 'absolute', left: v.x, top: v.y, width: v.width, height: v.height, placeholder: { bg: 'surface.base', fg: 'text.muted', text: `Loading ${props.title}…` } }),
    layout.sidebar !== undefined && layout.sidebarMode !== 'hidden' ? h(SessionsSidebar, { rect: layout.sidebar, mode: layout.sidebarMode, views: props.views, jumping: props.jumping, now: props.now, onJump: props.onJump, onCycle: props.onCycleSidebar, onHover }) : null,
    hints === undefined
      ? null
      : h(
          Box,
          { position: 'absolute', left: hints.x, top: hints.y, width: hints.width, height: 1, paddingX: 1, columnGap: GAP, bg: 'surface.base', overflow: 'hidden' },
          ...shown.map((k) =>
            h(
              Text,
              { key: k.key, wrap: 'clip', flexShrink: 0, ...(k.onPress !== undefined ? { onClick: () => k.onPress!(), hoverStyle: { underline: true } } : {}) },
              h(Text, { fg: k.loud === true ? 'session.needsYou' : 'text.secondary', bold: true }, k.key),
              h(Text, { fg: k.loud === true ? 'session.needsYou' : 'text.muted' }, ` ${k.label}`),
            ),
          ),
          h(Spacer, null),
          props.overlayChips !== undefined
            ? null
            : hovered !== undefined
              ? h(Box, { flexShrink: 1, columnGap: 1, overflow: 'hidden' }, h(SessionIcon, { state: hovered.shown }), h(Text, { wrap: 'truncate', flexShrink: 1 }, h(Text, { fg: 'text.primary', bold: true }, sessionProject(hovered)), h(Text, { fg: 'text.secondary' }, ` ${stateWords(hovered, props.now)}`)))
              : h(Text, { fg: paused ? 'accent.primary' : 'text.muted', bold: paused, wrap: 'truncate', flexShrink: 1 }, title),
        ),
  );
}
