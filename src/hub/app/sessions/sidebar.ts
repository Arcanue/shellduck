/**
 * The sessions sidebar beside a running game (decision O4): every session with its state, and nothing
 * else. F2 cycles strip (3 columns of icons; the play screen's key row names the one under the
 * pointer) → panel (20–32 columns: the project, and its state in words) → hidden. A click on a session
 * jumps there; the host pauses the game first ('session-jump'). A click on the strip's free rows
 * widens it.
 *
 * A jump marks the session seen, which can re-sort the list (done → idle sinks): the shell holds
 * the order the user clicked on for SIDEBAR_HOLD_MS (`heldOrder`) and takes one jump per click burst,
 * so the second press of a double click never lands on the row that slid under the pointer.
 *
 * A session that ended stays listed last, dimmed, for SESSION_TIMING.goneHideMs (DEC-1); a click on
 * it says it has ended (no pause, no jump). While shown, the sidebar holds "sessions on screen" on
 * the registry (DEC-11) and the panel's ages tick coarsely (SIDEBAR_AGE_TICK_MS), never in the strip.
 */

import { useMemo, type ReactElement, type ReactNode } from 'react';

import type { Rect } from '../../../engine/contracts/index.js';
import type { SessionView } from '../../contracts/index.js';
import { needsYou } from '../../contracts/index.js';
import { Box, Column, Spinner, Text, h, useGlyphTier, usePictures, useTheme } from '../../../tui/index.js';
import { sessionProject } from '../format.js';
import { useServices } from '../hooks.js';
import { SessionIcon } from './icon.js';
import { endedNotice, isGone, stateWords, useAgeTicker, useSessionsOnScreen } from './live.js';

export interface SidebarProps {
  readonly rect: Rect;
  readonly mode: 'strip' | 'panel';
  readonly views: readonly SessionView[];
  readonly jumping: readonly string[];
  readonly now: number;
  readonly onJump: (key: string) => void;
  readonly onCycle: () => void;
  /** The pointer came over (`over`) or left a strip icon: the play screen names the session under it. */
  readonly onHover?: (key: string, over: boolean) => void;
}

/** How long the sidebar keeps the order it had when a session was clicked. */
export const SIDEBAR_HOLD_MS = 2_000;

/** The panel's ages tick at most this often while a game runs beside it (coarse: it never competes with the game). */
export const SIDEBAR_AGE_TICK_MS = 15_000;

/** The order the sidebar showed when it was last clicked, and when. */
export interface SidebarHold {
  readonly at: number;
  readonly order: readonly string[];
}

/**
 * `views` in the held order while the hold lasts (sessions that were not listed then go last, in
 * their own order); otherwise `views` as they are.
 */
export function heldOrder(views: readonly SessionView[], hold: SidebarHold | undefined, now: number, holdMs: number = SIDEBAR_HOLD_MS): readonly SessionView[] {
  if (hold === undefined || now - hold.at >= holdMs || now < hold.at) return views;
  const rank = new Map(hold.order.map((key, i) => [key, i]));
  return views
    .map((v, i) => ({ v, r: rank.get(v.key) ?? hold.order.length + i }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.v);
}

/** The sidebar at its playLayout rect (absolute, so the game viewport stays exactly where the host put it). */
export function SessionsSidebar(props: SidebarProps): ReactElement {
  const services = useServices();
  const reg = services.sessions;
  const pictures = usePictures();
  const theme = useTheme();
  // Shown: `claude agents` may poll (while the hub window is focused too).
  useSessionsOnScreen(reg);
  // Sessions that ended stay listed last, dimmed, until the registry drops them (DEC-1).
  const gone = useMemo(() => {
    const listed = new Set(props.views.map((v) => v.key));
    return reg.list({ includeGone: true }).filter((v) => isGone(v) && !listed.has(v.key));
  }, [reg, props.views]);
  const views = gone.length === 0 ? props.views : [...props.views, ...gone];
  const now = Math.max(props.now, services.now());
  // Only the panel shows ages; they tick coarsely, and only while shown.
  useAgeTicker(props.mode === 'panel' ? views.map((v) => now - v.record.since) : [], SIDEBAR_AGE_TICK_MS);
  const inner: InnerProps = { ...props, views, now, jumpTo: (v) => (isGone(v) ? endedNotice(services, v) : props.onJump(v.key)) };
  const r = props.rect;
  return h(
    Box,
    { position: 'absolute', left: r.x, top: r.y, width: r.width, height: r.height, bg: 'surface.sidebar', overflow: 'hidden', ...(props.mode === 'strip' ? { onClick: () => props.onCycle() } : {}) },
    // Without colours, or with the same one, only a line tells the sidebar from the game.
    pictures && theme.surface.sidebar !== theme.surface.base ? null : h(VRule, { height: r.height }),
    props.mode === 'strip' ? h(Strip, inner) : h(Panel, inner),
  );
}

interface InnerProps extends SidebarProps {
  readonly jumpTo: (view: SessionView) => void;
}

/** A one-column vertical rule `height` rows tall. */
function VRule(props: { readonly height: number }): ReactElement {
  const glyph = useGlyphTier() >= 1 ? '│' : '|';
  return h(Column, { position: 'absolute', left: 0, top: 0, width: 1 }, ...Array.from({ length: Math.max(0, props.height) }, (_, i) => h(Text, { key: i, fg: 'border.subtle', wrap: 'clip' }, glyph)));
}

/** The state icon of a session, or a spinner while a jump to it is under way. */
function Icon(props: { readonly view: SessionView; readonly jumping: boolean }): ReactElement {
  const v = props.view;
  return props.jumping ? h(Spinner, {}) : h(SessionIcon, { state: v.shown, unseen: v.shown === 'done' && !v.seen, dim: isGone(v) });
}

function Strip(props: InnerProps): ReactElement {
  const room = Math.max(0, props.rect.height - 2);
  const more = props.views.length > room;
  const shown = props.views.slice(0, more ? room - 1 : room);
  const rows: ReactNode[] = shown.map((v) =>
    h(
      Box,
      {
        key: v.key,
        height: 1,
        justifyContent: 'center',
        onClick: (ev) => {
          ev.stopPropagation();
          props.jumpTo(v);
        },
        hoverStyle: { bg: 'focus.hoverBg' },
        onPointerEnter: () => props.onHover?.(v.key, true),
        onPointerLeave: () => props.onHover?.(v.key, false),
      },
      h(Icon, { view: v, jumping: props.jumping.includes(v.key) }),
    ),
  );
  if (more && room > 0) rows.push(h(Box, { key: 'more', height: 1, justifyContent: 'center' }, h(Text, { fg: 'text.muted' }, `+${props.views.length - shown.length}`)));
  return h(Column, { flexGrow: 1, paddingTop: 1 }, ...rows);
}

/** Rows from one session to the next in the panel: its two lines and a free row, tighter when they do not all fit. */
export function panelPitch(height: number, count: number): 1 | 2 | 3 {
  const room = height - 2;
  return count * 3 - 1 <= room ? 3 : count * 2 <= room ? 2 : 1;
}

function Panel(props: InnerProps): ReactElement {
  const { views, rect } = props;
  if (views.length === 0) return h(Box, { flexGrow: 1, paddingTop: 1, paddingX: 2 }, h(Text, { fg: 'text.muted', wrap: 'truncate' }, 'No sessions'));
  const pitch = panelPitch(rect.height, views.length);
  const room = Math.max(1, Math.floor((rect.height - 2) / pitch));
  const more = views.length > room;
  const shown = views.slice(0, more ? room - 1 : room);
  return h(
    Column,
    { flexGrow: 1, paddingTop: 1, overflow: 'hidden' },
    ...shown.map((v) => {
      const jumping = props.jumping.includes(v.key);
      const loud = needsYou(v.shown);
      const gone = isGone(v);
      return h(
        Column,
        { key: v.key, height: Math.min(2, pitch), flexShrink: 0, paddingLeft: 2, paddingRight: 1, ...(pitch === 3 ? { marginBottom: 1 } : {}), overflow: 'hidden', onClick: () => props.jumpTo(v), hoverStyle: { bg: 'focus.hoverBg' } },
        h(
          Box,
          { height: 1, flexShrink: 0 },
          // The icon and the space after it never shrink, however long the project name.
          h(Box, { width: 2, flexShrink: 0 }, h(Icon, { view: v, jumping })),
          h(Text, { fg: gone ? 'text.muted' : loud ? 'session.needsYou' : 'text.primary', bold: loud, dim: gone, wrap: 'truncate', flexGrow: 1, flexShrink: 1 }, sessionProject(v)),
        ),
        pitch === 1 ? null : h(Box, { height: 1, flexShrink: 0, paddingLeft: 2 }, h(Text, { fg: loud ? 'session.needsYou' : 'text.muted', dim: gone, wrap: 'truncate' }, jumping ? 'jumping' : stateWords(v, props.now))),
      );
    }),
    more ? h(Box, { height: 1, flexShrink: 0, paddingLeft: 4 }, h(Text, { fg: 'text.muted', wrap: 'clip' }, `+${views.length - shown.length} more`)) : null,
  );
}
