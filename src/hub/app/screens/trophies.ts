/** Trophies: the room (every game and how many of its medals hang) and one game's medals. */

import { useSyncExternalStore, type ReactElement } from 'react';

import { pickGlyph } from '../../../engine/contracts/index.js';
import { HUB_ACHIEVEMENTS_ID, type AchievementTotals, type AchievementsService } from '../../contracts/index.js';
import { Box, Canvas, Column, GLYPH_CONTRAST, Spacer, TEXT_CONTRAST, Text, h, themedAccent, useGlyphTier, usePictures, useTheme, type DrawPicture } from '../../../tui/index.js';
import { useServices } from '../hooks.js';
import { SETTINGS_KEYMAP } from '../keymaps.js';
import { drawMedal, ribbonHeight } from '../scene/medals.js';
import { useHubUi, useRemembered } from '../ui/context.js';
import { BigText, CardList, PondBackdrop, Screen, useArrows, type CardRow } from '../ui/kit.js';
import { isRoomy, titleRowsFor } from '../ui/sizes.js';
import { TrophyCase } from '../ui/trophy-case.js';
import { Words } from '../ui/words.js';

const NONE: AchievementTotals = Object.freeze({ unlocked: 0, total: 0, bronze: 0, silver: 0, gold: 0 });
const noSubscribe = (): (() => void) => () => undefined;

/** Reads the totals of a game (or of everything) and follows them. */
export function useTotals(service: AchievementsService | undefined, gameId?: string): AchievementTotals {
  const read = (): AchievementTotals => service?.totals(gameId) ?? NONE;
  return useSyncExternalStore(service !== undefined ? (cb) => service.subscribe(cb) : noSubscribe, read, read);
}

export interface TrophiesScreenProps {
  /** One game's medals; absent: the whole room. */
  readonly gameId?: string;
}

export function TrophiesScreen(props: TrophiesScreenProps): ReactElement {
  return props.gameId === undefined ? h(TrophyRoom, null) : h(GameTrophies, { gameId: props.gameId });
}

// ─── One game's medals ───────────────────────────────────────────────────────────────────────────

export function GameTrophies(props: { readonly gameId: string }): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const theme = useTheme();
  const arrows = useArrows();
  const service = services.achievements;
  const totals = useTotals(service, props.gameId);
  const entry = services.catalog.get(props.gameId);
  const title = props.gameId === HUB_ACHIEVEMENTS_ID ? 'Shellduck' : (entry?.info.title ?? props.gameId);
  const roomy = isRoomy(ui.size);
  const titleRows = titleRowsFor(ui.size);
  const width = Math.min(132, ui.size.width - 4);
  const color = entry !== undefined ? themedAccent(entry.info.accent, theme, GLYPH_CONTRAST) : theme.accent.primary;
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.4, horizon: 0.36, pan: 6 }), hints: [{ chip: arrows.move, label: 'Look' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }] },
    h(
      Column,
      { flexShrink: 0, marginTop: roomy ? 1 : 0, alignItems: 'center' },
      h(BigText, { text: title, width: ui.size.width - 6, rows: titleRows, color, maxScale: roomy ? 2 : 1 }),
      roomy ? h(Words, null, h(Text, { fg: 'text.secondary' }, `${totals.unlocked} of ${totals.total}`)) : null,
    ),
    h(Column, { flexGrow: 1, marginTop: 1, alignItems: 'center', overflow: 'hidden' }, h(TrophyCase, { id: props.gameId, items: service?.list(props.gameId) ?? [], width, height: ui.size.height - 3 - titleRows - (roomy ? 2 : 0) })),
  );
}

// ─── The room ────────────────────────────────────────────────────────────────────────────────────

interface Shelf {
  readonly id: string;
  readonly title: string;
  readonly glyph: string;
  readonly accent: number;
  readonly totals: AchievementTotals;
}

function TrophyRoom(): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const theme = useTheme();
  const tier = useGlyphTier();
  const arrows = useArrows();
  const service = services.achievements;
  const all = useTotals(service);
  const shelves: Shelf[] = service === undefined ? [] : [
    { id: HUB_ACHIEVEMENTS_ID, title: 'Shellduck', glyph: tier >= 1 ? '◆' : '*', accent: theme.brand.duckYellow, totals: service.totals(HUB_ACHIEVEMENTS_ID) },
    ...services.catalog.entries.map((e) => ({ id: e.info.id, title: e.info.title, glyph: pickGlyph(e.info.icon, tier), accent: themedAccent(e.info.accent, theme, TEXT_CONTRAST, theme.surface.sunken), totals: service.totals(e.info.id) })),
  ].filter((s) => s.totals.total > 0);
  const [chosen, setChosen] = useRemembered<string | undefined>('trophies.shelf', shelves[0]?.id);
  const at = Math.max(0, shelves.findIndex((s) => s.id === chosen));
  const { size } = ui;
  const roomy = isRoomy(size);
  const titleRows = titleRowsFor(size);
  const drop = roomy ? 2 : 1;
  const cabinet = size.width >= 100 ? 44 : 0;
  const listWidth = Math.min(64, size.width - 6 - (cabinet > 0 ? cabinet + 4 : 0));
  const rows = size.height - 2 - titleRows - drop - (roomy ? 2 : 1);
  const pips = (t: AchievementTotals): string => (t.total > 10 || listWidth < 44 ? `${t.unlocked} of ${t.total}` : (tier >= 1 ? '●' : '*').repeat(t.unlocked) + (tier >= 1 ? '○' : '.').repeat(t.total - t.unlocked));
  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { dim: 0.35, horizon: 0.36, pan: 4 }),
      hints: [{ chip: arrows.updown, label: 'Choose' }, { chip: arrows.enter, label: 'Open' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    },
    h(Column, { flexShrink: 0, marginTop: roomy ? 1 : 0, alignItems: 'center' }, h(BigText, { text: 'Trophies', width: size.width - 6, rows: titleRows, color: theme.brand.duckYellow, maxScale: roomy ? 2 : 1 }), all.total === 0 ? h(Box, { height: 1 }) : h(Words, null, h(Text, { fg: 'text.secondary' }, `${all.unlocked} of ${all.total}`))),
    h(
      Box,
      { flexGrow: 1, marginTop: drop - 1, justifyContent: 'center', columnGap: 4, overflow: 'hidden' },
      cabinet > 0 ? h(Cabinet, { totals: all, width: cabinet, height: Math.min(20, rows) }) : null,
      shelves.length === 0
        ? h(Text, { fg: 'text.secondary' }, 'Nothing here yet.')
        : h(CardList<Shelf>, {
            items: shelves,
            selected: at,
            getKey: (s: Shelf) => s.id,
            onSelect: (i: number) => {
              ui.cue('nav.move');
              setChosen(shelves[i]?.id);
            },
            onActivate: (i: number) => ui.go({ section: 'profile', path: ['trophies', shelves[i]!.id] }),
            oneClick: true,
            render: (s: Shelf, r: CardRow) =>
              h(
                Box,
                { flexGrow: 1, columnGap: 2, overflow: 'hidden' },
                h(Box, { width: 2, flexShrink: 0 }, h(Text, { fg: r.fg === 'text.onAccent' ? r.fg : s.accent, bold: true, wrap: 'clip' }, s.glyph)),
                h(Text, { fg: r.fg, bold: r.selected, wrap: 'truncate' }, s.title),
                h(Spacer, null),
                h(Text, { fg: r.fg === 'text.onAccent' ? r.fg : s.totals.unlocked > 0 ? 'accent.primary' : 'text.secondary', flexShrink: 0 }, pips(s.totals)),
              ),
            width: listWidth,
            rows,
            rowHeight: rows >= 26 ? 2 : 1,
            focusId: 'trophies.shelves',
            autoFocus: true,
            keymap: SETTINGS_KEYMAP,
          }),
    ),
  );
}

/** The three metals and how many of each hang, as big as the room allows. */
function Cabinet(props: { readonly totals: AchievementTotals; readonly width: number; readonly height: number }): ReactElement {
  const ui = useHubUi();
  const theme = useTheme();
  const pictures = usePictures();
  const metals = ['silver', 'gold', 'bronze'] as const;
  const step = props.width / 3;
  const r = Math.max(3, Math.min(6, Math.floor((props.height * 2 - 10) / 4)));
  const draw: DrawPicture = (p, ctx) => {
    metals.forEach((medal, i) => {
      const x = Math.round(step * (i + 0.5));
      const y = ribbonHeight(r) + 2 + (medal === 'gold' ? 0 : 5);
      const glint = ((ctx.t + i * 600) % 3600) / 700;
      drawMedal(p, theme, x, y, { medal, won: props.totals[medal] > 0, r: medal === 'gold' ? r + 1 : r, ...(glint < 1 && !ctx.reducedMotion ? { glint } : {}) });
    });
  };
  const textTop = Math.ceil((ribbonHeight(r) + 2 + 5 + r) / 2) + 1;
  return h(
    Box,
    { width: props.width, height: textTop + 2, flexShrink: 0 },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${props.totals.gold}/${props.totals.silver}/${props.totals.bronze}`, ...(props.totals.unlocked > 0 && ui.live ? { fps: 8 } : {}) }),
    ...metals.map((medal, i) =>
      h(
        Column,
        { key: medal, position: 'absolute', left: Math.round(step * i), top: textTop, width: Math.floor(step), alignItems: 'center' },
        h(Text, { bold: true, fg: 'text.primary' }, String(props.totals[medal])),
        pictures ? null : h(Text, { fg: 'text.muted' }, medal),
      ),
    ),
  );
}
