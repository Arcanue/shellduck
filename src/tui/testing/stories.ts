/**
 * Stories: self-contained screens built only from the widget kit, for snapshot, layout and perf
 * tests and for the demo the shell builder screenshots through the pty harness.
 *
 * - `ChromeStory`: a hub-like screen (header tabs, sessions sidebar, shelf, game grid, a preview
 *   slot, hint bar, toasts, command palette, confirm dialog);
 * - `GalleryStory`: every control and display widget on one screen.
 *
 * Content is fixed (no clocks, no randomness) so snapshots are stable.
 */

import { useState, type ReactElement } from 'react';

import type { ActionId } from '../../engine/contracts/index.js';
import { DEFAULT_KEYMAPS } from '../../engine/input/index.js';
import { HUB_ACTIONS, HUB_GLOBAL_KEYMAP, HUB_TABS, SLOT_PREVIEW, type Toast } from '../../hub/contracts/index.js';
import { Box, Column, Slot, Spacer, Text, h } from '../components/primitives.js';
import { Button, Slider, Toggle } from '../widgets/controls.js';
import { Badge, Card, KeyChip, ProgressBar, Sparkline, Spinner, StateIcon, type SessionState } from '../widgets/display.js';
import { Grid } from '../widgets/grid.js';
import { HintBar } from '../widgets/hint-bar.js';
import { List } from '../widgets/list.js';
import { Confirm } from '../widgets/modal.js';
import { CommandPalette, type PaletteCommand } from '../widgets/palette.js';
import { ScrollView } from '../widgets/scroll-view.js';
import { Shelf, Tabs } from '../widgets/tabs.js';
import { TextInput } from '../widgets/text-input.js';
import { ToastStack } from '../widgets/toast.js';

/** The hub keymap (engine default) for story roots. */
const HUB_KEYMAP = DEFAULT_KEYMAPS.find((m) => m.context === 'hub')!;
const PICKER_KEYMAP = DEFAULT_KEYMAPS.find((m) => m.context === 'picker')!;

/** A game card in the story grid. */
export interface StoryGame {
  readonly id: string;
  readonly title: string;
  readonly genre: string;
  readonly players: string;
}

/** The story's games (fixed). */
export const STORY_GAMES: readonly StoryGame[] = Object.freeze([
  { id: 'cloud-hopper', title: 'Cloud Hopper', genre: 'Arcade', players: '1' },
  { id: 'snake', title: 'Snake', genre: 'Arcade', players: '1-4' },
  { id: 'tic-tac-toe', title: 'Tic-Tac-Toe', genre: 'Board', players: '2' },
  { id: 'chess', title: 'Chess', genre: 'Board', players: '2' },
  { id: 'pond-pong', title: 'Pond Pong', genre: 'Arcade', players: '2' },
  { id: 'duck-hunt', title: 'Duck Dash', genre: 'Party', players: '1-4' },
  { id: 'minesweeper', title: 'Minesweeper', genre: 'Puzzle', players: '1' },
  { id: 'sudoku', title: 'Sudoku', genre: 'Puzzle', players: '1' },
  { id: 'tetra', title: 'Tetra Drop', genre: 'Puzzle', players: '1' },
  { id: 'quackjack', title: 'Quackjack', genre: 'Cards', players: '1-4' },
  { id: 'lily-jump', title: 'Lily Jump', genre: 'Arcade', players: '1' },
  { id: 'word-pond', title: 'Word Pond', genre: 'Puzzle', players: '1' },
]);

/** A session row in the story sidebar. */
export interface StorySession {
  readonly key: string;
  readonly name: string;
  readonly state: SessionState;
  readonly note: string;
}

export const STORY_SESSIONS: readonly StorySession[] = Object.freeze([
  { key: 'claude:api', name: 'api-server', state: 'needsYou', note: 'Approve edit?' },
  { key: 'codex:web', name: 'web-client', state: 'working', note: 'Running tests' },
  { key: 'claude:docs', name: 'docs', state: 'done', note: 'Finished' },
  { key: 'claude:infra', name: 'infra', state: 'idle', note: 'Idle 12m' },
  { key: 'codex:etl', name: 'etl-jobs', state: 'error', note: 'Exited 1' },
]);

const SHELVES = Object.freeze([
  { id: 'all', label: 'All', badge: 12 },
  { id: 'arcade', label: 'Arcade', badge: 5 },
  { id: 'board', label: 'Board', badge: 2 },
  { id: 'puzzle', label: 'Puzzle', badge: 4 },
  { id: 'party', label: 'Party', badge: 1 },
  { id: 'cards', label: 'Cards', badge: 1 },
  { id: 'favorites', label: 'Favorites', badge: 0 },
]);

const COMMANDS: readonly PaletteCommand[] = Object.freeze([
  { id: 'play:snake', label: 'Play Snake', group: 'Games' },
  { id: 'play:cloud-hopper', label: 'Play Cloud Hopper', group: 'Games' },
  { id: 'open:sessions', label: 'Open Sessions', group: 'Go to', keys: '2' },
  { id: 'open:settings', label: 'Open Settings', group: 'Go to', keys: '6' },
  { id: 'theme:next', label: 'Next theme', group: 'Display', keys: 't' },
  { id: 'toggle:sidebar', label: 'Toggle sessions sidebar', group: 'View', keys: 'F2' },
  { id: 'quit', label: 'Quit Ducky Games', group: 'App', keys: 'q' },
]);

/** Options for the chrome story. */
export interface ChromeStoryProps {
  /** Initial toasts (default: one needs-you toast). */
  readonly toasts?: readonly Toast[];
  /** Open the palette at start. */
  readonly palette?: boolean;
  /** Open the quit confirm at start. */
  readonly confirm?: boolean;
  /** Called for actions the story does not handle (theme switching, quit). */
  readonly onCommand?: (id: string) => void;
}

const DEFAULT_TOASTS: readonly Toast[] = Object.freeze([{ id: 't1', level: 'needs-you', text: 'api-server needs you: approve edit?', createdAt: 0, ttlMs: 60_000, sessionKey: 'claude:api' }]);

/** A hub-like screen exercising layout, focus, overlays and slots. */
export function ChromeStory(props: ChromeStoryProps): ReactElement {
  const [section, setSection] = useState<string>('games');
  const [shelf, setShelf] = useState('all');
  const [game, setGame] = useState(0);
  const [session, setSession] = useState(0);
  const [toasts, setToasts] = useState<readonly Toast[]>(props.toasts ?? DEFAULT_TOASTS);
  const [palette, setPalette] = useState(props.palette === true);
  const [confirm, setConfirm] = useState(props.confirm === true);
  const [played, setPlayed] = useState<string | undefined>(undefined);
  const games = shelf === 'all' ? STORY_GAMES : STORY_GAMES.filter((g) => g.genre.toLowerCase() === shelf);
  const selectedGame = games[Math.min(game, Math.max(0, games.length - 1))];

  const onAction = (action: ActionId): boolean => {
    const n = /^hub\.section(\d)$/.exec(action);
    if (n !== null) {
      setSection(HUB_TABS[Number(n[1]) - 1]!.id);
      return true;
    }
    switch (action) {
      case HUB_ACTIONS.palette:
        setPalette(true);
        return true;
      case 'hub.quit':
      case 'app.quit':
        setConfirm(true);
        return true;
      case 'hub.nextSection':
      case 'hub.prevSection': {
        const i = HUB_TABS.findIndex((t) => t.id === section);
        setSection(HUB_TABS[(i + (action === 'hub.nextSection' ? 1 : HUB_TABS.length - 1)) % HUB_TABS.length]!.id);
        return true;
      }
      default:
        return false;
    }
  };
  const run = (id: string): void => {
    setPalette(false);
    if (id === 'quit') setConfirm(true);
    else if (id === 'open:sessions') setSection('sessions');
    else if (id === 'open:settings') setSection('settings');
    else props.onCommand?.(id);
  };

  return h(
    Box,
    { width: '100%', height: '100%', keymap: HUB_GLOBAL_KEYMAP },
    h(
      Column,
      { flexGrow: 1, bg: 'surface.base', fg: 'text.primary', keymap: HUB_KEYMAP, onAction },
      // Header: brand, section tabs, status.
      h(
        Box,
        { height: 1, flexShrink: 0, bg: 'surface.raised', columnGap: 1 },
        h(Text, { fg: 'brand.duckYellow', bold: true, flexShrink: 0 }, ' Ducky Games'),
        h(Tabs, {
          items: HUB_TABS.map((t, i) => ({ id: t.id, label: t.label, hotkey: String(i + 1) })),
          active: section,
          onChange: setSection,
          passive: true,
        }),
        h(Spacer, null),
        h(Box, { flexShrink: 0 }, h(Badge, { text: '1 needs you', tone: 'warning' })),
      ),
      h(
        Box,
        { flexGrow: 1 },
        // Sessions sidebar.
        h(
          Column,
          { width: 26, flexShrink: 0, bg: 'surface.sidebar', paddingX: 1 },
          h(Text, { fg: 'text.secondary', bold: true }, 'Sessions'),
          h(List<StorySession>, {
            items: STORY_SESSIONS,
            selected: session,
            onSelect: setSession,
            getKey: (s) => s.key,
            focusId: 'sessions',
            renderItem: (s) => h(Box, { columnGap: 1, flexGrow: 1 }, h(StateIcon, { state: s.state }), h(Text, { wrap: 'truncate', flexGrow: 1 }, s.name)),
          }),
        ),
        // Main: shelf, grid and preview.
        h(
          Column,
          { flexGrow: 1, paddingX: 1, gap: 1 },
          h(Shelf, { items: SHELVES, active: shelf, onChange: setShelf, focusId: 'shelf' }),
          h(
            Box,
            { flexGrow: 1, columnGap: 2 },
            h(Grid<StoryGame>, {
              items: games,
              selected: game,
              onSelect: setGame,
              onActivate: (i) => setPlayed(games[i]?.id),
              cellWidth: 18,
              cellHeight: 4,
              rowGap: 0,
              focusId: 'games',
              autoFocus: true,
              keymap: PICKER_KEYMAP,
              onAction: (action) => {
                if (action !== 'picker.play') return false;
                setPlayed(selectedGame?.id);
                return true;
              },
              getKey: (g) => g.id,
              renderCell: (g, state) =>
                h(
                  Column,
                  {
                    flexGrow: 1,
                    border: 'rounded',
                    borderColor: state.selected ? (state.focused ? 'focus.ring' : 'accent.secondary') : 'border.subtle',
                    bg: state.selected ? 'surface.raised' : 'surface.base',
                    paddingX: 1,
                  },
                  h(Text, { bold: state.selected, wrap: 'truncate' }, g.title),
                  h(Text, { fg: 'text.muted', wrap: 'truncate' }, `${g.genre} · ${g.players}P`),
                ),
            }),
            h(
              Column,
              { width: '40%', minWidth: 24, flexShrink: 1, gap: 1 },
              h(Slot, { slot: SLOT_PREVIEW, flexGrow: 1, minHeight: 6, placeholder: { text: selectedGame?.title ?? 'Preview', fg: 'text.muted' } }),
              h(Text, { fg: 'text.secondary', wrap: 'truncate' }, played !== undefined ? `Launching ${played}...` : (selectedGame?.title ?? '')),
              h(Box, { columnGap: 1 }, h(Button, { label: 'Play', variant: 'primary', focusId: 'play', onPress: () => setPlayed(selectedGame?.id) }), h(Button, { label: 'Options', focusId: 'options', action: 'picker.options' })),
            ),
          ),
        ),
      ),
      h(Box, { flexShrink: 0, bg: 'surface.raised' }, h(HintBar, null)),
      h(ToastStack, {
        toasts,
        bottom: 2,
        onDismiss: (id) => setToasts((t) => t.filter((x) => x.id !== id)),
        onOpen: (t) => {
          setToasts((all) => all.filter((x) => x.id !== t.id));
          setSection('sessions');
        },
      }),
      palette ? h(CommandPalette, { commands: COMMANDS, onRun: run, onClose: () => setPalette(false) }) : null,
      confirm
        ? h(Confirm, {
            title: 'Quit Ducky Games?',
            message: 'Your sessions keep running in their own windows.',
            confirmLabel: 'Quit',
            danger: true,
            onConfirm: () => {
              setConfirm(false);
              props.onCommand?.('quit');
            },
            onCancel: () => setConfirm(false),
          })
        : null,
    ),
  );
}

/** Every control and display widget, for screenshots and snapshot tests. */
export function GalleryStory(): ReactElement {
  const [name, setName] = useState('Pip');
  const [code, setCode] = useState('');
  const [sound, setSound] = useState(true);
  const [motion, setMotion] = useState(false);
  const [volume, setVolume] = useState(60);
  const [presses, setPresses] = useState(0);
  return h(
    Column,
    { width: '100%', height: '100%', bg: 'surface.base', fg: 'text.primary', padding: 1, gap: 1, keymap: HUB_GLOBAL_KEYMAP },
    h(Text, { fg: 'brand.duckYellow', bold: true }, 'Widget gallery'),
    h(
      Box,
      { columnGap: 2, flexWrap: 'wrap' },
      h(Button, { label: 'Primary', variant: 'primary', autoFocus: true, focusId: 'b1', onPress: () => setPresses((n) => n + 1) }),
      h(Button, { label: 'Secondary', focusId: 'b2', onPress: () => setPresses((n) => n + 1) }),
      h(Button, { label: 'Danger', variant: 'danger', focusId: 'b3' }),
      h(Button, { label: 'Disabled', disabled: true }),
      h(Text, { fg: 'text.muted' }, `pressed ${presses}`),
    ),
    h(
      Box,
      { columnGap: 3 },
      h(Toggle, { label: 'Sound', value: sound, onChange: setSound, focusId: 'sound' }),
      h(Toggle, { label: 'Reduced motion', value: motion, onChange: setMotion, focusId: 'motion' }),
    ),
    h(Slider, { label: 'Volume', value: volume, onChange: setVolume, width: 24, focusId: 'volume', format: (v) => `${v}%` }),
    h(TextInput, { label: 'Name', value: name, onChange: setName, width: 40, focusId: 'name' }),
    h(TextInput, { label: 'Code', value: code, onChange: setCode, placeholder: 'friend code', maxLength: 12, secret: false, width: 40, focusId: 'code' }),
    h(
      Box,
      { columnGap: 2 },
      h(ProgressBar, { value: 0.42, width: 24, showPercent: true }),
      h(Spinner, { label: 'Working' }),
      h(Sparkline, { values: [1, 3, 2, 5, 8, 6, 9, 4, 7, 10, 6, 3], width: 12 }),
    ),
    h(
      Box,
      { columnGap: 2 },
      h(Badge, { text: 'NEW' }),
      h(Badge, { text: 'OK', tone: 'success' }),
      h(Badge, { text: '3', tone: 'danger' }),
      h(StateIcon, { state: 'needsYou', label: 'needs you' }),
      h(StateIcon, { state: 'working', label: 'working' }),
      h(StateIcon, { state: 'done', label: 'done' }),
    ),
    h(Box, { columnGap: 2 }, h(KeyChip, { legend: 'Enter', label: 'Play' }), h(KeyChip, { legend: 'Esc', label: 'Back' }), h(KeyChip, { legend: '?', label: 'Help' })),
    h(
      Box,
      // overflow hidden: this row gives up height to the rows above (CSS min-height: 0).
      { flexGrow: 1, columnGap: 2, overflow: 'hidden' },
      h(Card, { title: 'Card', subtitle: 'A raised panel', width: 30, focusId: 'card' }, h(Text, null, 'Cards hold content and take focus when pressable.')),
      h(
        ScrollView,
        { border: 'single', title: 'Scroll', flexGrow: 1, focusable: true, focusId: 'scroll', paddingX: 1 },
        ...Array.from({ length: 30 }, (_, i) => h(Text, { key: i, fg: i % 2 === 0 ? 'text.primary' : 'text.secondary' }, `Line ${i + 1} of scrolling content`)),
      ),
    ),
    h(HintBar, null),
  );
}
