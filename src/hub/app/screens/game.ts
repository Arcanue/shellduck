/**
 * A game's own page: its name, one line, and what can be done with it, beside its demo. How to play
 * and the trophies are pages of their own under it.
 */

import type { ReactElement } from 'react';

import type { ActionId } from '../../../engine/contracts/index.js';
import type { HubGameEntry } from '../../contracts/index.js';
import { wrapText } from '../../../engine/render/index.js';
import { Box, Column, GLYPH_CONTRAST, KeyChip, Text, h, themedAccent, useGlyphTier, useMeasure, useTheme } from '../../../tui/index.js';
import { useLibrary, useServices, useVersion } from '../hooks.js';
import { GAME_KEYMAP } from '../keymaps.js';
import { useHubUi } from '../ui/context.js';
import { BigText, DemoStage, MenuButton, Panel, PondBackdrop, Screen, useArrows } from '../ui/kit.js';
import { gameSideWidth, gameStage, isRoomy, titleRowsFor } from '../ui/sizes.js';
import { GameTrophies, useTotals } from './trophies.js';

export interface GameScreenProps {
  readonly gameId: string;
  /** A sub-page: 'trophies', 'help'. */
  readonly page?: string;
}

export function GameScreen(props: GameScreenProps): ReactElement {
  const services = useServices();
  const entry = services.catalog.get(props.gameId);
  if (entry === undefined) return h(Screen, { hints: [{ chip: 'Esc', label: 'Back', action: 'nav.back' }] }, h(Column, { flexGrow: 1, alignItems: 'center', justifyContent: 'center' }, h(Text, null, 'This game is not here any more.')));
  if (props.page === 'trophies') return h(GameTrophies, { gameId: props.gameId });
  if (props.page === 'help') return h(HowToPlay, { entry });
  return h(GamePage, { entry });
}

const NEVER = () => (): void => undefined;

function GamePage(props: { readonly entry: HubGameEntry }): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const theme = useTheme();
  const arrows = useArrows();
  const measure = useMeasure();
  const { info } = props.entry;
  const { shelves } = useLibrary(services);
  const totals = useTotals(services.achievements, info.id);
  const roomy = isRoomy(ui.size);
  const side = gameSideWidth(ui.size);
  const accent = themedAccent(info.accent, theme, GLYPH_CONTRAST);
  const waits = ui.paused?.gameId === info.id;
  const saved = !waits && shelves.continue.includes(info.id);
  const over = waits && ui.paused?.over === true;
  // A match with a friend is given up in its own menu, never by starting something else from here.
  const match = waits && ui.paused?.match === true;
  const why = services.catalog.unavailable(info.id);
  const best = services.library.stats(info.id)?.best;
  const favorite = shelves.favorites.has(info.id);
  const { lan } = services;
  useVersion(lan?.subscribe ?? NEVER);
  const friends = lan?.snapshot();
  // Only when there is somebody to ask, and never beside a game that waits: that page has enough on it.
  const withFriend = !waits && !saved && friends?.state === 'on' && friends.friends.length > 0 && friends.table === undefined && friends.playable?.includes(info.id) === true;
  const playFriend = (): void => {
    lan!.hostTable();
    lan!.chooseGame(info.id);
    ui.go({ section: 'multiplayer', path: [] });
  };
  const width = Math.min(30, side - 2);
  const rows = roomy ? 3 : 1;
  const words = why ?? info.tagline;
  // Against somebody the score is a tally of rounds: no best to beat.
  const showBest = best !== undefined && best > 0 && info.players.min < 2;
  const page = (id: string) => (): void => ui.go({ section: 'games', path: ['game', info.id, id], gameId: info.id });
  const onAction = (a: ActionId): boolean => {
    if (a !== 'picker.favourite') return false;
    services.bus.command({ type: 'game.favorite', gameId: info.id, on: !favorite });
    ui.cue(favorite ? 'ui.unfavorite' : 'ui.favorite');
    return true;
  };
  const buttons = [
    h(MenuButton, { key: 'play', label: match ? 'Back to the match' : waits || saved ? (over ? 'Back to the game' : 'Continue') : 'Play', primary: true, autoFocus: true, focusId: 'game.play', width, rows, disabled: why !== undefined, onPress: () => ui.play(info.id) }),
    !match && (waits || saved) ? h(MenuButton, { key: 'new', label: 'New game', focusId: 'game.new', width, rows, onPress: () => ui.playNew(info.id) }) : null,
    !match && info.vsProviders ? h(MenuButton, { key: 'opponent', label: 'Opponent', focusId: 'game.opponent', width, rows, onPress: () => ui.options(info.id) }) : null,
    withFriend ? h(MenuButton, { key: 'friend', label: 'Play a friend', focusId: 'game.friend', width, rows, onPress: playFriend }) : null,
    totals.total > 0 ? h(MenuButton, { key: 'trophies', label: 'Trophies', note: `${totals.unlocked} of ${totals.total}`, focusId: 'game.trophies', width, rows, onPress: page('trophies') }) : null,
    h(MenuButton, { key: 'help', label: 'How to play', focusId: 'game.help', width, rows, autoFocus: why !== undefined, onPress: page('help') }),
  ].filter((b) => b !== null);
  // Every button is on screen, whatever the window: the title takes what they leave (tabs, keys and
  // the margins are the other rows), down to one line of plain words.
  const spare = ui.size.height - 2 - (roomy ? 2 : 1) - (roomy ? 1 : 0) - wrapText(measure, words, side).length - (showBest ? (roomy ? 2 : 1) : 0) - 1 - buttons.length * rows;
  const titleRows = Math.min(roomy ? 17 : 9, Math.max(1, spare));
  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { dim: roomy ? 0.35 : 0.55, horizon: 0.36, pan: 12 }),
      hints: [{ chip: arrows.updown, label: 'Choose' }, { chip: arrows.enter, label: 'Select' }, { chip: 'f', label: favorite ? 'Unfavorite' : 'Favorite', action: 'picker.favourite' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
      keymap: GAME_KEYMAP,
      onAction,
    },
    h(
      Box,
      { flexGrow: 1, marginTop: roomy ? 2 : 1, paddingX: 3, columnGap: 2, overflow: 'hidden' },
      h(
        Column,
        { width: side, flexShrink: 0 },
        h(BigText, { text: info.title, width: side, rows: titleRows, maxLines: 2, color: accent, align: 'left', maxScale: 2 }),
        h(
          Column,
          { marginTop: roomy ? 1 : 0, rowGap: roomy ? 1 : 0, flexShrink: 0 },
          h(Text, { fg: why !== undefined ? 'status.warning' : 'text.primary', wrap: 'wrap' }, words),
          showBest ? h(Text, null, h(Text, { fg: 'text.muted' }, 'Best  '), h(Text, { bold: true, fg: 'accent.primary' }, best.toLocaleString('en-US'))) : null,
        ),
        h(
          Column,
          { marginTop: 1 },
          buttons,
        ),
      ),
      h(DemoStage, { gameId: info.id, title: info.title, accent, ...gameStage(ui.size), onPress: () => ui.play(info.id) }),
    ),
  );
}

// ─── How to play ─────────────────────────────────────────────────────────────────────────────────

/** A key as it can be shown on a terminal without arrows. */
export function keyLegend(key: string, tier: number): string {
  if (tier >= 1) return key;
  return ({ '←↑↓→': 'Arrows', '←→': 'Left/Right', '↑↓': 'Up/Down', '↑': 'Up', '↓': 'Down' } as Readonly<Record<string, string>>)[key] ?? key.replace('–', '-');
}

/** Columns of the longest key legend and its cap. */
const KEYS = 13;

function HowToPlay(props: { readonly entry: HubGameEntry }): ReactElement {
  const ui = useHubUi();
  const theme = useTheme();
  const tier = useGlyphTier();
  const arrows = useArrows();
  const { info } = props.entry;
  const { size } = ui;
  const roomy = isRoomy(size);
  const titleRows = titleRowsFor(size);
  const how = info.howTo;
  const keys = how?.keys ?? [];
  const width = Math.min(62, size.width - 6);
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.4, horizon: 0.36, pan: 14 }), hints: [{ chip: arrows.enter, label: 'Play' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }] },
    h(Column, { height: titleRows, flexShrink: 0, marginTop: roomy ? 1 : 0, alignItems: 'center' }, h(BigText, { text: 'How to play', width: size.width - 6, rows: titleRows, color: themedAccent(info.accent, theme, GLYPH_CONTRAST), maxScale: roomy ? 2 : 1 })),
    h(
      Column,
      { flexGrow: 1, marginTop: roomy ? 2 : 1, alignItems: 'center', rowGap: size.height >= 24 ? 1 : 0, overflow: 'hidden' },
      h(
        Panel,
        { width, paddingY: roomy ? 2 : 0, rowGap: roomy ? 2 : size.height >= 24 ? 1 : 0 },
        h(Text, { fg: 'text.primary', bold: true, wrap: 'truncate', align: 'center' }, how?.goal ?? info.tagline),
        keys.length === 0
          ? h(Text, { fg: 'text.secondary', wrap: 'wrap', align: 'center' }, info.controls)
          : h(
              Column,
              { rowGap: roomy ? 1 : 0, alignItems: 'center' },
              ...keys.map(([key, does]) =>
                h(Box, { key: `${key}${does}`, height: 1, width: KEYS + 2 + 24, columnGap: 2 }, h(Box, { width: KEYS, flexShrink: 0, justifyContent: 'flex-end' }, h(KeyChip, { legend: keyLegend(key, tier) })), h(Text, { fg: 'text.primary', wrap: 'truncate' }, does)),
              ),
            ),
      ),
      h(MenuButton, { label: 'Play', primary: true, autoFocus: true, focusId: 'help.play', width: 24, onPress: () => ui.play(info.id) }),
    ),
  );
}
