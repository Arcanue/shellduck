/**
 * The Ducky Games LAN transport: connections over UDP datagrams, with a reliable-ordered and an
 * unreliable-sequenced kind of channel (synthesis §3.10, report 05 §4.3).
 *
 * ```text
 *  session layer (lobby, turns, rollback)          src/net/session, src/net/games
 *        │  Connection.send(channel, bytes) / onMessage
 *  ──────┼──────────────────────────────────────────────────────────────────────
 *  Endpoint ── Connection ── channels ── acks, RTT, loss, pacing    this folder
 *        │         └── HandshakeDriver, PacketProtector  ◄── src/net/crypto, src/net/pairing
 *        │  DatagramSocket.send(bytes, address) / receive
 *  ──────┼──────────────────────────────────────────────────────────────────────
 *  UDP socket (udp.ts) · simulated network · real socket in simulated weather (src/net/sim)
 * ```
 *
 * What it promises:
 * - **Reliable-ordered channels** deliver every message exactly once, in the order sent, or the
 *   connection closes. Messages up to the channel's cap (65 KiB by default) are fragmented.
 * - **Unreliable-sequenced channels** send each message once; what arrives is never older than
 *   what was delivered before.
 * - **Nothing a peer sends is trusted.** Every field is length- and range-checked; a datagram that
 *   is malformed, oversized, repeated, unauthentic or over the rate limit is dropped and counted,
 *   and never throws. Memory per connection has a hard bound (`connectionMemoryBound`), and every
 *   table of an endpoint a fixed ceiling (`Endpoint.footprint`).
 * - **Who the peer is, is not its business.** Without a protector a packet that names the right
 *   connection and comes from the peer's address is the peer's packet; the lobby therefore always
 *   installs one (below), and then a forged or altered packet never reaches a channel.
 * - **It needs no network to test.** Time comes from a `Clock`, datagrams from a `DatagramSocket`,
 *   connection ids from an injectable generator: under `src/net/sim` a whole session is exact.
 * - **It knows no keys.** Security plugs in through `HandshakeDriver` and `PacketProtector`
 *   (`handshake.ts`).
 *
 * Production code here imports only `src/engine/contracts` (the Clock type, the seeded RNG's hash)
 * and, in `udp.ts` alone, `node:dgram` and `node:net`.
 *
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 * WIRE FORMAT, VERSION 1   (`WIRE_VERSION`; codec in `wire.ts`)
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * All integers are unsigned and little-endian. A datagram is one packet. No packet is larger than
 * 1200 bytes (`MAX_DATAGRAM_BYTES`), so it is never fragmented by IP; this transport builds at most
 * 1184 (`MAX_PACKET_BYTES`) and leaves 16 bytes for a relay envelope (below).
 *
 * Every packet starts with a 10-byte cleartext **prefix**. Its layout is frozen for all versions:
 *
 * ```text
 *  offset size field
 *       0    4 magic            "DUCK" (44 55 43 4B)
 *       4    1 version          1
 *       5    1 type and flags   bits 0–3 type, bit 4 SEALED, bits 5–7 zero
 *       6    4 connection id    the id the RECEIVER gave this connection; 0 when not yet known
 * ```
 *
 * Types: 1 HANDSHAKE · 2 REJECT · 3 DATA · 4 DISCONNECT · 5 KNOCK · 7 RELAY (reserved). A packet
 * with another magic, with reserved flag bits set, of an unknown type or of another version is
 * dropped (two exceptions for other versions, see REJECT).
 *
 * **HANDSHAKE** (type 1, never sealed). One message of the connection handshake.
 *
 * ```text
 *      10    1 step             0…7; even steps come from the initiator, odd from the responder
 *      11    4 source id        the id the SENDER gave this connection; never 0
 *      15    4 protocol id      the application's protocol; both ends must match
 *      19    4 layout hash      fingerprint of the channel layout; both ends must match
 *      23    2 payload length   n, 0…1024
 *      25    n payload          the security layer's handshake message, opaque here
 * ```
 * The packet ends exactly after the payload. Step 0 has connection id 0 in its prefix; every later
 * step names the receiver's id. The initiator repeats its latest message every 250 ms until the
 * next one arrives; the responder answers each message and each repeat with one packet (the reply
 * it gave before) and never sends unasked, so a forged first message cannot make it send a series
 * of packets to someone else. A connection attempt that is not answered within 5 s fails. An end
 * that has finished the handshake counts the connection as made once the peer's first DATA packet
 * arrives; until then a REJECT still ends it, and so does 5 s without one. The layout of bytes
 * 10–14 is frozen for all versions.
 *
 * **REJECT** (type 2, never sealed; layout frozen for all versions). A refused handshake.
 *
 * ```text
 *      10    1 reason           1 version · 2 protocol id · 3 channel layout · 4 full · 5 refused
 *      11    1 detail           reason 1: the version the sender speaks; reason 5: the driver's code
 * ```
 * A handshake message in another wire version is answered with reason 1, and a reason-1 reject is
 * read whatever version it is in; that is all two different versions say to each other. Reason 4
 * also goes to a peer whose unfinished handshake had to give its place to a newer one.
 *
 * **DATA** (type 3). Acks and channel frames. Once the handshake produced a protector, the body
 * (everything after the prefix) is sealed with the prefix as associated data and SEALED is set;
 * unsealed data is then dropped. The body, before sealing:
 *
 * ```text
 *       0    4 seq              this packet's number: 1, 2, 3, … never reused, never wraps
 *       4    4 ack              highest packet number received from the peer; 0 = none yet
 *       8    4 ack bits         bit i set: packet (ack − 1 − i) was received too
 *      12    2 ack delay        how long packet `ack` was held before this was sent, in 0.1 ms
 *      14    … frames           zero or more, to the end of the body
 * ```
 * A packet is acked only if every reliable frame in it was taken. `ack` beyond what was ever sent,
 * or ack bits without an ack, void the packet. An ack is owed 8 ms after a packet with reliable
 * frames at the latest, and after every 8 packets at once; it rides on the next packet out, or
 * travels as a packet with no frames. One ack names 33 packets, so none is left out. Frames:
 *
 * ```text
 *  first byte: bits 4–7 kind, bit 3 zero, bits 0–2 channel index (must exist and be of the right kind)
 *
 *  kind 1 SEQUENCED (unreliable-sequenced channel)
 *       1    4 sequence number  1, 2, 3, … per channel
 *       5    2 length           n ≤ 1100 and ≤ the channel's cap
 *       7    n message
 *
 *  kind 2 MESSAGE (reliable channel, a whole message of at most 1024 bytes)
 *       1    4 message id       0, 1, 2, … per channel
 *       5    2 length           n ≤ 1024 and ≤ the channel's cap
 *       7    n message
 *
 *  kind 3 FRAGMENT (reliable channel, one piece of a message larger than 1024 bytes)
 *       1    4 message id
 *       5    4 total length     of the whole message: 1025 … the channel's cap
 *       9    2 fragment index   0 … ceil(total / 1024) − 1
 *      11    2 length           1024 for every fragment but the last, which holds the rest
 *      13    n fragment
 * ```
 * Any other kind, a length that does not match, or a frame that runs past the end voids the whole
 * packet. An empty frame list is an ack or a keep-alive (one goes out every 250 ms when idle).
 *
 * **DISCONNECT** (type 4; sealed like DATA). Body: one byte, the closer's code. Sent once when a
 * connection closes, and again (at most every 100 ms, for 5 s) in answer to data that still
 * arrives for the closed connection, so a peer that missed it learns of it.
 *
 * **KNOCK** (type 5, never sealed). The prefix alone, connection id 0. Receivers count and ignore
 * it. Its only job is to leave the sender's machine: a stateful firewall then lets the answer in
 * (the "double knock" of report 05 §4.3).
 *
 * Limits a peer cannot exceed: 1200 bytes per datagram; 480 datagrams a second per connected peer
 * and 60 a second from all strangers together (`TransportTuning`); 8 connections per endpoint,
 * handshakes in progress included, of which the oldest unfinished incoming one gives way when the
 * endpoint is full; reliable messages of at most the channel's cap, at most `windowMessages` of
 * them and `windowBytes` bytes in flight.
 *
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 * HOW A RELAY WOULD CARRY IT (O5: no relay now, but the protocol is ready for one)
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * Nothing in the format depends on IP addresses:
 * - A packet is routed by the **connection id in its cleartext prefix**, at a fixed offset, never
 *   by where it came from. A connection with a protector follows its peer to a new address as soon
 *   as an authentic packet arrives from there.
 * - `NetAddress` is opaque to everything above `DatagramSocket`. A relay socket implements that
 *   interface with "addresses" that are routes through a relay, and the transport runs on it
 *   unchanged.
 * - A relay forwards datagrams as they are. It reads only the prefix, which is not secret; the
 *   body stays sealed end to end, and the prefix is authenticated by the seal, so a relay cannot
 *   alter it unnoticed.
 * - Type 7 and 16 bytes of every datagram are reserved for a relay envelope: the 10-byte prefix
 *   with type 7 and the relay's route id in the connection-id field, up to 6 bytes of relay
 *   options, then the original packet untouched. An enveloped packet still fits 1200 bytes.
 * A relay would add its own rendezvous (how two peers learn a route) and its own abuse limits;
 * neither changes this format.
 */

export { ByteReader, ByteWriter, EMPTY_BYTES, bytesEqual } from './bytes.js';
export {
  CHANNEL_CONTROL,
  CHANNEL_STATE,
  DATA_HEADER_BYTES,
  DEFAULT_CHANNELS,
  DEFAULT_RELIABLE_MESSAGE_BYTES,
  DEFAULT_TUNING,
  FRAGMENT_PAYLOAD_BYTES,
  MAX_CHANNELS,
  MAX_DATAGRAM_BYTES,
  MAX_FRAGMENTS,
  MAX_HANDSHAKE_PAYLOAD_BYTES,
  MAX_HANDSHAKE_STEPS,
  MAX_PACKET_BYTES,
  MAX_PROTECTOR_OVERHEAD_BYTES,
  MAX_RELIABLE_MESSAGE_BYTES,
  MAX_SEQUENCED_PAYLOAD_BYTES,
  MAX_WINDOW_MESSAGES,
  PREFIX_BYTES,
  RELAY_HEADROOM_BYTES,
  WIRE_VERSION,
  channelLayoutHash,
  connectionMemoryBound,
  resolveChannels,
  resolveTuning,
} from './config.js';
export type { ChannelKind, ChannelSpec, ResolvedChannel, TransportTuning } from './config.js';
export type { SendResult } from './channels.js';
export type { CloseInfo, CloseReason, Connection, ConnectionRole, ConnectionState, ConnectionStats, LinkHealth, Unsubscribe } from './connection.js';
export { createEndpoint } from './endpoint.js';
export type { ConnectOptions, Endpoint, EndpointCounters, EndpointFootprint, EndpointOptions, KnockOptions, ListenOptions } from './endpoint.js';
export { plainHandshake } from './handshake.js';
export type { HandshakeDriver, HandshakeStep, PacketProtector } from './handshake.js';
export { MAX_HOST_CHARS, addressKey, classifySocketError, formatAddress, isValidPort, parseAddress, sameAddress } from './socket.js';
export type { DatagramHandler, DatagramSocket, NetAddress, SocketError, SocketErrorHandler, SocketErrorKind } from './socket.js';
export { UdpBindError, openUdpSocket } from './udp.js';
export type { UdpSocketOptions } from './udp.js';
export { PacketType, RejectReason, WIRE_MAGIC } from './wire.js';
export type { PacketTypeCode, RejectReasonCode } from './wire.js';
