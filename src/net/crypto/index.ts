/**
 * LAN security for Ducky Games: who an install is, how two installs become friends, and how
 * friends talk. Three folders, one model.
 *
 * - `src/net/identity`  one Ed25519 key pair per install (`identity/ed25519.json`, 0600), its
 *                       fingerprint, the friends list (pinned public keys), name cleaning.
 * - `src/net/pairing`   two installs become friends with a six-symbol code read aloud: a
 *                       password-authenticated key exchange, then each pins the other's key.
 * - `src/net/crypto`    (this folder) the primitives, the friend handshake, the packet cipher.
 *
 * Everything is built on `node:crypto` alone (primitives.ts lists each use and its test vectors)
 * plus Elligator 2 and Ed25519 key validation in field25519.ts. No dependency, no native code.
 *
 * ```
 * primitives.ts   SHA-256/512, HMAC, HKDF, X25519, Ed25519, AES-256-GCM, with known-answer tests
 * handshake.ts    friends prove who they are and agree on keys: three messages, both roles
 * cipher.ts       AES-256-GCM per packet: per-direction keys, counter nonces, replay window, rekey
 * protocol.ts     message header, build facts (protocol version, sim ABI) both ends compare
 * link.ts         the handshake and the cipher in the shape the transport's seam asks for
 * secrets.ts      session keys as an opaque object that cannot be printed or used twice
 * field25519.ts   Elligator 2 (pairing), Ed25519 public-key validation (friends)
 * crockford.ts    the alphabet of codes and fingerprints
 * bytes.ts        hex, byte readers and writers
 * testing.ts      seeded randomness, a manual clock, ready-made peers (tests only)
 * ```
 *
 * # Security model
 *
 * **The attacker** is anyone on the same network: another laptop on the Wi-Fi, or whoever runs the
 * access point. Assume they can read, drop, delay, repeat, change and invent any packet, including
 * standing between the two computers. They do not control either computer and cannot read its
 * files. Someone who can (malware, another person at the keyboard) is covered under "Limits".
 *
 * ## Before pairing: two installs that are not friends yet
 *
 * The only thing shared is a six-symbol code (30 bits) one person reads to the other. It works for
 * 5 minutes, for one pairing, and for 5 tries; the host allows 20 tries in any 10 minutes whatever
 * the number of codes.
 *
 * The attacker **can**:
 * - see that a pairing is being tried, between which addresses, and when (message kinds and sizes
 *   are in the clear);
 * - stop it: drop the packets, or use up the code's tries and the host's attempt budget with
 *   hellos of their own. The host then says there were too many tries; nothing is compromised;
 * - guess. Every hello is one guess at the code (pairing/pake.ts), so one code gives at most 5
 *   chances in 2³⁰ (about 1 in 200 million), and a host that keeps making new codes all day gives
 *   at most 2880 (about 3 in a million). A right guess pairs the attacker as a friend under a name
 *   of their choosing. The player then sees a friend they did not expect, with a fingerprint that
 *   is not their friend's, and can remove it;
 * - answer a joiner in the host's place: again exactly one guess per attempt, and a wrong one
 *   only makes the joiner see "That code did not work";
 * - use a code they overheard or read off the screen, if they are faster than the friend. The code
 *   is single use, so the friend's own attempt then fails, which is the sign something is wrong.
 *   Reading the code aloud in a room is as safe as the room.
 *
 * The attacker **cannot**:
 * - work out the code from anything they record or take part in. No message can be tested against
 *   a list of codes afterwards; this is what the key exchange is for, and why pairing does not use
 *   a plain hash or MAC of the code;
 * - learn the identity keys or names the two sides exchange (they travel sealed under a key only
 *   a holder of the code can compute), or swap either for their own;
 * - make either side pin a key whose private half the presenter does not hold (each card carries a
 *   signature over the pairing transcript);
 * - reuse anything from an earlier pairing (every key depends on this attempt's random values);
 * - tell a wrong code from an expired one, a used one, a cancelled one, a throttled host, or a
 *   host with no code on offer: every hello gets a reply of the same shape, replies to bad codes
 *   are decoys computed the same way as real ones, and the same hello gets the same bytes however
 *   the code's state changes in between (pairing/host.ts). One exception, at a cost: by flooding a
 *   host with thousands of hellos they can notice the moment a code goes live. That tells them
 *   when to spend their few guesses, not whether a guess was right;
 * - make a host do unbounded work or keep unbounded state (fixed message sizes, a per-second cap
 *   on hellos, at most 5 attempts held), or use it to amplify traffic (a hello is as large as its
 *   reply).
 * - read, change, replay or inject anything on the connection that carried a pairing once it is
 *   done: its packets go through the same AES-256-GCM cipher as a friend session, keyed from the
 *   pairing's own transcript (pairing/messages.ts, `pairingLinkSecrets`).
 *
 * ## After pairing: two friends
 *
 * Each side has pinned the other's Ed25519 public key. Every session starts with a handshake
 * (handshake.ts): fresh X25519 keys on both sides, both identities sign a hash of everything sent,
 * and the traffic keys come out of that exchange. Then every packet is sealed with AES-256-GCM
 * (cipher.ts).
 *
 * The attacker **can**:
 * - see that two installs talk, when, and how much: packet sizes and timing are not hidden, and
 *   they tell a lot about what is being played;
 * - see both identity public keys and the build facts (app version, sim ABI) in the handshake,
 *   which are sent in the clear. An install can therefore be recognised again on another network
 *   by its key. Names are not sent in the handshake;
 * - stop or degrade the session: drop, delay or reorder packets until a game stalls or the
 *   connection times out. Nothing in these layers can prevent that;
 * - send a hello naming any public key and learn from the answer whether that key is on the
 *   responder's friends list (a stranger is refused, a friend's key gets a signed reply). They
 *   cannot finish that handshake, and the responder holds at most 16 unfinished ones for 10 s;
 * - forge a refusal ("busy", "not friends", "different version") to make an attempt fail with a
 *   misleading reason. Refusals are for display only: nothing ever unfriends, pairs, or changes a
 *   setting because of one.
 *
 * The attacker **cannot**:
 * - read game traffic, change it, or add packets either side accepts (a packet that does not
 *   authenticate is dropped and counted, before anything else looks at it);
 * - replay packets or send one side's packets back to it (a replay window per direction and
 *   epoch; separate keys per direction);
 * - be a friend: that takes the friend's private key, to sign this session's transcript;
 * - stand in the middle: the keys are bound to both identities' signatures over both ephemeral
 *   keys, so a substituted key fails the handshake;
 * - make two different builds talk past each other: protocol versions and the sim ABI are inside
 *   the signed transcript, so a mismatch is a polite, explained refusal and a downgrade is
 *   detected;
 * - read a recorded session later, even with a stolen identity file: the session keys came from
 *   ephemeral keys that are gone, and within a session old keys cannot be derived from new ones;
 * - cause a nonce to repeat or a counter to wrap: nonces are counters, a new key is derived long
 *   before a counter is used up (every 2²⁴ packets), and a session ends rather than reuse an epoch;
 * - draw on the screen or in a log through a name: every peer-supplied name passes
 *   `cleanPeerName` (identity/names.ts) before it is stored or shown;
 * - reach a model: nothing here calls one, and no peer text is ever put in a prompt
 *   (DECISIONS.md, synthesis §3.12). That rule is the hub's to keep; these layers give it clean
 *   strings and nothing that triggers anything.
 *
 * ## Limits: what this does not protect against
 *
 * - **A stolen identity file.** Whoever copies `identity/ed25519.json` can be this install to its
 *   friends. Mode 0600 keeps other accounts out, not software running as the player. There is no
 *   revocation: each friend has to remove the old key and pair again. Past sessions stay private.
 * - **A dishonest friend.** Pairing proves who a friend is, not that they play fair. A friend
 *   knows your address, can send any (cleaned) name and any game input the game accepts. Checking
 *   inputs is the game's and the lobby's job.
 * - **Limits kept in memory.** The pairing attempt budget lives in the running hub. Restarting it
 *   resets the count; a new code still has to be made by the player each time.
 * - **Traffic analysis**, and being recognised by one's public key (above).
 * - **Unauthenticated discovery.** Announcements on the network can claim any name. A name seen
 *   before a handshake completes is a claim; the pinned key is the fact.
 * - **Fingerprints are short.** Twelve symbols (60 bits) are for telling two friends with the same
 *   name apart and for comparing by eye. Trust rests on the full pinned key, never on a
 *   fingerprint match alone.
 * - **Side channels.** Secret-key operations run in OpenSSL through `node:crypto`. The BigInt
 *   arithmetic in field25519.ts is not constant time; it only ever sees public keys and the hash of
 *   a code that is used once. Decoy and real pairing replies share one code path, which makes
 *   their timing alike in practice, not provably identical.
 * - **Quantum computers.** X25519 and Ed25519 are not post-quantum.
 *
 * ## Rules for callers
 *
 * - Never log a key, a `SessionSecrets`, or a pairing code. The objects here are built so that
 *   printing them shows no secret (pairing/leak.test.ts), and every key is 32 bytes so that even a
 *   deliberate hex dump is masked by the hub's `redactText` (any run of 64 or more hex digits); do
 *   not defeat that by re-encoding keys.
 * - Give each `SessionSecrets` to exactly one cipher (a second use throws).
 * - Treat every refusal and every name as untrusted text for display.
 * - Add a friend only from the `peer` of a `paired` step; never from anything else a peer sent.
 * - Play only over a friend session (`FriendLink`). The connection that carried a pairing
 *   (`PairedLink`) is encrypted but skips the protocol and sim-ABI check: close it once the friend
 *   is added.
 */

export { fromHex, isHexOf, toHex, WireError } from './bytes.js';
export {
  createSessionCipher,
  MAX_EPOCH,
  MAX_SEALED_BYTES,
  REKEY_AFTER_PACKETS,
  REKEY_AFTER_PACKETS_MAX,
  REPLAY_WINDOW_PACKETS,
  SEAL_HEADER_BYTES,
  SEAL_OVERHEAD_BYTES,
  SessionClosedError,
  SessionExhaustedError,
  type CipherStats,
  type OpenRejectReason,
  type OpenResult,
  type SessionCipher,
  type SessionCipherOptions,
} from './cipher.js';
export { CROCKFORD_ALPHABET, crockfordEncode, crockfordNormalize, groupSymbols } from './crockford.js';
export { ed25519PublicKeyProblem } from './field25519.js';
export {
  createHandshakeInitiator,
  createHandshakeResponder,
  createRefusal,
  describeRefusal,
  HANDSHAKE_MAX_PENDING,
  HANDSHAKE_NONCE_BYTES,
  HANDSHAKE_PENDING_TTL_MS,
  SESSION_HELLO_BYTES,
  type HandshakeIdentity,
  type HandshakeIgnoreReason,
  type HandshakeInitiator,
  type HandshakeOptions,
  type HandshakePeer,
  type HandshakeResponder,
  type HandshakeResult,
  type HandshakeStats,
  type InitiatorOptions,
  type InitiatorStep,
  type Refusal,
  type RefusalCode,
  type ResponderOptions,
  type ResponderStep,
} from './handshake.js';
export {
  LINK_FAIL_BYTE,
  protectorFor,
  REFUSAL_BYTE,
  refusalFromLinkCode,
  sessionInitiatorDriver,
  sessionResponderDriver,
  type FriendLink,
  type LinkDriver,
  type LinkProtector,
  type LinkStep,
} from './link.js';
export { CryptoError, systemRandom, type RandomSource } from './primitives.js';
export {
  agreeProtocol,
  APP_VERSION_MAX,
  classifyNetMessage,
  isAppVersion,
  isSimAbi,
  MESSAGE_HEADER_BYTES,
  NET_CRYPTO_SUITE,
  NET_MAGIC,
  resolveBuild,
  SIM_ABI_MAX,
  simAbiDigest,
  type BuildInfo,
  type NetMessageKind,
  type ResolvedBuild,
} from './protocol.js';
export { SESSION_ID_BYTES, SessionSecrets, maskKeyHex, type SessionRole } from './secrets.js';
