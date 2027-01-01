/**
 * LAN discovery for Sudocade (synthesis §3.10, research 05 §4.2-4.3, DECISIONS O5/O6).
 *
 * - `SudocadeDiscovery` (discovery.ts): announce, browse, update, goodbye, join intents.
 * - `openMdnsSocket` / `openUdpPort` (node-socket.ts): the real sockets; tests use `MemoryNetwork`.
 * - `parseJoinAddress`, `parseManualJoin`, `Knocker` (manual.ts): the manual join and the double knock.
 * - explainer.ts: every message the Multiplayer section shows about discovery.
 * - dns.ts / mdns.ts: the hand-written DNS codec and RFC 6762 responder/browser underneath.
 *
 * Imports only node built-ins and `hub/contracts/text.ts` (cleaning untrusted text).
 */

export { SudocadeDiscovery, JOINER_BURST, JOINER_SOURCE_GAP_MS, JOINER_WINDOW_MS, type AnnounceOptions, type DiscoveryOptions, type DiscoveryStatus, type PeerChange } from './discovery.js';
export { type SudocadeJoiner, type SudocadePeer, ALLOWED_TXT_KEYS, DISPLAY_NAME_MAX, SERVICE_TYPE, cleanDisplayName } from './service.js';
export {
  type JoinTarget,
  type KnockFailure,
  type KnockResult,
  type ManualJoin,
  type ParseResult,
  KNOCK_SIZE,
  Knocker,
  isKnockPacket,
  parseJoinAddress,
  parseManualJoin,
} from './manual.js';
export { type Explainer, firstRunExplainer, knockFailureMessage, nobodyFoundHelp, statusMessage, terminalAppName } from './explainer.js';
export { type InterfacePlan, type OpenedMdns, InterfaceWatcher, isEui64, openMdnsSocket, openUdpPort, planInterfaces } from './node-socket.js';
export { type DatagramPort, type MdnsSocket, type PacketSource, type SocketError, type SocketProblem, type MemorySocket, MDNS_PORT, MemoryNetwork } from './socket.js';
export { type Clock, VirtualClock, realClock } from './clock.js';
