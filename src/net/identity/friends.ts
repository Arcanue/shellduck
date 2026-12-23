/**
 * The friends list: the identity keys this install has pinned, in `<home>/friends.json` (0600).
 *
 * ```json
 * { "v": 1, "friends": [ { "publicKey": "<64 hex>", "fingerprint": "7K2M-9QXD-HA41", "name": "Sam",
 *     "peerName": "Sam", "renamed": false, "addedAt": 1797782400000, "lastSeenAt": 1797786000000 } ] }
 * ```
 *
 * A friend **is** a public key. Being in this list is what lets a peer open a session without a
 * pairing code (handshake.ts asks `isFriend`), so the list changes only through `add` (after a
 * pairing succeeded), `remove` and `rename`: nothing a peer sends can add an entry or change a key.
 *
 * - **Names are untrusted.** A friend's name came from their computer. It is cleaned with
 *   `cleanPeerName` when it is added, when the peer announces a new one (`noteSeen`), when the
 *   player types one (`rename`) and again when the file is loaded, so the list never holds or
 *   returns text that could carry an escape sequence, whatever is in the file.
 * - **The player's own name for a friend wins.** After `rename`, a new name from the peer is kept
 *   as `peerName` but no longer replaces `name`.
 * - **The fingerprint is always recomputed** from the key; the copy in the file is for people
 *   reading it.
 * - **The file is written atomically** (temp file, fsync, rename) and writes are serialized. The hub
 *   is its only writer (DECISIONS.md). A change whose write fails rejects; the list in memory keeps
 *   it and the next successful write stores it.
 * - **A damaged file is set aside**, not deleted, and the list starts empty with a message; single
 *   bad entries are dropped and counted. A file from a newer Ducky Games is left alone and the
 *   store does not open.
 */

import { FILE_MODE, type AtomicWriter, type DuckyPaths, type VersionedFile } from '../../hub/contracts/home.js';
import { createAtomicWriter, readJsonFile } from '../../hub/home/index.js';
import { bytesEqual, fromHex, isHexOf, toHex } from '../crypto/bytes.js';
import { ed25519PublicKeyProblem } from '../crypto/field25519.js';
import { setAsideFile, type SetAside } from './files.js';
import { fingerprintOf, normalizeFingerprint } from './fingerprint.js';
import { cleanPeerName } from './names.js';

/** The newest friends file version this build reads and the one it writes. */
export const FRIENDS_FILE_VERSION = 1;
/** The most friends a list holds. */
export const MAX_FRIENDS = 128;
/** `noteSeen` writes the file at most this often for one friend, unless their name changed. */
export const SEEN_WRITE_INTERVAL_MS = 60_000;

/** One pinned friend. */
export interface Friend {
  /** The pinned Ed25519 identity key (32 bytes). */
  readonly publicKey: Uint8Array;
  /** "7K2M-9QXD-HA41": shown beside the name, because names can repeat. */
  readonly fingerprint: string;
  /** The name to show (clean, 1 … 24 code points). */
  readonly name: string;
  /** The name the friend's computer last gave (clean). */
  readonly peerName: string;
  /** True once the player renamed this friend: `name` then stays as typed. */
  readonly renamed: boolean;
  /** Epoch ms of the pairing. */
  readonly addedAt: number;
  /** Epoch ms of the last session or sighting, or null. */
  readonly lastSeenAt: number | null;
  /** LAN matches against this friend that had a result, from this player's side. */
  readonly record: FriendTally;
}

/** Wins, losses and draws against one friend. */
export interface FriendTally {
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
}

const NO_GAMES: FriendTally = Object.freeze({ wins: 0, losses: 0, draws: 0 });

/** One friend as stored. */
interface FriendRecord {
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly name: string;
  readonly peerName: string;
  readonly renamed: boolean;
  readonly addedAt: number;
  readonly lastSeenAt: number | null;
  /** Left out while no match has a result (files of earlier builds have none). */
  readonly record?: FriendTally;
}

/** The friends file's content. */
export interface FriendsFile extends VersionedFile {
  readonly v: 1;
  readonly friends: readonly FriendRecord[];
}

/** The outcome of `FriendsStore.add`. */
export type AddFriendResult =
  /** `added` is false when the key was already a friend (its name and last-seen were refreshed). */
  | { readonly ok: true; readonly friend: Friend; readonly added: boolean }
  | { readonly ok: false; readonly reason: 'invalid-key' | 'self' | 'full'; readonly message: string };

/** The friends list of this install. */
export interface FriendsStore {
  readonly path: string;
  /** Every friend, oldest pairing first. */
  list(): readonly Friend[];
  get(publicKey: Uint8Array): Friend | undefined;
  /** By fingerprint, however it was typed. */
  getByFingerprint(fingerprint: string): Friend | undefined;
  /** True for a pinned key. This is what the session handshake asks. */
  isFriend(publicKey: Uint8Array): boolean;
  /** Pins a key after a successful pairing. `name` is the peer's own name for itself (untrusted). */
  add(entry: { readonly publicKey: Uint8Array; readonly name: string }, now: number): Promise<AddFriendResult>;
  /** Unpins a key: that peer needs a new pairing code to connect again. True when it was a friend. */
  remove(publicKey: Uint8Array): Promise<boolean>;
  /** The player's own name for a friend. An empty name goes back to the peer's own. */
  rename(publicKey: Uint8Array, name: string): Promise<Friend | undefined>;
  /** Records a sighting, and the name the peer gives now (untrusted), if any. */
  noteSeen(publicKey: Uint8Array, now: number, peerName?: string): Promise<Friend | undefined>;
  /** Counts a LAN match against this friend, from this player's side. */
  noteResult(publicKey: Uint8Array, outcome: 'win' | 'loss' | 'draw'): Promise<Friend | undefined>;
  /** Resolves when every write queued so far has finished (each change's own promise reports a failed write). */
  flush(): Promise<void>;
}

/** Options of `openFriendsStore`. */
export interface FriendsStoreOptions {
  /** `DuckyPaths` (only `friends` is used). */
  readonly paths: Pick<DuckyPaths, 'friends'>;
  /** This install's own public key: it can never be added as a friend. */
  readonly self?: Uint8Array;
  /** `process.platform` (default the real one). */
  readonly platform?: string;
  /** Epoch ms for set-aside file names (default `Date.now`). */
  readonly now?: () => number;
  /** The atomic writer (default a new one). */
  readonly writer?: AtomicWriter;
}

/** The outcome of `openFriendsStore`. */
export type FriendsOpen =
  | {
      readonly ok: true;
      readonly store: FriendsStore;
      /** Entries of the file that were dropped as unusable. */
      readonly dropped: number;
      /** Set when a damaged file was moved out of the way. */
      readonly setAside?: SetAside;
      /** One plain paragraph for the player when something happened they should know about. */
      readonly message?: string;
    }
  | { readonly ok: false; readonly reason: 'newer-version' | 'io'; readonly path: string; readonly message: string };

function fallbackName(fingerprint: string): string {
  return `Duck ${fingerprint.slice(0, 4)}`;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A stored entry as a Friend, or null when it cannot be used. Every text field is cleaned again. */
function friendFromRecord(value: unknown, self: Uint8Array | undefined): Friend | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Partial<Record<keyof FriendRecord, unknown>>;
  if (!isHexOf(record.publicKey, 32)) return null;
  const publicKey = fromHex(record.publicKey);
  if (ed25519PublicKeyProblem(publicKey) !== null) return null;
  if (self !== undefined && bytesEqual(self, publicKey)) return null;
  const fingerprint = fingerprintOf(publicKey);
  const fallback = fallbackName(fingerprint);
  const peerName = cleanPeerName(typeof record.peerName === 'string' ? record.peerName : typeof record.name === 'string' ? record.name : '', fallback);
  const renamed = record.renamed === true;
  const name = renamed ? cleanPeerName(typeof record.name === 'string' ? record.name : '', peerName) : peerName;
  const lastSeenAt = record.lastSeenAt === null || record.lastSeenAt === undefined ? null : finiteOr(record.lastSeenAt, 0);
  return { publicKey, fingerprint, name, peerName, renamed, addedAt: finiteOr(record.addedAt, 0), lastSeenAt, record: tallyOf(record.record) };
}

/** A stored tally, each count a whole number from 0 (anything else counts as 0). */
function tallyOf(value: unknown): FriendTally {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return NO_GAMES;
  const t = value as Partial<Record<keyof FriendTally, unknown>>;
  const count = (n: unknown): number => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? Math.min(n, 1_000_000) : 0);
  return { wins: count(t.wins), losses: count(t.losses), draws: count(t.draws) };
}

function toRecord(friend: Friend): FriendRecord {
  return {
    publicKey: toHex(friend.publicKey),
    fingerprint: friend.fingerprint,
    name: friend.name,
    peerName: friend.peerName,
    renamed: friend.renamed,
    addedAt: friend.addedAt,
    lastSeenAt: friend.lastSeenAt,
    ...(friend.record.wins + friend.record.losses + friend.record.draws > 0 ? { record: { ...friend.record } } : {}),
  };
}

/**
 * Opens the friends list, creating nothing until the first change. Never throws.
 */
export async function openFriendsStore(options: FriendsStoreOptions): Promise<FriendsOpen> {
  const path = options.paths.friends;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? Date.now;
  const writer = options.writer ?? createAtomicWriter({ platform });
  const self = options.self;

  /** Keyed by public key hex; Map keeps insertion order (oldest pairing first). */
  const friends = new Map<string, Friend>();
  let dropped = 0;
  let setAside: SetAside | undefined;

  const read = await readJsonFile(path);
  if (read.ok) {
    const value = read.value as { readonly v?: unknown; readonly friends?: unknown } | null;
    const version = value !== null && typeof value === 'object' && !Array.isArray(value) ? value.v : undefined;
    if (typeof version === 'number' && Number.isInteger(version) && version > FRIENDS_FILE_VERSION) {
      return {
        ok: false,
        reason: 'newer-version',
        path,
        message: `The friends list was written by a newer Ducky Games (version ${version} of the file; this build reads version ${FRIENDS_FILE_VERSION}). It was left untouched. Update Ducky Games to see your friends.`,
      };
    }
    if (version !== FRIENDS_FILE_VERSION || value === null || !Array.isArray(value.friends)) {
      const moved = await setAsideFile(path, now(), platform);
      if (moved === null) return { ok: false, reason: 'io', path, message: `The friends list ${path} is damaged and could not be moved out of the way. Friends is off until it is removed or repaired.` };
      setAside = { path: moved, reason: 'it does not hold a friends list' };
    } else {
      const sorted: Friend[] = [];
      for (const entry of value.friends as readonly unknown[]) {
        const friend = friendFromRecord(entry, self);
        if (friend === null || sorted.some((f) => bytesEqual(f.publicKey, friend.publicKey)) || sorted.length >= MAX_FRIENDS) dropped++;
        else sorted.push(friend);
      }
      for (const friend of sorted) friends.set(toHex(friend.publicKey), friend);
    }
  } else if (read.reason !== 'missing') {
    const moved = await setAsideFile(path, now(), platform);
    if (moved === null) return { ok: false, reason: 'io', path, message: `The friends list ${path} cannot be read and could not be moved out of the way. Friends is off until it is removed or repaired.` };
    setAside = { path: moved, reason: read.reason === 'bad-json' ? 'it is not valid JSON' : read.reason === 'too-large' ? 'it is too large' : 'it cannot be read' };
  }

  let queue: Promise<void> = Promise.resolve();
  /**
   * Queues a write of the list as it is now, after every earlier one. The returned promise rejects
   * if that write fails; the list in memory keeps the change and the next write stores it.
   */
  const save = (): Promise<void> => {
    const file: FriendsFile = { v: 1, friends: [...friends.values()].map(toRecord) };
    const write = queue.then(() => writer.writeJson(path, file, { mode: FILE_MODE }));
    queue = write.catch(() => undefined);
    return write;
  };
  const lastSeenWritten = new Map<string, number>();

  const store: FriendsStore = {
    path,
    list: () => [...friends.values()],
    get: (publicKey) => friends.get(toHex(publicKey)),
    getByFingerprint(fingerprint) {
      const wanted = normalizeFingerprint(fingerprint);
      if (wanted === null) return undefined;
      for (const friend of friends.values()) if (friend.fingerprint === wanted) return friend;
      return undefined;
    },
    isFriend: (publicKey) => publicKey.length === 32 && friends.has(toHex(publicKey)),

    async add(entry, at) {
      const problem = ed25519PublicKeyProblem(entry.publicKey);
      if (problem !== null) return { ok: false, reason: 'invalid-key', message: `That identity key cannot be used: it ${problem}.` };
      if (self !== undefined && bytesEqual(self, entry.publicKey)) return { ok: false, reason: 'self', message: 'That is this computer. You cannot add yourself as a friend.' };
      const key = toHex(entry.publicKey);
      const fingerprint = fingerprintOf(entry.publicKey);
      const peerName = cleanPeerName(entry.name, fallbackName(fingerprint));
      const known = friends.get(key);
      if (known === undefined && friends.size >= MAX_FRIENDS) {
        return { ok: false, reason: 'full', message: `The friends list is full (${MAX_FRIENDS}). Remove a friend to add another.` };
      }
      const friend: Friend =
        known === undefined
          ? { publicKey: entry.publicKey.slice(), fingerprint, name: peerName, peerName, renamed: false, addedAt: at, lastSeenAt: at, record: NO_GAMES }
          : { ...known, peerName, name: known.renamed ? known.name : peerName, lastSeenAt: at };
      friends.set(key, friend);
      lastSeenWritten.set(key, at);
      await save();
      return { ok: true, friend, added: known === undefined };
    },

    async remove(publicKey) {
      const key = toHex(publicKey);
      if (!friends.delete(key)) return false;
      lastSeenWritten.delete(key);
      await save();
      return true;
    },

    async rename(publicKey, name) {
      const key = toHex(publicKey);
      const known = friends.get(key);
      if (known === undefined) return undefined;
      // What the player typed is cleaned like any other name; nothing visible means "their own name again".
      const typed = cleanPeerName(name, '');
      const friend: Friend = typed === '' ? { ...known, name: known.peerName, renamed: false } : { ...known, name: typed, renamed: true };
      friends.set(key, friend);
      await save();
      return friend;
    },

    async noteSeen(publicKey, at, peerName) {
      const key = toHex(publicKey);
      const known = friends.get(key);
      if (known === undefined) return undefined;
      const announced = peerName === undefined ? known.peerName : cleanPeerName(peerName, known.peerName);
      const friend: Friend = { ...known, peerName: announced, name: known.renamed ? known.name : announced, lastSeenAt: Math.max(at, known.lastSeenAt ?? at) };
      friends.set(key, friend);
      const nameChanged = announced !== known.peerName;
      const written = lastSeenWritten.get(key);
      if (nameChanged || written === undefined || at - written >= SEEN_WRITE_INTERVAL_MS) {
        lastSeenWritten.set(key, at);
        await save();
      }
      return friend;
    },

    async noteResult(publicKey, outcome) {
      const key = toHex(publicKey);
      const known = friends.get(key);
      if (known === undefined) return undefined;
      const t = known.record;
      const record: FriendTally = { wins: t.wins + (outcome === 'win' ? 1 : 0), losses: t.losses + (outcome === 'loss' ? 1 : 0), draws: t.draws + (outcome === 'draw' ? 1 : 0) };
      const friend: Friend = { ...known, record };
      friends.set(key, friend);
      await save();
      return friend;
    },

    async flush() {
      await queue;
    },
  };

  const message =
    setAside !== undefined
      ? `The friends list could not be used (${setAside.reason}), so it starts empty. Pair with your friends again. The old file was kept as ${setAside.path}.`
      : undefined;
  return { ok: true, store, dropped, ...(setAside !== undefined ? { setAside } : {}), ...(message !== undefined ? { message } : {}) };
}
