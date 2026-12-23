/**
 * What every handshake and pairing message starts with, and the build facts two peers compare.
 *
 * ```
 * message = "DUCK" (4 bytes) | kind (u8) | suite (u8) | body
 * ```
 *
 * `suite` is the version of these message formats and of the cryptography behind them
 * (`NET_CRYPTO_SUITE`). It is separate from the transport's protocol version, which travels inside
 * the handshake as `BuildInfo.protocol`. One promise holds for every future suite: a session hello
 * keeps its 16-byte nonce directly after the header, so an old build can always answer a newer hello
 * with a refusal the newer build can match to its attempt.
 *
 * Sealed session packets (cipher.ts) do not carry this header: the transport frames those.
 */

import { bytesEqual, toHex, utf8 } from './bytes.js';
import { sha256 } from './primitives.js';

/** "DUCK". */
export const NET_MAGIC: Uint8Array = Uint8Array.of(0x44, 0x55, 0x43, 0x4b);
/** Version of the handshake and pairing formats in this folder. */
export const NET_CRYPTO_SUITE = 1;
/** Magic, kind, suite. */
export const MESSAGE_HEADER_BYTES = 6;

/** The kinds of message this folder and `src/net/pairing` make. */
export type NetMessageKind = 'session-hello' | 'session-reply' | 'session-finish' | 'session-refuse' | 'pair-hello' | 'pair-reply' | 'pair-confirm' | 'pair-done';

/** Kind bytes on the wire. */
export const MESSAGE_KIND_BYTE: Readonly<Record<NetMessageKind, number>> = Object.freeze({
  'session-hello': 0x11,
  'session-reply': 0x12,
  'session-finish': 0x13,
  'session-refuse': 0x1f,
  'pair-hello': 0x21,
  'pair-reply': 0x22,
  'pair-confirm': 0x23,
  'pair-done': 0x24,
});

const KIND_OF_BYTE: ReadonlyMap<number, NetMessageKind> = new Map((Object.entries(MESSAGE_KIND_BYTE) as [NetMessageKind, number][]).map(([kind, byte]) => [byte, kind]));

/** The six header bytes of a message of `kind`. */
export function messageHeader(kind: NetMessageKind): Uint8Array {
  return Uint8Array.of(...NET_MAGIC, MESSAGE_KIND_BYTE[kind], NET_CRYPTO_SUITE);
}

/**
 * Which message a datagram is, from its first six bytes, or null when it is none of ours. A
 * transport uses it to route: session messages to the handshake, pair messages to pairing. It checks
 * nothing else: the receiver validates the whole message.
 */
export function classifyNetMessage(bytes: Uint8Array): { readonly kind: NetMessageKind; readonly suite: number } | null {
  if (bytes.length < MESSAGE_HEADER_BYTES || !bytesEqual(bytes.subarray(0, 4), NET_MAGIC)) return null;
  const kind = KIND_OF_BYTE.get(bytes[4]!);
  return kind === undefined ? null : { kind, suite: bytes[5]! };
}

/** Longest app version string in a handshake. */
export const APP_VERSION_MAX = 32;
/** Longest sim-ABI token in a handshake. */
export const SIM_ABI_MAX = 64;

const APP_VERSION_PATTERN = /^[A-Za-z0-9._+-]{1,32}$/;
const SIM_ABI_PATTERN = /^[A-Za-z0-9._+:/@-]{1,64}$/;

/** What a build tells its peer in the handshake, so mismatched builds refuse instead of desyncing. */
export interface BuildInfo {
  /** The newest transport protocol version this build speaks (1 … 65535). */
  readonly protocol: number;
  /** The oldest it still speaks (default: `protocol`). */
  readonly minProtocol?: number;
  /** The app version, for messages to people ("0.3.0-alpha.0"): letters, digits and `._+-`, at most 32. */
  readonly app: string;
  /**
   * The sim-ABI token: equal on both sides or the session is refused (synthesis §3.10, R6). Opaque
   * here: letters, digits and `._+:/@-`, at most 64. `simAbiDigest` makes one from a set of games.
   */
  readonly simAbi: string;
}

/** `BuildInfo` with `minProtocol` filled in. */
export interface ResolvedBuild {
  readonly protocol: number;
  readonly minProtocol: number;
  readonly app: string;
  readonly simAbi: string;
}

/** True for an app version string a handshake can carry. */
export function isAppVersion(text: string): boolean {
  return APP_VERSION_PATTERN.test(text);
}

/** True for a sim-ABI token a handshake can carry. */
export function isSimAbi(text: string): boolean {
  return SIM_ABI_PATTERN.test(text);
}

/** Validates a build description (a programming error throws; peers' values never reach this). */
export function resolveBuild(build: BuildInfo): ResolvedBuild {
  const minProtocol = build.minProtocol ?? build.protocol;
  if (!Number.isInteger(build.protocol) || build.protocol < 1 || build.protocol > 0xffff) throw new RangeError('BuildInfo.protocol must be an integer from 1 to 65535');
  if (!Number.isInteger(minProtocol) || minProtocol < 1 || minProtocol > build.protocol) throw new RangeError('BuildInfo.minProtocol must be an integer from 1 to protocol');
  if (!isAppVersion(build.app)) throw new RangeError('BuildInfo.app must be 1 to 32 characters of letters, digits and ._+-');
  if (!isSimAbi(build.simAbi)) throw new RangeError('BuildInfo.simAbi must be 1 to 64 characters of letters, digits and ._+:/@-');
  return Object.freeze({ protocol: build.protocol, minProtocol, app: build.app, simAbi: build.simAbi });
}

/**
 * The protocol version two builds use together: the newest both speak, or null when their ranges do
 * not overlap.
 */
export function agreeProtocol(a: { readonly protocol: number; readonly minProtocol: number }, b: { readonly protocol: number; readonly minProtocol: number }): number | null {
  const agreed = Math.min(a.protocol, b.protocol);
  return agreed >= Math.max(a.minProtocol, b.minProtocol) ? agreed : null;
}

/**
 * One sim-ABI token for a set of games: "abi-" and 16 hex digits of SHA-256 over the sorted
 * `id=simAbi` lines. Two builds get the same token exactly when they have the same games at the same
 * sim versions. A lobby that wants to allow a partial overlap compares per game after connecting and
 * passes a token for what must match here (the engine's own ABI, say).
 */
export function simAbiDigest(games: readonly { readonly id: string; readonly simAbi: string }[]): string {
  const lines = games.map((g) => `${g.id}=${g.simAbi}`).sort();
  return `abi-${toHex(sha256(utf8(lines.join('\n')))).slice(0, 16)}`;
}
