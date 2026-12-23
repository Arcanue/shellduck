/**
 * The limits a peer cannot exceed in the session layer, and the times the lobby keeps (synthesis
 * §3.10 and §3.12, report 05 §4.10 and §4.12).
 *
 * The transport already bounds datagrams (1200 bytes, 480 a second per connected peer) and reliable
 * messages (65 KiB). This layer adds its own, smaller bounds per kind of message, so that a friend
 * who runs a modified build still cannot make this hub hold, draw or compute more than a table
 * needs: every message has a size cap that depends on its type, every list a count cap, every
 * number a range, and every link an allowance of messages a second.
 */

/**
 * The lobby protocol version this build speaks, and the oldest it still understands. Two ends use the
 * lower one of theirs (`agreeSessionVersion`), so a new message needs a new version, a `…_SINCE` that
 * names it, and a look at what the two agreed on before it is sent: to an older build it is a breach.
 *
 * - 1: tables and matches.
 * - 2: the players' ducks and the quick chat (`duck`, `say`).
 */
export const SESSION_VERSION = 2;
export const SESSION_MIN_VERSION = 1;
/** The first version with `duck` and `say`. */
export const CHAT_SINCE = 2;
/** A peer is told of a new look at most this often: with what the quick chat lets through it stays inside `chatPerSec`. */
export const DUCK_EVERY_MS = 2_500;

/** The transport's application protocol id for Ducky Games sessions ("DKY1"). */
export const SESSION_PROTOCOL_ID = 0x444b5931;

/** Seats a table can have. Decision O5 plays two computers; the wire carries seat numbers for more. */
export const MAX_SEATS = 8;
/** Games a hello may list. */
export const MAX_GAMES = 64;
/** Options a table may carry. */
export const MAX_OPTIONS = 8;
/** The longest game id, option key and option value (identifier characters only). */
export const MAX_ID_CHARS = 40;
/** The largest lobby message that is not a game message. */
export const MAX_LOBBY_MESSAGE_BYTES = 4096;
/** The largest payload of a game message on the reliable channel (a snapshot of 64 KiB fits with its header). */
export const MAX_GAME_PAYLOAD_BYTES = 64 * 1024 + 64;
/** The largest payload of a game message on the unreliable channel (one datagram). */
export const MAX_STATE_PAYLOAD_BYTES = 1000;

/** What a peer may send, per link. */
export interface SessionLimits {
  /** Reliable messages a second, sustained, and the burst on top. Over it the link is closed ('flood'). */
  readonly messagesPerSec: number;
  readonly messageBurst: number;
  /** Unreliable messages a second and burst. Over it they are dropped, never queued. */
  readonly statePerSec: number;
  readonly stateBurst: number;
  /**
   * Ducks and quick says a second and burst. They have an allowance of their own, and over it they
   * are dropped unread: a friend who leans on the key costs nothing and does not end the match.
   */
  readonly chatPerSec: number;
  readonly chatBurst: number;
  /** Messages that did not decode before the link is closed ('protocol'). The first one already counts. */
  readonly malformedAllowed: number;
}

export const DEFAULT_SESSION_LIMITS: SessionLimits = Object.freeze({
  messagesPerSec: 40,
  messageBurst: 80,
  statePerSec: 40,
  stateBurst: 60,
  // More than the quick chat lets a player say (engine/app/talk.ts): nothing honest is lost.
  chatPerSec: 1,
  chatBurst: 10,
  malformedAllowed: 0,
});

/** The times a table keeps. All in milliseconds on the session's clock. */
export interface SessionTiming {
  /** How long a peer has to say hello after the link opened. */
  readonly helloTimeoutMs: number;
  /** Silence after which a peer counts as "waiting for …" (the link reports 'unstable' earlier). */
  readonly waitNoticeMs: number;
  /** Silence after which a peer is given up: the stated reconnect time. */
  readonly reconnectGraceMs: number;
  /** How long one pause may hold a match. One that follows another too soon gets what the last one left. */
  readonly pauseLimitMs: number;
  /** Pauses a seat may let run out per match before its pauses stop counting. */
  readonly pauseTimeoutsAllowed: number;
  /** How long a join waits for the host's answer. */
  readonly joinTimeoutMs: number;
  /** How long a guest that gives up waits for the host to say how the match ended. */
  readonly giveUpWaitMs: number;
  /**
   * How much a guest's own clock may still show when the host says its time is up: what a resume may
   * have added at one end only, and the way a message can take.
   */
  readonly timeoutSlackMs: number;
}

export const DEFAULT_SESSION_TIMING: SessionTiming = Object.freeze({
  helloTimeoutMs: 5_000,
  waitNoticeMs: 3_000,
  reconnectGraceMs: 30_000,
  pauseLimitMs: 90_000,
  pauseTimeoutsAllowed: 2,
  joinTimeoutMs: 8_000,
  giveUpWaitMs: 2_500,
  timeoutSlackMs: 8_000,
});

/**
 * The transport's silence timeout for a session endpoint: above the reconnect grace, so the session
 * layer, which tells the player how long it waits, is the one that gives a peer up.
 */
export const SESSION_TRANSPORT_TIMEOUT_MS = DEFAULT_SESSION_TIMING.reconnectGraceMs + 10_000;

/** A token bucket on a clock reading the caller passes in. */
export interface RateGate {
  /** Takes one token at time `now`; false when none is left. */
  take(now: number): boolean;
  /** Times `take` said no. */
  readonly refused: number;
}

/** `perSec` tokens a second, at most `burst` saved up. Starts full. */
export function createRateGate(perSec: number, burst: number): RateGate {
  let tokens = burst;
  let last: number | undefined;
  let refused = 0;
  return {
    get refused() {
      return refused;
    },
    take(now) {
      if (last !== undefined && now > last) tokens = Math.min(burst, tokens + ((now - last) * perSec) / 1000);
      last = last === undefined ? now : Math.max(last, now);
      if (tokens >= 1) {
        tokens -= 1;
        return true;
      }
      refused++;
      return false;
    },
  };
}

/**
 * Why a link is closed, as the transport's close code (0–255). The peer reads it from the
 * transport's disconnect packet, so both ends know why without another message.
 */
export const CloseCode = Object.freeze({
  /** Nothing in particular (a link that is no longer needed). */
  done: 0,
  /** The two builds share no lobby protocol version. */
  version: 40,
  /** The peer sent something that is not a lobby message. */
  protocol: 41,
  /** The peer sent more messages than a table needs. */
  flood: 42,
  /** A second link to the same friend: this one gives way. */
  duplicate: 43,
  /** This hub is closing, or LAN play was turned off. */
  quit: 44,
  /** The player removed this friend. */
  unfriended: 45,
  /** The peer was silent for the whole reconnect time. */
  timeout: 46,
} as const);
export type CloseCodeName = keyof typeof CloseCode;

/** The name of a close code a peer sent; 'done' for one this build does not know. */
export function closeCodeName(code: number): CloseCodeName {
  for (const [name, value] of Object.entries(CloseCode) as [CloseCodeName, number][]) if (value === code) return name;
  return 'done';
}
