/**
 * The session layer: what two friends' computers say to each other once the encrypted link is up
 * (synthesis §3.10 and §3.12, report 05 §4.4, §4.5, §4.10 and §4.12).
 *
 * ```text
 *  hub: Multiplayer section, game adapters          src/hub/net, src/hub/app/screens/friends.ts and table.ts
 *        │
 *  ──────┼────────────────────────────────────────────────────────────────────────────────────
 *  game models   turn.ts (A) · commit.ts (B) · race.ts (C) · secrets.ts · models.ts (the seam for D)
 *        │  MatchLink: send / onMessage / held / finish / abort
 *  tables        host.ts (the authority) · guest.ts (the mirror) · table.ts (shared shapes)
 *        │  PeerSession: hello, version, presence, liveness, strict decoding, allowances
 *  peer          peer.ts · wire.ts (the codec) · limits.ts · link.ts
 *  ──────┼────────────────────────────────────────────────────────────────────────────────────
 *  transport Connection with a friend session's packet protection     src/net/transport, src/net/crypto
 * ```
 *
 * The rules of §3.12, as this layer keeps them:
 * - **A peer can trigger nothing but lobby state.** There is no message that runs a program, opens
 *   a file, starts a model call or names a path. Game ids are looked up among the games this build
 *   has; an unknown one is refused. Nothing a peer sends reaches a prompt: this layer has no
 *   provider, and the only free text it accepts is a display name.
 * - **All peer text is cleaned.** A name passes `cleanPeerName` in the decoder (no control or
 *   escape bytes, no bidi overrides, 24 code points); every other string is an identifier of
 *   `[a-z0-9-]` or a version token, checked against a pattern, or the message is refused.
 * - **Chat is a number.** What a player says is a place in a list both builds have. It is carried by the
 *   table, past the match: no game model, clock or commitment ever hears of it (`Said` in table.ts).
 * - **Every message is size- and rate-limited** (limits.ts): a cap per message type, a count cap
 *   per list, a range per number, and an allowance of messages a second per link; over it the
 *   reliable channel closes the link and the unreliable one drops. Ducks and quick says have an
 *   allowance of their own that drops too.
 * - **Nothing is written.** This layer has no file access at all; the hub writes friends and
 *   settings, into the Shellduck home only, and never a name or path a peer chose.
 *
 * Production code here imports `src/engine/contracts` (the clock), `src/net/transport` (bytes and
 * the connection type), `src/net/identity/names` (name cleaning) and `src/net/crypto/primitives`
 * (SHA-256 for commitments). No sockets, no timers of its own, no wall clock: under a manual clock
 * and the simulated network a whole match is exact.
 */

export { CHAT_SINCE, CloseCode, DEFAULT_SESSION_LIMITS, DEFAULT_SESSION_TIMING, MAX_GAMES, MAX_GAME_PAYLOAD_BYTES, MAX_ID_CHARS, MAX_LOBBY_MESSAGE_BYTES, MAX_OPTIONS, MAX_SEATS, MAX_STATE_PAYLOAD_BYTES, SESSION_MIN_VERSION, SESSION_PROTOCOL_ID, SESSION_TRANSPORT_TIMEOUT_MS, SESSION_VERSION, closeCodeName, createRateGate } from './limits.js';
export type { CloseCodeName, RateGate, SessionLimits, SessionTiming } from './limits.js';
export { CHANNEL_RELIABLE, CHANNEL_STATE, Listeners, linkOf } from './link.js';
export type { LinkClose, PeerLink } from './link.js';
export { cleanOptions, decodeMessage, encodeMessage, isWireId } from './wire.js';
export type { AbandonReason, EndReason, GameRef, JoinRefusal, LeaveReason, Liveness, MatchEnd, MatchStart, PauseWhy, SessionMessage, SessionMessageType, TablePhase, TableSummary, WireSeat, WireTable } from './wire.js';
export { agreeSessionVersion, createPeerSession, describePeerClose } from './peer.js';
export type { PeerClose, PeerCloseReason, PeerInfo, PeerSelf, PeerSession, PeerSessionOptions, PeerSessionStats, TableMessage } from './peer.js';
export { MatchChannel, endFor, endForGone, summaryOf, winnerWithout } from './table.js';
export type { MatchCarrier, MatchInfo, MatchLink, MatchWitness, Said, StartBlock, TableGame, TableNotice, TableOption, TableSeat, TableState } from './table.js';
export { createHostTable } from './host.js';
export type { HostTable, HostTableOptions } from './host.js';
export { describeGuestClose, joinTable } from './guest.js';
export type { GuestClose, GuestCloseReason, GuestTable, GuestTableOptions } from './guest.js';
export { RESUME_MIN_MS, RESUME_SPARE_MS, createStageClock } from './stage.js';
export type { StageClock } from './stage.js';
export { createTurnSession } from './turn.js';
export type { PlayResult, TurnEvent, TurnGame, TurnOptions, TurnSession, TurnStats } from './turn.js';
export { commitment, createCommitSession } from './commit.js';
export type { ChooseResult, CommitOptions, CommitSession, CommitStats, RoundResult } from './commit.js';
export { createSecretsSession } from './secrets.js';
export type { SecretsEvent, SecretsOptions, SecretsSession } from './secrets.js';
export { createRaceSession, rankRace } from './race.js';
export type { RaceEntry, RaceOptions, RaceResult, RaceSession } from './race.js';
export { modelFor } from './models.js';
export type { NetModelId, RealtimeMatchSeam } from './models.js';
