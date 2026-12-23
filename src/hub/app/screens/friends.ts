/**
 * Friends: play with somebody on the same Wi-Fi, one question per page. The first page hosts, joins
 * or adds, with the friends swimming beside it; the others add a friend with a code, join a table,
 * and look after one friend. While this hub sits at a table, the first page is the table (table.ts).
 *
 * Everything shown comes from one `LanSnapshot` and everything done is one `LanService` command:
 * these screens open no socket and keep no network state. Names of other players were cleaned by the
 * service and are cleaned again here before they are printed.
 */

import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';

import type { Keymap } from '../../../engine/contracts/index.js';
import { defineKeymap } from '../../../engine/input/index.js';
import type { ColorRef, LanFriendView, LanNearbyView, LanService, LanSnapshot } from '../../contracts/index.js';
import { Box, Column, Spacer, Text, h, useTheme, type DrawPicture } from '../../../tui/index.js';
import { canSit, clockText, friendState, nameOf, NOTICE_TONE, recordText, useNotice } from '../friends.js';
import { useServices, useTicker, useVersion } from '../hooks.js';
import { lookKey } from '../scene/ducks.js';
import { drawRipple } from '../scene/pond.js';
import { useHubUi, useRemembered } from '../ui/context.js';
import { BigText, CardList, Field, MenuButton, Panel, PondBackdrop, Screen, useArrows, usePondPalette, type CardRow, type Hint } from '../ui/kit.js';
import { breedOf, drawSeat, PondPage, pondPageLayout, Row, seatLook, seatsHeight, useMySeat, type PondSeat } from '../ui/pond-page.js';
import { gameSideWidth, isRoomy, titleRowsFor } from '../ui/sizes.js';
import { Words } from '../ui/words.js';
import { TableScreen } from './table.js';

/** The pages: arrows move, Enter presses. */
export const FRIENDS_KEYMAP: Keymap = defineKeymap({
  context: 'shell.friends',
  parent: 'shell',
  actions: [
    { id: 'nav.down', label: 'Choose', description: 'Move between the controls', group: 'nav', priority: 5, repeat: true, chip: { ascii: 'Arrows', unicode: '←↑↓→' }, keys: ['down', 'j'] },
    { id: 'nav.up', label: 'Choose', description: 'Move up', group: 'nav', priority: 6, repeat: true, hint: false, keys: ['up', 'k'] },
  ],
});

/** Set while the pages close down to the first one. */
const CLOSING = 'friends.closing';
/** How long the latest news stays on the first page. */
const NOTICE_MS = 60_000;
/** Room for "192.168.100.200:47777" or a name ending in .local. */
const ADDRESS_MAX = 64;

export interface FriendsScreenProps {
  /** The page inside Friends: `[]`, `['join']`, `['add', 'code']`, `['friend', key]`… */
  readonly path: readonly string[];
}

export function FriendsScreen(props: FriendsScreenProps): ReactElement {
  const lan = useServices().lan;
  if (lan === undefined) return h(PondPage, { title: 'Friends', color: 'brand.pondTeal', line: 'Not in this window.', hints: [BACK], foot: 1, quiet: true });
  return h(Pages, { path: props.path, lan });
}

interface PageProps {
  readonly lan: LanService;
  readonly snap: LanSnapshot;
}

function Pages(props: { readonly path: readonly string[]; readonly lan: LanService }): ReactElement {
  const { lan, path } = props;
  const ui = useHubUi();
  useVersion(lan.subscribe);
  const snap = lan.snapshot();
  // Countdowns (a code, a pause, a silent computer, the time for a move) are worked out when the snapshot is taken.
  const t = snap.table;
  useTicker(1000, snap.pairing.state === 'offering' || t?.held === true || t?.phase === 'playing' || (t?.seats.some((s) => s.graceLeftMs !== undefined || s.pauseLeftMs !== undefined) ?? false));

  const [page = '', sub = '', extra = ''] = path;
  const on = snap.state === 'on';
  const friend = page === 'friend' ? snap.friends.find((f) => f.key === sub) : undefined;
  // A page whose subject went away closes: a seat was taken, the friend is gone, it was all turned off.
  const closing = ui.memory.get(CLOSING) === true;
  const stale = page !== '' && (closing || (page === 'hello' ? snap.state !== 'off' : !on || (page === 'friend' && friend === undefined) || (t !== undefined && page !== 'add')));
  useEffect(() => {
    if (page === '') ui.memory.delete(CLOSING);
    if (stale) ui.back();
  }, [stale, path.join('/')]);

  const shared = { lan, snap };
  if (snap.state === 'off') return h(page === 'hello' ? HelloPage : OffPage, shared);
  if (!on) return h(StartingPage, shared);
  if (page === 'add') return sub === 'code' ? h(CodePage, shared) : sub === 'who' ? h(WhoPage, shared) : sub === 'address' ? h(AddressPage, { ...shared, use: 'add' }) : sub === 'enter' ? h(EnterCodePage, { ...shared, address: extra }) : h(AddPage, null);
  if (t !== undefined) return h(TableScreen, { lan, snap, table: t });
  if (page === 'join') return sub === 'address' ? h(AddressPage, { ...shared, use: 'join' }) : h(JoinPage, shared);
  if (page === 'you') return h(YouPage, shared);
  if (page === 'name') return h(NamePage, shared);
  if (page === 'all') return h(AllPage, shared);
  if (friend !== undefined) return extra === 'rename' ? h(RenamePage, { ...shared, friend }) : extra === 'remove' ? h(RemovePage, { ...shared, friend }) : h(FriendPage, { ...shared, friend });
  return h(FirstPage, shared);
}

// ─── Small parts ─────────────────────────────────────────────────────────────────────────────────

const BACK: Hint = { chip: 'Esc', label: 'Back', action: 'nav.back' };

const useHints = (enter = 'Select'): readonly Hint[] => {
  const arrows = useArrows();
  return [{ chip: arrows.move, label: 'Choose' }, { chip: arrows.enter, label: enter }, BACK];
};

/** Opens a page of Friends. */
const useOpen = (): ((...path: string[]) => void) => {
  const ui = useHubUi();
  return (...path) => ui.go({ section: 'multiplayer', path });
};

const friendSeat = (f: Pick<LanFriendView, 'key' | 'name' | 'duck'>, more: Partial<PondSeat> = {}): PondSeat => ({ key: f.key, ...(f.duck ?? { breed: breedOf(nameOf(f.name)) }), flip: true, ...more });

const buttonRows = (roomy: boolean): 1 | 3 => (roomy ? 3 : 1);

// ─── Off, starting, failed ───────────────────────────────────────────────────────────────────────

/** Two ducks that find each other over the water. */
function useMeeting(): { readonly seats: readonly PondSeat[]; readonly extra: DrawPicture } {
  const { size } = useHubUi();
  const pond = usePondPalette();
  const me = useMySeat();
  const l = pondPageLayout(size, { foot: buttonRows(isRoomy(size)), count: 2, labels: 0, lines: 1, tall: seatsHeight([me]) });
  const extra: DrawPicture = (p, ctx) => {
    if (l.scale === undefined || ctx.reducedMotion) return;
    const x = (l.at[0]! + l.at[1]!) / 2;
    for (let i = 0; i < 2; i++) drawRipple(p, pond, x, l.floor - 1, (ctx.t / 2600 + i * 0.5) % 1, 16 * l.scale);
  };
  return { seats: [me, { key: 'friend', breed: 'mallard', flip: true }], extra };
}

function OffPage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  const { size } = useHubUi();
  const arrows = useArrows();
  const open = useOpen();
  const roomy = isRoomy(size);
  const turnOn = (): void => (snap.explained ? lan.setEnabled(true) : open('hello'));
  return h(
    PondPage,
    { title: 'Friends', color: 'brand.pondTeal', line: 'Play with a friend on the same Wi-Fi.', ...useMeeting(), hints: [{ chip: arrows.enter, label: 'Turn on' }, BACK], foot: buttonRows(roomy) },
    h(MenuButton, { label: 'Turn on', primary: true, autoFocus: true, focusId: 'friends.on', width: 24, rows: buttonRows(roomy), onPress: turnOn }),
  );
}

/** Before the first time: what others see, and what the system may ask. */
function HelloPage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  const ui = useHubUi();
  const arrows = useArrows();
  const roomy = isRoomy(ui.size);
  const turnOn = (): void => {
    lan.markExplained();
    // The page closes by itself once it is on its way.
    lan.setEnabled(true);
  };
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.4, horizon: 0.4, pan: 8 }), hints: [{ chip: arrows.enter, label: 'Turn on' }, BACK] },
    h(Column, { height: titleRowsFor(ui.size), marginTop: roomy ? 2 : 0, alignItems: 'center', flexShrink: 0 }, h(BigText, { text: 'Good to know', width: ui.size.width - 6, rows: titleRowsFor(ui.size), maxScale: roomy ? 2 : 1, color: 'accent.primary' })),
    h(
      Column,
      { flexGrow: 1, alignItems: 'center', justifyContent: 'center', rowGap: 1, overflow: 'hidden' },
      h(Panel, { width: Math.min(70, ui.size.width - 6), strong: true, paddingX: 3, rowGap: roomy ? 1 : 0 }, ...snap.explainer.lines.map((line, i) => h(Text, { key: i, wrap: 'wrap', fg: i === 0 ? 'text.primary' : 'text.secondary' }, line))),
      h(MenuButton, { label: 'Turn on', primary: true, autoFocus: true, focusId: 'friends.on', width: 24, rows: buttonRows(roomy), onPress: turnOn }),
    ),
  );
}

function StartingPage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  const { size } = useHubUi();
  const roomy = isRoomy(size);
  const failed = snap.state === 'failed';
  const rows = buttonRows(roomy);
  const hints = useHints();
  return h(
    PondPage,
    { title: 'Friends', color: 'brand.pondTeal', line: failed ? (snap.problem ?? 'Something went wrong.') : 'Turning on…', ...(failed ? { tone: 'status.warning' as const } : {}), seats: [useMySeat()], hints, foot: rows },
    h(
      Row,
      { ids: ['friends.retry', 'friends.off'] },
      failed ? h(MenuButton, { label: 'Try again', primary: true, autoFocus: true, focusId: 'friends.retry', width: 20, rows, onPress: () => lan.refresh() }) : null,
      h(MenuButton, { label: 'Turn off', autoFocus: !failed, focusId: 'friends.off', width: 20, rows, onPress: () => lan.setEnabled(false) }),
    ),
  );
}

// ─── The first page ──────────────────────────────────────────────────────────────────────────────

/** Columns and rows of one friend on the water, its name tag included. */
const SPOT = { width: 28, height: 10 };

/** Where the friends swim (cells), and how many fit; none where the window is small: a list then. */
export function friendSpots(size: { readonly width: number; readonly height: number }): { readonly left: number; readonly top: number; readonly cols: number; readonly rows: number } {
  const left = gameSideWidth(size) + 5;
  const top = isRoomy(size) ? 11 : 6;
  const fit = size.height >= 30 ? Math.min(3, Math.floor((size.width - left) / SPOT.width)) : 0;
  const cols = fit >= 2 ? fit : 0;
  return { left, top, cols, rows: cols === 0 ? 0 : Math.min(3, Math.floor((size.height - top - 2) / SPOT.height)) };
}

function FirstPage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  const ui = useHubUi();
  const services = useServices();
  const theme = useTheme();
  const pond = usePondPalette();
  const open = useOpen();
  const me = useMySeat();
  const hints = useHints();
  const { size } = ui;
  const roomy = isRoomy(size);
  const rows = buttonRows(roomy);
  const side = gameSideWidth(size);
  const width = Math.min(30, side - 2);
  const alone = snap.friends.length === 0;
  // Whoever is here comes first.
  const friends = [...snap.friends].sort((a, b) => Number(canSit(b)) - Number(canSit(a)) || Number(b.online) - Number(a.online));
  const hosting = friends.filter(canSit).length;
  const now = services.now();
  const notice = useNotice(snap, NOTICE_MS);

  const spots = friendSpots(size);
  const swim = spots.cols > 0;
  const room = swim ? spots.cols * spots.rows : Math.max(1, size.height - spots.top - 3);
  const shown = friends.length > room ? friends.slice(0, room - 1) : friends;
  // The tag "3 more" takes a place too.
  const places = shown.length + (friends.length > shown.length ? 1 : 0);
  const cols = Math.max(1, Math.min(spots.cols, places));
  const lines = Math.ceil(places / cols);
  const free = size.width - spots.left - 1;
  const step = Math.min(SPOT.width + 4, Math.floor(free / cols));
  // A hat stands above its duck: the rows move apart for it as far as the window lets them.
  const swimmers = shown.map((f) => friendSeat(f, { away: !f.online || f.waiting }));
  const pitch = Math.max(SPOT.height, Math.min(Math.ceil(seatsHeight(swimmers) / 2) + 2, Math.floor((size.height - spots.top - 2) / Math.max(1, lines))));
  const top = spots.top + (swim ? Math.max(0, Math.floor((spots.rows * SPOT.height - lines * pitch) * 0.6)) : 0);
  const spot = (i: number): { readonly x: number; readonly y: number } => ({ x: spots.left + Math.round((free - cols * step) / 2 + ((i % cols) + 0.5) * step), y: top + (Math.floor(i / cols) + 1) * pitch - 2 });
  // Nobody swims there, or they are a list with room under it: the player's own duck then.
  const mine = swim ? alone : size.height * 0.8 - 9 > spots.top + shown.length;
  const water = Math.min(size.height - 3, Math.round(size.height * (swim ? 0.7 : 0.8))) * 2;
  // Large only where its head stays under the title.
  const ceiling = (3 + titleRowsFor(size)) * 2;
  const mineScale = roomy && water - seatsHeight([me]) * 2 >= ceiling ? 2 : 1;
  const over: DrawPicture = (p, ctx) => {
    const look = { colors: theme, pond, tick: theme.status.success };
    const still = { t: ctx.t, still: ctx.reducedMotion, enter: 1 };
    if (mine) drawSeat(p, look, { ...me, flip: true }, { ...still, x: spots.left + Math.round(free / 2), y: water, scale: mineScale, index: 0, ceiling });
    if (swim) swimmers.forEach((s, i) => drawSeat(p, look, s, { ...still, x: spot(i).x, y: spot(i).y * 2, scale: 1, index: i, ceiling: (spot(i).y - pitch + 1) * 2 }));
  };
  const tag = (f: LanFriendView, i: number): ReactElement =>
    h(
      Box,
      { key: f.key, position: 'absolute', left: swim ? spot(i).x - 12 : spots.left, top: swim ? spot(i).y : spots.top + i },
      h(MenuButton, { label: nameOf(f.name), note: friendState(f, now), focusId: `friends.f.${f.key}`, width: swim ? 25 : free - 1, rows: 1, onPress: () => open('friend', f.key) }),
    );
  const more = friends.length - shown.length;
  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { dim: 0.25, horizon: 0.34, pan: 8, over, fps: 8, rev: `${shown.map((f) => `${f.key}${f.online}${f.waiting}`).join()}/${swimmers.map((s) => lookKey(seatLook(s))).join()}/${lookKey(seatLook(me))}/${mine}` }),
      hints,
      keymap: FRIENDS_KEYMAP,
    },
    h(
      Column,
      { flexGrow: 1, marginTop: roomy ? 2 : 1, paddingLeft: 3, overflow: 'hidden' },
      h(BigText, { text: 'Friends', width: size.width - 6, rows: titleRowsFor(size), align: 'left', maxScale: roomy ? 2 : 1, color: 'brand.pondTeal' }),
      h(
        Column,
        { width: side, marginTop: roomy ? 1 : 0, flexShrink: 0 },
        // Only friends can sit at a table: with none there is one thing to do.
        alone ? null : h(MenuButton, { label: 'Host a game', primary: true, autoFocus: snap.games > 0, focusId: 'friends.host', width, rows, disabled: snap.games === 0, onPress: () => lan.hostTable() }),
        alone ? null : h(MenuButton, { label: 'Join a friend', ...(hosting > 0 ? { note: `${hosting} open` } : {}), autoFocus: snap.games === 0, focusId: 'friends.join', width, rows, onPress: () => open('join') }),
        h(MenuButton, { label: 'Add a friend', primary: alone, autoFocus: alone, focusId: 'friends.add', width, rows, onPress: () => open('add') }),
        h(MenuButton, { label: 'You', note: nameOf(snap.name), focusId: 'friends.you', width, rows, onPress: () => open('you') }),
        !alone && snap.games > 0 && notice === undefined && snap.problem === undefined && snap.testConditions === undefined
          ? null
          : h(
              Words,
              { marginTop: 1, maxWidth: side },
              alone ? h(Text, { fg: 'text.primary', wrap: 'wrap' }, 'You pair once, with a short code.') : null,
              snap.games === 0 ? h(Text, { fg: 'status.warning', wrap: 'wrap' }, 'No game here can be played with friends.') : null,
              notice !== undefined ? h(Text, { fg: NOTICE_TONE[notice.tone], wrap: 'wrap' }, notice.text) : null,
              snap.problem !== undefined ? h(Text, { fg: 'status.warning', wrap: 'wrap' }, snap.problem) : null,
              snap.testConditions !== undefined ? h(Text, { fg: 'status.warning', wrap: 'wrap' }, snap.testConditions) : null,
            ),
      ),
    ),
    ...shown.map(tag),
    more > 0 ? h(Box, { key: 'more', position: 'absolute', left: swim ? spot(shown.length).x - 12 : spots.left, top: swim ? spot(shown.length).y : spots.top + shown.length }, h(MenuButton, { label: `${more} more`, focusId: 'friends.all', width: swim ? 25 : free - 1, rows: 1, onPress: () => open('all') })) : null,
  );
}

/** Every friend, when they do not all fit on the first page. */
function AllPage(props: PageProps): ReactElement {
  const services = useServices();
  const friends = [...props.snap.friends].sort((a, b) => Number(b.online) - Number(a.online));
  const open = useOpen();
  return h(ListPage<LanFriendView>, { id: 'all', title: 'Friends', items: friends, getKey: (f) => f.key, label: (f) => nameOf(f.name), note: (f) => friendState(f, services.now()), dim: (f) => !f.online, onOpen: (f) => open('friend', f.key), enter: 'Open', seat: (f) => friendSeat(f!, { away: !f!.online || f!.waiting }) });
}

interface ListPageProps<T> {
  readonly id: string;
  readonly title: string;
  /** Where Esc leads; Friends. */
  readonly line?: string;
  readonly tone?: ColorRef;
  readonly items: readonly T[];
  readonly getKey: (item: T) => string;
  readonly label: (item: T) => string;
  readonly note: (item: T) => string;
  readonly dim?: (item: T) => boolean;
  readonly onOpen: (item: T) => void;
  readonly enter: string;
  /** The duck under it all, for the lit item or for none. */
  readonly seat: (item: T | undefined) => PondSeat;
  /** Rows of `children`. */
  readonly foot?: number;
  /** Under the list. */
  readonly children?: ReactNode;
}

/** A title and a list to pick one from. */
function ListPage<T>(props: ListPageProps<T>): ReactElement {
  const ui = useHubUi();
  const theme = useTheme();
  const pond = usePondPalette();
  const { size } = ui;
  const roomy = isRoomy(size);
  const [chosen, setChosen] = useRemembered<string | undefined>(`friends.${props.id}`, undefined);
  const at = Math.max(0, props.items.findIndex((x) => props.getKey(x) === chosen));
  const width = Math.min(64, size.width - 6);
  const titleRows = titleRowsFor(size);
  const foot = props.foot ?? 0;
  const listRows = Math.max(3, size.height - titleRows - (roomy ? 6 : 5) - foot - (props.line !== undefined ? 2 : 0));
  // What is left under the controls belongs to the duck.
  const used = titleRows + (roomy ? 5 : 3) + foot + (props.line !== undefined ? 2 : 0) + Math.min(listRows, props.items.length * 3);
  const room = (size.height - 2 - used) * 2;
  const scale = roomy && room >= 38 ? 2 : room >= 20 ? 1 : undefined;
  const seat = props.seat(props.items[at]);
  // Its mirror image stays off the row of keys.
  const y = size.height * 2 - (scale === 2 ? 11 : 6) - Math.round(Math.max(0, room - 18 * (scale ?? 1)) * 0.3);
  const over: DrawPicture = (p, ctx) => {
    if (scale !== undefined) drawSeat(p, { colors: theme, pond, tick: theme.status.success }, seat, { x: size.width / 2, y, scale, t: ctx.t, still: ctx.reducedMotion, index: 0, enter: 1 });
  };
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.35, horizon: 0.4, pan: 8, over, fps: 8, rev: `${seat.key}/${lookKey(seatLook(seat))}/${seat.away === true}/${scale}/${y}` }), hints: useHints(props.enter), keymap: FRIENDS_KEYMAP },
    h(
      Column,
      { alignItems: 'center', marginTop: roomy ? 1 : 0, flexGrow: 1, overflow: 'hidden' },
      h(BigText, { text: props.title, width: size.width - 6, rows: titleRows, maxScale: roomy ? 2 : 1, color: 'accent.primary' }),
      props.line !== undefined ? h(Words, { align: 'center', maxWidth: width }, h(Text, { fg: props.tone ?? 'text.secondary', wrap: 'wrap', align: 'center', maxWidth: width - 2 }, props.line)) : null,
      h(Box, { height: 1, flexShrink: 0 }),
      props.items.length > 0
        ? h(CardList<T>, {
            items: props.items,
            selected: at,
            getKey: props.getKey,
            onSelect: (i: number) => {
              ui.cue('nav.move');
              setChosen(props.getKey(props.items[i]!));
            },
            onActivate: (i: number) => props.onOpen(props.items[i]!),
            oneClick: true,
            width,
            rows: listRows,
            focusId: `friends.${props.id}`,
            autoFocus: true,
            render: (x: T, row: CardRow) => [
              h(Text, { key: 'l', fg: props.dim?.(x) === true ? row.muted : row.fg, bold: row.selected, wrap: 'truncate', flexShrink: 1 }, props.label(x)),
              h(Spacer, { key: 's' }),
              h(Text, { key: 'n', fg: row.muted, wrap: 'truncate', flexShrink: 0 }, props.note(x)),
            ],
          })
        : null,
      h(Box, { height: 1, flexShrink: 0 }),
      props.children,
    ),
  );
}

// ─── Joining ─────────────────────────────────────────────────────────────────────────────────────

/** Whose game: the friends who host one right now, or an address. */
function JoinPage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  const open = useOpen();
  const { size } = useHubUi();
  const me = useMySeat();
  const hosts = snap.friends.filter(canSit);
  const rows = buttonRows(isRoomy(size));
  const sit = (f: LanFriendView): void => lan.joinFriend(f.key);
  return h(
    ListPage<LanFriendView>,
    {
      id: 'hosts',
      title: 'Join',
      items: hosts,
      getKey: (f) => f.key,
      label: (f) => nameOf(f.name),
      note: (f) => `${f.table!.game ?? 'choosing a game'} · ${f.table!.seatsTaken} of ${f.table!.seatsTotal}`,
      onOpen: sit,
      seat: (f) => (f === undefined ? me : friendSeat(f)),
      foot: rows,
      enter: hosts.length > 0 ? 'Join' : 'Select',
      ...(hosts.length === 0 ? { line: 'No friend is hosting right now.' } : {}),
    },
    h(MenuButton, { label: 'Type an address', autoFocus: hosts.length === 0, focusId: 'friends.join.address', width: 28, rows, onPress: () => open('join', 'address') }),
  );
}

/** Where a friend is, typed by hand: to sit at their table, or to pair with them. */
function AddressPage(props: PageProps & { readonly use: 'join' | 'add' }): ReactElement {
  const { lan, snap, use } = props;
  const { size } = useHubUi();
  const open = useOpen();
  const arrows = useArrows();
  const [address, setAddress] = useState('');
  // What was the latest news when the address was sent: only something newer answers it.
  const [sent, setSent] = useState<number | undefined>(undefined);
  const answer = sent !== undefined && snap.notice !== undefined && snap.notice.at > sent ? snap.notice : undefined;
  const roomy = isRoomy(size);
  const go = (): void => {
    const where = address.trim();
    if (where === '') return;
    if (use === 'add') open('add', 'enter', where);
    else {
      setSent(snap.notice?.at ?? 0);
      lan.joinAt(where);
    }
  };
  const width = Math.min(34, size.width - 24);
  return h(
    PondPage,
    {
      title: 'Where are they?',
      line: answer?.text ?? (sent !== undefined ? 'Looking for them…' : use === 'add' ? 'The address is on their screen, over the code.' : 'The address is on their screen while they host.'),
      ...(answer !== undefined ? { tone: NOTICE_TONE[answer.tone] } : {}),
      hints: [{ chip: arrows.enter, label: use === 'add' ? 'Continue' : 'Join', onPress: go }, BACK],
      foot: 3,
      seats: [friendSeat({ key: 'them', name: 'them' }, { breed: 'mallard' })],
    },
    h(
      Row,
      { ids: ['friends.address', 'friends.go'] },
      h(Field, {
        value: address,
        onChange: (text: string) => {
          setSent(undefined);
          setAddress(text);
        },
        onSubmit: go,
        placeholder: '192.168.1.20:47777',
        maxLength: ADDRESS_MAX,
        autoFocus: true,
        focusId: 'friends.address',
        width,
      }),
      h(MenuButton, { label: use === 'add' ? 'Continue' : 'Join', primary: true, focusId: 'friends.go', width: 14, rows: buttonRows(roomy), onPress: go }),
    ),
  );
}

// ─── Adding a friend ─────────────────────────────────────────────────────────────────────────────

function AddPage(): ReactElement {
  const { size } = useHubUi();
  const open = useOpen();
  const roomy = isRoomy(size);
  const rows = buttonRows(roomy);
  const me = useMySeat();
  const hints = useHints();
  return h(
    PondPage,
    { title: 'Add a friend', line: 'One of you shows a code, the other types it in.', seats: [me, { key: 'new', empty: true }], hints, foot: rows },
    h(
      Row,
      { ids: ['friends.show', 'friends.enter'] },
      h(MenuButton, { label: 'Show my code', primary: true, autoFocus: true, focusId: 'friends.show', width: 24, rows, onPress: () => open('add', 'code') }),
      h(MenuButton, { label: 'Type their code', focusId: 'friends.enter', width: 24, rows, onPress: () => open('add', 'who') }),
    ),
  );
}

/** Paired: both ducks on the water. */
function PairedPage(props: { readonly text: string; readonly snap: LanSnapshot }): ReactElement {
  const ui = useHubUi();
  const { size } = ui;
  const roomy = isRoomy(size);
  const me = useMySeat();
  const newest = props.snap.friends.find((f) => props.text.includes(nameOf(f.name)));
  // Back to the first page, past the ones that led here.
  const done = (): void => {
    ui.memory.set(CLOSING, true);
    ui.back();
  };
  return h(
    PondPage,
    { title: 'Friends!', line: props.text, tone: 'status.success', seats: [me, friendSeat(newest ?? { key: 'new', name: 'new' })], hints: [{ chip: useArrows().enter, label: 'Done', onPress: done }], foot: buttonRows(roomy), onAction: (a) => a === 'nav.back' && (done(), true) },
    h(MenuButton, { label: 'Done', primary: true, autoFocus: true, focusId: 'friends.done', width: 24, rows: buttonRows(roomy), onPress: done }),
  );
}

/**
 * Whether pairing has been in `state` since the page opened: what it says after that is about this
 * try, not an earlier one. It listens itself, so a state that came and went between two frames counts.
 */
function useSeen(lan: LanService, state: LanSnapshot['pairing']['state']): { current: boolean } {
  const seen = useRef(false);
  useEffect(() => {
    const look = (): void => {
      if (lan.snapshot().pairing.state === state) seen.current = true;
    };
    look();
    return lan.subscribe(look);
  }, [lan, state]);
  return seen;
}

/** This hub's code, large. It works while this page is open. */
function CodePage(props: PageProps): ReactElement {
  const { lan } = props;
  // Listens before it asks: the service answers at once, before the pages around it listen.
  useVersion(lan.subscribe);
  const snap = lan.snapshot();
  const { size } = useHubUi();
  const arrows = useArrows();
  const me = useMySeat();
  const { pairing } = snap;
  const offered = useSeen(lan, 'offering');
  useEffect(() => {
    lan.offerCode();
    return () => {
      if (lan.snapshot().pairing.state === 'offering') lan.cancelCode();
    };
  }, [lan]);
  if (offered.current && pairing.state === 'idle' && pairing.tone === 'success') return h(PairedPage, { text: pairing.text ?? 'You are now friends.', snap });
  const live = pairing.state === 'offering' && pairing.code !== undefined;
  const ended = offered.current && pairing.state === 'idle';
  const roomy = isRoomy(size);
  const at = snap.addresses.length > 0 ? `at ${snap.addresses.join(' or ')}` : 'This computer has no network address right now.';
  return h(
    PondPage,
    {
      title: live ? pairing.code! : ended ? 'No code' : 'One moment…',
      // Said in plain letters too: they can be copied, and an 8 is never a B.
      line: live ? `Your friend types ${pairing.code!}` : (pairing.text ?? ''),
      ...(ended && pairing.tone === 'error' ? { tone: 'status.warning' as const } : {}),
      seats: [me, { key: 'new', empty: true }],
      hints: ended ? [{ chip: arrows.enter, label: 'New code' }, BACK] : [BACK],
      quiet: !ended,
      foot: roomy ? 4 : 3,
    },
    live ? h(Words, { align: 'center', maxWidth: size.width - 4 }, h(Text, { fg: 'text.primary', bold: true, wrap: 'truncate' }, at), h(Text, { fg: 'text.secondary', wrap: 'truncate' }, pairing.expiresInMs !== undefined ? `Works once, for ${clockText(pairing.expiresInMs)}` : 'Works once')) : null,
    ended ? h(MenuButton, { label: 'New code', primary: true, autoFocus: true, focusId: 'friends.newcode', width: 24, rows: buttonRows(roomy), onPress: () => lan.offerCode() }) : null,
  );
}

/** Whose code: somebody Ducky Games found on this Wi-Fi, or an address. */
function WhoPage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  const { size } = useHubUi();
  const open = useOpen();
  const { discovery } = snap;
  const found = snap.nearby.filter((n) => n.friend === undefined);
  const rows = buttonRows(isRoomy(size));
  const trouble = discovery.state === 'trouble' ? (discovery.text ?? 'Looking for players does not work on this Wi-Fi.') : undefined;
  const line = trouble ?? (found.length > 0 ? undefined : discovery.state === 'off' ? 'Type the address on their screen.' : 'Looking for them… Their Friends page must be open.');
  const help = found.length === 0 && trouble === undefined ? snap.nobodyHelp : [];
  const helpWidth = Math.min(76, size.width - 4);
  const helpRows = help.length === 0 ? 0 : help.reduce((n, text) => n + Math.ceil(text.length / (helpWidth - 8)), 0) + 3;
  const me = useMySeat();
  return h(
    ListPage<LanNearbyView>,
    {
      id: 'nearby',
      title: 'Who is it?',
      items: found,
      getKey: (n) => n.id,
      label: (n) => nameOf(n.name),
      note: (n) => (n.compatible ? n.address : 'other version'),
      dim: (n) => !n.compatible,
      onOpen: (n) => {
        if (n.compatible) open('add', 'enter', n.address);
      },
      seat: (n) => (n === undefined ? me : friendSeat({ key: n.id, name: n.name }, { away: !n.compatible })),
      foot: rows + helpRows,
      enter: 'Select',
      ...(line !== undefined ? { line } : {}),
      ...(trouble !== undefined ? { tone: 'status.warning' as const } : {}),
    },
    help.length > 0 ? h(Panel, { key: 'help', width: helpWidth, strong: true }, ...help.map((text, i) => h(Text, { key: i, fg: 'text.secondary', wrap: 'wrap' }, `· ${text}`))) : null,
    help.length > 0 ? h(Box, { height: 1, flexShrink: 0 }) : null,
    h(
      Row,
      { ids: ['friends.elsewhere', 'friends.again'] },
      h(MenuButton, { label: 'Type an address', autoFocus: found.length === 0, focusId: 'friends.elsewhere', width: 24, rows, onPress: () => open('add', 'address') }),
      discovery.state !== 'off' ? h(MenuButton, { label: 'Look again', focusId: 'friends.again', width: 18, rows, onPress: () => lan.refresh() }) : null,
    ),
  );
}

/** The code on their screen. */
function EnterCodePage(props: PageProps & { readonly address: string }): ReactElement {
  const { lan, snap, address } = props;
  const { size } = useHubUi();
  const arrows = useArrows();
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const joined = useSeen(lan, 'joining');
  const { pairing } = snap;
  if (sent && joined.current && pairing.state === 'idle' && pairing.tone === 'success') return h(PairedPage, { text: pairing.text ?? 'You are now friends.', snap });
  const failed = sent && pairing.state === 'idle' && pairing.tone === 'error';
  const who = snap.nearby.find((n) => n.address === address);
  const pair = (): void => {
    if (code.trim() === '' || pairing.state === 'joining') return;
    joined.current = false;
    setSent(true);
    lan.pairWith(address, code.trim());
  };
  const roomy = isRoomy(size);
  return h(
    PondPage,
    {
      title: 'Their code',
      line: failed ? (pairing.text ?? 'That did not work.') : sent ? (pairing.state === 'joining' ? (pairing.text ?? 'Checking the code…') : 'Checking the code…') : who !== undefined ? `${nameOf(who.name)}'s screen shows it: Add a friend, Show my code.` : 'Their screen shows it: Add a friend, Show my code.',
      ...(failed ? { tone: 'status.warning' as const } : {}),
      hints: [{ chip: arrows.enter, label: 'Pair', onPress: pair }, BACK],
      foot: 3,
      seats: [friendSeat({ key: 'them', name: who?.name ?? 'them' })],
    },
    h(
      Row,
      { ids: ['friends.code', 'friends.pair'] },
      h(Field, {
        value: code,
        onChange: (text: string) => {
          setSent(false);
          setCode(text.toUpperCase());
        },
        onSubmit: pair,
        placeholder: 'ABC-DEF',
        maxLength: 12,
        autoFocus: true,
        focusId: 'friends.code',
        width: 18,
      }),
      h(MenuButton, { label: 'Pair', primary: true, focusId: 'friends.pair', width: 14, rows: buttonRows(roomy), onPress: pair }),
    ),
  );
}

// ─── One friend ──────────────────────────────────────────────────────────────────────────────────

interface FriendProps extends PageProps {
  readonly friend: LanFriendView;
}

function FriendPage(props: FriendProps): ReactElement {
  const { lan, friend: f } = props;
  const services = useServices();
  const { size } = useHubUi();
  const open = useOpen();
  const roomy = isRoomy(size);
  const rows = buttonRows(roomy);
  const sit = canSit(f);
  const hints = useHints();
  const state = friendState(f, services.now());
  return h(
    PondPage,
    {
      title: nameOf(f.name),
      line: `${state[0]!.toUpperCase()}${state.slice(1)}${f.record !== undefined ? ` · you have ${recordText(f.record)}` : ''}`,
      seats: [friendSeat(f, { away: !f.online || f.waiting })],
      hints,
      foot: rows + 2,
    },
    h(
      Row,
      { ids: ['friends.sit', 'friends.rename', 'friends.remove'] },
      sit ? h(MenuButton, { label: 'Join their game', primary: true, autoFocus: true, focusId: 'friends.sit', width: 24, rows, onPress: () => lan.joinFriend(f.key) }) : null,
      h(MenuButton, { label: 'Rename', autoFocus: !sit, focusId: 'friends.rename', width: 16, rows, onPress: () => open('friend', f.key, 'rename') }),
      h(MenuButton, { label: 'Remove', focusId: 'friends.remove', width: 16, rows, onPress: () => open('friend', f.key, 'remove') }),
    ),
    h(Box, { height: 1, flexShrink: 0 }),
    // Names can repeat; this cannot.
    h(Words, null, h(Text, { fg: 'text.muted', wrap: 'clip' }, f.fingerprint)),
  );
}

interface NameFormProps {
  readonly title: string;
  readonly line: string;
  readonly value: string;
  readonly placeholder: string;
  readonly seat: PondSeat;
  /** Takes the name, or says why not. */
  readonly onSave: (name: string) => string | undefined;
}

function NameForm(props: NameFormProps): ReactElement {
  const ui = useHubUi();
  const arrows = useArrows();
  const [name, setName] = useState(props.value);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const roomy = isRoomy(ui.size);
  const save = (): void => {
    const why = props.onSave(name.trim());
    if (why === undefined) ui.back();
    else setProblem(why);
  };
  return h(
    PondPage,
    { title: props.title, line: problem ?? props.line, ...(problem !== undefined ? { tone: 'status.warning' as const } : {}), hints: [{ chip: arrows.enter, label: 'Save', onPress: save }, BACK], foot: 3, seats: [props.seat] },
    h(
      Row,
      { ids: ['friends.name', 'friends.save'] },
      h(Field, { value: name, onChange: setName, onSubmit: save, placeholder: props.placeholder, maxLength: 24, autoFocus: true, focusId: 'friends.name', width: 30 }),
      h(MenuButton, { label: 'Save', primary: true, focusId: 'friends.save', width: 14, rows: buttonRows(roomy), onPress: save }),
    ),
  );
}

function RenamePage(props: FriendProps): ReactElement {
  const { lan, friend: f } = props;
  return h(NameForm, { title: 'Rename', line: 'Only you see it. Leave it empty for their own name.', value: nameOf(f.name), placeholder: 'Their own name', seat: friendSeat(f), 
    // Saved unchanged, it stays the friend's own name, which they may change.
    onSave: (name) => void (name === nameOf(f.name) || lan.renameFriend(f.key, name)),
  });
}

function RemovePage(props: FriendProps): ReactElement {
  const { lan, friend: f } = props;
  const ui = useHubUi();
  const rows = buttonRows(isRoomy(ui.size));
  const hints = useHints();
  return h(
    PondPage,
    { title: `Remove ${nameOf(f.name)}?`, line: 'To play again you would pair with a new code.', seats: [friendSeat(f, { away: !f.online })], hints, foot: rows },
    h(
      Row,
      { ids: ['friends.keep', 'friends.gone'] },
      h(MenuButton, { label: 'Keep', primary: true, autoFocus: true, focusId: 'friends.keep', width: 18, rows, onPress: () => ui.back() }),
      // The page closes by itself once the friend is gone.
      h(MenuButton, { label: 'Remove', focusId: 'friends.gone', width: 18, rows, onPress: () => lan.removeFriend(f.key) }),
    ),
  );
}

// ─── You ─────────────────────────────────────────────────────────────────────────────────────────

/** What friends see of this computer, and the switch. */
function YouPage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  const { size } = useHubUi();
  const open = useOpen();
  const rows = buttonRows(isRoomy(size));
  const hints = useHints();
  return h(
    PondPage,
    { title: nameOf(snap.name), line: snap.addresses.length > 0 ? `Friends reach you at ${snap.addresses.join(' or ')}` : 'This computer has no network address right now.', seats: [useMySeat()], hints, foot: rows + 2 },
    h(
      Row,
      { ids: ['friends.rename', 'friends.off'] },
      h(MenuButton, { label: 'Change name', autoFocus: true, focusId: 'friends.rename', width: 20, rows, onPress: () => open('name') }),
      h(MenuButton, { label: 'Turn off', focusId: 'friends.off', width: 20, rows, onPress: () => lan.setEnabled(false) }),
    ),
    h(Box, { height: 1, flexShrink: 0 }),
    snap.fingerprint !== undefined ? h(Words, null, h(Text, { fg: 'text.muted', wrap: 'clip' }, snap.fingerprint)) : null,
  );
}

function NamePage(props: PageProps): ReactElement {
  const { lan, snap } = props;
  return h(NameForm, { title: 'Your name', line: 'Friends on this Wi-Fi see it.', value: snap.name, placeholder: 'Duck', seat: useMySeat(), onSave: (name) => lan.setName(name) });
}
