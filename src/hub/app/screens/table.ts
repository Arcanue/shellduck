/**
 * The table two hubs share: who sits on the pond, what is played and Start; during a match (which is
 * played on the game's own screen) the way back to it; afterwards how it ended. It is the first page
 * of Friends while this hub hosts or sits at one, so Esc leaves it open and Friends leads back to it.
 */

import type { ReactElement } from 'react';

import type { Keymap } from '../../../engine/contracts/index.js';
import { defineKeymap, type ActionDef } from '../../../engine/input/index.js';
import type { LanSeatView, LanService, LanSnapshot, LanTableView } from '../../contracts/index.js';
import { useServices } from '../hooks.js';
import { Box, Text, h } from '../../../tui/index.js';
import { clockText, nameOf, NOTICE_TONE, useNotice } from '../friends.js';
import { useHubUi } from '../ui/context.js';
import { MenuButton, Picker, useArrows, type Hint } from '../ui/kit.js';
import { breedOf, PondPage, Row, useMySeat, type PondSeat } from '../ui/pond-page.js';
import { isRoomy } from '../ui/sizes.js';
import { Words } from '../ui/words.js';

const MOVES: ActionDef[] = [
  { id: 'nav.down', label: 'Choose', description: 'Move between the controls', group: 'nav', priority: 5, repeat: true, chip: { ascii: 'Arrows', unicode: '←↑↓→' }, keys: ['down', 'j'] },
  { id: 'nav.up', label: 'Choose', description: 'Move up', group: 'nav', priority: 6, repeat: true, hint: false, keys: ['up', 'k'] },
];

export const TABLE_KEYMAP: Keymap = defineKeymap({ context: 'shell.table', parent: 'shell', actions: MOVES });

export interface TableScreenProps {
  readonly lan: LanService;
  readonly snap: LanSnapshot;
  readonly table: LanTableView;
}

/** How long "Pip left the table." stays at the table. */
const NOTICE_MS = 12_000;

const BACK: Hint = { chip: 'Esc', label: 'Back', action: 'nav.back' };

export function TableScreen(props: TableScreenProps): ReactElement {
  const { table: t } = props;
  if (t.status === 'joining') return h(JoiningPage, props);
  if (t.phase === 'lobby') return h(LobbyPage, props);
  return h(GamePage, props);
}

/** What a seat's player is doing, in a word or two. */
export function seatState(s: LanSeatView, t: Pick<LanTableView, 'phase'>): string {
  if (!s.taken) return t.phase === 'lobby' ? 'waiting for a friend' : '';
  if (s.liveness === 'waiting') return `not answering${s.graceLeftMs !== undefined ? ` ${clockText(s.graceLeftMs)}` : ''}`;
  if (t.phase === 'finished') return s.rematch ? 'wants a rematch' : '';
  if (s.paused) return `${s.away ? 'away' : 'paused'}${s.pauseLeftMs !== undefined ? ` ${clockText(s.pauseLeftMs)}` : ''}`;
  if (t.phase === 'playing') return '';
  return s.ready ? 'ready' : 'not ready';
}

/** The seats as ducks: everybody's own bird, or one picked by the name where theirs is not known (an older Shellduck). */
function useTableSeats(t: LanTableView): readonly PondSeat[] {
  const mine = useMySeat();
  const half = t.seats.length / 2;
  return t.seats.map((s, i) => {
    const note = seatState(s, t);
    const flip = i >= half;
    if (!s.taken) return { key: `seat${s.index}`, name: 'Free seat', note, empty: true, flip };
    const good = t.phase === 'finished' ? s.rematch : t.phase === 'lobby' && s.ready;
    return {
      ...(s.you ? mine : (s.duck ?? { breed: breedOf(nameOf(s.name)) })),
      key: `${s.index}:${s.name}`,
      name: s.you ? `${nameOf(s.name)} (you)` : nameOf(s.name),
      note,
      ...(good ? { noteTone: 'status.success' as const, ready: true } : s.liveness === 'waiting' ? { noteTone: 'status.warning' as const } : {}),
      away: s.liveness === 'waiting' || s.paused,
      flip,
    };
  });
}

function JoiningPage(props: TableScreenProps): ReactElement {
  const { lan, table: t } = props;
  const { size } = useHubUi();
  const arrows = useArrows();
  const rows = isRoomy(size) ? 3 : 1;
  return h(
    PondPage,
    { title: 'Joining…', line: `Asking ${nameOf(t.hostName)} for a seat.`, seats: [useMySeat()], hints: [{ chip: arrows.enter, label: 'Leave' }, BACK], foot: rows, keymap: TABLE_KEYMAP },
    h(MenuButton, { label: 'Leave', autoFocus: true, focusId: 'table.leave', width: 20, rows, onPress: () => lan.leaveTable() }),
  );
}

// ─── Before the match ────────────────────────────────────────────────────────────────────────────

const around = <T>(list: readonly T[], i: number, by: number): T | undefined => list[(((i + by) % list.length) + list.length) % list.length];

function LobbyPage(props: TableScreenProps): ReactElement {
  const { lan, snap, table: t } = props;
  const ui = useHubUi();
  const arrows = useArrows();
  const { size } = ui;
  const roomy = isRoomy(size);
  const host = t.role === 'host';
  const me = t.seats.find((s) => s.you);
  const seats = useTableSeats(t);
  const free = t.seats.some((s) => !s.taken);
  const options = t.game?.options ?? [];

  // What is chosen, as pickers for the host: the game, then its options.
  const width = Math.min(30, Math.floor((size.width - 6) / 2) - 1);
  const per = Math.max(1, Math.floor((size.width - 5) / (width + 1)));
  const picks: { readonly id: string; readonly label: string; readonly step: (by: 1 | -1) => void }[] = [];
  if (host && t.games.length > 1) {
    const at = Math.max(0, t.games.findIndex((g) => g.id === t.game?.id));
    picks.push({ id: 'table.game', label: t.game?.title ?? 'Choose a game', step: (by) => lan.chooseGame(t.game === undefined ? t.games[0]?.id : around(t.games, at, by)?.id) });
  }
  if (host) {
    for (const o of options) {
      const at = Math.max(0, o.values.findIndex((v) => v.value === o.value));
      picks.push({ id: `table.option.${o.key}`, label: `${o.label} · ${o.values[at]?.label ?? o.value}`, step: (by) => lan.setOption(o.key, around(o.values, at, by)?.value ?? o.value) });
    }
  }
  const lines: (typeof picks)[] = [];
  for (let i = 0; i < picks.length; i += per) lines.push(picks.slice(i, i + per));
  const rows = roomy ? 3 : 1;
  const pickRows = roomy && lines.length <= 2 ? 3 : 1;
  // A guest reads what the host chose.
  const chosen = host ? undefined : options.map((o) => `${o.label} ${o.values.find((v) => v.value === o.value)?.label ?? o.value}`).join(' · ');
  const extra = chosen !== undefined && chosen !== '' ? 1 : 0;
  const air = roomy ? 1 : 0;
  const foot = lines.length * pickRows + extra + 1 + rows + air * 2;
  const word = host ? (t.startBlock ?? 'Everybody is ready.') : me?.ready === true ? `Waiting for ${nameOf(t.hostName)} to start.` : 'Ready when you are.';
  const where = host && free && snap.addresses.length > 0 ? `Friends can also join at ${snap.addresses.join(' or ')}` : undefined;
  const news = useNotice(snap, NOTICE_MS);
  const start = (): void => {
    if (t.startBlock === undefined) lan.start();
    else ui.cue('ui.error');
  };
  return h(
    PondPage,
    {
      title: t.game?.title ?? 'Pick a game',
      line: news?.text ?? where ?? (host ? 'Your table' : `${nameOf(t.hostName)}'s table`),
      ...(news !== undefined ? { tone: NOTICE_TONE[news.tone] } : {}),
      seats,
      hints: [{ chip: arrows.move, label: 'Choose' }, { chip: arrows.enter, label: 'Select' }, BACK],
      foot,
      keymap: TABLE_KEYMAP,
    },
    ...lines.map((group, i) => h(Row, { key: `p${i}`, ids: group.map((p) => p.id) }, ...group.map((p) => h(Picker, { key: p.id, label: p.label, focusId: p.id, width: group.length === 1 ? 30 : width, rows: pickRows, onStep: p.step, onConfirm: () => p.step(1) })))),
    air === 1 ? h(Box, { key: 'air', height: 1, flexShrink: 0 }) : null,
    h(Words, { key: 'word', align: 'center', maxWidth: size.width - 4 }, extra === 1 ? h(Text, { key: 'chosen', fg: 'text.primary', wrap: 'truncate' }, chosen) : null, h(Text, { key: 'word', fg: 'text.secondary', wrap: 'truncate' }, word)),
    air === 1 ? h(Box, { key: 'air2', height: 1, flexShrink: 0 }) : null,
    h(
      Row,
      { key: 'go', ids: ['table.start', 'table.ready', 'table.add', 'table.leave'] },
      host
        ? // It can always be pressed, so Enter never lands on "Close" while the others get ready.
          h(MenuButton, { label: 'Start', primary: t.startBlock === undefined, autoFocus: true, focusId: 'table.start', width: 20, rows, onPress: start })
        : h(MenuButton, { label: me?.ready === true ? 'Not ready' : "I'm ready", primary: me?.ready !== true, autoFocus: true, focusId: 'table.ready', width: 20, rows, onPress: () => lan.setReady(me?.ready !== true) }),
      host && free ? h(MenuButton, { label: 'Add a friend', focusId: 'table.add', width: 18, rows, onPress: () => ui.go({ section: 'multiplayer', path: ['add'] }) }) : null,
      h(MenuButton, { label: host ? 'Close' : 'Leave', focusId: 'table.leave', width: 14, rows, onPress: () => lan.leaveTable() }),
    ),
  );
}

// ─── During a match, and after it ──────────────────────────────────────────────

function GamePage(props: TableScreenProps): ReactElement {
  const { lan, snap, table: t } = props;
  const { bus } = useServices();
  const arrows = useArrows();
  const rows = isRoomy(useHubUi().size) ? 3 : 1;
  const seats = useTableSeats(t);
  const news = useNotice(snap, NOTICE_MS);
  const playing = t.phase === 'playing';
  const title = playing ? (t.game?.title ?? 'Your match') : (t.end?.title ?? 'Match over');
  const line = news?.text ?? (playing ? 'Your match goes on when you are back.' : (t.end?.line ?? t.game?.title ?? ''));
  return h(
    PondPage,
    {
      title,
      line,
      ...(news !== undefined ? { tone: NOTICE_TONE[news.tone] } : {}),
      seats,
      hints: [{ chip: arrows.move, label: 'Choose' }, { chip: arrows.enter, label: 'Select' }, BACK],
      foot: rows,
      keymap: TABLE_KEYMAP,
    },
    playing
      ? h(
          Row,
          { key: 'playing', ids: ['table.game', 'table.forfeit'] },
          h(MenuButton, { label: 'Back to the game', primary: true, autoFocus: true, focusId: 'table.game', width: 24, rows, onPress: () => bus.command({ type: 'game.match' }) }),
          h(MenuButton, { label: 'Give up', focusId: 'table.forfeit', width: 16, rows, onPress: () => lan.forfeit() }),
        )
      : h(AfterButtons, { key: 'after', lan, table: t, rows }),
  );
}

/** What to do after a match: the same again, another game, or go. */
function AfterButtons(props: { readonly lan: LanService; readonly table: LanTableView; readonly rows: 1 | 3 }): ReactElement {
  const { lan, table: t, rows } = props;
  const host = t.role === 'host';
  const two = t.seats.filter((s) => s.taken).length >= 2;
  const mine = t.seats.find((s) => s.you)?.rematch === true;
  return h(
    Row,
    { ids: ['table.rematch', 'table.lobby', 'table.leave'] },
    two ? h(MenuButton, { label: mine ? 'Take it back' : 'Rematch', primary: !mine, autoFocus: true, focusId: 'table.rematch', width: 20, rows, onPress: () => lan.rematch(!mine) }) : null,
    host ? h(MenuButton, { label: 'Another game', autoFocus: !two, focusId: 'table.lobby', width: 20, rows, onPress: () => lan.toLobby() }) : null,
    h(MenuButton, { label: host ? 'Close' : 'Leave', autoFocus: !two && !host, focusId: 'table.leave', width: 14, rows, onPress: () => lan.leaveTable() }),
  );
}
