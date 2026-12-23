/**
 * The session handshake between two friends: three messages that prove who each side is and agree on
 * fresh keys for the packet cipher.
 *
 * ```
 * initiator (I, the one who calls)                       responder (R)
 *   hello  : nI, build(I), idI, eI, zero padding  ─────►   refuses unless idI is a pinned friend and
 *                                                          the builds match
 *                                                 ◄─────   reply : nI, nR, agreed protocol, build(R),
 *                                                                  idR, eR, sigR, macR
 *   checks idR is the pinned friend it called, sigR, macR
 *   finish : nI, nR, sigI, macI                   ─────►   checks sigI, macI
 *   both: session keys from X25519(eI, eR) and the transcript
 * ```
 *
 * - `idI`, `idR`: the Ed25519 identity keys friends pinned when they paired. `eI`, `eR`: X25519 keys
 *   made for this handshake and wiped after it, so recording the traffic and stealing an identity
 *   key later does not decrypt it (forward secrecy).
 * - **Transcript hash.** `T1 = H(label | hello)`, `T2 = H(T1 | reply without sigR and macR)`,
 *   `T3 = H(T2 | sigR | macR)`, `T4 = H(T3 | sigI | macI)`, with SHA-256.
 * - **Signatures.** `sigR = Ed25519(idR, "…responder signature" | T2)` and `sigI = Ed25519(idI,
 *   "…initiator signature" | T3)`. Each covers both nonces, both ephemeral keys, both identities and
 *   both builds, so a signature made for one handshake is useless in any other, and nobody in the
 *   middle can swap a key or downgrade a version without breaking both signatures.
 * - **Key confirmation.** `PRK = HKDF-Extract(T2, X25519(e, e'))`; `macR = HMAC(K(PRK, "confirm
 *   responder"), T2 | sigR)` and `macI = HMAC(K(PRK, "confirm initiator"), T3 | sigI)` prove each side
 *   holds the shared secret, not just a signing key.
 * - **Keys.** Two traffic secrets (one per direction) and an 8-byte public session id are expanded
 *   from `PRK` and `T4`; `createSessionCipher` takes them from the returned `SessionSecrets`.
 * - **Builds.** Both sides send the transport protocol range they speak, their app version and their
 *   sim-ABI token. No common protocol version, or different sim-ABI tokens, and the responder sends
 *   a `refuse` message that says which and carries its own values, so the caller can tell the player
 *   exactly what to update (`Refusal.text`). The initiator checks the same things again on the
 *   signed reply.
 *
 * What the caller (the transport) does:
 * - Initiator: send `hello` again every 250 ms or so until `receive` answers; after `done`, send the
 *   finish again until a packet from the peer opens (the finish may have been lost).
 * - Responder: one `createHandshakeResponder` serves every caller of an endpoint. A repeated hello
 *   gets the same reply; half-finished attempts expire after `pendingTtlMs`.
 * - A `refuse` is not signed (the responder may not know the caller, and the versions may not even
 *   match): anyone on the network can forge one. Treat it as the answer only if no valid reply
 *   arrives while you keep trying.
 * - Replies are never longer than the hello (it is padded to 320 bytes), so this handshake cannot be
 *   used to aim a larger answer at a spoofed address.
 *
 * Everything a peer sends is parsed strictly and nothing here throws on peer input: a message that
 * is wrong in any way is `ignored` with a reason, and counted.
 */

import { ByteReader, ByteWriter, bytesEqual, concatBytes, toHex, utf8, WireError, wipe } from './bytes.js';
import { constantTimeEqual, CryptoError, ed25519Verify, hkdfExpand, hkdfExtract, hmacSha256, KEY_BYTES, sha256, SIGNATURE_BYTES, systemRandom, x25519, x25519KeyPair, type RandomSource } from './primitives.js';
import {
  agreeProtocol,
  APP_VERSION_MAX,
  classifyNetMessage,
  isAppVersion,
  isSimAbi,
  MESSAGE_HEADER_BYTES,
  messageHeader,
  NET_CRYPTO_SUITE,
  resolveBuild,
  SIM_ABI_MAX,
  type BuildInfo,
  type ResolvedBuild,
} from './protocol.js';
import { makeSessionSecrets, SESSION_ID_BYTES, type SessionSecrets } from './secrets.js';

/** Length of a session hello (padded, so no reply is longer). */
export const SESSION_HELLO_BYTES = 320;
/** Length of each side's handshake nonce. */
export const HANDSHAKE_NONCE_BYTES = 16;
/** How long a responder keeps a half-finished attempt. */
export const HANDSHAKE_PENDING_TTL_MS = 10_000;
/** How many half-finished attempts a responder keeps (the oldest goes first). */
export const HANDSHAKE_MAX_PENDING = 16;

const MAC_BYTES = 32;
const LABEL_TRANSCRIPT = utf8('ducky/hs/v1 transcript');
const LABEL_SIG_RESPONDER = utf8('ducky/hs/v1 responder signature\0');
const LABEL_SIG_INITIATOR = utf8('ducky/hs/v1 initiator signature\0');
const LABEL_CONFIRM_RESPONDER = utf8('ducky/hs/v1 confirm responder');
const LABEL_CONFIRM_INITIATOR = utf8('ducky/hs/v1 confirm initiator');
const LABEL_TRAFFIC_I2R = utf8('ducky/hs/v1 traffic i2r');
const LABEL_TRAFFIC_R2I = utf8('ducky/hs/v1 traffic r2i');
const LABEL_SESSION_ID = utf8('ducky/hs/v1 session id');

/** The part of an identity a handshake needs (src/net/identity's `Identity` fits). */
export interface HandshakeIdentity {
  /** The Ed25519 public key (32 bytes). */
  readonly publicKey: Uint8Array;
  /** An Ed25519 signature of `message`. */
  sign(message: Uint8Array): Uint8Array;
}

/** Why a session was refused. */
export type RefusalCode =
  /** The two builds share no transport protocol version. */
  | 'protocol'
  /** The sim-ABI tokens differ: the games would go out of step. */
  | 'sim-abi'
  /** The responder has not pinned the caller as a friend. */
  | 'not-friends'
  /** The responder cannot take a session now. */
  | 'busy';

const REFUSAL_BYTE: Readonly<Record<RefusalCode, number>> = Object.freeze({ protocol: 1, 'sim-abi': 2, 'not-friends': 3, busy: 4 });
const REFUSAL_OF_BYTE: ReadonlyMap<number, RefusalCode> = new Map((Object.entries(REFUSAL_BYTE) as [RefusalCode, number][]).map(([code, byte]) => [byte, code]));

/** A refusal, ready to show. */
export interface Refusal {
  readonly code: RefusalCode;
  /** One or two plain sentences for the player. Safe to print: built from validated fields only. */
  readonly text: string;
  /** The other side's build, when it sent one. */
  readonly theirs?: ResolvedBuild;
}

/** Why a message was dropped without an answer. */
export type HandshakeIgnoreReason =
  /** Not one of our messages at all. */
  | 'not-ours'
  /** Wrong length, bad field, non-zero padding. */
  | 'malformed'
  /** A message format newer than this build knows. */
  | 'unsupported'
  /** A kind this side does not take, or not in this state. */
  | 'unexpected'
  /** No attempt of ours has these nonces. */
  | 'unknown-attempt'
  /** A second, different hello under a nonce already in use. */
  | 'conflict'
  /** The peer presented our own identity key. */
  | 'self'
  /** The peer's identity is not a pinned friend. */
  | 'not-friends'
  /** A friend answered, but not the one that was called. */
  | 'wrong-identity'
  /** The peer's ephemeral key gives no shared secret. */
  | 'low-order'
  /** The signature does not verify under the pinned key. */
  | 'bad-signature'
  /** The key confirmation does not match. */
  | 'bad-confirmation';

/** Counters of a handshake object. */
export interface HandshakeStats {
  /** Sessions completed. */
  readonly completed: number;
  /** Refusals sent (responder) or received (initiator). */
  readonly refused: number;
  /** Messages dropped, by reason. */
  readonly ignored: Readonly<Partial<Record<HandshakeIgnoreReason, number>>>;
  /** The sum of `ignored`. */
  readonly ignoredTotal: number;
}

/** The peer of a finished handshake. Its key is a pinned friend's and it proved it holds it. */
export interface HandshakePeer {
  readonly publicKey: Uint8Array;
  readonly build: ResolvedBuild;
}

/** A finished handshake. */
export interface HandshakeResult {
  /** For `createSessionCipher`, once. */
  readonly secrets: SessionSecrets;
  /** Eight public bytes naming the session, equal on both sides. */
  readonly sessionId: Uint8Array;
  readonly peer: HandshakePeer;
  /** The transport protocol version both sides speak in this session. */
  readonly protocol: number;
  /** The final transcript hash (public, equal on both sides): bind later messages to this session with it. */
  readonly transcriptHash: Uint8Array;
}

/** What `HandshakeInitiator.receive` decided. */
export type InitiatorStep =
  /** The session is up. Send `send` (the finish), and again until the peer's first packet opens. */
  | { readonly kind: 'done'; readonly send: Uint8Array; readonly result: HandshakeResult }
  /** The same reply arrived again after `done`: the finish was probably lost, send it again. */
  | { readonly kind: 'resend'; readonly send: Uint8Array }
  /**
   * The other side declined. `authenticated` is true when the reason came out of a signed reply (then
   * it is final), false for a bare refuse message, which anyone on the network could have sent.
   */
  | { readonly kind: 'refused'; readonly refusal: Refusal; readonly authenticated: boolean }
  | { readonly kind: 'ignored'; readonly why: HandshakeIgnoreReason };

/** What `HandshakeResponder.receive` decided. */
export type ResponderStep =
  /** Send `send` back to where the message came from. */
  | { readonly kind: 'reply'; readonly send: Uint8Array }
  /** Send `send` (a refusal) back; nothing was started. */
  | { readonly kind: 'refuse'; readonly send: Uint8Array; readonly refusal: Refusal }
  /** A caller finished: the session is up. */
  | { readonly kind: 'done'; readonly result: HandshakeResult }
  | { readonly kind: 'ignored'; readonly why: HandshakeIgnoreReason };

/** Options both roles share. */
export interface HandshakeOptions {
  readonly identity: HandshakeIdentity;
  readonly build: BuildInfo;
  /** True for a pinned friend's identity key (the friends store's `isFriend`). */
  readonly isFriend: (publicKey: Uint8Array) => boolean;
  /** Random bytes (default: the system CSPRNG). */
  readonly random?: RandomSource;
}

/** Options of `createHandshakeInitiator`. */
export interface InitiatorOptions extends HandshakeOptions {
  /** The friend being called. When set, a reply from any other identity is ignored, friend or not. */
  readonly expect?: Uint8Array;
}

/** Options of `createHandshakeResponder`. */
export interface ResponderOptions extends HandshakeOptions {
  /** Return true to turn friends away with a `busy` refusal (already in a match, say). */
  readonly busy?: () => boolean;
  /** Half-finished attempts kept (default HANDSHAKE_MAX_PENDING). */
  readonly maxPending?: number;
  /** How long one is kept (default HANDSHAKE_PENDING_TTL_MS). */
  readonly pendingTtlMs?: number;
}

/** One outgoing handshake attempt. */
export interface HandshakeInitiator {
  /** The hello. Send it, and again while nothing valid comes back. */
  readonly hello: Uint8Array;
  readonly state: 'awaiting-reply' | 'done' | 'refused' | 'closed';
  receive(message: Uint8Array): InitiatorStep;
  /** Gives up: wipes the ephemeral key. */
  close(): void;
  readonly stats: HandshakeStats;
}

/** The answering side of an endpoint: serves every caller. */
export interface HandshakeResponder {
  /** `now` (ms) ages half-finished attempts; default `Date.now()`. */
  receive(message: Uint8Array, now?: number): ResponderStep;
  /** Half-finished attempts held right now. */
  readonly pending: number;
  /** Drops every half-finished attempt. */
  close(): void;
  readonly stats: HandshakeStats;
}

// ─── Text ────────────────────────────────────────────────────────────────────────────────────────

function versionRange(build: { readonly protocol: number; readonly minProtocol: number }): string {
  return build.minProtocol === build.protocol ? `${build.protocol}` : `${build.minProtocol} to ${build.protocol}`;
}

/**
 * The sentence for a refusal. `mine` is this build, `theirs` the other side's when known. Every
 * value that came from the peer passed `isAppVersion` / `isSimAbi` (plain ASCII), so the text is
 * safe to print.
 */
export function describeRefusal(code: RefusalCode, mine: ResolvedBuild, theirs?: ResolvedBuild): string {
  switch (code) {
    case 'protocol':
      return theirs === undefined
        ? 'That computer runs a Ducky Games that cannot talk to this one. Update the older one to play together.'
        : `That computer runs Ducky Games ${theirs.app} (network version ${versionRange(theirs)}); this one runs ${mine.app} (network version ${versionRange(mine)}). They cannot talk to each other: update the older one to play together.`;
    case 'sim-abi':
      return theirs === undefined
        ? 'The games on that computer are a different version, so a match would go out of step. Update both computers to the same Ducky Games.'
        : `The games on that computer are a different version (theirs: ${theirs.app}, ${theirs.simAbi}; yours: ${mine.app}, ${mine.simAbi}), so a match would go out of step. Update both computers to the same Ducky Games.`;
    case 'not-friends':
      return 'That computer does not have you in its friends list. Pair with a code again.';
    case 'busy':
      return 'That player cannot take a game right now. Try again in a moment.';
  }
}

// ─── Wire formats ────────────────────────────────────────────────────────────────────────────────

interface Hello {
  readonly nonce: Uint8Array;
  readonly build: ResolvedBuild;
  readonly identity: Uint8Array;
  readonly ephemeral: Uint8Array;
}

function writeBuild(w: ByteWriter, build: ResolvedBuild): void {
  w.u16(build.protocol).u16(build.minProtocol).var8(utf8(build.app)).var8(utf8(build.simAbi));
}

function ascii(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    if (b < 0x21 || b > 0x7e) throw new WireError('not printable ASCII');
    out += String.fromCharCode(b);
  }
  return out;
}

function readBuild(r: ByteReader): ResolvedBuild {
  const protocol = r.u16();
  const minProtocol = r.u16();
  const app = ascii(r.var8(APP_VERSION_MAX));
  const simAbi = ascii(r.var8(SIM_ABI_MAX));
  if (protocol < 1 || minProtocol < 1 || minProtocol > protocol) throw new WireError('bad protocol range');
  if (!isAppVersion(app) || !isSimAbi(simAbi)) throw new WireError('bad build text');
  return { protocol, minProtocol, app, simAbi };
}

function encodeHello(hello: Hello): Uint8Array {
  const w = new ByteWriter().bytes(messageHeader('session-hello')).bytes(hello.nonce);
  writeBuild(w, hello.build);
  w.bytes(hello.identity).bytes(hello.ephemeral);
  return w.zeros(SESSION_HELLO_BYTES - w.length).finish();
}

function parseHello(message: Uint8Array): Hello {
  if (message.length !== SESSION_HELLO_BYTES) throw new WireError('a hello has a fixed length');
  const r = new ByteReader(message);
  r.take(MESSAGE_HEADER_BYTES);
  const nonce = r.take(HANDSHAKE_NONCE_BYTES);
  const build = readBuild(r);
  const identity = r.take(KEY_BYTES);
  const ephemeral = r.take(KEY_BYTES);
  r.zeros(r.remaining);
  return { nonce, build, identity, ephemeral };
}

interface Reply {
  readonly helloNonce: Uint8Array;
  readonly nonce: Uint8Array;
  readonly agreed: number;
  readonly build: ResolvedBuild;
  readonly identity: Uint8Array;
  readonly ephemeral: Uint8Array;
  /** Everything before the signature: what `T2` covers. */
  readonly core: Uint8Array;
  readonly signature: Uint8Array;
  readonly mac: Uint8Array;
}

function encodeReplyCore(helloNonce: Uint8Array, nonce: Uint8Array, agreed: number, build: ResolvedBuild, identity: Uint8Array, ephemeral: Uint8Array): Uint8Array {
  const w = new ByteWriter().bytes(messageHeader('session-reply')).bytes(helloNonce).bytes(nonce).u16(agreed);
  writeBuild(w, build);
  return w.bytes(identity).bytes(ephemeral).finish();
}

function parseReply(message: Uint8Array): Reply {
  const r = new ByteReader(message);
  r.take(MESSAGE_HEADER_BYTES);
  const helloNonce = r.take(HANDSHAKE_NONCE_BYTES);
  const nonce = r.take(HANDSHAKE_NONCE_BYTES);
  const agreed = r.u16();
  const build = readBuild(r);
  const identity = r.take(KEY_BYTES);
  const ephemeral = r.take(KEY_BYTES);
  const coreLength = message.length - r.remaining;
  const signature = r.take(SIGNATURE_BYTES);
  const mac = r.take(MAC_BYTES);
  r.end();
  return { helloNonce, nonce, agreed, build, identity, ephemeral, core: message.slice(0, coreLength), signature, mac };
}

function encodeFinish(helloNonce: Uint8Array, replyNonce: Uint8Array, signature: Uint8Array, mac: Uint8Array): Uint8Array {
  return new ByteWriter().bytes(messageHeader('session-finish')).bytes(helloNonce).bytes(replyNonce).bytes(signature).bytes(mac).finish();
}

function encodeRefuse(helloNonce: Uint8Array, code: RefusalCode, build: ResolvedBuild): Uint8Array {
  const w = new ByteWriter().bytes(messageHeader('session-refuse')).bytes(helloNonce).u8(REFUSAL_BYTE[code]);
  writeBuild(w, build);
  return w.finish();
}

/** Transcript and key schedule shared by both roles. */
function replyKeys(helloHash: Uint8Array, replyCore: Uint8Array, shared: Uint8Array): { readonly t2: Uint8Array; readonly prk: Uint8Array; readonly confirmResponder: Uint8Array; readonly confirmInitiator: Uint8Array } {
  const t2 = sha256(helloHash, replyCore);
  const prk = hkdfExtract(t2, shared);
  return { t2, prk, confirmResponder: hkdfExpand(prk, LABEL_CONFIRM_RESPONDER, KEY_BYTES), confirmInitiator: hkdfExpand(prk, LABEL_CONFIRM_INITIATOR, KEY_BYTES) };
}

function finishSession(role: 'initiator' | 'responder', prk: Uint8Array, t4: Uint8Array): { readonly secrets: SessionSecrets; readonly sessionId: Uint8Array } {
  const i2r = hkdfExpand(prk, concatBytes(LABEL_TRAFFIC_I2R, t4), KEY_BYTES);
  const r2i = hkdfExpand(prk, concatBytes(LABEL_TRAFFIC_R2I, t4), KEY_BYTES);
  const sessionId = hkdfExpand(prk, concatBytes(LABEL_SESSION_ID, t4), SESSION_ID_BYTES);
  const secrets = makeSessionSecrets(role, sessionId, i2r, r2i);
  wipe(i2r);
  wipe(r2i);
  return { secrets, sessionId };
}

class Counters {
  completed = 0;
  refused = 0;
  readonly #ignored = new Map<HandshakeIgnoreReason, number>();

  ignore<T extends { readonly kind: 'ignored'; readonly why: HandshakeIgnoreReason }>(why: HandshakeIgnoreReason): T {
    this.#ignored.set(why, (this.#ignored.get(why) ?? 0) + 1);
    return { kind: 'ignored', why } as T;
  }

  snapshot(): HandshakeStats {
    let total = 0;
    for (const n of this.#ignored.values()) total += n;
    return Object.freeze({ completed: this.completed, refused: this.refused, ignored: Object.freeze(Object.fromEntries(this.#ignored)), ignoredTotal: total });
  }
}

function checkIdentity(identity: HandshakeIdentity): void {
  if (identity.publicKey.length !== KEY_BYTES) throw new RangeError('an identity public key is 32 bytes');
}

// ─── Initiator ───────────────────────────────────────────────────────────────────────────────────

/** Starts one handshake attempt towards a friend. */
export function createHandshakeInitiator(options: InitiatorOptions): HandshakeInitiator {
  checkIdentity(options.identity);
  const build = resolveBuild(options.build);
  const random = options.random ?? systemRandom;
  const identity = options.identity;
  const nonce = random(HANDSHAKE_NONCE_BYTES);
  const ephemeral = x25519KeyPair(random);
  const hello = encodeHello({ nonce, build, identity: identity.publicKey, ephemeral: ephemeral.publicKey });
  const helloHash = sha256(LABEL_TRANSCRIPT, hello);
  const counters = new Counters();

  let state: HandshakeInitiator['state'] = 'awaiting-reply';
  let acceptedReply: Uint8Array | undefined;
  let finish: Uint8Array | undefined;

  const ignore = (why: HandshakeIgnoreReason): InitiatorStep => counters.ignore(why);

  const onRefuse = (message: Uint8Array): InitiatorStep => {
    let code: RefusalCode | undefined;
    let theirs: ResolvedBuild;
    try {
      const r = new ByteReader(message);
      r.take(MESSAGE_HEADER_BYTES);
      if (!bytesEqual(r.take(HANDSHAKE_NONCE_BYTES), nonce)) return ignore('unknown-attempt');
      code = REFUSAL_OF_BYTE.get(r.u8());
      theirs = readBuild(r);
      r.end();
    } catch {
      return ignore('malformed');
    }
    if (code === undefined) return ignore('malformed');
    if (state !== 'awaiting-reply') return ignore('unexpected');
    counters.refused++;
    return { kind: 'refused', refusal: { code, text: describeRefusal(code, build, theirs), theirs }, authenticated: false };
  };

  const onReply = (message: Uint8Array): InitiatorStep => {
    if (state === 'done') return acceptedReply !== undefined && finish !== undefined && bytesEqual(message, acceptedReply) ? { kind: 'resend', send: finish } : ignore('unexpected');
    if (state !== 'awaiting-reply') return ignore('unexpected');
    let reply: Reply;
    try {
      reply = parseReply(message);
    } catch {
      return ignore('malformed');
    }
    if (!bytesEqual(reply.helloNonce, nonce)) return ignore('unknown-attempt');
    if (bytesEqual(reply.identity, identity.publicKey)) return ignore('self');
    if (options.expect !== undefined && !bytesEqual(reply.identity, options.expect)) return ignore('wrong-identity');
    if (!options.isFriend(reply.identity)) return ignore('not-friends');

    let shared: Uint8Array;
    try {
      shared = x25519(ephemeral.secret, reply.ephemeral);
    } catch (error) {
      if (error instanceof CryptoError) return ignore('low-order');
      throw error;
    }
    const keys = replyKeys(helloHash, reply.core, shared);
    wipe(shared);
    if (!ed25519Verify(reply.identity, concatBytes(LABEL_SIG_RESPONDER, keys.t2), reply.signature)) return ignore('bad-signature');
    if (!constantTimeEqual(hmacSha256(keys.confirmResponder, keys.t2, reply.signature), reply.mac)) return ignore('bad-confirmation');

    // From here the reply is the pinned friend's own word.
    const agreed = agreeProtocol(build, reply.build);
    if (agreed === null || agreed !== reply.agreed) {
      state = 'refused';
      wipe(ephemeral.secret);
      counters.refused++;
      return { kind: 'refused', refusal: { code: 'protocol', text: describeRefusal('protocol', build, reply.build), theirs: reply.build }, authenticated: true };
    }
    if (reply.build.simAbi !== build.simAbi) {
      state = 'refused';
      wipe(ephemeral.secret);
      counters.refused++;
      return { kind: 'refused', refusal: { code: 'sim-abi', text: describeRefusal('sim-abi', build, reply.build), theirs: reply.build }, authenticated: true };
    }

    const t3 = sha256(keys.t2, reply.signature, reply.mac);
    const signature = identity.sign(concatBytes(LABEL_SIG_INITIATOR, t3));
    const mac = hmacSha256(keys.confirmInitiator, t3, signature);
    const t4 = sha256(t3, signature, mac);
    const session = finishSession('initiator', keys.prk, t4);
    wipe(keys.prk);
    wipe(keys.confirmInitiator);
    wipe(keys.confirmResponder);
    wipe(ephemeral.secret);
    state = 'done';
    acceptedReply = message.slice();
    finish = encodeFinish(nonce, reply.nonce, signature, mac);
    counters.completed++;
    return {
      kind: 'done',
      send: finish,
      result: { secrets: session.secrets, sessionId: session.sessionId, peer: { publicKey: reply.identity, build: reply.build }, protocol: agreed, transcriptHash: t4 },
    };
  };

  return {
    hello,
    get state() {
      return state;
    },
    receive(message) {
      const kind = classifyNetMessage(message);
      if (kind === null) return ignore('not-ours');
      if (kind.suite !== NET_CRYPTO_SUITE) return ignore('unsupported');
      if (kind.kind === 'session-refuse') return onRefuse(message);
      if (kind.kind === 'session-reply') return onReply(message);
      return ignore('unexpected');
    },
    close() {
      if (state === 'awaiting-reply') state = 'closed';
      wipe(ephemeral.secret);
    },
    get stats() {
      return counters.snapshot();
    },
  };
}

// ─── Responder ───────────────────────────────────────────────────────────────────────────────────

interface Pending {
  readonly helloHash: Uint8Array;
  readonly reply: Uint8Array;
  readonly replyNonce: Uint8Array;
  readonly peer: HandshakePeer;
  readonly agreed: number;
  readonly prk: Uint8Array;
  readonly confirmInitiator: Uint8Array;
  readonly t3: Uint8Array;
  readonly createdAt: number;
}

/**
 * A refusal for a hello, without a responder: for a transport that must turn a caller away before
 * the handshake sees it. Returns null when `hello` is not a session hello (too short to answer).
 */
export function createRefusal(hello: Uint8Array, code: RefusalCode, build: BuildInfo): Uint8Array | null {
  const kind = classifyNetMessage(hello);
  if (kind === null || kind.kind !== 'session-hello' || hello.length < MESSAGE_HEADER_BYTES + HANDSHAKE_NONCE_BYTES) return null;
  return encodeRefuse(hello.slice(MESSAGE_HEADER_BYTES, MESSAGE_HEADER_BYTES + HANDSHAKE_NONCE_BYTES), code, resolveBuild(build));
}

/** The answering side of an endpoint. */
export function createHandshakeResponder(options: ResponderOptions): HandshakeResponder {
  checkIdentity(options.identity);
  const build = resolveBuild(options.build);
  const random = options.random ?? systemRandom;
  const identity = options.identity;
  const maxPending = options.maxPending ?? HANDSHAKE_MAX_PENDING;
  const ttl = options.pendingTtlMs ?? HANDSHAKE_PENDING_TTL_MS;
  if (!Number.isInteger(maxPending) || maxPending < 1 || maxPending > 1024) throw new RangeError('maxPending must be an integer from 1 to 1024');
  if (!(ttl > 0)) throw new RangeError('pendingTtlMs must be positive');
  const counters = new Counters();
  /** Half-finished attempts by hello nonce (hex), oldest first. */
  const pending = new Map<string, Pending>();

  const ignore = (why: HandshakeIgnoreReason): ResponderStep => counters.ignore(why);

  const drop = (key: string): void => {
    const entry = pending.get(key);
    if (entry === undefined) return;
    wipe(entry.prk);
    wipe(entry.confirmInitiator);
    pending.delete(key);
  };

  const expire = (now: number): void => {
    for (const [key, entry] of pending) if (now - entry.createdAt >= ttl || entry.createdAt > now) drop(key);
  };

  const refuse = (helloNonce: Uint8Array, code: RefusalCode, theirs?: ResolvedBuild): ResponderStep => {
    counters.refused++;
    return { kind: 'refuse', send: encodeRefuse(helloNonce, code, build), refusal: { code, text: describeRefusal(code, build, theirs), ...(theirs !== undefined ? { theirs } : {}) } };
  };

  const onHello = (message: Uint8Array, suite: number, now: number): ResponderStep => {
    if (suite !== NET_CRYPTO_SUITE) {
      // A newer format: the nonce is still where every suite keeps it, so the caller can be told.
      if (suite < NET_CRYPTO_SUITE || message.length < MESSAGE_HEADER_BYTES + HANDSHAKE_NONCE_BYTES) return ignore('unsupported');
      return refuse(message.slice(MESSAGE_HEADER_BYTES, MESSAGE_HEADER_BYTES + HANDSHAKE_NONCE_BYTES), 'protocol');
    }
    let hello: Hello;
    try {
      hello = parseHello(message);
    } catch {
      return ignore('malformed');
    }
    if (bytesEqual(hello.identity, identity.publicKey)) return ignore('self');
    // Strangers learn only that they are strangers.
    if (!options.isFriend(hello.identity)) return refuse(hello.nonce, 'not-friends');
    const agreed = agreeProtocol(build, hello.build);
    if (agreed === null) return refuse(hello.nonce, 'protocol', hello.build);
    if (hello.build.simAbi !== build.simAbi) return refuse(hello.nonce, 'sim-abi', hello.build);
    if (options.busy?.() === true) return refuse(hello.nonce, 'busy', hello.build);

    const key = toHex(hello.nonce);
    const helloHash = sha256(LABEL_TRANSCRIPT, message);
    const known = pending.get(key);
    if (known !== undefined) return bytesEqual(known.helloHash, helloHash) ? { kind: 'reply', send: known.reply } : ignore('conflict');

    const replyNonce = random(HANDSHAKE_NONCE_BYTES);
    const ephemeral = x25519KeyPair(random);
    let shared: Uint8Array;
    try {
      shared = x25519(ephemeral.secret, hello.ephemeral);
    } catch (error) {
      wipe(ephemeral.secret);
      if (error instanceof CryptoError) return ignore('low-order');
      throw error;
    }
    wipe(ephemeral.secret);
    const core = encodeReplyCore(hello.nonce, replyNonce, agreed, build, identity.publicKey, ephemeral.publicKey);
    const keys = replyKeys(helloHash, core, shared);
    wipe(shared);
    const signature = identity.sign(concatBytes(LABEL_SIG_RESPONDER, keys.t2));
    const mac = hmacSha256(keys.confirmResponder, keys.t2, signature);
    wipe(keys.confirmResponder);
    const reply = concatBytes(core, signature, mac);

    while (pending.size >= maxPending) drop(pending.keys().next().value as string);
    pending.set(key, {
      helloHash,
      reply,
      replyNonce,
      peer: { publicKey: hello.identity, build: hello.build },
      agreed,
      prk: keys.prk,
      confirmInitiator: keys.confirmInitiator,
      t3: sha256(keys.t2, signature, mac),
      createdAt: now,
    });
    return { kind: 'reply', send: reply };
  };

  const onFinish = (message: Uint8Array): ResponderStep => {
    let helloNonce: Uint8Array;
    let replyNonce: Uint8Array;
    let signature: Uint8Array;
    let mac: Uint8Array;
    try {
      const r = new ByteReader(message);
      r.take(MESSAGE_HEADER_BYTES);
      helloNonce = r.take(HANDSHAKE_NONCE_BYTES);
      replyNonce = r.take(HANDSHAKE_NONCE_BYTES);
      signature = r.take(SIGNATURE_BYTES);
      mac = r.take(MAC_BYTES);
      r.end();
    } catch {
      return ignore('malformed');
    }
    const key = toHex(helloNonce);
    const entry = pending.get(key);
    if (entry === undefined || !bytesEqual(entry.replyNonce, replyNonce)) return ignore('unknown-attempt');
    // A friend can be removed while its attempt is pending.
    if (!options.isFriend(entry.peer.publicKey)) {
      drop(key);
      return ignore('not-friends');
    }
    if (!ed25519Verify(entry.peer.publicKey, concatBytes(LABEL_SIG_INITIATOR, entry.t3), signature)) return ignore('bad-signature');
    if (!constantTimeEqual(hmacSha256(entry.confirmInitiator, entry.t3, signature), mac)) return ignore('bad-confirmation');

    const t4 = sha256(entry.t3, signature, mac);
    const session = finishSession('responder', entry.prk, t4);
    // The attempt is spent: a repeated finish finds nothing and can never yield the same keys twice.
    drop(key);
    counters.completed++;
    return { kind: 'done', result: { secrets: session.secrets, sessionId: session.sessionId, peer: entry.peer, protocol: entry.agreed, transcriptHash: t4 } };
  };

  return {
    receive(message, now = Date.now()) {
      const kind = classifyNetMessage(message);
      if (kind === null) return ignore('not-ours');
      expire(now);
      if (kind.kind === 'session-hello') return onHello(message, kind.suite, now);
      if (kind.suite !== NET_CRYPTO_SUITE) return ignore('unsupported');
      if (kind.kind === 'session-finish') return onFinish(message);
      return ignore('unexpected');
    },
    get pending() {
      return pending.size;
    },
    close() {
      for (const key of [...pending.keys()]) drop(key);
    },
    get stats() {
      return counters.snapshot();
    },
  };
}
