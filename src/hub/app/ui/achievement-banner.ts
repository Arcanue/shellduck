/**
 * An achievement, just unlocked: its medal, its name and its game, on a card that drops in at the top
 * of a hub screen and leaves by itself. During a game it is two flat rows in the toast column at the
 * side: it stands still, never covers the middle and takes no key. A click sends it away.
 *
 * One shows at a time; the shell queues the rest, and a waiting one shortens the time of the one
 * before it.
 */

import { useEffect, useRef, type ReactElement } from 'react';

import type { AchievementView, Medal } from '../../contracts/index.js';
import { HUB_ACHIEVEMENTS_ID } from '../../contracts/index.js';
import { Box, Column, Text, h, useGlyphTier, useTheme } from '../../../tui/index.js';
import { beat, blend } from '../../../tui/pixel/index.js';
import { drawMedal, medalColor } from '../scene/medals.js';
import { BANNER_DROP_MS, BannerCard } from './card.js';

/** How long it stays, and how long when another waits behind it. */
export const ACHIEVEMENT_MS = 3_200;
export const ACHIEVEMENT_QUEUED_MS = 1_800;

/** The drop, and the glint that runs over the medal after it. */
const SHOW_MS = 1_100;

/** What the shell keeps per unlock: the notice's own fields. */
export interface Unlock {
  readonly achievement: AchievementView;
  readonly gameTitle: string;
}

export interface AchievementBannerProps extends Unlock {
  /** Over a game: two flat rows as wide as their words, at the right of the toast column that holds them. */
  readonly compact?: boolean;
  /** Another one waits. */
  readonly queued?: boolean;
  /** Its time is up, or it was clicked. */
  readonly onDone: () => void;
}

/** The medal's metal in a word, for terminals without colours or pictures. */
const METAL: Readonly<Record<Medal, string>> = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };

/** The line under the name. */
export function achievementLine(u: Unlock): string {
  return `${METAL[u.achievement.medal]} · ${u.achievement.gameId === HUB_ACHIEVEMENTS_ID ? 'Ducky Games' : u.gameTitle}`;
}

export function AchievementBanner(props: AchievementBannerProps): ReactElement {
  const key = props.achievement.key;
  const done = useRef(props.onDone);
  done.current = props.onDone;
  const shownAt = useRef({ key: '', at: 0 });
  if (shownAt.current.key !== key) shownAt.current = { key, at: Date.now() };
  useEffect(() => {
    const total = props.queued === true ? ACHIEVEMENT_QUEUED_MS : ACHIEVEMENT_MS;
    const id = setTimeout(() => done.current(), Math.max(0, total - (Date.now() - shownAt.current.at)));
    return () => clearTimeout(id);
  }, [key, props.queued]);
  return props.compact === true ? h(CompactBanner, props) : h(FullBanner, props);
}

/** The full banner, at the top of a hub screen. */
function FullBanner(props: AchievementBannerProps): ReactElement {
  const theme = useTheme();
  const tier = useGlyphTier();
  const { achievement: a } = props;
  const color = medalColor(theme, a.medal);
  return h(BannerCard, {
    id: a.key,
    title: a.title,
    line: achievementLine(props),
    edge: blend(theme.accent.primary, color, 0.6),
    art: 15,
    showMs: SHOW_MS,
    draw: (p, t) => drawMedal(p, theme, 8, 8, { medal: a.medal, won: true, r: 4, glint: beat(t, BANNER_DROP_MS + 120, 520) }),
    sign: tier >= 1 ? '●' : '*',
    signColor: color,
    onPress: props.onDone,
  });
}

/** Over a game: flat rows in the toast column. */
function CompactBanner(props: AchievementBannerProps): ReactElement {
  const theme = useTheme();
  const tier = useGlyphTier();
  const color = medalColor(theme, props.achievement.medal);
  return h(
    Box,
    { height: 2, flexShrink: 1, alignSelf: 'flex-end', bg: 'surface.overlay', paddingRight: 1, columnGap: 1, overflow: 'hidden', onClick: (ev) => (ev.stopPropagation(), props.onDone()) },
    h(Box, { width: 1, flexShrink: 0, bg: color }),
    h(Text, { fg: color, bold: true, flexShrink: 0 }, tier >= 1 ? '●' : '*'),
    h(Column, { flexGrow: 1, flexShrink: 1, overflow: 'hidden' }, h(Text, { bold: true, fg: 'text.primary', wrap: 'truncate' }, props.achievement.title), h(Text, { fg: 'text.secondary', wrap: 'truncate' }, achievementLine(props))),
  );
}
