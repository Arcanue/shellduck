/**
 * Who this install is on a LAN, and who its friends are.
 *
 * - `identity.ts`     the Ed25519 key pair in `<home>/identity/ed25519.json` (0600): made on first
 *                     use, kept across restarts, set aside with a message when damaged.
 * - `fingerprint.ts`  the twelve-symbol fingerprint people compare by eye ("7K2M-9QXD-HA41").
 * - `friends.ts`      the friends list in `<home>/friends.json`: pinned public keys with a name,
 *                     added and last-seen times; add, remove, rename.
 * - `names.ts`        `cleanPeerName`: every name from another computer passes through it before it
 *                     is stored or shown.
 * - `files.ts`        set-aside and create-exclusive helpers.
 *
 * The security model for all of `src/net/{identity,pairing,crypto}` is in the header of
 * `src/net/crypto/index.ts`. In short, for this folder:
 * - An identity is a key pair; the private half never leaves the machine, is never printed, and is
 *   used only to sign handshake and pairing transcripts.
 * - A friend is a pinned public key. Only a successful pairing adds one; nothing received from the
 *   network can add a friend, change a pinned key, or rename a friend the player renamed.
 * - Anyone who can read the identity file can be this install to its friends. The file is 0600 in a
 *   0700 directory; that is the whole protection, as for an SSH key without a passphrase.
 */

export { createEphemeralIdentity, IDENTITY_DIR_MODE, IDENTITY_FILE_MODE, IDENTITY_FILE_NAME, IDENTITY_FILE_VERSION, identityFilePath, loadOrCreateIdentity, type Identity, type IdentityFile, type IdentityLoad, type IdentityOptions } from './identity.js';
export { FINGERPRINT_GROUP, FINGERPRINT_SYMBOLS, fingerprintOf, fingerprintsMatch, normalizeFingerprint } from './fingerprint.js';
export { FRIENDS_FILE_VERSION, MAX_FRIENDS, openFriendsStore, SEEN_WRITE_INTERVAL_MS, type AddFriendResult, type Friend, type FriendsFile, type FriendsOpen, type FriendsStore, type FriendsStoreOptions } from './friends.js';
export { cleanPeerName, encodePeerName, PEER_NAME_FALLBACK, PEER_NAME_MAX, PEER_NAME_WIRE_BYTES } from './names.js';
export { fileStamp, setAsideFile, type SetAside } from './files.js';
