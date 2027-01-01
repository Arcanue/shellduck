/**
 * Sessions: the Claude Code and Codex sessions on this computer, whoever needs you first and chosen
 * on arrival. Enter jumps to its window. Beside the list (under it in a small window) stands what the
 * chosen one asks or does, and on the pond the duck quacks while somebody waits.
 *
 * `x` hides a session until its state changes; `u` shows the hidden ones (named with the keys while there are any). A
 * finished session that stays chosen for a moment counts as seen. One that ends while you look stays
 * on its row, so Enter never lands on the next one by surprise. While the screen is up it holds
 * "sessions on screen" on the registry, and it re-renders only on changes and when an age turns over.
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import { pickGlyph, type ActionId, type Size } from '../../../engine/contracts/index.js';
import { needsYou, resolveColorRef, SESSION_STATE_GLYPHS, type SessionView } from '../../contracts/index.js';
import { Box, Canvas, Column, Spacer, Spinner, Text, h, useGlyphTier, usePictures, useTheme, type DrawPicture } from '../../../tui/index.js';
import { blend, type PixelPainter } from '../../../tui/pixel/index.js';
import { swimmer, useDuck } from '../duck.js';
import { agentLabel, sessionProject, stateToken } from '../format.js';
import { useServices, useVersion } from '../hooks.js';
import { SESSIONS_KEYMAP, SHELL_ACTIONS } from '../keymaps.js';
import { drawDuck, duckHeight, fitting, idlePose, lookKey, type DuckPose } from '../scene/ducks.js';
import { drawRipple } from '../scene/pond.js';
import { endedNotice, isGone, sessionAsk, stateWords, useAgeTicker, useSessionsOnScreen } from '../sessions/live.js';
import { drawPlate } from '../ui/card.js';
import { useAutoFocus, useHubUi } from '../ui/context.js';
import { BigText, CardList, PondBackdrop, Screen, useArrows, usePondPalette, type CardRow } from '../ui/kit.js';
import { Words } from '../ui/words.js';
import { useSequence } from '../ui/motion.js';
import { isRoomy, titleRowsFor } from '../ui/sizes.js';

/** How long a finished session must stay chosen to count as seen. */
export const SEEN_AFTER_MS = 1_500;

/** The one line of the empty screen. */
export const NO_SESSIONS = 'Claude Code and Codex show up here when they run.';

export interface SessionsScreenProps {
  /** Session keys with a jump in flight. */
  readonly jumping: readonly string[];
}

/** Where things go in a window (cells). */
export interface SessionsLayout {
  readonly listWidth: number;
  /** Rows the list may take. */
  readonly listRows: number;
  /** Columns of the card beside the list; undefined: its line goes under the list. */
  readonly side?: number;
  /** The row the list and the card start on. */
  readonly top: number;
}

/** Rows of the card beside the list. */
const ASK_ROWS = 7;
/** Rows of the words on the empty screen. */
const EMPTY_ROWS = 2;

export function sessionsLayout(size: Size): SessionsLayout {
  const roomy = isRoomy(size);
  // Bar, title and its margins, a free row and the hints.
  const top = 1 + titleRowsFor(size) + (roomy ? 2 : 1);
  const body = size.height - 1 - titleRowsFor(size) - (roomy ? 2 : 1) - 2;
  if (size.width < 100) return { listWidth: size.width - 6, listRows: body - 2, top };
  const listWidth = Math.min(62, Math.floor((size.width - 10) * 0.5));
  return { listWidth, listRows: body, side: Math.min(64, size.width - listWidth - 10), top };
}

/** The duck's beat: its quacks and the rings they send out, then a rest. */
const BEAT_MS = 3_600;
const RING_MS = 2_000;
const SECOND_QUACK_MS = 380;

/** What the duck makes of it: it quacks twice, rests and quacks again while somebody needs you. */
export function duckMinds(t: number, needs: boolean): DuckPose {
  if (!needs) return idlePose(t);
  const s = t % BEAT_MS;
  return s < 220 || (s > SECOND_QUACK_MS && s < SECOND_QUACK_MS + 220) ? 'quack' : s > 1_500 && s < 1_640 ? 'blink' : 'idle';
}

/** Pixel rows of the bubble. */
const ALARM_HEIGHT = 13;

/** An exclamation mark in a small bubble, its tail on (`x`, `y`). */
function drawAlarm(p: PixelPainter, x: number, y: number, face: number, ink: number): void {
  p.roundRect(x - 4, y - 13, 9, 11, 2, face);
  p.rect(x - 1, y - 2, 3, 1, face);
  p.set(x, y - 1, face);
  p.rect(x, y - 11, 1, 5, ink);
  p.rect(x, y - 5, 1, 1, ink);
}

export function SessionsScreen(props: SessionsScreenProps): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const reg = services.sessions;
  const theme = useTheme();
  const tier = useGlyphTier();
  const pictures = usePictures();
  const arrows = useArrows();
  const pond = usePondPalette();
  const look = swimmer(useDuck(ui.duck));
  const version = useVersion(useMemo(() => (cb: () => void) => reg.subscribe(() => cb()), [reg]));
  const [showHidden, setShowHidden] = useState(false);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  useSessionsOnScreen(reg);

  // Sessions that were alive on this visit keep their row when they end.
  const met = useRef(new Set<string>());
  const { rows, hidden } = useMemo(() => {
    const all = reg.list({ includeGone: true, includeHidden: true });
    for (const v of all) if (!isGone(v)) met.current.add(v.key);
    const known = all.filter((v) => !isGone(v) || met.current.has(v.key));
    return { rows: known.filter((v) => showHidden || !v.hidden), hidden: known.filter((v) => v.hidden && !isGone(v)).length };
  }, [reg, version, showHidden]);

  // The first row until the player moves; then the chosen session, wherever it goes. One that left
  // hands over to its neighbour.
  const last = useRef(0);
  const key = chosen ?? rows[0]?.key;
  const found = rows.findIndex((v) => v.key === key);
  const at = found >= 0 ? found : Math.max(0, Math.min(last.current, rows.length - 1));
  last.current = at;
  const current: SessionView | undefined = rows[at];
  useEffect(() => {
    // Whoever is first on arrival stays chosen, also when another moves ahead of it.
    if (chosen === undefined && key !== undefined) setChosen(key);
    else if (current !== undefined && current.key !== chosen) setChosen(current.key);
  }, [chosen, key, current?.key]);

  const now = services.now();
  useAgeTicker(rows.filter((v) => v.shown === 'working' || v.shown === 'idle').map((v) => now - v.record.since));

  const seen = current !== undefined && current.shown === 'done' && !current.seen ? current.key : undefined;
  useEffect(() => {
    if (seen === undefined) return undefined;
    const id = setTimeout(() => services.bus.command({ type: 'session.seen', key: seen }), SEEN_AFTER_MS);
    return () => clearTimeout(id);
  }, [seen, services.bus]);

  const select = (i: number): void => {
    ui.cue('nav.move');
    setChosen(rows[i]?.key);
  };
  const jump = (i = at): void => {
    const v = rows[i];
    if (v === undefined) return;
    if (isGone(v)) endedNotice(services, v);
    else ui.jump(v.key);
  };
  const onAction = (a: ActionId): boolean => {
    if (a === SHELL_ACTIONS.sessionJump) jump();
    else if (a === SHELL_ACTIONS.sessionHide && current !== undefined && !isGone(current)) {
      // The row goes, its neighbour is chosen: `x` again hides that one.
      if (!current.hidden && !showHidden) setChosen((rows[at + 1] ?? rows[at - 1])?.key);
      services.bus.command({ type: current.hidden ? 'session.unhide' : 'session.hide', key: current.key });
    } else if (a === SHELL_ACTIONS.sessionHidden) setShowHidden((v) => !v);
    else return false;
    return true;
  };

  const { size } = ui;
  const roomy = isRoomy(size);
  const titleRows = titleRowsFor(size);
  const l = sessionsLayout(size);
  const urgent = current !== undefined && needsYou(current.shown);
  const anyNeeds = rows.some((v) => needsYou(v.shown) && !v.hidden);
  const empty = rows.length === 0;
  const emptyFocus = useAutoFocus('sessions.empty', empty);

  const row = (v: SessionView, r: CardRow): ReactElement => {
    const lit = r.fg === 'text.onAccent';
    const gone = isGone(v);
    const loud = needsYou(v.shown) || v.shown === 'error';
    const dim = gone || v.hidden;
    return h(
      Box,
      { flexGrow: 1, columnGap: 2, overflow: 'hidden' },
      props.jumping.includes(v.key) ? h(Spinner, {}) : h(Text, { fg: lit ? r.fg : stateToken(v.shown), bold: true, flexShrink: 0 }, pickGlyph(SESSION_STATE_GLYPHS[v.shown], tier)),
      h(Text, { fg: dim && !r.selected ? 'text.muted' : r.fg, bold: r.selected || loud, wrap: 'truncate', flexShrink: 1 }, sessionProject(v)),
      h(Spacer, null),
      h(Text, { fg: lit || r.selected ? r.fg : loud ? stateToken(v.shown) : r.muted, bold: loud, wrap: 'clip', flexShrink: 0 }, v.hidden ? 'hidden' : props.jumping.includes(v.key) ? 'jumping' : stateWords(v, now)),
    );
  };

  // The duck has the water beside the list, under the card, or the middle of an empty screen.
  const pawing = pictures && (empty || l.side !== undefined);
  const over: DrawPicture = (p, ctx) => {
    if (!pawing) return;
    // Under the words with its hat on: lower for a tall one, and small where twice the size has no room.
    const top = 2 * (empty ? l.top + EMPTY_ROWS : l.top + ASK_ROWS);
    const lowest = p.height - (roomy ? 8 : 2);
    const duck = fitting(look, lowest - top);
    const scale = roomy && lowest - top >= 2 * duckHeight(duck) ? 2 : 1;
    const x = empty ? Math.round(p.width / 2) : p.width - 5 - Math.round(l.side! / 2);
    // In a small window high enough that its rings stay off the row of key hints.
    const y = Math.min(lowest, Math.max(empty ? Math.round(p.height * (roomy ? 0.8 : 0.78)) : p.height - (roomy ? 12 : 6), top + duckHeight(duck) * scale));
    const still = ctx.reducedMotion;
    if (!still) {
      const s = ctx.t % BEAT_MS;
      drawRipple(p, pond, x, y, s / RING_MS, 20 * scale);
      if (anyNeeds) drawRipple(p, pond, x, y, (s - SECOND_QUACK_MS) / RING_MS, 20 * scale);
    }
    const box = drawDuck(p, theme, { ...duck, x, y: y + (still ? 0 : Math.round(0.6 * Math.sin(ctx.t / 900))), flip: !empty, swim: true, scale, pose: still ? 'idle' : duckMinds(ctx.t, anyNeeds) });
    if (!anyNeeds) return;
    // Over its head; under the card, where a low window leaves no room there, in front of its bill.
    const free = 2 * (l.top + ASK_ROWS) + ALARM_HEIGHT + 1;
    const above = box.y - 1 >= free;
    drawAlarm(p, above ? box.x + Math.round(box.width * 0.3) : box.x - 6, (above ? box.y - 1 : free) + (still ? 0 : Math.round(Math.sin(ctx.t / 260))), theme.session.needsYou, theme.surface.sunken);
  };

  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { dim: empty ? 0.2 : 0.3, horizon: 0.36, pan: -60, over, rev: `${anyNeeds}/${empty}/${lookKey(look)}` }),
      hints: empty
        ? [...(hidden > 0 ? [{ chip: 'u', label: 'Show hidden', action: SHELL_ACTIONS.sessionHidden }] : []), { chip: 'Esc', label: 'Back', action: 'nav.back' }]
        : [
            ...(hidden > 0 ? [{ chip: 'u', label: showHidden ? 'Hide again' : `${hidden} hidden`, action: SHELL_ACTIONS.sessionHidden }] : [{ chip: arrows.updown, label: 'Choose' }]),
            { chip: arrows.enter, label: 'Jump', action: SHELL_ACTIONS.sessionJump },
            { chip: 'x', label: current?.hidden === true ? 'Unhide' : 'Hide', action: SHELL_ACTIONS.sessionHide },
            { chip: 'Esc', label: 'Back', action: 'nav.back' },
          ],
    },
    h(Box, { height: titleRows, flexShrink: 0, marginTop: roomy ? 1 : 0, paddingX: 3 }, h(BigText, { text: 'Sessions', width: size.width - 6, rows: titleRows, color: 'status.info', align: empty ? 'center' : 'left', maxScale: roomy ? 2 : 1 })),
    empty
      ? h(
          Column,
          { flexGrow: 1, marginTop: roomy ? 1 : 0, alignItems: 'center', focusable: true, ...emptyFocus, focusId: 'sessions.empty', focusStyle: {}, keymap: SESSIONS_KEYMAP, onAction },
          h(
            Words,
            { align: 'center', maxWidth: size.width - 4 },
            h(Text, { bold: true, fg: 'text.primary' }, hidden > 0 ? `${hidden} hidden, nobody else here` : 'Nobody is working'),
            h(Text, { fg: 'text.secondary', wrap: 'truncate' }, hidden > 0 ? 'They come back by themselves when something changes.' : NO_SESSIONS),
            // The same empty page when the hooks are not installed: the way to find out.
            hidden > 0 ? null : h(Text, { fg: 'text.secondary', wrap: 'truncate' }, 'Running but not here? Run sudocade setup claude (or codex)'),
          ),
        )
      : h(
          Box,
          { flexGrow: 1, marginTop: 1, paddingX: 3, overflow: 'hidden' },
          h(
            Column,
            { width: l.listWidth, flexShrink: 0 },
            h(CardList<SessionView>, { items: rows, selected: at, getKey: (v: SessionView) => v.key, onSelect: select, onActivate: jump, render: row, width: l.listWidth, rows: l.listRows, focusId: 'sessions.list', autoFocus: true, keymap: SESSIONS_KEYMAP, onAction }),
            l.side === undefined && current !== undefined ? h(Box, { height: 1, marginTop: 1, paddingX: 2, columnGap: 1, flexShrink: 0 }, h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw: (p, c) => p.fill(c.theme.surface.sunken, 0.6) }), h(Text, { fg: 'text.muted', flexShrink: 0 }, agentLabel(current.record.agent)), h(Text, { fg: urgent ? 'session.needsYou' : 'text.primary', wrap: 'truncate', flexShrink: 1 }, sessionAsk(current))) : null,
          ),
          h(Spacer, null),
          l.side !== undefined && current !== undefined ? h(AskCard, { view: current, width: l.side }) : null,
        ),
  );
}

/** What the chosen session asks or does, on a card in its state's colour. */
function AskCard(props: { readonly view: SessionView; readonly width: number }): ReactElement {
  const theme = useTheme();
  const pictures = usePictures();
  const v = props.view;
  const color = resolveColorRef(stateToken(v.shown), theme) ?? theme.border.strong;
  // A new choice slides the card in from the list's side by a few pixels.
  const k = useSequence(v.key, 140) / 140;
  const draw: DrawPicture = (p) => drawPlate(p, theme, Math.round((1 - k) * 4), 0, p.width - 1 - Math.round((1 - k) * 4), p.height - 2, blend(theme.surface.overlay, color, isGone(v) ? 0.2 : 0.75), theme.surface.sunken);
  return h(
    Column,
    { width: props.width, height: ASK_ROWS, flexShrink: 0, paddingX: 3, paddingTop: 2, paddingBottom: 2, overflow: 'hidden', ...(pictures ? {} : { bg: 'surface.raised' as const }) },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${k}/${color}/${isGone(v)}` }),
    h(Text, { fg: 'text.muted', wrap: 'truncate' }, agentLabel(v.record.agent)),
    h(Box, { height: 2, flexShrink: 0, overflow: 'hidden' }, h(Text, { fg: needsYou(v.shown) ? 'session.needsYou' : 'text.primary', bold: true, wrap: 'wrap', flexShrink: 1 }, sessionAsk(v))),
  );
}
