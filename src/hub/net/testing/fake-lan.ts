/**
 * An in-memory `LanService` for tests of the Multiplayer section and the LAN settings: a snapshot
 * the test sets, and a log of every command the screen sent. No network, no clock.
 */

import { emptyLanSnapshot, type LanFriendView, type LanSeatView, type LanService, type LanSnapshot, type LanTableView } from '../../contracts/index.js';

export interface FakeLan extends LanService {
  /** Every command, in order: "hostTable", "pairWith 10.0.0.2:47777 ABC-DEF". */
  readonly calls: string[];
  /** Replaces parts of the snapshot and tells the subscribers. */
  set(patch: Partial<LanSnapshot>): void;
  /** Removes optional parts (`table`, `notice`, `problem`). */
  clear(...keys: (keyof LanSnapshot)[]): void;
}

export const FAKE_EXPLAINER = Object.freeze({
  title: 'Finding players on your network',
  lines: Object.freeze(['Ducky Games finds other players on the same Wi-Fi with multicast DNS (the way printers are found).', 'It shares only a random id, a port, its version and the name you pick. Never your user name, computer name or sessions.']),
});

/** LAN play on, nobody around. */
export function lanOn(patch: Partial<LanSnapshot> = {}): LanSnapshot {
  return { ...emptyLanSnapshot('Ada', true), state: 'on', fingerprint: '7K2M-9QXD-HA41', port: 47777, addresses: ['192.168.1.20:47777'], discovery: { state: 'searching' }, explainer: FAKE_EXPLAINER, games: 1, ...patch };
}

export function fakeFriend(name: string, patch: Partial<LanFriendView> = {}): LanFriendView {
  return { key: `key-${name}`, name, fingerprint: '7FYA-1V3J-AP3S', online: false, waiting: false, lastSeenAt: null, ...patch };
}

export function fakeSeat(index: number, name: string, patch: Partial<LanSeatView> = {}): LanSeatView {
  return { index, taken: name !== '', name, ready: false, paused: false, away: false, host: index === 0, you: false, rematch: false, liveness: 'ok', pausesLeft: 2, ...patch };
}

/** A two-seat Pond Stones table in the lobby, hosted by the first name. */
export function fakeTable(role: 'host' | 'guest', patch: Partial<LanTableView> = {}): LanTableView {
  return {
    role,
    status: 'seated',
    hostName: role === 'host' ? 'Ada' : 'Bo',
    phase: 'lobby',
    seats: role === 'host' ? [fakeSeat(0, 'Ada', { you: true, ready: true }), fakeSeat(1, 'Bo')] : [fakeSeat(0, 'Bo', { ready: true }), fakeSeat(1, 'Ada', { you: true })],
    game: { id: 'pond-stones', title: 'Pond Stones', options: [{ key: 'pile', label: 'Pile', value: 'medium', values: [{ value: 'small', label: '12' }, { value: 'medium', label: '21' }, { value: 'large', label: '30' }] }] },
    games: [{ id: 'pond-stones', title: 'Pond Stones' }],
    held: false,
    ...patch,
  };
}

/** A fake LAN service showing `initial` (default: LAN play off, explainer unread). */
export function fakeLan(initial: LanSnapshot = { ...emptyLanSnapshot('Ada', false), explainer: FAKE_EXPLAINER, games: 1 }): FakeLan {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const emit = (): void => {
    for (const l of [...listeners]) l();
  };
  const log = (name: string) => (...args: unknown[]): void => void calls.push([name, ...args.map(String)].join(' '));
  return {
    calls,
    set(patch) {
      snapshot = { ...snapshot, ...patch };
      emit();
    },
    clear(...keys) {
      const next: Record<string, unknown> = { ...snapshot };
      for (const key of keys) delete next[key];
      snapshot = next as unknown as LanSnapshot;
      emit();
    },
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setEnabled: log('setEnabled'),
    setName(name) {
      calls.push(`setName ${name}`);
      return undefined;
    },
    markExplained: log('markExplained'),
    refresh: log('refresh'),
    offerCode: log('offerCode'),
    cancelCode: log('cancelCode'),
    pairWith: log('pairWith'),
    connect: log('connect'),
    joinAt: log('joinAt'),
    removeFriend: log('removeFriend'),
    renameFriend: log('renameFriend'),
    hostTable: log('hostTable'),
    joinFriend: log('joinFriend'),
    leaveTable: log('leaveTable'),
    setReady: log('setReady'),
    chooseGame: log('chooseGame'),
    setOption: log('setOption'),
    start: log('start'),
    pause: log('pause'),
    rematch: log('rematch'),
    forfeit: log('forfeit'),
    toLobby: log('toLobby'),
    act: log('act'),
  };
}
