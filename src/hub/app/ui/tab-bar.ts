/**
 * The row at the top of every hub screen: the places of the hub as tabs, the one you are in lit, and
 * at the right only what is going on (a session that needs you, agents at work, a game that waits).
 *
 * The shell draws it once over all screens, so the light glides from tab to tab. ←→ on it switches at
 * once and stays on the tabs, ↓ or Enter goes into the page; Tab, the digits and a click switch from
 * anywhere. On a page inside a tab the light has a `‹`: a click there goes one step back, like Esc.
 */

import { Fragment, type ReactElement } from 'react';

import type { ActionId } from '../../../engine/contracts/index.js';
import { atTabRoot, HUB_TABS, projectName, tabOf, type ColorRef, type HubTab, type Route } from '../../contracts/index.js';
import { Box, readableOn, Text, TEXT_CONTRAST, h, useColorDepth, useFrame, useGlyphTier, useIsFocused, usePictures, useReducedMotion, useTheme } from '../../../tui/index.js';
import { blend } from '../../../tui/pixel/index.js';
import { useServices, useSessions } from '../hooks.js';
import { TABS_FOCUS, useHubUi } from './context.js';
import { useGlide } from './motion.js';

export interface TabPlace {
  readonly tab: HubTab;
  readonly label: string;
  /** Its cells, the air at both sides included. */
  readonly x: number;
  readonly width: number;
}

/** Where each tab is in a window this wide. In a narrow one neighbours share the cell between them. */
export function tabPlaces(width: number): readonly TabPlace[] {
  const pad = width >= 110 ? 2 : 1;
  const tight = width < 80;
  let x = tight ? 0 : 1;
  return HUB_TABS.map((tab) => {
    const label = tight ? tab.short : tab.label;
    const place = { tab, label, x, width: label.length + 2 * pad };
    x += place.width - (tight ? 1 : 0);
    return place;
  });
}

/** One thing that is going on. */
interface News {
  readonly id: string;
  readonly mark?: string;
  readonly markColor?: ColorRef;
  /** What it says, from the full sentence to the shortest form. */
  readonly says: readonly string[];
  readonly color: ColorRef;
  readonly bold?: boolean;
  readonly onPress: () => void;
}

const NEWS_GAP = 3;
const cells = (n: { readonly mark?: string }, text: string): number => (n.mark === undefined ? 0 : n.mark.length + (text === '' ? 0 : 1)) + text.length;

/**
 * What fits `room` cells. Everything that is going on is there, in its shortest form if need be; then
 * each in turn, the most important first, says as much as there is room left for.
 */
export function fitNews<T extends { readonly mark?: string; readonly says: readonly string[] }>(news: readonly T[], room: number): readonly { readonly news: T; readonly text: string }[] {
  const forms = (n: T): readonly string[] => (n.mark === undefined ? n.says : [...n.says, '']);
  const shown = news.map((n) => ({ news: n, text: forms(n).at(-1) ?? '' }));
  const taken = (): number => shown.reduce((sum, s) => sum + cells(s.news, s.text), 0) + NEWS_GAP * Math.max(0, shown.length - 1);
  while (shown.length > 0 && taken() > room) shown.pop();
  for (const s of shown) {
    const others = taken() - cells(s.news, s.text);
    s.text = forms(s.news).find((t) => cells(s.news, t) + others <= room) ?? s.text;
  }
  return shown;
}

export function TabBar(props: { readonly route: Route }): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const sessions = useSessions(services);
  const theme = useTheme();
  const tier = useGlyphTier();
  const pictures = usePictures();
  const reduced = useReducedMotion();
  // In 256 colours the sky is brighter than the theme's, and its words need a ground.
  const ground = useColorDepth() === '256';
  const { width } = ui.size;
  const places = tabPlaces(width);
  const current = tabOf(props.route);
  const at = places.find((p) => p.tab === current)!;
  const inside = !atTabRoot(props.route);
  const focused = useIsFocused(TABS_FOCUS);
  const x = useGlide(at.x, 180);
  const w = useGlide(at.width, 180);
  const lift = useGlide(focused ? 1 : 0, 160);
  const g = tier >= 1 ? { left: '‹', right: '›', needs: '▲', work: '●', play: '▶' } : { left: '<', right: '>', needs: '!', work: '*', play: '>' };

  const needs = sessions.counts.needsYou;
  const pulse = useFrame(600, needs > 0 && ui.live) % 2 === 0 || reduced;
  const news: News[] = [];
  if (needs > 0) news.push({ id: 'needs', mark: g.needs, says: needs === 1 && sessions.urgent !== undefined ? [`${projectName(sessions.urgent.record.cwd)} needs you`, 'needs you', '1'] : [`${needs} sessions need you`, `${needs} need you`, String(needs)], color: 'session.needsYou', bold: pulse, onPress: () => ui.jumpUrgent() });
  if (ui.paused !== undefined) news.push({ id: 'paused', mark: g.play, says: [`${ui.paused.title}${ui.paused.over ? ' ended' : ' paused'}`, ui.paused.title], color: 'accent.primary', onPress: () => ui.resume() });
  if (needs === 0 && sessions.counts.working > 0) news.push({ id: 'working', mark: g.work, markColor: 'session.working', says: [`${sessions.counts.working} working`, String(sessions.counts.working)], color: 'text.secondary', onPress: () => ui.tab('sessions') });
  if (ui.muted === true) news.push({ id: 'muted', says: ['muted', tier >= 1 ? '♪×' : 'mut'], color: 'text.muted', onPress: () => ui.toggleMute() });
  const end = places[places.length - 1]!;
  const shown = fitNews(news, width - (end.x + end.width) - 3);

  const onAction = (action: ActionId): boolean => {
    if (action === 'nav.left' || action === 'nav.right') ui.stepTab(action === 'nav.left' ? -1 : 1);
    else if (action === 'nav.down' || action === 'nav.confirm') return ui.enterPage();
    else return action === 'nav.up';
    return true;
  };

  // The light always says where you are; brighter, and with arrows at its sides, they move it.
  const pill = blend(theme.accent.primary, theme.text.primary, 0.35 * lift);
  const ink = readableOn(theme.text.onAccent, pill, theme.surface.sunken, TEXT_CONTRAST) ?? theme.text.onAccent;
  const covered = (p: TabPlace): boolean => p.x + p.width / 2 >= x && p.x + p.width / 2 <= x + w;
  const strip = h(
    Box,
    { position: 'absolute', left: 0, right: 0, top: 0, height: 1, overflow: 'hidden', focusable: true, focusId: TABS_FOCUS, focusStyle: {}, onAction, ...(ground ? { bg: 'surface.sunken' as const } : {}) },
    pictures ? h(Box, { position: 'absolute', left: Math.round(x), top: 0, width: Math.round(w), height: 1, bg: pill }) : null,
    // The current one last: in a narrow window it has the cell it shares with a neighbour.
    ...[...places.filter((p) => p !== at), at].map((p) => {
      const here = p.tab === current;
      const lit = pictures ? covered(p) : here;
      const fg: ColorRef = !lit ? 'text.secondary' : pictures ? ink : 'text.primary';
      // The air beside the word says what the arrows or a click do there; without colours it is the light.
      const left = !here ? ' ' : focused || inside ? g.left : pictures ? ' ' : '[';
      const right = !here ? ' ' : focused ? g.right : pictures || inside ? ' ' : ']';
      const pad = (p.width - p.label.length) / 2;
      return h(
        Box,
        { key: p.tab.id, position: 'absolute', left: p.x, top: 0, width: p.width, height: 1, ...(here ? { pageButton: 'back' as const } : {}), onClick: () => (!here ? ui.tab(p.tab.id) : inside ? ui.back() : void ui.enterPage()), hoverStyle: { underline: true } },
        h(Text, { fg, bold: lit, wrap: 'clip' }, `${left.padStart(pad)}${p.label}${right.padEnd(pad)}`),
      );
    }),
  );
  // Beside the tabs, not in them: a click on the news does not take the light there.
  return h(
    Fragment,
    null,
    strip,
    h(
      Box,
      { position: 'absolute', right: 2, top: 0, height: 1, columnGap: NEWS_GAP },
      ...shown.map(({ news: n, text }) =>
        h(Text, { key: n.id, fg: n.color, bold: n.bold === true, wrap: 'clip', flexShrink: 0, onClick: n.onPress, hoverStyle: { underline: true } }, n.mark === undefined ? '' : h(Text, { fg: n.markColor ?? n.color }, n.mark), n.mark !== undefined && text !== '' ? ` ${text}` : text),
      ),
    ),
  );
}
