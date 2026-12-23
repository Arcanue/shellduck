/**
 * The four pairing messages and the keys behind them. host.ts and joiner.ts are the two state
 * machines; everything both must agree on, byte for byte, is here.
 *
 * ```
 * joiner → host   pair-hello    header | sid(16) | Ya(32) | zeros                  263 bytes
 * host → joiner   pair-reply    header | sid(16) | Yb(32) | boxH(209)              263 bytes
 * joiner → host   pair-confirm  header | sid(16) | boxJ(209)                       231 bytes
 * host → joiner   pair-done     header | sid(16) | boxD(16)                         38 bytes
 *
 * header = "DUCK" | kind | suite                    (../crypto/protocol.ts)
 * card   = identity key(32) | signature(64) | name length(1) | name, zero padded to 96      193 bytes
 * ```
 *
 * `sid` is 16 random bytes from the joiner that name the attempt. Ya, Yb and K come from pake.ts.
 *
 * ```
 * TH   = SHA-256("ducky/pair/v1 transcript" | pair-hello | header(pair-reply) | sid | Yb)
 * PRK  = HKDF-Extract(salt = TH, ikm = K)
 * kH, kJ, kD = HKDF-Expand(PRK, "ducky/pair/v1 host box" / "… joiner box" / "… done", 32)
 * kL   = HKDF-Expand(PRK, "ducky/pair/v1 link", 32)
 *
 * sigH = Ed25519(host identity,   "ducky/pair/v1 host signature\0"   | TH)
 * boxH = AES-256-GCM(kH, nonce 0, card(host),   aad = TH)
 * TH2  = SHA-256(TH | boxH)
 * sigJ = Ed25519(joiner identity, "ducky/pair/v1 joiner signature\0" | TH2)
 * boxJ = AES-256-GCM(kJ, nonce 0, card(joiner), aad = TH2)
 * TH3  = SHA-256(TH2 | boxJ)
 * boxD = AES-256-GCM(kD, nonce 0, empty,        aad = TH3)
 *
 * PRKL = HKDF-Extract(salt = TH3, ikm = kL)
 * j2h, h2j = HKDF-Expand(PRKL, "ducky/pair/v1 link joiner to host" / "… host to joiner", 32)
 * link id  = HKDF-Expand(PRKL, "ducky/pair/v1 link id", 8)
 * ```
 *
 * j2h and h2j key the packet cipher (../crypto/cipher.ts) of the connection that carried the
 * pairing (`pairingLinkSecrets`), so even that connection never carries a byte in the clear after
 * its last pairing message. They depend on TH3, so only the two ends of this exact run have them.
 *
 * Why each part is there:
 * - **Three keys, each used for exactly one message**, so the fixed all-zero nonce never repeats
 *   under a key. The keys depend on K, which only someone with the code can compute (pake.ts), so a
 *   box that opens is proof the other end knows the code: boxH proves it for the host, boxJ for the
 *   joiner, and boxD tells the joiner the host accepted its confirm.
 * - **The transcript hash is the salt and the associated data**, so the keys and every box are
 *   bound to these exact messages: a changed, replayed or re-ordered message makes the next box
 *   fail to open.
 * - **The card is inside the box**, so the identity key and the name of each side are seen only by
 *   someone who knows the code, and cannot be swapped by anyone else.
 * - **The signature** proves the sender holds the private half of the identity key it presents (a
 *   person who knows the code cannot register someone else's public key as theirs), and it signs
 *   the transcript, so it is worth nothing in any other run. Its label differs from the session
 *   handshake's labels, so a signature made here can never be passed off there.
 * - **The hello is padded to the size of the reply**, so a forged source address cannot make a host
 *   send more bytes than it received.
 * - **Every message has one fixed length**; anything else is dropped before any cryptography runs.
 *
 * The name in a card is whatever the other computer chose: `openCard` hands it out only after
 * `cleanPeerName`.
 */

import { ByteReader, ByteWriter, bytesEqual, concatBytes, utf8, wipe, WireError } from '../crypto/bytes.js';
import { ed25519PublicKeyProblem } from '../crypto/field25519.js';
import { aesGcmOpen, aesGcmSeal, ed25519Verify, hkdfExpand, hkdfExtract, KEY_BYTES, NONCE_BYTES, sha256, SIGNATURE_BYTES, TAG_BYTES } from '../crypto/primitives.js';
import { classifyNetMessage, MESSAGE_HEADER_BYTES, messageHeader, NET_CRYPTO_SUITE, type NetMessageKind } from '../crypto/protocol.js';
import { makeSessionSecrets, SESSION_ID_BYTES, type SessionSecrets } from '../crypto/secrets.js';
import { fingerprintOf } from '../identity/fingerprint.js';
import { cleanPeerName, encodePeerName, PEER_NAME_WIRE_BYTES } from '../identity/names.js';

/** Bytes of the attempt id the joiner picks. */
export const PAIR_SID_BYTES = 16;
/** Identity key, signature, name length, padded name. */
export const PAIR_CARD_BYTES = KEY_BYTES + SIGNATURE_BYTES + 1 + PEER_NAME_WIRE_BYTES;
/** A sealed card. */
export const PAIR_BOX_BYTES = PAIR_CARD_BYTES + TAG_BYTES;
/** Length of a pair-reply. */
export const PAIR_REPLY_BYTES = MESSAGE_HEADER_BYTES + PAIR_SID_BYTES + KEY_BYTES + PAIR_BOX_BYTES;
/** Length of a pair-hello: padded to the reply's length. */
export const PAIR_HELLO_BYTES = PAIR_REPLY_BYTES;
/** Length of a pair-confirm. */
export const PAIR_CONFIRM_BYTES = MESSAGE_HEADER_BYTES + PAIR_SID_BYTES + PAIR_BOX_BYTES;
/** Length of a pair-done. */
export const PAIR_DONE_BYTES = MESSAGE_HEADER_BYTES + PAIR_SID_BYTES + TAG_BYTES;

const TRANSCRIPT_LABEL = utf8('ducky/pair/v1 transcript');
const HOST_KEY_LABEL = utf8('ducky/pair/v1 host box');
const JOINER_KEY_LABEL = utf8('ducky/pair/v1 joiner box');
const DONE_KEY_LABEL = utf8('ducky/pair/v1 done');
const LINK_KEY_LABEL = utf8('ducky/pair/v1 link');
const LINK_J2H_LABEL = utf8('ducky/pair/v1 link joiner to host');
const LINK_H2J_LABEL = utf8('ducky/pair/v1 link host to joiner');
const LINK_ID_LABEL = utf8('ducky/pair/v1 link id');
const HOST_SIGNATURE_LABEL = utf8('ducky/pair/v1 host signature\0');
const JOINER_SIGNATURE_LABEL = utf8('ducky/pair/v1 joiner signature\0');
/** Each key seals one message, so its nonce is fixed. */
const ZERO_NONCE = new Uint8Array(NONCE_BYTES);
const EMPTY = new Uint8Array(0);

/** The side of a pairing: the host shows the code, the joiner types it. */
export type PairingSide = 'host' | 'joiner';

/** What pairing needs of this install's identity (identity.ts's `Identity` fits). */
export interface PairingIdentity {
  /** The Ed25519 public key (32 bytes). */
  readonly publicKey: Uint8Array;
  /** An Ed25519 signature of `message`. */
  sign(message: Uint8Array): Uint8Array;
}

/** The other computer, as learnt from a pairing that worked. Pass it to `FriendsStore.add`. */
export interface PairedPeer {
  /** Its Ed25519 identity key (32 bytes, checked). */
  readonly publicKey: Uint8Array;
  /** "7K2M-9QXD-HA41": the two people can compare it aloud if they want more than the code. */
  readonly fingerprint: string;
  /** The name it gave itself, cleaned for display. */
  readonly name: string;
}

// ─── messages ────────────────────────────────────────────────────────────────────────────────────

/** True when `message` has the length, magic, kind and suite of a `kind` message. */
function isMessage(message: Uint8Array, kind: NetMessageKind, length: number): boolean {
  if (message.length !== length) return false;
  const seen = classifyNetMessage(message);
  return seen !== null && seen.kind === kind && seen.suite === NET_CRYPTO_SUITE;
}

/** A pair-hello for attempt `sid` with the joiner's share. */
export function encodeHello(sid: Uint8Array, share: Uint8Array): Uint8Array {
  const out = new ByteWriter().bytes(messageHeader('pair-hello')).bytes(sid).bytes(share);
  return out.zeros(PAIR_HELLO_BYTES - out.length).finish();
}

/** The fields of a pair-hello, or null when it is not a well-formed one. */
export function parseHello(message: Uint8Array): { readonly sid: Uint8Array; readonly share: Uint8Array } | null {
  if (!isMessage(message, 'pair-hello', PAIR_HELLO_BYTES)) return null;
  try {
    const reader = new ByteReader(message.subarray(MESSAGE_HEADER_BYTES));
    const sid = reader.take(PAIR_SID_BYTES);
    const share = reader.take(KEY_BYTES);
    reader.zeros(reader.remaining);
    return { sid, share };
  } catch (error) {
    if (error instanceof WireError) return null;
    throw error;
  }
}

/** A pair-reply. */
export function encodeReply(sid: Uint8Array, share: Uint8Array, box: Uint8Array): Uint8Array {
  return concatBytes(messageHeader('pair-reply'), sid, share, box);
}

/** The fields of a pair-reply, or null. */
export function parseReply(message: Uint8Array): { readonly sid: Uint8Array; readonly share: Uint8Array; readonly box: Uint8Array } | null {
  if (!isMessage(message, 'pair-reply', PAIR_REPLY_BYTES)) return null;
  const at = MESSAGE_HEADER_BYTES;
  return { sid: message.slice(at, at + PAIR_SID_BYTES), share: message.slice(at + PAIR_SID_BYTES, at + PAIR_SID_BYTES + KEY_BYTES), box: message.slice(at + PAIR_SID_BYTES + KEY_BYTES) };
}

/** A pair-confirm. */
export function encodeConfirm(sid: Uint8Array, box: Uint8Array): Uint8Array {
  return concatBytes(messageHeader('pair-confirm'), sid, box);
}

/** The fields of a pair-confirm, or null. */
export function parseConfirm(message: Uint8Array): { readonly sid: Uint8Array; readonly box: Uint8Array } | null {
  if (!isMessage(message, 'pair-confirm', PAIR_CONFIRM_BYTES)) return null;
  const at = MESSAGE_HEADER_BYTES;
  return { sid: message.slice(at, at + PAIR_SID_BYTES), box: message.slice(at + PAIR_SID_BYTES) };
}

/** A pair-done. */
export function encodeDone(sid: Uint8Array, box: Uint8Array): Uint8Array {
  return concatBytes(messageHeader('pair-done'), sid, box);
}

/** The fields of a pair-done, or null. */
export function parseDone(message: Uint8Array): { readonly sid: Uint8Array; readonly box: Uint8Array } | null {
  if (!isMessage(message, 'pair-done', PAIR_DONE_BYTES)) return null;
  const at = MESSAGE_HEADER_BYTES;
  return { sid: message.slice(at, at + PAIR_SID_BYTES), box: message.slice(at + PAIR_SID_BYTES) };
}

// ─── keys ────────────────────────────────────────────────────────────────────────────────────────

/** The keys of one attempt. Secret: never logged, wiped with `wipeKeys` when the attempt ends. */
export interface PairingKeys {
  /** TH: the transcript up to the host's share. Not secret. */
  readonly transcript: Uint8Array;
  readonly hostKey: Uint8Array;
  readonly joinerKey: Uint8Array;
  readonly doneKey: Uint8Array;
  /** Keys the paired connection's packet cipher, together with TH3 (`pairingLinkSecrets`). */
  readonly linkKey: Uint8Array;
}

/**
 * The keys of an attempt from its hello (the whole message as sent), the host's share and the
 * shared secret K. `shared` is wiped.
 */
export function derivePairingKeys(hello: Uint8Array, sid: Uint8Array, hostShare: Uint8Array, shared: Uint8Array): PairingKeys {
  const transcript = sha256(TRANSCRIPT_LABEL, hello, messageHeader('pair-reply'), sid, hostShare);
  const prk = hkdfExtract(transcript, shared);
  wipe(shared);
  const keys: PairingKeys = {
    transcript,
    hostKey: hkdfExpand(prk, HOST_KEY_LABEL, KEY_BYTES),
    joinerKey: hkdfExpand(prk, JOINER_KEY_LABEL, KEY_BYTES),
    doneKey: hkdfExpand(prk, DONE_KEY_LABEL, KEY_BYTES),
    linkKey: hkdfExpand(prk, LINK_KEY_LABEL, KEY_BYTES),
  };
  wipe(prk);
  return keys;
}

/** Overwrites the secret keys of an attempt. */
export function wipeKeys(keys: PairingKeys): void {
  wipe(keys.hostKey);
  wipe(keys.joinerKey);
  wipe(keys.doneKey);
  wipe(keys.linkKey);
}

/**
 * The packet cipher's secrets for the connection that carried a pairing, from the attempt's link
 * key and TH3 (the transcript after the joiner's box). The joiner is the initiator. Nothing secret
 * is kept: `linkKey` is not wiped here (the caller owns it), the derived arrays are.
 */
export function pairingLinkSecrets(side: PairingSide, linkKey: Uint8Array, transcript: Uint8Array): SessionSecrets {
  const prk = hkdfExtract(transcript, linkKey);
  const j2h = hkdfExpand(prk, LINK_J2H_LABEL, KEY_BYTES);
  const h2j = hkdfExpand(prk, LINK_H2J_LABEL, KEY_BYTES);
  const id = hkdfExpand(prk, LINK_ID_LABEL, SESSION_ID_BYTES);
  wipe(prk);
  const secrets = makeSessionSecrets(side === 'joiner' ? 'initiator' : 'responder', id, j2h, h2j);
  wipe(j2h);
  wipe(h2j);
  return secrets;
}

/** TH2 (after the host's box) or TH3 (after the joiner's box). */
export function extendTranscript(transcript: Uint8Array, box: Uint8Array): Uint8Array {
  return sha256(transcript, box);
}

// ─── cards ───────────────────────────────────────────────────────────────────────────────────────

/** `side`'s sealed card: its identity key, its signature of `transcript`, its name. */
export function sealCard(side: PairingSide, key: Uint8Array, transcript: Uint8Array, identity: PairingIdentity, name: string): Uint8Array {
  const signature = identity.sign(concatBytes(side === 'host' ? HOST_SIGNATURE_LABEL : JOINER_SIGNATURE_LABEL, transcript));
  if (identity.publicKey.length !== KEY_BYTES || signature.length !== SIGNATURE_BYTES) throw new TypeError('the identity did not give a 32-byte key and a 64-byte signature');
  const nameBytes = encodePeerName(name);
  const card = new ByteWriter().bytes(identity.publicKey).bytes(signature).var8(nameBytes).zeros(PEER_NAME_WIRE_BYTES - nameBytes.length).finish();
  return aesGcmSeal(key, ZERO_NONCE, card, transcript);
}

/** Why a card was not accepted. */
export type CardProblem =
  /** The box did not open: the other end does not have the same code, or the message was changed. */
  | 'no-match'
  /** The box opened (the sender knows the code) but what is inside is not a usable identity. */
  | 'bad-card'
  /** The identity in the card is this install's own. */
  | 'self'
  /** The sender does not hold the private half of the identity key it presented. */
  | 'bad-signature';

/**
 * Opens `side`'s sealed card and checks everything in it. Returns the peer, or what was wrong.
 * `self` is this install's own identity key.
 */
export function openCard(side: PairingSide, key: Uint8Array, transcript: Uint8Array, box: Uint8Array, self: Uint8Array): PairedPeer | CardProblem {
  const card = aesGcmOpen(key, ZERO_NONCE, box, transcript);
  if (card === null) return 'no-match';
  let publicKey: Uint8Array;
  let signature: Uint8Array;
  let nameBytes: Uint8Array;
  try {
    const reader = new ByteReader(card);
    publicKey = reader.take(KEY_BYTES);
    signature = reader.take(SIGNATURE_BYTES);
    nameBytes = reader.var8(PEER_NAME_WIRE_BYTES);
    reader.zeros(PEER_NAME_WIRE_BYTES - nameBytes.length);
    reader.end();
  } catch (error) {
    if (error instanceof WireError) return 'bad-card';
    throw error;
  }
  if (ed25519PublicKeyProblem(publicKey) !== null) return 'bad-card';
  if (bytesEqual(publicKey, self)) return 'self';
  if (!ed25519Verify(publicKey, concatBytes(side === 'host' ? HOST_SIGNATURE_LABEL : JOINER_SIGNATURE_LABEL, transcript), signature)) return 'bad-signature';
  return { publicKey, fingerprint: fingerprintOf(publicKey), name: cleanPeerName(nameBytes) };
}

/** The host's last word: an empty box under the done key. */
export function sealDone(key: Uint8Array, transcript: Uint8Array): Uint8Array {
  return aesGcmSeal(key, ZERO_NONCE, EMPTY, transcript);
}

/** True when `box` is the host's done for this transcript. */
export function openDone(key: Uint8Array, transcript: Uint8Array, box: Uint8Array): boolean {
  return aesGcmOpen(key, ZERO_NONCE, box, transcript) !== null;
}
