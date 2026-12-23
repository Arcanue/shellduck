/**
 * Joining without discovery, and the "double knock" (research 05 §4.3, risk R7).
 *
 * When multicast is blocked (the macOS Local Network prompt was declined, a guest Wi-Fi with client
 * isolation, a firewall), the joiner types the host's address and port, shown on the host's
 * Multiplayer screen, plus the pairing code. The code is checked by the pairing layer
 * (src/net/pairing), never sent here and never put in a knock.
 *
 * The double knock gets UDP through stateful firewalls that drop unsolicited packets (ufw's default
 * "deny incoming" on Omarchy, Windows Defender Firewall): both sides send small knock packets to each
 * other every 250 ms. The first packet a side sends opens a conntrack entry, so the other side's
 * packets are then "ESTABLISHED" and get in. A side learns the other's address from the typed
 * address (joiner → host) and from the joiner's mDNS join intent (host → joiner, discovery.ts), or,
 * when mDNS is blocked too, from the address the joiner's screen shows and the host types in.
 *
 * A knock proves only that a Ducky Games of a compatible protocol is listening there; it carries
 * nothing secret and nothing about the person: magic "DKNK", format 1, protocol version, a flag
 * saying "I hear you", an 8-byte random nonce and the echo of the other side's nonce. Fixed length
 * 24 bytes, so the transport can tell it from its own packets (`isKnockPacket`).
 *
 * Every failure is a `KnockFailure` that explainer.ts turns into words a person can act on.
 */

import { isIP } from 'node:net';
import type { Clock, TimerHandle } from './clock.js';
import type { DatagramPort, PacketSource, SocketError } from './socket.js';

// ------------------------------------------------------------------------------------------------
// The typed address

export interface JoinTarget {
  /** An IP literal or a host name (resolved by the caller with the system resolver). */
  readonly host: string;
  readonly port: number;
  readonly family: 4 | 6 | 'name';
}

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

const EXAMPLE = 'like 192.168.1.20:47777';

/**
 * Reads what a person typed as the host's address: `192.168.1.20:47777`, `[fe80::1%en0]:47777`,
 * `pond.local:47777`, or an address without a port when `defaultPort` is given.
 */
export function parseJoinAddress(text: string, defaultPort?: number): ParseResult<JoinTarget> {
  const t = text.trim();
  if (t === '') return { ok: false, message: `Type the address on your friend's screen, ${EXAMPLE}.` };
  if (t.length > 300) return { ok: false, message: `That address is too long. Type it ${EXAMPLE}.` };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return { ok: false, message: `Type only the address and port, ${EXAMPLE}, without "${t.split('://')[0]}://".` };
  let host: string;
  let portText: string | undefined;
  const bracket = /^\[([^\]]+)\](?::(.*))?$/.exec(t);
  if (bracket) {
    host = bracket[1]!;
    portText = bracket[2];
  } else if ((t.match(/:/g) ?? []).length > 1) {
    // A bare IPv6 address has several colons and no port.
    host = t;
  } else {
    const i = t.lastIndexOf(':');
    host = i < 0 ? t : t.slice(0, i);
    portText = i < 0 ? undefined : t.slice(i + 1);
  }
  let port: number;
  if (portText === undefined || portText === '') {
    if (defaultPort === undefined) return { ok: false, message: `Add the port shown on the host's screen after a colon, ${EXAMPLE}.` };
    port = defaultPort;
  } else if (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    return { ok: false, message: 'The port must be a number from 1 to 65535, the one shown on the host\'s screen.' };
  } else {
    port = Number(portText);
  }
  const zoneless = host.split('%')[0]!;
  const v = isIP(zoneless);
  if (v === 4) {
    const parts = zoneless.split('.').map(Number);
    if (parts[0] === 0 || parts[0]! >= 224 || zoneless === '255.255.255.255') {
      return { ok: false, message: `${zoneless} is not one computer's address. Type the address shown on the host's screen, ${EXAMPLE}.` };
    }
    return { ok: true, value: { host: zoneless, port, family: 4 } };
  }
  if (v === 6) {
    if (/^ff/i.test(zoneless) || zoneless === '::') return { ok: false, message: `${zoneless} is not one computer's address.` };
    // Keep the zone (%en0, %3): a link-local address needs it to pick the interface.
    if (host.includes('%') && !/^%[A-Za-z0-9_.-]{1,32}$/.test(host.slice(host.indexOf('%')))) {
      return { ok: false, message: 'The part after % must be a network interface name or number, like %en0.' };
    }
    return { ok: true, value: { host, port, family: 6 } };
  }
  if (/^\d+(\.\d+)*$/.test(host)) return { ok: false, message: `${host} is not a complete address. It has four numbers, ${EXAMPLE}.` };
  if (!/^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/.test(host)) {
    return { ok: false, message: `"${host.slice(0, 40)}" is not an address. Type it ${EXAMPLE}.` };
  }
  return { ok: true, value: { host, port, family: 'name' } };
}

export interface ManualJoin {
  readonly target: JoinTarget;
  readonly code: string;
}

/**
 * The manual join form: an address and a pairing code. `checkCode` is the pairing layer's
 * normaliser (it returns the canonical code or a message); this module never interprets the code.
 */
export function parseManualJoin(
  addressText: string,
  codeText: string,
  checkCode: (text: string) => ParseResult<string>,
  defaultPort?: number,
): ParseResult<ManualJoin> {
  const target = parseJoinAddress(addressText, defaultPort);
  if (!target.ok) return target;
  const code = checkCode(codeText);
  if (!code.ok) return code;
  return { ok: true, value: { target: target.value, code: code.value } };
}

// ------------------------------------------------------------------------------------------------
// Knock packets

const MAGIC = [0x44, 0x4b, 0x4e, 0x4b]; // "DKNK"
const FORMAT = 1;
export const KNOCK_SIZE = 24;
const FLAG_HEARD = 1;

export interface Knock {
  readonly protocol: number;
  readonly heard: boolean;
  readonly nonce: Uint8Array;
  readonly echo: Uint8Array;
}

export function isKnockPacket(data: Uint8Array): boolean {
  return data.length === KNOCK_SIZE && MAGIC.every((b, i) => data[i] === b);
}

export function encodeKnock(k: Knock): Uint8Array {
  const out = new Uint8Array(KNOCK_SIZE);
  out.set(MAGIC, 0);
  out[4] = FORMAT;
  out[5] = (k.protocol >> 8) & 0xff;
  out[6] = k.protocol & 0xff;
  out[7] = k.heard ? FLAG_HEARD : 0;
  out.set(k.nonce.subarray(0, 8), 8);
  out.set(k.echo.subarray(0, 8), 16);
  return out;
}

export function decodeKnock(data: Uint8Array): Knock | undefined {
  if (!isKnockPacket(data) || data[4] !== FORMAT || (data[7]! & ~FLAG_HEARD) !== 0) return undefined;
  return {
    protocol: (data[5]! << 8) | data[6]!,
    heard: (data[7]! & FLAG_HEARD) !== 0,
    nonce: data.slice(8, 16),
    echo: data.slice(16, 24),
  };
}

// ------------------------------------------------------------------------------------------------
// The knocker

export type KnockFailure =
  /** Nothing came back at all. */
  | { readonly kind: 'no-answer'; readonly target: PacketSource; readonly port: number }
  /** Their knocks reach us but ours never reach them: a one-way block on their side. */
  | { readonly kind: 'one-way'; readonly target: PacketSource; readonly port: number }
  /** A Ducky Games answered with another protocol version. */
  | { readonly kind: 'version'; readonly target: PacketSource; readonly theirs: number; readonly ours: number }
  /** The system refused to send (macOS Local Network permission, no route). */
  | { readonly kind: 'blocked'; readonly target: PacketSource; readonly detail: string }
  | { readonly kind: 'cancelled'; readonly target: PacketSource };

export type KnockResult = { readonly ok: true; readonly peer: PacketSource; readonly rttMs: number } | { readonly ok: false; readonly failure: KnockFailure };

export interface KnockerOptions {
  readonly socket: DatagramPort;
  readonly clock: Clock;
  readonly protocol: number;
  readonly randomBytes: (n: number) => Uint8Array;
  /** Default 250 ms (research 05 §4.3). */
  readonly intervalMs?: number;
  /** Default 5 s, after which the person sees the fix. */
  readonly timeoutMs?: number;
}

interface Attempt {
  readonly target: PacketSource;
  readonly startedAt: number;
  heardThem: boolean;
  theyHeardUs: boolean;
  theirNonce: Uint8Array;
  version: number | undefined;
  blocked: string | undefined;
  timer: TimerHandle | undefined;
  deadline: TimerHandle | undefined;
  rtt: number;
  /** Knocks left to send after success, so the other side sees "heard" too. */
  tail: number;
  readonly resolve: (r: KnockResult) => void;
  done: boolean;
}

/** Sources whose last knock nonce is remembered. */
const HEARD_FROM_MAX = 256;

const sameEndpoint = (a: PacketSource, b: PacketSource): boolean => a.port === b.port && a.address.split('%')[0]!.toLowerCase() === b.address.split('%')[0]!.toLowerCase();

/**
 * Sends and answers knocks on one UDP socket. `knock(target)` knocks until both directions are
 * proven or the timeout passes; `answerAll` (on by default) replies to knocks from anyone, so a host
 * answers joiners it did not know about (that reply is what opens the joiner's firewall).
 */
export class Knocker {
  private readonly socket: DatagramPort;
  private readonly clock: Clock;
  private readonly protocol: number;
  private readonly nonce: Uint8Array;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly attempts = new Set<Attempt>();
  private readonly unsubscribe: (() => void)[] = [];
  private readonly heardFrom = new Map<string, Uint8Array>();
  answerAll = true;
  private closed = false;
  /** Knocks that came from a protocol version not ours (shown in the lobby). */
  readonly mismatches: { readonly from: PacketSource; readonly protocol: number }[] = [];

  constructor(opts: KnockerOptions) {
    this.socket = opts.socket;
    this.clock = opts.clock;
    this.protocol = opts.protocol;
    this.nonce = opts.randomBytes(8).slice(0, 8);
    this.intervalMs = opts.intervalMs ?? 250;
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.unsubscribe.push(this.socket.onPacket((data, from) => this.receive(data, from)));
    this.unsubscribe.push(this.socket.onError((e) => this.error(e)));
  }

  knock(target: PacketSource): Promise<KnockResult> {
    return new Promise((resolve) => {
      if (this.closed) {
        resolve({ ok: false, failure: { kind: 'cancelled', target } });
        return;
      }
      const a: Attempt = {
        target,
        startedAt: this.clock.now(),
        heardThem: false,
        theyHeardUs: false,
        theirNonce: new Uint8Array(8),
        version: undefined,
        blocked: undefined,
        timer: undefined,
        deadline: undefined,
        rtt: 0,
        tail: 3,
        resolve,
        done: false,
      };
      const known = [...this.heardFrom.entries()].find(([k]) => k === this.key(target));
      if (known) {
        a.heardThem = true;
        a.theirNonce = known[1];
      }
      this.attempts.add(a);
      const tick = (): void => {
        if (a.done && a.tail <= 0) return;
        this.sendKnock(target, a.heardThem, a.theirNonce);
        if (a.done) a.tail--;
        a.timer = this.clock.setTimeout(tick, this.intervalMs);
      };
      tick();
      a.deadline = this.clock.setTimeout(() => this.finish(a), this.timeoutMs);
    });
  }

  private key(p: PacketSource): string {
    return `${p.address.split('%')[0]!.toLowerCase()}|${p.port}`;
  }

  private sendKnock(to: PacketSource, heard: boolean, echo: Uint8Array): void {
    if (this.closed) return;
    this.socket.send(encodeKnock({ protocol: this.protocol, heard, nonce: this.nonce, echo }), to);
  }

  private receive(data: Uint8Array, from: PacketSource): void {
    if (this.closed) return;
    const k = decodeKnock(data);
    if (!k) return;
    if (k.protocol !== this.protocol) {
      if (!this.mismatches.some((m) => sameEndpoint(m.from, from))) this.mismatches.push({ from, protocol: k.protocol });
    }
    const first = !this.heardFrom.has(this.key(from));
    this.heardFrom.delete(this.key(from));
    this.heardFrom.set(this.key(from), k.nonce);
    // Bounded on a noisy LAN: forget the longest-silent sources first.
    while (this.heardFrom.size > HEARD_FROM_MAX) this.heardFrom.delete(this.heardFrom.keys().next().value!);
    const provesUs = k.heard && k.echo.every((b, i) => b === this.nonce[i]);
    let handled = false;
    for (const a of this.attempts) {
      if (!sameEndpoint(a.target, from)) continue;
      handled = true;
      a.heardThem = true;
      a.theirNonce = k.nonce;
      if (k.protocol !== this.protocol) a.version = k.protocol;
      if (provesUs && !a.theyHeardUs) {
        a.theyHeardUs = true;
        a.rtt = this.clock.now() - a.startedAt;
      }
      // Answer at once so they do not wait for our next tick.
      this.sendKnock(from, true, k.nonce);
      if (a.heardThem && a.theyHeardUs && !a.done) this.finish(a);
    }
    // Someone we are not knocking: answer (the host side), once per knock that does not yet prove us.
    if (!handled && this.answerAll && (first || !provesUs)) this.sendKnock(from, true, k.nonce);
  }

  private error(e: SocketError): void {
    for (const a of this.attempts) if (e.problem === 'blocked') a.blocked = e.detail;
  }

  private finish(a: Attempt): void {
    if (a.done) return;
    a.done = true;
    if (a.deadline) this.clock.clearTimeout(a.deadline);
    const target = a.target;
    let result: KnockResult;
    if (a.version !== undefined) result = { ok: false, failure: { kind: 'version', target, theirs: a.version, ours: this.protocol } };
    else if (a.heardThem && a.theyHeardUs) result = { ok: true, peer: target, rttMs: a.rtt };
    else if (a.blocked) result = { ok: false, failure: { kind: 'blocked', target, detail: a.blocked } };
    else if (a.heardThem) result = { ok: false, failure: { kind: 'one-way', target, port: this.socket.port } };
    else result = { ok: false, failure: { kind: 'no-answer', target, port: this.socket.port } };
    if (!result.ok) {
      a.tail = 0;
      if (a.timer) this.clock.clearTimeout(a.timer);
    } else {
      // Keep knocking a few times with "heard" set so the other side can finish too, then stop.
      a.deadline = this.clock.setTimeout(() => {
        a.deadline = undefined;
        if (a.timer) this.clock.clearTimeout(a.timer);
        this.attempts.delete(a);
      }, this.intervalMs * 3 + 1);
    }
    if (!result.ok) this.attempts.delete(a);
    a.resolve(result);
  }

  /** Stops every attempt (each resolves `cancelled`) and detaches from the socket; the socket stays open. */
  close(): void {
    if (this.closed) return;
    for (const a of [...this.attempts]) {
      if (a.timer) this.clock.clearTimeout(a.timer);
      if (a.deadline) this.clock.clearTimeout(a.deadline);
      if (!a.done) {
        a.done = true;
        a.resolve({ ok: false, failure: { kind: 'cancelled', target: a.target } });
      }
    }
    this.attempts.clear();
    this.closed = true;
    for (const u of this.unsubscribe) u();
  }
}
