/**
 * The hub's pause menu: an engine `PauseOverlay` the host hands to `startGameSession` (hub.md §8).
 * The game session draws it over the dimmed game, inside the game viewport, and feeds it every key
 * and mouse event while the menu is open.
 *
 * A small card in the hub's look with a handful of rows: Resume, Restart, Sessions, Options and Exit
 * game. What there is more of is one step in, on a page of the same card: Sessions lists who is
 * working (Enter jumps there), Options has the sound, the keys, the settings and the last game. Esc
 * goes back a page (`back`), and from the first one the session closes the menu. In a match with a
 * friend there is nothing to restart, and giving up asks once.
 *
 * Every row sends its HubCommand on the bus; Resume and Restart also answer the engine's
 * PauseCommand, so the host must treat those commands as idempotent with the engine's own handling.
 *
 * Keys: ↑/↓ or k/j move, Enter, Space or → picks, ← goes back. A letter works on every page: R, Q, and
 * J (who needs you most), 2 (Sessions), Tab (the last game), `,` (Settings), ? or F1 (keys), M (the sound,
 * as `m` in the hub). The digits show the hub's tabs with the game paused behind them, and Ctrl+K asks
 * the host for the command palette (`onHubAction`). Mouse: hover selects, a click picks, the wheel moves.
 */

import type { ActionId, Color, InputEvent, Rect, Style, Surface, ThemeTokens, TieredGlyph } from '../../engine/contracts/index.js';
import { Attr, COMMAND_MODS, LOCK_MODS, Mod, keyText, pickGlyph, rect } from '../../engine/contracts/index.js';
import type { PauseCommand, PauseOverlay, PauseOverlayCtx } from '../../engine/game/index.js';
import { truncateText } from '../../engine/render/index.js';
import { dimCells, picturesWork, readableOn, TEXT_CONTRAST } from '../../tui/index.js';
import { clamp01, easeOut, PixelPainter } from '../../tui/pixel/index.js';
import type { HubBus, HubCommand, SessionState } from '../contracts/index.js';
import { HUB_ACTIONS, HUB_TABS, needsYou, SESSION_STATE_GLYPHS } from '../contracts/index.js';
import { drawPill, drawPlate, POP_MS, popInset } from './ui/card.js';

/** A session as the menu lists it. */
export interface PauseMenuSession {
  readonly key: string;
  readonly project: string;
  readonly state: SessionState;
}

/** Live facts the menu shows; read on every draw. */
export interface PauseMenuStatus {
  /** Who is there, whoever needs you most first. */
  readonly sessions?: readonly PauseMenuSession[];
  /** The last game other than this one (for "Play …"); undefined leaves the row out. */
  readonly lastGame?: string;
  /** Time played this run, ms. */
  readonly playedMs?: number;
  /** The player turned the sound off (`M`). */
  readonly muted?: boolean;
  /** A match with a friend, and how long it still waits for this player, ms. */
  readonly match?: { readonly leftMs?: number };
}

export interface HubPauseOverlayOptions {
  readonly status?: () => PauseMenuStatus;
  /**
   * Hub-global actions pressed while the menu has the keys: Ctrl+K gives `hub.palette` (the host fires
   * it on the hub UI, which opens the command palette), `M` and the Sound row `hub.mute`.
   */
  readonly onHubAction?: (action: ActionId) => void;
}

/** The pages of the menu. */
export type PausePage = 'menu' | 'sessions' | 'options' | 'give-up';

/** One row: what it says and what Enter does there. */
export interface PauseRow {
  readonly id: string;
  readonly label: string;
  /** At the right: the key that does the same from any page. */
  readonly key?: string;
  /** At the right, before the key: how it stands. */
  readonly note?: string;
  /** The note in a narrow card. */
  readonly short?: string;
  /** Before the label (or before the note, on a row that opens a page). */
  readonly sign?: TieredGlyph;
  readonly tone?: 'loud' | 'exit';
  readonly command?: HubCommand;
  /** Also the engine's answer. */
  readonly engine?: PauseCommand;
  /** Fired on the hub; the menu stays as it is. */
  readonly action?: ActionId;
  /** Opens a page of the menu. */
  readonly opens?: PausePage;
}

/** The overlay plus where it is, for tests. */
export interface HubPauseOverlay extends PauseOverlay {
  readonly page: PausePage;
  /** Index into `rows`. */
  readonly selected: number;
  readonly rows: readonly PauseRow[];
  back(): boolean;
}

const RESUME: PauseRow = { id: 'resume', label: 'Resume', key: 'Esc', command: { type: 'game.resume' }, engine: 'resume' };
const RESTART: PauseRow = { id: 'restart', label: 'Restart', key: 'R', command: { type: 'game.restart' }, engine: 'restart' };
/** Keeps the place: the game is on Continue afterwards. */
const EXIT: PauseRow = { id: 'exit', label: 'Exit game', key: 'Q', tone: 'exit', command: { type: 'game.quit', save: true } };
// No key shown: a "2" at the end of "Sessions" reads as two of them. The digit works all the same.
const ALL_SESSIONS: PauseRow = { id: 'all-sessions', label: 'All sessions', command: { type: 'hub.show', section: 'sessions' } };
const KEYS: PauseRow = { id: 'help', label: 'Keys', key: '?', command: { type: 'hub.help' } };
const SETTINGS: PauseRow = { id: 'settings', label: 'Settings', key: ',', command: { type: 'hub.show', section: 'settings' } };

/** Rows of the card: a longer list of sessions ends in All sessions. */
export const PAUSE_ROWS = 5;

const stateWord = (state: SessionState): string => (needsYou(state) ? 'needs you' : state === 'error' ? 'stopped' : state === 'done' ? 'done' : state === 'working' ? 'working' : 'idle');
const loud = (state: SessionState): boolean => needsYou(state) || state === 'error';

/** What a page lists now. Rows that would do nothing are not there. */
export function pauseRows(page: PausePage, st: PauseMenuStatus): readonly PauseRow[] {
  const sessions = st.sessions ?? [];
  switch (page) {
    case 'menu': {
      const calls = sessions.filter((s) => needsYou(s.state));
      const first = calls[0];
      const note: Pick<PauseRow, 'note' | 'short' | 'tone' | 'sign'> =
        first !== undefined
          ? { note: calls.length === 1 ? `${first.project} needs you` : `${calls.length} need you`, short: 'needs you', tone: 'loud', sign: SESSION_STATE_GLYPHS[first.state] }
          : sessions.some((s) => s.state === 'working')
            ? { note: `${sessions.filter((s) => s.state === 'working').length} working` }
            : {};
      return [
        RESUME,
        ...(st.match === undefined ? [RESTART] : []),
        // With nobody there it leads to the tab itself, which says so.
        sessions.length > 0 ? { id: 'sessions', label: 'Sessions', ...note, opens: 'sessions' } : { ...ALL_SESSIONS, label: 'Sessions' },
        { id: 'options', label: 'Options', opens: 'options' },
        st.match === undefined ? EXIT : { id: 'give-up', label: 'Give up', key: 'Q', tone: 'exit', opens: 'give-up' },
      ];
    }
    case 'sessions': {
      const shown = sessions.slice(0, PAUSE_ROWS - 1);
      const urgent = shown.findIndex((s) => needsYou(s.state));
      return [
        ...shown.map((s, i): PauseRow => ({ id: `session:${s.key}`, label: s.project, note: stateWord(s.state), sign: SESSION_STATE_GLYPHS[s.state], ...(loud(s.state) ? { tone: 'loud' as const } : {}), ...(i === urgent ? { key: 'J' } : {}), command: { type: 'session.jump', key: s.key } })),
        { ...ALL_SESSIONS, ...(sessions.length > shown.length ? { note: String(sessions.length) } : {}) },
      ];
    }
    case 'options':
      return [
        ...(st.muted !== undefined ? [{ id: 'sound', label: 'Sound', note: st.muted ? 'off' : 'on', key: 'M', action: 'hub.mute' } satisfies PauseRow] : []),
        KEYS,
        SETTINGS,
        ...(st.lastGame !== undefined && st.match === undefined ? [{ id: 'switch', label: `Play ${st.lastGame}`, key: 'Tab', command: { type: 'game.switch-last' } } satisfies PauseRow] : []),
      ];
    case 'give-up':
      return [{ ...RESUME, label: 'Keep playing' }, { id: 'give-up', label: 'Give up', key: 'Q', tone: 'exit', command: { type: 'game.quit', save: false } }];
  }
}

/** m:ss for the title. */
function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const DOT = { g0: '-', g1: '·' };
const INTO = { g0: '>', g1: '›' };
const OUT_OF = { g0: '<', g1: '‹' };

/** How long the lit row takes to the next one. */
const GLIDE_MS = 130;
/** The card's width where there is room for it: the same on every page. */
const CARD_WIDTH = 46;

/** Where the menu goes in a view of `w × h` cells with `rows` rows, or undefined when only a line fits. */
export function pauseLayout(w: number, h: number, rows: number): { readonly box: Rect; readonly pitch: 1 | 2; readonly top: number } | undefined {
  const width = Math.min(w, CARD_WIDTH);
  // Padding, the title and a free row; then the rows; then padding. A game's controls help goes below
  // the card, so the airy one leaves it room.
  const roomy = 2 * rows + 5;
  const pitch = roomy <= h - 6 ? 2 : 1;
  const height = pitch === 2 ? roomy : rows + 4;
  if (width < 24 || height > h) return undefined;
  const box = rect(Math.floor((w - width) / 2), Math.floor((h - height) / 2), width, height);
  return { box, pitch, top: box.y + (pitch === 2 ? 4 : 3) };
}

/** Builds the hub pause menu over `bus`. */
export function createHubPauseOverlay(bus: Pick<HubBus, 'command'>, options: HubPauseOverlayOptions = {}): HubPauseOverlay {
  const painter = new PixelPainter();
  let page: PausePage = 'menu';
  let selected = 0;
  /** The id of the lit row: sessions change places while the menu is up, and the light stays on its own. */
  let lit: string | undefined;
  /** The row of the first page that led to this one. */
  let cameFrom = 0;
  /** The view row of each row on screen by its id, and the title's (a click there goes back). */
  let itemRows = new Map<string, number>();
  let titleRow = -1;
  let box: Rect | undefined;
  /** When the menu came up (the first draw after `onOpen`), and the lit row's glide, in list rows. */
  let openedAt: number | undefined;
  let glide = { from: 0, to: 0, at: Number.NEGATIVE_INFINITY };
  let moving = false;
  const status = (): PauseMenuStatus => options.status?.() ?? {};
  const rowsNow = (): readonly PauseRow[] => pauseRows(page, status());

  const light = (at: number): void => {
    selected = at;
    lit = rowsNow()[at]?.id;
  };
  /** The rows now, `selected` where the lit one is by now. A session may have left: the row in its place then. */
  const current = (): readonly PauseRow[] => {
    const rows = rowsNow();
    const at = rows.findIndex((r) => r.id === lit);
    selected = at >= 0 ? at : Math.min(selected, rows.length - 1);
    return rows;
  };
  /** The lit row as the player saw it, or undefined when it has left since. */
  const litNow = (): PauseRow | undefined => {
    lit ??= rowsNow()[selected]?.id;
    return rowsNow().find((r) => r.id === lit);
  };

  const move = (delta: number): void => {
    const n = current().length;
    light((selected + delta + n) % n);
  };
  const open = (to: PausePage): void => {
    if (page === 'menu') cameFrom = selected;
    page = to;
    light(0);
  };
  const back = (): boolean => {
    if (page === 'menu') return false;
    page = 'menu';
    light(cameFrom);
    return true;
  };
  const run = (row: PauseRow | undefined): PauseCommand | undefined => {
    if (row === undefined) return undefined;
    if (row.opens !== undefined) open(row.opens);
    if (row.action !== undefined) options.onHubAction?.(row.action);
    if (row.command !== undefined) bus.command(row.command);
    return row.engine;
  };
  /** The row `id` of a page, wherever the menu is. */
  const runFrom = (on: PausePage, id: string): PauseCommand | undefined => run(pauseRows(on, status()).find((r) => r.id === id));

  const drawLine = (view: Surface, ctx: PauseOverlayCtx): void => {
    const { width: w, height: h } = view;
    const row = Math.floor(h / 2);
    const style: Style = { fg: ctx.theme.text.primary, bg: ctx.theme.surface.overlay, attrs: Attr.Bold };
    view.fill(rect(0, row, w, 1), style);
    const dot = pickGlyph(DOT, view.caps.glyphTier);
    const line = w >= 34 ? `Paused ${dot} Esc resume ${dot} ${status().match !== undefined ? 'Q give up' : 'Q exit'}` : w >= 16 ? `Paused ${dot} Esc` : 'Paused';
    view.text(Math.max(0, Math.floor((w - view.measure.width(line)) / 2)), row, line, style, w);
    box = rect(0, row, w, 1);
  };

  const draw = (view: Surface, ctx: PauseOverlayCtx): void => {
    const t = ctx.theme;
    const w = view.width;
    const h = view.height;
    itemRows = new Map();
    box = undefined;
    moving = false;
    if (w <= 0 || h <= 0) return;
    const st = status();
    const rows = current();
    const at = selected;
    lit = rows[at]?.id;
    const tier = view.caps.glyphTier;
    const width = (text: string): number => view.measure.width(text);
    const pictures = picturesWork(tier, t);
    dimCells(view, 0, 0, w, h, pictures ? t.surface.scrim : undefined);

    const dot = pickGlyph(DOT, tier);
    const inPage = page === 'menu' ? undefined : page === 'sessions' ? 'Sessions' : page === 'options' ? 'Options' : 'Give up this match?';
    const title = inPage === undefined ? `PAUSED ${dot} ${ctx.meta.title}` : `${pickGlyph(OUT_OF, tier)} ${inPage}`;
    const clock = st.match !== undefined ? st.match.leftMs : st.playedMs;
    const aside = [...(st.muted === true ? ['muted'] : []), ...(clock !== undefined ? [clockText(clock)] : [])].join(` ${dot} `);
    // Every page has the size of the first one, so the card stands still when they change.
    const l = pauseLayout(w, h, Math.max(rows.length, pauseRows('menu', st).length));
    if (l === undefined) {
      drawLine(view, ctx);
      return;
    }
    box = l.box;
    const { x, y, width: boxW, height: boxH } = l.box;
    if (glide.to !== at) glide = { from: ctx.reducedMotion || openedAt === undefined ? at : litRow(ctx.timeMs), to: at, at: ctx.timeMs };
    openedAt ??= ctx.timeMs;
    const light = ctx.reducedMotion ? at : litRow(ctx.timeMs);
    const pop = ctx.reducedMotion ? 1 : clamp01((ctx.timeMs - openedAt) / POP_MS);
    moving = light !== at || pop < 1;

    const face = pictures ? t.surface.raised : t.surface.overlay;
    const pillX = x + 2;
    const pillW = boxW - 4;
    if (pictures) {
      // Letters of the game go first (a picture leaves cells alone whose colours it does not change);
      // the rim, which the card does not cover while it pops in, keeps their ground.
      for (let cy = y + 1; cy < y + boxH - 1; cy++) {
        for (let cx = x + 1; cx < x + boxW - 1; cx++) {
          if (cx >= x + 4 && cx < x + boxW - 4 && cy >= y + 2 && cy < y + boxH - 2) continue;
          const c = view.cellAt(cx, cy);
          if (c !== undefined && !/[ ▀-▟]/.test(c.glyph)) view.fill(rect(cx, cy, 1, 1), { bg: c.bg });
        }
      }
      view.fill(rect(x + 4, y + 2, boxW - 8, boxH - 4), { bg: face });
      // The card, with a column and a row for its shadow.
      painter.load(view, x, y, boxW + 1, boxH + 1);
      const inset = popInset(pop);
      drawPlate(painter, t, inset, inset, boxW - 2 * inset, 2 * boxH - 2 * inset, t.accent.primary, face);
      const k = l.pitch * 2;
      drawPill(painter, t, 2, 2 * (l.top - y) + Math.round(light * k) - (l.pitch === 2 ? 1 : 0), pillW, k, t.accent.primary);
      painter.flush(view, x, y, { x0: 0, y0: 0, x1: w, y1: h });
    } else {
      view.box(l.box, { border: 'rounded', style: { fg: t.border.strong, bg: face }, fill: { fg: t.text.primary, bg: face } });
      view.fill(rect(pillX, l.top + at * l.pitch, pillW, 1), { fg: t.focus.selectionFg, bg: t.focus.selectionBg });
    }

    // Words keep what the picture put under them.
    const write = (tx: number, row: number, text: string, fg: number, bold: boolean, room: number): void => {
      const bg = pictures ? view.pixelAt(tx, 2 * row) : (view.cellAt(tx, row)?.bg ?? face);
      view.text(tx, row, truncateText(view.measure, text, room, pickGlyph({ g0: '~', g1: '…' }, tier)), { fg, bg, attrs: bold ? Attr.Bold : 0 }, room);
    };
    titleRow = l.top - 2;
    write(x + 5, titleRow, title, t.accent.primary, true, boxW - 9 - (aside === '' ? 0 : width(aside) + 2));
    if (aside !== '') write(x + boxW - 4 - width(aside), titleRow, aside, t.text.muted, false, width(aside));
    rows.forEach((item, i) => {
      const row = l.top + i * l.pitch;
      itemRows.set(item.id, row);
      const on = pictures ? Math.abs(light - i) < 0.5 : i === at;
      const own = on ? (pictures ? t.text.onAccent : t.focus.selectionFg) : undefined;
      const toned = item.tone === undefined ? undefined : toneColor(item.tone, t, face);
      const sign = item.sign === undefined ? '' : `${pickGlyph(item.sign, tier)} `;
      if (i === at && !pictures) write(pillX + 1, row, pickGlyph(INTO, tier), own!, true, 1);
      // From the right: the key (or the way in), then the note, then what is left is the label's.
      const end = pillX + pillW - 2;
      const tail = item.key ?? (item.opens !== undefined || item.command?.type === 'hub.show' ? pickGlyph(INTO, tier) : '');
      write(end - width(tail), row, tail, own ?? t.text.muted, on, width(tail));
      // On a row into a page the note carries the news; on the others the label does.
      const news = item.opens !== undefined;
      const free = end - pillX - 3 - width(item.label) - 7;
      const full = `${news ? sign : ''}${item.note ?? ''}`;
      const note = item.short !== undefined && width(full) > free ? `${sign}${item.short}` : full;
      // A long name of a session gives way to what it wants; a long note gives way to the row's own name.
      const noteRoom = news ? Math.min(width(note), free) : width(note);
      const noted = note !== '' && noteRoom >= Math.min(4, width(note));
      const noteX = end - 5 - noteRoom;
      if (noted) write(noteX, row, note, own ?? (news && toned !== undefined ? toned : t.text.muted), on || (news && toned !== undefined), noteRoom);
      const label = `${news ? '' : sign}${item.label}`;
      write(pillX + 3, row, label, own ?? (news ? undefined : toned) ?? t.text.primary, on || (!news && toned !== undefined), (noted ? noteX - 2 : end - width(tail) - 1) - pillX - 3);
    });
  };

  /** Where the lit row is at `now`, in list rows. */
  function litRow(now: number): number {
    const k = clamp01((now - glide.at) / GLIDE_MS);
    return k >= 1 ? glide.to : glide.from + (glide.to - glide.from) * easeOut(k);
  }

  const input = (event: InputEvent): PauseCommand | undefined => {
    if (event.type === 'mouse') {
      if (event.action === 'wheel') {
        move(event.wheel === 'up' || event.wheel === 'left' ? -1 : 1);
        return undefined;
      }
      if (box === undefined || event.x <= box.x || event.x >= box.x + box.width - 1) return undefined;
      const hit = [...itemRows].find(([, row]) => row === event.y)?.[0];
      const click = event.action === 'click' && event.button === 'left';
      if (hit === undefined) {
        if (click && event.y === titleRow) back();
        return undefined;
      }
      if (event.action === 'move' || event.action === 'down' || click) {
        lit = hit;
        current();
      }
      return click ? run(litNow()) : undefined;
    }
    if (event.type !== 'key' || event.action === 'release') return undefined;
    const mods = event.mods & ~LOCK_MODS;
    // Ctrl+K: the command palette, as everywhere in the hub (the menu stays open behind it).
    if (mods === Mod.Ctrl && event.key === 'k' && event.action === 'press') {
      options.onHubAction?.(HUB_ACTIONS.palette);
      return undefined;
    }
    if ((mods & COMMAND_MODS) !== 0) return undefined;
    const shift = (mods & Mod.Shift) !== 0;
    switch (event.key) {
      case 'up':
      case 'k':
        move(-1);
        return undefined;
      case 'down':
        move(1);
        return undefined;
      case 'j':
        if (shift) {
          if (event.action !== 'repeat' && (status().sessions ?? []).some((x) => loud(x.state) || x.state === 'done')) bus.command({ type: 'session.jump-urgent' });
          return undefined;
        }
        move(1);
        return undefined;
    }
    if (event.action === 'repeat') return undefined;
    // `?` is text (Shift+/ on most layouts): match what the key types, as the engine's text chords do.
    if (keyText(event) === '?') return runFrom('options', 'help');
    if (/^[1-9]$/.test(event.key)) {
      // The digits of the tabs: show that one, the game paused behind it.
      const tab = shift ? undefined : HUB_TABS[Number(event.key) - 1];
      if (tab !== undefined) bus.command({ type: 'hub.show', section: tab.route.section, ...(tab.route.path.length > 0 ? { path: tab.route.path } : {}) });
      return undefined;
    }
    switch (event.key) {
      case 'right':
      case 'l':
        return litNow()?.opens === undefined ? undefined : run(litNow());
      case 'left':
      case 'h':
      case 'backspace':
        back();
        return undefined;
      case 'enter':
      case 'kpenter':
      case 'space':
        return run(litNow());
      case 'tab':
        return runFrom('options', 'switch');
      case 'r':
        return runFrom('menu', 'restart');
      case 's':
        // Save and leave, as Q does.
        return runFrom('menu', 'exit');
      case 'q':
        // Giving up a match asks first: the second Q is the answer.
        if (status().match === undefined) return runFrom('menu', 'exit');
        return runFrom(page === 'give-up' ? 'give-up' : 'menu', 'give-up');
      case ',':
        return runFrom('options', 'settings');
      case 'm':
        // The hub's `m`, handed over like Ctrl+K (it does nothing in a hub without sound).
        options.onHubAction?.('hub.mute');
        return undefined;
      case 'f1':
        return runFrom('options', 'help');
      default:
        return undefined;
    }
  };

  return {
    get page() {
      return page;
    },
    get selected() {
      current();
      return selected;
    },
    get rows() {
      return rowsNow();
    },
    back,
    boxRect: () => box,
    animating: () => moving,
    onOpen() {
      page = 'menu';
      light(0);
      cameFrom = 0;
      openedAt = undefined;
      glide = { from: 0, to: 0, at: Number.NEGATIVE_INFINITY };
    },
    draw,
    input,
  };
}

/** The colour of a row that wants to be seen, readable on the card. */
function toneColor(tone: NonNullable<PauseRow['tone']>, t: ThemeTokens, on: Color): Color {
  const c = tone === 'loud' ? t.session.needsYou : t.status.danger;
  return readableOn(c, on, t.text.primary, TEXT_CONTRAST) ?? t.text.primary;
}
