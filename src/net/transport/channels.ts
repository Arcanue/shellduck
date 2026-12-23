/**
 * The two kinds of channel, as plain state machines with no clock, socket or packet of their own:
 * the connection asks a sender what is due and tells it what was acked, and hands a receiver the
 * frames that arrived. That keeps them small enough to test exhaustively.
 *
 * **Reliable-ordered.** Messages get ids 0, 1, 2, … A message larger than FRAGMENT_PAYLOAD_BYTES is
 * cut into fragments of exactly that size (the last one holds the rest). A fragment is sent, and
 * sent again with a doubling timeout, until a packet that carried it is acked. The receiver keeps
 * what arrives early and hands messages on strictly in id order, each exactly once.
 *
 * Flow control is a window both ends know from the channel layout: the sender only transmits
 * messages among the `windowMessages` oldest unfinished ones whose sizes add up to at most
 * `windowBytes`. So an honest sender never has more in flight than the receiver agreed to hold. The
 * receiver enforces the same window on what it buffers, with one exception that keeps it from
 * deadlocking: fragments of the oldest missing message are always taken. Its buffer therefore never
 * exceeds `windowBytes + maxMessageBytes`, whatever the peer sends. A frame the receiver cannot take
 * makes it refuse the whole packet unacked, so the sender tries again later: a packet is acked only
 * if everything reliable in it was taken.
 *
 * **Unreliable-sequenced.** Messages get sequence numbers 1, 2, 3, … and are sent once. The
 * receiver delivers a message only if its number is higher than every number delivered before, so
 * nothing old ever follows something newer; duplicates and stragglers are dropped.
 *
 * Message ids and sequence numbers are 32-bit and never wrap; a channel that used them all reports
 * 'exhausted' and the connection closes (not reachable in a real session).
 */

import { FRAGMENT_PAYLOAD_BYTES } from './config.js';
import type { ResolvedChannel } from './config.js';
import { fragmentCount, reliableFrameBytes } from './wire.js';

/** The last id or sequence number a channel may use. */
export const MAX_MESSAGE_NUMBER = 0xffffffff;

/** What `send` answered. */
export type SendResult =
  /** Queued. */
  | 'ok'
  /** The connection is closed. */
  | 'closed'
  /** There is no such channel. */
  | 'bad-channel'
  /** The message is larger than the channel allows. */
  | 'too-large'
  /** The send queue is full: the peer is not keeping up. Try again later. */
  | 'backpressure'
  /** The channel ran out of message numbers; the connection is closing. */
  | 'exhausted';

/** A reliable message waiting to be acknowledged. */
export interface OutMessage {
  readonly id: number;
  readonly data: Uint8Array;
  /** Number of fragments. */
  readonly count: number;
  /** Per fragment: 1 once acked. */
  readonly acked: Uint8Array;
  ackedCount: number;
  /** Per fragment: when it was last sent; −1 before the first time. */
  readonly lastSent: Float64Array;
  /** Per fragment: how often it was sent (saturates at 255). */
  readonly sends: Uint8Array;
}

/** One fragment of one outgoing message: what a sent packet remembers it carried. */
export interface FragmentRef {
  readonly message: OutMessage;
  readonly index: number;
}

/** How long to wait after send number `sends` (1 and up) before sending a fragment again. */
export function retransmitDelay(rtoMs: number, maxRtoMs: number, sends: number): number {
  const doubled = rtoMs * 2 ** Math.min(6, Math.max(0, sends - 1));
  return Math.min(maxRtoMs, doubled);
}

/** The sending half of a reliable-ordered channel. */
export class ReliableSender {
  private readonly channel: ResolvedChannel;
  /** Oldest unfinished message first. A finished message stays until every older one is finished too. */
  private readonly queue: OutMessage[] = [];
  private nextId = 0;
  /** Message bytes queued (sent or not) and not yet acknowledged in order. */
  queuedBytes = 0;
  /** Messages accepted by `enqueue`, ever. */
  messages = 0;
  /** Fragments sent again after their first time, ever. */
  retransmits = 0;
  private scanMessage = 0;
  private scanFragment = 0;
  private scanBytes = 0;

  constructor(channel: ResolvedChannel) {
    this.channel = channel;
  }

  /** Messages queued and not yet acknowledged in order. */
  get queued(): number {
    return this.queue.length;
  }

  /** Queues a copy of `data`. */
  enqueue(data: Uint8Array): SendResult {
    if (data.length > this.channel.maxMessageBytes) return 'too-large';
    if (this.nextId > MAX_MESSAGE_NUMBER) return 'exhausted';
    if (this.queue.length >= this.channel.sendQueueMessages || this.queuedBytes + data.length > this.channel.sendQueueBytes) return 'backpressure';
    const count = fragmentCount(data.length);
    this.queue.push({
      id: this.nextId++,
      data: data.slice(),
      count,
      acked: new Uint8Array(count),
      ackedCount: 0,
      lastSent: new Float64Array(count).fill(-1),
      sends: new Uint8Array(count),
    });
    this.queuedBytes += data.length;
    this.messages++;
    return 'ok';
  }

  /** Starts a pass over the window; call before the first `take` of a flush. */
  startScan(): void {
    this.scanMessage = 0;
    this.scanFragment = 0;
    this.scanBytes = 0;
  }

  /**
   * The next fragment that is due at `now` and marks it sent. Returns 'full' when that fragment's
   * frame needs more than `space` bytes (close the packet, start another, ask again), and undefined
   * when nothing more is due in the window.
   */
  take(now: number, rtoMs: number, maxRtoMs: number, space: number): FragmentRef | 'full' | undefined {
    while (this.scanMessage < this.queue.length && this.scanMessage < this.channel.windowMessages) {
      const m = this.queue[this.scanMessage]!;
      // The byte window: the oldest message always fits (a message is never larger than the window).
      if (this.scanFragment === 0 && this.scanMessage > 0 && this.scanBytes + m.data.length > this.channel.windowBytes) return undefined;
      while (this.scanFragment < m.count) {
        const i = this.scanFragment;
        if (m.acked[i] === 0 && (m.lastSent[i]! < 0 || now - m.lastSent[i]! >= retransmitDelay(rtoMs, maxRtoMs, m.sends[i]!))) {
          if (reliableFrameBytes(m.data.length, i) > space) return 'full';
          if (m.sends[i]! > 0) this.retransmits++;
          if (m.sends[i]! < 255) m.sends[i]!++;
          m.lastSent[i] = now;
          this.scanFragment++;
          return { message: m, index: i };
        }
        this.scanFragment++;
      }
      this.scanBytes += m.data.length;
      this.scanMessage++;
      this.scanFragment = 0;
    }
    return undefined;
  }

  /** A packet that carried this fragment was acked. */
  ack(ref: FragmentRef): void {
    const m = ref.message;
    if (m.acked[ref.index] !== 0) return;
    m.acked[ref.index] = 1;
    m.ackedCount++;
    while (this.queue.length > 0 && this.queue[0]!.ackedCount === this.queue[0]!.count) {
      this.queuedBytes -= this.queue.shift()!.data.length;
    }
  }

  /** When the next fragment in the window falls due: `now` if one is due already, Infinity if none is waiting. */
  nextDueAt(now: number, rtoMs: number, maxRtoMs: number): number {
    let earliest = Infinity;
    let bytes = 0;
    for (let k = 0; k < this.queue.length && k < this.channel.windowMessages; k++) {
      const m = this.queue[k]!;
      if (k > 0 && bytes + m.data.length > this.channel.windowBytes) break;
      bytes += m.data.length;
      if (m.ackedCount === m.count) continue;
      for (let i = 0; i < m.count; i++) {
        if (m.acked[i] !== 0) continue;
        if (m.lastSent[i]! < 0) return now;
        const due = m.lastSent[i]! + retransmitDelay(rtoMs, maxRtoMs, m.sends[i]!);
        if (due <= now) return now;
        if (due < earliest) earliest = due;
      }
    }
    return earliest;
  }

  /** Drops everything (the connection closed). */
  clear(): void {
    this.queue.length = 0;
    this.queuedBytes = 0;
  }
}

/** What `takeReady` returns when nothing is ready: never the receiver's own list, which a caller could keep. */
const NOTHING_READY: readonly Uint8Array[] = Object.freeze([]);

interface InMessage {
  readonly total: number;
  readonly count: number;
  /** Fragments held, by index; emptied once the message is whole. */
  parts: (Uint8Array | undefined)[];
  have: number;
  /** The assembled message, once every fragment is in. */
  whole: Uint8Array | undefined;
}

/** The receiving half of a reliable-ordered channel. */
export class ReliableReceiver {
  private readonly channel: ResolvedChannel;
  /** Id of the next message to deliver. Everything below it was delivered. */
  nextId = 0;
  /** Payload bytes held: fragments of unfinished messages and whole messages waiting for an older one. */
  bufferedBytes = 0;
  /** Messages delivered, ever. */
  delivered = 0;
  /** Frames for messages or fragments already held or delivered, ever. */
  duplicates = 0;
  /** Frames refused because they were outside the window or contradicted an earlier fragment, ever. */
  refused = 0;
  private readonly pending = new Map<number, InMessage>();
  private ready: Uint8Array[] = [];

  constructor(channel: ResolvedChannel) {
    this.channel = channel;
  }

  /** Messages being held (unfinished, or waiting for an older one). */
  get held(): number {
    return this.pending.size;
  }

  /**
   * Takes one decoded reliable frame (`decodeData` has checked its lengths against the channel).
   * Returns false when it cannot be taken now; the packet that carried it must then not be acked.
   */
  accept(id: number, total: number, index: number, data: Uint8Array): boolean {
    if (id < this.nextId) {
      this.duplicates++;
      return true;
    }
    if (id - this.nextId >= this.channel.windowMessages) {
      this.refused++;
      return false;
    }
    let m = this.pending.get(id);
    if (m !== undefined && m.total !== total) {
      this.refused++;
      return false;
    }
    if (m !== undefined && (m.whole !== undefined || m.parts[index] !== undefined)) {
      this.duplicates++;
      return true;
    }
    // The oldest missing message is always taken, so the stream can never wedge on a full buffer.
    if (id !== this.nextId && this.bufferedBytes + data.length > this.channel.windowBytes) {
      this.refused++;
      return false;
    }
    if (m === undefined) {
      const count = fragmentCount(total);
      m = { total, count, parts: new Array<Uint8Array | undefined>(count).fill(undefined), have: 0, whole: undefined };
      this.pending.set(id, m);
    }
    m.parts[index] = data.slice();
    m.have++;
    this.bufferedBytes += data.length;
    if (m.have === m.count) {
      if (m.count === 1) {
        m.whole = m.parts[0]!;
      } else {
        const whole = new Uint8Array(m.total);
        for (let i = 0; i < m.count; i++) whole.set(m.parts[i]!, i * FRAGMENT_PAYLOAD_BYTES);
        m.whole = whole;
      }
      m.parts = [];
      this.release();
    }
    return true;
  }

  private release(): void {
    for (;;) {
      const next = this.pending.get(this.nextId);
      if (next === undefined || next.whole === undefined) return;
      this.pending.delete(this.nextId);
      this.bufferedBytes -= next.total;
      this.nextId++;
      this.delivered++;
      this.ready.push(next.whole);
    }
  }

  /** The messages that became deliverable since the last call, oldest first. */
  takeReady(): readonly Uint8Array[] {
    if (this.ready.length === 0) return NOTHING_READY;
    const out = this.ready;
    this.ready = [];
    return out;
  }

  /** Drops everything held (the connection closed). */
  clear(): void {
    this.pending.clear();
    this.ready = [];
    this.bufferedBytes = 0;
  }
}

/** The sending half of an unreliable-sequenced channel. */
export class SequencedSender {
  private readonly channel: ResolvedChannel;
  private queue: { readonly seq: number; readonly data: Uint8Array }[] = [];
  private nextSeq = 1;
  /** Message bytes waiting for the next packet. */
  queuedBytes = 0;
  /** Messages accepted by `enqueue`, ever. */
  messages = 0;
  /** Messages dropped unsent because newer ones filled the queue, ever. */
  dropped = 0;

  constructor(channel: ResolvedChannel) {
    this.channel = channel;
  }

  /** Messages waiting for the next packet. */
  get queued(): number {
    return this.queue.length;
  }

  /** Queues a copy of `data` for the next packet. When the queue is full the oldest waiting message gives way. */
  enqueue(data: Uint8Array): SendResult {
    if (data.length > this.channel.maxMessageBytes) return 'too-large';
    if (this.nextSeq > MAX_MESSAGE_NUMBER) return 'exhausted';
    while (this.queue.length > 0 && (this.queue.length >= this.channel.sendQueueMessages || this.queuedBytes + data.length > this.channel.sendQueueBytes)) {
      this.queuedBytes -= this.queue.shift()!.data.length;
      this.dropped++;
    }
    this.queue.push({ seq: this.nextSeq++, data: data.slice() });
    this.queuedBytes += data.length;
    this.messages++;
    return 'ok';
  }

  /** The oldest waiting message, if any. */
  peek(): { readonly seq: number; readonly data: Uint8Array } | undefined {
    return this.queue[0];
  }

  /** Removes the message `peek` returned (it went into a packet). */
  shift(): void {
    const m = this.queue.shift();
    if (m !== undefined) this.queuedBytes -= m.data.length;
  }

  /** Drops everything waiting (the connection closed). */
  clear(): void {
    this.queue = [];
    this.queuedBytes = 0;
  }
}

/** The receiving half of an unreliable-sequenced channel. */
export class SequencedReceiver {
  /** Highest sequence number delivered; 0 before the first. */
  latest = 0;
  /** Messages delivered, ever. */
  delivered = 0;
  /** Messages dropped because something as new or newer was delivered before, ever. */
  stale = 0;

  /** True when message `seq` is newer than everything delivered and must be delivered now. */
  accept(seq: number): boolean {
    if (seq <= this.latest) {
      this.stale++;
      return false;
    }
    this.latest = seq;
    this.delivered++;
    return true;
  }
}
