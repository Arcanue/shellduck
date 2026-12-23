/**
 * A section: its games on the left, the chosen one alive on the right. The demo is the description;
 * under it one line says what the game is. Enter opens the game's page.
 */

import type { ReactElement } from 'react';

import type { ActionId } from '../../../engine/contracts/index.js';
import { pickGlyph } from '../../../engine/contracts/index.js';
import { SHELF_LABELS, shelfGames, type HubGameEntry, type Route, type ShelfId } from '../../contracts/index.js';
import { Box, Column, GLYPH_CONTRAST, Spacer, TEXT_CONTRAST, Text, h, themedAccent, useGlyphTier, useTheme } from '../../../tui/index.js';
import { randomPick } from '../games/model.js';
import { useLibrary, useServices } from '../hooks.js';
import { PICKER_KEYMAP } from '../keymaps.js';
import { sectionColor, type SectionArt } from '../scene/art.js';
import { useHubUi, useRemembered } from '../ui/context.js';
import { BigText, CardList, type CardRow, DemoStage, PondBackdrop, Screen, useArrows } from '../ui/kit.js';
import { isRoomy, shelfListWidth, shelfStage, titleRowsFor } from '../ui/sizes.js';

export interface ShelfScreenProps {
  readonly route: Route;
  readonly random: () => number;
}

export function ShelfScreen(props: ShelfScreenProps): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const theme = useTheme();
  const tier = useGlyphTier();
  const arrows = useArrows();
  const { shelves } = useLibrary(services);
  const shelf = (props.route.path[1] ?? 'arcade') as ShelfId;
  const games = shelfGames(services.catalog.entries, shelf, shelves);
  const [chosen, setChosen] = useRemembered<string | undefined>(`shelf.${shelf}`, games[0]?.info.id);
  const at = Math.max(0, games.findIndex((g) => g.info.id === chosen));
  const entry = games[at];
  const { width } = ui.size;
  const roomy = isRoomy(ui.size);
  const titleRows = titleRowsFor(ui.size);
  const listWidth = shelfListWidth(ui.size);
  const stage = shelfStage(ui.size);

  const select = (i: number): void => {
    ui.cue('nav.move');
    setChosen(games[i]?.info.id);
  };
  const open = (i = at): void => {
    const g = games[i];
    if (g !== undefined) ui.go({ section: 'games', path: ['game', g.info.id], gameId: g.info.id });
  };
  const onAction = (a: ActionId): boolean => {
    if (a === 'picker.play') open();
    else if (a === 'picker.now' && entry !== undefined) ui.play(entry.info.id);
    else if (a === 'picker.favourite' && entry !== undefined) {
      const on = !shelves.favorites.has(entry.info.id);
      services.bus.command({ type: 'game.favorite', gameId: entry.info.id, on });
      ui.cue(on ? 'ui.favorite' : 'ui.unfavorite');
    } else if (a === 'picker.random' && games.length > 1) {
      ui.cue('game.random');
      setChosen(games[randomPick(games.length, at, props.random)]?.info.id);
    } else return false;
    return true;
  };

  const row = (g: HubGameEntry, r: CardRow): ReactElement =>
    h(
      Box,
      { flexGrow: 1, columnGap: 2, overflow: 'hidden' },
      h(Box, { width: 2, flexShrink: 0 }, h(Text, { fg: r.fg === 'text.onAccent' ? 'text.onAccent' : themedAccent(g.info.accent, theme, TEXT_CONTRAST, theme.surface.sunken), wrap: 'clip', bold: true }, pickGlyph(g.info.icon, tier))),
      h(Text, { fg: r.fg, bold: r.selected, wrap: 'truncate' }, g.info.title),
      h(Spacer, null),
      shelves.favorites.has(g.info.id) ? h(Text, { fg: r.fg === 'text.onAccent' ? 'text.onAccent' : 'brand.duckYellow', flexShrink: 0 }, tier >= 1 ? '♥' : '*') : null,
    );
  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { dim: 0.35, horizon: 0.36, pan: 8 }),
      hints: [
        { chip: arrows.enter, label: 'Open', action: 'picker.play' },
        { chip: 'Space', label: 'Play', action: 'picker.now' },
        { chip: 'f', label: entry !== undefined && shelves.favorites.has(entry.info.id) ? 'Unfavorite' : 'Favorite', action: 'picker.favourite' },
        { chip: 'Esc', label: 'Back', action: 'nav.back' },
      ],
    },
    h(Box, { height: titleRows, flexShrink: 0, marginTop: roomy ? 1 : 0, paddingX: 3 }, h(BigText, { text: SHELF_LABELS[shelf] ?? 'Games', width: width - 6, rows: titleRows, color: sectionColor(theme, shelf as SectionArt), align: 'left', maxScale: roomy ? 2 : 1 })),
    h(
      Box,
      { flexShrink: 0, height: stage.height, marginTop: 1, paddingX: 3, columnGap: 4, overflow: 'hidden' },
      games.length === 0
        ? h(Text, { fg: 'text.secondary' }, 'Nothing here yet.')
        : h(CardList<HubGameEntry>, { items: games, selected: at, getKey: (g: HubGameEntry) => g.info.id, onSelect: select, onActivate: open, render: row, width: listWidth, rows: stage.height, focusId: 'shelf.list', autoFocus: true, keymap: PICKER_KEYMAP, onAction }),
      entry === undefined
        ? null
        : h(
            Column,
            { width: stage.width, flexShrink: 0 },
            h(DemoStage, { gameId: entry.info.id, title: entry.info.title, accent: themedAccent(entry.info.accent, theme, GLYPH_CONTRAST), ...stage, onPress: () => open() }),
          ),
    ),
    // Under the demo; a line longer than the demo is wide runs on to the left instead of being cut.
    entry === undefined
      ? null
      : h(
          Box,
          { height: 1, flexShrink: 0, paddingX: 3, justifyContent: 'flex-end', overflow: 'hidden' },
          h(Box, { minWidth: stage.width, flexShrink: 1, justifyContent: 'center', overflow: 'hidden' }, h(Text, { fg: 'text.primary', wrap: 'truncate' }, entry.info.tagline)),
        ),
  );
}
