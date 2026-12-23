/**
 * Packet-level acknowledgement (the ack-bitfield scheme of report 05 §4.3).
 *
 * Every data packet carries its own sequence number, the highest sequence number its sender has
 * received (`ack`) and 32 bits for the 32 packets before that one. So each packet a peer receives
 * is reported in up to 33 of its own packets, and a lost ack is repaired by the next packet.
 *
 * Sequence numbers are 32-bit, start at 1 and never wrap: at 1000 packets a second a connection
 * would need 49 days to use them up, and it is closed before it does. That removes wrap-around
 * arithmetic, and with it a class of bugs a hostile peer could aim at.
 */

/** How many packets behind the newest one a receiver still tells duplicate from new. */
export const RECEIVE_WINDOW_PACKETS = 1024;
/** Packets an ack reports besides `ack` itself. */
export const ACK_BITS = 32;
/** The last sequence number a connection may use. */
export const MAX_PACKET_SEQ = 0xffffffff;

/** What `ReceiveWindow.check` says about a sequence number. */
export type SeqVerdict = 'new' | 'duplicate' | 'old';

/** Which packets arrived: duplicate detection, the ack fields to send, and the loss seen on the way in. */
export class ReceiveWindow {
  /** Highest sequence number marked; 0 before the first. */
  highest = 0;
  /** Distinct packets marked. */
  received = 0;
  private readonly bits = new Uint32Array(RECEIVE_WINDOW_PACKETS / 32);

  private has(seq: number): boolean {
    const slot = seq % RECEIVE_WINDOW_PACKETS;
    return (this.bits[slot >>> 5]! & (1 << (slot & 31))) !== 0;
  }

  /** Is `seq` new, a repeat, or too far behind to tell (and therefore dropped)? */
  check(seq: number): SeqVerdict {
    if (seq > this.highest) return 'new';
    if (seq <= this.highest - RECEIVE_WINDOW_PACKETS) return 'old';
    return this.has(seq) ? 'duplicate' : 'new';
  }

  /** Records that `seq` arrived. Call only after `check(seq)` said 'new'. */
  mark(seq: number): void {
    if (seq > this.highest) {
      const jump = seq - this.highest;
      if (jump >= RECEIVE_WINDOW_PACKETS) {
        this.bits.fill(0);
      } else {
        // The slots of the sequence numbers that just entered the window still hold old packets.
        for (let s = this.highest + 1; s <= seq; s++) {
          const slot = s % RECEIVE_WINDOW_PACKETS;
          this.bits[slot >>> 5]! &= ~(1 << (slot & 31));
        }
      }
      this.highest = seq;
    }
    const slot = seq % RECEIVE_WINDOW_PACKETS;
    this.bits[slot >>> 5]! |= 1 << (slot & 31);
    this.received++;
  }

  /** The ack-bits field for a packet whose `ack` is `highest`. */
  ackBits(): number {
    let out = 0;
    for (let i = 0; i < ACK_BITS; i++) {
      const seq = this.highest - 1 - i;
      if (seq < 1) break;
      if (this.has(seq)) out |= 1 << i;
    }
    return out >>> 0;
  }

  /**
   * Share of the peer's recent packets that never arrived (0…1), measured on the gaps in its
   * sequence numbers: exact for the path towards us. It looks at up to `span` packets, leaving out
   * the newest ACK_BITS, which may still be on their way. Undefined until enough have been seen.
   */
  lossIn(span = 256): number | undefined {
    const newest = this.highest - ACK_BITS;
    const oldest = Math.max(1, newest - span + 1, this.highest - RECEIVE_WINDOW_PACKETS + 1);
    const expected = newest - oldest + 1;
    if (expected < 16) return undefined;
    let got = 0;
    for (let s = oldest; s <= newest; s++) if (this.has(s)) got++;
    return 1 - got / expected;
  }
}

/** How many sent packets are remembered while their acks are awaited. */
export const SENT_TABLE_PACKETS = 1024;
/** Outcomes the smoothed outgoing-loss figure looks back over. */
export const LOSS_WINDOW_PACKETS = 256;

/** What is remembered of a packet we sent, with the caller's own record `T` of what it carried. */
export interface SentPacket<T> {
  readonly seq: number;
  readonly sentAt: number;
  /** True once an ack named it. */
  acked: boolean;
  /** True once it was counted as acked or lost. */
  resolved: boolean;
  readonly contents: T;
}

/**
 * The packets we sent and what became of them. A packet is acked when an ack names it; it is lost
 * when the peer's `ack` has moved more than ACK_BITS past it (no later ack can name it), or when it
 * stayed unacked for `lossAfterMs`. The share lost over the last LOSS_WINDOW_PACKETS outcomes is the
 * loss estimate for the path away from us.
 */
export class SentPackets<T> {
  private readonly ring: (SentPacket<T> | undefined)[] = new Array<SentPacket<T> | undefined>(SENT_TABLE_PACKETS).fill(undefined);
  /** Highest sequence number recorded as sent. */
  highestSent = 0;
  /** Highest `ack` the peer has reported. */
  highestAcked = 0;
  /** Next sequence number to resolve (everything below it is acked or lost). */
  private cursor = 1;
  /** Packets acked, ever. */
  acked = 0;
  /** Packets given up as lost, ever. */
  lost = 0;
  private readonly outcomes = new Uint8Array(LOSS_WINDOW_PACKETS);
  private outcomeCount = 0;
  private outcomeNext = 0;
  private outcomeLost = 0;

  private push(lost: boolean): void {
    if (this.outcomeCount === LOSS_WINDOW_PACKETS) this.outcomeLost -= this.outcomes[this.outcomeNext]!;
    else this.outcomeCount++;
    this.outcomes[this.outcomeNext] = lost ? 1 : 0;
    if (lost) this.outcomeLost++;
    this.outcomeNext = (this.outcomeNext + 1) % LOSS_WINDOW_PACKETS;
  }

  private resolve(packet: SentPacket<T>, lost: boolean): void {
    if (packet.resolved) return;
    packet.resolved = true;
    if (lost) this.lost++;
    else this.acked++;
    this.push(lost);
  }

  /** Records a packet as sent. Sequence numbers must go up by one. */
  add(seq: number, sentAt: number, contents: T): void {
    const slot = seq % SENT_TABLE_PACKETS;
    const old = this.ring[slot];
    // The table is full of packets the peer never spoke about: the oldest one counts as lost.
    if (old !== undefined && !old.resolved) this.resolve(old, true);
    this.ring[slot] = { seq, sentAt, acked: false, resolved: false, contents };
    this.highestSent = seq;
    if (this.cursor < seq - SENT_TABLE_PACKETS + 1) this.cursor = seq - SENT_TABLE_PACKETS + 1;
  }

  private get(seq: number): SentPacket<T> | undefined {
    if (seq < 1) return undefined;
    const p = this.ring[seq % SENT_TABLE_PACKETS];
    return p !== undefined && p.seq === seq ? p : undefined;
  }

  /**
   * Applies the ack fields of a received packet. `onAcked` runs once for each packet they newly
   * acknowledge, `largest` being true for the packet `ack` itself (the one a round-trip sample may
   * be taken from). The caller has checked that `ack` is not beyond `highestSent`.
   */
  onAck(ack: number, ackBits: number, onAcked: (packet: SentPacket<T>, largest: boolean) => void): void {
    if (ack === 0) return;
    const first = this.get(ack);
    if (first !== undefined && !first.acked) {
      first.acked = true;
      this.resolve(first, false);
      onAcked(first, true);
    }
    for (let i = 0; i < ACK_BITS; i++) {
      if ((ackBits & (1 << i)) === 0) continue;
      const p = this.get(ack - 1 - i);
      if (p === undefined || p.acked) continue;
      p.acked = true;
      // An ack that arrives after the packet was written off still counts for its contents.
      if (!p.resolved) this.resolve(p, false);
      onAcked(p, false);
    }
    if (ack > this.highestAcked) this.highestAcked = ack;
  }

  /**
   * Writes off packets no ack can name any more, and packets unacked since before `now − lossAfterMs`.
   * `onLost` runs once for each.
   */
  sweep(now: number, lossAfterMs: number, onLost?: (packet: SentPacket<T>) => void): void {
    while (this.cursor <= this.highestSent) {
      const p = this.get(this.cursor);
      if (p !== undefined && !p.resolved) {
        const beyondAcks = this.cursor < this.highestAcked - ACK_BITS;
        const tooOld = now - p.sentAt >= lossAfterMs;
        if (!beyondAcks && !tooOld) break;
        this.resolve(p, true);
        onLost?.(p);
      }
      this.cursor++;
    }
  }

  /** Share of recently resolved packets that were lost (0…1); undefined before 16 outcomes. */
  lossOut(): number | undefined {
    return this.outcomeCount < 16 ? undefined : this.outcomeLost / this.outcomeCount;
  }

  /** Forgets everything (the connection closed). */
  clear(): void {
    this.ring.fill(undefined);
  }
}
