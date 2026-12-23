/**
 * LAN play as the shell sees it (the Multiplayer section, Settings › LAN play): one snapshot to
 * draw and a handful of commands. The service behind it lives in `src/hub/net` and is the only part
 * of the hub that opens a network socket; with LAN play off it opens none.
 *
 * Everything in a snapshot is ready to print: names passed the peer-name cleaner (no control or
 * escape bytes, at most 24 code points), every other text is this build's own wording, and game
 * titles and option labels are looked up locally from ids. Nothing a peer sent is shown raw.
 */

import type { DuckFace } from '../../engine/contracts/index.js';

/** Where LAN play is. */
export type LanState =
  /** Off in Settings: no socket, no identity read, nothing announced. */
  | 'off'
  | 'starting'
  | 'on'
  /** On in Settings but it could not start: `LanSnapshot.problem` says why and what to do. */
  | 'failed';

/** One friend: a computer paired with a code. */
export interface LanFriendView {
  /** The friend's id for commands (its public key, hex). */
  readonly key: string;
  readonly name: string;
  /** "7K2M-9QXD-HA41": shown beside the name, because names can repeat. */
  readonly fingerprint: string;
  /** A session with the friend is open right now. */
  readonly online: boolean;
  /** What the friend's duck looked like when it was last here, in this run of the hub. Left out: not known. */
  readonly duck?: DuckFace;
  /** Online, but silent for a few seconds. */
  readonly waiting: boolean;
  /** The table the friend hosts, when online and it has one. */
  readonly table?: { readonly open: boolean; readonly seatsTaken: number; readonly seatsTotal: number; readonly playing: boolean; readonly game?: string };
  /** Epoch ms of the last session, or null. */
  readonly lastSeenAt: number | null;
  /** LAN matches against this friend that had a result, from this player's side (left out before the first). */
  readonly record?: { readonly wins: number; readonly losses: number; readonly draws: number };
}

/** A Ducky Games found on the network (it announces a name, a port and a version; never who it is). */
export interface LanNearbyView {
  readonly id: string;
  readonly name: string;
  /** "192.168.1.20:47777", ready to show and to connect to. */
  readonly address: string;
  /** False for another network version: listed, greyed, cannot be joined. */
  readonly compatible: boolean;
  /** Set when a session is open with that computer: it is this friend. */
  readonly friend?: string;
}

/** A seat at the table. */
export interface LanSeatView {
  readonly index: number;
  readonly taken: boolean;
  readonly name: string;
  readonly ready: boolean;
  readonly paused: boolean;
  /** Paused because its player jumped to a session. */
  readonly away: boolean;
  readonly host: boolean;
  readonly you: boolean;
  /** A friend's duck, once it is known. */
  readonly duck?: DuckFace;
  readonly rematch: boolean;
  readonly liveness: 'ok' | 'unstable' | 'waiting';
  /** While silent: how long the table still waits for it, ms. */
  readonly graceLeftMs?: number;
  /** While paused: how long the pause may still last, ms. */
  readonly pauseLeftMs?: number;
  readonly pausesLeft: number;
}

/** One option of the chosen game. */
export interface LanOptionView {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly values: readonly { readonly value: string; readonly label: string }[];
}

/** A running match in words, for tests that need no screen: a few lines and the moves on offer. No page shows it. */
export interface LanPlayView {
  /** One line: whose turn, or what is being waited for. */
  readonly status: string;
  /** The board as plain text lines (at most 76 columns). */
  readonly board: readonly string[];
  /** What the local player can do now. */
  readonly actions: readonly { readonly id: string; readonly label: string; readonly enabled: boolean }[];
}

/** What stands over the picture of a match with a friend: a few words, nothing a player has to read twice. */
export interface LanMatchCard {
  /** 'held': the match waits for somebody. 'end': it is over. */
  readonly kind: 'held' | 'end';
  readonly title: string;
  readonly line?: string;
  /** 'held': how long it still waits, ms. */
  readonly leftMs?: number;
  /** 'end': how it went for this player. */
  readonly outcome?: 'win' | 'loss' | 'draw' | 'none';
}

/** The table this hub hosts or sits at. */
export interface LanTableView {
  readonly role: 'host' | 'guest';
  /** 'joining' until the host answered. */
  readonly status: 'joining' | 'seated';
  readonly hostName: string;
  readonly phase: 'lobby' | 'playing' | 'finished';
  readonly seats: readonly LanSeatView[];
  /** The chosen game. */
  readonly game?: { readonly id: string; readonly title: string; readonly options: readonly LanOptionView[] };
  /** Host: the games the table can play. */
  readonly games: readonly { readonly id: string; readonly title: string }[];
  /** Host, in the lobby: why Start would do nothing, in words; undefined when it would start. */
  readonly startBlock?: string;
  /** The match is held: somebody paused, or a computer went quiet. */
  readonly held: boolean;
  /** Why it is held, in words. */
  readonly heldText?: string;
  /** After a match: how it ended, in words. */
  readonly result?: string;
  /** The same, as the match's own screen says it. */
  readonly end?: LanMatchCard;
  /** The running match of a game that is drawn at the table (Pond Stones). */
  readonly play?: LanPlayView;
}

/** The pairing code flow. */
export interface LanPairingView {
  /** 'offering': this hub shows a code. 'joining': it is trying a typed one. */
  readonly state: 'idle' | 'offering' | 'joining';
  /** While offering: the code as shown, "7K2-M9Q". */
  readonly code?: string;
  /** While offering: how long the code still works, ms (as of the snapshot). */
  readonly expiresInMs?: number;
  /** The last outcome or the current step, in words. */
  readonly text?: string;
  readonly tone?: 'info' | 'success' | 'error';
}

/** Everything the Multiplayer section draws. */
export interface LanSnapshot {
  readonly state: LanState;
  /** While 'failed': why, and what to do. */
  readonly problem?: string;
  /** The name friends see. */
  readonly name: string;
  /** This install's fingerprint, once the identity is loaded. */
  readonly fingerprint?: string;
  /** The UDP port in use. */
  readonly port?: number;
  /** Where a friend can reach this hub: "192.168.1.20:47777", one per network. */
  readonly addresses: readonly string[];
  /** Discovery on the local network: 'off' when it was not started (a test switch, or LAN off). */
  readonly discovery: { readonly state: 'off' | 'searching' | 'active' | 'trouble'; readonly text?: string };
  readonly friends: readonly LanFriendView[];
  readonly nearby: readonly LanNearbyView[];
  readonly pairing: LanPairingView;
  readonly table?: LanTableView;
  /** The latest thing worth a line ("Pip left the table."), newest only. */
  readonly notice?: { readonly text: string; readonly tone: 'info' | 'success' | 'error'; readonly at: number };
  /** The first-time explainer (what is shared, what the system may ask). */
  readonly explainer: { readonly title: string; readonly lines: readonly string[] };
  /** The player has read it. */
  readonly explained: boolean;
  /** Help for when nobody shows up. */
  readonly nobodyHelp: readonly string[];
  /** How many games this build can play over LAN. */
  readonly games: number;
  /** Their ids, while it is on: a game's own page asks. */
  readonly playable?: readonly string[];
  /**
   * Set when a test switch (`DUCKY_LAN_NETSIM`) makes this computer's network worse on purpose
   * (delay, loss): a line that says so, so nobody blames their Wi-Fi.
   */
  readonly testConditions?: string;
}

/**
 * LAN play, for the shell. Every command returns at once; its outcome shows in the next snapshot
 * (`subscribe` fires on every change). A command that makes no sense in the current state does
 * nothing.
 */
export interface LanService {
  snapshot(): LanSnapshot;
  subscribe(listener: () => void): () => void;
  /** Turns LAN play on or off (writes the setting; off closes every socket). */
  setEnabled(on: boolean): void;
  /** Sets the name friends see. Returns a problem in words, or undefined when it was taken. */
  setName(name: string): string | undefined;
  /** The player read the explainer. */
  markExplained(): void;
  /** Looks for players again and retries what failed. */
  refresh(): void;

  /** Shows a new pairing code (ends an earlier one). */
  offerCode(): void;
  cancelCode(): void;
  /** Pairs with the hub at `address` using the code it shows; then connects to it. */
  pairWith(address: string, code: string): void;
  /** Connects to a friend's hub by address (when discovery does not find it). */
  connect(address: string): void;
  /** Connects to a friend's hub by address and takes a seat at the table it hosts. */
  joinAt(address: string): void;
  removeFriend(key: string): void;
  /** An empty name goes back to the friend's own. */
  renameFriend(key: string, name: string): void;

  hostTable(): void;
  /** Joins the table of an online friend. */
  joinFriend(key: string): void;
  /** Leaves the table (a guest) or closes it (the host). */
  leaveTable(): void;
  setReady(ready: boolean): void;
  chooseGame(id: string | undefined): void;
  setOption(key: string, value: string): void;
  start(): void;
  pause(paused: boolean): void;
  rematch(want: boolean): void;
  forfeit(): void;
  /** Host, after a match: back to choosing a game. */
  toLobby(): void;
  /** A move in the running match (`LanPlayView.actions`). */
  act(id: string): void;
}

/** What `LanService.snapshot` returns while LAN play is off and nothing was ever loaded. */
export function emptyLanSnapshot(name: string, explained: boolean): LanSnapshot {
  return { state: 'off', name, addresses: [], discovery: { state: 'off' }, friends: [], nearby: [], pairing: { state: 'idle' }, explainer: { title: '', lines: [] }, explained, nobodyHelp: [], games: 0 };
}
